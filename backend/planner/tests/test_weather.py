from datetime import UTC, datetime, timedelta

import pytest
from django.core.cache import cache

from planner import weather
from planner.weather import HourlyForecast, WeatherError, WeatherSample, forecast_horizon, get_hourly_forecasts

START = datetime(2026, 12, 16, 8, 0, tzinfo=UTC)


@pytest.fixture(autouse=True)
def clear_cache():
    cache.clear()


@pytest.fixture
def fixed_now(monkeypatch):
    """Pretend 'now' is START so the forecast horizon is deterministic."""
    real_horizon = weather.forecast_horizon
    monkeypatch.setattr(weather, "forecast_horizon", lambda now=None: real_horizon(START))


class FakeResponse:
    def __init__(self, payload, status=200):
        self.payload, self.status_code = payload, status
        self.ok = status < 400
        self.headers = {"content-type": "application/json"}

    def json(self):
        return self.payload


def location(hours, wind=10.0, rain=0.0, showers=0.0, snow=0.0):
    return {
        "hourly": {
            "time": [f"h{i}" for i in range(hours)],
            "wind_speed_10m": [wind] * hours,
            "rain": [rain] * hours,
            "showers": [showers] * hours,
            "snowfall": [snow] * hours,
        }
    }


def test_forecast_at_picks_nearest_hour():
    samples = [WeatherSample(float(h), 0, 0) for h in range(3)]
    forecast = HourlyForecast(start=START, samples=samples)

    assert forecast.at(START + timedelta(minutes=29)).wind_mph == 0
    assert forecast.at(START + timedelta(minutes=31)).wind_mph == 1
    assert forecast.at(START + timedelta(hours=2)).wind_mph == 2
    assert forecast.at(START + timedelta(hours=3)) is None  # beyond the series
    assert forecast.at(START - timedelta(hours=1)) is None


def test_half_hours_always_round_up():
    # Python's round() would send 0:30 → 0 but 1:30 → 2 (banker's rounding).
    forecast = HourlyForecast(start=START, samples=[WeatherSample(float(h), 0, 0) for h in range(4)])

    assert forecast.at(START + timedelta(minutes=30)).wind_mph == 1
    assert forecast.at(START + timedelta(minutes=90)).wind_mph == 2
    assert forecast.at(START + timedelta(minutes=150)).wind_mph == 3


def test_forecast_horizon_is_16_days_from_today_midnight():
    assert forecast_horizon(datetime(2026, 12, 15, 17, 30, tzinfo=UTC)) == datetime(2026, 12, 30, 23, 0, tzinfo=UTC)


def test_rain_includes_showers_and_values_are_parsed(monkeypatch, fixed_now):
    monkeypatch.setattr(weather.requests, "get", lambda url, params, timeout: FakeResponse([location(3, 30, 0.2, 0.1, 0.5)]))

    forecasts = get_hourly_forecasts([(-87.6312, 41.8781)], START, START + timedelta(hours=2))

    sample = forecasts[(-87.63, 41.88)].at(START)
    assert (sample.wind_mph, sample.rain_in_hr, sample.snow_in_hr) == (30, pytest.approx(0.3), 0.5)


def test_batches_locations_and_requests_only_the_needed_window(monkeypatch, fixed_now):
    requests_made = []

    def fake_get(url, params, timeout):
        requests_made.append(params)
        n = len(params["latitude"].split(","))
        return FakeResponse([location(5)] * n if n > 1 else location(5))

    monkeypatch.setattr(weather.requests, "get", fake_get)
    points = [(-100 + i * 0.1, 40.0) for i in range(150)]

    forecasts = get_hourly_forecasts(points, START + timedelta(minutes=40), START + timedelta(hours=4, minutes=10))

    assert len(forecasts) == 150
    assert sorted(len(p["latitude"].split(",")) for p in requests_made) == [50, 100]
    assert requests_made[0]["start_hour"] == "2026-12-16T08:00"
    # 12:10 rounds to 12:00 but a time like 12:40 would need 13:00, so the window includes it.
    assert requests_made[0]["end_hour"] == "2026-12-16T13:00"


def test_last_checkpoint_rounding_up_to_next_hour_has_a_forecast(monkeypatch, fixed_now):
    def fake_get(url, params, timeout):
        start = datetime.fromisoformat(params["start_hour"])
        end = datetime.fromisoformat(params["end_hour"])
        return FakeResponse(location(int((end - start).total_seconds() // 3600) + 1))

    monkeypatch.setattr(weather.requests, "get", fake_get)
    arrival = START + timedelta(hours=3, minutes=40)  # nearest hour is 4 h after START

    forecast = get_hourly_forecasts([(0, 0)], START, arrival)[(0, 0)]

    assert forecast.at(arrival) is not None


def test_duplicate_points_fetched_once_and_cached(monkeypatch, fixed_now):
    calls = []

    def fake_get(url, params, timeout):
        calls.append(params["latitude"])
        return FakeResponse(location(2))

    monkeypatch.setattr(weather.requests, "get", fake_get)
    points = [(-87.631, 41.878), (-87.6312, 41.8781)]  # same after rounding to 0.01°

    get_hourly_forecasts(points, START, START + timedelta(hours=1))
    get_hourly_forecasts(points, START, START + timedelta(hours=1))

    assert calls == ["41.88"]


def test_window_beyond_horizon_returns_nothing(monkeypatch, fixed_now):
    monkeypatch.setattr(weather.requests, "get", lambda *a, **k: pytest.fail("should not call the API"))
    far = START + timedelta(days=20)
    assert get_hourly_forecasts([(0, 0)], far, far + timedelta(hours=5)) == {}


def test_missing_model_values_become_none(monkeypatch, fixed_now):
    payload = location(2)
    payload["hourly"]["wind_speed_10m"][1] = None
    monkeypatch.setattr(weather.requests, "get", lambda *a, **k: FakeResponse(payload))

    forecast = get_hourly_forecasts([(0, 0)], START, START + timedelta(hours=1))[(0, 0)]

    assert forecast.at(START) is not None
    assert forecast.at(START + timedelta(hours=1)) is None


def test_rate_limit_is_reported(monkeypatch, fixed_now):
    monkeypatch.setattr(weather.requests, "get", lambda *a, **k: FakeResponse({"reason": "limit"}, status=429))
    with pytest.raises(WeatherError) as error:
        get_hourly_forecasts([(0, 0)], START, START)
    assert error.value.status_code == 503
