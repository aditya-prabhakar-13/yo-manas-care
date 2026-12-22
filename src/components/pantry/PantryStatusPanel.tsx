import { PANTRY_ERROR_MESSAGES } from "@/lib/pantry-rules";
import { PANTRY_STAFF_COPY, pantryStaffHref, type PantryStaffRole, type PantryStaffView } from "@/lib/pantry-staff";

// Staff pantry status and the full active booking (ADR-v4-02). Server only; first taps are ?confirm= links.
export function PantryStatusPanel({ role, view }: { role: PantryStaffRole; view: PantryStaffView }) {
  return (
    <>
      <section className="card">
        <div className="card-head">
          <h2>{PANTRY_STAFF_COPY.statusTitle}</h2>
          <span className={view.availabilityTag.className}>{view.availabilityTag.label}</span>
        </div>
        <div className="stack">
          {view.settingsMissing && (
            <div className="alert alert-error" role="alert">
              {PANTRY_ERROR_MESSAGES.settings_missing}
            </div>
          )}
          <dl className="kv">
            <div>
              <dt>Booking</dt>
              <dd>{view.bookingEnabled ? PANTRY_STAFF_COPY.bookingOn : PANTRY_STAFF_COPY.bookingOff}</dd>
            </div>
            {view.disabledReason && (
              <div>
                <dt>Reason</dt>
                <dd>{view.disabledReason}</dd>
              </div>
            )}
            {view.changedBy !== null && (
              <div>
                <dt>Changed by</dt>
                <dd>{view.changedBy}</dd>
              </div>
            )}
            {view.changedAt !== null && (
              <div>
                <dt>Changed at</dt>
                <dd>{view.changedAt}</dd>
              </div>
            )}
          </dl>
          <div className="actions">
            {view.canDisable && (
              <a className="btn" href={pantryStaffHref(role, { confirm: "disable" })}>
                {PANTRY_STAFF_COPY.disableButton}
              </a>
            )}
            {view.canEnable && (
              <a className="btn btn-ink" href={pantryStaffHref(role, { confirm: "enable" })}>
                {PANTRY_STAFF_COPY.enableButton}
              </a>
            )}
          </div>
        </div>
      </section>
      <section className="card">
        <div className="card-head">
          <h2>{PANTRY_STAFF_COPY.activeTitle}</h2>
        </div>
        {view.active === null ? (
          <div className="empty">{PANTRY_STAFF_COPY.noActive}</div>
        ) : (
          <div className="stack">
            <div className="row">
              <strong className="mono big">{view.active.ref}</strong>
              {view.active.overdue && <span className="tag tag-error">{PANTRY_STAFF_COPY.overdueTag}</span>}
            </div>
            <dl className="kv">
              <div>
                <dt>Name</dt>
                <dd>{view.active.name}</dd>
              </div>
              <div>
                <dt>Roll number</dt>
                <dd className="mono">{view.active.rollNumber}</dd>
              </div>
              <div>
                <dt>Room</dt>
                <dd>{view.active.blockRoom}</dd>
              </div>
              <div>
                <dt>Date</dt>
                <dd>{view.active.dateLabel}</dd>
              </div>
              <div>
                <dt>Started</dt>
                <dd>{view.active.startTime}</dd>
              </div>
              <div>
                <dt>Duration</dt>
                <dd>{view.active.duration}</dd>
              </div>
            </dl>
            <div className="actions">
              <a className="btn btn-danger" href={pantryStaffHref(role, { confirm: "close", booking: view.active.id })}>
                {PANTRY_STAFF_COPY.closeButton}
              </a>
            </div>
          </div>
        )}
      </section>
    </>
  );
}
