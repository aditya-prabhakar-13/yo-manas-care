import Link from "next/link";
import { redirect } from "next/navigation";
import { getCleanerSession } from "@/lib/auth";
import { getActiveCleaner } from "@/lib/cleaner-guard";
import { logoutCleanerAction } from "@/actions/cleaner-auth";
import { disableCleaningSlotAction, enableCleaningSlotAction } from "@/actions/cleaner-todo";
import { TopBar } from "@/components/TopBar";
import { getCleaningSchedule, safeExpirySweep } from "@/lib/cleaning-db";
import { getDaySlotStates } from "@/lib/cleaner-todo-db";
import { countCleanerUnread } from "@/lib/notifications-db";
import {
  CLEANER_FIELDS,
  CLEANER_NAV_LINKS,
  cleanerHref,
  dayTabs,
  parseCleanerDate,
  parseCleanerNotice,
  slotRows,
  type SlotRow,
} from "@/lib/cleaner-todo";

export const dynamic = "force-dynamic";

const ROW_TAG: Record<SlotRow["state"], { className: string; label: string }> = {
  open: { className: "tag tag-lime", label: "Open" },
  booked: { className: "tag tag-pink", label: "Booked" },
  disabled: { className: "tag tag-ink", label: "Closed" },
  past: { className: "tag", label: "Past" },
};

/**
 * Cleaner slot availability (REQ-49, REQ-50, NFR-11, NFR-12).
 *
 * Server component, no client JS. Every generated slot of the chosen day as
 * Open, Booked (room key only), Closed (and by whom) or Past. Closing or
 * reopening a slot is hostel-wide and offered only by `slotRows`: a booked
 * slot is never closed here, it links to its booking on the To-do list.
 * The expiry sweep runs before any read. Never shows roll numbers.
 */
export default async function CleanerSlotsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getCleanerSession();
  if (!session) redirect("/cleaner/login");

  // Deactivated (but role-valid) account: do NOT redirect to /cleaner/login:
  // the middleware would bounce it straight back here (loop).
  const cleaner = await getActiveCleaner();
  if (!cleaner) {
    return (
      <>
        <TopBar
          area="Cleaning"
          home="/cleaner"
          logout={logoutCleanerAction}
          meta={<strong>{session.username}</strong>}
        />
        <main id="main" className="page">
          <div className="wrap wrap-s">
            <div className="alert alert-error" role="alert">
              <strong>Account not active</strong>
              Ask the hostel office to reactivate your cleaner account.
            </div>
          </div>
        </main>
      </>
    );
  }

  // Expire anything past its day end BEFORE reading the slots.
  // Three database round trips instead of five: the schedule (which the sweep
  // never changes) loads while the sweep runs, then the slot states and the
  // unread count load together. The no-op `.catch` only stops an early
  // rejection being reported as unhandled; the real `await` below still throws.
  const now = new Date();
  const schedulePromise = getCleaningSchedule();
  schedulePromise.catch(() => {});
  await safeExpirySweep(now);

  const [sp, schedule] = await Promise.all([searchParams, schedulePromise]);
  const date = parseCleanerDate(sp.d, now, schedule);
  const statesPromise = getDaySlotStates(date);
  statesPromise.catch(() => {});
  // The nav bell's badge; a failed count just shows no badge.
  const unread = await countCleanerUnread(cleaner.cleanerUserId).catch(() => 0);
  const { held, disabled } = await statesPromise;
  const rows = slotRows({ date, schedule, now, held, disabled });
  const notice = parseCleanerNotice(sp);
  const tabs = dayTabs(now, schedule, date, "slots");

  return (
    <>
      <TopBar
        area="Cleaning"
        home="/cleaner"
        links={CLEANER_NAV_LINKS}
        current="/cleaner/slots"
        unread={unread}
        logout={logoutCleanerAction}
        meta={<strong>{cleaner.displayName}</strong>}
      />
      <main id="main" className="page">
        <div className="wrap wrap-s">
          <div className="page-head">
            <div>
              <h1>Slots</h1>
              <p>
                Closing a slot stops new bookings for the whole hostel. A booked slot must be
                cancelled on the To-do list first.
              </p>
            </div>
          </div>

          <nav className="cl-days" aria-label="Day">
            {tabs.map((t) => (
              <Link key={t.date} href={t.href} aria-current={t.current ? "page" : undefined}>
                {t.label}
              </Link>
            ))}
          </nav>

          {notice && (
            <div
              className={notice.tone === "success" ? "alert alert-success" : "alert alert-error"}
              role={notice.tone === "success" ? "status" : "alert"}
            >
              <div className="row between">
                <span>{notice.text}</span>
                <Link href={cleanerHref("slots", { date })} className="btn btn-quiet btn-sm">
                  Dismiss
                </Link>
              </div>
            </div>
          )}

          {rows.length === 0 ? (
            <div className="empty">Not a working day. There are no slots.</div>
          ) : (
            <ul className="cl-slots">
              {rows.map((row) => (
                <li key={row.iso} className="cl-slot">
                  <strong>{row.label}</strong>
                  <span className={ROW_TAG[row.state].className}>{ROW_TAG[row.state].label}</span>
                  {row.roomKey !== undefined && <span>{row.roomKey}</span>}
                  {row.disabledBy !== undefined && <span>Closed by {row.disabledBy}</span>}
                  {row.action === "disable" ? (
                    <form action={disableCleaningSlotAction}>
                      <input type="hidden" name={CLEANER_FIELDS.slot} value={row.iso} />
                      <input type="hidden" name={CLEANER_FIELDS.date} value={date} />
                      <button type="submit" className="btn">
                        Close slot
                      </button>
                    </form>
                  ) : row.action === "enable" ? (
                    <form action={enableCleaningSlotAction}>
                      <input type="hidden" name={CLEANER_FIELDS.slot} value={row.iso} />
                      <input type="hidden" name={CLEANER_FIELDS.date} value={date} />
                      <button type="submit" className="btn btn-ink">
                        Open slot
                      </button>
                    </form>
                  ) : row.state === "booked" && row.requestId !== undefined ? (
                    <a className="btn btn-quiet" href={cleanerHref("todo", { date, open: row.requestId })}>
                      Open in To-do
                    </a>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </main>
    </>
  );
}
