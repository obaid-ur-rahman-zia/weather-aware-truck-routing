import { ArrowDownUpIcon } from "lucide-react";
import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { TripDraft } from "../draft";
import type { TripRequest } from "../types";
import { PlaceInput } from "./PlaceInput";

const INTERVALS: TripRequest["interval_miles"][] = [10, 25, 50];

interface Props {
  draft: TripDraft;
  onChange: (draft: TripDraft) => void;
  onSubmit: () => void;
  onCancel?: () => void; // shown when editing a trip that's already planned
  busy: boolean;
}

export function TripForm({ draft, onChange, onSubmit, onCancel, busy }: Props) {
  const set = <K extends keyof TripDraft>(key: K, value: TripDraft[K]) => onChange({ ...draft, [key]: value });

  function submit(event: FormEvent) {
    event.preventDefault();
    onSubmit();
  }

  return (
    <form onSubmit={submit} aria-label="Trip details">
      <FieldGroup className="gap-4">
        {/* From / To with a route rail between them, like a sat-nav */}
        <div className="grid grid-cols-[auto_1fr_auto] items-end gap-x-3 gap-y-3">
          <span className="route-rail row-span-2 self-stretch" aria-hidden="true" />
          <Field>
            <FieldLabel htmlFor="origin">From</FieldLabel>
            <PlaceInput id="origin" value={draft.origin} onChange={(value) => set("origin", value)} placeholder="City, address or lat, lng" />
          </Field>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="row-span-2 self-center rounded-full"
            onClick={() => onChange({ ...draft, origin: draft.destination, destination: draft.origin })}
            aria-label="Swap origin and destination"
            title="Swap origin and destination"
          >
            <ArrowDownUpIcon />
          </Button>
          <Field>
            <FieldLabel htmlFor="destination">To</FieldLabel>
            <PlaceInput
              id="destination"
              value={draft.destination}
              onChange={(value) => set("destination", value)}
              placeholder="City, address or lat, lng"
            />
          </Field>
        </div>

        <div className="grid grid-cols-[1fr_8rem] gap-3">
          <Field>
            <FieldLabel htmlFor="departure">Departure</FieldLabel>
            <Input
              id="departure"
              type="datetime-local"
              className="bg-background"
              value={draft.departure}
              onChange={(event) => set("departure", event.target.value)}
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
              value={draft.load}
              onChange={(event) => set("load", event.target.value)}
              required
            />
          </Field>
        </div>

        <FieldSet className="gap-1.5">
          <FieldLegend variant="label">Check the weather every</FieldLegend>
          <ToggleGroup
            type="single"
            variant="outline"
            spacing={0}
            value={String(draft.interval)}
            // Radix emits "" when the active item is clicked again; keep the current choice then.
            onValueChange={(value) => value && set("interval", Number(value) as TripRequest["interval_miles"])}
            aria-label="Checkpoint interval"
            className="w-full bg-background"
          >
            {INTERVALS.map((miles) => (
              <ToggleGroupItem key={miles} value={String(miles)} className="flex-1">
                {miles} miles
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <FieldDescription>Shorter gaps catch more local weather. Each checkpoint is rated for the hour the truck gets there.</FieldDescription>
        </FieldSet>

        <div className="flex gap-2">
          {onCancel && (
            <Button type="button" variant="outline" size="lg" onClick={onCancel} disabled={busy}>
              Cancel
            </Button>
          )}
          <Button type="submit" size="lg" className="flex-1 text-base font-bold" disabled={busy}>
            {busy && <Spinner data-icon="inline-start" />}
            {busy ? "Planning routes…" : "Plan routes"}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}
