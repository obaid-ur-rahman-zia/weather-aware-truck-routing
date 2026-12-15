"""Thin HTTP client for OpenRouteService (directions + geocoding).

Knows nothing about Django; settings are passed in. Returns plain dataclasses so the rest of the
code never touches raw ORS JSON.
"""

import time
from dataclasses import dataclass

import requests

from .geo import LngLat

# ORS moved from api.openrouteservice.org to api.heigit.org (old host shut down 2026-11-24).
DEFAULT_BASE_URL = "https://api.heigit.org"
DIRECTIONS_PATH = "/openrouteservice/v2/directions/driving-hgv/geojson"
SNAP_PATH = "/openrouteservice/v2/snap/driving-hgv"
GEOCODE_PATH = "/pelias/v1/search"
AUTOCOMPLETE_PATH = "/pelias/v1/autocomplete"


class OrsError(Exception):
    """An upstream ORS failure, carrying the HTTP status our API should respond with."""

    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


@dataclass(frozen=True)
class Place:
    label: str
    lng: float
    lat: float

    @property
    def coords(self) -> LngLat:
        return (self.lng, self.lat)


@dataclass(frozen=True)
class RouteStep:
    """One ORS instruction step: covers geometry[start_index..end_index]."""

    start_index: int
    end_index: int
    distance_m: float
    duration_s: float


@dataclass
class Route:
    coordinates: list[LngLat]
    distance_m: float
    duration_s: float
    steps: list[RouteStep]
    source: str = "ors"  # "ors" (primary/alternative) or "via_detour"


class OrsClient:
    def __init__(self, api_key: str, base_url: str = DEFAULT_BASE_URL, timeout: float = 25):
        if not api_key:
            raise OrsError("ORS_API_KEY is not configured on the server.", status_code=500)
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        # One session = reused keep-alive connections, saving a TLS handshake on every call.
        # The key goes in the Authorization header for every endpoint (routing and geocoding).
        self.session = requests.Session()
        self.session.headers.update({"Authorization": api_key, "Accept": "application/json, application/geo+json"})

    # --- Geocoding ------------------------------------------------------------
    def geocode(self, text: str, country: str | None = None) -> Place:
        params = {"text": text, "size": 1}
        if country:
            params["boundary.country"] = country
        data = self._request("GET", GEOCODE_PATH, params=params)

        features = data.get("features") or []
        if not features:
            raise OrsError(f"Could not find a location for '{text}'.", status_code=400)
        lng, lat = features[0]["geometry"]["coordinates"][:2]
        return Place(label=features[0]["properties"].get("label", text), lng=lng, lat=lat)

    def autocomplete(self, text: str, country: str | None = None, size: int = 6) -> list[Place]:
        """Place suggestions for a partly typed name (for the search box)."""
        params = {"text": text, "size": size}
        if country:
            params["boundary.country"] = country
        data = self._request("GET", AUTOCOMPLETE_PATH, params=params)
        return [
            Place(label=f["properties"].get("label", text), lng=f["geometry"]["coordinates"][0], lat=f["geometry"]["coordinates"][1])
            for f in data.get("features") or []
        ]

    # --- Snapping -------------------------------------------------------------
    def snap_to_road(self, points: list[LngLat], radius_m: int = 5000) -> list[LngLat | None]:
        """Move each point onto the nearest truck-routable road (one request for all points).

        Returns None for a point with no such road within `radius_m`. Directions requires every
        point to be within 350 m of a routable road; city centroids (El Paso's sits in a mountain
        park) and detour waypoints in empty terrain can miss that, so they are snapped first.
        """
        body = {"locations": [list(p) for p in points], "radius": radius_m}
        locations = self._request("POST", SNAP_PATH, json=body)["locations"]
        return [(loc["location"][0], loc["location"][1]) if loc else None for loc in locations]

    # --- Directions -----------------------------------------------------------
    def directions(self, coordinates: list[LngLat], alternatives: int = 0) -> list[Route]:
        """Heavy-goods-vehicle route(s) through the given points.

        `alternatives` > 1 asks ORS for up to that many alternative routes. ORS only supports
        alternatives for a single origin→destination pair and (on the public API) short trips.
        """
        # Each point must be within 350 m of a routable road (server limit; see snap_to_road).
        body: dict = {"coordinates": [list(c) for c in coordinates], "instructions": True, "units": "m"}
        if alternatives > 1:
            body["alternative_routes"] = {"target_count": alternatives, "weight_factor": 1.6, "share_factor": 0.6}

        data = self._request("POST", DIRECTIONS_PATH, json=body)
        return [_parse_route_feature(f) for f in data.get("features", [])]

    # --- Internals ------------------------------------------------------------
    def _request(self, method: str, path: str, **kwargs) -> dict:
        for attempt in range(GATEWAY_ATTEMPTS):
            try:
                response = self.session.request(method, self.base_url + path, timeout=self.timeout, **kwargs)
            except requests.RequestException as exc:
                raise OrsError(f"Routing service unreachable: {exc}") from exc
            if response.ok:
                return response.json()
            # ORS's gateway answers 502–504 when its backend is briefly unreachable; one quick
            # retry rides out most of those blips.
            if response.status_code not in GATEWAY_ERRORS or attempt == GATEWAY_ATTEMPTS - 1:
                break
            time.sleep(GATEWAY_RETRY_DELAY_S)

        if response.status_code in GATEWAY_ERRORS:
            raise OrsError(ORS_DOWN_MESSAGE, status_code=503)
        raise OrsError(_error_message(response), status_code=_map_status(response.status_code))


def _parse_route_feature(feature: dict) -> Route:
    props = feature["properties"]
    summary = props.get("summary", {})
    steps = [
        RouteStep(
            start_index=step["way_points"][0],
            end_index=step["way_points"][1],
            distance_m=step.get("distance", 0.0),
            duration_s=step.get("duration", 0.0),
        )
        for segment in props.get("segments", [])
        for step in segment.get("steps", [])
    ]
    return Route(
        coordinates=[(c[0], c[1]) for c in feature["geometry"]["coordinates"]],
        distance_m=summary.get("distance", 0.0),
        duration_s=summary.get("duration", 0.0),
        steps=steps,
    )


GATEWAY_ERRORS = (502, 503, 504)
GATEWAY_ATTEMPTS = 2
GATEWAY_RETRY_DELAY_S = 0.8
ORS_DOWN_MESSAGE = (
    "The routing service (OpenRouteService) is temporarily unavailable. Please try again in a few minutes."
)

# ORS error code for "Route could not be found" (e.g. Honolulu → Denver: no road between them).
ORS_ROUTE_NOT_FOUND = 2009


def _error_message(response: requests.Response) -> str:
    try:
        error = response.json().get("error")
    except ValueError:
        error = None
    if isinstance(error, dict):
        if error.get("code") == ORS_ROUTE_NOT_FOUND:
            return "No truck route connects these two places by road."
        return f"Routing service error: {error.get('message', 'unknown error')}"
    if isinstance(error, str):
        return f"Routing service error: {error}"
    return f"Routing service returned HTTP {response.status_code}."


def _map_status(upstream_status: int) -> int:
    # A 4xx from ORS for directions/geocoding usually means "no route / bad location" → the
    # client's input is the problem. Auth failures and 5xx are our (server-side) problem.
    if upstream_status in (401, 403):
        return 500
    if upstream_status == 429:
        return 503
    if 400 <= upstream_status < 500:
        return 400
    return 502
