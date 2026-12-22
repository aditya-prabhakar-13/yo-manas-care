import { displayStatus, type CleaningStatus } from "@/lib/cleaning-rules";
import { formatSlotRange } from "@/lib/cleaning-boarder";
import { DENY_REASON_MAX } from "@/lib/cleaning-sql";
import {
  CLEANER_FIELDS,
  callTargets,
  cleanerActionsFor,
  cleanerHref,
  itemDetail,
  statusTagClass,
} from "@/lib/cleaner-todo";
import type { CleanerDayItem } from "@/lib/cleaner-todo-db";
import {
  activateCleaningAction,
  denyCleaningAction,
  markCleaningDoneAction,
} from "@/actions/cleaner-todo";

/**
 * One To-do request as a native <details> accordion (REQ-47, REQ-48, REQ-50).
 *
 * Server component, plain forms, no client JS. `open` is only the initial
 * state, so a live refresh keeps whatever the cleaner opened. Booked shows the
 * booker, per-occupant call buttons, Active (today only) and a two-step
 * Cancel booking; active shows only Mark as done; later states show a short
 * detail. Names and phones only, never roll numbers.
 */
export function TodoItem({
  item,
  now,
  date,
  open,
  denyOpen,
}: {
  item: CleanerDayItem;
  now: Date;
  date: string;
  open: boolean;
  denyOpen: boolean;
}) {
  const id = item.id;
  const d = displayStatus(item.status as CleaningStatus, item.slotStart, now);
  const actions = cleanerActionsFor({
    status: item.status,
    slotStart: item.slotStart,
    expiresAt: item.expiresAt,
    now,
  });
  const detail = itemDetail(item);
  const hidden = (
    <>
      <input type="hidden" name={CLEANER_FIELDS.requestId} value={id} />
      <input type="hidden" name={CLEANER_FIELDS.date} value={date} />
    </>
  );
  const reasonId = `deny-reason-${id}`;

  return (
    <details className="cl-item" id={"r-" + id} data-s={item.status} open={open || denyOpen}>
      <summary>
        <span className="cl-time">{formatSlotRange(item.slotStart)}</span>
        <strong>{item.roomKey}</strong>
        <span className={statusTagClass(d)}>{d}</span>
      </summary>

      <div className="cl-body">
        {item.status === "booked" ? (
          <>
            <p>
              Booked by <strong>{item.bookerName}</strong>
            </p>

            <div className="cl-calls">
              {callTargets(item.occupants, {
                bookedByStudentId: item.bookedByStudentId,
                phone: item.bookingPhone,
              }).map((t, i) =>
                t.tel ? (
                  <a key={i} className="btn btn-block" href={t.tel}>
                    {t.label}
                  </a>
                ) : (
                  <p key={i}>{t.name}: no saved number</p>
                )
              )}
            </div>

            {actions.activate && (
              <form action={activateCleaningAction}>
                {hidden}
                <button type="submit" className="btn btn-ink btn-block">
                  Active
                </button>
              </form>
            )}

            {actions.deny && !denyOpen && (
              <a className="btn btn-danger btn-block" href={cleanerHref("todo", { date, deny: id })}>
                Cancel booking
              </a>
            )}

            {actions.deny && denyOpen && (
              <div className="cl-confirm">
                <p>Cancel this booking? The room will see it was cancelled.</p>
                <form action={denyCleaningAction} className="stack">
                  {hidden}
                  <div className="field">
                    <label htmlFor={reasonId}>Reason (optional)</label>
                    <textarea id={reasonId} name={CLEANER_FIELDS.reason} maxLength={DENY_REASON_MAX} rows={2} />
                  </div>
                  {item.slotStart.getTime() > now.getTime() && (
                    <label className="row">
                      <input type="checkbox" name={CLEANER_FIELDS.alsoClose} value="1" />
                      Also close this slot for new bookings
                    </label>
                  )}
                  <div className="actions">
                    <button type="submit" className="btn btn-danger">
                      Confirm cancellation
                    </button>
                    <a className="btn" href={cleanerHref("todo", { date, open: id })}>
                      Back
                    </a>
                  </div>
                </form>
              </div>
            )}
          </>
        ) : (
          <>
            {detail && <p>{detail}</p>}
            {item.status === "active" && actions.done && (
              <form action={markCleaningDoneAction}>
                {hidden}
                <button type="submit" className="btn btn-ink btn-block">
                  Mark as done
                </button>
              </form>
            )}
          </>
        )}
      </div>
    </details>
  );
}
