"""Endpoint tests with ORS and Open-Meteo stubbed out (no network)."""

from datetime import timedelta

import pytest
from django.core.cache import cache
from django.utils import timezone
from rest_framework.test import APIClient

from planner import services
from planner.geo import haversine_m
from planner.ors import OrsError, Place, Route, RouteStep
from planner.weather import HourlyForecast, WeatherError, WeatherSample, floor_hour

PLAN_URL = "/api/plan/"
HEATMAP_URL = "/api/heatmap/"

WINDY = WeatherSample(wind_mph=47, rain_in_hr=0.0, snow_in_hr=0.0)  # Severe (No Travel if > 30,000 lb)
CALM = WeatherSample(wind_mph=8, rain_in_hr=0.0, snow_in_hr=0.0)


@pytest.fixture
def api():
    return APIClient()


@pytest.fixture(autouse=True)
def clear_cache():
    cache.clear()


def valid_payload(**overrides):
    payload = {
        "origin": "Origin City",
        "destination": "Destination City",
        "departure_time": (timezone.now() + timedelta(hours=2)).isoformat(),
        "load_weight_lb": 20_000,
        "interval_miles": 25,
    }
    payload.update(overrides)
    return payload


def north_route(lng, hours):
    """~69 mile route due north along longitude `lng`."""
    coords = [(lng, 30 + i / 10) for i in range(11)]
    distance = haversine_m(coords[0], coords[-1])
    return Route(coords, distance, hours * 3600, [RouteStep(0, 10, distance, hours * 3600)])


FAST_WINDY = north_route(-90, hours=1)  # becomes Route A
SLOW_CALM = north_route(-95, hours=2)  # becomes Route B


class StubClient:
    def geocode(self, text, country=None):
        return Place(label=text, lng=-90, lat=30) if "Origin" in text else Place(label=text, lng=-90, lat=31)


class WeatherByLongitude(dict):
    """Forecast lookup: everything east of 92°W is windy, everything west is calm."""

    def __init__(self, start, hours):
        super().__init__()
        self.start, self.hours = floor_hour(start), hours

    def get(self, point, default=None):
        sample = WINDY if point[0] > -92 else CALM
        return HourlyForecast(start=self.start, samples=[sample] * self.hours)


@pytest.fixture
def stubbed(monkeypatch):
    monkeypatch.setattr(services, "get_ors_client", lambda: StubClient())
    monkeypatch.setattr(services, "build_route_options", lambda client, o, d, count: [FAST_WINDY, SLOW_CALM])
    monkeypatch.setattr(services, "get_hourly_forecasts", lambda points, start, end: WeatherByLongitude(start, 60))


def test_health(api):
    assert api.get("/api/health/").json() == {"status": "ok"}


def test_plan_recommends_safer_route_over_faster_one(api, stubbed):
    response = api.post(PLAN_URL, valid_payload(), format="json")

    assert response.status_code == 200
    body = response.json()
    route_a, route_b = body["routes"]
    assert (route_a["label"], route_b["label"]) == ("Route A", "Route B")

    assert body["recommendation"]["route_id"] == 1
    assert body["recommendation"]["reason"] == "Fewest severe-risk miles (0 vs 69.1 on Route A)."
    assert route_b["recommended"] and route_b["rank"] == 1
    assert not route_a["recommended"] and route_a["rank"] == 2

    assert route_a["summary"]["miles_by_level"]["severe"] == pytest.approx(69.1, abs=0.1)
    assert route_a["summary"]["worst_level"] == "severe"
    assert route_b["summary"]["average_risk"] == 0


def test_plan_checkpoints_have_eta_weather_and_risk(api, stubbed):
    payload = valid_payload()
    body = api.post(PLAN_URL, payload, format="json").json()
    checkpoints = body["routes"][0]["checkpoints"]

    assert [cp["mile"] for cp in checkpoints] == [0, 25, 50, 69.1]
    first, second = checkpoints[0], checkpoints[1]
    assert first["eta"] == body["request"]["departure_time"]
    assert first["forecast_available"] is True
    assert (first["wind_mph"], first["risk"], first["risk_level"]) == (47, "severe", 3)
    assert first["reasons"] == ["Wind 47 mph"]
    # 25 of 69.1 miles in a 1-hour route → ~21.7 minutes later.
    eta_gap = timezone.datetime.fromisoformat(second["eta"]) - timezone.datetime.fromisoformat(first["eta"])
    assert eta_gap.total_seconds() == pytest.approx(3600 * 25 / 69.1, rel=0.01)


def test_heavy_load_turns_wind_into_no_travel(api, stubbed):
    body = api.post(PLAN_URL, valid_payload(load_weight_lb=36_000), format="json").json()
    route_a = body["routes"][0]

    assert route_a["not_recommended"] is True
    assert route_a["summary"]["worst_level"] == "no_travel"
    assert body["recommendation"]["route_id"] == 1
    assert body["recommendation"]["reason"] == "Avoids the No Travel conditions on Route A."


def test_checkpoints_beyond_forecast_are_flagged(api, monkeypatch, stubbed):
    monkeypatch.setattr(services, "get_hourly_forecasts", lambda points, start, end: {})

    body = api.post(PLAN_URL, valid_payload(), format="json").json()
    checkpoint = body["routes"][0]["checkpoints"][0]

    assert checkpoint["forecast_available"] is False
    assert checkpoint["risk"] is None
    assert body["routes"][0]["summary"]["unknown_miles"] == pytest.approx(69.1, abs=0.1)


def test_same_trip_reuses_cached_routes(api, monkeypatch, stubbed):
    calls = []

    def build(client, origin, destination, count):
        calls.append(1)
        return [FAST_WINDY, SLOW_CALM, SLOW_CALM]

    monkeypatch.setattr(services, "build_route_options", build)

    api.post(PLAN_URL, valid_payload(load_weight_lb=10_000), format="json")
    response = api.post(PLAN_URL, valid_payload(load_weight_lb=45_000, interval_miles=50), format="json")

    assert response.status_code == 200
    assert len(calls) == 1  # only the trip's endpoints matter for routing


def test_heatmap_returns_all_hours_for_a_corridor_grid(api, stubbed):
    response = api.post(HEATMAP_URL, valid_payload(load_weight_lb=36_000), format="json")

    assert response.status_code == 200
    body = response.json()
    assert body["hours"] == 49
    n_points = len(body["points"])
    assert 0 < n_points <= 250
    assert len(body["wind_mph"]) == len(body["risk_level"]) == n_points
    assert all(len(series) == 49 for series in body["risk_level"])
    # Windy east of 92°W + heavy load → No Travel (4); calm west → Low (0).
    east = body["points"].index(next(p for p in body["points"] if p[0] > -92))
    assert set(body["risk_level"][east]) == {4}


@pytest.mark.parametrize(
    "overrides, field",
    [
        ({"origin": ""}, "origin"),
        ({"interval_miles": 30}, "interval_miles"),
        ({"load_weight_lb": -1}, "load_weight_lb"),
        ({"departure_time": (timezone.now() - timedelta(days=1)).isoformat()}, "departure_time"),
        ({"departure_time": (timezone.now() + timedelta(days=15)).isoformat()}, "departure_time"),
    ],
)
def test_validation_errors(api, overrides, field):
    response = api.post(PLAN_URL, valid_payload(**overrides), format="json")

    assert response.status_code == 400
    assert field in response.json()


def test_same_origin_and_destination_rejected(api):
    response = api.post(PLAN_URL, valid_payload(destination="origin city"), format="json")
    assert response.status_code == 400


def test_different_text_for_the_same_place_rejected(api, stubbed):
    # Both strings geocode to the same point in the stub ("Origin" → lat 30).
    response = api.post(PLAN_URL, valid_payload(origin="Origin City", destination="Origin, downtown"), format="json")

    assert response.status_code == 400
    assert "same place" in response.json()["detail"]


def test_interval_accepts_whole_number_floats_only(api, stubbed):
    assert api.post(PLAN_URL, valid_payload(interval_miles=25.0), format="json").status_code == 200
    assert api.post(PLAN_URL, valid_payload(interval_miles=30), format="json").status_code == 400


@pytest.mark.parametrize(
    "error",
    [OrsError("Could not find a location for 'Nowhere'.", status_code=400), WeatherError("Weather down", 503)],
)
def test_upstream_errors_are_reported(api, monkeypatch, error):
    def fail(trip):
        raise error

    monkeypatch.setattr(services, "plan_trip", fail)
    response = api.post(PLAN_URL, valid_payload(), format="json")

    assert response.status_code == error.status_code
    assert response.json() == {"detail": error.message}


def test_lat_lng_input_skips_geocoding():
    class NoGeocode:
        def geocode(self, *args, **kwargs):
            raise AssertionError("should not geocode coordinates")

    place = services.resolve_place(NoGeocode(), "41.8781, -87.6298")
    assert (place.lat, place.lng) == (41.8781, -87.6298)


def test_out_of_range_coordinates_are_rejected_not_geocoded():
    class NoGeocode:
        def geocode(self, *args, **kwargs):
            raise AssertionError("should not geocode coordinates")

    with pytest.raises(services.PlanningError):
        services.resolve_place(NoGeocode(), "95, -87")


def test_place_suggestions(api, monkeypatch):
    class Suggest:
        def autocomplete(self, text, country=None, size=6):
            return [Place(label="Denver, CO, USA", lng=-104.98, lat=39.74)]

    monkeypatch.setattr(services, "get_ors_client", lambda: Suggest())

    assert api.get("/api/places/", {"q": "De"}).json() == {"results": []}  # too short: no upstream call
    assert api.get("/api/places/", {"q": "Denv"}).json() == {
        "results": [{"label": "Denver, CO, USA", "lng": -104.98, "lat": 39.74}]
    }
