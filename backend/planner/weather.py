"""Hourly forecasts from Open-Meteo (free, no API key).

- Many locations per request (batched), wind in mph, precipitation in inches.
- Hourly precipitation values are the amount over the preceding hour, i.e. already an in/hr
  rate. Rain = `rain` + `showers` (Open-Meteo splits large-scale and convective rain).
- Each location's forecast is cached for 15 minutes.
- Forecasts reach ~16 days ahead; times beyond that return no data (callers flag it).
"""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
import math

import requests
from django.conf import settings
from django.core.cache import cache

from .geo import LngLat

FORECAST_DAYS = 16
LOCATIONS_PER_REQUEST = 100
CACHE_SECONDS = 15 * 60
COORD_DECIMALS = 2  # ~1 km: finer than the weather models' grid, so rounding loses nothing
HOURLY_VARIABLES = "wind_speed_10m,rain,showers,snowfall"


class WeatherError(Exception):
    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


@dataclass(frozen=True)
class WeatherSample:
    wind_mph: float
    rain_in_hr: float
    snow_in_hr: float


@dataclass(frozen=True)
class HourlyForecast:
    """One location's hourly series, starting at `start` (UTC, on the hour)."""

    start: datetime
    samples: list[WeatherSample | None]  # None where the model has no value

    def at(self, when: datetime) -> WeatherSample | None:
        """The forecast hour nearest to `when`, or None if outside the series."""
        # floor(x + 0.5), not round(): Python's round() sends half hours to the even hour.
        index = math.floor((when - self.start).total_seconds() / 3600 + 0.5)
        return self.samples[index] if 0 <= index < len(self.samples) else None


def floor_hour(when: datetime) -> datetime:
    return when.astimezone(UTC).replace(minute=0, second=0, microsecond=0)


def forecast_horizon(now: datetime | None = None) -> datetime:
    """Last hour Open-Meteo will serve (it counts days from today 00:00 UTC)."""
    today = floor_hour(now or datetime.now(UTC)).replace(hour=0)
    return today + timedelta(days=FORECAST_DAYS) - timedelta(hours=1)


def round_point(point: LngLat) -> LngLat:
    return (round(point[0], COORD_DECIMALS), round(point[1], COORD_DECIMALS))


def get_hourly_forecasts(points: list[LngLat], start: datetime, end: datetime) -> dict[LngLat, HourlyForecast]:
    """Hourly forecast covering `start`…`end` for each point, keyed by `round_point(point)`.

    The window runs to the hour AFTER `end`, because a time like 14:40 uses the nearest hour
    (15:00). Returns an empty dict if the whole window is beyond the forecast horizon.
    """
    start = floor_hour(start)
    end = min(floor_hour(end) + timedelta(hours=1), forecast_horizon())
    if end < start:
        return {}

    unique_points = list(dict.fromkeys(round_point(p) for p in points))
    window = f"{start:%Y%m%d%H}-{end:%Y%m%d%H}"
    forecasts: dict[LngLat, HourlyForecast] = {}
    missing: list[LngLat] = []
    for point in unique_points:
        cached = cache.get(_cache_key(point, window))
        if cached is None:
            missing.append(point)
        else:
            forecasts[point] = cached

    batches = [missing[i : i + LOCATIONS_PER_REQUEST] for i in range(0, len(missing), LOCATIONS_PER_REQUEST)]
    if batches:
        with ThreadPoolExecutor(max_workers=min(4, len(batches))) as pool:
            for batch, results in zip(batches, pool.map(lambda b: _fetch_batch(b, start, end), batches)):
                for point, forecast in zip(batch, results):
                    forecasts[point] = forecast
                    cache.set(_cache_key(point, window), forecast, CACHE_SECONDS)
    return forecasts


def _cache_key(point: LngLat, window: str) -> str:
    return f"wx:{point[0]},{point[1]}:{window}"


def _fetch_batch(points: list[LngLat], start: datetime, end: datetime) -> list[HourlyForecast]:
    params = {
        "latitude": ",".join(str(p[1]) for p in points),
        "longitude": ",".join(str(p[0]) for p in points),
        "hourly": HOURLY_VARIABLES,
        "wind_speed_unit": "mph",
        "precipitation_unit": "inch",
        "timezone": "GMT",
        "start_hour": f"{start:%Y-%m-%dT%H:%M}",
        "end_hour": f"{end:%Y-%m-%dT%H:%M}",
    }
    try:
        response = requests.get(settings.OPEN_METEO_URL, params=params, timeout=settings.HTTP_TIMEOUT_SECONDS)
    except requests.RequestException as exc:
        raise WeatherError(f"Weather service unreachable: {exc}") from exc
    if response.status_code == 429:
        raise WeatherError("Weather service rate limit reached; please retry in a minute.", status_code=503)
    if not response.ok:
        reason = response.json().get("reason") if "json" in response.headers.get("content-type", "") else None
        raise WeatherError(f"Weather service error: {reason or f'HTTP {response.status_code}'}")

    data = response.json()
    locations = data if isinstance(data, list) else [data]  # a single location is not wrapped
    return [_parse_location(location, start) for location in locations]


def _parse_location(location: dict, start: datetime) -> HourlyForecast:
    hourly = location["hourly"]
    samples = []
    for wind, rain, showers, snow in zip(hourly["wind_speed_10m"], hourly["rain"], hourly["showers"], hourly["snowfall"]):
        if wind is None or rain is None or snow is None:
            samples.append(None)
        else:
            samples.append(WeatherSample(wind_mph=wind, rain_in_hr=rain + (showers or 0.0), snow_in_hr=snow))
    return HourlyForecast(start=start, samples=samples)
