import pytest

from planner.recommend import explain, rank_routes, summarize
from planner.risk import RiskLevel

L, M, H, S, NT = RiskLevel.LOW, RiskLevel.MODERATE, RiskLevel.HIGH, RiskLevel.SEVERE, RiskLevel.NO_TRAVEL


def route(levels, hours=10.0, miles_each=25.0):
    """Summary of a route whose checkpoints each cover `miles_each` miles at the given levels."""
    return summarize([(miles_each, level) for level in levels], duration_s=hours * 3600)


def test_summary_counts_miles_per_level_and_weighted_average():
    summary = summarize([(25, L), (25, H), (50, S), (10, None)], duration_s=3600)

    assert summary.miles(L) == 25
    assert summary.miles(H) == 25
    assert summary.miles(S) == 50
    assert summary.unknown_miles == 10
    # (0*25 + 2*25 + 3*50) / 100 — unknown miles excluded
    assert summary.average_risk == pytest.approx(2.0)
    assert summary.worst_level == S
    assert not summary.has_no_travel


def test_summary_without_any_forecast():
    summary = summarize([(25, None), (25, None)], duration_s=3600)
    assert summary.average_risk is None
    assert summary.worst_level is None


def test_no_travel_route_ranks_last_even_if_otherwise_best():
    blocked = route([L, L, NT], hours=5)  # fastest, almost all Low, but one No Travel
    stormy = route([S, S, S], hours=12)
    assert rank_routes([blocked, stormy]) == [1, 0]
    assert blocked.has_no_travel


def test_fewest_severe_miles_wins_over_high_miles_and_time():
    a = route([S, L, L], hours=8)
    b = route([H, H, H], hours=12)
    assert rank_routes([a, b]) == [1, 0]


def test_severe_tie_broken_by_fewest_high_miles():
    a = route([S, H, H], hours=8)
    b = route([S, H, M], hours=12)
    assert rank_routes([a, b]) == [1, 0]


def test_high_tie_broken_by_lowest_average_risk():
    a = route([H, M, M], hours=8)
    b = route([H, L, M], hours=12)
    assert rank_routes([a, b]) == [1, 0]


def test_all_risk_equal_broken_by_shortest_time():
    a = route([M, L, L], hours=12)
    b = route([L, M, L], hours=9)
    assert rank_routes([a, b]) == [1, 0]


def test_float_noise_does_not_break_a_real_tie():
    # 0.1 + 0.2 != 0.3 in floating point; the time criterion should decide, not the noise.
    a = summarize([(0.1, S), (0.2, S)], duration_s=10 * 3600)
    b = summarize([(0.3, S)], duration_s=9 * 3600)
    assert rank_routes([a, b]) == [1, 0]


def test_identical_routes_keep_order():
    a, b = route([L, L]), route([L, L])
    assert rank_routes([a, b]) == [0, 1]


def test_more_no_travel_miles_ranks_lower_among_blocked_routes():
    a = route([NT, NT, L])
    b = route([NT, L, L])
    assert rank_routes([a, b]) == [1, 0]


@pytest.mark.parametrize(
    "best, runner_up, expected",
    [
        (route([L]), route([NT]), "Avoids the No Travel conditions on Route B."),
        (route([H, L]), route([S, L]), "Fewest severe-risk miles (0 vs 25 on Route B)."),
        (route([M, L]), route([H, L]), "Fewest high-risk miles (0 vs 25 on Route B)."),
        (route([L, L]), route([M, L]), "Lowest average weather risk (0.00 vs 0.50 on Route B)."),
        (route([L], hours=8), route([L], hours=10), "Same weather risk as Route B, and 2.0 h faster."),
        (route([L]), route([L]), "Equivalent to Route B on weather risk and travel time."),
    ],
)
def test_explanation_names_the_deciding_criterion(best, runner_up, expected):
    assert explain(best, runner_up, "Route B") == expected


def test_explanation_when_every_route_is_blocked():
    assert "Every route has No Travel" in explain(route([NT]), route([NT]), "Route B")


def test_explanation_single_route():
    assert explain(route([L]), None) == "Only route available."


def test_route_with_unforecast_miles_ranks_below_fully_forecast_route():
    # Fully known, a little High risk vs. half the trip beyond the forecast window.
    known = route([L, L, L, H])
    half_blind = summarize([(25.0, L), (25.0, L), (25.0, None), (25.0, None)], duration_s=5 * 3600)

    assert rank_routes([half_blind, known]) == [1, 0]
    assert explain(known, half_blind, "Route A") == (
        "More of the trip is inside the forecast window (0 vs 50 unforecast miles on Route A)."
    )


def test_no_travel_flag_follows_the_checkpoint_not_the_rounded_miles():
    # A tiny final remainder (a few feet) still makes the route No Travel.
    summary = summarize([(25.0, L), (0.0003, NT)], duration_s=3600)
    assert summary.has_no_travel
