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
  while (leadingZeroes < value.length && value[leadingZeroes] === "1") {
    leadingZeroes++;
  }
  return new Uint8Array([...new Array(leadingZeroes).fill(0), ...decoded]);
}

async function hasValidTronAddressChecksum(value) {
  const decoded = decodeBase58(value);
  if (!decoded || decoded.length !== 25 || decoded[0] !== 0x41) return false;

  const payload = decoded.slice(0, 21);
  const firstHash = await crypto.subtle.digest("SHA-256", payload);
  const secondHash = await crypto.subtle.digest("SHA-256", firstHash);
  const checksum = new Uint8Array(secondHash).slice(0, 4);

  for (let i = 0; i < 4; i++) {
    if (checksum[i] !== decoded[21 + i]) return false;
  }
  return true;
}

function corsOrigin(request, env) {
  const origin = request.headers.get("Origin");
  const allowed = String(env.HORUSPAY_ALLOWED_ORIGIN || "").split(",").map(x => x.trim()).filter(Boolean);
  if (!origin) return "*";
  if (allowed.length === 0) return "null";
  return allowed.includes(origin) ? origin : "null";
}

export default {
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
        chainMonitor: "disabled"
      }, 200, origin);
    }

    if (url.pathname === "/v1/payment-methods" && request.method === "GET") {
      const receiveAddress = String(env.HORUSPAY_TRON_RECEIVE_ADDRESS || "").trim();
      const addressVerified = await hasValidTronAddressChecksum(receiveAddress);
      const methods = [];

      if (addressVerified) {
        methods.push({
          ...USDT_TRON,
          status: "configured_not_live",
          receiveAddress
        });
      }

      return json({
        ok: true,
        methods,
        planned: FUTURE_METHODS,
        note: "The configured address passed Base58Check validation only. Ownership, invoice allocation, and confirmed on-chain payment verification are separate requirements."
      }, 200, origin);
    }

    if (url.pathname === "/v1/invoices" && request.method === "POST") {
      return json({
        ok: false,
        code: "INVOICE_ENGINE_NOT_READY",
        error: "Invoice creation remains disabled until unique deposit-address allocation and confirmed on-chain verification are implemented."
      }, 501, origin);
    }

    return json({ ok: false, code: "NOT_FOUND", error: "Endpoint not found." }, 404, origin);
  }
};
