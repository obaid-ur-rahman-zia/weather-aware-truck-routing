import { useCallback, useEffect, useRef, useState } from "react";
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
      <aside className="panel">
        <header className="panel__header">
          <h1>Weather-aware truck routing</h1>
          <p>Compare routes by the weather you’ll meet at each point, at the time you’ll get there.</p>
        </header>

        <TripForm busy={planning} onSubmit={handleSubmit} />

        {planning && (
          <p className="status" role="status">
            {slow
              ? "Still working. The server may be waking up after a quiet spell, which can take up to a minute."
              : "Finding three routes and the forecast at every checkpoint…"}
          </p>
        )}
        {error && (
          <p className="status status--error" role="alert">
            {error}
          </p>
        )}

        {plan && (
          <div className="results">
            <RecommendationSign plan={plan} />
            <RouteList routes={plan.routes} selectedId={selectedId} onSelect={setSelectedId} />
            <p className="footnote">
              Times are shown in {timeZoneName()}. Each dot on the map is a checkpoint every {plan.request.interval_miles} miles,
              rated with the forecast for the hour the truck reaches it. Click one for details.
            </p>
          </div>
        )}

        {!plan && !planning && !error && (
          <p className="empty">
            Enter a trip to see three truck routes, the weather risk along each one, and which route to take.
          </p>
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
