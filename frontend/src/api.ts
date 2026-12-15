import type { HeatmapData, Place, TripPlan, TripRequest } from "./types";

// Fall back to the local Django server only in development; a production build must be told where
// the API lives (VITE_API_BASE_URL), otherwise it would silently call the visitor's own machine.
const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? (import.meta.env.DEV ? "http://localhost:8000" : "")).replace(/\/$/, "");

export class ApiError extends Error {}

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  if (!API_BASE) throw new ApiError("This build has no API address configured (VITE_API_BASE_URL).");
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ApiError("Can't reach the planning server. Check your connection and try again.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(errorMessage(data, response.status));
  return data as T;
}

/** DRF errors are either {detail: "..."} or {field: ["..."]}; turn either into one sentence. */
function errorMessage(data: unknown, status: number): string {
  if (data && typeof data === "object") {
    const record = data as Record<string, unknown>;
    if (typeof record.detail === "string") return record.detail;
    const first = Object.entries(record)[0];
    if (first) {
      const [field, messages] = first;
      const message = Array.isArray(messages) ? messages[0] : String(messages);
      return field === "non_field_errors" ? message : `${field.replace(/_/g, " ")}: ${message}`;
    }
  }
  return `The server returned an error (HTTP ${status}). Please try again.`;
}

export const planTrip = (trip: TripRequest, signal?: AbortSignal) => post<TripPlan>("/api/plan/", trip, signal);
export const fetchHeatmap = (trip: TripRequest, signal?: AbortSignal) => post<HeatmapData>("/api/heatmap/", trip, signal);

/** Fire-and-forget ping so a sleeping free-tier server starts waking up while the user types. */
export function warmUpServer(): void {
  if (API_BASE) fetch(`${API_BASE}/api/health/`).catch(() => undefined);
}

/** Place suggestions for the search boxes (the server proxies the geocoder so the key stays private). */
export async function suggestPlaces(query: string, signal?: AbortSignal): Promise<Place[]> {
  if (!API_BASE) return [];
  const response = await fetch(`${API_BASE}/api/places/?q=${encodeURIComponent(query)}`, { signal });
  if (!response.ok) return []; // suggestions are a convenience; typing a full address still works
  return ((await response.json()) as { results: Place[] }).results;
}
