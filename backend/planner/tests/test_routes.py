import pytest

from planner.geo import perpendicular_offset_point
from planner.ors import OrsError, Route
from planner.routes import DETOUR_BATCH_SIZE, MAX_DETOUR_BATCHES, build_route_options, path_overlap

# Far apart (>100 km), so ORS alternatives are skipped and detours are required.
ORIGIN = (-87.6, 41.9)
DESTINATION = (-96.8, 32.8)
# Close together (<100 km), so ORS alternatives are attempted.
NEAR_DESTINATION = (-87.0, 41.5)
ENDPOINTS = (ORIGIN, DESTINATION, NEAR_DESTINATION)


def line_route(points, duration_s, distance_m=1000.0):
    """A route following the straight segments between `points`, densified ~every 0.01°."""
    coords = []
    for (x1, y1), (x2, y2) in zip(points, points[1:]):
        steps = max(1, int(max(abs(x2 - x1), abs(y2 - y1)) / 0.01))
        coords += [(x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps) for i in range(steps)]
    coords.append(points[-1])
    return Route(coordinates=coords, distance_m=distance_m, duration_s=duration_s, steps=[])


def detour_calls(client):
    return sum(1 for n_points, _ in client.calls if n_points == 3)


class FakeClient:
    """Fake ORS: canned direct routes; detours follow their (snapped) waypoint.

    Like real ORS, directions fails for a point that is not on the road network, i.e. a detour
    waypoint that was not snapped (or an endpoint, when `endpoints_off_road`).
    """

    def __init__(self, direct_routes, alternatives_fail=False, waypoints_have_road=True, endpoints_off_road=False):
        self.direct_routes = direct_routes
        self.alternatives_fail = alternatives_fail
        self.waypoints_have_road = waypoints_have_road
        self.endpoints_off_road = endpoints_off_road
        self.on_road = set()
        self.calls = []
        self.snap_calls = 0

    def snap_to_road(self, points):
        self.snap_calls += 1
        snapped = []
        for point in points:
            if point not in ENDPOINTS and not self.waypoints_have_road:
                snapped.append(None)
                continue
            on_road = (point[0] + 0.001, point[1])
            self.on_road.add(on_road)
            snapped.append(on_road)
        return snapped

    def directions(self, coordinates, alternatives=0):
        self.calls.append((len(coordinates), alternatives))
        if self.endpoints_off_road and coordinates[0] not in self.on_road:
            raise OrsError("Could not find routable point within 350 m", status_code=400)
        if len(coordinates) == 3:  # origin → waypoint → destination
            if coordinates[1] not in self.on_road:
                raise OrsError("Could not find routable point within 350 m", status_code=400)
            return [line_route(coordinates, duration_s=5000 + abs(coordinates[1][1]))]
        if alternatives and self.alternatives_fail:
            raise OrsError("alternatives over distance limit", status_code=400)
        return self.direct_routes if alternatives else self.direct_routes[:1]


def test_uses_ors_alternatives_when_three_returned():
    direct = [
        line_route([ORIGIN, (-87.3, 41.9), NEAR_DESTINATION], 1000),
        line_route([ORIGIN, (-87.6, 41.5), NEAR_DESTINATION], 1100),
        line_route([ORIGIN, (-87.0, 42.2), NEAR_DESTINATION], 1200),
    ]
    client = FakeClient(direct)

    routes = build_route_options(client, ORIGIN, NEAR_DESTINATION)

    assert len(routes) == 3
    assert all(r.source == "ors" for r in routes)
    assert client.calls == [(2, 3)]  # one call, no detours needed
    assert client.snap_calls == 0


def test_long_trip_skips_alternatives_and_adds_two_detours():
    client = FakeClient([line_route([ORIGIN, DESTINATION], 1000)])

    routes = build_route_options(client, ORIGIN, DESTINATION)

    assert [r.source for r in routes] == ["ors", "via_detour", "via_detour"]
    assert client.calls[0] == (2, 0)  # alternatives not requested for a long trip
    assert client.snap_calls == 1  # all candidate waypoints snapped in a single request
    assert detour_calls(client) == DETOUR_BATCH_SIZE  # the first batch was enough


def test_routes_sorted_fastest_first():
    client = FakeClient([line_route([ORIGIN, DESTINATION], 9000)])

    routes = build_route_options(client, ORIGIN, DESTINATION)

    durations = [r.duration_s for r in routes]
    assert durations == sorted(durations)


def test_falls_back_to_single_route_when_alternatives_rejected():
    client = FakeClient([line_route([ORIGIN, NEAR_DESTINATION], 1000)], alternatives_fail=True)

    routes = build_route_options(client, ORIGIN, NEAR_DESTINATION)

    assert len(routes) == 3
    assert client.calls[:2] == [(2, 3), (2, 0)]


def test_duplicate_alternatives_are_removed():
    client = FakeClient([line_route([ORIGIN, DESTINATION], 1000), line_route([ORIGIN, DESTINATION], 1001)])

    routes = build_route_options(client, ORIGIN, DESTINATION)

    # The near-identical second direct route never appears; detours fill the gaps instead.
    assert len(routes) == 3
    assert sum(1 for r in routes if r.source == "ors") == 1


def test_off_road_endpoints_are_snapped_and_used_for_all_routes():
    client = FakeClient([line_route([ORIGIN, DESTINATION], 1000)], endpoints_off_road=True)

    routes = build_route_options(client, ORIGIN, DESTINATION)

    assert len(routes) == 3  # detours also start from the snapped origin, so they succeed too


def test_no_roads_near_any_waypoint_returns_single_route():
    client = FakeClient([line_route([ORIGIN, DESTINATION], 1000)], waypoints_have_road=False)

    routes = build_route_options(client, ORIGIN, DESTINATION)

    assert len(routes) == 1
    assert detour_calls(client) == 0  # unsnappable waypoints are never routed


class DetourMapClient:
    """Returns a specific route per candidate waypoint (by sideways fraction, along position).

    Waypoints not listed have no road nearby. Snapping leaves listed waypoints where they are.
    """

    def __init__(self, base, routes_by_candidate):
        self.base = base
        self.routes_by_waypoint = {
            perpendicular_offset_point(ORIGIN, DESTINATION, fraction, along): route
            for (fraction, along), route in routes_by_candidate.items()
        }
        self.calls = []

    def snap_to_road(self, points):
        return [p if p in self.routes_by_waypoint else None for p in points]

    def directions(self, coordinates, alternatives=0):
        self.calls.append((len(coordinates), alternatives))
        if len(coordinates) == 2:
            return [self.base]
        route = self.routes_by_waypoint[coordinates[1]]
        return [Route(route.coordinates, route.distance_m, route.duration_s, [])]


BASE = line_route([(0, 0), (10, 0)], 1000)
NORTH = line_route([(0, 0), (5, 3), (10, 0)], 2000)
# NORTH plus a short extra branch: ~90% of its path is shared with NORTH.
NORTH_VARIANT = line_route([(0, 0), (5, 3), (10, 0), (10, -1.3)], 2500)


def test_similar_detour_used_as_last_resort_to_reach_three_routes():
    assert 0.85 < path_overlap(NORTH_VARIANT, NORTH) < 0.95
    client = DetourMapClient(BASE, {(0.1, 0.5): NORTH, (0.1, 0.33): NORTH_VARIANT, (-0.1, 0.33): NORTH})

    routes = build_route_options(client, ORIGIN, DESTINATION)

    assert [r.duration_s for r in routes] == [1000, 2000, 2500]


def test_near_identical_detour_never_used():
    client = DetourMapClient(BASE, {(0.1, 0.5): NORTH, (-0.1, 0.5): NORTH})

    routes = build_route_options(client, ORIGIN, DESTINATION)

    assert [r.duration_s for r in routes] == [1000, 2000]


def test_detour_attempts_are_capped():
    # Every candidate has a road, but every detour is just the base route again.
    candidates = {(side * f, along): BASE for f in (0.1, 0.2, 0.35) for along in (0.5, 0.33, 0.67) for side in (1, -1)}
    client = DetourMapClient(BASE, candidates)

    routes = build_route_options(client, ORIGIN, DESTINATION)

    assert len(routes) == 1
    assert detour_calls(client) == DETOUR_BATCH_SIZE * MAX_DETOUR_BATCHES


def test_path_overlap():
    a = line_route([(0, 0), (1, 0)], 1)
    b = line_route([(0, 0), (1, 0)], 1)
    c = line_route([(0, 1), (1, 1)], 1)
    assert path_overlap(a, b) == 1.0
    assert path_overlap(a, c) == 0.0


def test_rate_limit_is_not_retried_with_snapping():
    class RateLimited:
        snap_calls = 0

        def directions(self, coordinates, alternatives=0):
            raise OrsError("Rate limit exceeded", status_code=503)

        def snap_to_road(self, points, radius_m=5000):
            self.snap_calls += 1
            return points

    client = RateLimited()
    with pytest.raises(OrsError):
        build_route_options(client, (-105.0, 39.7), (-111.9, 40.8))
    assert client.snap_calls == 0
