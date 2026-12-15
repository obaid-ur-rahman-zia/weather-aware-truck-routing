import { formatDuration, formatMiles, routeLetter } from "../format";
import type { TripPlan } from "../types";
import { Shield } from "./Shield";

/** The recommendation, styled as a green highway guide sign (yellow warning sign if no route is safe). */
export function RecommendationSign({ plan }: { plan: TripPlan }) {
  const { recommendation } = plan;
  const route = plan.routes[recommendation.route_id];

  if (recommendation.all_routes_no_travel) {
    return (
      <section className="sign sign--warning" aria-live="polite">
        <p className="sign__title">No safe route at this departure time</p>
        <p className="sign__reason">{recommendation.reason}</p>
      </section>
    );
  }

  return (
    <section className="sign" aria-live="polite">
      <div className="flex items-center gap-2.5">
        <Shield letter={routeLetter(route.label)} onSign />
        <p className="sign__title">Take {route.label}</p>
      </div>
      <p className="sign__facts">
        {formatMiles(route.distance_miles)}, {formatDuration(route.duration_hours)}
      </p>
      <p className="sign__reason">{recommendation.reason}</p>
    </section>
  );
}
