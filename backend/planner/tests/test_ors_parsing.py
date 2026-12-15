from planner.ors import _parse_route_feature

# Trimmed-down shape of an ORS /v2/directions/driving-hgv/geojson feature with a via waypoint.
FEATURE = {
    "type": "Feature",
    "geometry": {"type": "LineString", "coordinates": [[0, 0], [0.5, 0], [1, 0], [1, 0.5], [1, 1]]},
    "properties": {
        "summary": {"distance": 2000.0, "duration": 120.0},
        "segments": [
            {"steps": [{"distance": 1000.0, "duration": 60.0, "way_points": [0, 2]}]},
            {"steps": [{"distance": 1000.0, "duration": 60.0, "way_points": [2, 4]}]},
        ],
    },
}


def test_parse_route_feature():
    route = _parse_route_feature(FEATURE)

    assert route.distance_m == 2000.0
    assert route.duration_s == 120.0
    assert route.coordinates[0] == (0, 0) and route.coordinates[-1] == (1, 1)
    # Steps from every segment are flattened, keeping global geometry indices.
    assert [(s.start_index, s.end_index) for s in route.steps] == [(0, 2), (2, 4)]
