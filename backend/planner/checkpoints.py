"""Checkpoints along a route, each with the truck's estimated arrival time.

ETA: ORS gives a duration per instruction step (e.g. "I-55 S for 120 miles: 1h50"). Each step's
time is spread over the geometry points inside that step in proportion to distance, which gives
a time offset for every point of the route. A checkpoint's ETA is departure + the interpolated
offset at its position. So slow urban stretches and fast interstate stretches are reflected,
unlike a single average speed. Driver rest breaks are not modelled.

Checkpoints sit at mile 0 (departure), every `interval` miles, and at the destination. Each one
"covers" the stretch of road closer to it than to its neighbours (half the gap on each side),
so covered miles add up exactly to the route length. That is what risk miles are counted on.
"""

from bisect import bisect_right
from dataclasses import dataclass
from datetime import datetime, timedelta

from .geo import METERS_PER_MILE, LngLat, haversine_m
from .ors import Route


@dataclass(frozen=True)
class Checkpoint:
    index: int
    lng: float
    lat: float
    mile: float  # distance from origin along the route
    covered_miles: float  # length of road this checkpoint represents
    eta: datetime


@dataclass(frozen=True)
class RouteProfile:
    """Cumulative distance (m) and travel time (s) at every geometry point of a route."""

    coordinates: list[LngLat]
    distance_m: list[float]
    time_s: list[float]

    def position_at(self, distance_m: float) -> tuple[LngLat, float]:
        """(point, elapsed seconds) at `distance_m` along the route, linearly interpolated."""
        distance_m = min(max(distance_m, 0.0), self.distance_m[-1])
        i = min(bisect_right(self.distance_m, distance_m) - 1, len(self.distance_m) - 2)
        span = self.distance_m[i + 1] - self.distance_m[i]
        t = (distance_m - self.distance_m[i]) / span if span > 0 else 0.0
        (lng1, lat1), (lng2, lat2) = self.coordinates[i], self.coordinates[i + 1]
        point = (lng1 + (lng2 - lng1) * t, lat1 + (lat2 - lat1) * t)
        elapsed = self.time_s[i] + (self.time_s[i + 1] - self.time_s[i]) * t
        return point, elapsed


def build_profile(route: Route) -> RouteProfile:
    coords = route.coordinates
    segment_m = [haversine_m(coords[i], coords[i + 1]) for i in range(len(coords) - 1)]

    # Time per geometry segment, from the ORS step that contains it.
    segment_s: list[float | None] = [None] * len(segment_m)
    for step in route.steps:
        indices = range(step.start_index, step.end_index)
        step_length = sum(segment_m[i] for i in indices)
        for i in indices:
            share = segment_m[i] / step_length if step_length > 0 else 1 / len(indices)
            segment_s[i] = step.duration_s * share

    # Segments not covered by any step (shouldn't happen with ORS data): use the average speed.
    total_length = sum(segment_m) or 1.0
    average_s_per_m = route.duration_s / total_length
    segment_s = [s if s is not None else length * average_s_per_m for s, length in zip(segment_s, segment_m)]

    # Our straight-line segment lengths differ slightly from ORS's road distance; scale so the
    # profile's total matches the distance ORS reports.
    scale = route.distance_m / total_length if route.distance_m > 0 else 1.0
    distance_m, time_s = [0.0], [0.0]
    for length, seconds in zip(segment_m, segment_s):
        distance_m.append(distance_m[-1] + length * scale)
        time_s.append(time_s[-1] + seconds)
    return RouteProfile(coordinates=coords, distance_m=distance_m, time_s=time_s)


def build_checkpoints(route: Route, departure: datetime, interval_miles: float) -> list[Checkpoint]:
    profile = build_profile(route)
    total_m = profile.distance_m[-1]
    interval_m = interval_miles * METERS_PER_MILE

    marks = [k * interval_m for k in range(int(total_m // interval_m) + 1)]
    if total_m - marks[-1] > 1.0:  # destination, unless it already falls on a mark
        marks.append(total_m)

    checkpoints = []
    for index, mark in enumerate(marks):
        previous_gap = mark - marks[index - 1] if index > 0 else 0.0
        next_gap = marks[index + 1] - mark if index + 1 < len(marks) else 0.0
        (lng, lat), elapsed_s = profile.position_at(mark)
        checkpoints.append(
            Checkpoint(
                index=index,
                lng=lng,
                lat=lat,
                mile=mark / METERS_PER_MILE,
                covered_miles=(previous_gap + next_gap) / 2 / METERS_PER_MILE,
                eta=departure + timedelta(seconds=elapsed_s),
            )
        )
    return checkpoints
