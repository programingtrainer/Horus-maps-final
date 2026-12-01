# HorusPay

HorusPay is the payment service for the Horus ecosystem. It is isolated from the existing `horus-maps-final` Worker so payment changes cannot regress map, authentication, or user APIs.

## First planned payment method

- Asset: USDT
- Network: TRON mainnet
- Token standard: TRC-20
- Official Tether contract: `TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t`
- Company receiving wallet: configure through the private Worker secret `HORUSPAY_TRON_RECEIVE_ADDRESS`; never commit it to this repository.
- The Worker now performs Base58Check checksum validation before listing the configured address. This does not prove wallet ownership or control.

## Cloudflare environment

- Worker: `horuspay-api`
- Worker URL: `https://horuspay-api.horus-egypt-company.workers.dev`
- Dedicated D1 database: `horuspay-db` (APAC)
- D1 database ID: `722d10d7-7aff-4e73-96c3-2316c1c585f4`
- D1 schema has been applied and verified.
- `HORUSPAY_TRON_RECEIVE_ADDRESS` is configured as a Worker secret.
- `HORUSPAY_ALLOWED_ORIGIN` is intentionally unset until the approved HorusMaps client origin is confirmed.

The Worker is deployed, but the payment system is not live: invoice creation and chain monitoring remain disabled.

## Current foundation milestone

- `GET /health` reports service state.
- `GET /v1/payment-methods` lists USDT/TRON only when the configured address passes Base58Check validation.
- `POST /v1/invoices` deliberately returns `501 INVOICE_ENGINE_NOT_READY`.
- `schema.sql` includes plans, invoices, transfers, chain-sync state, audit events, and subscription entitlements.
- An invoice address is unique per asset/network. A shared receive address must not be reused for simultaneous customer invoices.
- No live invoice creation, chain scanning, or subscription activation is enabled.

## TRON monitoring design

The intended monitor will query the confirmed TRC-20 history endpoint, filter to the official USDT contract, and accept only incoming `Transfer` records whose destination matches an invoice's unique deposit address. It must persist a stable event identity (transaction hash plus event/log index), use pagination and an overlap window, and be idempotent. A transfer to the company wallet alone is not sufficient to identify or pay an invoice.

TronGrid's indexed APIs are hosted services. Production use requires an API key; quotas and rate limits depend on the current plan and can change. Configure the key as a Worker secret, implement retry/backoff, and monitor provider errors. Do not assume unlimited free production access.

## Before accepting real customer payments

1. Create a dedicated HorusPay D1 database; never bind HorusPay to a HorusMaps database.
2. Configure the company public receiving address as a private Worker secret and separately verify wallet control and recovery procedures.
3. Provision unique deposit addresses for invoices (for example, from a separately secured address pool). Never put seed phrases or private keys in the Worker, D1, GitHub, or ChatGPT.
4. Implement and test the confirmed TRON monitor, exact token-contract validation, event de-duplication, underpayment/overpayment handling, expired invoices, and reconciliation.
5. Add authenticated HorusMaps-to-HorusPay service integration. Activate a subscription only after the invoice is conclusively matched and paid.
6. Add operational alerts, audit review, backups, and applicable business/tax/regulatory review.

Money values must remain integer atomic units or decimal strings; do not use JavaScript floating-point arithmetic for token amounts.
