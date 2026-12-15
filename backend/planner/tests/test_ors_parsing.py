import pytest

from planner import ors
from planner.ors import OrsClient, OrsError, _error_message, _parse_route_feature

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


def test_route_not_found_gets_a_plain_message():
    class FakeResponse:
        status_code = 404

        def json(self):
            return {"error": {"code": 2009, "message": "Route could not be found - Unable to find a route between points 1 (-157.8 21.4) and 2 (-104.9 39.7)."}}

    assert _error_message(FakeResponse()) == "No truck route connects these two places by road."


class StubResponse:
    def __init__(self, status_code, body):
        self.status_code = status_code
        self.ok = status_code < 400
        self._body = body

    def json(self):
        return self._body


def client_answering(monkeypatch, *responses):
    """An OrsClient whose HTTP calls return `responses` in order; returns (client, calls list)."""
    monkeypatch.setattr(ors.time, "sleep", lambda seconds: None)
    client = OrsClient("test-key")
    queue, calls = list(responses), []

    def fake_request(method, url, **kwargs):
        calls.append(url)
        return queue.pop(0)

    monkeypatch.setattr(client.session, "request", fake_request)
    return client, calls


def test_gateway_blip_is_retried_once(monkeypatch):
    ok = StubResponse(200, {"features": [{"geometry": {"coordinates": [-104.9, 39.7]}, "properties": {"label": "Denver, CO, USA"}}]})
    client, calls = client_answering(monkeypatch, StubResponse(502, {"error": "There was a problem proxying the request"}), ok)

    assert client.geocode("Denver").label == "Denver, CO, USA"
    assert len(calls) == 2


def test_gateway_outage_gets_a_plain_message(monkeypatch):
    down = StubResponse(502, {"error": "There was a problem proxying the request"})
    client, calls = client_answering(monkeypatch, down, down)

    with pytest.raises(OrsError) as error:
        client.geocode("Denver")
    assert error.value.status_code == 503
    assert "temporarily unavailable" in str(error.value)
    assert len(calls) == 2


def test_client_errors_are_not_retried(monkeypatch):
    client, calls = client_answering(monkeypatch, StubResponse(403, {"error": "Access to this API has been disallowed"}))

    with pytest.raises(OrsError):
        client.geocode("Denver")
    assert len(calls) == 1
