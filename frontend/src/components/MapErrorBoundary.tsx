import { Component, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

interface State {
  failed: boolean;
}

/**
 * Keeps a map failure (no WebGL, a tile server outage, a MapLibre bug) from blanking the whole
 * page: the route results in the side panel still work without the map.
 */
export class MapErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("Map failed to render", error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="map-fallback" role="alert">
        <p className="font-bold">The map couldn't load.</p>
        <p className="text-sm">
          Route results in the panel still work. The map needs WebGL; reloading usually fixes a one-off failure.
        </p>
        <Button variant="secondary" onClick={() => window.location.reload()}>
          Reload the page
        </Button>
      </div>
    );
  }
}
