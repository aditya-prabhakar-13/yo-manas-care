import { redirect } from "next/navigation";
import { getVerifiedBoarderSession } from "@/lib/boarder-guard";
import {
  getCleaningSchedule,
  getCleaningStudent,
  getLastCompletedDoneAt,
  getOpenRoomRequest,
  getSlotOccupancy,
  listRoomHistory,
  listRoomOccupants,
  safeExpirySweep,
} from "@/lib/cleaning-db";
import {
  bookableDays,
  cleaningErrorMessage,
  eligibilityView,
  formatIstDayLabel,
  formatIstDayMonth,
  formatSlotRange,
  historyDetail,
  horizonWindow,
} from "@/lib/cleaning-boarder";
import {
  addDaysIST,
  displayStatus,
  eligibleDate,
  istDateOf,
  parseSlotParam,
  type CleaningStatus,
} from "@/lib/cleaning-rules";
import { countStudentUnread } from "@/lib/notifications-db";
import { TopBar } from "@/components/TopBar";
import { NotificationBell } from "@/components/NotificationBell";
import { BookingForm } from "./BookingForm";
import { RoomStatus } from "./RoomStatus";

export const dynamic = "force-dynamic";

// Boarder room cleaning (REQ-44 to REQ-46, NFR-12): server only, no scripts.
// The room comes from the fresh roster row, never the session snapshot.
export default async function CleaningPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getVerifiedBoarderSession();
  if (!session) redirect("/login");

  const now = new Date();
  await safeExpirySweep(now);
  const [student, schedule] = await Promise.all([getCleaningStudent(session.studentId), getCleaningSchedule()]);

  const shell = (body: React.ReactNode) => (
    <>
      <TopBar area="Room cleaning" links={[{ href: "/", label: "Home" }]} />
      <main id="main" className="page">
        <div className="wrap wrap-m stack-l">{body}</div>
      </main>
    </>
  );

  if (!student || !student.isActive) {
    return shell(
      <div className="alert alert-error" role="alert">
        <strong>Account not active</strong>Please contact the hostel office.
      </div>
    );
  }

  const win = horizonWindow(now, schedule);
  const [occupants, open, history, lastDone, occ, unread] = await Promise.all([
    listRoomOccupants(student.roomKey),
    getOpenRoomRequest(student.roomKey),
    listRoomHistory(student.roomKey),
    getLastCompletedDoneAt(student.roomKey),
    getSlotOccupancy(win.from, win.to),
    countStudentUnread(student.id).catch(() => 0),
  ]);

  const today = istDateOf(now);
  const eligible = eligibleDate(lastDone);
  const elig = eligibilityView(eligible, today, Boolean(open));
  const q = await searchParams;
  const error = cleaningErrorMessage(q.error);
  const booked = q.booked === "1";
  const cancelled = q.cancelled === "1";
  const approved = q.approved === "1";
  const confirmCancel = q.confirm === "cancel";
  const preselect = parseSlotParam(q.slot);

  let booking: React.ReactNode;
  if (open) {
    booking = <RoomStatus request={open} now={now} confirmCancel={confirmCancel} />;
  } else if (!elig.eligibleNow && eligible !== null && eligible > addDaysIST(today, schedule.horizonDays)) {
    booking = (
      <div className="panel">
        <p>Your room can book a cleaning from {formatIstDayMonth(eligible)}.</p>
      </div>
    );
  } else {
    booking = (
      <>
        {!elig.eligibleNow && eligible !== null && (
          <p className="cl-note">Only dates from {formatIstDayMonth(eligible)} are shown.</p>
        )}
        <BookingForm
          days={bookableDays({ now, schedule, disabled: occ.disabled, held: occ.held, eligible })}
          savedPhone={student.phone}
          preselect={preselect?.toISOString() ?? null}
        />
      </>
    );
  }

  return shell(
    <>
      <div className="page-head">
        <div>
          <h1>Room cleaning</h1>
          <p>Room {student.roomKey}</p>
        </div>
        <NotificationBell href="/cleaning/notifications" count={unread} className="btn btn-quiet" />
      </div>

      {booked && (
        <div className="alert alert-success" role="status">
          <strong>Slot booked</strong>Your roommates can see this booking too.
        </div>
      )}
      {cancelled && (
        <div className="alert alert-success" role="status">
          <strong>Booking cancelled</strong>The slot is free again.
        </div>
      )}
      {approved && (
        <div className="alert alert-success" role="status">
          <strong>Cleaning approved</strong>Thank you for confirming.
        </div>
      )}
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <section className="card" aria-labelledby="room-title">
        <div className="card-head">
          <h2 id="room-title">Your room</h2>
        </div>
        <dl className="kv">
          <div>
            <dt>Room</dt>
            <dd>{student.roomKey}</dd>
          </div>
          <div>
            <dt>Occupants</dt>
            <dd>{occupants.map((o) => (o.id === student.id ? `${o.name} (you)` : o.name)).join(", ")}</dd>
          </div>
          <div>
            <dt>Cleaning</dt>
            <dd>{elig.text}</dd>
          </div>
        </dl>
      </section>

      {booking}

      <section className="card" aria-labelledby="hist-title">
        <div className="card-head">
          <h2 id="hist-title">History</h2>
        </div>
        {history.length === 0 ? (
          <div className="empty">No cleanings for this room yet.</div>
        ) : (
          <ul className="lines">
            {history.map((r) => {
              const detail = historyDetail(r.status, r.denyReason);
              return (
                <li key={r.id}>
                  <span>
                    {formatIstDayLabel(istDateOf(r.slotStart), today)}, {formatSlotRange(r.slotStart)}
                    {detail && <span className="small muted cl-sub">{detail}</span>}
                  </span>
                  <span className="tag">{displayStatus(r.status as CleaningStatus, r.slotStart, now)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
