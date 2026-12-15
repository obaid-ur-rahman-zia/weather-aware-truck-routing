import type { Checkpoint, LngLat, RiskKey } from "./types";

const EARTH_RADIUS_MILES = 3958.76;

export function haversineMiles(a: LngLat, b: LngLat): number {
  const toRad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toRad;
  const dLng = (b[0] - a[0]) * toRad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toRad) * Math.cos(b[1] * toRad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_MILES * Math.asin(Math.sqrt(h));
}

/** Cumulative miles at each vertex, scaled so the total equals the route's reported distance. */
export function cumulativeMiles(coords: LngLat[], totalMiles: number): number[] {
  const cumulative = [0];
  for (let i = 1; i < coords.length; i++) cumulative.push(cumulative[i - 1] + haversineMiles(coords[i - 1], coords[i]));
  const scale = cumulative[cumulative.length - 1] > 0 ? totalMiles / cumulative[cumulative.length - 1] : 1;
  return cumulative.map((miles) => miles * scale);
}

/** Point at `mile` along the line (clamped to the ends). */
export function pointAtMile(coords: LngLat[], cumulative: number[], mile: number): LngLat {
  if (mile <= 0) return coords[0];
  const last = coords.length - 1;
  if (mile >= cumulative[last]) return coords[last];
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cumulative[mid] <= mile) lo = mid;
    else hi = mid;
  }
  const span = cumulative[hi] - cumulative[lo];
  const t = span > 0 ? (mile - cumulative[lo]) / span : 0;
  return [coords[lo][0] + (coords[hi][0] - coords[lo][0]) * t, coords[lo][1] + (coords[hi][1] - coords[lo][1]) * t];
}

/** The part of the line between miles `from` and `to`, with interpolated end points. */
export function sliceLine(coords: LngLat[], cumulative: number[], from: number, to: number): LngLat[] {
  const slice: LngLat[] = [pointAtMile(coords, cumulative, from)];
  for (let i = 0; i < coords.length; i++) {
    if (cumulative[i] > from && cumulative[i] < to) slice.push(coords[i]);
  }
  slice.push(pointAtMile(coords, cumulative, to));
  return slice;
}

export interface RiskSegment {
  coordinates: LngLat[];
  risk: RiskKey | null;
  /** Miles from the origin where the segment starts and ends. */
  from: number;
  to: number;
}

/**
 * Split a route into pieces coloured by the checkpoint that covers them. A checkpoint covers the
 * stretch closer to it than to its neighbours — the same rule the backend uses for risk miles.
 */
export function splitByCheckpointRisk(coords: LngLat[], totalMiles: number, checkpoints: Checkpoint[]): RiskSegment[] {
  const cumulative = cumulativeMiles(coords, totalMiles);
  return checkpoints.map((checkpoint, i) => {
    const from = i === 0 ? 0 : (checkpoints[i - 1].mile + checkpoint.mile) / 2;
    const to = i === checkpoints.length - 1 ? totalMiles : (checkpoint.mile + checkpoints[i + 1].mile) / 2;
    return { coordinates: sliceLine(coords, cumulative, from, to), risk: checkpoint.risk, from, to };
  });
}

/**
 * Where the truck is (in miles from the origin) at `time`, interpolating between checkpoint ETAs.
 * Before departure it waits at the origin (mile 0); after arrival it's gone (null).
 */
export function mileAtTime(checkpoints: Checkpoint[], time: number): number | null {
  const times = checkpoints.map((cp) => Date.parse(cp.eta));
  if (time > times[times.length - 1]) return null;
  if (time <= times[0]) return 0;
  for (let i = 1; i < checkpoints.length; i++) {
    if (time <= times[i]) {
      const span = times[i] - times[i - 1];
      const t = span > 0 ? (time - times[i - 1]) / span : 0;
      return checkpoints[i - 1].mile + (checkpoints[i].mile - checkpoints[i - 1].mile) * t;
    }
  }
  return checkpoints[checkpoints.length - 1].mile;
}
