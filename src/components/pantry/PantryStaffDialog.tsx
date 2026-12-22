import { PANTRY_REASON_MAX } from "@/lib/pantry-rules";
import {
  PANTRY_REASON_PRESETS,
  PANTRY_STAFF_COPY as C,
  PANTRY_STAFF_FIELDS,
  pantryStaffHref,
  type PantryStaffDialog as StaffDialogView,
  type PantryStaffRole,
} from "@/lib/pantry-staff";

type Act = (formData: FormData) => Promise<void>;
export interface PantryStaffActions {
  close: Act;
  disable: Act;
  enable: Act;
}

type Props = { role: PantryStaffRole; dialog: StaffDialogView; error: string | null; actions: PantryStaffActions };

// Second tap of the no-JS staff confirm; the actions come in as props.
export function PantryStaffDialog({ role, dialog, error, actions }: Props) {
  const back = <a href={pantryStaffHref(role)} className="btn">{C.goBack}</a>;
  const hint = <p className="hint">{C.reasonHint}</p>;
  const b = dialog.kind === "close" ? dialog.booking : null;
  const rows: [string, string][] = b
    ? [["Reference", b.ref], ["Name", b.name], ["Roll number", b.rollNumber], ["Room", b.blockRoom], ["Started", b.startTime]]
    : dialog.kind === "enable" && dialog.reason
      ? [[C.currentReason, dialog.reason]]
      : [];
  return (
    <div className="scrim">
      <div className="dialog card" role="dialog" aria-modal="true" aria-labelledby="ps-dialog-title">
        <div className="stack">
          <h2 id="ps-dialog-title">{C[`${dialog.kind}Question`]}</h2>
          <p>{C[`${dialog.kind}Detail`]}</p>
          {error && <div className="alert alert-error" role="alert">{error}</div>}
          {rows.length > 0 && (
            <dl className="kv">
              {rows.map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          )}
          {b && (
            <form action={actions.close} className="stack">
              <input type="hidden" name={PANTRY_STAFF_FIELDS.bookingId} value={b.id} />
              <div className="field">
                <label htmlFor="ps-reason">{C.reasonOptional}</label>
                <textarea id="ps-reason" name={PANTRY_STAFF_FIELDS.reason} maxLength={PANTRY_REASON_MAX} rows={2} />
                {hint}
              </div>
              <div className="actions">
                <button type="submit" className="btn btn-danger">
                  {C.closeConfirm}
                </button>
                {back}
              </div>
            </form>
          )}
          {dialog.kind === "disable" && (
            <form action={actions.disable} className="stack">
              <div className="field">
                <label htmlFor="ps-reason">{C.reasonRequired}</label>
                <input id="ps-reason" type="text" name={PANTRY_STAFF_FIELDS.reason} required maxLength={PANTRY_REASON_MAX} list="ps-reason-presets" autoComplete="off" />
                <datalist id="ps-reason-presets">
                  {PANTRY_REASON_PRESETS.map((p) => <option key={p} value={p} />)}
                </datalist>
                {hint}
              </div>
              <div className="actions">
                <button type="submit" className="btn btn-danger">
                  {C.disableConfirm}
                </button>
                {back}
              </div>
            </form>
          )}
          {dialog.kind === "enable" && (
            <form action={actions.enable} className="actions">
              <button type="submit" className="btn btn-ink">
                {C.enableConfirm}
              </button>
              {back}
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
