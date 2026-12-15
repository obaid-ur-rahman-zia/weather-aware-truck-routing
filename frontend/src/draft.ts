import { toLocalInputValue } from "./format";
import type { TripRequest } from "./types";

/** What the trip form edits: raw input values, converted to an API request on submit. */
export interface TripDraft {
  origin: string;
  destination: string;
  departure: string; // <input type="datetime-local"> value, in the viewer's time zone
  load: string;
  interval: TripRequest["interval_miles"];
}

export function nextQuarterHour(now = new Date()): Date {
  const date = new Date(now);
  date.setMinutes(Math.ceil((date.getMinutes() + 1) / 15) * 15, 0, 0);
  return date;
}

export const newDraft = (origin = "", destination = "", load = "35000"): TripDraft => ({
  origin,
  destination,
  departure: toLocalInputValue(nextQuarterHour()),
  load,
  interval: 25,
});

export function draftToRequest(draft: TripDraft): TripRequest {
  return {
    origin: draft.origin.trim(),
    destination: draft.destination.trim(),
    // datetime-local has no zone; `new Date()` reads it as local time, toISOString sends UTC.
    departure_time: new Date(draft.departure).toISOString(),
    load_weight_lb: Number(draft.load),
    interval_miles: draft.interval,
  };
}

/** One-click demo trips for the empty state. */
export const EXAMPLE_TRIPS: { title: string; note: string; draft: () => TripDraft }[] = [
  { title: "Denver → Salt Lake City", note: "Rocky Mountain passes, 35,000 lb", draft: () => newDraft("Denver, CO, USA", "Salt Lake City, UT, USA") },
  { title: "Chicago → Dallas", note: "Long haul across the plains, 44,000 lb", draft: () => newDraft("Chicago, IL, USA", "Dallas, TX, USA", "44000") },
  { title: "Los Angeles → Las Vegas", note: "Desert crosswinds, 28,000 lb", draft: () => newDraft("Los Angeles, CA, USA", "Las Vegas, NV, USA", "28000") },
];
