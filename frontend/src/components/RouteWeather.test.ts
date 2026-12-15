import { describe, expect, it } from "vitest";
import type { Checkpoint, RiskKey } from "../types";
import { weatherStretches } from "./RouteWeather";

const LEVEL: Record<RiskKey, number> = { low: 0, moderate: 1, high: 2, severe: 3, no_travel: 4 };

function cp(index: number, risk: RiskKey | null, wind = 10): Checkpoint {
  return {
    index,
    lng: 0,
    lat: 0,
    mile: index * 25,
    covered_miles: 25,
    eta: new Date(Date.UTC(2026, 0, 1, index)).toISOString(),
    forecast_available: risk !== null,
    wind_mph: risk === null ? null : wind,
    rain_in_hr: risk === null ? null : 0,
    snow_in_hr: risk === null ? null : 0,
    risk,
    risk_level: risk === null ? null : LEVEL[risk],
    reasons: [],
  };
}

describe("weatherStretches", () => {
  it("groups consecutive Moderate-or-worse checkpoints and points at the worst one", () => {
    const stretches = weatherStretches([
      cp(0, "low"),
      cp(1, "moderate", 26),
      cp(2, "severe", 50),
      cp(3, "high", 40),
      cp(4, "low"),
      cp(5, "moderate", 30),
      cp(6, null),
    ]);
    expect(stretches).toHaveLength(2);
    expect(stretches[0]).toMatchObject({ fromMile: 25, toMile: 75, maxWind: 50 });
    expect(stretches[0].worst.index).toBe(2);
    expect(stretches[1]).toMatchObject({ fromMile: 125, toMile: 125 });
  });

  it("returns nothing for a calm route", () => {
    expect(weatherStretches([cp(0, "low"), cp(1, null)])).toEqual([]);
  });
});
