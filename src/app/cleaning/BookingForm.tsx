import { formatPhone, type BookableDay } from "@/lib/cleaning-boarder";
import { bookCleaningSlotAction } from "@/actions/cleaning-boarder";

// Plain form, no JS. The saved phone is never sent back: "saved" means use the server's copy.
// Choosing the saved number hides the input with CSS (.cl-phone in cleaning.css); the server ignores it anyway.
export function BookingForm({
  days,
  savedPhone,
  preselect,
}: {
  days: BookableDay[];
  savedPhone: string | null;
  preselect: string | null;
}) {
  const phoneInput = (
    <input
      id="phone"
      name="phone"
      type="text"
      inputMode="tel"
      autoComplete="tel"
      maxLength={16}
      required={!savedPhone}
      aria-describedby="phone-hint"
    />
  );
  return (
    <section className="card" aria-labelledby="book-title">
      <div className="card-head">
        <h2 id="book-title">Book a slot</h2>
      </div>
      {days.length === 0 ? (
        <div className="empty">No free slots right now. Check again later.</div>
      ) : (
        <form action={bookCleaningSlotAction} className="form">
          {days.map((day) => (
            <fieldset key={day.date} className="cl-day cl-pick">
              <legend>{day.label}</legend>
              <div className="seg">
                {day.slots.map((s) => (
                  <label key={s.iso}>
                    <input type="radio" name="slot" value={s.iso} required defaultChecked={s.iso === preselect} />
                    {s.label}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          {savedPhone ? (
            <div className="cl-phone">
              <fieldset className="cl-day">
                <legend>Contact number</legend>
                <div className="seg">
                  <label>
                    <input type="radio" name="phoneChoice" value="saved" />
                    {formatPhone(savedPhone)}
                  </label>
                  <label>
                    <input type="radio" name="phoneChoice" value="other" defaultChecked />
                    Different number
                  </label>
                </div>
              </fieldset>
              <div className="field cl-other">
                <label htmlFor="phone">Mobile number</label>
                {phoneInput}
                <span id="phone-hint" className="hint">
                  10-digit mobile, starts with 6 to 9. Saved for next time.
                </span>
              </div>
            </div>
          ) : (
            <div className="field">
              <label htmlFor="phone">Mobile number</label>
              {phoneInput}
              <span id="phone-hint" className="hint">
                10-digit mobile, starts with 6 to 9. Saved for next time. The cleaner may call you.
              </span>
            </div>
          )}
          <button type="submit" className="btn btn-primary btn-block">
            Book slot
          </button>
        </form>
      )}
    </section>
  );
}
