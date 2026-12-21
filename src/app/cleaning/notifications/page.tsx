import { redirect } from "next/navigation";
import { getVerifiedBoarderSession } from "@/lib/boarder-guard";
import { getCleaningStudent, safeExpirySweep } from "@/lib/cleaning-db";
import { listStudentNotifications, markNotificationsRead } from "@/lib/notifications-db";
import {
  NOTIFICATION_PATHS,
  hasUnread,
  latestId,
  notificationText,
  notificationTime,
} from "@/lib/cleaning-notifications";
import { istDateOf } from "@/lib/cleaning-rules";
import { TopBar } from "@/components/TopBar";

export const dynamic = "force-dynamic";

// Boarder cleaning notifications (REQ-52): the fresh roster room only, newest first.
// Opening this page marks what it lists as read, bounded by the newest listed id, so a
// notification that arrives meanwhile stays unread. Links to this page are plain <a> (no prefetch).
export default async function CleaningNotificationsPage() {
  const session = await getVerifiedBoarderSession();
  if (!session) redirect("/login");

  const now = new Date();
  await safeExpirySweep(now);
  const student = await getCleaningStudent(session.studentId);

  const shell = (body: React.ReactNode) => (
    <>
      <TopBar
        area="Room cleaning"
        links={[
          { href: "/", label: "Home" },
          { href: "/cleaning", label: "Room cleaning" },
        ]}
        current={NOTIFICATION_PATHS.student}
      />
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

  const rows = await listStudentNotifications(student.id);
  const today = istDateOf(now);

  // Rendered from `rows` (read before this update), so this visit still tags them New.
  const upToId = latestId(rows);
  if (hasUnread(rows) && upToId !== null) {
    try {
      await markNotificationsRead({ recipient: "student", recipientId: student.id, upToId, now });
    } catch (err) {
      console.error("[cleaning] mark notifications read failed:", err);
    }
  }

  return shell(
    <>
      <div className="page-head">
        <div>
          <h1>Notifications</h1>
          <p>Room {student.roomKey}</p>
        </div>
      </div>

      <section className="card" aria-labelledby="notes-title">
        <div className="card-head">
          <h2 id="notes-title">Room cleaning updates</h2>
        </div>
        {rows.length === 0 ? (
          <div className="empty">No notifications yet.</div>
        ) : (
          <ul className="lines">
            {rows.map((row) => (
              <li key={row.id}>
                <span>
                  {notificationText(row, "student", today)}
                  <span className="small muted cl-sub">{notificationTime(row.createdAt, today)}</span>
                </span>
                {row.readAt === null && <span className="tag tag-pink">New</span>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <a href="/cleaning" className="btn btn-quiet">
        Back to room cleaning
      </a>
    </>
  );
}
