from django.urls import path

from .views import HealthView, HeatmapView, PlacesView, PlanView

urlpatterns = [
    path("health/", HealthView.as_view(), name="health"),
    path("plan/", PlanView.as_view(), name="plan"),
    path("heatmap/", HeatmapView.as_view(), name="heatmap"),
    path("places/", PlacesView.as_view(), name="places"),
]
