export function formatDuration(hours: number): string {
  const totalMinutes = Math.round(hours * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export const formatMiles = (miles: number): string => `${Math.round(miles).toLocaleString()} mi`;

/** "Route B" → "B" (for the route shields). */
export const routeLetter = (label: string): string => label.replace("Route ", "");

/** Start of the hour containing `iso`, as an ISO string (the heatmap's hour 0 is the departure hour). */
export function floorToHourIso(iso: string): string {
  const date = new Date(iso);
  date.setUTCMinutes(0, 0, 0);
  return date.toISOString();
}

// Formatters are built once: toLocaleString(locale, options) builds a new one on every call,
// which adds up when a long route labels hundreds of checkpoints.
const TIME = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
const DATE_TIME = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** "Tue 03:45 PM" / "Tue 15:45" in the viewer's locale and time zone. */
export function formatTime(iso: string | number): string {
  return TIME.format(new Date(iso));
}

/** "Tue, Dec 16, 3:45 PM" */
export function formatDateTime(iso: string | number): string {
  return DATE_TIME.format(new Date(iso));
}

/** Value for an <input type="datetime-local"> in the viewer's time zone, e.g. "2026-12-16T15:00". */
export function toLocalInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export const timeZoneName = (): string =>
  new Intl.DateTimeFormat(undefined, { timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")
    ?.value ?? "local time";
