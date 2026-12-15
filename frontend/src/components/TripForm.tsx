import { ArrowDownUpIcon } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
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
    <form onSubmit={submit}>
      <FieldGroup className="gap-4">
        <div className="grid grid-cols-[1fr_auto] items-center gap-x-2 gap-y-3">
          <Field>
            <FieldLabel htmlFor="origin">From</FieldLabel>
            <Input
              id="origin"
              className="bg-background"
              value={origin}
              onChange={(e) => setOrigin(e.target.value)}
              placeholder="City, address or lat, lng"
              required
            />
          </Field>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="row-span-2 mt-5 rounded-full"
            onClick={swap}
            aria-label="Swap origin and destination"
            title="Swap origin and destination"
          >
            <ArrowDownUpIcon />
          </Button>
          <Field>
            <FieldLabel htmlFor="destination">To</FieldLabel>
            <Input
              id="destination"
              className="bg-background"
              value={destination}
              onChange={(e) => setDestination(e.target.value)}
              placeholder="City, address or lat, lng"
              required
            />
          </Field>
        </div>

        <div className="grid grid-cols-[1fr_7.5rem] gap-2">
          <Field>
            <FieldLabel htmlFor="departure">Departure</FieldLabel>
            <Input
              id="departure"
              type="datetime-local"
              className="bg-background"
              value={departure}
              onChange={(e) => setDeparture(e.target.value)}
              required
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="load">Load (lb)</FieldLabel>
            <Input
              id="load"
              type="number"
              inputMode="numeric"
              className="bg-background"
              min={0}
              max={200000}
              step={500}
              value={load}
              onChange={(e) => setLoad(e.target.value)}
              required
            />
          </Field>
        </div>

        <FieldSet className="gap-1.5">
          <FieldLegend variant="label">Check weather every</FieldLegend>
          <ToggleGroup
            type="single"
            variant="outline"
            spacing={0}
            value={String(checkpointInterval)}
            // Radix emits "" when the active item is clicked again; keep the current choice then.
            onValueChange={(value) => value && setCheckpointInterval(Number(value) as TripRequest["interval_miles"])}
            aria-label="Checkpoint interval"
            className="bg-background"
          >
            {INTERVALS.map((miles) => (
              <ToggleGroupItem
                key={miles}
                value={String(miles)}
                className="px-4"
              >
                {miles} mi
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </FieldSet>

        <Button type="submit" size="lg" className="text-base font-bold" disabled={busy}>
          {busy && <Spinner data-icon="inline-start" />}
          {busy ? "Planning routes…" : "Plan routes"}
        </Button>
      </FieldGroup>
    </form>
  );
}
