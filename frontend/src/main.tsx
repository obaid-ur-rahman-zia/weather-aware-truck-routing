import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
// MapLibre's stylesheet loads here, before ours, even though MapLibre itself is lazy-loaded:
// styles.css overrides some of its rules (the map container's position) and must come later.
import "maplibre-gl/dist/maplibre-gl.css";
import "./index.css";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
