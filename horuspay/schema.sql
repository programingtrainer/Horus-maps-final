PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS payment_plans (
  plan_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  price_usd_cents INTEGER NOT NULL CHECK (price_usd_cents >= 0),
  billing_period TEXT NOT NULL CHECK (billing_period IN ('monthly', 'yearly', 'one_time')),
  is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- One invoice must consume one unique deposit address. Do not reuse a shared
-- company wallet address for concurrent customer invoices.
CREATE TABLE IF NOT EXISTS payment_invoices (
  invoice_id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  plan_id TEXT NOT NULL REFERENCES payment_plans(plan_id),
  asset TEXT NOT NULL,
  network TEXT NOT NULL,
  token_contract TEXT,
  receive_address TEXT NOT NULL,
  expected_amount_atomic TEXT NOT NULL,
  expected_amount_decimal TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'confirming', 'paid', 'expired', 'underpaid', 'overpaid', 'cancelled')),
  idempotency_key TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  paid_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (customer_id, idempotency_key),
  UNIQUE (network, asset, receive_address)
);

CREATE INDEX IF NOT EXISTS idx_payment_invoices_status_expiry
  ON payment_invoices(status, expires_at);

CREATE INDEX IF NOT EXISTS idx_payment_invoices_customer
  ON payment_invoices(customer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS chain_transfers (
  transfer_id TEXT PRIMARY KEY,
  invoice_id TEXT REFERENCES payment_invoices(invoice_id),
  asset TEXT NOT NULL,
  network TEXT NOT NULL,
  token_contract TEXT,
  tx_hash TEXT NOT NULL,
  event_index INTEGER NOT NULL DEFAULT 0,
  from_address TEXT NOT NULL,
  to_address TEXT NOT NULL,
  amount_atomic TEXT NOT NULL,
  block_number INTEGER,
  block_timestamp TEXT,
  confirmation_state TEXT NOT NULL
    CHECK (confirmation_state IN ('seen', 'confirmed', 'orphaned', 'rejected')),
  raw_event_json TEXT,
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (network, tx_hash, event_index)
);

CREATE INDEX IF NOT EXISTS idx_chain_transfers_invoice
  ON chain_transfers(invoice_id);

CREATE INDEX IF NOT EXISTS idx_chain_transfers_recipient
  ON chain_transfers(network, to_address, first_seen_at DESC);

-- Durable cursor and health metadata for the future chain indexer.
CREATE TABLE IF NOT EXISTS chain_sync_state (
  network TEXT PRIMARY KEY,
  last_successful_sync_at TEXT,
  last_seen_block INTEGER,
  last_seen_timestamp_ms INTEGER,
  pagination_fingerprint TEXT,
  last_error_code TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS payment_audit_log (
  audit_id TEXT PRIMARY KEY,
  invoice_id TEXT REFERENCES payment_invoices(invoice_id),
  event_type TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('system', 'admin', 'customer', 'chain_monitor')),
  details_json TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_payment_audit_invoice
  ON payment_audit_log(invoice_id, created_at DESC);

CREATE TABLE IF NOT EXISTS subscription_entitlements (
  entitlement_id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  plan_id TEXT NOT NULL REFERENCES payment_plans(plan_id),
  invoice_id TEXT NOT NULL UNIQUE REFERENCES payment_invoices(invoice_id),
  starts_at TEXT NOT NULL,
  ends_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'expired', 'revoked')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_entitlements_customer_status
  ON subscription_entitlements(customer_id, status);
