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

// This checks the Base58 address shape only. Checksum and on-chain ownership
// verification are mandatory before configuring a live receiving address.
function hasTronAddressShape(value) {
  return typeof value === "string" && /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value);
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
      return json({ ok: true, service: SERVICE_NAME, apiVersion: 1, invoiceEngine: "disabled" }, 200, origin);
    }

    if (url.pathname === "/v1/payment-methods" && request.method === "GET") {
      const receiveAddress = String(env.HORUSPAY_TRON_RECEIVE_ADDRESS || "").trim();
      const methods = [];

      if (hasTronAddressShape(receiveAddress)) {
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
        note: "Address shape is checked only. Live payments remain disabled until checksum, ownership, invoice allocation, and on-chain verification are implemented."
      }, 200, origin);
    }

    if (url.pathname === "/v1/invoices" && request.method === "POST") {
      return json({
        ok: false,
        code: "INVOICE_ENGINE_NOT_READY",
        error: "Invoice creation is disabled until unique payment allocation and confirmed on-chain verification are implemented."
      }, 501, origin);
    }

    return json({ ok: false, code: "NOT_FOUND", error: "Endpoint not found." }, 404, origin);
  }
};
