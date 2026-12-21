"use client";

import { useActionState } from "react";
import { updateCleaningScheduleAction, type ScheduleFormState } from "@/actions/cleaning-schedule";

interface ScheduleFormProps {
  initial: { firstSlot: string; dayEnd: string; horizonDays: string };
  days: Array<{ value: string; label: string; checked: boolean }>;
}

const initialState: ScheduleFormState = {};

/** Schedule form. Field names match SCHEDULE_FIELDS; the server validates everything. */
export function ScheduleForm({ initial, days }: ScheduleFormProps) {
  const [state, formAction, isPending] = useActionState(updateCleaningScheduleAction, initialState);

  return (
    <form action={formAction} className="form">
      {state.error && (
        <div className="alert alert-error" role="alert">
          {state.error}
        </div>
      )}
      {!state.error && state.success && (
        <div className="alert alert-success" role="status">
          {state.unchanged ? "Nothing changed." : "Schedule saved."}
        </div>
      )}

      <div className="field">
        <label htmlFor="schedule-first-slot">First slot starts</label>
        <input
          id="schedule-first-slot"
          type="time"
          name="firstSlot"
          step={60}
          required
          defaultValue={initial.firstSlot}
        />
      </div>

      <div className="field">
        <label htmlFor="schedule-day-end">Day ends</label>
        <input
          id="schedule-day-end"
          type="time"
          name="dayEnd"
          step={60}
          required
          defaultValue={initial.dayEnd}
          aria-describedby="schedule-day-end-hint"
        />
        <p id="schedule-day-end-hint" className="hint">
          Slots end by this time. Open bookings expire at this time on their day.
        </p>
      </div>

      <fieldset className="field">
        <legend>Working days</legend>
        <div className="row">
          {days.map((d) => {
            const id = `schedule-day-${d.value}`;
            return (
              <label key={d.value} htmlFor={id} className="row">
                <input id={id} type="checkbox" name="workingDays" value={d.value} defaultChecked={d.checked} />
                {d.label}
              </label>
            );
          })}
        </div>
      </fieldset>

      <div className="field">
        <label htmlFor="schedule-horizon">Booking horizon (days after today)</label>
        <input
          id="schedule-horizon"
          type="number"
          name="horizonDays"
          min={0}
          max={13}
          step={1}
          required
          defaultValue={initial.horizonDays}
          aria-describedby="schedule-horizon-hint"
        />
        <p id="schedule-horizon-hint" className="hint">
          0 means today only. Most is 13.
        </p>
      </div>

      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={isPending}>
          {isPending ? "Saving…" : "Save schedule"}
        </button>
      </div>
    </form>
  );
}
