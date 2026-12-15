import { CircleAlertIcon, PencilIcon } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ApiError, fetchHeatmap, planTrip, warmUpServer } from "./api";
import { ForecastBar } from "./components/ForecastBar";
import { MapErrorBoundary } from "./components/MapErrorBoundary";
import type { CheckpointRef } from "./components/MapView";
import { RecommendationSign } from "./components/RecommendationSign";
import { RouteList } from "./components/RouteList";
import { RouteWeather } from "./components/RouteWeather";
import { TripForm } from "./components/TripForm";
import { draftToRequest, EXAMPLE_TRIPS, newDraft, type TripDraft } from "./draft";
import { floorToHourIso, formatDateTime, timeZoneName } from "./format";
import type { HeatMetric } from "./risk";
import type { HeatmapData, TripPlan, TripRequest } from "./types";

// MapLibre is most of the JavaScript; loading it separately lets the form render first.
const MapView = lazy(() => import("./components/MapView").then((module) => ({ default: module.MapView })));

type HeatStatus = "loading" | "ready" | "error";
type Focus = CheckpointRef & { nonce: number };
/** On phones the panel is a sheet over the map: pulled up to work in it, or lowered to a peek. */
type Sheet = "full" | "peek";
const SLOW_REQUEST_MS = 8000;
const isNarrow = () => window.matchMedia("(max-width: 800px)").matches;

export default function App() {
  const [draft, setDraft] = useState<TripDraft>(() => newDraft());
  const [editing, setEditing] = useState(true);

  const [plan, setPlan] = useState<TripPlan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const [selectedId, setSelectedId] = useState(0);
  const [focus, setFocus] = useState<Focus | null>(null);
  const [hovered, setHoveredState] = useState<CheckpointRef | null>(null);
  const [sheet, setSheet] = useState<Sheet>("full");

  const [trip, setTrip] = useState<TripRequest | null>(null);
  const [heatmap, setHeatmap] = useState<HeatmapData | null>(null);
  const [heatStatus, setHeatStatus] = useState<HeatStatus>("loading");
  const [hour, setHour] = useState(0);
  const [metric, setMetric] = useState<HeatMetric>("risk");
  const [playing, setPlaying] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const panelRef = useRef<HTMLElement>(null);

  // The map reports the hovered checkpoint on every mouse move; only re-render when it changes.
  const setHovered = useCallback((next: CheckpointRef | null) => {
    setHoveredState((prev) => (prev?.routeId === next?.routeId && prev?.index === next?.index ? prev : next));
  }, []);

  // A new plan starts at the top of the panel; on phones the sheet lowers so the routes show.
  useEffect(() => {
    if (!plan) return;
    panelRef.current?.scrollTo({ top: 0 });
    setSheet("peek");
  }, [plan]);

  useEffect(warmUpServer, []);

  const loadHeatmap = useCallback(async (request: TripRequest, signal: AbortSignal) => {
    setHeatStatus("loading");
    try {
      setHeatmap(await fetchHeatmap(request, signal));
      setHeatStatus("ready");
    } catch (err) {
      if ((err as Error).name !== "AbortError") setHeatStatus("error");
    }
  }, []);

  async function runPlan(next: TripDraft) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const request = draftToRequest(next);

    setPlanning(true);
    setError(null);
    setSlow(false);
    setPlaying(false);
    const slowTimer = window.setTimeout(() => setSlow(true), SLOW_REQUEST_MS);
    try {
      const result = await planTrip(request, controller.signal);
      setPlan(result);
      setSelectedId(result.recommendation.route_id);
      setFocus(null);
      setHovered(null);
      setTrip(request);
      setEditing(false);
      setHeatmap(null);
      setHour(0);
      // Sequential on purpose: the heatmap reuses the routes the plan request just cached.
      void loadHeatmap(request, controller.signal);
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      // Starting this request aborted the previous trip's heatmap; the old plan stays on screen, so
      // offer a retry instead of leaving its slider stuck on "Loading".
      setHeatStatus((status) => (status === "loading" ? "error" : status));
      setError(err instanceof ApiError ? err.message : "Something went wrong while planning. Please try again.");
      setEditing(true); // reopen the form so the input that caused it can be fixed
      setSheet("full");
    } finally {
      window.clearTimeout(slowTimer);
      if (abortRef.current === controller) setPlanning(false);
    }
  }

  function tryExample(example: TripDraft) {
    setDraft(example);
    void runPlan(example);
  }

  // Stable identity so the memoised weather list doesn't re-render on every forecast hour.
  const focusCheckpoint = useCallback((routeId: number, index: number) => {
    setSelectedId(routeId);
    setFocus({ routeId, index, nonce: Date.now() });
    if (isNarrow()) setSheet("peek");
  }, []);

  function editTrip() {
    setEditing(true);
    setSheet("full");
  }

  const retryHeatmap = () => {
    if (trip) void loadHeatmap(trip, (abortRef.current ??= new AbortController()).signal);
  };

  const selectedRoute = plan?.routes.find((route) => route.id === selectedId) ?? null;
  // Hour 0 of the slider: the departure hour (the heatmap response states it; until it arrives, derive it).
  const forecastStart = heatmap?.start ?? (plan ? floorToHourIso(plan.request.departure_time) : null);

  return (
    <div className="app">
      <aside ref={panelRef} className="panel flex flex-col gap-5" data-sheet={sheet}>
        <SheetHandle sheet={sheet} onChange={setSheet} />
        <header>
          <h1 className="text-xl leading-tight font-extrabold tracking-tight">Weather-aware truck routing</h1>
          <p className="mt-1 text-sm text-muted-foreground">Three truck routes, rated for the weather at the hour you reach each mile.</p>
        </header>

        {editing || !plan ? (
          <TripForm
            draft={draft}
            onChange={setDraft}
            onSubmit={() => void runPlan(draft)}
            onCancel={plan && !planning ? () => setEditing(false) : undefined}
            busy={planning}
          />
        ) : (
          <TripSummary plan={plan} onEdit={editTrip} />
        )}

        {planning && (
          <Alert role="status">
            <Spinner />
            <AlertDescription className="text-foreground">
              {slow
                ? "Still working. The server may be waking up after a quiet spell, which can take up to a minute."
                : "Finding three routes and the forecast at every checkpoint…"}
            </AlertDescription>
          </Alert>
        )}
        {error && (
          <Alert variant="destructive">
            <CircleAlertIcon />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {!plan && !planning && (
          <section aria-labelledby="examples-title" className="flex flex-col gap-2">
            <h2 id="examples-title" className="text-base font-bold">
              Or try a sample trip
            </h2>
            <ul className="flex flex-col gap-2">
              {EXAMPLE_TRIPS.map((example) => (
                <li key={example.title}>
                  <button type="button" className="example" onClick={() => tryExample(example.draft())}>
                    <span className="font-semibold">{example.title}</span>
                    <span className="text-sm text-muted-foreground">{example.note}</span>
                  </button>
                </li>
              ))}
            </ul>
            <p className="text-sm text-muted-foreground">Sample trips leave at the next quarter hour.</p>
          </section>
        )}

        {planning && <ResultsSkeleton />}

        {plan && !planning && (
          <div className="flex flex-col gap-4">
            <RecommendationSign plan={plan} />
            <RouteList routes={plan.routes} selectedId={selectedId} onSelect={setSelectedId} hovered={hovered} onHover={setHovered} />
            {selectedRoute && (
              <>
                <Separator />
                <RouteWeather route={selectedRoute} onFocus={focusCheckpoint} />
              </>
            )}
            <p className="text-sm text-muted-foreground">
              Times are in {timeZoneName()}. Dots on the map are checkpoints every {plan.request.interval_miles} miles. Click
              one for its forecast.
            </p>
          </div>
        )}
      </aside>

      <main className="map-area">
        <MapErrorBoundary>
          <Suspense fallback={<div className="map" aria-busy="true" />}>
            <MapView
              plan={plan}
              heatmap={heatmap}
              selectedId={selectedId}
              onSelect={setSelectedId}
              forecastStart={forecastStart}
              hour={hour}
              metric={metric}
              focus={focus}
              hovered={hovered}
              onHover={setHovered}
            />
          </Suspense>
        </MapErrorBoundary>
        {planning && (
          <p className="map-status" role="status">
            <Spinner />
            Planning routes
          </p>
        )}
        {plan && forecastStart && (
          <ForecastBar
            startIso={forecastStart}
            hours={heatmap?.hours ?? 49}
            hour={hour}
            onHourChange={setHour}
            playing={playing}
            onPlayingChange={setPlaying}
            metric={metric}
            onMetricChange={setMetric}
            selectedRoute={selectedRoute}
            status={heatStatus}
            onRetry={retryHeatmap}
          />
        )}
      </main>
    </div>
  );
}

/** Stand-ins for the recommendation and the three route cards while a plan is on its way. */
function ResultsSkeleton() {
  return (
    <div className="flex flex-col gap-2" aria-hidden="true">
      <Skeleton className="h-28" />
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-[6.5rem]" />
      ))}
    </div>
  );
}

/**
 * Grab bar at the top of the phone sheet. Tap to toggle, or drag up/down. Hidden on wide screens,
 * where the panel is a fixed column.
 */
function SheetHandle({ sheet, onChange }: { sheet: Sheet; onChange: (sheet: Sheet) => void }) {
  const startY = useRef<number | null>(null);
  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    startY.current = event.clientY;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    if (startY.current === null) return;
    const moved = event.clientY - startY.current;
    startY.current = null;
    if (Math.abs(moved) < 8) onChange(sheet === "full" ? "peek" : "full");
    else onChange(moved < 0 ? "full" : "peek");
  };
  return (
    <button
      type="button"
      className="sheet-handle"
      aria-label={sheet === "full" ? "Lower the panel to see the map" : "Raise the panel"}
      aria-expanded={sheet === "full"}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      // Keyboard and screen-reader activation arrive as a click with no pointer movement.
      onClick={(event) => event.detail === 0 && onChange(sheet === "full" ? "peek" : "full")}
    >
      <span />
    </button>
  );
}

/** The planned trip, collapsed. The geocoder always returns its best guess, so the resolved names are shown in full. */
function TripSummary({ plan, onEdit }: { plan: TripPlan; onEdit: () => void }) {
  const { request } = plan;
  return (
    <section aria-label="Planned trip" className="trip-summary">
      <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <span className="route-rail row-span-2" aria-hidden="true" />
        <p className="truncate font-semibold" title={plan.origin.label}>
          {plan.origin.label}
        </p>
        <p className="truncate font-semibold" title={plan.destination.label}>
          {plan.destination.label}
        </p>
      </div>
      <p className="text-sm text-muted-foreground">
        Leaves {formatDateTime(request.departure_time)} with {request.load_weight_lb.toLocaleString()} lb, weather checked every{" "}
        {request.interval_miles} miles.
      </p>
      <Button variant="outline" onClick={onEdit} className="self-start">
        <PencilIcon data-icon="inline-start" />
        Change trip
      </Button>
    </section>
  );
}
