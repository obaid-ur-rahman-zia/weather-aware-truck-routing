import { CircleCheckIcon, CloudOffIcon } from "lucide-react";
import { memo, type CSSProperties } from "react";
import { formatTime } from "../format";
import { RISK_LABEL, riskColor } from "../risk";
import type { Checkpoint, PlannedRoute, RiskKey } from "../types";

/** A run of consecutive checkpoints at Moderate risk or worse. */
export interface WeatherStretch {
  fromMile: number;
  toMile: number;
  fromEta: string;
  toEta: string;
  worst: Checkpoint; // the checkpoint with the highest risk in the stretch (first one on ties)
  maxWind: number;
  maxRain: number;
  maxSnow: number;
  reasons: string[];
}

export function weatherStretches(checkpoints: Checkpoint[]): WeatherStretch[] {
  const stretches: WeatherStretch[] = [];
  let current: WeatherStretch | null = null;
  for (const cp of checkpoints) {
    if (cp.risk_level === null || cp.risk_level < 1) {
      current = null;
      continue;
    }
    if (!current) {
      current = {
        fromMile: cp.mile,
        toMile: cp.mile,
        fromEta: cp.eta,
        toEta: cp.eta,
        worst: cp,
        maxWind: 0,
        maxRain: 0,
        maxSnow: 0,
        reasons: [],
      };
      stretches.push(current);
    }
    current.toMile = cp.mile;
    current.toEta = cp.eta;
    if ((cp.risk_level ?? 0) > (current.worst.risk_level ?? 0)) current.worst = cp;
    current.maxWind = Math.max(current.maxWind, cp.wind_mph ?? 0);
    current.maxRain = Math.max(current.maxRain, cp.rain_in_hr ?? 0);
    current.maxSnow = Math.max(current.maxSnow, cp.snow_in_hr ?? 0);
    for (const reason of cp.reasons) if (!current.reasons.includes(reason)) current.reasons.push(reason);
  }
  return stretches;
}

interface Props {
  route: PlannedRoute;
  onFocus: (routeId: number, checkpointIndex: number) => void;
}

/** What the driver will meet on the selected route, in driving order. Each stretch is clickable. */
/** Memoised for the same reason as RouteList: it doesn't change with the forecast hour. */
export const RouteWeather = memo(function RouteWeather({ route, onFocus }: Props) {
  const stretches = weatherStretches(route.checkpoints);
  const unknown = route.summary.unknown_miles;

  return (
    <section aria-labelledby="route-weather-title" className="flex flex-col gap-2">
      <h2 id="route-weather-title" className="text-base font-bold">
        Weather on {route.label}
      </h2>

      {stretches.length === 0 ? (
        <p className="flex items-center gap-2 text-sm">
          <CircleCheckIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
          {unknown > 0 ? "No rough weather in the forecast window." : "Clear driving the whole way. No checkpoint is above Low risk."}
        </p>
      ) : (
        <ol className="flex flex-col">
          {stretches.map((stretch) => (
            <li key={stretch.fromMile} className="border-t first:border-t-0">
              <button
                type="button"
                onClick={() => onFocus(route.id, stretch.worst.index)}
                className="stretch grid w-full grid-cols-[auto_1fr] gap-x-3 py-2.5 text-left"
              >
                <RiskTag risk={stretch.worst.risk as RiskKey} />
                <span className="min-w-0">
                  <span className="block font-semibold">
                    {stretch.fromMile === stretch.toMile
                      ? `Around mile ${Math.round(stretch.fromMile)}`
                      : `Miles ${Math.round(stretch.fromMile)} to ${Math.round(stretch.toMile)}`}
                    <span className="font-normal text-muted-foreground">, {formatSpan(stretch.fromEta, stretch.toEta)}</span>
                  </span>
                  <span className="block text-sm text-muted-foreground">{describe(stretch)}</span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}

      {unknown > 0 && (
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <CloudOffIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          The last {Math.round(unknown)} miles are reached after the 16-day forecast ends, so they have no weather rating.
        </p>
      )}
    </section>
  );
});

function RiskTag({ risk }: { risk: RiskKey }) {
  return (
    <span
      className="risk-tag"
      style={{ "--risk-color": riskColor(risk), color: risk === "moderate" ? "var(--foreground)" : "#fff" } as CSSProperties}
    >
      {RISK_LABEL[risk]}
    </span>
  );
}

function formatSpan(fromIso: string, toIso: string): string {
  const from = formatTime(fromIso);
  return fromIso === toIso ? from : `${from} to ${formatTime(toIso)}`;
}

/** "Wind up to 41 mph, snow 1.2 in/hr" — only the parts that are actually notable. */
function describe(stretch: WeatherStretch): string {
  const parts: string[] = [];
  if (stretch.maxWind >= 25) parts.push(`wind up to ${Math.round(stretch.maxWind)} mph`);
  if (stretch.maxRain >= 0.1) parts.push(`rain ${stretch.maxRain.toFixed(2)} in/hr`);
  if (stretch.maxSnow >= 0.5) parts.push(`snow ${stretch.maxSnow.toFixed(1)} in/hr`);
  const text = parts.length ? parts.join(", ") : stretch.reasons.join("; ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
