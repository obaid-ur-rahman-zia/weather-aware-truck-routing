import { FormEvent, useState } from "react";
import { toLocalInputValue } from "../format";
import type { TripRequest } from "../types";

const INTERVALS: TripRequest["interval_miles"][] = [10, 25, 50];

function nextQuarterHour(): Date {
  const date = new Date();
  date.setMinutes(Math.ceil((date.getMinutes() + 1) / 15) * 15, 0, 0);
  return date;
}

interface Props {
  busy: boolean;
  onSubmit: (trip: TripRequest) => void;
}

export function TripForm({ busy, onSubmit }: Props) {
  const [origin, setOrigin] = useState("Denver, CO");
  const [destination, setDestination] = useState("Salt Lake City, UT");
  const [departure, setDeparture] = useState(() => toLocalInputValue(nextQuarterHour()));
  const [load, setLoad] = useState("35000");
  const [checkpointInterval, setCheckpointInterval] = useState<TripRequest["interval_miles"]>(25);

  function submit(event: FormEvent) {
    event.preventDefault();
    onSubmit({
      origin: origin.trim(),
      destination: destination.trim(),
      // datetime-local has no zone; `new Date()` reads it as local time, toISOString sends UTC.
      departure_time: new Date(departure).toISOString(),
      load_weight_lb: Number(load),
      interval_miles: checkpointInterval,
    });
  }

  function swap() {
    setOrigin(destination);
    setDestination(origin);
  }

  return (
    <form className="trip-form" onSubmit={submit}>
      <div className="trip-form__places">
        <label className="field">
          <span>From</span>
          <input value={origin} onChange={(e) => setOrigin(e.target.value)} placeholder="City, address or lat, lng" required />
        </label>
        <button type="button" className="swap-button" onClick={swap} aria-label="Swap origin and destination" title="Swap">
          ⇅
        </button>
        <label className="field">
          <span>To</span>
          <input value={destination} onChange={(e) => setDestination(e.target.value)} placeholder="City, address or lat, lng" required />
        </label>
      </div>

      <div className="trip-form__row">
        <label className="field">
          <span>Departure</span>
          <input type="datetime-local" value={departure} onChange={(e) => setDeparture(e.target.value)} required />
        </label>
        <label className="field field--narrow">
          <span>Load (lb)</span>
          <input
            type="number"
            inputMode="numeric"
            min={0}
            max={200000}
            step={500}
            value={load}
            onChange={(e) => setLoad(e.target.value)}
            required
          />
        </label>
      </div>

      <fieldset className="field">
        <legend>Check weather every</legend>
        <div className="segmented" role="radiogroup">
          {INTERVALS.map((miles) => (
            <label key={miles} className={miles === checkpointInterval ? "segmented__option is-active" : "segmented__option"}>
              <input type="radio" name="interval" value={miles} checked={miles === checkpointInterval} onChange={() => setCheckpointInterval(miles)} />
              {miles} mi
            </label>
          ))}
        </div>
      </fieldset>

      <button type="submit" className="primary-button" disabled={busy}>
        {busy ? "Planning…" : "Plan routes"}
      </button>
    </form>
  );
}
