import type { RoomRequest } from "@/lib/cleaning-db";
import { canBoarderCancel, formatIstDayLabel, formatSlotRange } from "@/lib/cleaning-boarder";
import { displayStatus, istDateOf, type CleaningStatus } from "@/lib/cleaning-rules";
import { approveCleaningAction, cancelCleaningBookingAction } from "@/actions/cleaning-boarder";

const TAG: Record<string, string> = {
  Booked: "tag tag-pink",
  Delayed: "tag tag-error",
  Active: "tag tag-ink",
  "Awaiting approval": "tag tag-lime",
};

// The room's open request. Cancel takes two taps: a link, then a confirm form.
export function RoomStatus({
  request: r,
  now,
  confirmCancel,
}: {
  request: RoomRequest;
  now: Date;
  confirmCancel: boolean;
}) {
  const status = displayStatus(r.status as CleaningStatus, r.slotStart, now);
  const step = r.status === "pending_approval" ? 2 : r.status === "active" ? 1 : 0;
  return (
    <section className="card stack" aria-labelledby="cur-title">
      <div className="card-head">
        <h2 id="cur-title">Current booking</h2>
        <span className={TAG[status] ?? "tag"}>{status}</span>
      </div>
      <p className="figure cl-when">
        {formatIstDayLabel(istDateOf(r.slotStart), istDateOf(now))}, {formatSlotRange(r.slotStart)}
      </p>
      <ol className="track" aria-label="Progress">
        {["Booked", "Cleaning", "Approve"].map((s, i) => (
          <li key={s} className={i < step ? "is-done" : i === step ? "is-now" : undefined}>
            {s}
          </li>
        ))}
      </ol>
      <dl className="kv">
        <div>
          <dt>Booked by</dt>
          <dd>{r.bookerName}</dd>
        </div>
        {r.cleanerName && (
          <div>
            <dt>Cleaner</dt>
            <dd>{r.cleanerName}</dd>
          </div>
        )}
      </dl>
      {status === "Delayed" && <p className="cl-note">The cleaner has not started yet.</p>}
      {r.status === "pending_approval" && (
        <form action={approveCleaningAction} className="stack">
          <p>Your room cleaning has been marked as completed. Please confirm that your room has been cleaned.</p>
          <input type="hidden" name="requestId" value={r.id} />
          <button type="submit" className="btn btn-ink">
            Approve cleaning
          </button>
        </form>
      )}
      {canBoarderCancel(r.status, r.slotStart, now) &&
        (confirmCancel ? (
          <div className="panel stack">
            <p>
              <strong>Cancel this booking?</strong> The slot will be freed for other rooms.
            </p>
            <div className="actions">
              <form action={cancelCleaningBookingAction}>
                <input type="hidden" name="requestId" value={r.id} />
                <button type="submit" className="btn btn-danger">
                  Confirm cancellation
                </button>
              </form>
              <a href="/cleaning" className="btn">
                Keep booking
              </a>
            </div>
          </div>
        ) : (
          <a href="/cleaning?confirm=cancel" className="btn btn-danger">
            Cancel booking
          </a>
        ))}
    </section>
  );
}
