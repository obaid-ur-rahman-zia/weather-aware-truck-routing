import { formatDuration, formatMiles, formatTime, routeLetter } from "../format";
import { RISK_LABEL, riskColor } from "../risk";
import type { PlannedRoute } from "../types";

interface Props {
  routes: PlannedRoute[];
  selectedId: number;
  onSelect: (id: number) => void;
}

export function RouteList({ routes, selectedId, onSelect }: Props) {
  const byRank = [...routes].sort((a, b) => a.rank - b.rank);
  return (
    <ol className="route-list" aria-label="Route options, best first">
      {byRank.map((route) => (
        <li key={route.id}>
          <button
            type="button"
            className={route.id === selectedId ? "route-row is-selected" : "route-row"}
            onClick={() => onSelect(route.id)}
            aria-pressed={route.id === selectedId}
          >
            <RouteRowContent route={route} />
          </button>
        </li>
      ))}
    </ol>
  );
}

function RouteRowContent({ route }: { route: PlannedRoute }) {
  const { summary } = route;
  const miles = summary.miles_by_level;
  return (
    <>
      <div className="route-row__head">
        <span className="shield">{routeLetter(route.label)}</span>
        <span className="route-row__name">{route.label}</span>
        {route.recommended && <span className="tag tag--good">Recommended</span>}
        {route.not_recommended && <span className="tag tag--bad">Not recommended</span>}
        <span className="route-row__time">{formatDuration(route.duration_hours)}</span>
      </div>

      <RiskRibbon route={route} />

      <dl className="route-row__stats">
        <div>
          <dt>Distance</dt>
          <dd>{formatMiles(route.distance_miles)}</dd>
        </div>
        <div>
          <dt>Arrive</dt>
          <dd>{formatTime(route.arrival)}</dd>
        </div>
        <div>
          <dt>Severe</dt>
          <dd>{Math.round(miles.severe)} mi</dd>
        </div>
        <div>
          <dt>High</dt>
          <dd>{Math.round(miles.high)} mi</dd>
        </div>
        <div>
          <dt>Avg risk</dt>
          <dd>{summary.average_risk === null ? "–" : summary.average_risk.toFixed(2)}</dd>
        </div>
      </dl>

      {miles.no_travel > 0 && (
        <p className="route-row__note route-row__note--bad">{Math.round(miles.no_travel)} mi of No Travel conditions</p>
      )}
      {summary.unknown_miles > 0 && (
        <p className="route-row__note">{Math.round(summary.unknown_miles)} mi beyond the 16-day forecast (not scored)</p>
      )}
    </>
  );
}

/** Risk along the route, left = origin, right = destination; widths are miles covered. */
export function RiskRibbon({ route }: { route: PlannedRoute }) {
  const title = route.summary.worst_level ? `Worst: ${RISK_LABEL[route.summary.worst_level]}` : "No forecast";
  return (
    <div className="ribbon" role="img" aria-label={`Risk along ${route.label}. ${title}`}>
      {route.checkpoints.map((checkpoint) => (
        <span
          key={checkpoint.index}
          style={{ flexGrow: checkpoint.covered_miles, background: riskColor(checkpoint.risk) }}
        />
      ))}
    </div>
  );
}
