import { describe, expect, it } from "vitest";
import { cumulativeMiles, mileAtTime, pointAtMile, sliceLine, splitByCheckpointRisk } from "./geo";
import { buildHeatFeatures, CALM_WEIGHT, weightKey } from "./heat";
import { continuousLevel } from "./risk";
import type { Checkpoint, HeatmapData, LngLat } from "./types";

// A straight line along the equator: 1° of longitude ≈ 69.09 miles.
const LINE: LngLat[] = [
  [0, 0],
  [1, 0],
  [2, 0],
];

function checkpoint(mile: number, eta: string, risk: Checkpoint["risk"] = "low"): Checkpoint {
  return {
    index: 0,
    lng: 0,
    lat: 0,
    mile,
    covered_miles: 0,
    eta,
    forecast_available: true,
    wind_mph: 0,
    rain_in_hr: 0,
    snow_in_hr: 0,
    risk,
    risk_level: 0,
    reasons: [],
  };
}

describe("geo", () => {
  it("scales cumulative miles to the reported route distance", () => {
    const cumulative = cumulativeMiles(LINE, 200);
    expect(cumulative).toEqual([0, 100, 200]);
  });

  it("interpolates a point at a given mile", () => {
    const cumulative = cumulativeMiles(LINE, 200);
    expect(pointAtMile(LINE, cumulative, 50)).toEqual([0.5, 0]);
    expect(pointAtMile(LINE, cumulative, 999)).toEqual([2, 0]);
  });

  it("slices a line between two miles", () => {
    const cumulative = cumulativeMiles(LINE, 200);
    expect(sliceLine(LINE, cumulative, 50, 150)).toEqual([
      [0.5, 0],
      [1, 0],
      [1.5, 0],
    ]);
  });

  it("splits a route at the midpoints between checkpoints", () => {
    const checkpoints = [checkpoint(0, "", "low"), checkpoint(100, "", "high"), checkpoint(200, "", "severe")];
    const segments = splitByCheckpointRisk(LINE, 200, checkpoints);
    expect(segments.map((s) => s.risk)).toEqual(["low", "high", "severe"]);
    expect(segments[0].coordinates).toEqual([
      [0, 0],
      [0.5, 0],
    ]);
    expect(segments[1].coordinates[0]).toEqual([0.5, 0]);
    expect(segments[2].coordinates.at(-1)).toEqual([2, 0]);
  });

  it("finds the truck's mile at a time between checkpoint ETAs", () => {
    const checkpoints = [checkpoint(0, "2026-12-16T08:00:00Z"), checkpoint(100, "2026-12-16T10:00:00Z")];
    expect(mileAtTime(checkpoints, Date.parse("2026-12-16T09:00:00Z"))).toBe(50);
    expect(mileAtTime(checkpoints, Date.parse("2026-12-16T07:59:00Z"))).toBe(0); // waiting at the start
    expect(mileAtTime(checkpoints, Date.parse("2026-12-16T10:01:00Z"))).toBeNull();
  });
});

describe("continuousLevel (heatmap scaling)", () => {
  it("hits whole levels exactly at the risk thresholds", () => {
    expect(continuousLevel("wind", 25)).toBe(1);
    expect(continuousLevel("wind", 35)).toBe(2);
    expect(continuousLevel("rain", 0.5)).toBe(3);
    expect(continuousLevel("snow", 3)).toBe(4);
  });

  it("is linear in between and capped at 4", () => {
    expect(continuousLevel("wind", 40)).toBe(2.5);
    expect(continuousLevel("wind", 12.5)).toBe(0.5);
    expect(continuousLevel("rain", 5)).toBe(4);
    expect(continuousLevel("snow", 0)).toBe(0);
  });
});

describe("buildHeatFeatures", () => {
  it("stores a 0..1 weight per metric and hour", () => {
    const data: HeatmapData = {
      start: "2026-12-16T08:00:00Z",
      hours: 2,
      corridor_km: 30,
      spacing_km: 15,
      points: [[-100, 40]],
      wind_mph: [[35, null]],
      rain_in_hr: [[0, 0.25]],
      snow_in_hr: [[0, 0]],
      risk_level: [[2, null]],
    };
    const [feature] = buildHeatFeatures(data).features;
    expect(feature.properties![weightKey("risk", 0)]).toBe(0.5);
    expect(feature.properties![weightKey("risk", 1)]).toBe(0); // missing → no heat
    expect(feature.properties![weightKey("wind", 0)]).toBe(0.5);
    expect(feature.properties![weightKey("rain", 1)]).toBe(0.5);
    expect(feature.properties![weightKey("rain", 0)]).toBe(CALM_WEIGHT); // forecast, but calm
    expect(feature.properties![weightKey("wind", 1)]).toBe(0); // missing → no heat
  });
});
