import { CircleAlertIcon, RouteIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { ApiError, fetchHeatmap, planTrip, warmUpServer } from "./api";
import { ForecastBar } from "./components/ForecastBar";
import { MapView } from "./components/MapView";
import { RecommendationSign } from "./components/RecommendationSign";
import { RouteList } from "./components/RouteList";
import { TripForm } from "./components/TripForm";
import { floorToHourIso, timeZoneName } from "./format";
import type { HeatMetric } from "./risk";
import type { HeatmapData, TripPlan, TripRequest } from "./types";

type HeatStatus = "loading" | "ready" | "error";
const SLOW_REQUEST_MS = 8000;

export default function App() {
  const [plan, setPlan] = useState<TripPlan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const [selectedId, setSelectedId] = useState(0);

  const [trip, setTrip] = useState<TripRequest | null>(null);
  const [heatmap, setHeatmap] = useState<HeatmapData | null>(null);
  const [heatStatus, setHeatStatus] = useState<HeatStatus>("loading");
  const [hour, setHour] = useState(0);
  const [metric, setMetric] = useState<HeatMetric>("risk");
  const [playing, setPlaying] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const resultsRef = useRef<HTMLDivElement>(null);

  // On narrow screens the results sit below the form; scroll them into view when a plan arrives.
  useEffect(() => {
    if (plan && window.matchMedia("(max-width: 800px)").matches) {
      resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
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

  async function handleSubmit(request: TripRequest) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setPlanning(true);
    setError(null);
    setSlow(false);
    setPlaying(false);
    const slowTimer = window.setTimeout(() => setSlow(true), SLOW_REQUEST_MS);
    try {
      const result = await planTrip(request, controller.signal);
      setPlan(result);
      setSelectedId(result.recommendation.route_id);
      setTrip(request);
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
    } finally {
      window.clearTimeout(slowTimer);
      if (abortRef.current === controller) setPlanning(false);
    }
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
          <h1 className="text-2xl leading-tight font-extrabold tracking-tight">Weather-aware truck routing</h1>
          <p className="mt-1.5 max-w-[34ch] text-muted-foreground">
            Compare routes by the weather you’ll meet at each point, at the time you’ll get there.
          </p>
        </header>

        <TripForm busy={planning} onSubmit={handleSubmit} />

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

        {plan && (
          <div ref={resultsRef} className="flex scroll-mt-4 flex-col gap-3">
            {/* The geocoder always returns its best guess; showing it lets the driver catch a wrong match. */}
            <p className="text-sm text-muted-foreground">
              From <strong className="text-foreground">{plan.origin.label}</strong> to{" "}
              <strong className="text-foreground">{plan.destination.label}</strong>
            </p>
            <RecommendationSign plan={plan} />
            <RouteList routes={plan.routes} selectedId={selectedId} onSelect={setSelectedId} />
            <p className="text-sm text-muted-foreground">
              Times are shown in {timeZoneName()}. Each dot on the map is a checkpoint every {plan.request.interval_miles} miles,
              rated with the forecast for the hour the truck reaches it. Click one for details.
            </p>
          </div>
        )}

        {!plan && !planning && !error && (
          <Empty className="border border-dashed bg-background">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <RouteIcon />
              </EmptyMedia>
              <EmptyTitle>No trip planned yet</EmptyTitle>
              <EmptyDescription>
                Plan a trip to see three truck routes, the weather risk along each one, and which route to take.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </aside>

      <main className="map-area">
        <MapView
          plan={plan}
          heatmap={heatmap}
          selectedId={selectedId}
          onSelect={setSelectedId}
          forecastStart={forecastStart}
          hour={hour}
          metric={metric}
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
