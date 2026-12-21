import Link from "next/link";
import { redirect } from "next/navigation";
import { getVerifiedAdminSession } from "@/lib/admin-guard";
import { ADMIN_BOOKINGS_PATH, adminStatusLabel, slotOverview, type SlotCell } from "@/lib/admin-cleaning";
import { getCleaningSchedule, safeExpirySweep } from "@/lib/cleaning-db";
import { getDaySlotStates } from "@/lib/cleaner-todo-db";
import { formatIstDayLabel, formatSlotRange } from "@/lib/cleaning-boarder";
import { horizonDates, istDateOf, isWorkingDay } from "@/lib/cleaning-rules";
import { AdminNav } from "../../AdminNav";
import { CleaningTabs } from "../CleaningTabs";

export const dynamic = "force-dynamic";

/**
 * Slot availability overview for admins (REQ-55, NFR-11).
 *
 * Server component, read only: one horizon day at a time. Free, booked (room
 * key and status only), disabled (and by whom) and past slots, plus bookings
 * or closures the current schedule no longer generates. Never shows who lives
 * in a room or any contact details.
 */

function CellState({ cell, now }: { cell: SlotCell; now: Date }) {
  if (cell.state === "booked") {
    return (
      <span className="row">
        <span className="tag tag-ink">Booked</span>
        <strong>{cell.roomKey}</strong>
        {cell.status !== null && <span>{adminStatusLabel(cell.status, cell.start, now)}</span>}
        {cell.requestId !== null && (
          <Link href={`${ADMIN_BOOKINGS_PATH}/${cell.requestId}`} className="btn btn-sm">
            Booking history
          </Link>
        )}
      </span>
    );
  }
  if (cell.state === "disabled") {
    return (
      <span className="row">
        <span className="tag tag-error">Disabled</span>
        <span>by {cell.disabledBy}</span>
      </span>
    );
  }
  if (cell.state === "past") return <span className="muted">Past</span>;
  return <span className="tag tag-lime">Free</span>;
}

export default async function AdminCleaningSlotsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Role-verified guard (NFR-08) before any read.
  const session = await getVerifiedAdminSession();
  if (!session) {
    redirect("/admin/login");
  }

  // Lazy expiry sweep first, so every slot state is current.
  const now = new Date();
  await safeExpirySweep(now);
  const schedule = await getCleaningSchedule();
  const dates = horizonDates(now, schedule);
  const today = istDateOf(now);

  // Only a horizon day is ever read; anything else shows today.
  const sp = await searchParams;
  const requested = typeof sp.date === "string" ? sp.date : null;
  const date = requested !== null && dates.includes(requested) ? requested : dates[0];

  const states = await getDaySlotStates(date);
  const { cells, counts } = slotOverview({
    date,
    schedule,
    held: states.held,
    disabled: states.disabled,
    now,
  });

  return (
    <>
      <AdminNav currentPath="/admin/cleaning" session={session} />
      <main id="main" className="page">
        <div className="wrap wrap-m">
          <div className="page-head">
            <div>
              <h1>Cleaning</h1>
              <p>Slot availability for the booking horizon. Cleaners close and reopen slots in their app. This view is read only.</p>
            </div>
          </div>

          <CleaningTabs current="/admin/cleaning/slots" />

          <div className="stack-l">
            <nav aria-label="Day" className="row">
              {dates.map((d) => {
                const isCurrent = d === date;
                return (
                  <Link
                    key={d}
                    href={`/admin/cleaning/slots?date=${d}`}
                    className={isCurrent ? "btn btn-sm btn-ink" : "btn btn-sm"}
                    aria-current={isCurrent ? "page" : undefined}
                  >
                    {formatIstDayLabel(d, today)}
                  </Link>
                );
              })}
            </nav>

            <dl className="stats">
              <div className="stat">
                <dt>Free</dt>
                <dd>{counts.free}</dd>
              </div>
              <div className="stat">
                <dt>Booked</dt>
                <dd>{counts.booked}</dd>
              </div>
              <div className="stat">
                <dt>Disabled</dt>
                <dd>{counts.disabled}</dd>
              </div>
              <div className="stat">
                <dt>Past</dt>
                <dd>{counts.past}</dd>
              </div>
            </dl>

            {cells.length === 0 ? (
              <div className="empty">
                {isWorkingDay(date, schedule.workingDaysMask) ? "No slots on this day." : "Not a working day."}
              </div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>State</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cells.map((cell) => (
                      <tr key={cell.start.getTime()}>
                        <td className="nowrap">{formatSlotRange(cell.start)}</td>
                        <td>
                          <div className="stack">
                            <CellState cell={cell} now={now} />
                            {cell.outsideSchedule && (
                              <span className="small muted">Outside the current schedule</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </main>
    </>
  );
}
