import { CLEANING_NOTE_MAX, formatIstTime, istDateOf } from "@/lib/cleaning-rules";
import { formatIstDayLabel, formatPhone, formatSlotRange } from "@/lib/cleaning-boarder";
import { SMC_CLEANING_FIELDS, contactLink, smcCleaningHref, waitLabel } from "@/lib/smc-cleaning";
import type { PendingApproval, SmcContact } from "@/lib/smc-cleaning-db";
import { cancelCleaningBySmcAction, markCleanedAction } from "@/actions/smc-cleaning";

/**
 * One cleaning awaiting approval on /smc/cleaning (REQ-53, NFR-11).
 *
 * Server component, plain forms, no client JS. Shows the wait since Done, the
 * slot, the booker and every current occupant with call links, and the
 * cleaners who started and finished the job. Cleaned is one tap; Cancel
 * cleaning first links to `?cancel=<id>`, and only the open section holds the
 * cancel form (optional note, Confirm cancellation, Back). Names and phones
 * only, never roll numbers.
 */

/** "Call <name>" with the number, or "<name>: no saved number". */
function ContactLine({ contact }: { contact: SmcContact }) {
  const link = contactLink(contact.name, contact.phone);
  if (link.tel === null || contact.phone === null) {
    return <span>{contact.name}: no saved number</span>;
  }
  return (
    <span className="row">
      <a className="btn btn-sm" href={link.tel}>
        {link.label}
      </a>
      <span className="mono">{formatPhone(contact.phone)}</span>
    </span>
  );
}

function CleanerLine({ contact }: { contact: SmcContact | null }) {
  if (contact === null) return <span className="muted">Not recorded</span>;
  if (contact.phone === null) return <span>{contact.name}</span>;
  return <ContactLine contact={contact} />;
}

export function PendingItem({
  item,
  now,
  cancelId,
}: {
  item: PendingApproval;
  now: Date;
  cancelId: number | null;
}) {
  const id = item.id;
  const today = istDateOf(now);
  const noteId = `smc-note-${id}`;

  return (
    <li className="card" id={"r-" + id}>
      <div className="card-head">
        <h2>{item.roomKey}</h2>
        <span className="tag">{waitLabel(item.doneAt, now)}</span>
      </div>

      <div className="stack">
        <dl className="kv">
          <div>
            <dt>Slot</dt>
            <dd>
              {formatIstDayLabel(istDateOf(item.slotStart), today)}, {formatSlotRange(item.slotStart)}
            </dd>
          </div>
          <div>
            <dt>Done at</dt>
            <dd>
              {formatIstDayLabel(istDateOf(item.doneAt), today)}, {formatIstTime(item.doneAt)}
            </dd>
          </div>
          <div>
            <dt>Booked by</dt>
            <dd>
              <ContactLine contact={{ name: item.bookerName, phone: item.bookingPhone }} />
            </dd>
          </div>
          <div>
            <dt>Occupants</dt>
            <dd>
              {item.occupants.length === 0 ? (
                <span className="muted">No current occupants</span>
              ) : (
                <span className="stack">
                  {item.occupants.map((o, i) => (
                    <ContactLine key={i} contact={o} />
                  ))}
                </span>
              )}
            </dd>
          </div>
          <div>
            <dt>Started by</dt>
            <dd>
              <CleanerLine contact={item.startedBy} />
            </dd>
          </div>
          <div>
            <dt>Marked done by</dt>
            <dd>
              <CleanerLine contact={item.doneBy} />
            </dd>
          </div>
        </dl>

        <div className="actions">
          <form action={markCleanedAction}>
            <input type="hidden" name={SMC_CLEANING_FIELDS.requestId} value={id} />
            <button type="submit" className="btn btn-ink">
              Cleaned
            </button>
          </form>
          {cancelId !== item.id && (
            <a className="btn btn-danger" href={smcCleaningHref({ cancel: id })}>
              Cancel cleaning
            </a>
          )}
        </div>

        {cancelId === item.id && (
          <section className="panel stack" style={{ border: "var(--dash)" }} aria-label="Cancel cleaning">
            <p>Cancel this cleaning? No 14-day wait starts, so the room can book again at once.</p>
            <form action={cancelCleaningBySmcAction} className="stack">
              <input type="hidden" name={SMC_CLEANING_FIELDS.requestId} value={id} />
              <div className="field">
                <label htmlFor={noteId}>Note (optional)</label>
                <textarea id={noteId} name={SMC_CLEANING_FIELDS.note} maxLength={CLEANING_NOTE_MAX} rows={2} />
              </div>
              <div className="actions">
                <button type="submit" className="btn btn-danger">
                  Confirm cancellation
                </button>
                <a className="btn" href={smcCleaningHref({})}>
                  Back
                </a>
              </div>
            </form>
          </section>
        )}
      </div>
    </li>
  );
}
