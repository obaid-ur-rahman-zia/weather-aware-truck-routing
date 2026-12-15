"""Orchestration: wires geocoding, routing, checkpoints, weather and risk into API responses.

The domain logic lives in pure modules (risk.py, recommend.py, checkpoints.py, heatmap.py);
this module does the I/O and shapes the JSON.
"""

import hashlib
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

from django.conf import settings
from django.core.cache import cache

from .checkpoints import Checkpoint, build_checkpoints
from .geo import bbox, haversine_m, meters_to_miles
from .heatmap import corridor_grid, corridor_km_for, thin_by_distance
from .ors import OrsClient, Place, Route
from .recommend import RouteRiskSummary, explain, rank_routes, summarize
from .risk import RiskAssessment, RiskLevel, assess
from .routes import build_route_options
from .weather import HourlyForecast, WeatherSample, floor_hour, forecast_horizon, get_hourly_forecasts, round_point

GEOCODE_CACHE_SECONDS = 24 * 60 * 60
ROUTE_CACHE_SECONDS = 60 * 60
ROUTE_COUNT = 3
ROUTE_LABELS = "ABCDEFGHIJ"
HEATMAP_HOURS = 48

# "lat, lng" typed directly, e.g. "41.8781, -87.6298"
_LAT_LNG_PATTERN = re.compile(r"^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$")


# --- Geocoding & routes --------------------------------------------------------------------


def get_ors_client() -> OrsClient:
    return OrsClient(settings.ORS_API_KEY, settings.ORS_BASE_URL, settings.HTTP_TIMEOUT_SECONDS)


def resolve_place(client: OrsClient, text: str) -> Place:
    """Turn user input into coordinates: accepts 'lat, lng' or a free-text address."""
    match = _LAT_LNG_PATTERN.match(text)
    if match:
        lat, lng = float(match.group(1)), float(match.group(2))
        if -90 <= lat <= 90 and -180 <= lng <= 180:
            return Place(label=f"{lat:.4f}, {lng:.4f}", lng=lng, lat=lat)
        # Looks like coordinates but isn't valid: say so rather than geocoding "95, -87" as an address.
        raise PlanningError(f"'{text}' isn't a valid 'lat, lng' (latitude -90 to 90, longitude -180 to 180).")

    normalized = f"{settings.GEOCODE_COUNTRY}|{text.strip().lower()}"
    cache_key = "geocode:" + hashlib.sha1(normalized.encode()).hexdigest()
    place = cache.get(cache_key)
    if place is None:
        place = client.geocode(text, country=settings.GEOCODE_COUNTRY or None)
        cache.set(cache_key, place, GEOCODE_CACHE_SECONDS)
    return place


def get_route_options(client: OrsClient, origin: Place, destination: Place, count: int) -> list[Route]:
    """Route options for a trip, cached: road geometry doesn't change with load, departure time or
    checkpoint interval, so re-planning the same trip costs no ORS calls (which are rate-limited)."""
    cache_key = f"routes:{count}:{origin.lng:.4f},{origin.lat:.4f}:{destination.lng:.4f},{destination.lat:.4f}"
    routes = cache.get(cache_key)
    if routes is None:
        routes = build_route_options(client, origin.coords, destination.coords, count=count)
        # A short result may be due to a transient ORS failure (e.g. rate limit): don't pin it.
        if len(routes) >= count:
            cache.set(cache_key, routes, ROUTE_CACHE_SECONDS)
    return routes


class PlanningError(Exception):
    """A trip we can't plan for a reason the user can fix (shown as a 400)."""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


MIN_SUGGEST_CHARS = 3


def suggest_places(text: str) -> list[dict]:
    """Autocomplete suggestions for the search box, cached like geocoding (typing repeats a lot)."""
    text = text.strip()
    if len(text) < MIN_SUGGEST_CHARS:
        return []
    normalized = f"{settings.GEOCODE_COUNTRY}|{text.lower()}"
    cache_key = "suggest:" + hashlib.sha1(normalized.encode()).hexdigest()
    places = cache.get(cache_key)
    if places is None:
        places = get_ors_client().autocomplete(text, country=settings.GEOCODE_COUNTRY or None)
        cache.set(cache_key, places, GEOCODE_CACHE_SECONDS)
    return [_place_payload(place) for place in places]


# Two inputs that resolve closer than this are the same place (e.g. "Denver" and "Denver, CO").
SAME_PLACE_METERS = 1000


def _places_and_routes(origin_text: str, destination_text: str) -> tuple[Place, Place, list[Route]]:
    client = get_ors_client()
    # Geocode both ends in parallel: each lookup is a ~1–4 s round trip to ORS.
    with ThreadPoolExecutor(max_workers=2) as pool:
        origin, destination = pool.map(lambda text: resolve_place(client, text), [origin_text, destination_text])
    if haversine_m(origin.coords, destination.coords) < SAME_PLACE_METERS:
        raise PlanningError("Origin and destination are the same place. Enter two different locations.")
    return origin, destination, get_route_options(client, origin, destination, ROUTE_COUNT)


# --- Trip plan ---------------------------------------------------------------------------------


def plan_trip(trip: dict) -> dict:
    """Routes + checkpoints with ETA, weather and risk + route summaries + recommendation."""
    origin, destination, routes = _places_and_routes(trip["origin"], trip["destination"])
    departure: datetime = trip["departure_time"]
    load_lb: int = trip["load_weight_lb"]

    checkpoints_by_route = [build_checkpoints(route, departure, trip["interval_miles"]) for route in routes]
    all_checkpoints = [cp for checkpoints in checkpoints_by_route for cp in checkpoints]
    forecasts = get_hourly_forecasts(
        [(cp.lng, cp.lat) for cp in all_checkpoints], start=departure, end=max(cp.eta for cp in all_checkpoints)
    )

    route_payloads, summaries = [], []
    for index, (route, checkpoints) in enumerate(zip(routes, checkpoints_by_route)):
        assessed = [_assess_checkpoint(cp, forecasts, load_lb) for cp in checkpoints]
        summary = summarize([(cp.covered_miles, risk.level if risk else None) for cp, _, risk in assessed], route.duration_s)
        summaries.append(summary)
        route_payloads.append(_route_payload(index, route, departure, assessed, summary))

    order = rank_routes(summaries)
    best = order[0]
    runner_up = order[1] if len(order) > 1 else None
    reason = explain(
        summaries[best],
        summaries[runner_up] if runner_up is not None else None,
        _label(runner_up) if runner_up is not None else "",
    )
    for rank, index in enumerate(order, start=1):
        route_payloads[index]["rank"] = rank
        route_payloads[index]["recommended"] = index == best and not summaries[index].has_no_travel

    return {
        "origin": _place_payload(origin),
        "destination": _place_payload(destination),
        "request": {
            "departure_time": departure.isoformat(),
            "load_weight_lb": load_lb,
            "interval_miles": trip["interval_miles"],
        },
        "forecast_horizon": forecast_horizon().isoformat(),
        "recommendation": {
            "route_id": best,
            "reason": reason,
            "all_routes_no_travel": summaries[best].has_no_travel,
        },
        "routes": route_payloads,
    }


AssessedCheckpoint = tuple[Checkpoint, WeatherSample | None, RiskAssessment | None]


def _assess_checkpoint(checkpoint: Checkpoint, forecasts: dict, load_lb: int) -> AssessedCheckpoint:
    forecast: HourlyForecast | None = forecasts.get(round_point((checkpoint.lng, checkpoint.lat)))
    sample = forecast.at(checkpoint.eta) if forecast else None
    risk = assess(sample.wind_mph, sample.rain_in_hr, sample.snow_in_hr, load_lb) if sample else None
    return checkpoint, sample, risk


def _label(index: int) -> str:
    return f"Route {ROUTE_LABELS[index]}"


def _place_payload(place: Place) -> dict:
    return {"label": place.label, "lng": place.lng, "lat": place.lat}


def _route_payload(index: int, route: Route, departure: datetime, assessed: list[AssessedCheckpoint], summary: RouteRiskSummary) -> dict:
    return {
        "id": index,
        "label": _label(index),
        "source": route.source,
        "distance_miles": round(meters_to_miles(route.distance_m), 1),
        "duration_hours": round(route.duration_s / 3600, 2),
        "departure": departure.isoformat(),
        # The last checkpoint is the destination; its ETA is the arrival (same interpolation as all ETAs).
        "arrival": assessed[-1][0].eta.isoformat(),
        "not_recommended": summary.has_no_travel,
        "summary": {
            "miles_by_level": {level.name.lower(): round(miles, 1) for level, miles in summary.miles_by_level.items()},
            "unknown_miles": round(summary.unknown_miles, 1),
            "average_risk": round(summary.average_risk, 2) if summary.average_risk is not None else None,
            "worst_level": summary.worst_level.name.lower() if summary.worst_level is not None else None,
        },
        "bbox": bbox(route.coordinates),
        "geometry": {
            "type": "LineString",
            "coordinates": [[round(lng, 5), round(lat, 5)] for lng, lat in route.coordinates],
        },
        "checkpoints": [_checkpoint_payload(cp, sample, risk) for cp, sample, risk in assessed],
    }


def _checkpoint_payload(cp: Checkpoint, sample: WeatherSample | None, risk: RiskAssessment | None) -> dict:
    return {
        "index": cp.index,
        "lng": round(cp.lng, 5),
        "lat": round(cp.lat, 5),
        "mile": round(cp.mile, 1),
        "covered_miles": round(cp.covered_miles, 2),
        "eta": cp.eta.isoformat(),
        "forecast_available": sample is not None,
        "wind_mph": round(sample.wind_mph, 1) if sample else None,
        "rain_in_hr": round(sample.rain_in_hr, 3) if sample else None,
        "snow_in_hr": round(sample.snow_in_hr, 3) if sample else None,
        "risk": risk.level.name.lower() if risk else None,
        "risk_level": int(risk.level) if risk else None,
        "reasons": risk.reasons if risk else [],
    }


# --- Corridor heatmap ------------------------------------------------------------------------


def corridor_heatmap(trip: dict) -> dict:
    """Weather for a grid around the routes, every hour from departure to +48 h, in one payload.

    The client switches hours locally, so moving the slider never calls the server.
    Arrays are indexed [point][hour]; `risk` uses the same rules (and load) as checkpoints.
    """
    _, _, routes = _places_and_routes(trip["origin"], trip["destination"])
    load_lb: int = trip["load_weight_lb"]

    longest_km = max(route.distance_m for route in routes) / 1000
    corridor_km = corridor_km_for(longest_km)
    route_samples = [thin_by_distance(route.coordinates, min_gap_km=3) for route in routes]
    points, spacing_km = corridor_grid(route_samples, corridor_km)

    start = floor_hour(trip["departure_time"])
    hours = [start + timedelta(hours=h) for h in range(HEATMAP_HOURS + 1)]
    forecasts = get_hourly_forecasts(points, start=start, end=hours[-1])

    wind, rain, snow, risk = [], [], [], []
    for point in points:
        forecast = forecasts.get(round_point(point))
        samples = [forecast.at(hour) if forecast else None for hour in hours]
        wind.append([round(s.wind_mph, 1) if s else None for s in samples])
        rain.append([round(s.rain_in_hr, 3) if s else None for s in samples])
        snow.append([round(s.snow_in_hr, 3) if s else None for s in samples])
        risk.append([int(assess(s.wind_mph, s.rain_in_hr, s.snow_in_hr, load_lb).level) if s else None for s in samples])

    return {
        "start": start.isoformat(),
        "hours": len(hours),
        "corridor_km": round(corridor_km, 1),
        "spacing_km": round(spacing_km, 1),
        "points": [[lng, lat] for lng, lat in points],
        "wind_mph": wind,
        "rain_in_hr": rain,
        "snow_in_hr": snow,
        "risk_level": risk,
        "risk_levels": [level.name.lower() for level in RiskLevel],
    }
