import type { ExpressionSpecification } from "maplibre-gl";
import { continuousLevel, type HeatMetric } from "./risk";
import type { HeatmapData } from "./types";

/** Property name holding `metric`'s weight at `hour`, e.g. "w12" = wind at +12 h. */
export const METRIC_PREFIX: Record<HeatMetric, string> = { risk: "r", wind: "w", rain: "p", snow: "s" };
export const weightKey = (metric: HeatMetric, hour: number) => `${METRIC_PREFIX[metric]}${hour}`;

/**
 * Smallest weight for a point that has a forecast. Keeps calm (Low) areas as a faint green wash,
 * so "checked and calm" looks different from "no data" (which stays transparent).
 */
export const CALM_WEIGHT = 0.06;

const weight = (level: number | null) => (level === null ? 0 : Math.max(level / 4, CALM_WEIGHT));

/**
 * One GeoJSON point per grid cell carrying a 0..1 weight for every metric × hour.
 *
 * Built once per heatmap response. Changing the hour or metric then only swaps which property
 * the heatmap layer reads (a paint-property change on the GPU) — no data upload, no API call.
 */
export function buildHeatFeatures(data: HeatmapData): GeoJSON.FeatureCollection<GeoJSON.Point> {
  return {
    type: "FeatureCollection",
    features: data.points.map((coordinates, i) => {
      const properties: Record<string, number> = {};
      for (let hour = 0; hour < data.hours; hour++) {
        const wind = data.wind_mph[i][hour];
        const rain = data.rain_in_hr[i][hour];
        const snow = data.snow_in_hr[i][hour];
        properties[weightKey("risk", hour)] = weight(data.risk_level[i][hour]);
        properties[weightKey("wind", hour)] = weight(wind === null ? null : continuousLevel("wind", wind));
        properties[weightKey("rain", hour)] = weight(rain === null ? null : continuousLevel("rain", rain));
        properties[weightKey("snow", hour)] = weight(snow === null ? null : continuousLevel("snow", snow));
      }
      return { type: "Feature", geometry: { type: "Point", coordinates }, properties };
    }),
  };
}

/**
 * Heatmap radius (px) that spans ~`spacingKm` on the ground at every zoom, so neighbouring grid
 * points blend into a continuous surface. At zoom z, 1 km ≈ 512·2^z / (40075·cos(lat)) px.
 */
export function radiusExpression(spacingKm: number, latitude: number): ExpressionSpecification {
  const pxAtZoom0 = (spacingKm * 512) / (40075 * Math.cos((latitude * Math.PI) / 180));
  return ["interpolate", ["exponential", 2], ["zoom"], 0, pxAtZoom0, 12, pxAtZoom0 * 2 ** 12];
}
