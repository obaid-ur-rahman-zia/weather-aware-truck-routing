import { CircleAlertIcon, PencilIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { ApiError, fetchHeatmap, planTrip, warmUpServer } from "./api";
import { ForecastBar } from "./components/ForecastBar";
import { MapView } from "./components/MapView";
import { RecommendationSign } from "./components/RecommendationSign";
import { RouteList } from "./components/RouteList";
import { RouteWeather } from "./components/RouteWeather";
import { TripForm } from "./components/TripForm";
import { draftToRequest, EXAMPLE_TRIPS, newDraft, type TripDraft } from "./draft";
import { floorToHourIso, formatDateTime, timeZoneName } from "./format";
import type { HeatMetric } from "./risk";
import type { HeatmapData, TripPlan, TripRequest } from "./types";

type HeatStatus = "loading" | "ready" | "error";
type Focus = { routeId: number; index: number; nonce: number };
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

  const [trip, setTrip] = useState<TripRequest | null>(null);
  const [heatmap, setHeatmap] = useState<HeatmapData | null>(null);
  const [heatStatus, setHeatStatus] = useState<HeatStatus>("loading");
  const [hour, setHour] = useState(0);
  const [metric, setMetric] = useState<HeatMetric>("risk");
  const [playing, setPlaying] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const mapAreaRef = useRef<HTMLElement>(null);

  // On narrow screens the results sit below the form; scroll them into view when a plan arrives.
  useEffect(() => {
    if (plan && isNarrow()) resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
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
    } finally {
      window.clearTimeout(slowTimer);
      if (abortRef.current === controller) setPlanning(false);
    }
  }

  function tryExample(example: TripDraft) {
    setDraft(example);
    void runPlan(example);
  }

  function focusCheckpoint(routeId: number, index: number) {
    setSelectedId(routeId);
    setFocus({ routeId, index, nonce: Date.now() });
    if (isNarrow()) mapAreaRef.current?.scrollIntoView({ behavior: "smooth" });
  }

  const retryHeatmap = () => {
    if (trip) void loadHeatmap(trip, (abortRef.current ??= new AbortController()).signal);
  };

  const selectedRoute = plan?.routes.find((route) => route.id === selectedId) ?? null;
  // Hour 0 of the slider: the departure hour (the heatmap response states it; until it arrives, derive it).
  const forecastStart = heatmap?.start ?? (plan ? floorToHourIso(plan.request.departure_time) : null);

  return (
    <div className="app">
      <aside className="panel flex flex-col gap-5">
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
          <TripSummary plan={plan} onEdit={() => setEditing(true)} />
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

        {plan && (
          <div ref={resultsRef} className="flex scroll-mt-4 flex-col gap-4">
            <RecommendationSign plan={plan} />
            <RouteList routes={plan.routes} selectedId={selectedId} onSelect={setSelectedId} />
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

      <main ref={mapAreaRef} className="map-area">
        <MapView
          plan={plan}
          heatmap={heatmap}
          selectedId={selectedId}
          onSelect={setSelectedId}
          forecastStart={forecastStart}
          hour={hour}
          metric={metric}
          focus={focus}
        />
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
