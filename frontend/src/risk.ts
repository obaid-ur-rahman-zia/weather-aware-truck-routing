import type { RiskKey } from "./types";

export const RISK_KEYS: RiskKey[] = ["low", "moderate", "high", "severe", "no_travel"];

export const RISK_LABEL: Record<RiskKey, string> = {
  low: "Low",
  moderate: "Moderate",
  high: "High",
  severe: "Severe",
  no_travel: "No Travel",
};

// Escalating scale; purple for No Travel follows the NWS convention for the most extreme hazards.
export const RISK_COLOR: Record<RiskKey, string> = {
  low: "#3A9D5D",
  moderate: "#E2B11F",
  high: "#E8742A",
  severe: "#CF3A2E",
  no_travel: "#7B2D8E",
};
export const UNKNOWN_COLOR = "#9AA1A9";

export const riskColor = (risk: RiskKey | null): string => (risk ? RISK_COLOR[risk] : UNKNOWN_COLOR);

export type HeatMetric = "risk" | "wind" | "rain" | "snow";

export const HEAT_METRICS: { key: HeatMetric; label: string; unit: string }[] = [
  { key: "risk", label: "Risk", unit: "for your load" },
  { key: "wind", label: "Wind", unit: "mph" },
  { key: "rain", label: "Rain", unit: "in/hr" },
  { key: "snow", label: "Snow", unit: "in/hr" },
];

// Same thresholds as the backend's risk table (Moderate, High, Severe, No Travel lower bounds).
// Used only to scale raw values for the heatmap so colours line up with the risk legend; the
// actual risk classification always comes from the server.
const DISPLAY_THRESHOLDS: Record<Exclude<HeatMetric, "risk">, [number, number, number, number]> = {
  wind: [25, 35, 45, 55],
  rain: [0.1, 0.25, 0.5, 1.0],
  snow: [0.5, 1.0, 2.0, 3.0],
};

/**
 * Raw value → continuous risk scale 0..4 (1 at the Moderate threshold, 2 at High, …), linear in
 * between. E.g. wind 40 mph → 2.5 (halfway between High and Severe).
 */
export function continuousLevel(metric: Exclude<HeatMetric, "risk">, value: number): number {
  const thresholds = DISPLAY_THRESHOLDS[metric];
  if (value <= 0) return 0;
  if (value < thresholds[0]) return value / thresholds[0];
  for (let i = 0; i < thresholds.length - 1; i++) {
    if (value < thresholds[i + 1]) return i + 1 + (value - thresholds[i]) / (thresholds[i + 1] - thresholds[i]);
  }
  return 4;
}
