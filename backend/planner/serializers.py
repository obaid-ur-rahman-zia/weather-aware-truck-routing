from datetime import timedelta

from django.utils import timezone
from rest_framework import serializers

CHECKPOINT_INTERVALS_MILES = (10, 25, 50)
# Forecasts reach ~16 days out; leave room for the trip itself.
MAX_DEPARTURE_DAYS_AHEAD = 14


class TripRequestSerializer(serializers.Serializer):
    origin = serializers.CharField(max_length=200)
    destination = serializers.CharField(max_length=200)
    departure_time = serializers.DateTimeField(required=False)
    load_weight_lb = serializers.IntegerField(min_value=0, max_value=200_000)
    interval_miles = serializers.IntegerField(default=25)

    def validate_interval_miles(self, value):
        if value not in CHECKPOINT_INTERVALS_MILES:
            raise serializers.ValidationError(f"Choose one of {', '.join(map(str, CHECKPOINT_INTERVALS_MILES))} miles.")
        return value

    def validate_departure_time(self, value):
        now = timezone.now()
        if value < now - timedelta(hours=1):
            raise serializers.ValidationError("Departure time cannot be in the past.")
        if value > now + timedelta(days=MAX_DEPARTURE_DAYS_AHEAD):
            raise serializers.ValidationError(
                f"Departure must be within {MAX_DEPARTURE_DAYS_AHEAD} days (weather forecasts don't reach further)."
            )
        return value

    def validate(self, attrs):
        attrs.setdefault("departure_time", timezone.now())
        if attrs["origin"].strip().lower() == attrs["destination"].strip().lower():
            raise serializers.ValidationError("Origin and destination must be different.")
        return attrs
