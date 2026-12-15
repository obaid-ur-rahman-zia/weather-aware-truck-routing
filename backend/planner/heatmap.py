"""Grid of weather sample points covering the corridor around a trip's routes.

The grid is regular (so the heatmap looks even), limited to points within `corridor_km` of any
route, and coarsened until it has at most MAX_POINTS points (each point is one weather lookup,
and Open-Meteo is rate-limited). Distances use a flat local projection: fine at this scale.
"""

import math
from collections import defaultdict

from .geo import LngLat, haversine_m

MAX_POINTS = 250
KM_PER_DEG_LAT = 110.57
MIN_CORRIDOR_KM, MAX_CORRIDOR_KM = 30.0, 80.0


def corridor_km_for(route_length_km: float) -> float:
    """Corridor half-width: ~8% of the trip length, kept between 30 and 80 km."""
    return min(max(route_length_km * 0.08, MIN_CORRIDOR_KM), MAX_CORRIDOR_KM)


def corridor_grid(routes: list[list[LngLat]], corridor_km: float, max_points: int = MAX_POINTS) -> tuple[list[LngLat], float]:
    """Grid points within `corridor_km` of any route, plus the grid spacing used (km)."""
    samples = [point for route in routes for point in route]
    spacing_km = corridor_km / 2
    while True:
        points = _grid_near(samples, corridor_km, spacing_km)
        if len(points) <= max_points:
            return points, spacing_km
        spacing_km *= 1.2


def _km_per_deg_lng(lat: float) -> float:
    return 111.32 * math.cos(math.radians(lat))


def _grid_near(samples: list[LngLat], corridor_km: float, spacing_km: float) -> list[LngLat]:
    min_lng, max_lng = min(p[0] for p in samples), max(p[0] for p in samples)
    min_lat, max_lat = min(p[1] for p in samples), max(p[1] for p in samples)
    mid_lat = (min_lat + max_lat) / 2
    lng_km = _km_per_deg_lng(mid_lat)

    # Spatial hash of route samples in cells of `corridor_km`, so each grid point only checks
    # samples in its own and neighbouring cells.
    def cell(point: LngLat) -> tuple[int, int]:
        return (math.floor(point[0] * lng_km / corridor_km), math.floor(point[1] * KM_PER_DEG_LAT / corridor_km))

    buckets: dict[tuple[int, int], list[LngLat]] = defaultdict(list)
    for sample in samples:
        buckets[cell(sample)].append(sample)

    def near_route(point: LngLat) -> bool:
        cx, cy = cell(point)
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for sample in buckets.get((cx + dx, cy + dy), ()):
                    east = (point[0] - sample[0]) * lng_km
                    north = (point[1] - sample[1]) * KM_PER_DEG_LAT
                    if east * east + north * north <= corridor_km * corridor_km:
                        return True
        return False

    margin_lng, margin_lat = corridor_km / lng_km, corridor_km / KM_PER_DEG_LAT
    step_lng, step_lat = spacing_km / lng_km, spacing_km / KM_PER_DEG_LAT
    points = []
    lat = min_lat - margin_lat
    while lat <= max_lat + margin_lat:
        lng = min_lng - margin_lng
        while lng <= max_lng + margin_lng:
            if near_route((lng, lat)):
                points.append((round(lng, 4), round(lat, 4)))
            lng += step_lng
        lat += step_lat
    return points


def thin_by_distance(coordinates: list[LngLat], min_gap_km: float) -> list[LngLat]:
    """Drop route points closer than `min_gap_km` to the previous kept one (keeps the ends).

    Route geometry is dense in cities (thousands of points); the corridor test only needs a
    point every few km.
    """
    kept = [coordinates[0]]
    for point in coordinates[1:]:
        if haversine_m(kept[-1], point) >= min_gap_km * 1000:
            kept.append(point)
    if kept[-1] != coordinates[-1]:
        kept.append(coordinates[-1])
    return kept
