import { memo } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { formatDateTime, formatDuration, formatMiles, formatTime, routeLetter } from "../format";
import { RISK_LABEL, riskColor } from "../risk";
import type { PlannedRoute } from "../types";
import type { CheckpointRef } from "./MapView";
import { Shield } from "./Shield";

interface Props {
  routes: PlannedRoute[];
  selectedId: number;
  onSelect: (id: number) => void;
  hovered: CheckpointRef | null;
  onHover: (checkpoint: CheckpointRef | null) => void;
}

/** Memoised: the forecast slider re-renders the app every hour step, and this list doesn't depend on the hour. */
export const RouteList = memo(function RouteList({ routes, selectedId, onSelect, hovered, onHover }: Props) {
  const byRank = [...routes].sort((a, b) => a.rank - b.rank);
  return (
    <ol className="flex flex-col gap-2" aria-label="Route options, best first">
      {byRank.map((route) => {
        const selected = route.id === selectedId;
        return (
          <li key={route.id}>
            <button
              type="button"
              onClick={() => onSelect(route.id)}
              aria-pressed={selected}
              className={cn(
                "w-full rounded-lg border bg-card px-3.5 py-3 text-left transition-colors",
                "hover:border-muted-foreground/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                selected && "border-foreground shadow-[inset_0_0_0_1px_var(--foreground)] hover:border-foreground",
              )}
            >
              <RouteRowContent route={route} hoveredIndex={hovered?.routeId === route.id ? hovered.index : null} onHover={onHover} />
            </button>
          </li>
        );
      })}
    </ol>
  );
});

interface RowProps {
  route: PlannedRoute;
  hoveredIndex: number | null;
  onHover: (checkpoint: CheckpointRef | null) => void;
}

function RouteRowContent({ route, hoveredIndex, onHover }: RowProps) {
  const { summary } = route;
  const miles = summary.miles_by_level;
  const stats = [
    ["Distance", formatMiles(route.distance_miles)],
    ["Arrive", formatTime(route.arrival)],
    ["Severe", `${Math.round(miles.severe)} mi`],
    ["High", `${Math.round(miles.high)} mi`],
    ["Avg risk", summary.average_risk === null ? "–" : summary.average_risk.toFixed(2)],
  ];

  return (
    <>
      <div className="flex items-center gap-2">
        <Shield letter={routeLetter(route.label)} />
        <span className="font-bold">{route.label}</span>
        {route.recommended && <Badge>Recommended</Badge>}
        {route.not_recommended && <Badge variant="destructive">Not recommended</Badge>}
        <span className="ml-auto font-bold">{formatDuration(route.duration_hours)}</span>
      </div>

      <RiskRibbon route={route} hoveredIndex={hoveredIndex} onHover={onHover} />

      <dl className="flex justify-between gap-2">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-sm font-bold whitespace-nowrap">{value}</dd>
          </div>
        ))}
      </dl>

      {miles.no_travel > 0 && (
        <p className="mt-2 text-sm font-bold text-destructive">{Math.round(miles.no_travel)} mi of No Travel conditions</p>
      )}
      {summary.unknown_miles > 0 && (
        <p className="mt-2 text-sm text-muted-foreground">
          {Math.round(summary.unknown_miles)} mi beyond the 16-day forecast (no weather data)
        </p>
      )}
    </>
  );
}

/**
 * Risk along the route, left = origin, right = destination; widths are miles covered. Pointing at a
 * piece rings that checkpoint on the map (and the map does the same back).
 */
function RiskRibbon({ route, hoveredIndex, onHover }: RowProps) {
  const title = route.summary.worst_level ? `Worst: ${RISK_LABEL[route.summary.worst_level]}` : "No forecast";
  return (
    <div
      className="my-2.5 flex h-2.5 gap-px overflow-hidden rounded-full"
      role="img"
      aria-label={`Risk along ${route.label}. ${title}`}
      onMouseLeave={() => onHover(null)}
    >
      {route.checkpoints.map((checkpoint) => (
        <span
          key={checkpoint.index}
          className="min-w-px transition-opacity duration-150"
          title={`Mile ${Math.round(checkpoint.mile)}, ${formatDateTime(checkpoint.eta)}: ${checkpoint.risk ? RISK_LABEL[checkpoint.risk] : "no forecast"}`}
          onMouseEnter={() => onHover({ routeId: route.id, index: checkpoint.index })}
          style={{
            flexGrow: checkpoint.covered_miles,
            background: riskColor(checkpoint.risk),
            opacity: hoveredIndex === null || hoveredIndex === checkpoint.index ? 1 : 0.35,
          }}
        />
      ))}
    </div>
  );
}
