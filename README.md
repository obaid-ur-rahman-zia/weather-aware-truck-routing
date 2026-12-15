# Weather-Aware Truck Routing

A React + Django app that helps a truck driver pick the safest route. It compares three route
options by the weather the truck will meet **at each checkpoint, at the hour it gets there**,
applies the risk and load-weight rules, and recommends a route.

- **Live app:** https://weather-aware-truck-routing-xi-ten.vercel.app
- **API:** https://truck-routing-api-seven.vercel.app/api/health/
- **Walkthrough:** https://www.loom.com/share/1d7e719388e74ff08c66cd56338e013d

> Both run on Vercel's free tier. The API is a serverless function, so the first request after a
> quiet spell is slower while it starts; the app says so while it waits.

## What it does

1. You enter origin, destination, departure time, load weight and a checkpoint interval (10 / 25 / 50 mi).
2. The API finds **3 truck routes** (OpenRouteService, heavy-goods-vehicle profile).
3. Along each route it places a checkpoint every _interval_ miles and works out the truck's **ETA** there.
4. It fetches the hourly forecast (Open-Meteo) for each checkpoint **at that ETA** and classifies the risk.
5. It ranks the routes and explains the recommendation in one sentence.
6. The map shows every route painted by risk, every checkpoint (click for ETA, wind/rain/snow, risk and why),
   route summaries, and a **weather heatmap of the trip corridor with a 0–48 h slider**. While you scrub the
   slider, a marker shows where each truck would be at that hour.

## Architecture

```
React (Vite, TS, MapLibre, shadcn/ui)           Django + DRF  (backend/planner)
──────────────────────────                      ─────────────────────────────────────────────
TripForm ──POST /api/plan/────────────────────▶ views.PlanView ─▶ services.plan_trip
                                                   ├─ ors.py          geocode, HGV directions, snap  ─▶ OpenRouteService
                                                   ├─ routes.py       3 distinct route options
                                                   ├─ checkpoints.py  checkpoints + ETA per checkpoint
                                                   ├─ weather.py      batched hourly forecasts       ─▶ Open-Meteo
                                                   ├─ risk.py         risk + load rules   (pure)
                                                   └─ recommend.py    summaries + ranking (pure)
MapView / ForecastBar ─POST /api/heatmap/──────▶ views.HeatmapView ─▶ services.corridor_heatmap
                                                   └─ heatmap.py      corridor grid (pure) + weather.py
```

| Backend module | Responsibility |
| --- | --- |
| `ors.py` | Thin OpenRouteService client: geocoding, HGV directions, snapping points to roads. Returns dataclasses, never raw JSON. |
| `routes.py` | Produces 3 distinct routes (see below). |
| `checkpoints.py` | Cumulative distance/time profile of a route; checkpoints with ETA and the miles each one covers. |
| `weather.py` | Open-Meteo client: many locations per request, 15-min cache per location, forecast-window handling. |
| `risk.py` | The risk table and load rules. Pure functions. |
| `recommend.py` | Route risk summaries, ranking, and the one-line explanation. Pure functions. |
| `heatmap.py` | Builds the grid of points covering the corridor around the routes. Pure functions. |
| `services.py` | Wires the above together and shapes the JSON. |

| Frontend file | Responsibility |
| --- | --- |
| `App.tsx` | State and request flow (plan, then heatmap). |
| `components/MapView.tsx` | MapLibre map: risk-painted routes, checkpoints, popups, labels, truck markers, heatmap. |
| `components/ForecastBar.tsx` | 0–48 h slider, play button, metric switch, legend, trip-window band. |
| `components/RouteList.tsx`, `RecommendationSign.tsx`, `TripForm.tsx`, `Shield.tsx` | Sidebar UI. |
| `components/ui/` | [shadcn/ui](https://ui.shadcn.com) components (Radix + Tailwind), themed with road-sign colours in `index.css`. |
| `styles.css` | Layout, the guide sign and the map's DOM markers/popups (things shadcn doesn't cover). |
| `geo.ts`, `heat.ts`, `risk.ts`, `format.ts` | Small pure helpers (unit-tested). |

## How the logic works

### Three route options
1. Ask ORS for alternative routes. The public ORS API only computes alternatives for trips up to
   ~100 km, so on real truck trips this returns just the fastest route.
2. Top up with **detours**: route origin → waypoint → destination, with the waypoint pushed sideways
   from the straight origin–destination line (10%, 20%, 35% of the trip length, at ½, ⅓ and ⅔ of the
   way, left and right, smallest first). All candidate waypoints are snapped onto the truck road
   network in **one** request; ones in the sea or wilderness are dropped. The rest are routed four at a
   time (in parallel), stopping as soon as there are three routes.
3. A detour sharing more than 85% of its path with an existing route is "the same route". If a region
   only has two real corridors, the most different leftover detour (under 95% shared) is used rather than
   showing fewer than three options. Routes are labelled A, B, C fastest first.

Geocoded points that aren't within 350 m of a truck-routable road (e.g. El Paso's city centroid sits in
a mountain park) are snapped onto the road network and retried.

### Checkpoints and ETA
- Checkpoints sit at mile 0 (departure), every _interval_ miles, and at the destination.
- ORS gives a duration for every instruction step. Each step's time is spread over its geometry in
  proportion to distance, giving an elapsed time at every point of the route. A checkpoint's ETA is
  departure + the interpolated elapsed time at its position, so slow city streets and fast interstates
  are both reflected (no single average speed).
- Each checkpoint **covers** the stretch of road closer to it than to its neighbours (half the gap on
  each side). Covered miles add up exactly to the route length, and risk miles are counted on them.

### Weather
- Open-Meteo hourly forecast: `wind_speed_10m` (mph), `rain` + `showers` (in), `snowfall` (in).
  Hourly precipitation is the amount over the hour, i.e. already in/hr.
- Each checkpoint uses the forecast hour nearest its ETA. Coordinates are rounded to 0.01° (~1 km,
  finer than the models' grid) to share lookups; up to 100 locations go in one request.
- Forecasts reach 16 days ahead. Checkpoints whose ETA is beyond that are **flagged**
  ("beyond the forecast window"), shown in grey, and left out of risk scoring (reported as unknown miles).
  Departure is limited to 14 days ahead.

### Risk rules
| Condition | Low | Moderate | High | Severe | No Travel |
| --- | --- | --- | --- | --- | --- |
| Wind | < 25 mph | 25–34 | 35–44 | 45–54 | ≥ 55 mph |
| Rain | < 0.10 in/hr | 0.10–0.25 | 0.25–0.50 | 0.50–1.00 | > 1.00 |
| Snow | < 0.5 in/hr | 0.5–1.0 | 1.0–2.0 | 2.0–3.0 | > 3.0 |

Load rules (applied to wind): ≥ 55 mph → No Travel for any load; 45–54 mph with load > 30,000 lb → No
Travel; 35–44 mph with load > 40,000 lb → Severe. A checkpoint's risk is the **worst** of wind (after
load rules), rain and snow.

### Recommendation
Routes are ranked by, in order:
0. any **No Travel** checkpoint → ranked last and flagged "Not recommended" (fewer No Travel miles ranks higher among those);
   then fewest miles **without a forecast** (only when the trip runs past the 16-day forecast window);
1. fewest **Severe** miles; 2. fewest **High** miles;
3. lowest **average risk** (Low = 0 … No Travel = 4, weighted by covered miles);
4. shortest **travel time**.

Miles are compared at 0.1 mi and average risk at 0.01 so floating-point noise can't decide a real tie.
The sign in the sidebar states the first criterion that separated the winner from the runner-up, e.g.
"Fewest severe-risk miles (0 vs 25 on Route A)". If every route has No Travel conditions, no route is
recommended and the app suggests delaying departure.

### Corridor heatmap and the 0–48 h slider
- The API builds a regular grid of points within a corridor around all routes (half-width ≈ 8% of the
  trip, 30–80 km), coarsened to at most 250 points, and fetches **all 49 hours at once**.
- The browser turns that into one GeoJSON point per grid cell with a precomputed weight for every
  metric × hour. Moving the slider only changes which property MapLibre's native heatmap layer reads
  (`setPaintProperty`), with no API call and no data upload.
- Two heatmap layers read the same data and cross-fade on each hour step (the hidden one switches to
  the new hour, then their opacities swap; MapLibre transitions opacity on the GPU). Trucks glide to
  their new position over the same ~0.5 s, so playback looks continuous instead of jumping hour to hour.
- Metrics: **Risk** (same rules and load as the checkpoints) and raw **Wind / Rain / Snow**, scaled so
  colours line up with the risk legend. Calm cells get a faint green wash, so "checked and calm" looks
  different from "no forecast" (transparent).
- Hour 0 is the departure hour. A band on the slider marks when the selected route's truck is on the road.

## Assumptions and ambiguities

| Question | Decision |
| --- | --- |
| A value exactly on a boundary (e.g. rain 0.25) | Belongs to the **higher** level (lower bound inclusive): 0.25 in/hr = High, 35 mph = High. |
| Top levels written as "> 1.00" / "> 3.0" | Taken literally: rain of exactly 1.00 in/hr is Severe; above it is No Travel. Wind "≥ 55" is inclusive. |
| Load exactly 30,000 / 40,000 lb | The rules say "> 30,000" / "> 40,000", so exactly those loads are not escalated. |
| How No Travel affects ranking | Any No Travel checkpoint puts the route last and marks it "Not recommended"; ranking within those continues by No Travel miles, then the normal criteria. |
| "Miles" of risk | Each checkpoint represents the road nearest to it (≈ _interval_ miles; half at the ends), so totals equal the route length. |
| Wind | Sustained 10 m wind speed (the table doesn't mention gusts). |
| Rain | `rain + showers` (Open-Meteo splits stratiform and convective rain). |
| Truck ETA | ORS heavy-vehicle drive times; rest breaks and hours-of-service limits are not modelled. |
| Time zones | Times are stored in UTC and shown in the viewer's time zone. |
| Geocoding | Biased to the US (`GEOCODE_COUNTRY=US`); `lat, lng` can be typed directly. |
| Forecast beyond 16 days | Flagged as unavailable and not guessed. Those miles are excluded from the risk numbers, but a route with fewer unforecast miles ranks higher: weather we can't see isn't treated as safe. |
| Risk vs. travel time | Safety first: time only breaks ties once the risk criteria are equal (the brief's ranking order). A faster route never beats one with fewer Severe/High miles. |
| Nearest forecast hour | Each checkpoint uses the hourly forecast nearest to its ETA (half past rounds up). |
| Same place twice | Inputs that resolve to points under 1 km apart are rejected as the same place. |

## API

`POST /api/plan/` and `POST /api/heatmap/` take the same body:

```json
{
  "origin": "Denver, CO",
  "destination": "Salt Lake City, UT",
  "departure_time": "2026-12-16T14:00:00Z",
  "load_weight_lb": 35000,
  "interval_miles": 25
}
```

- `/api/plan/` → `routes[]` (geometry, distance, duration, arrival, rank, `recommended`,
  `not_recommended`, risk `summary`, `checkpoints[]` with ETA, weather, risk and reasons) and a
  `recommendation` `{route_id, reason, all_routes_no_travel}`.
`departure_time` is optional (defaults to now; up to 14 days ahead) and `interval_miles` defaults to 25.

- `/api/heatmap/` → `start`, `hours` (49), `corridor_km`, `spacing_km`, `points[]`, plus `wind_mph`,
  `rain_in_hr`, `snow_in_hr`, `risk_level` arrays indexed `[point][hour]`, and the `risk_levels` names.
- `GET /api/health/` → `{"status": "ok"}`.

Errors come back as `{"detail": "..."}` (upstream or planning problems) or `{"field": ["..."]}` /
`{"non_field_errors": ["..."]}` (validation).

## Third-party services

| Service | Used for | Why |
| --- | --- | --- |
| [OpenRouteService](https://openrouteservice.org) (`api.heigit.org`) | Geocoding, truck (HGV) routing, snapping | Free key, has a heavy-goods-vehicle profile and per-step durations. Note: ORS moved from `api.openrouteservice.org` to `api.heigit.org` in Nov 2026. |
| [Open-Meteo](https://open-meteo.com) | Hourly forecasts | No key, many locations per request, hourly data 16 days ahead in mph / inches. |
| [OpenFreeMap](https://openfreemap.org) + [MapLibre GL](https://maplibre.org) | Basemap and rendering | Free vector tiles without a key; MapLibre has a native GPU heatmap layer. |

Free-tier limits: ORS allows ~40 routing requests per minute, and planning a new trip uses up to ~12.
Results are cached (geocoding 24 h, routes 1 h, forecasts 15 min), so re-planning the same trip with a
different load, time or interval doesn't call ORS again.

## Performance

- Route options are cached per origin/destination; the heatmap request reuses them.
- External calls run in parallel where independent (both geocodes; detour batches; forecast batches).
- Responses are gzip-compressed (a long trip's plan: ~390 kB → ~105 kB; heatmap: ~155 kB → ~20 kB).
- Typical timings measured from a dev machine far from the API servers: a new Denver → Salt Lake
  City plan ≈ 12–19 s, its heatmap ≈ 6 s; repeat plans ≈ 0.4 s from cache. Most of a new plan's time is
  OpenRouteService (finding three distinct long-distance routes); the weather fetch is ~2 s even for
  ~300 checkpoints.
- The map is created once; new plans call `setData`, route selection and the slider only change paint
  properties, and truck markers are moved, not recreated.
- MapLibre (~286 kB gzipped) is lazy-loaded in its own chunk, so the form renders from ~105 kB of JS
  first. A map failure (e.g. no WebGL) is caught by an error boundary and the results still work.
- The route list and weather list are memoised and the date formatters are built once, so a slider
  step re-renders only the forecast bar and the map. Measured while playing a Chicago → Dallas plan at
  a 10-mile interval (~300 checkpoints per route) in Chrome on an integrated GPU: 60 fps (16.7 ms
  median and p95 frame time) and no main-thread task over 50 ms. Before the memoisation each hour step
  caused a ~130 ms stall.
- Motion (the opening globe flight, route draw-in, cross-fades, truck glides) is skipped entirely
  when the OS asks for reduced motion.

## Running locally

Requirements: Python 3.12, Node 20+, a free [ORS API key](https://openrouteservice.org/dev/#/signup).

```bash
# Backend
cd backend
python -m venv .venv
source .venv/Scripts/activate # Git Bash on Windows; .venv\Scripts\activate in PowerShell/cmd; source .venv/bin/activate on macOS/Linux
pip install -r requirements.txt
cp .env.example .env           # then set ORS_API_KEY and DJANGO_SECRET_KEY
python manage.py runserver     # http://localhost:8000

# Frontend (second terminal)
cd frontend
npm install
cp .env.example .env           # VITE_API_BASE_URL=http://localhost:8000
npm run dev                    # http://localhost:5173
```

### Tests

```bash
cd backend && python -m pytest      # risk boundaries, load rules, ranking tie-breaks, ETA, routes, weather, API
cd frontend && npm test             # geometry, heatmap scaling and features
```

The backend tests never hit the network (ORS and Open-Meteo are faked).

## Deployment

The live app is two Vercel projects built from this one repository; every push to `master` redeploys both.

**Backend → Vercel** (Django is detected automatically)
1. Import the repository and set the root directory to `backend`.
2. Environment variables: `ORS_API_KEY`, `DJANGO_SECRET_KEY` (any long random string), `DJANGO_DEBUG=false`,
   `DJANGO_ALLOWED_HOSTS=.vercel.app`, and `CORS_ALLOWED_ORIGINS` set to the frontend URL
   **without** a trailing slash (otherwise browsers' CORS checks fail).
3. Caches are in memory, per function instance. That is fine for a demo; Redis would be the shared option.

**Frontend → Vercel**
1. Import the repository again as a second project, root directory `frontend` (Vite is detected automatically).
2. Set `VITE_API_BASE_URL` to the backend URL (no trailing slash) and deploy.

**Backend → Render** (alternative, `render.yaml` at the repo root): New → Blueprint → this repository, then fill
in `ORS_API_KEY` and `CORS_ALLOWED_ORIGINS`. It runs `gunicorn` with one process and 8 threads, so all
requests share the in-memory cache.

## Limitations and next steps

- Detour routes are generated, not "true" alternatives; in regions with one sensible corridor the third
  option can be a modest variation.
- No hours-of-service / rest-break modelling in ETAs.
- In-memory caches reset on restart; a shared cache (Redis) would be the next step for multiple instances.
- Wind gusts, visibility and road-surface temperature would make the risk model more realistic but are
  outside the brief's rules.
