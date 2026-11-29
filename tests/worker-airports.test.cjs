const { readFileSync } = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const workerSource = readFileSync(path.join(__dirname, "..", "worker.js"), "utf8")
  .replace("export default {", "globalThis.__worker = {");

function loadAirportLookup(fetchMock) {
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
    workerSource + "\nglobalThis.__test = { findNearbyOpenAirportsUncached };",
    sandbox,
    { filename: "worker.js" }
  );
  return sandbox.__test.findNearbyOpenAirportsUncached;
}

const airportCsv = [
  "id,ident,type,name,latitude_deg,longitude_deg,iso_country,iata_code,scheduled_service",
  '1,HECA,large_airport,"Cairo International Airport",30.1219,31.4056,EG,CAI,yes',
  '2,HEBA,medium_airport,"Borg El Arab Airport",30.9177,29.6964,EG,HBE,yes',
  '3,OERK,large_airport,"King Khalid International Airport",24.9576,46.6988,SA,RUH,yes',
  '4,OEJN,large_airport,"King Abdulaziz International Airport",21.6796,39.1565,SA,JED,yes',
  '5,TEST,large_airport,"Unscheduled Airport",30.1,31.2,EG,TST,no'
].join("\n") + "\n" + Array.from({ length: 30 }, (_, index) =>
  `\u0024{index + 6},IGNORED\u0024{index},small_airport,"Unused Test Airport \u0024{index}",0,0,ZZ,,no`
).join("\n");

function mockFetch(overpassElements) {
  return async url => {
    if (String(url).includes("raw.githubusercontent.com")) {
      return new Response(airportCsv, { status: 200, headers: { "Content-Type": "text/csv" } });
    }
    return new Response(JSON.stringify({ elements: overpassElements }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  };
}

test("uses OurAirports when Overpass returns HTTP 200 with no IATA-tagged airports", async () => {
  const lookup = loadAirportLookup(mockFetch([]));
  const airports = await lookup(30.0444, 31.2357, {});

  assert.ok(airports.some(airport => airport.iataCode === "CAI"));
  assert.ok(airports.some(airport => airport.iataCode === "HBE"));
  assert.ok(!airports.some(airport => airport.iataCode === "JED"));
  assert.ok(!airports.some(airport => airport.iataCode === "TST"));
});

test("supplements incomplete Overpass results and deduplicates IATA codes", async () => {
  const overpassElements = [{
    type: "node",
    id: 10,
    lat: 30.1219,
    lon: 31.4056,
    tags: { iata: "CAI", name: "Cairo International Airport" }
  }];
  const lookup = loadAirportLookup(mockFetch(overpassElements));
  const airports = await lookup(30.0444, 31.2357, {});

  assert.equal(airports.filter(airport => airport.iataCode === "CAI").length, 1);
  assert.ok(airports.some(airport => airport.iataCode === "HBE"));
  for (let index = 1; index < airports.length; index++) {
    assert.ok(airports[index - 1].distanceMeters <= airports[index].distanceMeters);
  }
});
