# Live aircraft positions (ADS-B)

## Provider

HorusMaps currently reads nearby aircraft positions from the community-operated ADSB.lol API:

- API: `https://api.adsb.lol/v2/point/{latitude}/{longitude}/{radius_nm}`
- No API key is required by the public endpoint.
- HorusMaps limits the requested radius to 5–100 nautical miles; the Android interface requests 25 nautical miles.
- The Worker caches responses for 10 seconds and returns at most 300 aircraft ordered by distance.
- The Android map draws up to the 60 nearest aircraft markers while the result panel can list the returned aircraft.

## HorusMaps endpoint

`GET /v1/search/aircraft?lat={latitude}&lon={longitude}&radiusNm=25`

The endpoint is served by the HorusMaps Cloudflare Worker. The Android app calls the Worker, not ADSB.lol directly.

Normalized aircraft fields include ICAO24, callsign, registration, aircraft type, latitude/longitude, barometric altitude, ground status, groundspeed converted to km/h, track, last-seen age, and distance from the requested location.

## Important limitations

- These are aircraft positions observed from ADS-B receivers, not airline schedules.
- The endpoint does not provide guaranteed flight number-to-route matching, departure/arrival schedules, ticket prices, delays, cancellations, or booking inventory.
- Coverage depends on receiver availability and data freshness. A successful response may contain zero aircraft.
- ADS-B visibility is not universal; aircraft without a usable ADS-B signal may not appear.
- HorusMaps must not present these observations as a complete list of all aircraft in the area.

## Attribution and license

The interface attributes the live position feed to ADSB.lol and identifies ODbL 1.0. Review the provider's current API documentation and dataset terms before commercial redistribution. Keep required attribution visible and comply with applicable ODbL share-alike obligations for derived databases.

Provider documentation: https://www.adsb.lol/docs/open-data/api

## Deployment

The route is included in the Worker source on `feature/advanced-search-navigation`. Preview and Production deployments are separate. Do not deploy the route to Production without explicit approval.
