// Shapes of the Django API responses (see backend/planner/services.py).

export type RiskKey = "low" | "moderate" | "high" | "severe" | "no_travel";
export type LngLat = [number, number];

export interface TripRequest {
  origin: string;
  destination: string;
  departure_time: string; // ISO 8601 with offset
  load_weight_lb: number;
  interval_miles: 10 | 25 | 50;
}

export interface Place {
  label: string;
  lng: number;
  lat: number;
}

export interface Checkpoint {
  index: number;
  lng: number;
  lat: number;
  mile: number;
  covered_miles: number;
  eta: string;
  forecast_available: boolean;
  wind_mph: number | null;
  rain_in_hr: number | null;
  snow_in_hr: number | null;
  risk: RiskKey | null;
  risk_level: number | null;
  reasons: string[];
}

export interface RouteSummary {
  miles_by_level: Record<RiskKey, number>;
  unknown_miles: number;
  average_risk: number | null;
  worst_level: RiskKey | null;
}

export interface PlannedRoute {
  id: number;
  label: string;
  source: "ors" | "via_detour";
  distance_miles: number;
  duration_hours: number;
  departure: string;
  arrival: string;
  not_recommended: boolean;
  recommended: boolean;
  rank: number;
  summary: RouteSummary;
  bbox: [number, number, number, number];
  geometry: { type: "LineString"; coordinates: LngLat[] };
  checkpoints: Checkpoint[];
}

export interface TripPlan {
  origin: Place;
  destination: Place;
  request: { departure_time: string; load_weight_lb: number; interval_miles: number };
  forecast_horizon: string;
  recommendation: { route_id: number; reason: string; all_routes_no_travel: boolean };
  routes: PlannedRoute[];
}

/** Arrays are indexed [point][hour]; hour 0 = `start`. Nulls = no forecast value. */
export interface HeatmapData {
  start: string;
  hours: number;
  corridor_km: number;
  spacing_km: number;
  points: LngLat[];
  wind_mph: (number | null)[][];
  rain_in_hr: (number | null)[][];
  snow_in_hr: (number | null)[][];
  risk_level: (number | null)[][];
}
