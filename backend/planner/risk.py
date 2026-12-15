"""Weather risk rules. Pure functions, no I/O.

Thresholds come straight from the assessment's table. Boundary convention: a value exactly on a
boundary belongs to the HIGHER level (lower bound inclusive), e.g. rain 0.25 in/hr = High,
wind 35 mph = High. The table's top level is written as a strict ">" for rain and snow
(">1.00", ">3.0"), so rain of exactly 1.00 in/hr is Severe, not No Travel; wind's "≥55" is
inclusive.

A checkpoint's risk is the worst of its wind, rain and snow levels, after applying the
load-weight rules to wind.
"""

from dataclasses import dataclass, field
from enum import IntEnum


class RiskLevel(IntEnum):
    LOW = 0
    MODERATE = 1
    HIGH = 2
    SEVERE = 3
    NO_TRAVEL = 4

    @property
    def label(self) -> str:
        return self.name.replace("_", " ").title()  # "No Travel"


# (threshold, level, inclusive) from most to least severe. A value at/above a threshold gets
# that level; `inclusive=False` means strictly above.
WIND_MPH_THRESHOLDS = [
    (55, RiskLevel.NO_TRAVEL, True),
    (45, RiskLevel.SEVERE, True),
    (35, RiskLevel.HIGH, True),
    (25, RiskLevel.MODERATE, True),
]
RAIN_IN_PER_HR_THRESHOLDS = [
    (1.00, RiskLevel.NO_TRAVEL, False),
    (0.50, RiskLevel.SEVERE, True),
    (0.25, RiskLevel.HIGH, True),
    (0.10, RiskLevel.MODERATE, True),
]
SNOW_IN_PER_HR_THRESHOLDS = [
    (3.0, RiskLevel.NO_TRAVEL, False),
    (2.0, RiskLevel.SEVERE, True),
    (1.0, RiskLevel.HIGH, True),
    (0.5, RiskLevel.MODERATE, True),
]

# Load rules (applied to wind only).
HEAVY_LOAD_NO_TRAVEL_LB = 30_000  # 45–54 mph + load > 30,000 lb → No Travel
HEAVY_LOAD_SEVERE_LB = 40_000  # 35–44 mph + load > 40,000 lb → Severe


def classify(value: float, thresholds: list[tuple[float, RiskLevel, bool]]) -> RiskLevel:
    for threshold, level, inclusive in thresholds:
        if value > threshold or (inclusive and value == threshold):
            return level
    return RiskLevel.LOW


def wind_risk(wind_mph: float, load_lb: float) -> RiskLevel:
    """Wind level from the table, escalated by the load rules."""
    level = classify(wind_mph, WIND_MPH_THRESHOLDS)
    if level == RiskLevel.SEVERE and load_lb > HEAVY_LOAD_NO_TRAVEL_LB:
        return RiskLevel.NO_TRAVEL
    if level == RiskLevel.HIGH and load_lb > HEAVY_LOAD_SEVERE_LB:
        return RiskLevel.SEVERE
    return level


@dataclass(frozen=True)
class RiskAssessment:
    level: RiskLevel
    wind_level: RiskLevel
    rain_level: RiskLevel
    snow_level: RiskLevel
    reasons: list[str] = field(default_factory=list)  # human-readable drivers of the level


def assess(wind_mph: float, rain_in_hr: float, snow_in_hr: float, load_lb: float) -> RiskAssessment:
    table_wind = classify(wind_mph, WIND_MPH_THRESHOLDS)
    wind = wind_risk(wind_mph, load_lb)
    rain = classify(rain_in_hr, RAIN_IN_PER_HR_THRESHOLDS)
    snow = classify(snow_in_hr, SNOW_IN_PER_HR_THRESHOLDS)
    level = max(wind, rain, snow)

    reasons = []
    if level > RiskLevel.LOW:
        if wind == level:
            reasons.append(f"Wind {wind_mph:.0f} mph")
            if wind != table_wind:
                reasons[-1] += f" with {load_lb:,.0f} lb load"
        if rain == level:
            reasons.append(f"Rain {rain_in_hr:.2f} in/hr")
        if snow == level:
            reasons.append(f"Snow {snow_in_hr:.2f} in/hr")
    return RiskAssessment(level=level, wind_level=wind, rain_level=rain, snow_level=snow, reasons=reasons)
