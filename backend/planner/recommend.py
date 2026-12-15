"""Route risk summaries and the recommendation. Pure functions, no I/O.

Ranking, best first:
  0. Routes with any No Travel checkpoint go last (and are flagged "not recommended").
  0b. Fewest miles without a forecast (beyond the forecast window): we can't vouch for weather we
      can't see, so a fully checked route beats one with an unknown stretch.
  1. Fewest Severe miles
  2. Fewest High miles
  3. Lowest average risk (Low=0 … No Travel=4, weighted by the miles each checkpoint covers)
  4. Shortest travel time

Miles are rounded to 0.1 and average risk to 0.01 before comparing, so floating-point noise
can't decide a tie that is really a tie; the next criterion decides instead.
Checkpoints without a forecast (beyond the forecast window) are excluded from the risk numbers,
reported separately as `unknown_miles`, and ranked by rule 0b.
"""

from dataclasses import dataclass

from .risk import RiskLevel


@dataclass(frozen=True)
class RouteRiskSummary:
    miles_by_level: dict[RiskLevel, float]
    unknown_miles: float
    average_risk: float | None  # None when no checkpoint has a forecast
    worst_level: RiskLevel | None
    duration_s: float

    @property
    def has_no_travel(self) -> bool:
        return self.worst_level == RiskLevel.NO_TRAVEL

    def miles(self, level: RiskLevel) -> float:
        return self.miles_by_level[level]


def summarize(checkpoint_risks: list[tuple[float, RiskLevel | None]], duration_s: float) -> RouteRiskSummary:
    """Summarize a route from (covered_miles, risk level or None if no forecast) per checkpoint."""
    miles_by_level = {level: 0.0 for level in RiskLevel}
    unknown_miles = 0.0
    for miles, level in checkpoint_risks:
        if level is None:
            unknown_miles += miles
        else:
            miles_by_level[level] += miles

    known_miles = sum(miles_by_level.values())
    average = sum(level * miles for level, miles in miles_by_level.items()) / known_miles if known_miles else None
    known_levels = [level for _, level in checkpoint_risks if level is not None]
    return RouteRiskSummary(
        miles_by_level=miles_by_level,
        unknown_miles=unknown_miles,
        average_risk=average,
        worst_level=max(known_levels) if known_levels else None,
        duration_s=duration_s,
    )


def ranking_key(summary: RouteRiskSummary) -> tuple:
    return (
        summary.has_no_travel,
        round(summary.miles(RiskLevel.NO_TRAVEL), 1),
        round(summary.unknown_miles, 1),
        round(summary.miles(RiskLevel.SEVERE), 1),
        round(summary.miles(RiskLevel.HIGH), 1),
        round(summary.average_risk or 0.0, 2),
        summary.duration_s,
    )


def rank_routes(summaries: list[RouteRiskSummary]) -> list[int]:
    """Indices of `summaries`, best route first. Stable: equal routes keep their order."""
    return sorted(range(len(summaries)), key=lambda i: ranking_key(summaries[i]))


def explain(best: RouteRiskSummary, runner_up: RouteRiskSummary | None, runner_up_label: str = "") -> str:
    """One sentence on why `best` beat `runner_up`: the first ranking criterion that differs."""
    if best.has_no_travel:
        return "Every route has No Travel conditions at the expected arrival times; consider delaying departure."
    if runner_up is None:
        return "Only route available."
    if runner_up.has_no_travel:
        return f"Avoids the No Travel conditions on {runner_up_label}."
    mine, theirs = round(best.unknown_miles, 1), round(runner_up.unknown_miles, 1)
    if mine != theirs:
        return (
            f"More of the trip is inside the forecast window ({mine:g} vs {theirs:g} unforecast miles "
            f"on {runner_up_label})."
        )

    for level, name in ((RiskLevel.SEVERE, "severe"), (RiskLevel.HIGH, "high")):
        mine, theirs = round(best.miles(level), 1), round(runner_up.miles(level), 1)
        if mine != theirs:
            return f"Fewest {name}-risk miles ({mine:g} vs {theirs:g} on {runner_up_label})."

    mine, theirs = round(best.average_risk or 0.0, 2), round(runner_up.average_risk or 0.0, 2)
    if mine != theirs:
        return f"Lowest average weather risk ({mine:.2f} vs {theirs:.2f} on {runner_up_label})."

    saved_hours = (runner_up.duration_s - best.duration_s) / 3600
    if saved_hours > 0.05:
        return f"Same weather risk as {runner_up_label}, and {saved_hours:.1f} h faster."
    return f"Equivalent to {runner_up_label} on weather risk and travel time."
