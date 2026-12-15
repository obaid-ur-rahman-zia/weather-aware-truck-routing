"""Small geometry helpers. Coordinates are (lng, lat) tuples everywhere, matching GeoJSON order."""

import math

LngLat = tuple[float, float]

EARTH_RADIUS_M = 6_371_008.8
METERS_PER_MILE = 1609.344


def meters_to_miles(meters: float) -> float:
    return meters / METERS_PER_MILE


def haversine_m(a: LngLat, b: LngLat) -> float:
    """Great-circle distance between two points, in meters."""
    lng1, lat1 = map(math.radians, a)
    lng2, lat2 = map(math.radians, b)
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lng2 - lng1) / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(h))


def perpendicular_offset_point(origin: LngLat, destination: LngLat, fraction: float, along: float = 0.5) -> LngLat:
    """Point offset sideways from the straight origin→destination line.

    Starts at the point `along` of the way from origin to destination (0.5 = midpoint) and moves
    sideways by `fraction` × the straight-line trip length. Positive fractions go to the left of
    the direction of travel, negative to the right. Used to force a detour route via a waypoint.
    Works in a local equirectangular projection (longitude scaled by cos(latitude)), which is
    accurate enough for picking a waypoint.
    """
    base_lng = origin[0] + (destination[0] - origin[0]) * along
    base_lat = origin[1] + (destination[1] - origin[1]) * along
    lng_scale = math.cos(math.radians(base_lat))

    # Trip vector in projected (roughly equal-distance) units.
    dx = (destination[0] - origin[0]) * lng_scale
    dy = destination[1] - origin[1]

    # Rotate 90° counter-clockwise to get the left-hand perpendicular, then scale.
    offset_x, offset_y = -dy * fraction, dx * fraction
    return (base_lng + offset_x / lng_scale, base_lat + offset_y)


def bbox(coordinates: list[LngLat]) -> list[float]:
    """[min_lng, min_lat, max_lng, max_lat] of a coordinate list."""
    lngs = [c[0] for c in coordinates]
    lats = [c[1] for c in coordinates]
    return [min(lngs), min(lats), max(lngs), max(lats)]
