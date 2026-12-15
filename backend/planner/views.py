from rest_framework.response import Response
from rest_framework.views import APIView

from . import services
from .ors import OrsError
from .serializers import TripRequestSerializer
from .weather import WeatherError


class HealthView(APIView):
    def get(self, request):
        return Response({"status": "ok"})


class PlacesView(APIView):
    """GET ?q=partial name → up to 6 place suggestions {label, lng, lat} for the search box."""

    def get(self, request):
        try:
            return Response({"results": services.suggest_places(request.query_params.get("q", ""))})
        except OrsError as exc:
            return Response({"detail": exc.message}, status=exc.status_code)


class TripView(APIView):
    """Base for endpoints that take the trip form: validates it and maps upstream errors."""

    def handle_trip(self, trip: dict) -> dict:
        raise NotImplementedError

    def post(self, request):
        serializer = TripRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            return Response(self.handle_trip(serializer.validated_data))
        except (OrsError, WeatherError, services.PlanningError) as exc:
            return Response({"detail": exc.message}, status=exc.status_code)


class PlanView(TripView):
    """POST trip → 3 routes with checkpoints (ETA, weather, risk), summaries and a recommendation."""

    def handle_trip(self, trip: dict) -> dict:
        return services.plan_trip(trip)


class HeatmapView(TripView):
    """POST trip → corridor weather grid for departure … +48 h (all hours in one response)."""

    def handle_trip(self, trip: dict) -> dict:
        return services.corridor_heatmap(trip)
