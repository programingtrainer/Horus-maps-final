const SERVICE_NAME = "horuspay";
const USDT_TRON = {
  id: "usdt-tron-trc20",
  asset: "USDT",
  network: "TRON",
  standard: "TRC20",
  decimals: 6,
  contractAddress: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
  explorer: "https://tronscan.org/#/token20/TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"
};

const FUTURE_METHODS = [
  { id: "btc-bitcoin", asset: "BTC", network: "BITCOIN", status: "planned" },
  { id: "eth-ethereum", asset: "ETH", network: "ETHEREUM", status: "planned" },
  { id: "ltc-litecoin", asset: "LTC", network: "LITECOIN", status: "planned" }
];

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function json(data, status = 200, origin = "*") {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, Idempotency-Key",
      "Vary": "Origin"
    }
  });
}

function decodeBase58(value) {
  if (typeof value !== "string" || value.length < 1) return null;
  let number = 0n;
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character);
    if (digit < 0) return null;
    number = number * 58n + BigInt(digit);
  }
  const decoded = [];
  while (number > 0n) {
    decoded.push(Number(number & 255n));
    number >>= 8n;
  }
  decoded.reverse();
  let leadingZeroes = 0;
  while (leadingZeroes < value.length && value[leadingZeroes] === "1") leadingZeroes++;
  return new Uint8Array([...new Array(leadingZeroes).fill(0), ...decoded]);
}

async function hasValidTronAddressChecksum(value) {
  const decoded = decodeBase58(value);
  if (!decoded || decoded.length !== 25 || decoded[0] !== 0x41) return false;
  const payload = decoded.slice(0, 21);
  const firstHash = await crypto.subtle.digest("SHA-256", payload);
  const secondHash = await crypto.subtle.digest("SHA-256", firstHash);
  const checksum = new Uint8Array(secondHash).slice(0, 4);
  for (let i = 0; i < 4; i++) if (checksum[i] !== decoded[21 + i]) return false;
  return true;
}

function corsOrigin(request, env) {
  const origin = request.headers.get("Origin");
  const allowed = String(env.HORUSPAY_ALLOWED_ORIGIN || "").split(",").map(x => x.trim()).filter(Boolean);
  if (!origin) return "*";
  if (allowed.length === 0) return "null";
  return allowed.includes(origin) ? origin : "null";
}

async function stableEventIndex(transfer) {
  const identity = [
    String(transfer.from || ""),
    String(transfer.to || ""),
    String(transfer.value || ""),
    String(transfer.block_timestamp || "")
  ].join("|");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity)));
  return ((digest[0] * 0x1000000) + (digest[1] << 16) + (digest[2] << 8) + digest[3]) >>> 0;
}

export async function recordConfirmedWalletTransfers(env) {
  const receiveAddress = String(env.HORUSPAY_TRON_RECEIVE_ADDRESS || "").trim();
  if (!env.HORUSPAY_DB || !env.TRONGRID_API_KEY || !receiveAddress) {
    throw new Error("CHAIN_MONITOR_CONFIGURATION_MISSING");
  }
  if (!await hasValidTronAddressChecksum(receiveAddress)) {
    throw new Error("RECEIVE_ADDRESS_INVALID");
  }

  const syncState = await env.HORUSPAY_DB.prepare(
    "SELECT pagination_fingerprint FROM chain_sync_state WHERE network = 'TRON'"
  ).first();
  let fingerprint = typeof syncState?.pagination_fingerprint === "string" &&
    syncState.pagination_fingerprint.length > 0
    ? syncState.pagination_fingerprint
    : null;
  const resumedFromCursor = Boolean(fingerprint);
  const seenFingerprints = new Set(fingerprint ? [fingerprint] : []);
  const endpoint = new URL(
    `https://api.trongrid.io/v1/accounts/${encodeURIComponent(receiveAddress)}/transactions/trc20`
  );

  let fetched = 0;
  let accepted = 0;
  let pagesFetched = 0;
  let latestTimestamp = 0;
  let morePagesAvailable = false;

  // Bound each Cron execution. The opaque cursor is committed with each page,
  // so a failed page is safely retried and a large backlog progresses over runs.
  const MAX_PAGES_PER_RUN = 5;

  while (pagesFetched < MAX_PAGES_PER_RUN) {
    const params = new URLSearchParams({
      only_confirmed: "true",
      only_to: "true",
      limit: "200",
      order_by: "block_timestamp,desc",
      contract_address: USDT_TRON.contractAddress
    });
    if (fingerprint) params.set("fingerprint", fingerprint);
    endpoint.search = params.toString();

    const response = await fetch(endpoint, {
      headers: {
        "TRON-PRO-API-KEY": env.TRONGRID_API_KEY,
        "Accept": "application/json"
      }
    });

    if (!response.ok) {
      if (response.status === 429) throw new Error("TRONGRID_RATE_LIMITED");
      if (response.status === 401 || response.status === 403) throw new Error("TRONGRID_AUTH_FAILED");
      throw new Error(`TRONGRID_HTTP_${response.status}`);
    }

    const payload = await response.json();
    if (!Array.isArray(payload.data)) throw new Error("TRONGRID_INVALID_RESPONSE");

    const nextFingerprint = typeof payload.meta?.fingerprint === "string" &&
      payload.meta.fingerprint.length > 0
      ? payload.meta.fingerprint
      : null;
    if (nextFingerprint && seenFingerprints.has(nextFingerprint)) {
      throw new Error("TRONGRID_PAGINATION_CURSOR_REPEATED");
    }

    const statements = [];
    let pageLatestTimestamp = 0;
    let pageAccepted = 0;

    for (const transfer of payload.data) {
      if (
        transfer.type !== "Transfer" ||
        transfer.success === false ||
        transfer.to !== receiveAddress ||
        transfer.token_info?.address !== USDT_TRON.contractAddress ||
        typeof transfer.transaction_id !== "string" ||
        !/^[a-fA-F0-9]{64}$/.test(transfer.transaction_id) ||
        typeof transfer.from !== "string" ||
        typeof transfer.value !== "string" ||
        !/^\\d+$/.test(transfer.value)
      ) continue;

      const timestamp = Number(transfer.block_timestamp);
      if (!Number.isSafeInteger(timestamp) || timestamp <= 0) continue;

      // Prefer the provider's event index if it supplies one. The account
      // history response may omit it, so retain a deterministic fallback.
      const eventIndex = Number.isSafeInteger(transfer.event_index) && transfer.event_index >= 0
        ? transfer.event_index
        : await stableEventIndex(transfer);
      const transferId = `${transfer.transaction_id}:${eventIndex}`;
      const rawEvent = JSON.stringify(transfer);

      statements.push(env.HORUSPAY_DB.prepare(`
        INSERT OR IGNORE INTO chain_transfers (
          transfer_id, invoice_id, asset, network, token_contract, tx_hash,
          event_index, from_address, to_address, amount_atomic, block_number,
          block_timestamp, confirmation_state, raw_event_json
        ) VALUES (?, NULL, 'USDT', 'TRON', ?, ?, ?, ?, ?, ?, NULL, ?, 'confirmed', ?)
      `).bind(
        transferId,
        USDT_TRON.contractAddress,
        transfer.transaction_id,
        eventIndex,
        transfer.from,
        transfer.to,
        transfer.value,
        new Date(timestamp).toISOString(),
        rawEvent
      ));

      pageLatestTimestamp = Math.max(pageLatestTimestamp, timestamp);
      pageAccepted++;
    }

    // Commit each page's observations and its next cursor atomically. If a
    // page write fails, the cursor remains unchanged and that page is retried.
    const syncStatement = env.HORUSPAY_DB.prepare(`
      INSERT INTO chain_sync_state (
        network, last_successful_sync_at, last_seen_timestamp_ms,
        last_error_code, pagination_fingerprint, updated_at
      ) VALUES ('TRON', ?, ?, NULL, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(network) DO UPDATE SET
        last_successful_sync_at = excluded.last_successful_sync_at,
        last_seen_timestamp_ms = MAX(
          COALESCE(chain_sync_state.last_seen_timestamp_ms, 0),
          excluded.last_seen_timestamp_ms
        ),
        last_error_code = NULL,
        pagination_fingerprint = excluded.pagination_fingerprint,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    `).bind(new Date().toISOString(), pageLatestTimestamp, nextFingerprint);

    if (statements.length > 0) {
      await env.HORUSPAY_DB.batch([...statements, syncStatement]);
    } else {
      await syncStatement.run();
    }

    fetched += payload.data.length;
    accepted += pageAccepted;
    pagesFetched++;
    latestTimestamp = Math.max(latestTimestamp, pageLatestTimestamp);
    morePagesAvailable = Boolean(nextFingerprint);

    if (!nextFingerprint) break;
    seenFingerprints.add(nextFingerprint);
    fingerprint = nextFingerprint;
  }

  return {
    fetched,
    validConfirmedTransfers: accepted,
    pagesFetched,
    morePagesAvailable,
    resumedFromCursor,
    latestTimestamp
  };
}

async function noteMonitorFailure(env, error) {
  const code = String(error?.message || "CHAIN_MONITOR_FAILED").slice(0, 100);
  if (!env.HORUSPAY_DB) return;
  await env.HORUSPAY_DB.prepare(`
    INSERT INTO chain_sync_state (network, last_error_code)
    VALUES ('TRON', ?)
    ON CONFLICT(network) DO UPDATE SET
      last_error_code = excluded.last_error_code,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  `).bind(code).run();
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil((async () => {
      try {
        const result = await recordConfirmedWalletTransfers(env);
        console.log("HorusPay TRON wallet observation completed", result);
      } catch (error) {
        await noteMonitorFailure(env, error);
        console.error("HorusPay TRON monitor failed", String(error?.message || error));
      }
    })());
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = corsOrigin(request, env);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization, Idempotency-Key",
          "Access-Control-Max-Age": "86400",
          "Vary": "Origin"
        }
      });
    }

    if (url.pathname === "/health" && request.method === "GET") {
      return json({
        ok: true,
        service: SERVICE_NAME,
        apiVersion: 1,
        invoiceEngine: "disabled",
        chainMonitor: "wallet_observation_only"
      }, 200, origin);
    }

    if (url.pathname === "/v1/payment-methods" && request.method === "GET") {
      const receiveAddress = String(env.HORUSPAY_TRON_RECEIVE_ADDRESS || "").trim();
      const addressVerified = await hasValidTronAddressChecksum(receiveAddress);
      const methods = [];

      if (addressVerified) {
        methods.push({
          ...USDT_TRON,
          status: "wallet_observation_only",
          receiveAddress
        });
      }

      return json({
        ok: true,
        methods,
        planned: FUTURE_METHODS,
        note: "The address checksum is valid. The monitor can observe confirmed transfers to this company wallet, but cannot match customer invoices or activate subscriptions."
      }, 200, origin);
    }

    if (url.pathname === "/v1/invoices" && request.method === "POST") {
      return json({
        ok: false,
        code: "INVOICE_ENGINE_NOT_READY",
        error: "Invoice creation remains disabled until unique deposit-address allocation and confirmed payment matching are implemented."
      }, 501, origin);
    }

    return json({ ok: false, code: "NOT_FOUND", error: "Endpoint not found." }, 404, origin);
  }
};
