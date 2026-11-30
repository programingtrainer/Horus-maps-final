const DEFAULT_CONFIG = {
  schemaVersion: 1,
  app: { name: "HorusMaps", minimumSupportedVersion: 1 },
  map: {
    styleUrl: "https://tiles.openfreemap.org/styles/liberty",
    initialZoom: 2.0,
    showBuildings3D: true,
    language: "device"
  },
  features: {
    currentLocation: true,
    search: true,
    nearbyPlaces: true,
    routing: false,
    categories: true
  },
  ui: { showWelcomePanel: true },
  refresh: { intervalSeconds: 300 }
};

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, If-None-Match, Authorization",
  "Access-Control-Max-Age": "86400"
};

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders
    }
  });
}

function normalizeEmailUsername(value) {
  return String(value || "").trim().toLowerCase();
}

function isValidEmailUsername(value) {
  return /^[a-z0-9](?:[a-z0-9._-]{1,22}[a-z0-9])$/.test(value) &&
    !value.includes("..") && !value.includes(".-") &&
    !value.includes("-.");
}

function passwordStrength(password) {
  const groups = [
    /[a-z]/.test(password),
    /[A-Z]/.test(password),
    /[0-9]/.test(password),
    /[^A-Za-z0-9]/.test(password)
  ].filter(Boolean).length;
  if (password.length < 8 || groups < 2) return "weak";
  return password.length >= 12 && groups >= 3 ? "strong" : "medium";
}

function toBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" },
    key,
    256
  );
  return toBase64Url(new Uint8Array(bits));
}

async function readJson(request) {
  const length = Number(request.headers.get("Content-Length") || 0);
  if (length > 8192) throw new Error("Request too large");
  return await request.json();
}

function randomSessionToken() {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function sha256Base64Url(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return toBase64Url(new Uint8Array(digest));
}

async function createSession(env, userId) {
  const token = randomSessionToken();
  const tokenHash = await sha256Base64Url(token);
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  await env.HORUS_USERS.prepare(
    "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), userId, tokenHash, expiresAt).run();
  return { token, expiresAt };
}

async function getAuthenticatedUser(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer ([A-Za-z0-9_-]{40,100})$/);
  if (!match) return null;
  const tokenHash = await sha256Base64Url(match[1]);
  return await env.HORUS_USERS.prepare(
    "SELECT u.id, u.first_name, u.last_name, u.phone, u.email, u.password_hash, u.password_salt, s.token_hash FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? LIMIT 1"
  ).bind(tokenHash, new Date().toISOString()).first();
}


const SEARCH_USER_AGENT = "HorusMaps/0.1 (Android map search; https://github.com/programingtrainer/Horus-maps-final)";

function parseCsvRecord(line) {
  const fields = [];
  let value = "", quoted = false;
  for (let index = 0; index < line.length; index++) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') { value += '"'; index++; }
      else quoted = !quoted;
    } else if (character === "," && !quoted) {
      fields.push(value); value = "";
    } else value += character;
  }
  fields.push(value);
  return fields;
}

async function findAirportsFromOurAirports(latitude, longitude, env) {
  const cacheKey = "horus:airport-catalog:ourairports:v1";
  let csv = "";
  if (env.HORUS_MAPS_CONFIG) {
    try { csv = await env.HORUS_MAPS_CONFIG.get(cacheKey) || ""; }
    catch (error) { console.warn("[HorusFlights] Airport catalog cache read failed", String(error?.message || error).slice(0, 100)); }
  }
  if (!csv) {
    const response = await fetch("https://raw.githubusercontent.com/davidmegginson/ourairports-data/main/airports.csv", {
      headers: { "User-Agent": SEARCH_USER_AGENT, "Accept": "text/csv" },
      signal: AbortSignal.timeout(18000)
    });
    if (!response.ok) throw new Error("OurAirports catalog HTTP " + response.status);
    csv = await response.text();
    if (!csv || csv.length < 1000) throw new Error("OurAirports catalog was empty or truncated");
    if (env.HORUS_MAPS_CONFIG) {
      try { await env.HORUS_MAPS_CONFIG.put(cacheKey, csv, { expirationTtl: 21600 }); }
      catch (error) { console.warn("[HorusFlights] Airport catalog cache write failed", String(error?.message || error).slice(0, 100)); }
    }
  }

  const lines = csv.split(/\r?\n/);
  const headers = parseCsvRecord(lines.shift() || "");
  const column = name => headers.indexOf(name);
  const typeIndex = column("type"), iataIndex = column("iata_code");
  const nameIndex = column("name"), latIndex = column("latitude_deg");
  const lonIndex = column("longitude_deg"), scheduledIndex = column("scheduled_service");
  if ([typeIndex, iataIndex, nameIndex, latIndex, lonIndex].some(index => index < 0)) {
    throw new Error("OurAirports catalog schema is invalid");
  }

  const airports = [];
  for (const line of lines) {
    if (!line) continue;
    const row = parseCsvRecord(line);
    const iataCode = String(row[iataIndex] || "").trim().toUpperCase();
    const type = String(row[typeIndex] || "");
    if (!/^[A-Z]{3}$/.test(iataCode) ||
        !["large_airport", "medium_airport", "small_airport"].includes(type) ||
        (scheduledIndex >= 0 && String(row[scheduledIndex]).toLowerCase() !== "yes")) continue;
    const airportLatitude = Number(row[latIndex]);
    const airportLongitude = Number(row[lonIndex]);
    if (!Number.isFinite(airportLatitude) || !Number.isFinite(airportLongitude)) continue;
    airports.push({
      iataCode,
      name: String(row[nameIndex] || iataCode),
      latitude: airportLatitude,
      longitude: airportLongitude,
      distanceMeters: Math.round(haversineMeters(latitude, longitude, airportLatitude, airportLongitude))
    });
  }
  return airports
    .filter(airport => airport.distanceMeters <= 500000)
    .sort((a, b) => a.distanceMeters - b.distanceMeters)
    .slice(0, 3);
}

async function findNearbyOpenAirportsUncached(latitude, longitude, env) {
  const query = '[out:json][timeout:15];(nwr(around:500000,' + latitude + ',' + longitude + ')["aeroway"~"^(aerodrome|airport)$"]["iata"];);out center tags 150;';
  const attempts = SEARCH_OVERPASS_ENDPOINTS.map(async endpoint => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "User-Agent": SEARCH_USER_AGENT,
        "Accept": "application/json"
      },
      body: "data=" + encodeURIComponent(query),
      signal: AbortSignal.timeout(18000)
    });
    if (!response.ok) throw new Error(new URL(endpoint).hostname + " HTTP " + response.status);
    const payload = await response.json();
    if (!Array.isArray(payload.elements)) throw new Error("Invalid airport data from " + new URL(endpoint).hostname);
    return payload.elements;
  });
  let elements;
  try {
    elements = await Promise.any(attempts);
  } catch (error) {
    const failures = Array.isArray(error?.errors) ? error.errors : [];
    console.warn("[HorusFlights] Overpass airport lookup failed", failures.map(item => String(item?.message || item).slice(0, 90)).join("; ").slice(0, 350));
    try {
      const fallback = await findAirportsFromOurAirports(latitude, longitude, env);
      if (fallback.length) return fallback;
      throw new Error("OurAirports found no scheduled airport within 500 km");
    } catch (fallbackError) {
      console.error("[HorusFlights] Airport fallback failed", String(fallbackError?.message || fallbackError).slice(0, 150));
      throw new Error("تعذر الوصول إلى مصادر بيانات المطارات المفتوحة حاليًا.");
    }
  }
  const seen = new Set();
  const osmAirports = elements.map(item => {
    const tags = item.tags || {};
    const iataCode = String(tags.iata || tags["iata:code"] || "").trim().toUpperCase();
    const latitudeValue = Number(item.lat ?? item.center?.lat);
    const longitudeValue = Number(item.lon ?? item.center?.lon);
    if (!/^[A-Z]{3}$/.test(iataCode) || !Number.isFinite(latitudeValue) ||
        !Number.isFinite(longitudeValue) || tags.access === "private" ||
        tags.military === "yes" || seen.has(iataCode)) return null;
    seen.add(iataCode);
    return {
      iataCode,
      name: String(tags.name || tags["name:en"] || tags["name:ar"] || iataCode),
      latitude: latitudeValue,
      longitude: longitudeValue,
      distanceMeters: Math.round(haversineMeters(latitude, longitude, latitudeValue, longitudeValue))
    };
  }).filter(Boolean).sort((a, b) => a.distanceMeters - b.distanceMeters);

  // Overpass can return HTTP 200 with an empty/incomplete result (for example,
  // when airport IATA tags are missing). Supplement it with the maintained
  // OurAirports catalogue instead of treating that response as authoritative.
  if (osmAirports.length >= 3) return osmAirports.slice(0, 3);
  try {
    const catalogAirports = await findAirportsFromOurAirports(latitude, longitude, env);
    const merged = new Map();
    for (const airport of [...osmAirports, ...catalogAirports]) {
      const current = merged.get(airport.iataCode);
      if (!current || airport.distanceMeters < current.distanceMeters) {
        merged.set(airport.iataCode, airport);
      }
    }
    const results = [...merged.values()]
      .sort((a, b) => a.distanceMeters - b.distanceMeters)
      .slice(0, 3);
    if (results.length) return results;
  } catch (catalogError) {
    console.warn("[HorusFlights] OurAirports catalogue supplement failed", String(catalogError?.message || catalogError).slice(0, 140));
  }

  return osmAirports.slice(0, 3);
}

async function findNearbyAircraftFromAdsbLol(latitude, longitude, radiusNm = 25) {
  const radius = Math.max(5, Math.min(100, Math.round(Number(radiusNm) || 25)));
  const target = new URL("https://api.adsb.lol/v2/point/" +
    encodeURIComponent(latitude) + "/" + encodeURIComponent(longitude) + "/" + radius);
  const response = await fetch(target.toString(), {
    headers: {
      "User-Agent": SEARCH_USER_AGENT,
      "Accept": "application/json"
    },
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new Error("ADSB.lol aircraft lookup HTTP " + response.status);
  const payload = await response.json();
  if (!Array.isArray(payload.ac)) throw new Error("ADSB.lol returned an invalid aircraft payload");

  return payload.ac.map(item => {
    if (item.lat === null || item.lat === undefined || item.lon === null || item.lon === undefined ||
        String(item.lat).trim() === "" || String(item.lon).trim() === "") return null;
    const aircraftLatitude = Number(item.lat);
    const aircraftLongitude = Number(item.lon);
    if (!Number.isFinite(aircraftLatitude) || !Number.isFinite(aircraftLongitude) ||
        aircraftLatitude < -90 || aircraftLatitude > 90 ||
        aircraftLongitude < -180 || aircraftLongitude > 180) return null;
    const altitudeIsGround = String(item.alt_baro || "").toLowerCase() === "ground";
    const altitudeFeet = altitudeIsGround ? null : Number(item.alt_baro);
    const speedKnots = Number(item.gs);
    const trackDegrees = Number(item.track);
    const secondsSinceSeen = Number(item.seen);
    return {
      icao24: String(item.hex || "").trim().toLowerCase(),
      callsign: String(item.flight || "").trim(),
      registration: String(item.r || "").trim(),
      aircraftType: String(item.t || "").trim(),
      latitude: aircraftLatitude,
      longitude: aircraftLongitude,
      altitudeFeet: Number.isFinite(altitudeFeet) ? altitudeFeet : null,
      onGround: altitudeIsGround,
      speedKnots: Number.isFinite(speedKnots) ? speedKnots : null,
      speedKmh: Number.isFinite(speedKnots) ? Math.round(speedKnots * 1.852) : null,
      trackDegrees: Number.isFinite(trackDegrees) ? trackDegrees : null,
      squawk: String(item.squawk || ""),
      secondsSinceSeen: Number.isFinite(secondsSinceSeen) ? secondsSinceSeen : null,
      distanceMeters: Math.round(haversineMeters(latitude, longitude, aircraftLatitude, aircraftLongitude))
    };
  }).filter(Boolean)
    .sort((a, b) => a.distanceMeters - b.distanceMeters)
    .slice(0, 300);
}

async function findNearbyOpenAirports(latitude, longitude, env) {
  const key = "horus:airport-nearby:v2:" + latitude.toFixed(2) + ":" + longitude.toFixed(2);
  if (env.HORUS_MAPS_CONFIG) {
    try {
      const cached = await env.HORUS_MAPS_CONFIG.get(key);
      if (cached) return JSON.parse(cached);
    } catch (error) {
      console.warn("[HorusFlights] Nearby airport cache read failed", String(error?.message || error).slice(0, 100));
    }
  }
  const airports = await findNearbyOpenAirportsUncached(latitude, longitude, env);
  if (env.HORUS_MAPS_CONFIG && airports.length) {
    try { await env.HORUS_MAPS_CONFIG.put(key, JSON.stringify(airports), { expirationTtl: 43200 }); }
    catch (error) { console.warn("[HorusFlights] Nearby airport cache write failed", String(error?.message || error).slice(0, 100)); }
  }
  return airports;
}

function normalizeOagFlight(flight, originAirport, destinationAirport) {
  const elapsedMinutes = Number(flight.ElapsedTime ?? flight.DurationMinutes ?? flight.durationMinutes);
  const durationSeconds = Number.isFinite(elapsedMinutes) && elapsedMinutes > 0
    ? Math.round(elapsedMinutes * 60)
    : 0;
  return {
    flightNumber: String(flight.FlightNumber || flight.flightNumber || flight.FlightNo || ""),
    airline: String(flight.AirlineName || flight.CarrierName || flight.airline?.name || flight.AirlineIata || ""),
    airlineIata: String(flight.AirlineIata || flight.CarrierIata || flight.airline?.iata || ""),
    origin: {
      iataCode: String(flight.DepartureAirport || flight.origin?.iata || originAirport.iataCode),
      name: String(flight.DepartureAirportName || flight.origin?.name || originAirport.name),
      latitude: originAirport.latitude,
      longitude: originAirport.longitude
    },
    destination: {
      iataCode: String(flight.ArrivalAirport || flight.destination?.iata || destinationAirport.iataCode),
      name: String(flight.ArrivalAirportName || flight.destination?.name || destinationAirport.name),
      latitude: destinationAirport.latitude,
      longitude: destinationAirport.longitude
    },
    departure: String(flight.DepartureDateTime || flight.ScheduledDeparture || flight.departure || ""),
    departureUtc: String(flight.DepartureDateTimeUtc || flight.DepartureDateTimeUTC || ""),
    arrival: String(flight.ArrivalDateTime || flight.ScheduledArrival || flight.arrival || ""),
    durationSeconds,
    timezone: String(flight.DepartureTimeZone || flight.TimeZone || ""),
    stops: Math.max(0, Number(flight.Stops || flight.StopCount) || 0),
    via: Array.isArray(flight.IntermediateAirports) ? flight.IntermediateAirports.map(item =>
      String(item.Iata || item.IATA || item.Code || item.Name || "")
    ).filter(Boolean) : [],
    status: String(flight.FlightStatus || flight.Status || flight.status || "جدول مجدول"),
    updatedAt: String(flight.LastUpdated || flight.UpdatedAt || ""),
    source: "OAG Flight Info",
    cargo: false
  };
}

function normalizeIgnavFlight(itinerary, originAirport, destinationAirport, observedAt = "") {
  const outbound = itinerary?.outbound || {};
  const segments = Array.isArray(outbound.segments) ? outbound.segments : [];
  if (!segments.length) return null;
  const first = segments[0] || {};
  const last = segments[segments.length - 1] || {};
  const durationMinutes = Number(outbound.duration_minutes) ||
    segments.reduce((total, segment) => total + (Number(segment.duration_minutes) || 0), 0);
  const flightNumber = [
    String(first.marketing_carrier_code || ""),
    String(first.flight_number || "")
  ].join("").trim();
  return {
    flightNumber,
    airline: String(outbound.carrier || first.operating_carrier_name || first.marketing_carrier_code || "شركة طيران"),
    airlineIata: String(first.marketing_carrier_code || ""),
    origin: {
      iataCode: String(first.departure_airport || originAirport.iataCode),
      name: originAirport.name,
      latitude: originAirport.latitude,
      longitude: originAirport.longitude
    },
    destination: {
      iataCode: String(last.arrival_airport || destinationAirport.iataCode),
      name: destinationAirport.name,
      latitude: destinationAirport.latitude,
      longitude: destinationAirport.longitude
    },
    departure: String(first.departure_time_local || first.departure_time_utc || ""),
    departureUtc: String(first.departure_time_utc || ""),
    arrival: String(last.arrival_time_local || last.arrival_time_utc || ""),
    durationSeconds: Math.max(0, Math.round(durationMinutes * 60)),
    timezone: String(first.departure_timezone || ""),
    stops: Math.max(0, segments.length - 1),
    via: segments.slice(0, -1).map(segment => String(segment.arrival_airport || "")).filter(Boolean),
    status: String(itinerary?.price?.status || "سعر مسترجع من Ignav"),
    updatedAt: String(itinerary?.observed_at || observedAt || ""),
    source: "Ignav",
    cargo: false,
    ignavId: String(itinerary?.ignav_id || "")
  };
}

function normalizeIgnavPriceOffer(itinerary, observedAt = "") {
  const outbound = itinerary?.outbound || {};
  const segments = Array.isArray(outbound.segments) ? outbound.segments : [];
  const first = segments[0] || {};
  const price = Number(itinerary?.price?.amount);
  if (!Number.isFinite(price) || price <= 0) return null;
  return {
    price,
    currency: String(itinerary.price?.currency || "SAR").toUpperCase(),
    airlineIata: String(first.marketing_carrier_code || ""),
    flightNumber: [
      String(first.marketing_carrier_code || ""),
      String(first.flight_number || "")
    ].join("").trim(),
    departureAt: String(first.departure_time_local || first.departure_time_utc || ""),
    stops: Math.max(0, segments.length - 1),
    durationMinutes: Math.max(0, Number(outbound.duration_minutes) || 0),
    foundAt: String(itinerary?.observed_at || observedAt || ""),
    bookingUrl: "",
    ignavId: String(itinerary?.ignav_id || "")
  };
}


async function fetchTravelpayoutsPriceOffers(env, originIata, destinationIata, date) {
  const token = String(env.TRAVELPAYOUTS_API_TOKEN || "").trim();
  if (!token) {
    return {
      offers: [],
      message: "أسعار التذاكر تحتاج مفتاح Travelpayouts Data API. التسجيل مجاني، لكن يجب تفعيل الوصول إلى Aviasales Data API أولًا."
    };
  }
  try {
    const cacheKey = [
      "travelpayouts-flight-prices-v1",
      originIata, destinationIata, date, "USD"
    ].join(":");
    const response = await cachedJson(env, cacheKey, 86400, async () => {
      const target = new URL("https://api.travelpayouts.com/aviasales/v3/prices_for_dates");
      target.searchParams.set("origin", originIata);
      target.searchParams.set("destination", destinationIata);
      target.searchParams.set("departure_at", date);
      target.searchParams.set("one_way", "true");
      target.searchParams.set("direct", "false");
      target.searchParams.set("currency", "USD");
      target.searchParams.set("limit", "30");
      target.searchParams.set("page", "1");
      const result = await fetch(target.toString(), {
        headers: {
          "X-Access-Token": token,
          "Accept": "application/json",
          "User-Agent": SEARCH_USER_AGENT
        },
        signal: AbortSignal.timeout(15000)
      });
      const payload = await result.json().catch(() => ({}));
      return json(payload, result.status);
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.success !== true || !Array.isArray(payload.data)) {
      return {
        offers: [],
        message: response.status === 401
          ? "مفتاح Travelpayouts غير صالح أو لا يملك صلاحية Aviasales Data API."
          : "لم نتمكن من جلب الأسعار الاسترشادية من Travelpayouts حاليًا."
      };
    }
    const offers = payload.data
      .filter(item => item && Number.isFinite(Number(item.price)) && Number(item.price) > 0 && item.actual !== false)
      .slice(0, 10)
      .map(item => {
        let bookingUrl = "";
        if (typeof item.link === "string" && item.link.trim()) {
          try {
            bookingUrl = new URL(item.link, "https://www.aviasales.com").toString();
          } catch (_) {}
        }
        return {
          price: Number(item.price),
          currency: String(item.currency || "USD").toUpperCase(),
          airlineIata: String(item.airline || ""),
          flightNumber: String(item.flight_number || ""),
          departureAt: String(item.departure_at || ""),
          returnAt: String(item.return_at || ""),
          stops: Math.max(0, Number(item.transfers) || 0),
          durationMinutes: Math.max(0, Number(item.duration_to || item.duration) || 0),
          foundAt: String(item.found_at || ""),
          expiresAt: String(item.expires_at || ""),
          bookingUrl
        };
      });
    return {
      offers,
      message: offers.length
        ? "أسعار استرشادية مخزنة من عمليات بحث حديثة على Aviasales؛ قد تتغير ولا تؤكد توفر المقعد. تحقق من السعر النهائي قبل الدفع."
        : "لا توجد أسعار حديثة مخزنة لهذا المسار والتاريخ. هذا لا يعني عدم وجود رحلات أو تذاكر."
    };
  } catch (error) {
    console.warn("[HorusFlights] Travelpayouts price lookup failed", String(error?.message || error).slice(0, 140));
    return {
      offers: [],
      message: "تعذر جلب الأسعار الاسترشادية الآن؛ جداول الرحلات تُعرض بشكل مستقل."
    };
  }
}


const SEARCH_OVERPASS_ENDPOINTS = [
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass-api.de/api/interpreter",
  "https://z.overpass-api.de/api/interpreter",
  "https://lz4.overpass-api.de/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter"
];

function validCoordinate(value, min, max) {
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max ? number : null;
}

function normalizeSearchText(value) {
  return String(value || "").toLocaleLowerCase().normalize("NFD")
    .replace(/[\u064B-\u065F\u0670]/g, "").replace(/[\u0300-\u036f]/g, "")
    .replace(/[أإآٱ]/g, "ا").replace(/[ىي]/g, "ي").replace(/ة/g, "ه").replace(/ـ/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
}

const GEOGRAPHIC_ALIASES = new Map();
for (const [canonical, aliases] of [
  ["United States", ["امريكا", "الولايات المتحدة", "الولايات المتحده", "الولايات المتحده الامريكيه", "الولايات المتحدة الامريكية", "usa", "u s a", "us", "america", "united states", "united states of america"]],
  ["United Kingdom", ["بريطانيا", "المملكة المتحدة", "المملكه المتحده", "انجلترا", "uk", "u k", "britain", "great britain", "united kingdom"]],
  ["Saudi Arabia", ["السعودية", "السعوديه", "المملكة العربية السعودية", "المملكه العربيه السعوديه", "saudi", "ksa", "saudi arabia"]],
  ["United Arab Emirates", ["الامارات", "الإمارات", "الامارات العربية المتحدة", "الامارات العربيه المتحده", "uae", "united arab emirates"]],
  ["Egypt", ["مصر", "egypt"]], ["Türkiye", ["تركيا", "turkey", "turkiye", "türkiye"]],
  ["Russia", ["روسيا", "russia"]], ["China", ["الصين", "china"]], ["Japan", ["اليابان", "japan"]],
  ["Germany", ["المانيا", "ألمانيا", "germany"]], ["France", ["فرنسا", "france"]],
  ["Canada", ["كندا", "canada"]], ["Australia", ["استراليا", "أستراليا", "australia"]]
]) for (const alias of aliases) GEOGRAPHIC_ALIASES.set(normalizeSearchText(alias), canonical);

function geographicQueryVariants(query) {
  const raw = String(query || "").trim();
  const normalized = normalizeSearchText(raw);
  let canonical = GEOGRAPHIC_ALIASES.get(normalized);
  if (!canonical && normalized.length >= 5) {
    for (const [alias, country] of GEOGRAPHIC_ALIASES) {
      if (alias.length >= 5 && levenshteinDistance(normalized, alias) <= 1) { canonical = country; break; }
    }
  }
  // Keep the original phrase first, then try the place name without a generic
  // Arabic/English feature prefix. This helps village, lane, school and street
  // searches where the provider indexes the proper name separately.
  const stripped = raw.replace(/^(?:(?:قرية|القرية|نجع|عزبة|شارع|طريق|حي|حارة|مدرسة|جامعة|village|street|road|school|university)\s+)/iu, "").trim();
  const candidates = canonical ? [canonical, raw, stripped] : [raw, stripped];
  return [...new Set(candidates.map(value => String(value || "").trim()).filter(value => value.length >= 2))].slice(0, 4);
}

function levenshteinDistance(left, right) {
  const a = Array.from(left), b = Array.from(right);
  if (Math.abs(a.length - b.length) > 2) return 3;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = current;
  }
  return previous[b.length];
}

const KNOWN_SEARCH_WORDS = ["carrefour", "panda", "danube", "othaim", "nahdi", "lulu", "walmart", "tesco", "aldi", "lidl", "costco"];
function correctKnownSearchTerms(query) {
  return String(query || "").replace(/[\p{L}\p{N}]+/gu, token => {
    const normalized = normalizeSearchText(token);
    for (const canonical of KNOWN_SEARCH_WORDS) {
      const distance = levenshteinDistance(normalized, canonical);
      if (normalized === canonical || (normalized.length >= 4 && distance <= 1) || (canonical.length >= 8 && normalized.length >= canonical.length - 2 && distance <= 2)) return canonical;
    }
    return token;
  });
}
function escapeOverpassRegex(value) {
  return String(value || "")
    .trim()
    .slice(0, 64)
    .replace(/[.*+?^${}()|[\]\\]/g, character => String.fromCharCode(92) + character);
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const radians = value => value * Math.PI / 180;
  const dLat = radians(lat2 - lat1);
  const dLon = radians(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function fetchValhallaRoute(originLat, originLon, destinationLat, destinationLon, costing) {
  const response = await fetch("https://valhalla1.openstreetmap.de/route", {
    method: "POST",
    headers: {
      "User-Agent": SEARCH_USER_AGENT,
      "Content-Type": "application/json",
      "Accept": "application/json"
    },
    body: JSON.stringify({
      locations: [
        { lat: originLat, lon: originLon, type: "break" },
        { lat: destinationLat, lon: destinationLon, type: "break" }
      ],
      costing,
      units: "kilometers",
      directions_options: { units: "kilometers" }
    }),
    signal: AbortSignal.timeout(18000)
  });
  if (!response.ok) throw new Error("Valhalla " + costing + " router HTTP " + response.status);
  const payload = await response.json();
  const leg = payload.trip?.legs?.[0];
  if (!leg?.shape) throw new Error("Valhalla returned no " + costing + " route");

  const decodePolyline6 = encoded => {
    let index = 0, latitude = 0, longitude = 0;
    const coordinates = [];
    const readValue = () => {
      let result = 0, shift = 0, byte;
      do {
        if (index >= encoded.length) throw new Error("Invalid route geometry");
        byte = encoded.charCodeAt(index++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20);
      return (result & 1) ? ~(result >> 1) : (result >> 1);
    };
    while (index < encoded.length) {
      latitude += readValue();
      longitude += readValue();
      coordinates.push([longitude / 1e6, latitude / 1e6]);
    }
    return coordinates;
  };

  const geometry = { type: "LineString", coordinates: decodePolyline6(leg.shape) };
  const cumulativeDistances = [0];
  for (let index = 1; index < geometry.coordinates.length; index++) {
    const left = geometry.coordinates[index - 1];
    const right = geometry.coordinates[index];
    cumulativeDistances.push(
      cumulativeDistances[index - 1] +
      haversineMeters(left[1], left[0], right[1], right[0])
    );
  }

  const valhallaTypes = {
    1: ["depart", ""], 2: ["depart", "right"], 3: ["depart", "left"],
    4: ["arrive", ""], 5: ["arrive", "right"], 6: ["arrive", "left"],
    7: ["continue", ""], 8: ["continue", ""], 9: ["turn", "slight_right"],
    10: ["turn", "right"], 11: ["turn", "sharp_right"], 12: ["turn", "uturn"],
    13: ["turn", "uturn"], 14: ["turn", "sharp_left"], 15: ["turn", "left"],
    16: ["turn", "slight_left"], 17: ["ramp", "straight"], 18: ["ramp", "right"],
    19: ["ramp", "left"], 20: ["exit", "right"], 21: ["exit", "left"],
    22: ["continue", "straight"], 23: ["continue", "right"], 24: ["continue", "left"],
    25: ["merge", ""], 26: ["roundabout", "enter"], 27: ["roundabout", "exit"],
    28: ["ferry", "enter"], 29: ["ferry", "exit"]
  };
  const steps = (leg.maneuvers || []).map(maneuver => {
    const shapeIndex = Math.max(0, Math.min(Number(maneuver.begin_shape_index) || 0, geometry.coordinates.length - 1));
    const [type, modifier] = valhallaTypes[Number(maneuver.type)] || ["continue", ""];
    const coordinate = geometry.coordinates[shapeIndex] || [NaN, NaN];
    return {
      type,
      modifier,
      name: Array.isArray(maneuver.street_names) ? maneuver.street_names.join(" / ") : "",
      instruction: String(maneuver.instruction || ""),
      distanceFromStartMeters: Math.round(cumulativeDistances[shapeIndex] || 0),
      distanceMeters: Math.round((Number(maneuver.length) || 0) * 1000),
      durationSeconds: Math.round(Number(maneuver.time) || 0),
      longitude: Number(coordinate[0]),
      latitude: Number(coordinate[1])
    };
  }).filter(step => Number.isFinite(step.latitude) && Number.isFinite(step.longitude));

  const distanceMeters = Number(leg.summary?.length) * 1000;
  const durationSeconds = Number(leg.summary?.time);
  if (!Number.isFinite(distanceMeters) || !Number.isFinite(durationSeconds) || geometry.coordinates.length < 2) {
    throw new Error("Valhalla returned incomplete " + costing + " route data");
  }
  return {
    distanceMeters,
    durationSeconds,
    geometry,
    steps,
    provider: "Valhalla"
  };
}

async function cachedJson(env, cacheKey, ttlSeconds, producer) {
  const key = "horus:search-cache:v1:" + cacheKey;
  if (env.HORUS_MAPS_CONFIG) {
    try {
      const cached = await env.HORUS_MAPS_CONFIG.get(key);
      if (cached) return json(JSON.parse(cached));
    } catch (error) {
      console.warn("[HorusSearch] Cache read failed", String(error?.message || error).slice(0, 120));
    }
  }
  const response = await producer();
  if (response.ok && env.HORUS_MAPS_CONFIG) {
    try {
      const payload = await response.clone().text();
      await env.HORUS_MAPS_CONFIG.put(key, payload, { expirationTtl: ttlSeconds });
    } catch (error) {
      console.warn("[HorusSearch] Cache write failed", String(error?.message || error).slice(0, 120));
    }
  }
  return response;
}

function searchNamePattern(query, category) {
  const value = correctKnownSearchTerms(String(query || "").trim());
  if (!value) return "";
  if (/بنده|panda/i.test(value)) return "بنده|Panda|Panda Hypermarket";
  if (/كارفور|carrefour/i.test(value)) return "كارفور|Carrefour";
  if (/لولو|lulu/i.test(value)) return "لولو|Lulu";
  if (/دانوب|danube/i.test(value)) return "دانوب|Danube";
  if (/العثيم|othaim/i.test(value)) return "العثيم|Othaim";
  if (/النهدي|nahdi/i.test(value)) return "النهدي|Nahdi|Al Nahdi";
  const variants = category === "mosque" ? [value, "مسجد " + value, "جامع " + value] : [value];
  return variants.map(escapeOverpassRegex).filter(Boolean).join("|");
}

function overpassSelectors(category, query) {
  const namePattern = searchNamePattern(query, category);
  const nameFilter = namePattern
    ? '[~"^(name|name:ar|name:en|brand|brand:ar|brand:en)$"~"' + namePattern + '",i]'
    : "";
  if (category === "mosque") {
    return [
      'nwr(around:RADIUS,LAT,LON)["amenity"="place_of_worship"]["religion"~"muslim|islam",i]' + nameFilter + ';',
      'nwr(around:RADIUS,LAT,LON)["building"="mosque"]' + nameFilter + ';'
    ];
  }
  if (category === "supermarket") {
    return [
      'nwr(around:RADIUS,LAT,LON)["shop"~"supermarket|convenience|department_store"]' + nameFilter + ';'
    ];
  }
  if (category === "pharmacy") {
    return [
      'nwr(around:RADIUS,LAT,LON)["amenity"="pharmacy"]' + nameFilter + ';',
      'nwr(around:RADIUS,LAT,LON)["shop"="chemist"]' + nameFilter + ';'
    ];
  }
  if (category === "hospital") {
    return [
      'nwr(around:RADIUS,LAT,LON)["amenity"="hospital"]' + nameFilter + ';',
      'nwr(around:RADIUS,LAT,LON)["healthcare"="hospital"]' + nameFilter + ';'
    ];
  }
  if (category === "restaurant") {
    return [
      'nwr(around:RADIUS,LAT,LON)["amenity"="restaurant"]' + nameFilter + ';',
      'nwr(around:RADIUS,LAT,LON)["amenity"="fast_food"]' + nameFilter + ';'
    ];
  }
  if (category === "fuel") {
    return ['nwr(around:RADIUS,LAT,LON)["amenity"="fuel"]' + nameFilter + ';'];
  }
  return [];
}

const COUNTRY_ISO_CODES = {
  "United States": "US",
  "United Kingdom": "GB",
  "Saudi Arabia": "SA",
  "United Arab Emirates": "AE",
  "Egypt": "EG",
  "Türkiye": "TR",
  "Russia": "RU",
  "China": "CN",
  "Japan": "JP",
  "Germany": "DE",
  "France": "FR",
  "Canada": "CA",
  "Australia": "AU"
};
const COUNTRY_CENTERS = {
  US: [39.8, -98.5], GB: [54.0, -2.0], SA: [24.0, 45.0], AE: [24.0, 54.0],
  EG: [26.8, 30.8], TR: [39.0, 35.0], RU: [60.0, 100.0], CN: [35.0, 103.0],
  JP: [36.0, 138.0], DE: [51.0, 10.0], FR: [46.0, 2.0], CA: [56.0, -106.0],
  AU: [-25.0, 133.0]
};

const COUNTRY_NAMES = {
  SA: "السعودية", EG: "مصر", QA: "قطر", AE: "الإمارات", KW: "الكويت",
  BH: "البحرين", OM: "عُمان", JO: "الأردن", LB: "لبنان", IQ: "العراق",
  US: "الولايات المتحدة", GB: "المملكة المتحدة", CA: "كندا", AU: "أستراليا",
  DE: "ألمانيا", FR: "فرنسا", TR: "تركيا", CN: "الصين", JP: "اليابان",
  RU: "روسيا", IN: "الهند", PK: "باكستان", BD: "بنغلاديش", IT: "إيطاليا",
  ES: "إسبانيا", NL: "هولندا", BR: "البرازيل", MX: "المكسيك"
};

function countryNameFromCode(code) {
  const normalized = String(code || "").toUpperCase();
  return COUNTRY_NAMES[normalized] || normalized;
}

async function resolveCountryScope(query) {
  const words = String(query || "").trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return null;
  const connectors = new Set(["in", "داخل", "في", "ب", "بدولة", "دوله"]);
  for (let count = Math.min(4, words.length - 1); count >= 1; count--) {
    let suffixWords = words.slice(-count);
    while (suffixWords.length && connectors.has(normalizeSearchText(suffixWords[0]))) suffixWords = suffixWords.slice(1);
    if (!suffixWords.length) continue;
    const suffix = suffixWords.join(" ");
    const normalizedSuffix = normalizeSearchText(suffix);
    let canonicalCountry = GEOGRAPHIC_ALIASES.get(normalizedSuffix);
    if (!canonicalCountry && normalizedSuffix.length >= 5) {
      for (const [alias, canonical] of GEOGRAPHIC_ALIASES) {
        if (alias.length >= 5 && levenshteinDistance(normalizedSuffix, alias) <= 1) {
          canonicalCountry = canonical;
          break;
        }
      }
    }
    const knownCode = canonicalCountry ? COUNTRY_ISO_CODES[canonicalCountry] : null;
    if (knownCode) {
      const center = COUNTRY_CENTERS[knownCode] || [NaN, NaN];
      return {
        countryCode: knownCode,
        query: words.slice(0, words.length - count).join(" ").replace(/\\b(in)\\s*$/i, "").trim(),
        matchedWords: suffixWords.length,
        latitude: center[0],
        longitude: center[1]
      };
    }
    const target = new URL("https://photon.komoot.io/api/");
    target.searchParams.set("q", suffix);
    target.searchParams.set("limit", "8");
    target.searchParams.set("lang", /[\u0600-\u06FF]/.test(suffix) ? "ar" : "en");
    target.searchParams.set("layer", "country");
    try {
      const response = await fetch(target.toString(), {
        headers: { "User-Agent": SEARCH_USER_AGENT, "Accept": "application/geo+json, application/json" },
        signal: AbortSignal.timeout(6500)
      });
      if (!response.ok) continue;
      const payload = await response.json();
      const feature = (payload.features || []).find(item => {
        const p = item.properties || {};
        const type = String(p.type || p.layer || "").toLowerCase();
        const osmCountry = String(p.osm_key || "").toLowerCase() === "place" && String(p.osm_value || "").toLowerCase() === "country";
        const name = normalizeSearchText(p.name || "");
        return (type === "country" || osmCountry) &&
          (name === normalizeSearchText(suffix) || normalizeSearchText(p.country || "") === normalizeSearchText(suffix));
      });
      if (!feature) continue;
      const p = feature.properties || {};
      const code = String(p.countrycode || "").toUpperCase();
      const coordinates = feature.geometry?.coordinates || [];
      if (!/^[A-Z]{2}$/.test(code)) continue;
      return {
        countryCode: code,
        query: words.slice(0, words.length - count).join(" ").replace(/\b(in)\s*$/i, "").trim(),
        matchedWords: suffixWords.length,
        latitude: Number(coordinates[1]),
        longitude: Number(coordinates[0])
      };
    } catch (error) {
      console.warn("[HorusSearch] Country scope resolution failed", String(error?.message || error).slice(0, 100));
    }
  }
  return null;
}

let nominatimQueue = Promise.resolve();
let nominatimLastStartedAt = 0;

async function fetchNominatim(url, options) {
  let release;
  const previous = nominatimQueue;
  nominatimQueue = new Promise(resolve => { release = resolve; });
  await previous;
  const wait = Math.max(0, 1000 - (Date.now() - nominatimLastStartedAt));
  if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
  nominatimLastStartedAt = Date.now();
  try {
    return await fetch(url, options);
  } finally {
    release();
  }
}

async function resolvePlaceScope(query, nearLat, nearLon) {
  const value = String(query || "").trim().slice(0, 100);
  if (value.length < 2) return null;

  const target = new URL("https://nominatim.openstreetmap.org/search");
  target.searchParams.set("q", value);
  target.searchParams.set("format", "jsonv2");
  target.searchParams.set("addressdetails", "1");
  target.searchParams.set("limit", "8");
  target.searchParams.set("accept-language", "ar,en");
  if (Number.isFinite(nearLat) && Number.isFinite(nearLon)) {
    const delta = 4;
    target.searchParams.set("viewbox", [
      nearLon - delta, nearLat + delta, nearLon + delta, nearLat - delta
    ].join(","));
  }

  try {
    const response = await fetchNominatim(target.toString(), {
      headers: { "User-Agent": SEARCH_USER_AGENT, "Accept": "application/json" },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) return null;
    const payload = await response.json();
    const allowedTypes = new Set([
      "city", "town", "village", "hamlet", "suburb", "neighbourhood", "quarter",
      "district", "county", "state", "province", "municipality", "administrative",
      "locality", "isolated_dwelling", "borough", "residential", "primary",
      "secondary", "tertiary", "unclassified", "service", "pedestrian",
      "living_street", "road"
    ]);
    const validPlace = item => {
      const category = String(item.class || item.category || "").toLowerCase();
      const type = String(item.type || "").toLowerCase();
      return ["place", "boundary", "highway"].includes(category) && allowedTypes.has(type) &&
        /^[a-z]{2}$/i.test(String(item.address?.country_code || ""));
    };
    const candidates = (Array.isArray(payload) ? payload : []).filter(validPlace);
    const normalizedQuery = normalizeSearchText(value);
    const candidate = candidates.find(item =>
      normalizeSearchText(item.name || "") === normalizedQuery
    ) || candidates[0];
    if (!candidate) return null;

    const bbox = Array.isArray(candidate.boundingbox) ? candidate.boundingbox.map(Number) : [];
    const bounds = bbox.length === 4 && bbox.every(Number.isFinite)
      ? { south: bbox[0], north: bbox[1], west: bbox[2], east: bbox[3] }
      : null;
    const latitude = Number(candidate.lat);
    const longitude = Number(candidate.lon);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;

    return {
      countryCode: String(candidate.address.country_code).toUpperCase(),
      latitude,
      longitude,
      bounds,
      osmType: String(candidate.osm_type || "").toLowerCase(),
      osmId: String(candidate.osm_id || ""),
      category: String(candidate.class || "").toLowerCase(),
      type: String(candidate.type || "").toLowerCase(),
      name: String(candidate.name || candidate.display_name || value)
    };
  } catch (error) {
    console.warn("[HorusSearch] Place scope resolution failed", String(error?.message || error).slice(0, 140));
    return null;
  }
}

async function findNearestRailStation(latitude, longitude, radiusMeters = 50000, env) {
  const key = "horus:rail-nearby:v2:" + latitude.toFixed(2) + ":" + longitude.toFixed(2) + ":" + radiusMeters;
  if (env?.HORUS_MAPS_CONFIG) {
    try {
      const cached = await env.HORUS_MAPS_CONFIG.get(key);
      if (cached) return JSON.parse(cached);
    } catch (error) {
      console.warn("[HorusTransit] Rail cache read failed", String(error?.message || error).slice(0, 100));
    }
  }
  const stations = await findNearestRailStationUncached(latitude, longitude, radiusMeters);
  if (env?.HORUS_MAPS_CONFIG && stations.length) {
    try { await env.HORUS_MAPS_CONFIG.put(key, JSON.stringify(stations), { expirationTtl: 21600 }); }
    catch (error) { console.warn("[HorusTransit] Rail cache write failed", String(error?.message || error).slice(0, 100)); }
  }
  return stations;
}


async function queryOverpassPlaceScope(scope, category) {
  const isRelationArea = scope.osmType === "relation" && /^\d+$/.test(scope.osmId) && scope.category === "boundary";
  let selectors;
  let overpassQuery;

  if (isRelationArea) {
    const areaId = Number(scope.osmId) + 3600000000;
    selectors = overpassSelectors(category, "")
      .map(item => item.replaceAll("nwr(around:RADIUS,LAT,LON)", "nwr(area.searchArea)"))
      .join("\n");
    overpassQuery = '[out:json][timeout:12];area(' + areaId + ')->.searchArea;(' + selectors + ');out center tags 100;';
  } else if (scope.bounds) {
    const { south, north, west, east } = scope.bounds;
    selectors = overpassSelectors(category, "")
      .map(item => item.replaceAll("nwr(around:RADIUS,LAT,LON)", "nwr(" + south + "," + west + "," + north + "," + east + ")"))
      .join("\n");
    overpassQuery = '[out:json][timeout:12];(' + selectors + ');out center tags 100;';
  } else {
    const radius = scope.type === "city" || scope.type === "town" ? 12000 : 4500;
    return await queryOverpass(scope.latitude, scope.longitude, scope.countryCode, category, "", radius);
  }

  const attempts = SEARCH_OVERPASS_ENDPOINTS.map(async endpoint => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "User-Agent": SEARCH_USER_AGENT
      },
      body: "data=" + encodeURIComponent(overpassQuery),
      signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) throw new Error(new URL(endpoint).hostname + " HTTP " + response.status);
    const data = await response.json();
    if (!Array.isArray(data.elements)) throw new Error(new URL(endpoint).hostname + " returned invalid data");
    return data.elements;
  });
  try {
    return await Promise.any(attempts);
  } catch (error) {
    const failures = Array.isArray(error?.errors) ? error.errors : [];
    const details = failures.map(item => String(item?.message || item).slice(0, 100)).join("; ");
    throw new Error(details || "Place-scope Overpass search unavailable");
  }
}

async function queryPhotonGlobal(category, query, centerLat, centerLon) {
  const tags = PHOTON_TAGS[category] || [];
  const searchText = photonSearchText(correctKnownSearchTerms(query));
  if (!tags.length) return [];

  const attempts = tags.flatMap(tag => [true, false].map(async useLocationBias => {
    const target = new URL("https://photon.komoot.io/api/");
    target.searchParams.set("limit", "50");
    target.searchParams.set("lang", "en");
    if (useLocationBias) {
      target.searchParams.set("lat", String(centerLat));
      target.searchParams.set("lon", String(centerLon));
      target.searchParams.set("distance_sort", "true");
      target.searchParams.set("location_bias_scale", "0.1");
    }
    if (searchText) {
      target.searchParams.set("q", searchText);
      target.searchParams.set("osm_tag", tag);
    } else {
      const [key, value] = tag.split(":");
      target.searchParams.set("include", "osm." + key + "." + value);
    }
    const response = await fetch(target.toString(), {
      headers: { "User-Agent": SEARCH_USER_AGENT, "Accept": "application/geo+json, application/json" },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error("Photon global search HTTP " + response.status);
    const payload = await response.json();
    if (!Array.isArray(payload.features)) throw new Error("Photon global search returned invalid data");
    return payload.features;
  }));

  // Brand searches can be missing from a strict OSM category even when the
  // place is indexed by Photon. Add one unfiltered text lookup as a fallback.
  if (searchText) {
    attempts.push((async () => {
      const target = new URL("https://photon.komoot.io/api/");
      target.searchParams.set("q", searchText);
      target.searchParams.set("limit", "50");
      target.searchParams.set("lang", "en");
      const response = await fetch(target.toString(), {
        headers: { "User-Agent": SEARCH_USER_AGENT, "Accept": "application/geo+json, application/json" },
        signal: AbortSignal.timeout(8000)
      });
      if (!response.ok) throw new Error("Photon global text fallback HTTP " + response.status);
      const payload = await response.json();
      if (!Array.isArray(payload.features)) throw new Error("Photon global text fallback returned invalid data");
      return payload.features;
    })());
  }

  const settled = await Promise.allSettled(attempts);
  const seen = new Set();
  const elements = [];
  for (const result of settled) {
    if (result.status !== "fulfilled") continue;
    for (const feature of result.value) {
      const properties = feature.properties || {};
      const coordinates = feature.geometry?.coordinates || [];
      const lat = Number(coordinates[1]), lon = Number(coordinates[0]);
      const osmType = String(properties.osm_type || "N");
      const osmId = String(properties.osm_id || "");
      const id = osmType + "/" + osmId;
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !osmId || seen.has(id)) continue;
      seen.add(id);
      const tagsForElement = { ...(properties.extra || {}) };
      if (properties.name) tagsForElement.name = properties.name;
      if (properties.brand) tagsForElement.brand = properties.brand;
      if (properties.city || properties.town || properties.village) tagsForElement["addr:city"] = properties.city || properties.town || properties.village;
      if (properties.state) tagsForElement["addr:state"] = properties.state;
      if (properties.country) tagsForElement["addr:country"] = properties.country;
      if (properties.suburb || properties.district) tagsForElement["addr:suburb"] = properties.suburb || properties.district;
      if (properties.countrycode) tagsForElement["addr:country_code"] = properties.countrycode;
      if (properties.osm_key && properties.osm_value) tagsForElement[properties.osm_key] = properties.osm_value;
      elements.push({
        type: osmType === "W" ? "way" : osmType === "R" ? "relation" : "node",
        id: osmId,
        lat,
        lon,
        tags: tagsForElement
      });
    }
  }
  console.info("[HorusSearch] Global Photon fallback completed", category, elements.length);
  return elements;
}

async function queryNominatimPlaces(category, query, centerLat, centerLon, options = {}) {
  const target = new URL("https://nominatim.openstreetmap.org/search");
  target.searchParams.set("format", "jsonv2");
  target.searchParams.set("addressdetails", "1");
  target.searchParams.set("extratags", "1");
  target.searchParams.set("namedetails", "1");
  target.searchParams.set("limit", "30");
  target.searchParams.set("accept-language", "ar,en");
  target.searchParams.set("layer", "poi");

  const searchText = photonSearchText(correctKnownSearchTerms(query));
  const amenityByCategory = {
    mosque: "place_of_worship",
    hospital: "hospital",
    pharmacy: "pharmacy",
    restaurant: "restaurant",
    fuel: "fuel"
  };

  if (searchText) {
    target.searchParams.set("q", searchText);
  } else if (amenityByCategory[category]) {
    target.searchParams.set("amenity", amenityByCategory[category]);
  } else if (category === "supermarket") {
    // Nominatim maps the special phrase "supermarket" to shop=supermarket.
    target.searchParams.set("q", "supermarket");
  }

  if (options.countryCode) {
    target.searchParams.set("countrycodes", String(options.countryCode).toLowerCase());
  }

  const bounds = options.bounds;
  if (bounds) {
    target.searchParams.set("viewbox", [bounds.west, bounds.north, bounds.east, bounds.south].join(","));
    target.searchParams.set("bounded", "1");
  } else if (!options.countryCode && Number.isFinite(centerLat) && Number.isFinite(centerLon)) {
    const latDelta = 0.25;
    const lonDelta = 0.25 / Math.max(0.2, Math.cos(centerLat * Math.PI / 180));
    target.searchParams.set("viewbox", [
      centerLon - lonDelta, centerLat + latDelta, centerLon + lonDelta, centerLat - latDelta
    ].join(","));
    target.searchParams.set("bounded", "1");
  }

  const response = await fetchNominatim(target.toString(), {
    headers: { "User-Agent": SEARCH_USER_AGENT, "Accept": "application/json" },
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error("Nominatim POI fallback HTTP " + response.status);
  const payload = await response.json();
  if (!Array.isArray(payload)) throw new Error("Nominatim POI fallback returned invalid data");

  const elements = [];
  for (const item of payload) {
    const itemClass = String(item.class || item.category || "").toLowerCase();
    const itemType = String(item.type || "").toLowerCase();
    const extra = item.extratags || {};
    const address = item.address || {};
    let matchesCategory = false;
    if (category === "mosque") {
      matchesCategory = (itemClass === "amenity" && itemType === "place_of_worship" &&
        (!extra.religion || /muslim|islam/i.test(String(extra.religion)))) ||
        (itemClass === "building" && itemType === "mosque");
    } else if (category === "supermarket") {
      matchesCategory = itemClass === "shop" && ["supermarket", "convenience", "department_store"].includes(itemType);
    } else if (category === "hospital") {
      matchesCategory = (itemClass === "amenity" && itemType === "hospital") ||
        (itemClass === "healthcare" && itemType === "hospital");
    } else if (category === "pharmacy") {
      matchesCategory = (itemClass === "amenity" && itemType === "pharmacy") ||
        (itemClass === "shop" && itemType === "chemist");
    } else if (category === "restaurant") {
      matchesCategory = itemClass === "amenity" && ["restaurant", "fast_food"].includes(itemType);
    } else if (category === "fuel") {
      matchesCategory = itemClass === "amenity" && itemType === "fuel";
    }
    if (!matchesCategory) continue;

    const lat = Number(item.lat), lon = Number(item.lon);
    const osmId = String(item.osm_id || "");
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !osmId) continue;
    const osmType = String(item.osm_type || "node").toLowerCase();
    const tags = { ...extra };
    const name = String(item.name || item.namedetails?.name || item.display_name?.split(",")[0] || "مكان بدون اسم");
    tags.name = name;
    if (extra.brand) tags.brand = extra.brand;
    if (address.road) tags["addr:street"] = address.road;
    if (address.suburb || address.neighbourhood || address.quarter) tags["addr:suburb"] = address.suburb || address.neighbourhood || address.quarter;
    if (address.city || address.town || address.village) tags["addr:city"] = address.city || address.town || address.village;
    if (address.state || address.county) tags["addr:state"] = address.state || address.county;
    if (address.country) tags["addr:country"] = address.country;
    if (address.country_code) tags["addr:country_code"] = address.country_code;
    elements.push({
      type: osmType === "way" ? "way" : osmType === "relation" ? "relation" : "node",
      id: osmId,
      lat,
      lon,
      tags
    });
  }

  console.info("[HorusSearch] Nominatim POI fallback completed", category, elements.length);
  return elements;
}

async function collectProviderResults(label, providers) {
  for (const provider of providers) {
    try {
      const result = await provider();
      if (Array.isArray(result) && result.length > 0) return result;
    } catch (error) {
      console.warn("[HorusSearch] " + label + " provider failed", String(error?.message || error).slice(0, 140));
    }
  }
  return [];
}

async function queryPhotonCountry(countryCode, category, query, centerLat, centerLon) {
  const tags = PHOTON_TAGS[category] || [];
  const searchText = photonSearchText(correctKnownSearchTerms(query));
  if (!tags.length) return [];
  const attempts = tags.map(async tag => {
    const target = new URL("https://photon.komoot.io/api/");
    target.searchParams.set("countrycode", countryCode.toUpperCase());
    target.searchParams.set("limit", "50");
    target.searchParams.set("lang", "en");
    if (searchText) {
      target.searchParams.set("q", searchText);
      target.searchParams.set("osm_tag", tag);
    } else {
      const [key, value] = tag.split(":");
      target.searchParams.set("include", "osm." + key + "." + value);
    }
    const response = await fetch(target.toString(), {
      headers: { "User-Agent": SEARCH_USER_AGENT, "Accept": "application/geo+json, application/json" },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error("Photon country search HTTP " + response.status);
    const payload = await response.json();
    if (!Array.isArray(payload.features)) throw new Error("Photon country search returned invalid data");
    return payload.features;
  });
  const settled = await Promise.allSettled(attempts);
  const seen = new Set();
  const elements = [];
  for (const result of settled) {
    if (result.status !== "fulfilled") continue;
    for (const feature of result.value) {
      const properties = feature.properties || {};
      if (String(properties.countrycode || "").toUpperCase() !== countryCode) continue;
      const coordinates = feature.geometry?.coordinates || [];
      const lat = Number(coordinates[1]), lon = Number(coordinates[0]);
      const osmType = String(properties.osm_type || "N");
      const osmId = String(properties.osm_id || "");
      const id = osmType + "/" + osmId;
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !osmId || seen.has(id)) continue;
      seen.add(id);
      const tagsForElement = { ...(properties.extra || {}) };
      if (properties.name) tagsForElement.name = properties.name;
      if (properties.brand) tagsForElement.brand = properties.brand;
      if (properties.city || properties.town || properties.village) tagsForElement["addr:city"] = properties.city || properties.town || properties.village;
      if (properties.state || properties.county) tagsForElement["addr:state"] = properties.state || properties.county;
      if (properties.country) tagsForElement["addr:country"] = properties.country;
      if (properties.suburb || properties.district) tagsForElement["addr:suburb"] = properties.suburb || properties.district;
      if (properties.osm_key && properties.osm_value) tagsForElement[properties.osm_key] = properties.osm_value;
      elements.push({
        type: osmType === "W" ? "way" : osmType === "R" ? "relation" : "node",
        id: osmId,
        lat,
        lon,
        tags: tagsForElement
      });
    }
  }
  console.info("[HorusSearch] Photon country fallback completed", countryCode, category, elements.length);
  return elements;
}

async function queryOverpassCountry(countryCode, category, query) {
  const selectors = overpassSelectors(category, query)
    .map(item => item.replaceAll("nwr(around:RADIUS,LAT,LON)", "nwr(area.searchArea)"))
    .join("\n");
  const overpassQuery = '[out:json][timeout:12];area["ISO3166-1"="' + countryCode + '"]["admin_level"="2"]->.searchArea;(' + selectors + ');out center tags 80;';
  const attempts = SEARCH_OVERPASS_ENDPOINTS.map(async endpoint => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "User-Agent": SEARCH_USER_AGENT
      },
      body: "data=" + encodeURIComponent(overpassQuery),
      signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) throw new Error(new URL(endpoint).hostname + " HTTP " + response.status);
    const data = await response.json();
    if (!Array.isArray(data.elements)) throw new Error(new URL(endpoint).hostname + " returned invalid data");
    return data.elements;
  });
  try {
    return await Promise.any(attempts);
  } catch (error) {
    const failures = Array.isArray(error?.errors) ? error.errors : [];
    const details = failures.map(item => String(item?.message || item).slice(0, 100)).join("; ");
    throw new Error(details || "Country-wide Overpass search unavailable");
  }
}

async function findNearestRailStationFromTransitous(latitude, longitude, radiusMeters) {
  const latitudeDelta = radiusMeters / 111320;
  const longitudeDelta = radiusMeters / (111320 * Math.max(0.2, Math.cos(latitude * Math.PI / 180)));
  const target = new URL("https://api.transitous.org/api/v6/map/stops");
  target.searchParams.set("min", (latitude - latitudeDelta) + "," + (longitude - longitudeDelta));
  target.searchParams.set("max", (latitude + latitudeDelta) + "," + (longitude + longitudeDelta));
  target.searchParams.set("modes", "RAIL");
  target.searchParams.set("language", "ar,en");
  const response = await fetch(target.toString(), {
    headers: { "User-Agent": SEARCH_USER_AGENT, "Accept": "application/json" },
    signal: AbortSignal.timeout(8500)
  });
  if (!response.ok) throw new Error("Transitous map/stops HTTP " + response.status);
  const payload = await response.json();
  if (!Array.isArray(payload)) throw new Error("Transitous map/stops returned an invalid payload");
  return payload.map(stop => {
    const stopLatitude = Number(stop.lat);
    const stopLongitude = Number(stop.lon);
    if (!Number.isFinite(stopLatitude) || !Number.isFinite(stopLongitude)) return null;
    return {
      name: String(stop.name || stop.stopId || "محطة قطار"),
      railway: "station",
      latitude: stopLatitude,
      longitude: stopLongitude,
      distanceMeters: Math.round(haversineMeters(latitude, longitude, stopLatitude, stopLongitude)),
      stopId: String(stop.stopId || "")
    };
  }).filter(stop => stop && stop.distanceMeters <= radiusMeters)
    .sort((a, b) => a.distanceMeters - b.distanceMeters).slice(0, 3);
}

async function findRailStationsFromPhoton(latitude, longitude, radiusMeters) {
  const target = new URL("https://photon.komoot.io/reverse");
  target.searchParams.set("lat", String(latitude));
  target.searchParams.set("lon", String(longitude));
  target.searchParams.set("radius", String(Math.max(1, Math.ceil(radiusMeters / 1000))));
  target.searchParams.append("osm_tag", "railway:station");
  target.searchParams.append("osm_tag", "railway:halt");
  const response = await fetch(target.toString(), {
    headers: { "User-Agent": SEARCH_USER_AGENT, "Accept": "application/geo+json, application/json" },
    signal: AbortSignal.timeout(8500)
  });
  if (!response.ok) throw new Error("Photon reverse rail lookup HTTP " + response.status);
  const payload = await response.json();
  const features = Array.isArray(payload.features) ? payload.features :
    (payload.type === "Feature" ? [payload] : []);
  const stations = features.map(feature => {
    const coordinates = feature.geometry?.coordinates || [];
    const lon = Number(coordinates[0]), lat = Number(coordinates[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const properties = feature.properties || {};
    const distanceMeters = Math.round(haversineMeters(latitude, longitude, lat, lon));
    if (distanceMeters > radiusMeters) return null;
    return {
      name: String(properties.name || properties.street || "محطة قطار"),
      railway: String(properties.osm_value || "station"),
      latitude: lat,
      longitude: lon,
      distanceMeters,
      stopId: properties.osm_id ? String(properties.osm_id) : ""
    };
  }).filter(Boolean).sort((a,b)=>a.distanceMeters-b.distanceMeters).slice(0,3);
  if (!stations.length) throw new Error("Photon reverse returned no rail station in range");
  return stations;
}

async function findNearestRailStationUncached(latitude, longitude, radiusMeters = 50000) {
  const attempts = [
    findNearestRailStationFromTransitous(latitude, longitude, radiusMeters),
    findRailStationsFromPhoton(latitude, longitude, radiusMeters)
  ];
  const query = '[out:json][timeout:8];(' +
    'node(around:' + radiusMeters + ',' + latitude + ',' + longitude + ')[\"railway\"~\"^(station|halt)$\"];' +
    'way(around:' + radiusMeters + ',' + latitude + ',' + longitude + ')[\"railway\"~\"^(station|halt)$\"];' +
    ');out center tags 80;';
  for (const endpoint of SEARCH_OVERPASS_ENDPOINTS) {
    attempts.push((async () => {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", "User-Agent": SEARCH_USER_AGENT, "Accept": "application/json" },
        body: "data=" + encodeURIComponent(query),
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) throw new Error(new URL(endpoint).hostname + " HTTP " + response.status);
      const payload = await response.json();
      if (!Array.isArray(payload.elements)) throw new Error("Invalid Overpass station response from " + new URL(endpoint).hostname);
      const stations = payload.elements.map(item => {
        const lat = Number(item.lat ?? item.center?.lat), lon = Number(item.lon ?? item.center?.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
        const tags = item.tags || {};
        return {
          name: String(tags.name || tags["name:en"] || tags["name:ar"] || "محطة قطار"),
          railway: String(tags.railway || "station"),
          latitude: lat,
          longitude: lon,
          distanceMeters: Math.round(haversineMeters(latitude, longitude, lat, lon))
        };
      }).filter(Boolean).sort((a,b)=>a.distanceMeters-b.distanceMeters).slice(0,3);
      if (!stations.length) throw new Error("No mapped rail stations from " + new URL(endpoint).hostname);
      return stations;
    })());
  }
  try {
    const stations = await Promise.any(attempts);
    console.info("[HorusTransit] Rail stations found from a responsive open source");
    return stations;
  } catch (error) {
    const failures = Array.isArray(error?.errors) ? error.errors : [];
    const details = failures.map(item => String(item?.message || item).slice(0, 100)).join("; ");
    console.warn("[HorusTransit] All open rail sources failed", details.slice(0, 400));
    throw new Error(details || "All open station sources unavailable");
  }
}

async function queryOverpass(lat, lon, countryCode, category, query, radius) {
  // The radius already constrains the search around the device position. Avoid
  // a country-area lookup here: it adds an expensive global area dependency
  // and can make otherwise simple nearby-POI queries time out.
  const selectors = overpassSelectors(category, query)
    .map(item => item.replaceAll("RADIUS", String(radius)).replaceAll("LAT", String(lat)).replaceAll("LON", String(lon)))
    .join("\n");
  const overpassQuery = '[out:json][timeout:8];(' + selectors + ');out center tags 80;';

  // Try public Overpass instances concurrently. Sequential retries could use
  // most of the Android request timeout even when one mirror is healthy.
  const attempts = SEARCH_OVERPASS_ENDPOINTS.map(async endpoint => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "User-Agent": SEARCH_USER_AGENT
      },
      body: "data=" + encodeURIComponent(overpassQuery),
      signal: AbortSignal.timeout(9000)
    });
    if (!response.ok) throw new Error(new URL(endpoint).hostname + " HTTP " + response.status);
    const data = await response.json();
    if (!Array.isArray(data.elements)) throw new Error(new URL(endpoint).hostname + " returned invalid data");
    return data.elements;
  });

  try {
    return await Promise.any(attempts);
  } catch (error) {
    const failures = Array.isArray(error?.errors) ? error.errors : [];
    const details = failures.map(item => String(item?.message || item).slice(0, 100)).join("; ");
    console.error("[HorusSearch] All Overpass mirrors failed", details);
    throw new Error(details || "Overpass unavailable");
  }
}

const PHOTON_TAGS = {
  mosque: ["amenity:place_of_worship"],
  supermarket: ["shop:supermarket", "shop:convenience", "shop:department_store"],
  pharmacy: ["amenity:pharmacy", "shop:chemist"],
  hospital: ["amenity:hospital", "healthcare:hospital"],
  restaurant: ["amenity:restaurant", "amenity:fast_food"],
  fuel: ["amenity:fuel"]
};

function photonSearchText(query) {
  const value = String(query || "").trim();
  if (/بنده|panda/i.test(value)) return "Panda";
  if (/كارفور|carrefour/i.test(value)) return "Carrefour";
  if (/لولو|lulu/i.test(value)) return "Lulu";
  if (/دانوب|danube/i.test(value)) return "Danube";
  if (/العثيم|othaim/i.test(value)) return "Othaim";
  if (/النهدي|nahdi/i.test(value)) return "Nahdi";
  return value;
}

async function queryPhoton(lat, lon, category, query, radius) {
  const tags = PHOTON_TAGS[category] || [];
  if (!tags.length) throw new Error("Photon does not support this place category");

  const searchText = photonSearchText(correctKnownSearchTerms(query));
  const attempts = tags.map(async tag => {
    const target = new URL(searchText ? "https://photon.komoot.io/api/" : "https://photon.komoot.io/reverse");
    target.searchParams.set("lat", String(lat));
    target.searchParams.set("lon", String(lon));
    target.searchParams.set("limit", "50");
    target.searchParams.set("lang", "en");
    target.searchParams.set("osm_tag", tag);
    if (searchText) {
      target.searchParams.set("q", searchText);
      target.searchParams.set("zoom", "10");
      target.searchParams.set("location_bias_scale", "0.1");
    } else {
      target.searchParams.set("radius", String(radius / 1000));
      target.searchParams.set("distance_sort", "true");
    }

    const response = await fetch(target.toString(), {
      headers: { "User-Agent": SEARCH_USER_AGENT, "Accept": "application/geo+json, application/json" },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error("Photon " + tag + " HTTP " + response.status);
    const payload = await response.json();
    if (!Array.isArray(payload.features)) throw new Error("Photon " + tag + " returned invalid data");
    return payload.features;
  });

  const settled = await Promise.allSettled(attempts);
  const successful = settled.filter(item => item.status === "fulfilled");
  if (!successful.length) {
    const details = settled.map(item => item.status === "rejected" ? String(item.reason?.message || item.reason) : "")
      .filter(Boolean).join("; ");
    throw new Error(details || "Photon unavailable");
  }

  const seen = new Set();
  const elements = [];
  for (const attempt of successful) {
    for (const feature of attempt.value) {
      const properties = feature.properties || {};
      const coordinates = feature.geometry?.coordinates || [];
      const elementLat = Number(coordinates[1]);
      const elementLon = Number(coordinates[0]);
      if (!Number.isFinite(elementLat) || !Number.isFinite(elementLon)) continue;
      if (haversineMeters(lat, lon, elementLat, elementLon) > radius) continue;
      const osmType = String(properties.osm_type || "N");
      const osmId = String(properties.osm_id || "");
      const id = osmType + "/" + osmId;
      if (!osmId || seen.has(id)) continue;
      seen.add(id);

      const tagsForElement = { ...(properties.extra || {}) };
      if (properties.name) tagsForElement.name = properties.name;
      if (properties.brand) tagsForElement.brand = properties.brand;
      if (properties.street) tagsForElement["addr:street"] = properties.street;
      if (properties.city || properties.town || properties.village) {
        tagsForElement["addr:city"] = properties.city || properties.town || properties.village;
      }
      if (properties.osm_key && properties.osm_value) {
        tagsForElement[properties.osm_key] = properties.osm_value;
      }
      if (category === "mosque") {
        const religion = String(tagsForElement.religion || "").toLowerCase();
        if (religion && religion !== "muslim" && religion !== "islam") continue;
      }
      elements.push({
        type: osmType === "W" ? "way" : osmType === "R" ? "relation" : "node",
        id: osmId,
        lat: elementLat,
        lon: elementLon,
        tags: tagsForElement
      });
    }
  }
  console.info("[HorusSearch] Photon fallback completed", category, elements.length);
  return elements;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (url.pathname === "/health" && request.method === "GET") {
      return json({ ok: true, service: "horus-maps-final", apiVersion: 1 });
    }

    if (url.pathname === "/v1/search/reverse" && request.method === "GET") {
      const latitude = validCoordinate(url.searchParams.get("lat"), -90, 90);
      const longitude = validCoordinate(url.searchParams.get("lon"), -180, 180);
      if (latitude === null || longitude === null) {
        return json({ ok: false, error: "إحداثيات الموقع غير صالحة." }, 400);
      }
      const cacheKey = "reverse-country:v1:" + latitude.toFixed(3) + ":" + longitude.toFixed(3);
      return cachedJson(env, cacheKey, 86400, async () => {
        let countryCode = "";
        let country = "";
        try {
          const target = new URL("https://nominatim.openstreetmap.org/reverse");
          target.searchParams.set("lat", String(latitude));
          target.searchParams.set("lon", String(longitude));
          target.searchParams.set("format", "jsonv2");
          target.searchParams.set("addressdetails", "1");
          target.searchParams.set("zoom", "10");
          target.searchParams.set("accept-language", "ar,en");
          const response = await fetchNominatim(target.toString(), {
            headers: { "User-Agent": SEARCH_USER_AGENT, "Accept": "application/json" },
            signal: AbortSignal.timeout(9000)
          });
          if (response.ok) {
            const payload = await response.json();
            countryCode = String(payload.address?.country_code || "").toLowerCase();
            country = String(payload.address?.country || "");
          }
        } catch (error) {
          console.warn("[HorusSearch] Nominatim reverse lookup failed", String(error?.message || error).slice(0, 120));
        }

        if (!/^[a-z]{2}$/.test(countryCode)) {
          try {
            const target = new URL("https://photon.komoot.io/reverse");
            target.searchParams.set("lat", String(latitude));
            target.searchParams.set("lon", String(longitude));
            target.searchParams.set("limit", "1");
            target.searchParams.set("lang", "en");
            const response = await fetch(target.toString(), {
              headers: { "User-Agent": SEARCH_USER_AGENT, "Accept": "application/geo+json, application/json" },
              signal: AbortSignal.timeout(8000)
            });
            if (response.ok) {
              const payload = await response.json();
              const properties = payload.features?.[0]?.properties || {};
              countryCode = String(properties.countrycode || "").toLowerCase();
              country = String(properties.country || country);
            }
          } catch (error) {
            console.warn("[HorusSearch] Photon reverse lookup failed", String(error?.message || error).slice(0, 120));
          }
        }

        if (!/^[a-z]{2}$/.test(countryCode)) {
          return json({ ok: false, error: "تعذر تحديد الدولة من إحداثيات الموقع حاليًا." }, 503);
        }
        return json({
          ok: true,
          countryCode,
          country: country || countryNameFromCode(countryCode.toUpperCase()),
          latitude,
          longitude,
          provider: country ? "Nominatim / Photon" : "OpenStreetMap"
        });
      });
    }

    if (url.pathname === "/v1/config" && request.method === "GET") {
      try {
        const stored = env.HORUS_MAPS_CONFIG
          ? await env.HORUS_MAPS_CONFIG.get("horus:remote-config:v1")
          : null;
        const config = stored ? JSON.parse(stored) : DEFAULT_CONFIG;
        return json({ ok: true, config, source: stored ? "kv" : "default" });
      } catch {
        return json({ ok: false, error: "Configuration unavailable" }, 503);
      }
    }


    if (url.pathname === "/v1/search/geocode" && request.method === "GET") {
      const rawQuery = String(url.searchParams.get("q") || "").trim().slice(0, 120);
      if (rawQuery.length < 2) return json({ ok: false, error: "اكتب حرفين على الأقل للبحث." }, 400);
      const query = correctKnownSearchTerms(rawQuery);
      const queryVariants = geographicQueryVariants(query);
      const latitude = validCoordinate(url.searchParams.get("lat"), -90, 90);
      const longitude = validCoordinate(url.searchParams.get("lon"), -180, 180);
      const language = String(url.searchParams.get("lang") || "ar,en").slice(0, 32);
      const cacheKey = "geocode:v3:" + queryVariants.join("|").toLocaleLowerCase() + ":" + language + ":" +
        (latitude === null ? "" : latitude.toFixed(2)) + ":" + (longitude === null ? "" : longitude.toFixed(2));
      return cachedJson(env, cacheKey, 86400, async () => {
        const nominatimTarget = new URL("https://nominatim.openstreetmap.org/search");
        nominatimTarget.searchParams.set("q", queryVariants[0]);
        nominatimTarget.searchParams.set("format", "geojson");
        nominatimTarget.searchParams.set("polygon_geojson", "1");
        nominatimTarget.searchParams.set("polygon_threshold", "0.003");
        nominatimTarget.searchParams.set("addressdetails", "1");
        nominatimTarget.searchParams.set("namedetails", "1");
        nominatimTarget.searchParams.set("extratags", "1");
        nominatimTarget.searchParams.set("limit", "12");
        nominatimTarget.searchParams.set("accept-language", language);
        if (latitude !== null && longitude !== null) {
          const delta = 3;
          nominatimTarget.searchParams.set("viewbox", [
            longitude - delta, latitude + delta, longitude + delta, latitude - delta
          ].join(","));
        }

        let nominatimPayload = null;
        try {
          const response = await fetchNominatim(nominatimTarget.toString(), {
            headers: { "User-Agent": SEARCH_USER_AGENT, "Accept": "application/geo+json, application/json" },
            signal: AbortSignal.timeout(9000)
          });
          if (response.ok) nominatimPayload = await response.json();
          else console.warn("[HorusSearch] Nominatim returned HTTP", response.status);
        } catch (error) {
          console.warn("[HorusSearch] Nominatim unavailable", String(error?.message || error).slice(0, 120));
        }

        // Query Photon independently even when Nominatim returned results. The
        // providers have different ranking/index coverage, especially for
        // named streets, schools and small settlements.
        const photonTasks = queryVariants.slice(0, 3).map(async variant => {
          const target = new URL("https://photon.komoot.io/api/");
          target.searchParams.set("q", variant);
          target.searchParams.set("limit", "10");
          target.searchParams.set("lang", language.split(",")[0] || "en");
          if (latitude !== null && longitude !== null) {
            target.searchParams.set("lat", String(latitude));
            target.searchParams.set("lon", String(longitude));
          }
          const response = await fetch(target.toString(), {
            headers: { "User-Agent": SEARCH_USER_AGENT, "Accept": "application/geo+json, application/json" },
            signal: AbortSignal.timeout(8000)
          });
          if (!response.ok) return [];
          const data = await response.json();
          return Array.isArray(data.features) ? data.features : [];
        });
        const photonResults = await Promise.allSettled(photonTasks);
        const photonFeatures = photonResults.flatMap(result => result.status === "fulfilled" ? result.value : []);
        const nominatimFeatures = Array.isArray(nominatimPayload?.features) ? nominatimPayload.features : [];
        const merged = [];
        const seen = new Set();
        for (const feature of [...nominatimFeatures, ...photonFeatures]) {
          const properties = feature?.properties || {};
          const coordinatePairs = [];
          const collectPairs = value => {
            if (!Array.isArray(value)) return;
            if (value.length >= 2 && typeof value[0] === "number" && typeof value[1] === "number") {
              coordinatePairs.push([value[0], value[1]]);
              return;
            }
            for (const child of value) collectPairs(child);
          };
          collectPairs(feature?.geometry?.coordinates);
          if (!coordinatePairs.length) continue;
          const longitudeValue = coordinatePairs.reduce((sum, point) => sum + point[0], 0) / coordinatePairs.length;
          const latitudeValue = coordinatePairs.reduce((sum, point) => sum + point[1], 0) / coordinatePairs.length;
          if (!Number.isFinite(latitudeValue) || !Number.isFinite(longitudeValue) ||
              latitudeValue < -90 || latitudeValue > 90 || longitudeValue < -180 || longitudeValue > 180) continue;
          const osmKey = properties.osm_type && properties.osm_id
            ? String(properties.osm_type) + "/" + String(properties.osm_id)
            : "";
          const normalizedName = normalizeSearchText(properties.name || properties.street || properties.display_name || "");
          const locationKey = latitudeValue.toFixed(5) + ":" + longitudeValue.toFixed(5);
          const key = osmKey || (normalizedName + ":" + locationKey);
          if (seen.has(key)) continue;
          seen.add(key);
          const displayName = properties.display_name || [
            properties.name, properties.street, properties.housenumber,
            properties.city || properties.town || properties.village,
            properties.state, properties.country
          ].filter(Boolean).join(", ");
          merged.push({
            ...feature,
            properties: {
              ...properties,
              name: properties.name || properties.street || properties.city || properties.village || properties.country || rawQuery,
              display_name: displayName || rawQuery,
              type: properties.type || properties.osm_value || properties.osm_key || properties.layer || "place",
              source: properties.osm_type ? "nominatim" : "photon"
            }
          });
        }

        if (merged.length === 0 && !nominatimPayload && photonResults.every(result => result.status === "rejected")) {
          return json({ ok: false, error: "تعذر الاتصال بخدمات البحث الجغرافي الآن." }, 503);
        }

        const wantedNames = new Set(queryVariants.map(normalizeSearchText));
        const queryTokens = normalizeSearchText(rawQuery).split(" ").filter(Boolean);
        const scoreFeature = feature => {
          const properties = feature.properties || {};
          const name = normalizeSearchText(properties.name || properties.street || "");
          const display = normalizeSearchText(properties.display_name || "");
          const exact = wantedNames.has(name) ? 100 : wantedNames.has(display) ? 85 : 0;
          const tokenHits = queryTokens.filter(token => name.includes(token) || display.includes(token)).length;
          const importance = Math.max(0, Math.min(1, Number(properties.importance) || 0));
          const placeRank = Math.max(0, 30 - (Number(properties.place_rank) || 30)) / 3;
          const coords = feature.geometry?.coordinates;
          let proximity = 0;
          if (latitude !== null && longitude !== null && Array.isArray(coords)) {
            const pairs = [];
            const collect = value => {
              if (!Array.isArray(value)) return;
              if (value.length >= 2 && typeof value[0] === "number" && typeof value[1] === "number") {
                pairs.push(value);
                return;
              }
              for (const child of value) collect(child);
            };
            collect(coords);
            if (pairs.length) {
              const lat = pairs.reduce((sum, point) => sum + point[1], 0) / pairs.length;
              const lon = pairs.reduce((sum, point) => sum + point[0], 0) / pairs.length;
              proximity = Math.max(0, 12 - haversineMeters(latitude, longitude, lat, lon) / 150000);
            }
          }
          return exact + tokenHits * 5 + importance * 10 + placeRank + proximity;
        };
        merged.sort((left, right) => scoreFeature(right) - scoreFeature(left));
        return json({ ok: true, type: "FeatureCollection", features: merged.slice(0, 24) });
      });
    }


    if (url.pathname === "/v1/search/transit" && request.method === "POST") {
      try {
        const body = await readJson(request);
        const originLat = validCoordinate(body.originLatitude, -90, 90);
        const originLon = validCoordinate(body.originLongitude, -180, 180);
        const destinationLat = validCoordinate(body.destinationLatitude, -90, 90);
        const destinationLon = validCoordinate(body.destinationLongitude, -180, 180);
        if ([originLat, originLon, destinationLat, destinationLon].some(value => value === null)) {
          return json({ ok: false, error: "إحداثيات نقطة البداية أو الوجهة غير صالحة." }, 400);
        }

        // Discover real OSM rail stations independently from timetable coverage.
        // A mapped station does not imply that its operator publishes live schedules.
        let originStations = [], destinationStations = [];
        try {
          [originStations, destinationStations] = await Promise.all([
            findNearestRailStation(originLat, originLon, 50000, env),
            findNearestRailStation(destinationLat, destinationLon, 50000, env)
          ]);
        } catch (stationError) {
          console.warn("[HorusTransit] Station discovery unavailable", String(stationError?.message || stationError).slice(0, 120));
          return json({
            ok: true, provider: "OpenStreetMap + Transitous / MOTIS", available: false,
            stationDataAvailable: false,
            message: "تعذر الوصول إلى بيانات المحطات المفتوحة الآن. حاول مرة أخرى لاحقًا.",
            diagnostic: String(stationError?.message || "station source unavailable").slice(0, 240),
            originStations: [], destinationStations: [], options: []
          });
        }
        if (!originStations.length || !destinationStations.length) {
          return json({
            ok: true, provider: "OpenStreetMap + Transitous / MOTIS", available: false,
            stationDataAvailable: true,
            message: !originStations.length
              ? "لم نعثر على محطة قطار مرسومة في OpenStreetMap ضمن 50 كم من موقعك."
              : "لم نعثر على محطة قطار مرسومة ضمن 50 كم من الوجهة المحددة.",
            originStations, destinationStations, options: []
          });
        }

        // Query timetable data between the nearest mapped rail stations, not country/city centroids.
        const planOrigin = originStations[0];
        const planDestination = destinationStations[0];
        const departureInput = String(body.departureTime || "");
        const departure = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/.test(departureInput)
          ? departureInput : new Date().toISOString();
        const target = new URL("https://api.transitous.org/api/v6/plan");
        target.searchParams.set("fromPlace", planOrigin.latitude + "," + planOrigin.longitude);
        target.searchParams.set("toPlace", planDestination.latitude + "," + planDestination.longitude);
        target.searchParams.set("time", departure);
        target.searchParams.set("transitModes", "RAIL");
        target.searchParams.set("directModes", "WALK");
        target.searchParams.set("maxTransfers", "3");
        target.searchParams.set("numItineraries", "5");
        target.searchParams.set("maxItineraries", "5");
        target.searchParams.set("searchWindow", "3600");
        target.searchParams.set("timetableView", "true");
        target.searchParams.set("detailedLegs", "true");
        target.searchParams.set("detailedTransfers", "true");
        target.searchParams.set("joinInterlinedLegs", "false");
        target.searchParams.set("realtimeMode", "REALTIME");
        target.searchParams.set("language", "ar,en");

        const timetableCacheKey = "horus:rail-timetable:v1:" +
          String(planOrigin.stopId || (planOrigin.latitude.toFixed(3) + "," + planOrigin.longitude.toFixed(3))) + ":" +
          String(planDestination.stopId || (planDestination.latitude.toFixed(3) + "," + planDestination.longitude.toFixed(3))) + ":" +
          departure.slice(0, 13);
        let response = { ok: false, status: 503 };
        let payload = null;
        if (env.HORUS_MAPS_CONFIG) {
          try {
            const cached = await env.HORUS_MAPS_CONFIG.get(timetableCacheKey);
            if (cached) {
              payload = JSON.parse(cached);
              response = { ok: true, status: 200 };
            }
          } catch (error) {
            console.warn("[HorusTransit] Timetable cache read failed", String(error?.message || error).slice(0, 100));
          }
        }
        if (!payload) {
          response = await fetch(target.toString(), {
            headers: {
              "User-Agent": SEARCH_USER_AGENT,
              "Accept": "application/json"
            },
            signal: AbortSignal.timeout(15000)
          });
          payload = await response.json().catch(() => ({}));
          if (response.ok && env.HORUS_MAPS_CONFIG) {
            try {
              await env.HORUS_MAPS_CONFIG.put(timetableCacheKey, JSON.stringify(payload), { expirationTtl: 300 });
            } catch (error) {
              console.warn("[HorusTransit] Timetable cache write failed", String(error?.message || error).slice(0, 100));
            }
          }
        }
        if (!response.ok) {
          console.warn("[HorusTransit] Transitous HTTP", response.status);
          return json({
            ok: true, provider: "OpenStreetMap + Transitous / MOTIS", available: false,
            stationDataAvailable: true, originStations, destinationStations, options: [],
            message: "وجدنا محطات قريبة، لكن خدمة جداول القطارات غير متاحة مؤقتًا."
          });
        }

        const isRailLeg = leg => {
          const mode = String(leg.mode || "").toUpperCase();
          const routeType = Number(leg.routeType);
          return /RAIL|SUBURBAN|SUBWAY|METRO|TRAIN/.test(mode) ||
            routeType === 2 || (routeType >= 100 && routeType <= 199) ||
            (routeType >= 400 && routeType <= 499);
        };

        const decodePolyline = (encoded, precision) => {
          if (typeof encoded !== "string" || !encoded.length) return [];
          let index = 0, latitude = 0, longitude = 0;
          const points = [];
          const readValue = () => {
            let result = 0, shift = 0, byte;
            do {
              if (index >= encoded.length) throw new Error("Invalid transit polyline");
              byte = encoded.charCodeAt(index++) - 63;
              result |= (byte & 0x1f) << shift;
              shift += 5;
            } while (byte >= 0x20);
            return (result & 1) ? ~(result >> 1) : (result >> 1);
          };
          const factor = Math.pow(10, precision);
          while (index < encoded.length) {
            latitude += readValue();
            longitude += readValue();
            points.push([longitude / factor, latitude / factor]);
          }
          return points;
        };

        const itineraries = Array.isArray(payload.itineraries) ? payload.itineraries : [];
        const options = itineraries.map((itinerary, index) => {
          const legs = Array.isArray(itinerary.legs) ? itinerary.legs : [];
          const railLegs = legs.filter(isRailLeg);
          if (!railLegs.length) return null;

          const normalizedLegs = legs.map(leg => {
            const from = leg.from || {};
            const to = leg.to || {};
            return {
              mode: String(leg.mode || "TRANSIT"),
              agencyName: String(leg.agencyName || ""),
              routeName: String(leg.routeShortName || leg.routeLongName || leg.displayName || ""),
              headsign: String(leg.headsign || ""),
              from: String(from.name || ""),
              to: String(to.name || ""),
              departure: String(leg.startTime || ""),
              arrival: String(leg.endTime || ""),
              scheduledDeparture: String(leg.scheduledStartTime || ""),
              scheduledArrival: String(leg.scheduledEndTime || ""),
              durationSeconds: Math.max(0, Number(leg.duration) || 0),
              realTime: Boolean(leg.realTime),
              cancelled: Boolean(leg.cancelled)
            };
          });

          const coordinates = [];
          for (const leg of legs) {
            const geometry = leg.legGeometry || {};
            const encoded = geometry.points || geometry.encodedPolyline || "";
            if (!encoded) continue;
            const precision = Number(geometry.precision) || 6;
            let decoded = [];
            try {
              decoded = decodePolyline(encoded, precision);
              if (decoded.length < 2 && precision !== 5) decoded = decodePolyline(encoded, 5);
            } catch {
              try { decoded = decodePolyline(encoded, precision === 5 ? 6 : 5); } catch {}
            }
            if (coordinates.length && decoded.length &&
                coordinates[coordinates.length - 1][0] === decoded[0][0] &&
                coordinates[coordinates.length - 1][1] === decoded[0][1]) decoded.shift();
            coordinates.push(...decoded);
          }

          const startTime = String(itinerary.startTime || normalizedLegs[0]?.departure || "");
          const endTime = String(itinerary.endTime || normalizedLegs[normalizedLegs.length - 1]?.arrival || "");
          return {
            id: String(index + 1),
            durationSeconds: Math.max(0, Number(itinerary.duration) || 0),
            distanceMeters: 0,
            transfers: Math.max(0, Number(itinerary.transfers) || 0),
            startTime,
            endTime,
            legs: normalizedLegs,
            geometry: coordinates.length > 1 ? { type: "LineString", coordinates } : null
          };
        }).filter(Boolean);

        return json({
          ok: true,
          provider: "OpenStreetMap + Transitous / MOTIS (open data)",
          departureTime: departure,
          stationDataAvailable: true,
          originStations,
          destinationStations,
          available: options.length > 0,
          message: options.length ? null :
            "وجدنا محطات قريبة، لكن لم نعثر على جدول رحلة مطابق في بيانات النقل المفتوحة لهذا الموعد. وجود المحطة لا يضمن توفر جدول منشور.",
          options
        });
      } catch (error) {
        console.error("[HorusTransit] Search failed", String(error?.message || error).slice(0, 160));
        return json({ ok: false, error: "تعذر البحث في جداول القطارات الآن. حاول مرة أخرى." }, 503);
      }
    }

    if (url.pathname === "/v1/search/aircraft" && request.method === "GET") {
      const latitude = validCoordinate(url.searchParams.get("lat"), -90, 90);
      const longitude = validCoordinate(url.searchParams.get("lon"), -180, 180);
      const radiusInput = Number(url.searchParams.get("radiusNm") || 25);
      const radiusNm = Number.isFinite(radiusInput) ? Math.max(5, Math.min(100, Math.round(radiusInput))) : 25;
      if (latitude === null || longitude === null) {
        return json({ ok: false, error: "إحداثيات الموقع غير صالحة." }, 400);
      }
      const cacheKey = "horus:aircraft:adsblol:v1:" +
        latitude.toFixed(2) + ":" + longitude.toFixed(2) + ":" + radiusNm;
      return cachedJson(env, cacheKey, 10, async () => {
        try {
          const aircraft = await findNearbyAircraftFromAdsbLol(latitude, longitude, radiusNm);
          return json({
            ok: true,
            provider: "ADSB.lol",
            dataType: "live_adsb_positions",
            license: "ODbL-1.0",
            attribution: "Live aircraft positions: ADSB.lol",
            radiusNm,
            count: aircraft.length,
            observedAt: new Date().toISOString(),
            aircraft,
            message: "هذه مواقع طائرات مرصودة عبر ADS-B وليست جداول رحلات أو مواعيد إقلاع ووصول."
          });
        } catch (error) {
          console.warn("[HorusAircraft] ADSB.lol lookup failed", String(error?.message || error).slice(0, 140));
          return json({
            ok: false,
            provider: "ADSB.lol",
            error: "تعذر جلب مواقع الطائرات الحية حاليًا. حاول مرة أخرى لاحقًا."
          }, 503);
        }
      });
    }

    if (url.pathname === "/v1/search/airports" && request.method === "POST") {
      try {
        const body = await readJson(request);
        const originLat = validCoordinate(body.originLatitude, -90, 90);
        const originLon = validCoordinate(body.originLongitude, -180, 180);
        const destinationLat = validCoordinate(body.destinationLatitude, -90, 90);
        const destinationLon = validCoordinate(body.destinationLongitude, -180, 180);
        if ([originLat, originLon, destinationLat, destinationLon].some(value => value === null)) {
          return json({ ok: false, error: "إحداثيات نقطة البداية أو الوجهة غير صالحة." }, 400);
        }
        const [originAirports, destinationAirports] = await Promise.all([
          findNearbyOpenAirports(originLat, originLon, env),
          findNearbyOpenAirports(destinationLat, destinationLon, env)
        ]);
        return json({
          ok: true,
          provider: "OpenStreetMap / OurAirports open data",
          originAirports,
          destinationAirports
        });
      } catch (error) {
        console.error("[HorusAirports] Discovery failed", String(error?.message || error).slice(0, 160));
        return json({ ok: false, error: "تعذر الوصول إلى مصادر بيانات المطارات المفتوحة حاليًا." }, 503);
      }
    }

    if (url.pathname === "/v1/search/flights" && request.method === "POST") {
      try {
        const body = await readJson(request);
        const originLat = validCoordinate(body.originLatitude, -90, 90);
        const originLon = validCoordinate(body.originLongitude, -180, 180);
        const destinationLat = validCoordinate(body.destinationLatitude, -90, 90);
        const destinationLon = validCoordinate(body.destinationLongitude, -180, 180);
        if ([originLat, originLon, destinationLat, destinationLon].some(value => value === null)) {
          return json({ ok: false, error: "إحداثيات نقطة البداية أو الوجهة غير صالحة." }, 400);
        }
        const date = String(body.date || "");
        const parsedDate = new Date(date + "T00:00:00Z");
        if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date) ||
            Number.isNaN(parsedDate.getTime()) ||
            parsedDate.toISOString().slice(0, 10) !== date ||
            date < new Date().toISOString().slice(0, 10)) {
          return json({ ok: false, error: "حدد تاريخ سفر صحيحًا اليوم أو في المستقبل." }, 400);
        }

        const ignavConfigured = Boolean(String(env.IGNAV_API_KEY || "").trim());
        const cacheKey = [
          "flight-search-v2",
          originLat.toFixed(2), originLon.toFixed(2),
          destinationLat.toFixed(2), destinationLon.toFixed(2), date,
          ignavConfigured ? "ignav-sa" : "legacy"
        ].join(":");
        return await cachedJson(env, cacheKey, ignavConfigured ? 1800 : 10800, async () => {
          const [origins, destinations] = await Promise.all([
            findNearbyOpenAirports(originLat, originLon, env),
            findNearbyOpenAirports(destinationLat, destinationLon, env)
          ]);
          if (!origins.length || !destinations.length) {
            return json({
              ok: true, provider: ignavConfigured ? "OpenStreetMap + Ignav" : "OpenStreetMap airport data + OAG Flight Info",
              date, available: false, pricesAvailable: false,
              message: "لم نعثر على مطار يحمل رمز IATA في بيانات المطارات المفتوحة بالقرب من إحدى النقطتين.",
              options: [], originAirport: origins[0] || null, destinationAirport: destinations[0] || null
            });
          }

          const originAirport = origins[0];
          const destinationAirport = destinations.find(item => item.iataCode !== originAirport.iataCode);
          if (!destinationAirport) {
            return json({
              ok: true, provider: "OpenStreetMap airport data + OAG Flight Info",
              date, available: false, pricesAvailable: false,
              message: "لم نعثر على مطارين مختلفين مناسبين للمسار المطلوب.",
              options: [], originAirport, destinationAirport: null
            });
          }

          const ignavKey = String(env.IGNAV_API_KEY || "").trim();
          if (ignavKey) {
            const response = await fetch("https://ignav.com/api/fares/one-way", {
              method: "POST",
              headers: {
                "X-Api-Key": ignavKey,
                "Content-Type": "application/json",
                "Accept": "application/json",
                "User-Agent": SEARCH_USER_AGENT
              },
              body: JSON.stringify({
                origin: originAirport.iataCode,
                destination: destinationAirport.iataCode,
                departure_date: date,
                adults: 1,
                cabin_class: "economy",
                market: "SA",
                allow_self_transfer: false
              }),
              signal: AbortSignal.timeout(20000)
            });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) {
              const message = response.status === 401 || response.status === 403
                ? "مفتاح Ignav غير صالح أو لا يملك صلاحية البحث. راجع المفتاح في Cloudflare Preview."
                : response.status === 429
                  ? "تم استهلاك حد الطلبات المتاح من Ignav مؤقتًا. ستظل النتائج المخزنة متاحة حتى انتهاء التخزين المؤقت."
                  : "تعذر الحصول على عروض الطيران من Ignav حاليًا.";
              return json({ ok: false, provider: "Ignav", code: "IGNAV_REQUEST_FAILED", error: message }, 503);
            }
            const itineraries = Array.isArray(payload.itineraries) ? payload.itineraries : [];
            const normalized = itineraries
              .map(item => normalizeIgnavFlight(item, originAirport, destinationAirport, String(payload.observed_at || "")))
              .filter(item => item && item.flightNumber && item.departure && item.arrival)
              .sort((a, b) => a.departure.localeCompare(b.departure));
            const priceOffers = itineraries
              .map(item => normalizeIgnavPriceOffer(item, String(payload.observed_at || "")))
              .filter(Boolean)
              .sort((a, b) => a.price - b.price)
              .slice(0, 10);
            return json({
              ok: true,
              provider: "OpenStreetMap + Ignav",
              priceProvider: "Ignav",
              date,
              available: normalized.length > 0,
              pricesAvailable: priceOffers.length > 0,
              priceMessage: priceOffers.length
                ? "أسعار من Ignav؛ قد يعاد استخدام نتيجة البحث لمدة تصل إلى 30 دقيقة. قد تتغير الأسعار والتوافر، لذا تحقق من السعر النهائي قبل الدفع."
                : "لم تتوفر أسعار لهذا المسار والتاريخ من Ignav.",
              message: normalized.length
                ? "عروض الرحلات والأسعار من Ignav. قد تشمل الرحلات المباشرة أو رحلات التوقف وفق النتائج المتاحة."
                : "لم يعثر Ignav على عروض لهذا المسار والتاريخ. جرّب تاريخًا آخر أو مطارًا مختلفًا.",
              originAirport,
              destinationAirport,
              options: normalized,
              priceOffers,
              observedAt: String(payload.observed_at || "")
            });
          }

          const oagKey = String(env.OAG_SUBSCRIPTION_KEY || "").trim();
          if (!oagKey) {
            return json({
              ok: true, provider: "OpenStreetMap airport data + OAG Flight Info",
              date, available: false, pricesAvailable: false,
              error: "محرك المطارات جاهز، لكن جداول الرحلات تحتاج مفتاح OAG. أنشئ حساب المطوّرين واشترك في Flight Info المجاني، ثم احفظ المفتاح في Cloudflare باسم OAG_SUBSCRIPTION_KEY."
            }, 503);
          }

          const target = new URL("https://api.oag.com/flight-instances/");
          target.searchParams.set("DepartureDateTime", date);
          target.searchParams.set("ArrivalDateTime", date);
          target.searchParams.set("DepartureAirport", originAirport.iataCode);
          target.searchParams.set("ArrivalAirport", destinationAirport.iataCode);
          target.searchParams.set("CodeType", "IATA,ICAO");
          target.searchParams.set("FlightType", "scheduled");
          target.searchParams.set("ServiceType", "Passenger");
          target.searchParams.set("version", "v2");
          target.searchParams.set("Limit", "10");
          const response = await fetch(target.toString(), {
            headers: {
              "Subscription-Key": oagKey,
              "Ocp-Apim-Subscription-Key": oagKey,
              "Accept": "application/json",
              "User-Agent": SEARCH_USER_AGENT
            },
            signal: AbortSignal.timeout(18000)
          });
          const payload = await response.json().catch(() => ({}));
          if (response.status === 401) {
            return json({
              ok: true, provider: "OAG Flight Info",
              date, available: false, pricesAvailable: false,
              error: "مفتاح OAG غير صالح أو غير مفعّل. تحقق من اشتراك Flight Info والمفتاح في لوحة OAG."
            }, 503);
          }
          if (response.status === 403) {
            return json({
              ok: true, provider: "OAG Flight Info",
              date, available: false, pricesAvailable: false,
              error: "اشتراك OAG الحالي لا يملك صلاحية Flight Info. تأكد من تفعيل الخطة المجانية للواجهة المطلوبة."
            }, 503);
          }
          if (response.status === 429) {
            return json({
              ok: true, provider: "OAG Flight Info",
              date, available: false, pricesAvailable: false,
              error: "وصلت إلى حد استخدام OAG المتاح لهذه الفترة. النتائج المحفوظة تظل متاحة حتى انتهاء التخزين المؤقت."
            }, 503);
          }
          if (!response.ok) throw new Error("OAG Flight Info HTTP " + response.status);
          const flights = Array.isArray(payload.data) ? payload.data : [];
          const options = flights.map(item => normalizeOagFlight(item, originAirport, destinationAirport))
            .filter(item => item.flightNumber && item.departure && item.arrival)
            .sort((a, b) => a.departure.localeCompare(b.departure));
          const priceResult = await fetchTravelpayoutsPriceOffers(
            env, originAirport.iataCode, destinationAirport.iataCode, date
          );
          return json({
            ok: true,
            provider: "OpenStreetMap + OAG Flight Info",
            priceProvider: "Travelpayouts Aviasales Data API",
            date,
            available: options.length > 0,
            pricesAvailable: priceResult.offers.length > 0,
            priceMessage: priceResult.message,
            priceOffers: priceResult.offers,
            message: options.length
              ? "هذه مواعيد وجداول رحلات منشورة من OAG. تأكد من شركة الطيران قبل السفر."
              : "لم يعثر OAG على رحلات ركاب مجدولة مباشرة بين المطارين في التاريخ المحدد.",
            originAirport,
            destinationAirport,
            options
          });
        });
      } catch (error) {
        console.error("[HorusFlights] Flight search failed", String(error?.message || error).slice(0, 160));
        return json({
          ok: false,
          provider: "HorusMaps flight search",
          code: "FLIGHT_SEARCH_FAILED",
          error: error?.message || "تعذر البحث عن رحلات الطيران الآن."
        }, 503);
      }
    }

    if (url.pathname === "/v1/search/flights/booking-links" && request.method === "POST") {
      try {
        const body = await readJson(request);
        const ignavId = String(body.ignavId || "").trim().slice(0, 120);
        if (!/^[A-Za-z0-9_-]{12,120}$/.test(ignavId)) {
          return json({ ok: false, error: "معرّف عرض الطيران غير صالح." }, 400);
        }
        const ignavKey = String(env.IGNAV_API_KEY || "").trim();
        if (!ignavKey) {
          return json({ ok: false, error: "روابط الحجز تحتاج إعداد مفتاح Ignav على خادم Preview." }, 503);
        }
        return await cachedJson(env, "ignav-booking-links-v1:" + ignavId, 300, async () => {
          const response = await fetch("https://ignav.com/api/fares/booking-links", {
            method: "POST",
            headers: {
              "X-Api-Key": ignavKey,
              "Content-Type": "application/json",
              "Accept": "application/json",
              "User-Agent": SEARCH_USER_AGENT
            },
            body: JSON.stringify({ ignav_id: ignavId }),
            signal: AbortSignal.timeout(15000)
          });
          const payload = await response.json().catch(() => ({}));
          if (!response.ok) {
            const message = response.status === 401 || response.status === 403
              ? "مفتاح Ignav غير صالح أو لا يملك صلاحية روابط الحجز."
              : "تعذر جلب روابط الحجز لهذا العرض الآن.";
            return json({ ok: false, error: message }, 503);
          }
          const links = (Array.isArray(payload.booking_options) ? payload.booking_options : [])
            .flatMap(option => Array.isArray(option.links) ? option.links : [])
            .map(link => {
              const rawUrl = String(link.url || "").trim();
              if (!rawUrl) return null;
              try {
                const hasScheme = /^https?:\/\//i.test(rawUrl);
                const url = new URL(hasScheme ? rawUrl : "https://" + rawUrl);
                if (url.protocol !== "https:" || !url.hostname || url.username || url.password) return null;
                return {
                  providerName: String(link.provider_name || "موقع الحجز"),
                  providerType: String(link.provider_type || ""),
                  price: Number.isFinite(Number(link.price?.amount)) ? Number(link.price.amount) : null,
                  currency: String(link.price?.currency || ""),
                  url: url.toString()
                };
              } catch (_) {
                return null;
              }
            })
            .filter(Boolean)
            .slice(0, 12);
          return json({
            ok: true,
            links,
            message: links.length
              ? "روابط الحجز متاحة. راجع السعر النهائي وشروط الأمتعة قبل الدفع."
              : "لم يوفر Ignav رابط حجز صالحًا لهذا العرض حاليًا."
          });
        });
      } catch (error) {
        console.error("[HorusFlights] Booking-link lookup failed", String(error?.message || error).slice(0, 160));
        return json({ ok: false, error: "تعذر جلب روابط الحجز الآن." }, 503);
      }
    }

    if (url.pathname === "/v1/search/route" && request.method === "POST") {
      try {
        const body = await readJson(request);
        const originLat = validCoordinate(body.originLatitude, -90, 90);
        const originLon = validCoordinate(body.originLongitude, -180, 180);
        const destinationLat = validCoordinate(body.destinationLatitude, -90, 90);
        const destinationLon = validCoordinate(body.destinationLongitude, -180, 180);
        const mode = String(body.mode || "driving").toLowerCase();
        if ([originLat, originLon, destinationLat, destinationLon].some(value => value === null)) {
          return json({ ok: false, error: "إحداثيات نقطة البداية أو الوجهة غير صالحة." }, 400);
        }
        if (!["driving", "walking"].includes(mode)) {
          return json({
            ok: false,
            error: mode === "transit"
              ? "مسارات القطارات تحتاج إلى بيانات جداول ومشغّلي النقل في المنطقة."
              : "الملاحة الجوية غير متاحة كمسار قيادة أو مشي. يمكن عرض المسافة الجوية كتقدير منفصل."
          }, 422);
        }

        const straightLineMeters = haversineMeters(originLat, originLon, destinationLat, destinationLon);
        if (mode === "walking" && straightLineMeters > 40000) {
          return json({
            ok: false,
            code: "WALKING_DISTANCE_EXCEEDED",
            straightLineDistanceMeters: Math.round(straightLineMeters),
            error: "المسافة بعيدة جدًا للمشي (أكثر من 40 كم بخط مستقيم). اختر السيارة أو وسيلة نقل بين المدن."
          }, 422);
        }

        let routeData;
        if (mode === "driving") {
          // OSRM is the primary road router. If it has no route or is temporarily
          // unavailable, retry with Valhalla's global auto profile before failing.
          try {
            const target = new URL(
              "https://router.project-osrm.org/route/v1/driving/" +
              originLon + "," + originLat + ";" + destinationLon + "," + destinationLat
            );
            target.searchParams.set("overview", "full");
            target.searchParams.set("geometries", "geojson");
            target.searchParams.set("steps", "true");
            const response = await fetch(target.toString(), {
              headers: { "User-Agent": SEARCH_USER_AGENT, "Accept": "application/json" },
              signal: AbortSignal.timeout(12000)
            });
            if (!response.ok) throw new Error("OSRM HTTP " + response.status);
            const payload = await response.json();
            const route = payload.routes?.[0];
            if (payload.code !== "Ok" || !route?.geometry?.coordinates?.length) {
              throw new Error("OSRM found no drivable route");
            }
            let cumulativeMeters = 0;
            const steps = (route.legs?.[0]?.steps || []).map(step => {
              const maneuver = step.maneuver || {};
              const location = maneuver.location || [];
              const normalized = {
                type: String(maneuver.type || "continue"),
                modifier: String(maneuver.modifier || ""),
                name: String(step.name || ""),
                distanceFromStartMeters: Math.round(cumulativeMeters),
                distanceMeters: Math.round(Number(step.distance) || 0),
                durationSeconds: Math.round(Number(step.duration) || 0),
                longitude: Number(location[0]),
                latitude: Number(location[1])
              };
              cumulativeMeters += Number(step.distance) || 0;
              return normalized;
            }).filter(step => Number.isFinite(step.latitude) && Number.isFinite(step.longitude));
            routeData = {
              distanceMeters: Number(route.distance),
              durationSeconds: Number(route.duration),
              geometry: route.geometry,
              steps,
              provider: "OSRM"
            };
          } catch (osrmError) {
            console.warn("[HorusRoute] OSRM failed; trying Valhalla auto", String(osrmError?.message || osrmError).slice(0, 140));
            routeData = await fetchValhallaRoute(originLat, originLon, destinationLat, destinationLon, "auto");
          }
        } else {
          routeData = await fetchValhallaRoute(originLat, originLon, destinationLat, destinationLon, "pedestrian");
        }

        if (!Number.isFinite(routeData.distanceMeters) ||
            !Number.isFinite(routeData.durationSeconds) ||
            !routeData.geometry?.coordinates?.length) {
          throw new Error("Router returned incomplete route data");
        }
        return json({
          ok: true,
          mode,
          distanceMeters: Math.round(routeData.distanceMeters),
          durationSeconds: Math.round(routeData.durationSeconds),
          geometry: routeData.geometry,
          steps: routeData.steps,
          provider: routeData.provider
        });
      } catch (error) {
        console.error("[HorusRoute] Route request failed", String(error?.message || error).slice(0, 180));
        return json({
          ok: false,
          error: error?.status === 422
            ? (error.message || "لا يوجد مسار مناسب لوسيلة الانتقال المختارة.")
            : "تعذر العثور على مسار صالح بين النقطتين. تحقق من إمكانية الوصول أو حاول مرة أخرى."
        }, Number(error?.status) || 503);
      }
    }

    if (url.pathname === "/v1/search/places" && request.method === "POST") {
      try {
        const body = await readJson(request);
        const latitude = validCoordinate(body.latitude, -90, 90);
        const longitude = validCoordinate(body.longitude, -180, 180);
        let countryCode = String(body.countryCode || "").trim().toUpperCase();
        const category = String(body.category || "").trim().toLowerCase();
        let query = String(body.query || "").trim().slice(0, 64);
        const rawQuery = String(body.rawQuery || query).trim().slice(0, 120);
        const countryScope = await resolveCountryScope(rawQuery);
        const globalCountrySearch = Boolean(countryScope);
        if (countryScope) {
          countryCode = countryScope.countryCode;
          const queryWords = query.split(/\s+/).filter(Boolean);
          query = queryWords.slice(0, Math.max(0, queryWords.length - countryScope.matchedWords)).join(" ").trim();
        }
        const queryTokens = normalizeSearchText(query).split(" ").filter(Boolean);
        const containsKnownBrand = queryTokens.some(token =>
          KNOWN_SEARCH_WORDS.some(brand =>
            token === brand || (token.length >= 4 && levenshteinDistance(token, brand) <= 1)
          )
        );
        const placeScope = !countryScope && query && !containsKnownBrand
          ? await resolvePlaceScope(query, latitude, longitude)
          : null;
        if (placeScope) countryCode = placeScope.countryCode;
        const allowed = new Set(["mosque", "supermarket", "hospital", "pharmacy", "restaurant", "fuel"]);
        if (latitude === null || longitude === null || !/^[A-Z]{2}$/.test(countryCode) || !allowed.has(category)) {
          return json({ ok: false, error: "بيانات البحث عن الأماكن غير مكتملة أو غير صالحة." }, 400);
        }
        const sortLatitude = globalCountrySearch && Number.isFinite(countryScope.latitude)
          ? countryScope.latitude
          : placeScope && Number.isFinite(placeScope.latitude) ? placeScope.latitude : latitude;
        const sortLongitude = globalCountrySearch && Number.isFinite(countryScope.longitude)
          ? countryScope.longitude
          : placeScope && Number.isFinite(placeScope.longitude) ? placeScope.longitude : longitude;
        const scopeKey = globalCountrySearch ? "country" : placeScope
          ? "place:" + placeScope.osmType + ":" + placeScope.osmId
          : latitude.toFixed(3) + ":" + longitude.toFixed(3);
        const cacheKey = "places:v4:" + countryCode + ":" + category + ":" + query.toLocaleLowerCase() + ":" + scopeKey;
        // Await the cached operation so upstream failures are caught by this
        // route's handler and returned as a controlled API error, not a Worker 500.
        return await cachedJson(env, cacheKey, 900, async () => {
          let elements = [];
          let usedRadius = globalCountrySearch || placeScope ? 0 : 25000;

          if (placeScope) {
            const regionalProviders = [
              () => queryNominatimPlaces(category, "", sortLatitude, sortLongitude, {
                bounds: placeScope.bounds
              }),
              async () => {
                const countryResults = await queryPhotonCountry(
                  countryCode, category, "", sortLatitude, sortLongitude
                );
                if (placeScope.bounds) {
                  const { south, north, west, east } = placeScope.bounds;
                  return countryResults.filter(item => {
                    const lat = Number(item.lat ?? item.center?.lat);
                    const lon = Number(item.lon ?? item.center?.lon);
                    return lat >= south && lat <= north && lon >= west && lon <= east;
                  });
                }
                return countryResults.filter(item =>
                  haversineMeters(sortLatitude, sortLongitude, Number(item.lat), Number(item.lon)) <= 15000
                );
              },
              () => queryOverpassPlaceScope(placeScope, category)
            ];
            elements = await collectProviderResults("regional search", regionalProviders);
            elements = elements.map(item => ({ ...item, __horusScopeRank: 0 }));
          } else if (globalCountrySearch) {
            const countryProviders = [
              () => queryNominatimPlaces(category, query, sortLatitude, sortLongitude, { countryCode }),
              () => queryPhotonCountry(countryCode, category, query, sortLatitude, sortLongitude)
            ];
            if (query) countryProviders.push(() => queryOverpassCountry(countryCode, category, query));
            elements = await collectProviderResults("country search", countryProviders);
            elements = elements.map(item => ({ ...item, __horusScopeRank: 1 }));
          } else {
            const latDelta = 25000 / 111320;
            const lonDelta = 25000 / (111320 * Math.max(0.2, Math.cos(latitude * Math.PI / 180)));
            const localBounds = {
              south: latitude - latDelta,
              north: latitude + latDelta,
              west: longitude - lonDelta,
              east: longitude + lonDelta
            };
            const nearbyProviders = [
              () => queryNominatimPlaces(category, query, latitude, longitude, { bounds: localBounds }),
              () => queryPhoton(latitude, longitude, category, query, 25000),
              () => queryOverpass(latitude, longitude, countryCode, category, query, 25000)
            ];
            const nearbyElements = await collectProviderResults("nearby search", nearbyProviders);
            elements = nearbyElements.map(item => ({ ...item, __horusScopeRank: 0 }));

            // If nearby matches are sparse, expand to the rest of the user's
            // country before searching the wider world.
            if (elements.length < 5) {
              const countryProviders = [
                () => queryNominatimPlaces(category, query, latitude, longitude, { countryCode }),
                () => queryPhotonCountry(countryCode, category, query, latitude, longitude)
              ];
              if (query) countryProviders.push(() => queryOverpassCountry(countryCode, category, query));
              const countryElements = await collectProviderResults("country expansion", countryProviders);
              elements.push(...countryElements.map(item => ({ ...item, __horusScopeRank: 1 })));
            }

            if (elements.length < 5) {
              const globalProviders = [
                () => queryNominatimPlaces(category, query, latitude, longitude),
                () => queryPhotonGlobal(category, query, latitude, longitude)
              ];
              const globalElements = await collectProviderResults("global expansion", globalProviders);
              elements.push(...globalElements.map(item => ({ ...item, __horusScopeRank: 2 })));
            }
          }
          const results = [];
          const seen = new Set();
          for (const element of elements) {
            const lat = Number(element.lat ?? element.center?.lat);
            const lon = Number(element.lon ?? element.center?.lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
            const id = String(element.type || "osm") + "/" + String(element.id || "");
            if (seen.has(id)) continue;
            seen.add(id);
            const tags = element.tags || {};
            const name = String(tags.name || tags["name:ar"] || tags.brand || tags["brand:ar"] || tags["name:en"] || "مكان بدون اسم");
            results.push({
              id,
              name,
              latitude: lat,
              longitude: lon,
              type: category,
              distanceMeters: Math.round(haversineMeters(sortLatitude, sortLongitude, lat, lon)),
              scopeRank: Number(element.__horusScopeRank || 0),
              address: [tags["addr:street"], tags["addr:suburb"], tags["addr:city"] || tags["addr:town"]].filter(Boolean).join("، "),
              brand: String(tags.brand || ""),
              openingHours: String(tags.opening_hours || ""),
              region: String(tags["addr:state"] || tags["addr:province"] || tags["addr:region"] || tags["is_in:state"] || ""),
              country: String(tags["addr:country"] || tags["is_in:country"] || countryNameFromCode(tags["addr:country_code"] || countryCode)),
              countryCode: String(tags["addr:country_code"] || countryCode).toLowerCase()
            });
          }
          results.sort((a, b) =>
            (a.scopeRank - b.scopeRank) || (a.distanceMeters - b.distanceMeters)
          );
          return json({
            ok: true,
            countryCode: countryCode.toLowerCase(),
            searchScope: placeScope ? "administrative-area" : globalCountrySearch ? "country" : "nearby+country+global",
            resolvedArea: placeScope?.name || "",
            radiusMeters: usedRadius,
            results: results.slice(0, 40)
          });
        });
      } catch (error) {
        console.error("[HorusSearch] Nearby search failed", String(error?.message || error).slice(0, 220));
        return json({ ok: false, error: "تعذر تحميل الأماكن القريبة الآن. حاول مرة أخرى." }, 503);
      }
    }
    if (url.pathname === "/v1/auth/email-availability" && request.method === "POST") {
      if (!env.HORUS_USERS) return json({ ok: false, error: "Database unavailable" }, 503);
      let registerStage = "request_parse";
      try {
        const body = await readJson(request);
        const username = normalizeEmailUsername(body.username);
        if (!isValidEmailUsername(username)) {
          return json({ ok: false, available: false, error: "اسم البريد غير صالح. استخدم 3 إلى 24 حرفًا إنجليزيًا أو أرقامًا أو نقطة أو شرطة." }, 400);
        }
        const email = username + "@horus.com";
        const existing = await env.HORUS_USERS
          .prepare("SELECT 1 AS found FROM users WHERE email = ? COLLATE NOCASE LIMIT 1")
          .bind(email)
          .first();
        return json({ ok: true, available: !existing, email });
      } catch {
        return json({ ok: false, error: "تعذر التحقق من البريد الآن. حاول مرة أخرى." }, 503);
      }
    }

    if (url.pathname === "/v1/auth/register" && request.method === "POST") {
      if (!env.HORUS_USERS) return json({ ok: false, error: "Database unavailable" }, 503);
      let registerStage = "request_parse";
      try {
        const body = await readJson(request);
        const firstName = String(body.firstName || "").trim();
        const lastName = String(body.lastName || "").trim();
        const phone = String(body.phone || "").trim();
        const username = normalizeEmailUsername(body.username);
        const password = String(body.password || "");
        const email = username + "@horus.com";

        if (firstName.length < 2 || firstName.length > 50 || lastName.length < 2 || lastName.length > 50) {
          return json({ ok: false, error: "يرجى إدخال الاسم الأول واسم العائلة بشكل صحيح." }, 400);
        }
        if (phone.length > 24 || (phone && !/^\+[1-9][0-9]{6,14}$/.test(phone))) {
          return json({ ok: false, error: "رقم الهاتف الدولي غير صالح." }, 400);
        }
        if (!isValidEmailUsername(username)) {
          return json({ ok: false, error: "اسم بريد Horus غير صالح." }, 400);
        }
        if (password.length > 128) {
          return json({ ok: false, error: "كلمة المرور طويلة جدًا. الحد الأقصى 128 حرفًا." }, 400);
        }
        if (passwordStrength(password) === "weak") {
          return json({ ok: false, error: "كلمة المرور ضعيفة. استخدم 8 أحرف على الأقل ومزيجًا من أنواع مختلفة من الرموز." }, 400);
        }

        registerStage = "password_hash";
        registerStage = "password_hash";
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const passwordHash = await hashPassword(password, salt);
        const userId = crypto.randomUUID();
        const saltEncoded = toBase64Url(salt);

        registerStage = "database_insert";
        registerStage = "database_insert";
        const result = await env.HORUS_USERS.prepare(
          "INSERT INTO users (id, first_name, last_name, phone, email, password_hash, password_salt) VALUES (?, ?, ?, ?, ?, ?, ?)"
        ).bind(userId, firstName, lastName, phone || null, email, passwordHash, saltEncoded).run();

        if (!result.success || result.meta?.changes !== 1) {
          const errorCode = "AUTH_REGISTER_DATABASE_INSERT_NO_CHANGE";
          console.error("[HorusAuth] Registration insert returned no change", {
            stage: registerStage,
            errorCode,
            changes: result.meta?.changes ?? null
          });
          return json({
            ok: false,
            error: "تعذر حفظ الحساب في قاعدة البيانات. (رمز: " + errorCode + ")",
            errorCode
          }, 500);
        }

        const session = await createSession(env, userId);
        return json({
          ok: true,
          message: "تم إنشاء حساب Horus بنجاح.",
          sessionToken: session.token,
          expiresAt: session.expiresAt,
          user: { id: userId, firstName, lastName, email }
        }, 201);
      } catch (error) {
        const message = String(error && error.message || "");
        if (message.includes("UNIQUE constraint failed") || message.includes("users.email")) {
          return json({ ok: false, error: "هذا البريد مستخدم بالفعل. اختر اسمًا آخر." }, 409);
        }
        const errorCode = "AUTH_REGISTER_" + registerStage.toUpperCase();
        console.error("[HorusAuth] Registration failed", {
          stage: registerStage,
          errorName: String(error && error.name || "Error"),
          errorMessage: message.slice(0, 300),
          errorCode
        });
        return json({
          ok: false,
          error: "حدث خطأ أثناء إنشاء الحساب. حاول مرة أخرى. (رمز: " + errorCode + ")",
          errorCode
        }, 503);
      }
    }

    if (url.pathname === "/v1/auth/login" && request.method === "POST") {
      if (!env.HORUS_USERS) return json({ ok: false, error: "Database unavailable" }, 503);
      try {
        const body = await readJson(request);
        const email = String(body.email || "").trim().toLowerCase();
        const password = String(body.password || "");
        if (!/^[a-z0-9](?:[a-z0-9._-]{1,22}[a-z0-9])@horus\.com$/.test(email) ||
            email.includes("..") || email.includes(".-") || email.includes("-." ) ||
            !password || password.length > 128) {
          return json({ ok: false, error: "البريد الإلكتروني أو كلمة المرور غير صحيحة." }, 401);
        }

        const user = await env.HORUS_USERS.prepare(
          "SELECT id, first_name, last_name, phone, email, password_hash, password_salt FROM users WHERE email = ? COLLATE NOCASE LIMIT 1"
        ).bind(email).first();

        if (!user) {
          // Perform a password hash even for unknown addresses to reduce timing-based account discovery.
          const dummySalt = new Uint8Array(16);
          await hashPassword(password, dummySalt);
          return json({ ok: false, error: "البريد الإلكتروني أو كلمة المرور غير صحيحة." }, 401);
        }

        const saltText = String(user.password_salt || "").replace(/-/g, "+").replace(/_/g, "/");
        const saltBytes = Uint8Array.from(atob(saltText + "=".repeat((4 - saltText.length % 4) % 4)), c => c.charCodeAt(0));
        const submittedHash = await hashPassword(password, saltBytes);
        const expected = String(user.password_hash || "");
        let mismatch = submittedHash.length ^ expected.length;
        const maxLength = Math.max(submittedHash.length, expected.length);
        for (let i = 0; i < maxLength; i++) {
          mismatch |= (submittedHash.charCodeAt(i) || 0) ^ (expected.charCodeAt(i) || 0);
        }
        if (mismatch !== 0) {
          return json({ ok: false, error: "البريد الإلكتروني أو كلمة المرور غير صحيحة." }, 401);
        }

        const session = await createSession(env, user.id);
        const profileImageData = env.HORUS_MAPS_CONFIG
          ? await env.HORUS_MAPS_CONFIG.get("horus:profile-image:v1:" + user.id)
          : null;
        return json({
          ok: true,
          message: "تم تسجيل الدخول بنجاح.",
          sessionToken: session.token,
          expiresAt: session.expiresAt,
          user: {
            id: user.id,
            firstName: user.first_name,
            lastName: user.last_name,
            phone: user.phone || "",
            email: user.email,
            profileImageData
          }
        });
      } catch (error) {
        console.error("[HorusAuth] Login failed", {
          errorName: String(error && error.name || "Error"),
          errorMessage: String(error && error.message || "").slice(0, 200)
        });
        return json({ ok: false, error: "تعذر تسجيل الدخول الآن. تحقق من اتصالك وحاول مجددًا." }, 503);
      }
    }

    if (url.pathname === "/v1/profile/image" && request.method === "POST") {
      if (!env.HORUS_USERS || !env.HORUS_MAPS_CONFIG) {
        return json({ ok: false, error: "خدمة حفظ الصور غير متاحة حاليًا." }, 503);
      }
      try {
        const user = await getAuthenticatedUser(request, env);
        if (!user) return json({ ok: false, error: "انتهت صلاحية الجلسة. سجل الدخول مرة أخرى." }, 401);
        const raw = await request.text();
        if (raw.length > 400000) return json({ ok: false, error: "الصورة كبيرة جدًا. اختر صورة أصغر." }, 413);
        const body = JSON.parse(raw);
        const imageBase64 = String(body.imageBase64 || "");
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(imageBase64) || imageBase64.length < 100) {
          return json({ ok: false, error: "ملف الصورة غير صالح." }, 400);
        }
        await env.HORUS_MAPS_CONFIG.put(
          "horus:profile-image:v1:" + user.id,
          "data:image/jpeg;base64," + imageBase64
        );
        return json({ ok: true, message: "تم حفظ صورة الحساب." });
      } catch (error) {
        console.error("[HorusProfile] Image upload failed", String(error && error.message || "").slice(0, 200));
        return json({ ok: false, error: "تعذر حفظ صورة الملف الشخصي الآن." }, 503);
      }
    }

    if (url.pathname === "/v1/auth/me" && request.method === "POST") {
      if (!env.HORUS_USERS) return json({ ok: false, error: "Database unavailable" }, 503);
      try {
        const user = await getAuthenticatedUser(request, env);
        if (!user) return json({ ok: false, error: "انتهت صلاحية الجلسة. سجل الدخول مرة أخرى." }, 401);
        const profileImageData = env.HORUS_MAPS_CONFIG
          ? await env.HORUS_MAPS_CONFIG.get("horus:profile-image:v1:" + user.id)
          : null;
        return json({ ok: true, user: {
          id: user.id, firstName: user.first_name, lastName: user.last_name,
          phone: user.phone || "", email: user.email, profileImageData
        }});
      } catch (error) {
        console.error("[HorusAuth] Session lookup failed", String(error && error.message || "").slice(0, 200));
        return json({ ok: false, error: "تعذر التحقق من الجلسة الآن." }, 503);
      }
    }

    if (url.pathname === "/v1/auth/logout" && request.method === "POST") {
      if (!env.HORUS_USERS) return json({ ok: false, error: "Database unavailable" }, 503);
      try {
        const authorization = request.headers.get("Authorization") || "";
        const match = authorization.match(/^Bearer ([A-Za-z0-9_-]{40,100})$/);
        if (!match) return json({ ok: true, message: "تم تسجيل الخروج." });
        const tokenHash = await sha256Base64Url(match[1]);
        await env.HORUS_USERS.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
        return json({ ok: true, message: "تم تسجيل الخروج." });
      } catch (error) {
        console.error("[HorusAuth] Logout failed", String(error && error.message || "").slice(0, 200));
        return json({ ok: false, error: "تعذر تسجيل الخروج من الخادم." }, 503);
      }
    }

    if (url.pathname === "/v1/auth/delete-account" && request.method === "POST") {
      if (!env.HORUS_USERS) return json({ ok: false, error: "Database unavailable" }, 503);
      try {
        const user = await getAuthenticatedUser(request, env);
        if (!user) return json({ ok: false, error: "انتهت صلاحية الجلسة. سجل الدخول مرة أخرى." }, 401);
        const body = await readJson(request);
        const password = String(body.password || "");
        if (!password || password.length > 128) {
          return json({ ok: false, error: "أدخل كلمة المرور لتأكيد حذف الحساب." }, 400);
        }
        const saltText = String(user.password_salt || "").replace(/-/g, "+").replace(/_/g, "/");
        const saltBytes = Uint8Array.from(atob(saltText + "=".repeat((4 - saltText.length % 4) % 4)), c => c.charCodeAt(0));
        const submittedHash = await hashPassword(password, saltBytes);
        const expected = String(user.password_hash || "");
        let mismatch = submittedHash.length ^ expected.length;
        const maxLength = Math.max(submittedHash.length, expected.length);
        for (let i = 0; i < maxLength; i++) {
          mismatch |= (submittedHash.charCodeAt(i) || 0) ^ (expected.charCodeAt(i) || 0);
        }
        if (mismatch !== 0) return json({ ok: false, error: "كلمة المرور غير صحيحة. لم يتم حذف الحساب." }, 401);
        await env.HORUS_USERS.prepare("DELETE FROM users WHERE id = ?").bind(user.id).run();
        // Verify persisted state rather than relying on the D1 changes counter.
        const remainingUser = await env.HORUS_USERS.prepare(
          "SELECT id FROM users WHERE id = ? LIMIT 1"
        ).bind(user.id).first();
        if (remainingUser) {
          return json({ ok: false, error: "تعذر حذف الحساب. لم يتم تأكيد الحذف." }, 500);
        }
        if (env.HORUS_MAPS_CONFIG) {
          try {
            await env.HORUS_MAPS_CONFIG.delete("horus:profile-image:v1:" + user.id);
          } catch (imageCleanupError) {
            console.error("[HorusProfile] Deleted account but profile image cleanup failed", String(imageCleanupError && imageCleanupError.message || "").slice(0, 160));
          }
        }
        return json({ ok: true, message: "تم حذف الحساب نهائيًا." });
      } catch (error) {
        console.error("[HorusAuth] Account deletion failed", String(error && error.message || "").slice(0, 200));
        return json({ ok: false, error: "تعذر حذف الحساب الآن." }, 503);
      }
    }

    if (request.method !== "GET" && request.method !== "POST") {
      return json({ ok: false, error: "Method not allowed" }, 405, { Allow: "GET, POST, OPTIONS" });
    }

    return json({ ok: false, error: "Not found" }, 404);
  }
};
