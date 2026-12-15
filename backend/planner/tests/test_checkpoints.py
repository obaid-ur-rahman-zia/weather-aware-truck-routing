from datetime import UTC, datetime

import pytest

from planner.checkpoints import build_checkpoints, build_profile
from planner.geo import METERS_PER_MILE, haversine_m
from planner.ors import Route, RouteStep

DEPARTURE = datetime(2026, 12, 16, 8, 0, tzinfo=UTC)


def straight_route(miles, hours, n_points=101, steps=None):
    """Due-north route along a meridian, `miles` long, taking `hours` (one step by default)."""
    end_lat = miles * METERS_PER_MILE / 111_195  # metres per degree of latitude (haversine R)
    coords = [(0.0, end_lat * i / (n_points - 1)) for i in range(n_points)]
    distance_m = haversine_m(coords[0], coords[-1])
    duration_s = hours * 3600
    if steps is None:
        steps = [RouteStep(0, n_points - 1, distance_m, duration_s)]
    return Route(coordinates=coords, distance_m=distance_m, duration_s=duration_s, steps=steps)


def test_checkpoints_every_interval_plus_start_and_destination():
    checkpoints = build_checkpoints(straight_route(miles=60, hours=1), DEPARTURE, interval_miles=25)

    assert [round(cp.mile, 1) for cp in checkpoints] == [0, 25, 50, 60]
    assert checkpoints[0].eta == DEPARTURE


def test_no_duplicate_checkpoint_when_length_is_a_multiple_of_interval():
    checkpoints = build_checkpoints(straight_route(miles=50, hours=1), DEPARTURE, interval_miles=25)
    assert [round(cp.mile) for cp in checkpoints] == [0, 25, 50]


def test_covered_miles_sum_to_route_length():
    route = straight_route(miles=137, hours=3)
    checkpoints = build_checkpoints(route, DEPARTURE, interval_miles=10)

    total_miles = route.distance_m / METERS_PER_MILE  # ≈137
    assert sum(cp.covered_miles for cp in checkpoints) == pytest.approx(total_miles, rel=1e-9)
    # Interior checkpoints cover a full interval; the ends cover half of their single gap.
    assert checkpoints[1].covered_miles == pytest.approx(10)
    assert checkpoints[0].covered_miles == pytest.approx(5)
    assert checkpoints[-1].covered_miles == pytest.approx((total_miles - 130) / 2)  # last gap ≈ 7 miles


def test_eta_at_constant_speed():
    checkpoints = build_checkpoints(straight_route(miles=100, hours=2), DEPARTURE, interval_miles=25)

    elapsed_s = [(cp.eta - DEPARTURE).total_seconds() for cp in checkpoints]
    assert elapsed_s[1] == pytest.approx(30 * 60, abs=1)
    assert elapsed_s[-1] == pytest.approx(2 * 3600, abs=1)


def test_eta_follows_per_step_speeds():
    # First half (points 0–50) is slow city driving: 2 h. Second half: 0.5 h on the interstate.
    base = straight_route(miles=100, hours=2.5)
    half = base.distance_m / 2
    steps = [RouteStep(0, 50, half, 2 * 3600), RouteStep(50, 100, half, 0.5 * 3600)]
    route = Route(base.coordinates, base.distance_m, base.duration_s, steps)

    checkpoints = build_checkpoints(route, DEPARTURE, interval_miles=25)
    elapsed_h = [round((cp.eta - DEPARTURE).total_seconds() / 3600, 2) for cp in checkpoints]

    assert elapsed_h == [0.0, 1.0, 2.0, 2.25, 2.5]


def test_profile_scaled_to_ors_distance():
    route = straight_route(miles=10, hours=1)
    route = Route(route.coordinates, route.distance_m * 1.05, route.duration_s, route.steps)  # roads wind more

    profile = build_profile(route)

    assert profile.distance_m[-1] == pytest.approx(route.distance_m)
    assert profile.time_s[-1] == pytest.approx(3600)


def test_position_is_interpolated_between_points():
    route = straight_route(miles=10, hours=1, n_points=2)
    profile = build_profile(route)

    (lng, lat), elapsed = profile.position_at(route.distance_m / 4)

    assert lat == pytest.approx(route.coordinates[-1][1] / 4)
    assert elapsed == pytest.approx(900)
