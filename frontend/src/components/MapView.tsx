import maplibregl, { type ExpressionSpecification, type GeoJSONSource } from "maplibre-gl";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatDateTime, formatDuration, formatMiles, routeLetter } from "../format";
import { cumulativeMiles, mileAtTime, pointAtMile, sliceLine, splitByCheckpointRisk, type RiskSegment } from "../geo";
import { buildHeatFeatures, radiusExpression, weightKey } from "../heat";
import { RISK_LABEL, riskColor, type HeatMetric } from "../risk";
import type { Checkpoint, HeatmapData, LngLat, PlannedRoute, RiskKey, TripPlan } from "../types";

const STYLE_URL = "https://tiles.openfreemap.org/styles/positron";
const SIGN_GREEN = "#0B5D3B";
const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

// The map opens on the whole globe and settles over the continental US.
const GLOBE_VIEW = { center: [-62, 26] as LngLat, zoom: 1.15 };
const US_VIEW = { center: [-98.5, 39.5] as LngLat, zoom: 3.3 };
// A thin pale-blue atmosphere that fades out once the globe is zoomed in far enough to look flat.
const SKY: maplibregl.SkySpecification = {
  "sky-color": "#bcd6e6",
  "horizon-color": "#e6eff3",
  "fog-color": "#f4f7f6",
  "sky-horizon-blend": 0.6,
  "horizon-fog-blend": 0.6,
  "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 4, 0.8, 7, 0],
};
const ROUTE_DRAW_MS = 1900;
// Hour changes cross-fade the heatmap and glide the trucks over about one play step, so playing
// the forecast reads as continuous motion rather than a slideshow.
const HOUR_CHANGE_MS = 550;
const HEAT_OPACITY = 0.8;
const HEAT_LAYERS = ["heat-0", "heat-1"] as const;

const prefersMotion = () => !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

interface Props {
  plan: TripPlan | null;
  heatmap: HeatmapData | null;
  selectedId: number;
  onSelect: (id: number) => void;
  forecastStart: string | null; // ISO time of slider hour 0
  hour: number;
  metric: HeatMetric;
  /** Fly to a checkpoint and open its popup; `nonce` lets the same checkpoint be focused twice. */
  focus: { routeId: number; index: number; nonce: number } | null;
  /** Checkpoint under the pointer, here or in the route list; both sides highlight it. */
  hovered: CheckpointRef | null;
  onHover: (checkpoint: CheckpointRef | null) => void;
}

export interface CheckpointRef {
  routeId: number;
  index: number;
}

export function MapView({ plan, heatmap, selectedId, onSelect, forecastStart, hour, metric, focus, hovered, onHover }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const [ready, setReady] = useState(false);
  const hoverTipRef = useRef<maplibregl.Popup | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onHoverRef = useRef(onHover);
  onHoverRef.current = onHover;
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;

  // --- Create the map once --------------------------------------------------------------------
  useEffect(() => {
    const map = new maplibregl.Map({
      container: containerRef.current!,
      style: STYLE_URL,
      ...(prefersMotion() ? GLOBE_VIEW : US_VIEW),
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.addControl(new maplibregl.GlobeControl(), "top-right");
    // Route labels would pile up on top of each other when the whole globe is in view.
    const markFar = () => containerRef.current?.classList.toggle("is-far", map.getZoom() < 3);
    map.on("zoom", markFar);
    markFar();
    map.on("style.load", () => {
      map.setProjection({ type: "globe" });
      map.setSky(SKY);
    });
    map.on("load", () => {
      addLayers(map);
      popupRef.current = bindInteractions(map, (id) => onSelectRef.current(id), (cp) => onHoverRef.current(cp));
      hoverTipRef.current = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10, className: "hover-tip" });
      setReady(true);
      // One opening move: the globe turns and the camera comes down over the US. A trip planned
      // before it finishes takes over the camera, which is fine.
      if (prefersMotion()) map.flyTo({ ...US_VIEW, duration: 2800, curve: 1.2, essential: true });
    });
    mapRef.current = map;
    return () => map.remove();
  }, []);

  // Per-route cumulative miles, reused for labels and truck positions.
  const routeMiles = useMemo(
    () => plan?.routes.map((route) => cumulativeMiles(route.geometry.coordinates, route.distance_miles)) ?? [],
    [plan],
  );

  // Per-route risk-coloured pieces, each with its mile range so the draw-in can cut through them.
  const routeSegments = useMemo(
    () => plan?.routes.map((route) => splitByCheckpointRisk(route.geometry.coordinates, route.distance_miles, route.checkpoints)) ?? [],
    [plan],
  );

  // --- New plan: fly there, draw the routes in from the origin, then show checkpoints/labels ---
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    popupRef.current?.remove(); // its weather belongs to the previous plan
    source(map, "checkpoints").setData(EMPTY);
    if (!plan) {
      source(map, "routes").setData(EMPTY);
      source(map, "route-risk").setData(EMPTY);
      return;
    }
    const motion = prefersMotion();

    const markers = [
      withAriaLabel(endpointMarker("Start", plan.origin.label, [plan.origin.lng, plan.origin.lat]).addTo(map), `Start: ${plan.origin.label}`),
      withAriaLabel(endpointMarker("End", plan.destination.label, [plan.destination.lng, plan.destination.lat]).addTo(map), `End: ${plan.destination.label}`),
    ];

    const bounds = new maplibregl.LngLatBounds();
    plan.routes.forEach((route) => bounds.extend(route.bbox));
    const camera = map.cameraForBounds(bounds, { padding: routePadding() });
    if (camera) map.flyTo({ ...camera, duration: motion ? 2200 : 0, curve: 1.5, essential: true });

    const drawAt = (progress: number) => {
      source(map, "routes").setData(routeLines(plan.routes, routeMiles, progress));
      source(map, "route-risk").setData(riskLines(plan.routes, routeMiles, routeSegments, progress));
    };
    const finish = () => {
      source(map, "checkpoints").setData(checkpointPoints(plan.routes));
      plan.routes.forEach((route, i) => {
        const position = pointAtMile(route.geometry.coordinates, routeMiles[i], route.distance_miles * LABEL_POSITION[i % 3]);
        const marker = routeLabelMarker(route, position, () => onSelectRef.current(route.id));
        marker.getElement().classList.toggle("is-selected", route.id === selectedRef.current);
        markers.push(withAriaLabel(marker.addTo(map), `Select ${route.label}`));
      });
    };
    // The lines start drawing a moment after the camera sets off, so they grow in as it lands.
    const stop = animate(motion ? ROUTE_DRAW_MS : 0, motion ? 450 : 0, drawAt, finish);
    return () => {
      stop();
      markers.forEach((marker) => marker.remove());
    };
  }, [plan, ready, routeMiles, routeSegments]);

  // --- Selected route: emphasise it via paint properties (no data upload) ----------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const isSelected: ExpressionSpecification = ["==", ["get", "routeId"], selectedId];
    map.setPaintProperty("route-casing", "line-width", ["case", isSelected, 11, 6]);
    map.setPaintProperty("route-casing", "line-color", ["case", isSelected, "#17241D", "#FFFFFF"]);
    map.setPaintProperty("route-risk", "line-width", ["case", isSelected, 6, 3]);
    map.setPaintProperty("route-risk", "line-opacity", ["case", isSelected, 1, 0.55]);
    // Dots shrink when zoomed out so a long trip at a 10-mile interval doesn't turn into a solid bead line.
    map.setPaintProperty("checkpoints", "circle-radius", [
      "interpolate", ["linear"], ["zoom"],
      4, ["case", isSelected, 3, 2],
      8, ["case", isSelected, 5.5, 3.5],
    ]);
    map.setPaintProperty("checkpoints", "circle-opacity", ["case", isSelected, 1, 0.55]);
    map.setPaintProperty("checkpoints", "circle-stroke-opacity", ["case", isSelected, 1, 0.55]);
    for (const layer of ["route-casing", "route-risk"]) map.setLayoutProperty(layer, "line-sort-key", ["case", isSelected, 1, 0]);
    map.setLayoutProperty("checkpoints", "circle-sort-key", ["case", isSelected, 1, 0]);
    containerRef.current?.querySelectorAll<HTMLElement>(".route-label").forEach((el) => {
      el.classList.toggle("is-selected", el.dataset.routeId === String(selectedId));
    });
  }, [selectedId, ready, plan]);

  // --- Heatmap data: uploaded once per response ------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    source(map, "heat").setData(heatmap ? buildHeatFeatures(heatmap) : EMPTY);
    if (heatmap && heatmap.points.length) {
      const latitude = heatmap.points.reduce((sum, p) => sum + p[1], 0) / heatmap.points.length;
      for (const layer of HEAT_LAYERS) map.setPaintProperty(layer, "heatmap-radius", radiusExpression(heatmap.spacing_km, latitude));
    }
  }, [heatmap, ready]);

  // --- Slider / metric: cross-fade to the new hour --------------------------------------------
  // Two heatmap layers read the same data. The hidden one switches to the new hour's property,
  // then the two swap opacity. Opacity is a plain uniform that MapLibre transitions on the GPU,
  // so a step costs one paint-property change and no data upload.
  const frontHeat = useRef(0);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const back = 1 - frontHeat.current;
    map.setPaintProperty(HEAT_LAYERS[back], "heatmap-weight", ["coalesce", ["get", weightKey(metric, hour)], 0]);
    map.setPaintProperty(HEAT_LAYERS[back], "heatmap-opacity", HEAT_OPACITY);
    map.setPaintProperty(HEAT_LAYERS[frontHeat.current], "heatmap-opacity", 0);
    frontHeat.current = back;
  }, [hour, metric, ready]);

  // --- Truck positions at the slider's hour ----------------------------------------------------
  const truckMarkers = useRef<maplibregl.Marker[]>([]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !plan) return;
    truckMarkers.current = plan.routes.map((route) => truckMarker(route).addTo(map));
    return () => {
      truckMarkers.current.forEach((marker) => marker.remove());
      truckMarkers.current = [];
    };
  }, [plan, ready]);

  // Trucks glide along their route to the new hour instead of jumping (the slider moves an hour
  // per step, which can be dozens of miles).
  const truckMiles = useRef<(number | null)[]>([]);
  useEffect(() => {
    truckMiles.current = [];
  }, [plan]);
  useEffect(() => {
    if (!ready || !plan || !forecastStart) return;
    const time = Date.parse(forecastStart) + hour * 3_600_000;
    const from = plan.routes.map((_, i) => truckMiles.current[i] ?? null);
    const to = plan.routes.map((route) => mileAtTime(route.checkpoints, time));
    const place = (progress: number) => {
      plan.routes.forEach((route, i) => {
        const marker = truckMarkers.current[i];
        if (!marker) return;
        const start = from[i];
        const end = to[i];
        // Appearing, leaving or the first placement: no glide.
        const mile = end === null ? null : start === null ? end : start + (end - start) * progress;
        truckMiles.current[i] = mile;
        const element = marker.getElement();
        element.hidden = mile === null;
        if (mile !== null) marker.setLngLat(pointAtMile(route.geometry.coordinates, routeMiles[i], mile));
        element.classList.toggle("is-selected", route.id === selectedId);
      });
    };
    return animate(prefersMotion() ? HOUR_CHANGE_MS : 0, 0, place, () => {});
  }, [ready, plan, forecastStart, hour, routeMiles, selectedId]);

  // --- Hovered checkpoint: ring on the map plus a one-line tip -------------------------------
  useEffect(() => {
    const map = mapRef.current;
    const tip = hoverTipRef.current;
    if (!map || !ready || !tip) return;
    const route = hovered && plan?.routes.find((r) => r.id === hovered.routeId);
    const checkpoint = route && route.checkpoints.find((cp) => cp.index === hovered.index);
    map.setFilter(
      "checkpoint-hover",
      checkpoint ? ["all", ["==", ["get", "routeId"], route.id], ["==", ["get", "index"], checkpoint.index]] : ["==", ["get", "routeId"], -1],
    );
    if (!route || !checkpoint) {
      tip.remove();
      return;
    }
    const risk = checkpoint.forecast_available && checkpoint.risk ? `${RISK_LABEL[checkpoint.risk]} risk` : "No forecast";
    tip.setLngLat([checkpoint.lng, checkpoint.lat]).setText(`Mile ${Math.round(checkpoint.mile)}, ${formatDateTime(checkpoint.eta)}: ${risk}`).addTo(map);
  }, [hovered, ready, plan]);

  // --- Focus a checkpoint (from the weather list) ---------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !plan || !focus) return;
    const route = plan.routes.find((r) => r.id === focus.routeId);
    const checkpoint = route?.checkpoints.find((cp) => cp.index === focus.index);
    if (!route || !checkpoint) return;
    const position: [number, number] = [checkpoint.lng, checkpoint.lat];
    map.flyTo({
      center: position,
      zoom: Math.max(map.getZoom(), 7.5),
      // On phones the sheet covers the lower part of the map; aim at the part still showing.
      offset: [0, -hiddenBelow() / 2],
      duration: prefersMotion() ? 1400 : 0,
      curve: 1.4,
      essential: true,
    });
    popupRef.current?.setLngLat(position).setDOMContent(checkpointPopup(checkpointProperties(route, checkpoint))).addTo(map);
  }, [focus, ready, plan]);

  return <div ref={containerRef} className="map" role="region" aria-label="Map of route options" />;
}

/** Pixels at the bottom of the map hidden by the floating forecast bar (and the phone sheet). */
function hiddenBelow(): number {
  if (window.matchMedia("(max-width: 800px)").matches) return window.innerHeight * 0.34 + 150;
  return 190;
}

function routePadding(): maplibregl.PaddingOptions {
  const narrow = window.matchMedia("(max-width: 800px)").matches;
  const side = narrow ? 30 : 60;
  return { top: narrow ? 50 : 60, left: side, right: side, bottom: hiddenBelow() };
}

// Stagger route labels along their routes so they don't stack on top of each other.
const LABEL_POSITION = [0.45, 0.55, 0.35];

/**
 * Run `frame(progress)` with an eased 0→1 progress over `duration` ms after `delay` ms, then
 * `done()`. With no duration it jumps straight to the end. Returns a cancel function.
 */
function animate(duration: number, delay: number, frame: (progress: number) => void, done: () => void): () => void {
  if (duration <= 0) {
    frame(1);
    done();
    return () => {};
  }
  let handle = 0;
  const start = performance.now() + delay;
  frame(0);
  const tick = (now: number) => {
    const t = Math.min(1, Math.max(0, (now - start) / duration));
    frame(t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2); // ease-in-out cubic
    if (t < 1) handle = requestAnimationFrame(tick);
    else done();
  };
  handle = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(handle);
}

function source(map: maplibregl.Map, id: string): GeoJSONSource {
  return map.getSource(id) as GeoJSONSource;
}

function addLayers(map: maplibregl.Map) {
  for (const id of ["heat", "routes", "route-risk", "checkpoints"]) map.addSource(id, { type: "geojson", data: EMPTY });

  // Heatmap sits under the map's labels so place names stay readable.
  const firstLabelLayer = map.getStyle().layers.find((layer) => layer.type === "symbol")?.id;
  for (const id of HEAT_LAYERS) {
    map.addLayer(
      {
        id,
        type: "heatmap",
        source: "heat",
        paint: {
          "heatmap-weight": 0,
          "heatmap-intensity": 1,
          "heatmap-opacity": 0,
          "heatmap-opacity-transition": { duration: prefersMotion() ? HOUR_CHANGE_MS : 0, delay: 0 },
          // Density ≈ weight (risk level / 4); colours match the risk legend. Calm areas
          // (CALM_WEIGHT) get a faint green wash; no data stays transparent.
          "heatmap-color": [
            "interpolate",
            ["linear"],
            ["heatmap-density"],
            0, "rgba(58,157,93,0)",
            0.03, "rgba(58,157,93,0.2)",
            0.15, "rgba(58,157,93,0.32)",
            0.25, "rgba(226,177,31,0.5)",
            0.5, "rgba(232,116,42,0.62)",
            0.75, "rgba(207,58,46,0.7)",
            1, "rgba(123,45,142,0.78)",
          ],
        },
      },
      firstLabelLayer,
    );
  }

  // Soft green halo under the recommended route, independent of which route is selected.
  map.addLayer({
    id: "route-halo",
    type: "line",
    source: "routes",
    filter: ["==", ["get", "recommended"], true],
    layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": SIGN_GREEN, "line-width": 18, "line-opacity": 0.3, "line-blur": 2 },
  });
  map.addLayer({
    id: "route-casing",
    type: "line",
    source: "routes",
    layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": "#FFFFFF", "line-width": 6 },
  });
  map.addLayer({
    id: "route-risk",
    type: "line",
    source: "route-risk",
    layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": ["get", "color"], "line-width": 3 },
  });
  // Invisible wide line: makes routes easy to click.
  map.addLayer({
    id: "route-hit",
    type: "line",
    source: "routes",
    paint: { "line-color": "#000", "line-opacity": 0, "line-width": 18 },
  });
  // Invisible larger circles: the visible dots are small when zoomed out, this keeps them clickable.
  map.addLayer({
    id: "checkpoint-hit",
    type: "circle",
    source: "checkpoints",
    paint: { "circle-radius": 9, "circle-opacity": 0 },
  });
  map.addLayer({
    id: "checkpoints",
    type: "circle",
    source: "checkpoints",
    paint: {
      "circle-color": ["get", "color"],
      "circle-radius": 3.5,
      "circle-stroke-color": "#FFFFFF",
      "circle-stroke-width": 1.5,
    },
  });
  // Ring around the hovered checkpoint; the filter is swapped as the pointer moves.
  map.addLayer({
    id: "checkpoint-hover",
    type: "circle",
    source: "checkpoints",
    filter: ["==", ["get", "routeId"], -1],
    paint: {
      "circle-color": ["get", "color"],
      "circle-radius": 7,
      "circle-stroke-color": "#17241D",
      "circle-stroke-width": 2.5,
    },
  });
}

function bindInteractions(
  map: maplibregl.Map,
  select: (id: number) => void,
  hover: (checkpoint: CheckpointRef | null) => void,
): maplibregl.Popup {
  // closeOnClick is off: the default would close the popup on the same click that moves it to
  // another checkpoint. Clicks on empty map close it instead (below).
  const popup = new maplibregl.Popup({ closeButton: true, closeOnClick: false, maxWidth: "280px", className: "checkpoint-popup" });

  map.on("click", "checkpoint-hit", (event) => {
    const feature = event.features?.[0];
    if (!feature) return;
    select(feature.properties.routeId);
    popup
      .setLngLat((feature.geometry as GeoJSON.Point).coordinates as [number, number])
      .setDOMContent(checkpointPopup(feature.properties as CheckpointProperties))
      .addTo(map);
  });
  map.on("click", "route-hit", (event) => {
    // A checkpoint click also hits the route underneath; let the checkpoint handler win.
    if (map.queryRenderedFeatures(event.point, { layers: ["checkpoint-hit"] }).length) return;
    const feature = event.features?.[0];
    if (feature) select(feature.properties.routeId);
  });
  map.on("click", (event) => {
    if (!map.queryRenderedFeatures(event.point, { layers: ["checkpoint-hit"] }).length) popup.remove();
  });
  map.on("mousemove", "checkpoint-hit", (event) => {
    const properties = event.features?.[0]?.properties;
    if (properties) hover({ routeId: properties.routeId, index: properties.index });
  });
  map.on("mouseleave", "checkpoint-hit", () => hover(null));
  for (const layer of ["checkpoint-hit", "route-hit"]) {
    map.on("mouseenter", layer, () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
  }
  return popup;
}

// --- GeoJSON builders ------------------------------------------------------------------------

// `progress` (0–1) is how much of each route has been drawn in, measured from the origin.

function routeLines(routes: PlannedRoute[], miles: number[][], progress = 1): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: routes.flatMap((route, i) => {
      if (progress <= 0) return [];
      const coordinates =
        progress >= 1 ? route.geometry.coordinates : sliceLine(route.geometry.coordinates, miles[i], 0, route.distance_miles * progress);
      return [
        {
          type: "Feature" as const,
          geometry: { type: "LineString" as const, coordinates },
          properties: { routeId: route.id, recommended: route.recommended },
        },
      ];
    }),
  };
}

function riskLines(routes: PlannedRoute[], miles: number[][], segments: RiskSegment[][], progress = 1): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: routes.flatMap((route, i) => {
      const reached = route.distance_miles * progress;
      return segments[i]
        .filter((segment) => progress >= 1 || segment.from < reached)
        .map((segment) => ({
          type: "Feature" as const,
          geometry: {
            type: "LineString" as const,
            coordinates:
              progress >= 1 || segment.to <= reached
                ? segment.coordinates
                : sliceLine(route.geometry.coordinates, miles[i], segment.from, reached),
          },
          properties: { routeId: route.id, color: riskColor(segment.risk) },
        }));
    }),
  };
}

function checkpointPoints(routes: PlannedRoute[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: routes.flatMap((route) =>
      route.checkpoints.map((cp) => ({
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates: [cp.lng, cp.lat] },
        properties: checkpointProperties(route, cp),
      })),
    ),
  };
}

type CheckpointProperties = ReturnType<typeof checkpointProperties>;

// Feature properties must be flat values: MapLibre serialises nested ones to strings.
function checkpointProperties(route: PlannedRoute, cp: Checkpoint) {
  return {
    routeId: route.id,
    index: cp.index,
    routeLabel: route.label,
    color: riskColor(cp.risk),
    risk: cp.risk ?? "",
    mile: cp.mile,
    eta: cp.eta,
    available: cp.forecast_available,
    wind: cp.wind_mph ?? -1,
    rain: cp.rain_in_hr ?? -1,
    snow: cp.snow_in_hr ?? -1,
    reasons: cp.reasons.join("; "),
  };
}

// --- DOM for popups and markers (built with textContent, never innerHTML) -------------------

function el(tag: string, className?: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function checkpointPopup(p: CheckpointProperties): HTMLElement {
  const root = el("div", "popup");
  root.append(el("p", "popup__title", `${p.routeLabel}, mile ${Math.round(p.mile)}`));
  root.append(el("p", "popup__eta", `Truck arrives ${formatDateTime(p.eta)}`));

  if (!p.available) {
    root.append(el("p", "popup__note", "No forecast yet: this arrival time is beyond the 16-day forecast window."));
    return root;
  }
  const risk = p.risk as RiskKey;
  const badge = el("p", "popup__risk", `${RISK_LABEL[risk]} risk`);
  badge.style.setProperty("--risk-color", riskColor(risk));
  if (risk === "moderate") badge.style.color = "#1d2622"; // white on amber is too low-contrast
  root.append(badge);

  const table = el("dl", "popup__weather");
  for (const [label, value] of [
    ["Wind", `${p.wind} mph`],
    ["Rain", `${Number(p.rain).toFixed(2)} in/hr`],
    ["Snow", `${Number(p.snow).toFixed(2)} in/hr`],
  ]) {
    const row = el("div");
    row.append(el("dt", undefined, label), el("dd", undefined, value));
    table.append(row);
  }
  root.append(table);
  if (p.reasons) root.append(el("p", "popup__note", `Driven by: ${p.reasons}`));
  return root;
}

function routeLabelMarker(route: PlannedRoute, position: [number, number], onClick: () => void): maplibregl.Marker {
  const root = el("button", route.recommended ? "route-label is-recommended" : "route-label");
  root.setAttribute("type", "button");
  root.dataset.routeId = String(route.id);
  root.append(el("span", "shield", routeLetter(route.label)));
  const text = el("span", "route-label__text");
  text.append(
    el("strong", undefined, `${formatMiles(route.distance_miles)}, ${formatDuration(route.duration_hours)}`),
    el("span", undefined, route.recommended ? "Recommended" : route.not_recommended ? "No Travel conditions" : `Rank ${route.rank}`),
  );
  root.append(text);
  root.addEventListener("click", (event) => {
    event.stopPropagation();
    onClick();
  });
  return new maplibregl.Marker({ element: root, anchor: "bottom" }).setLngLat(position);
}

/** addTo() labels every marker "Map marker"; name what this one does instead. */
function withAriaLabel(marker: maplibregl.Marker, label: string): maplibregl.Marker {
  marker.getElement().setAttribute("aria-label", label);
  return marker;
}

/** A small pin: the label stands above the point on a stem, so the truck can sit on the point itself. */
function endpointMarker(role: string, label: string, position: [number, number]): maplibregl.Marker {
  const root = el("div", "endpoint-pin");
  root.title = `${role}: ${label}`;
  root.append(el("span", "endpoint", role), el("span", "endpoint-pin__stem"), el("span", "endpoint-pin__dot"));
  return new maplibregl.Marker({ element: root, anchor: "bottom", offset: [0, 4] }).setLngLat(position);
}

function truckMarker(route: PlannedRoute): maplibregl.Marker {
  const root = el("div", "truck", routeLetter(route.label));
  root.title = `${route.label}: truck position at the selected hour`;
  root.hidden = true;
  return new maplibregl.Marker({ element: root }).setLngLat(route.geometry.coordinates[0]);
}
