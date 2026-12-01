# HorusPay

HorusPay is the planned payment service for the Horus ecosystem. It is intentionally isolated from the existing `horus-maps-final` Worker so payment changes cannot regress map, authentication, or user APIs.

## First supported payment method

- Asset: USDT
- Network: TRON mainnet
- Token standard: TRC-20
- Official Tether contract: `TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t`
- Receiving address: supplied through the private Worker variable `HORUSPAY_TRON_RECEIVE_ADDRESS`; do not commit a personal wallet address to this public repository.

The receiving address is provisional. Before accepting customer funds, move to a dedicated business-controlled wallet and verify ownership and recovery procedures.

## Current foundation milestone

- `worker.js` exposes health and payment-method discovery endpoints.
- `schema.sql` defines plans, invoices, and observed on-chain transfers.
- `wrangler.toml` describes a separate Worker and a dedicated D1 binding.

**No live invoice creation, transaction scanning, or subscription activation is enabled yet.** These must not be enabled until the TRON transfer monitor is implemented and tested against confirmed transactions, duplicate events, wrong-token transfers, underpayments, overpayments, and expired invoices.

## API

- `GET /health` — service health.
- `GET /v1/payment-methods` — available payment methods. USDT/TRON appears only when a valid receive address is configured.
- `POST /v1/invoices` — deliberately returns `501 INVOICE_ENGINE_NOT_READY` until unique invoice assignment and payment verification are implemented.

## Required production work before launch

1. Create a dedicated HorusPay D1 database and apply `schema.sql`.
2. Configure the private receiving-address variable and a strong internal service credential as Worker secrets.
3. Implement invoice allocation so simultaneous customers cannot be confused when paying the same wallet.
4. Implement TRON transaction polling using the official USDT contract, confirmed transfers only, exact amount matching, and idempotent transaction storage.
5. Add authenticated service-to-service integration with HorusMaps and subscription entitlements.
6. Add logs, alerts, operational reconciliation, and end-to-end tests.
7. Review applicable business, tax, and crypto-payment obligations before accepting public payments.

Never request or store a wallet seed phrase or private key in HorusPay. The Worker only needs a public receiving address and read-only blockchain data.
