import pytest

from planner.geo import bbox, haversine_m, meters_to_miles, perpendicular_offset_point

CHICAGO = (-87.6298, 41.8781)
DALLAS = (-96.7970, 32.7767)


def test_haversine_known_distance():
    # Chicago → Dallas is ~1,290 km great-circle.
    assert haversine_m(CHICAGO, DALLAS) == pytest.approx(1_290_000, rel=0.01)


def test_meters_to_miles():
    assert meters_to_miles(1609.344) == pytest.approx(1.0)


@pytest.mark.parametrize("fraction", [0.15, -0.15, 0.3])
def test_offset_point_is_sideways_from_midpoint(fraction):
    trip = haversine_m(CHICAGO, DALLAS)
    point = perpendicular_offset_point(CHICAGO, DALLAS, fraction)

    # The waypoint uses a flat (equirectangular) projection, so allow a few % error over a
    # ~1,300 km trip. That is plenty accurate for choosing a detour waypoint.
    # Roughly equidistant from both ends → it lies on the perpendicular bisector.
    assert haversine_m(point, CHICAGO) == pytest.approx(haversine_m(point, DALLAS), rel=0.05)
    # And roughly the requested distance from the midpoint.
    midpoint = ((CHICAGO[0] + DALLAS[0]) / 2, (CHICAGO[1] + DALLAS[1]) / 2)
    assert haversine_m(point, midpoint) == pytest.approx(abs(fraction) * trip, rel=0.05)


def test_positive_offset_is_left_of_travel():
    # Travelling due east, "left" is north.
    point = perpendicular_offset_point((0.0, 0.0), (10.0, 0.0), 0.2)
    assert point[1] > 0
    assert perpendicular_offset_point((0.0, 0.0), (10.0, 0.0), -0.2)[1] < 0


def test_offset_point_along_the_trip():
    # Travelling east along the equator from 0° to 10°: `along` picks the base point on the line.
    assert perpendicular_offset_point((0.0, 0.0), (10.0, 0.0), 0.0, along=0.33) == pytest.approx((3.3, 0.0))
    lng, lat = perpendicular_offset_point((0.0, 0.0), (10.0, 0.0), 0.1, along=0.33)
    assert lng == pytest.approx(3.3) and lat == pytest.approx(1.0)  # 0.1 × 10° to the left (north)


def test_bbox():
    assert bbox([(1, 2), (-3, 5), (4, -1)]) == [-3, -1, 4, 5]
