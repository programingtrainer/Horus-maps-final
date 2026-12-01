# HorusPay per-invoice TRON deposit address design

## Decision

Each invoice receives one unique TRON address. The existing company Trust Wallet address remains the treasury destination; it is not reused for customer invoices.

## Key custody boundary

- Do not use the existing Trust Wallet recovery phrase or private key in a Worker, D1, GitHub, or chat.
- Do not assume Trust Wallet exposes an xpub or a server-safe derivation interface.
- Generate a dedicated HorusPay deposit HD wallet on a trusted offline machine using a documented TRON-compatible derivation implementation.
- Keep its recovery phrase offline under company-controlled custody. Never upload it to Cloudflare.
- Derive a finite batch of receiving addresses offline and import only public addresses, derivation paths, and non-secret wallet identifiers into D1.
- The Worker is watch-only: it can allocate addresses and monitor transfers, but it cannot sign or move funds.
- For the initial MVP, sweep funds manually from deposit addresses to the existing company treasury using an offline wallet workflow. Automate sweeping only after a separate signing architecture and security review.

## Address derivation

TRON's documented BIP-44 path is `m/44'/195'/0'/0/<index>`. The derivation implementation and recovery compatibility must be verified against known test vectors before any address pool is funded. The exact derivation path used for every address is stored with the address record.

## Invoice allocation flow (future implementation)

1. Authenticate the HorusMaps developer/customer.
2. Validate the selected plan and calculate USDT atomic units as an integer/string (USDT TRC-20 has 6 decimals).
3. Atomically reserve one unused address from `deposit_addresses`.
4. Create the invoice with that address and a unique idempotency key.
5. Return the invoice amount, network, token contract, address, and expiry.
6. Monitor confirmed USDT Transfer events to all active pool addresses.
7. Match network, official token contract, recipient, invoice amount, and invoice expiry.
8. Handle underpayment, overpayment, late payment, duplicate events, and reorg/reconciliation explicitly.
9. Activate the entitlement only after the payment state is verified and committed idempotently.

## Database boundary

Migration `0002_deposit_address_pool.sql` adds a public-address pool and a nullable invoice foreign key. It does not populate the pool and does not enable invoice creation.

No private key, mnemonic, xprv, or signing secret is stored in D1. `wallet_key_id` is a non-secret identifier for the offline wallet custody record.

## Production blockers

- Offline wallet generation and derivation test vectors.
- Secure, documented recovery and manual sweep procedure.
- Pool replenishment and low-watermark alerts.
- Full TronGrid pagination and reconciliation for every active address.
- Authenticated invoice creation and atomic address reservation.
- Exact amount matching using integer atomic units.
- Security review, automated tests, and explicit production approval.

Until all blockers are complete, `POST /v1/invoices` must remain disabled and no subscription may be activated from wallet observations alone.
