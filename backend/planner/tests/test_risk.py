import pytest

from planner.risk import (
    RAIN_IN_PER_HR_THRESHOLDS,
    SNOW_IN_PER_HR_THRESHOLDS,
    WIND_MPH_THRESHOLDS,
    RiskLevel,
    assess,
    classify,
    wind_risk,
)

L, M, H, S, NT = RiskLevel.LOW, RiskLevel.MODERATE, RiskLevel.HIGH, RiskLevel.SEVERE, RiskLevel.NO_TRAVEL
LIGHT_LOAD = 10_000


@pytest.mark.parametrize(
    "wind, expected",
    [(0, L), (24.9, L), (25, M), (34.9, M), (35, H), (44.9, H), (45, S), (54.9, S), (55, NT), (80, NT)],
)
def test_wind_thresholds_lower_bound_inclusive(wind, expected):
    assert classify(wind, WIND_MPH_THRESHOLDS) == expected


@pytest.mark.parametrize(
    "rain, expected",
    [
        (0, L),
        (0.099, L),
        (0.10, M),
        (0.249, M),
        (0.25, H),  # the example from the brief: on a boundary → the higher level
        (0.499, H),
        (0.50, S),
        (1.00, S),  # table says ">1.00" for No Travel, so exactly 1.00 is still Severe
        (1.001, NT),
    ],
)
def test_rain_thresholds(rain, expected):
    assert classify(rain, RAIN_IN_PER_HR_THRESHOLDS) == expected


@pytest.mark.parametrize(
    "snow, expected",
    [(0, L), (0.49, L), (0.5, M), (0.99, M), (1.0, H), (1.99, H), (2.0, S), (3.0, S), (3.01, NT)],
)
def test_snow_thresholds(snow, expected):
    assert classify(snow, SNOW_IN_PER_HR_THRESHOLDS) == expected


@pytest.mark.parametrize(
    "wind, load, expected",
    [
        # >= 55 mph → No Travel for any load
        (55, 0, NT),
        (60, 1_000, NT),
        # 45–54 mph + load > 30,000 lb → No Travel; exactly 30,000 is not "> 30,000"
        (45, 30_001, NT),
        (54.9, 35_000, NT),
        (45, 30_000, S),
        (50, 10_000, S),
        # 35–44 mph + load > 40,000 lb → Severe; exactly 40,000 stays High
        (35, 40_001, S),
        (44.9, 45_000, S),
        (35, 40_000, H),
        (40, 35_000, H),  # > 30,000 rule only applies at 45+ mph
        # Below 35 mph the load doesn't matter
        (34.9, 80_000, M),
        (10, 80_000, L),
    ],
)
def test_wind_load_rules(wind, load, expected):
    assert wind_risk(wind, load) == expected


def test_checkpoint_risk_is_worst_condition():
    result = assess(wind_mph=30, rain_in_hr=0.3, snow_in_hr=0.0, load_lb=LIGHT_LOAD)
    assert (result.wind_level, result.rain_level, result.snow_level) == (M, H, L)
    assert result.level == H
    assert result.reasons == ["Rain 0.30 in/hr"]


def test_load_rule_can_be_the_deciding_factor():
    light = assess(wind_mph=47, rain_in_hr=0.0, snow_in_hr=0.0, load_lb=LIGHT_LOAD)
    heavy = assess(wind_mph=47, rain_in_hr=0.0, snow_in_hr=0.0, load_lb=36_000)
    assert light.level == S
    assert heavy.level == NT
    assert heavy.reasons == ["Wind 47 mph with 36,000 lb load"]


def test_ties_list_every_driver():
    result = assess(wind_mph=36, rain_in_hr=0.3, snow_in_hr=1.2, load_lb=LIGHT_LOAD)
    assert result.level == H
    assert result.reasons == ["Wind 36 mph", "Rain 0.30 in/hr", "Snow 1.20 in/hr"]


def test_calm_weather_is_low_with_no_reasons():
    result = assess(wind_mph=5, rain_in_hr=0.0, snow_in_hr=0.0, load_lb=80_000)
    assert result.level == L
    assert result.reasons == []


def test_level_labels():
    assert NT.label == "No Travel"
    assert [int(level) for level in RiskLevel] == [0, 1, 2, 3, 4]
