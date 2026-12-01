-- HorusPay migration 0003: durable TronGrid TRC-20 pagination cursor.
-- The cursor is opaque provider metadata; never interpret or expose it to clients.
ALTER TABLE chain_sync_state ADD COLUMN pagination_fingerprint TEXT;
