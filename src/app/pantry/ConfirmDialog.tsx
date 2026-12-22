import { bookPantryAction, endPantryBookingAction } from "@/actions/pantry-boarder";
import { PANTRY_COPY, PANTRY_FIELDS } from "@/lib/pantry-boarder";

// Second tap of the no-JS confirm: Go back is a plain link to /pantry.
export function ConfirmDialog(props: { kind: "book" } | { kind: "end"; bookingId: number }) {
  return (
    <div className="scrim">
      <div className="dialog card" role="dialog" aria-modal="true" aria-labelledby="pa-dialog-title">
        <div className="stack">
          <h2 id="pa-dialog-title">{props.kind === "book" ? PANTRY_COPY.bookQuestion : PANTRY_COPY.endQuestion}</h2>
          {props.kind === "book" && <p>{PANTRY_COPY.bookDetail}</p>}
          <div className="actions">
            {props.kind === "book" ? (
              <form action={bookPantryAction}>
                <button type="submit" className="btn btn-ink">
                  {PANTRY_COPY.bookConfirm}
                </button>
              </form>
            ) : (
              <form action={endPantryBookingAction}>
                <input type="hidden" name={PANTRY_FIELDS.bookingId} value={props.bookingId} />
                <button type="submit" className="btn btn-ink">
                  {PANTRY_COPY.endConfirm}
                </button>
              </form>
            )}
            <a href="/pantry" className="btn">
              {PANTRY_COPY.goBack}
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
