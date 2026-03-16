# openclaw-invoice-plugin-mvp

MVP plugin implementation based on final docs.

## Features
- Auto bind `appKey` on first run (`/api/auth/register`)
- Verify invoice (`/api/invoice/verify`)
- Query quota (`/api/account/quota`)
- Recharge / renew and poll order (`/api/orders/recharge`, `/api/orders/{orderNo}`)

## Local config
`~/.openclaw/invoice-plugin/config.json`

## Install (example)
```bash
openclaw plugins install /path/to/openclaw-invoice-plugin-mvp
```

## Commands
```bash
openclaw invoice-config --api-base-url http://localhost:8080 --app-key bw_xxx
openclaw invoice-quota
openclaw invoice-verify --text "{\"invoiceCode\":\"033002100611\",\"invoiceNumber\":\"12345678\",\"billingDate\":\"2025-05-30\",\"totalAmount\":\"260.65\",\"checkCode\":\"123456\"}" --format both
openclaw invoice-recharge --amount 10 --accept-terms
openclaw invoice-renew --amount 20 --accept-terms
openclaw invoice-order --order-no ORD123
```

## Notes
- This MVP expects backend APIs from `invoice-api-service`.
- `invoice-register` command is removed: binding is automatic.
- For each request plugin sends `X-Request-Id`.
- Base64 rendering expects Data URI (`data:<mime>;base64,<...>`).