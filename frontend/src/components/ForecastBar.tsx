import { PauseIcon, PlayIcon } from "lucide-react";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatDateTime } from "../format";
import { HEAT_METRICS, type HeatMetric, RISK_COLOR, RISK_KEYS, RISK_LABEL } from "../risk";
import type { PlannedRoute } from "../types";

// Matches the faint green wash the heatmap paints over calm areas.
const CALM_SWATCH = "rgba(58,157,93,0.3)";
const PLAY_STEP_MS = 600;
const TICKS = [0, 12, 24, 36, 48];

const LEGEND_STOPS: Record<HeatMetric, string[]> = {
  risk: RISK_KEYS.map((key) => RISK_LABEL[key]),
  wind: ["< 25", "25", "35", "45", "55+ mph"],
  rain: ["< 0.10", "0.10", "0.25", "0.50", "> 1.00 in/hr"],
  snow: ["< 0.5", "0.5", "1.0", "2.0", "> 3.0 in/hr"],
};

interface Props {
  startIso: string;
  hours: number; // number of hourly steps, e.g. 49 for 0–48 h
  hour: number;
  onHourChange: (hour: number) => void;
  playing: boolean;
  onPlayingChange: (playing: boolean) => void;
  metric: HeatMetric;
  onMetricChange: (metric: HeatMetric) => void;
  selectedRoute: PlannedRoute | null;
  status: "loading" | "ready" | "error";
  onRetry: () => void;
}

export function ForecastBar(props: Props) {
  const { startIso, hours, hour, onHourChange, playing, onPlayingChange, metric, onMetricChange, selectedRoute, status } = props;
  const maxHour = hours - 1;
  const start = Date.parse(startIso);
  const current = start + hour * 3_600_000;
  const ready = status === "ready";

  // Advance one hour per step while playing; loop back to the start at the end.
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => onHourChange(hour >= maxHour ? 0 : hour + 1), PLAY_STEP_MS);
    return () => window.clearInterval(timer);
  }, [playing, hour, maxHour, onHourChange]);

  // Band on the track for when the selected route's truck is on the road.
  const tripWindow = selectedRoute ? windowPercent(selectedRoute, start, maxHour) : null;

  return (
    <section className="forecast-bar" aria-label="Weather forecast along the corridor">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="icon-lg"
          className="rounded-full"
          onClick={() => onPlayingChange(!playing)}
          aria-label={playing ? "Pause forecast animation" : "Play forecast animation"}
          disabled={!ready}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
        </Button>
        <div className="grid min-w-44 leading-tight">
          <strong>{formatDateTime(current)}</strong>
          <span className="text-sm text-muted-foreground">{hour === 0 ? "Departure hour" : `Departure +${hour} h`}</span>
        </div>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          spacing={0}
          value={metric}
          onValueChange={(value) => value && onMetricChange(value as HeatMetric)}
          aria-label="Heatmap shows"
          className="ml-auto bg-background"
        >
          {HEAT_METRICS.map((option) => (
            <ToggleGroupItem key={option.key} value={option.key} className="px-3">
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      <div className="relative mt-3">
        {tripWindow && (
          <span
            className="pointer-events-none absolute top-1/2 h-3 -translate-y-1/2 rounded-full border border-primary/45 bg-primary/20"
            style={{ left: `${tripWindow.left}%`, width: `${tripWindow.width}%` }}
          />
        )}
        <Slider
          min={0}
          max={maxHour}
          step={1}
          value={[hour]}
          onValueChange={([value]) => {
            onPlayingChange(false);
            onHourChange(value);
          }}
          disabled={!ready}
          thumbProps={{ "aria-label": "Forecast hour", "aria-valuetext": formatDateTime(current) }}
          className="py-1.5"
        />
      </div>
      <div className="mt-1 flex justify-between text-xs text-muted-foreground" aria-hidden="true">
        {TICKS.map((tick) => (
          <span key={tick}>+{tick} h</span>
        ))}
      </div>

      <div className="mt-1.5 flex min-h-5 flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        {status === "loading" && <span className="text-muted-foreground">Loading corridor forecast…</span>}
        {status === "error" && (
          <span className="text-destructive">
            Corridor forecast unavailable.{" "}
            <Button variant="link" size="xs" className="h-auto px-0" onClick={props.onRetry}>
              Try again
            </Button>
          </span>
        )}
        {ready && (
          <div className="flex flex-wrap gap-x-3 gap-y-1" aria-label="Heatmap legend">
            {LEGEND_STOPS[metric].map((label, i) => (
              <span key={label} className="inline-flex items-center gap-1.5">
                <i className="size-3 rounded-sm border" style={{ background: i === 0 ? CALM_SWATCH : RISK_COLOR[RISK_KEYS[i]] }} />
                {label}
              </span>
            ))}
          </div>
        )}
        {selectedRoute && (
          <span className="forecast-bar__hint ml-auto text-muted-foreground">Band on the slider: {selectedRoute.label} on the road</span>
        )}
      </div>
    </section>
  );
}

function windowPercent(route: PlannedRoute, start: number, maxHour: number) {
  const toPercent = (time: number) => Math.min(Math.max(((time - start) / 3_600_000 / maxHour) * 100, 0), 100);
  const left = toPercent(Date.parse(route.departure));
  const right = toPercent(Date.parse(route.arrival));
  return right > left ? { left, width: right - left } : null;
}
