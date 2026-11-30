const { readFileSync } = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const workerSource = readFileSync(path.join(__dirname, "..", "worker.js"), "utf8")
  .replace("export default {", "globalThis.__worker = {");

function loadAircraftLookup(fetchMock) {
  const sandbox = {
    fetch: fetchMock,
    console,
    URL,
    AbortSignal,
    Response,
    TextEncoder,
    btoa,
    crypto: globalThis.crypto
  };
  vm.runInNewContext(
    workerSource + "\nglobalThis.__test = { findNearbyAircraftFromAdsbLol };",
    sandbox,
    { filename: "worker.js" }
  );
  return sandbox.__test.findNearbyAircraftFromAdsbLol;
}

test("normalizes live ADS-B aircraft and handles aircraft on the ground", async () => {
  let requestedUrl = "";
  const lookup = loadAircraftLookup(async (url, options) => {
    requestedUrl = String(url);
    assert.match(options.headers["User-Agent"], /HorusMaps/);
    return new Response(JSON.stringify({
      total: 2,
      ac: [
        {
          hex: "a1b2c3", flight: " HOR123 ", r: "N123HR", t: "A320",
          lat: 24.72, lon: 46.68, alt_baro: 35000, gs: 430, track: 91,
          squawk: "1234", seen: 2
        },
        {
          hex: "d4e5f6", flight: "HR456", lat: 24.73, lon: 46.69,
          alt_baro: "ground", gs: 0, track: 180, seen: 1
        }
      ]
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  });

  const aircraft = await lookup(24.717, 46.685, 25);
  assert.match(requestedUrl, /api\.adsb\.lol\/v2\/point\/24\.717\/46\.685\/25$/);
  assert.equal(aircraft.length, 2);
  assert.equal(aircraft[0].icao24, "a1b2c3");
  assert.equal(aircraft[0].callsign, "HOR123");
  assert.equal(aircraft[0].speedKmh, 796);
  assert.equal(aircraft[1].onGround, true);
  assert.equal(aircraft[1].altitudeFeet, null);
});

test("clamps requested radius and ignores aircraft without valid coordinates", async () => {
  let requestedUrl = "";
  const lookup = loadAircraftLookup(async url => {
    requestedUrl = String(url);
    return new Response(JSON.stringify({
      ac: [
        { hex: "bad001", lat: null, lon: 46.6 },
        { hex: "good01", lat: 24.8, lon: 46.7, alt_baro: 12000 }
      ]
    }), { status: 200 });
  });
  const aircraft = await lookup(24.7, 46.6, 500);
  assert.match(requestedUrl, /\/100$/);
  assert.equal(aircraft.length, 1);
  assert.equal(aircraft[0].icao24, "good01");
});

test("rejects invalid upstream payloads", async () => {
  const lookup = loadAircraftLookup(async () =>
    new Response(JSON.stringify({ aircraft: [] }), { status: 200 })
  );
  await assert.rejects(() => lookup(24.7, 46.6, 25), /invalid aircraft payload/);
});
