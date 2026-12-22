import { redirect } from "next/navigation";
import { getVerifiedBoarderSession } from "@/lib/boarder-guard";
import { getPantryStatus, markPantryNotificationsRead } from "@/lib/pantry-db";
import { getOwnPantryBooking, listOwnPantryBookings, listPantryNotices, pantryStudentIsActive } from "@/lib/pantry-boarder-db";
import {
  PANTRY_COPY, buildPantryBoarderView, endedBookingView, noticeMarkReadUpTo, pantryConfirmOf,
  pantryHistoryLimitNote, pantryHistoryRows, pantryNoticeRows, pantryNoticeSince, pantryPageError,
} from "@/lib/pantry-boarder";
import { parsePantryRef } from "@/lib/pantry-rules";
import { formatIstTime } from "@/lib/cleaning-rules";
import { TopBar } from "@/components/TopBar";
import { CleanerLiveRefresh } from "@/components/cleaner/CleanerLiveRefresh";
import { ConfirmDialog } from "./ConfirmDialog";
import { EndedCard, PantryState } from "./PantryState";
import { PantryHistory } from "./PantryHistory";
import { PantryNotices } from "./PantryNotices";

export const dynamic = "force-dynamic";

// Boarder pantry (SPEC v4.0): server only; the 20 s refresh is the only client JS.
// One read per load, then mark read; confirm dialogs open from ?confirm= links (no JS).
export default async function PantryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getVerifiedBoarderSession();
  if (!session) redirect("/login");

  const now = new Date();
  const q = await searchParams;
  const endedId = parsePantryRef(q.ended);
  const confirm = pantryConfirmOf(q.confirm);

  const shell = (body: React.ReactNode) => (
    <>
      <TopBar area="Pantry booking" links={[{ href: "/", label: "Home" }]} />
      <main id="main" className="page">
        <div className="wrap wrap-m stack-l">
          <div className="page-head">
            <div>
              <h1>{PANTRY_COPY.title}</h1>
              <p>Updated {formatIstTime(now)}. This page refreshes by itself while open.</p>
            </div>
          </div>
          <CleanerLiveRefresh />
          {body}
        </div>
      </main>
    </>
  );

  let data;
  try {
    data = await Promise.all([
      pantryStudentIsActive(session.studentId),
      getPantryStatus(),
      listOwnPantryBookings(session.studentId),
      endedId === null ? Promise.resolve(null) : getOwnPantryBooking(session.studentId, endedId),
      listPantryNotices(session.studentId, pantryNoticeSince(now)),
    ]);
  } catch (err) {
    console.error("[pantry] page load failed:", err);
    return shell(
      <>
        <div className="alert alert-error" role="alert">
          <strong>{PANTRY_COPY.loadErrorTitle}</strong>
          {PANTRY_COPY.loadErrorBody}
        </div>
        <a href="/pantry" className="btn">{PANTRY_COPY.tryAgain}</a>
      </>
    );
  }
  const [studentActive, status, history, ended, notices] = data;
  const upTo = noticeMarkReadUpTo(notices);
  if (upTo !== null) await markPantryNotificationsRead({ studentId: session.studentId, upToId: upTo, now }).catch((err) => console.error("[pantry] mark read failed:", err));

  const view = buildPantryBoarderView({ status, studentId: session.studentId, studentActive, now });
  const error = pantryPageError(q.error);
  const endedRow = endedBookingView(ended, now);

  return shell(
    <>
      {!studentActive && (
        <div className="alert alert-error" role="alert">
          <strong>{PANTRY_COPY.inactiveTitle}</strong>
          {PANTRY_COPY.inactiveBody}
        </div>
      )}
      {q.booked === "1" && view.state.kind === "own" && (
        <div className="alert alert-success" role="status">
          <strong>{PANTRY_COPY.bookedTitle}</strong>
          {PANTRY_COPY.bookedBody}
        </div>
      )}
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      <PantryNotices rows={pantryNoticeRows(notices, now)} />
      {view.disabledNote && <p className="pa-note">{view.disabledNote}</p>}

      <PantryState view={view} />
      {endedRow && <EndedCard row={endedRow} />}
      <PantryHistory rows={pantryHistoryRows(history, now)} note={pantryHistoryLimitNote(history.length)} />

      {confirm === "book" && view.canBook && <ConfirmDialog kind="book" />}
      {confirm === "end" && view.state.kind === "own" && <ConfirmDialog kind="end" bookingId={view.state.booking.id} />}
    </>
  );
}
