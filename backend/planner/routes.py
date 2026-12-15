"""Produce N distinct route options between two places.

Strategy:
1. Ask ORS for alternative routes. The public ORS API only computes alternatives for short trips
   (~100 km), so for longer trips this returns just the fastest route.
2. Top up with "via detours": route origin → sideways waypoint → destination.
   - Candidate waypoints sit beside the straight origin→destination line, at a few distances
     (small first, so detours stay realistic) and a few positions along the trip.
   - All candidates are snapped onto the truck road network in ONE request; candidates in the
     sea or wilderness are dropped.
   - The rest are routed a small batch at a time (in parallel) until we have enough routes.
   - A detour that mostly overlaps an existing route is rejected as "the same route".
"""

import logging
from concurrent.futures import ThreadPoolExecutor

from .geo import LngLat, haversine_m, perpendicular_offset_point
from .ors import OrsClient, OrsError, Route

logger = logging.getLogger(__name__)

# Public ORS rejects alternative_routes above ~100 km; skip the wasted call beyond that.
# (Straight-line distance underestimates road distance, so the call can still fail — handled.)
ALTERNATIVES_MAX_STRAIGHT_LINE_M = 100_000

# Candidate detour waypoints: sideways distance as a fraction of the straight-line trip length
# (smallest first), × position along the trip (0.5 = midpoint), × left/right.
DETOUR_SIDEWAYS_FRACTIONS = (0.1, 0.2, 0.35)
DETOUR_ALONG_POSITIONS = (0.5, 0.33, 0.67)

# Detours routed per parallel batch, and at most this many batches (ORS is rate-limited).
DETOUR_BATCH_SIZE = 4
MAX_DETOUR_BATCHES = 2

# A detour sharing more than this fraction of its path with an existing route is too similar...
MAX_OVERLAP = 0.85
# ...though if we are still short of routes we accept one up to this overlap (never above it).
NEAR_IDENTICAL_OVERLAP = 0.95
# Grid size (degrees, ~1 km) used to compare route paths.
OVERLAP_GRID_DEG = 0.01


def build_route_options(client: OrsClient, origin: LngLat, destination: LngLat, count: int = 3) -> list[Route]:
    try:
        routes = _fetch_ors_routes(client, origin, destination, count)
    except OrsError as exc:
        if exc.status_code != 400:
            raise  # auth, rate limit or ORS outage: retrying would only burn rate-limited calls
        # A geocoded point (e.g. a city centroid) can be >350 m from any truck-routable road.
        # Snap both ends onto the road network and retry; if it still fails, the error stands.
        snapped_origin, snapped_destination = client.snap_to_road([origin, destination])
        origin, destination = snapped_origin or origin, snapped_destination or destination
        routes = _fetch_ors_routes(client, origin, destination, count)

    if len(routes) < count:
        routes = _add_detours(client, origin, destination, routes, count)

    if not routes:
        raise OrsError("No truck route found between these locations.", status_code=400)
    return sorted(routes, key=lambda r: r.duration_s)


def _fetch_ors_routes(client: OrsClient, origin: LngLat, destination: LngLat, count: int) -> list[Route]:
    if haversine_m(origin, destination) <= ALTERNATIVES_MAX_STRAIGHT_LINE_M:
        try:
            return _dedupe(client.directions([origin, destination], alternatives=count))
        except OrsError:
            pass  # Most likely the alternatives distance limit; fall back to a single route.
    return client.directions([origin, destination])[:1]


def _add_detours(client: OrsClient, origin: LngLat, destination: LngLat, routes: list[Route], count: int) -> list[Route]:
    routes = list(routes)
    waypoints = _routable_detour_waypoints(client, origin, destination)
    leftovers: list[Route] = []  # detours rejected as too similar; used only as a last resort

    for batch_start in range(0, DETOUR_BATCH_SIZE * MAX_DETOUR_BATCHES, DETOUR_BATCH_SIZE):
        batch = waypoints[batch_start : batch_start + DETOUR_BATCH_SIZE]
        if len(routes) >= count or not batch:
            break
        for candidate in sorted(_fetch_detours(client, origin, destination, batch), key=lambda r: r.duration_s):
            if len(routes) < count and _max_overlap(candidate, routes) <= MAX_OVERLAP:
                routes.append(candidate)
            else:
                leftovers.append(candidate)

    # Some regions only have two genuinely different corridors (e.g. mountain passes). Rather
    # than offer fewer options, accept the most different leftover — unless it is near-identical.
    for candidate in sorted(leftovers, key=lambda r: _max_overlap(r, routes)):
        if len(routes) < count and _max_overlap(candidate, routes) < NEAR_IDENTICAL_OVERLAP:
            routes.append(candidate)
    return routes


def _routable_detour_waypoints(client: OrsClient, origin: LngLat, destination: LngLat) -> list[LngLat]:
    """All candidate waypoints in preference order, snapped to truck roads (unsnappable dropped)."""
    candidates = [
        perpendicular_offset_point(origin, destination, side * fraction, along)
        for fraction in DETOUR_SIDEWAYS_FRACTIONS
        for along in DETOUR_ALONG_POSITIONS
        for side in (1, -1)
    ]
    try:
        snapped = client.snap_to_road(candidates)
    except OrsError as exc:
        logger.warning("Snapping detour waypoints failed: %s", exc)
        return []
    return [point for point in snapped if point is not None]


def _fetch_detours(client: OrsClient, origin: LngLat, destination: LngLat, waypoints: list[LngLat]) -> list[Route]:
    """Route one detour per waypoint, in parallel. A failed detour is skipped, not fatal."""

    def fetch(waypoint: LngLat) -> Route | None:
        try:
            route = client.directions([origin, waypoint, destination])[0]
        except (OrsError, IndexError) as exc:
            # Typically a waypoint snapped onto an isolated road (e.g. inside a military base).
            logger.warning("Detour via %s failed: %s", waypoint, exc)
            return None
        route.source = "via_detour"
        return route

    with ThreadPoolExecutor(max_workers=len(waypoints)) as pool:
        return [route for route in pool.map(fetch, waypoints) if route is not None]


def _dedupe(routes: list[Route]) -> list[Route]:
    unique: list[Route] = []
    for route in routes:
        if _max_overlap(route, unique) <= MAX_OVERLAP:
            unique.append(route)
    return unique


def _max_overlap(candidate: Route, existing: list[Route]) -> float:
    """How much of `candidate` is shared with its most similar existing route (0..1)."""
    return max((path_overlap(candidate, other) for other in existing), default=0.0)


def path_overlap(a: Route, b: Route) -> float:
    """Fraction of route `a`'s grid cells that route `b` also passes through (0..1)."""
    cells_a, cells_b = _grid_cells(a), _grid_cells(b)
    return len(cells_a & cells_b) / len(cells_a) if cells_a else 1.0


def _grid_cells(route: Route) -> set[tuple[int, int]]:
    return {(round(lng / OVERLAP_GRID_DEG), round(lat / OVERLAP_GRID_DEG)) for lng, lat in route.coordinates}
