# Horus Developer Platform

The developer portal is available inside HorusMaps under **Profile → Settings → Developer Platform**.

## Published plans

| Plan | Price | Monthly requests | Projects | API keys |
| --- | ---: | ---: | ---: |
| FREE | $0/month | 10,000 | 1 | 3 |
| STARTER | $15/month | 50,000 | 2 | 10 |
| PLUS | $35/month | 100,000 | 3 | 20 |
| PRO | $99/month | 500,000 | 10 | 100 |
| BUSINESS | $249/month | 2,000,000 | 25 | 500 |
| ENTERPRISE | Custom | 10,000,000 baseline | 100 baseline | 2,000 baseline |

These are the proposed public USD monthly prices and configured plan limits. Enterprise values are starting contract baselines and must be finalized per agreement. The developer-platform migration must be applied before account entitlements work. API request metering is enforced on the developer ping endpoint; production Maps APIs are not yet exposed.

## Account endpoints

Base URL: `https://horus-maps-final.horus-egypt-company.workers.dev`

- `GET /v1/developer/plans` — public plan catalog.
- `GET /v1/developer/overview` — authenticated plan and account summary.
- `GET /v1/developer/projects` — list projects owned by the signed-in account.
- `POST /v1/developer/projects` — create a project with `name` and `domain`.
- `GET /v1/developer/keys` — list active key metadata; secret values are never returned.
- `POST /v1/developer/keys` — create a project API key. The full key is returned once only.
- `POST /v1/developer/keys/revoke` — revoke a key using `keyId`.
- `GET /v1/developer/usage` — current-month request totals.
- `POST /v1/developer/subscribe` — upgrade request; currently returns a safe not-ready response.
- `GET /v1/developer/ping` — API-key verification endpoint; requires `X-Horus-API-Key`.

## API key handling

Keys use the `hr_live_` prefix. Only a SHA-256 hash and a short display prefix are stored. Copy the full key when it is issued; it cannot be retrieved later. Revoke any key that may have been exposed. Do not embed secret keys in public mobile or browser applications.

## Current service availability

The developer portal and project/key management foundation are implemented. The ping endpoint verifies a key and records a metered test request. Maps Tiles, Geocoding, Places, and Routing APIs remain marked as pre-release until their providers, service limits, licensing, operational monitoring, and test coverage are finalized.

Paid checkout is intentionally disabled. The plan catalog is visible, but no paid plan can be purchased or activated until HorusPay's per-invoice deposit addresses, event identity/reconciliation, amount matching, idempotency, and entitlement fulfillment are complete. HorusPay must have a verified per-invoice deposit-address pool, event identity/reconciliation, and payment-to-entitlement controls before customer funds or paid subscriptions can be accepted. Never send funds to the shared treasury address for a subscription.
