from planner.geo import haversine_m
from planner.heatmap import corridor_grid, corridor_km_for, thin_by_distance

# A ~550 km east-west route along 40°N.
ROUTE = [(-100 + i * 0.01, 40.0) for i in range(650)]


def distance_to_route_km(point):
    return min(haversine_m(point, p) for p in ROUTE[::10]) / 1000


def test_corridor_width_scales_with_trip_and_is_clamped():
    assert corridor_km_for(100) == 30
    assert corridor_km_for(500) == 40
    assert corridor_km_for(5000) == 80


def test_grid_points_lie_within_the_corridor():
    points, spacing = corridor_grid([ROUTE], corridor_km=40, max_points=10_000)

    assert spacing == 20
    assert all(distance_to_route_km(p) <= 40 * 1.02 for p in points)
    # Covers both sides of the route (grid rows are 20 km ≈ 0.18° apart).
    assert any(p[1] > 40.1 for p in points) and any(p[1] < 39.9 for p in points)


def test_grid_is_coarsened_to_respect_the_point_budget():
    points, spacing = corridor_grid([ROUTE], corridor_km=40, max_points=50)

    assert 0 < len(points) <= 50
    assert spacing > 20


def test_thin_by_distance_keeps_ends_and_spacing():
    thinned = thin_by_distance(ROUTE, min_gap_km=10)

    assert thinned[0] == ROUTE[0] and thinned[-1] == ROUTE[-1]
    gaps = [haversine_m(a, b) / 1000 for a, b in zip(thinned, thinned[1:-1])]
    assert all(gap >= 10 for gap in gaps)
    assert len(thinned) < 80
