-- HorusPay migration 0002: pre-generated, unique TRON deposit-address pool.
-- This migration stores public addresses and derivation metadata only.
-- Never store mnemonics, private keys, xprvs, or signing material in D1.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS deposit_addresses (
  deposit_address_id TEXT PRIMARY KEY,
  network TEXT NOT NULL CHECK (network = 'TRON'),
  asset TEXT NOT NULL CHECK (asset = 'USDT'),
  token_contract TEXT NOT NULL,
  address TEXT NOT NULL UNIQUE,
  wallet_key_id TEXT NOT NULL,
  derivation_path TEXT NOT NULL,
  derivation_index INTEGER NOT NULL CHECK (derivation_index >= 0),
  status TEXT NOT NULL DEFAULT 'available'
    CHECK (status IN ('available', 'reserved', 'assigned', 'retired')),
  assigned_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (wallet_key_id, derivation_path, derivation_index)
);

CREATE INDEX IF NOT EXISTS idx_deposit_addresses_available
  ON deposit_addresses(network, asset, status, created_at);

ALTER TABLE payment_invoices
  ADD COLUMN deposit_address_id TEXT REFERENCES deposit_addresses(deposit_address_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_invoices_deposit_address
  ON payment_invoices(deposit_address_id)
  WHERE deposit_address_id IS NOT NULL;
