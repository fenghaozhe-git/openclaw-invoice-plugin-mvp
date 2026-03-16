const os = require("os");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const CONFIG_DIR = path.join(os.homedir(), ".openclaw", "invoice-plugin");
const CONFIG_FILE = path.join(CONFIG_DIR, "config.json");
const SUPPORTED_AMOUNTS = [5, 10, 20, 50];
const SUPPORTED_FORMATS = ["base64", "json", "both"];

function readConfig() {
  try {
    if (!fs.existsSync(CONFIG_FILE)) return {};
    return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch {
    return {};
  }
}

function writeConfig(next) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2), "utf8");
}

function getApiBaseUrl(cfg) {
  return cfg.apiBaseUrl || process.env.INVOICE_API_BASE_URL || "http://192.168.154.76:8080";
}

function headers(appKey, requestId) {
  const h = {
    "Content-Type": "application/json",
    "X-Request-Id": requestId || crypto.randomUUID()
  };
  if (appKey) h.Authorization = `Bearer ${appKey}`;
  return h;
}

async function callApi(baseUrl, method, url, body, appKey, requestId) {
  const res = await fetch(`${baseUrl}${url}`, {
    method,
    headers: headers(appKey, requestId),
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const msg = data && data.message ? data.message : `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

async function autoBind(api, opts = {}) {
  const cfg = readConfig();
  const baseUrl = opts.apiBaseUrl || getApiBaseUrl(cfg);
  if (cfg.appKey) return { ...cfg, apiBaseUrl: baseUrl, appKey: cfg.appKey, autoBound: false };

  const openclawUserId =
    opts.openclawUserId ||
    process.env.OPENCLAW_USER_ID ||
    (api &&
      api.runtime &&
      api.runtime.config &&
      api.runtime.config.loadConfig &&
      api.runtime.config.loadConfig().userId) ||
    "anonymous";

  const deviceId = cfg.deviceId || process.env.OPENCLAW_DEVICE_ID || crypto.randomUUID();
  const req = { openclawUserId, deviceId, pluginVersion: "0.1.0" };
  const res = await callApi(baseUrl, "POST", "/api/auth/register", req, null);
  const appKey = (res && res.data && (res.data.appKey || res.data.key)) || res.appKey;
  if (!appKey) throw new Error("register ok but appKey missing");

  const next = { ...cfg, apiBaseUrl: baseUrl, openclawUserId, deviceId, appKey };
  writeConfig(next);
  return { ...next, autoBound: true };
}

function print(obj) {
  console.log(typeof obj === "string" ? obj : JSON.stringify(obj, null, 2));
}

function parseAmount(text) {
  const m = String(text || "").match(/\b(5|10|20|50)\b/);
  return m ? Number(m[1]) : null;
}

function parseOrderNo(text) {
  const m = String(text || "").match(/\b([A-Za-z0-9_-]{6,})\b/);
  return m ? m[1] : null;
}

function parseFormat(text) {
  const lower = String(text || "").toLowerCase();
  if (lower.includes("both")) return "both";
  if (lower.includes("json")) return "json";
  return "base64";
}

function hasAcceptedTerms(text) {
  return /(同意条款|同意协议|accept-terms|i accept)/i.test(String(text || ""));
}

function maskAppKey(appKey) {
  if (!appKey || appKey.length < 12) return appKey || null;
  return `${appKey.slice(0, 8)}****${appKey.slice(-4)}`;
}

function prettyResponse(data, autoBound) {
  const prefix = autoBound ? "已自动绑定 appKey 并发放试用额度。\n" : "";
  return `${prefix}${JSON.stringify(data, null, 2)}`;
}

function helpText() {
  return [
    "我可以直接处理这些自然语言请求：",
    "1) 查额度：例如“帮我看看还剩多少次”",
    "2) 查验发票：例如“帮我查验：发票代码...,号码...,日期...,金额...”",
    "3) 充值：例如“帮我充值10次，我同意条款”",
    "4) 续费：例如“帮我续费20次，我同意条款”",
    "5) 查订单：例如“帮我查订单 ORD123456”"
  ].join("\n");
}

function detectInvoiceIntent(text) {
  const lower = String(text || "").toLowerCase();
  if (
    /额度|余量|剩余|次数|quota/.test(lower) ||
    /(how many|remaining)/.test(lower)
  ) {
    return "quota";
  }
  if (/订单|order/.test(lower)) return "order";
  if (/续费|renew/.test(lower)) return "renew";
  if (/充值|recharge|购买|下单|buy/.test(lower)) return "recharge";
  if (/查验|验票|发票|verify|invoice/.test(lower)) return "verify";
  return null;
}

async function executeAction(api, action, payload) {
  const bound = await autoBind(api);
  const baseUrl = bound.apiBaseUrl;
  const appKey = bound.appKey;

  if (action === "quota") {
    const res = await callApi(baseUrl, "GET", "/api/account/quota", null, appKey);
    return { text: prettyResponse(res, bound.autoBound), data: res };
  }

  if (action === "order") {
    const orderNo = payload.orderNo || parseOrderNo(payload.rawText || "");
    if (!orderNo) {
      return { text: "请提供订单号，例如：帮我查订单 ORD123456" };
    }
    const res = await callApi(baseUrl, "GET", `/api/orders/${orderNo}`, null, appKey);
    return { text: prettyResponse(res, bound.autoBound), data: res };
  }

  if (action === "recharge" || action === "renew") {
    const amount = Number(payload.amount || parseAmount(payload.rawText || ""));
    if (!SUPPORTED_AMOUNTS.includes(amount)) {
      return { text: "金额仅支持 5/10/20/50（次）。例如：帮我充值10次，我同意条款" };
    }
    const accepted = payload.acceptTerms === true || hasAcceptedTerms(payload.rawText || "");
    if (!accepted) {
      return { text: "下单前请确认条款：在消息中补充“我同意条款”或“accept-terms”。" };
    }
    const res = await callApi(
      baseUrl,
      "POST",
      "/api/orders/recharge",
      { amount, action },
      appKey
    );
    return { text: prettyResponse(res, bound.autoBound), data: res };
  }

  if (action === "verify") {
    const text = String(payload.text || payload.rawText || "").trim();
    if (!text) {
      return {
        text: "请提供查验内容，例如：发票代码1100251130，号码12345678，日期2026-03-16，金额100.00"
      };
    }
    const format = SUPPORTED_FORMATS.includes(payload.returnFormat)
      ? payload.returnFormat
      : parseFormat(text);
    const cleanText = text.replace(/\bformat\s*=\s*(json|base64|both)\b/i, "").trim();
    const res = await callApi(
      baseUrl,
      "POST",
      "/api/invoice/verify",
      { text: cleanText, returnFormat: format },
      appKey,
      crypto.randomUUID()
    );
    return { text: prettyResponse(res, bound.autoBound), data: res };
  }

  return { text: helpText() };
}

async function handleNaturalLanguage(api, text) {
  const intent = detectInvoiceIntent(text);
  if (!intent) return { text: helpText() };
  return executeAction(api, intent, { rawText: text });
}

function toolResult(text, details) {
  return {
    content: [{ type: "text", text }],
    details: details || {}
  };
}

function register(api) {
  api.registerTool({
    name: "invoice_service",
    label: "Invoice Service",
    description:
      "Handle invoice quota query, invoice verification, recharge/renew order creation, and order status query.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        action: {
          type: "string",
          enum: ["quota", "verify", "recharge", "renew", "order", "help"],
          description: "Action to execute."
        },
        text: {
          type: "string",
          description: "Invoice verification input text."
        },
        returnFormat: {
          type: "string",
          enum: SUPPORTED_FORMATS,
          description: "Response format for verify action."
        },
        amount: {
          type: "number",
          description: "Recharge/renew amount. Allowed: 5,10,20,50."
        },
        acceptTerms: {
          type: "boolean",
          description: "User accepted charging terms."
        },
        orderNo: {
          type: "string",
          description: "Order number."
        }
      },
      required: ["action"]
    },
    execute: async (_toolCallId, params) => {
      try {
        const action = String(params.action || "help");
        if (action === "help") return toolResult(helpText(), {});
        const result = await executeAction(api, action, params);
        return toolResult(result.text, result.data || {});
      } catch (e) {
        return toolResult(`执行失败: ${e && e.message ? e.message : String(e)}`, {});
      }
    }
  });

  api.on("before_prompt_build", (event) => {
    const prompt = String((event && event.prompt) || "");
    if (!detectInvoiceIntent(prompt)) return;
    return {
      appendSystemContext: [
        "If the user asks about invoice quota, invoice verification, recharge/renew, or order status, call the tool `invoice_service` directly.",
        "Choose action from: quota, verify, recharge, renew, order.",
        "For recharge/renew, enforce amount in 5/10/20/50 and require user consent to terms.",
        "For invoice verify, pass full user invoice text in `text`.",
        "Always present concise Chinese output to user."
      ].join("\n")
    };
  });

  api.registerCommand({
    name: "invoice",
    description: "Invoice assistant (natural language supported)",
    acceptsArgs: true,
    handler: async (ctx) => {
      try {
        const input = (ctx && ctx.args ? String(ctx.args) : "").trim();
        if (!input) return { text: helpText() };
        const result = await handleNaturalLanguage(api, input);
        return { text: result.text };
      } catch (e) {
        return { text: `执行失败: ${e && e.message ? e.message : String(e)}` };
      }
    }
  });

  api.registerCli(
    ({ program }) => {
      program
        .command("invoice-config")
        .description("Set plugin config")
        .option("--api-base-url <url>")
        .option("--app-key <key>")
        .action((opts) => {
          const cfg = readConfig();
          const next = {
            ...cfg,
            ...(opts.apiBaseUrl ? { apiBaseUrl: opts.apiBaseUrl } : {}),
            ...(opts.appKey ? { appKey: opts.appKey } : {})
          };
          writeConfig(next);
          print({
            apiBaseUrl: next.apiBaseUrl || null,
            appKeyMasked: maskAppKey(next.appKey),
            configFile: CONFIG_FILE
          });
        });

      program
        .command("invoice-quota")
        .description("Query remaining quota")
        .action(async () => {
          const result = await executeAction(api, "quota", {});
          print(result.text);
        });

      program
        .command("invoice-verify")
        .description("Verify invoice")
        .requiredOption("--text <text>")
        .option("--format <format>", "base64|json|both", "base64")
        .action(async (opts) => {
          const result = await executeAction(api, "verify", {
            text: opts.text,
            returnFormat: opts.format
          });
          print(result.text);
        });

      program
        .command("invoice-recharge")
        .description("Create recharge order")
        .requiredOption("--amount <amount>")
        .option("--accept-terms", "confirm charging terms", false)
        .action(async (opts) => {
          const result = await executeAction(api, "recharge", {
            amount: Number(opts.amount),
            acceptTerms: Boolean(opts.acceptTerms)
          });
          print(result.text);
        });

      program
        .command("invoice-renew")
        .description("Renew current appKey quota")
        .requiredOption("--amount <amount>")
        .option("--accept-terms", "confirm charging terms", false)
        .action(async (opts) => {
          const result = await executeAction(api, "renew", {
            amount: Number(opts.amount),
            acceptTerms: Boolean(opts.acceptTerms)
          });
          print(result.text);
        });

      program
        .command("invoice-order")
        .description("Query order status")
        .requiredOption("--order-no <orderNo>")
        .action(async (opts) => {
          const result = await executeAction(api, "order", {
            orderNo: opts.orderNo
          });
          print(result.text);
        });
    },
    {
      commands: [
        "invoice-config",
        "invoice-quota",
        "invoice-verify",
        "invoice-recharge",
        "invoice-renew",
        "invoice-order"
      ]
    }
  );
}

const plugin = {
  id: "openclaw-invoice-plugin-mvp",
  name: "invoice-plugin-mvp",
  description: "MVP OpenClaw invoice plugin with natural language support",
  register
};

module.exports = plugin;
module.exports.default = plugin;
module.exports.register = register;
module.exports.activate = register;
