# HorusPay

HorusPay is the payment service for the Horus ecosystem. It is isolated from the HorusMaps Worker so payment changes cannot regress map, authentication, or user APIs.

## First payment method

- Asset: USDT
- Network: TRON mainnet
- Standard: TRC-20
- Official Tether contract: `TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t`
- Company receiving wallet is held in the private Worker secret `HORUSPAY_TRON_RECEIVE_ADDRESS`.
- TronGrid API key is held in the private Worker secret `TRONGRID_API_KEY`.
- Never commit API keys, wallet seed phrases, or private keys to this repository.

## Cloudflare environment

- Worker: `horuspay-api`
- Worker URL: `https://horuspay-api.horus-egypt-company.workers.dev`
- Dedicated D1 database: `horuspay-db` (APAC)
- D1 schema is applied and verified.
- D1 binding: `HORUSPAY_DB`
- Cron monitor: every five minutes after deployment.

## Current implementation status

- `GET /health` reports service state.
- `GET /v1/payment-methods` lists USDT/TRON when the company address passes Base58Check validation.
- Scheduled monitor queries TronGrid's confirmed TRC-20 account history, filters the official USDT contract and incoming Transfer records, and inserts observations idempotently into `chain_transfers`.
- Monitor requests use `TRON-PRO-API-KEY`, confirmed-only results, and a maximum page size of 200.
- The monitor processes up to five pages (1,000 records) per Cron run and persists TronGrid's opaque fingerprint cursor after each page; failed pages are retried without advancing the cursor.
- `POST /v1/invoices` deliberately remains disabled (501).
- No subscription is activated by wallet observation.

## Important limitation — company wallet observation only

The current company wallet is a shared receiving address. The monitor can record confirmed USDT transfers to it, but cannot reliably determine which customer or invoice a transfer belongs to. It therefore stores observed transfers with `invoice_id = NULL` and does not activate subscriptions. Pagination is bounded to five pages per Cron execution and resumes from a D1-persisted TronGrid fingerprint on the next run. This improves backlog coverage but is not a substitute for production reconciliation or independent event-index verification.

Before accepting customer payments, HorusPay needs unique deposit addresses per invoice (or another verified payment-allocation design), authenticated invoice creation, amount matching using integer atomic units, expiry and under/overpayment handling, full pagination/reconciliation, and subscription activation only after an exact confirmed match.

## Security and operations

- Never put a seed phrase or private key in the Worker, D1, GitHub, or ChatGPT.
- Keep TronGrid API keys as Worker secrets and apply retry/backoff for rate limits and provider failures.
- Do not use JavaScript floating-point arithmetic for token amounts.
- The monitor does not sign or broadcast transactions and cannot move funds.


## Per-invoice deposit-address architecture

- Decision: assign one unique TRON address to each invoice; keep the existing Trust Wallet address as the company treasury only.
- Migration: `migrations/0002_deposit_address_pool.sql` creates the public deposit-address pool and links invoices to one address.
- Migration: `migrations/0003_chain_pagination_cursor.sql` adds the durable TronGrid pagination cursor to `chain_sync_state`.
- Design: see `DEPOSIT_ADDRESS_DESIGN.md`.
- Offline wallet preparation: see `DEPOSIT_WALLET_RUNBOOK.md`.
- The address pool is not populated yet. The migration is not applied to the production D1 database.
- Do not use the company's existing Trust Wallet recovery phrase to create customer deposit addresses.
- Use a dedicated HD deposit wallet, keep recovery/signing material offline, and import public addresses only.
- The Worker remains watch-only and invoice creation remains disabled until address allocation, full chain reconciliation, payment matching, and security tests are complete.

- Local-only SQL generator: `scripts/build-address-pool-sql.mjs`. It accepts one wallet-cli JSON result per line, validates Base58Check addresses, expected derivation paths, contiguous indexes, duplicate addresses, and rejects secret-bearing fields.
- Validator tests: run `node --test horuspay/scripts/build-address-pool-sql.test.mjs` from the repository root. The test suite covers valid output and invalid/secret input rejection.
- The generated SQL is a review artifact only. Do not execute it against Production D1 until the address pool has been independently restored and the import reviewed.
