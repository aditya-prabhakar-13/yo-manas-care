import Link from "next/link";
import { redirect } from "next/navigation";
import { getCleanerSession } from "@/lib/auth";
import { getActiveCleaner } from "@/lib/cleaner-guard";
import { logoutCleanerAction } from "@/actions/cleaner-auth";
import { TopBar } from "@/components/TopBar";
import { safeExpirySweep } from "@/lib/cleaning-db";
import { listCleanerNotifications, markNotificationsRead } from "@/lib/notifications-db";
import { CLEANER_NAV_LINKS } from "@/lib/cleaner-todo";
import {
  hasUnread,
  latestId,
  notificationText,
  notificationTime,
} from "@/lib/cleaning-notifications";
import { istDateOf } from "@/lib/cleaning-rules";

export const dynamic = "force-dynamic";

/**
 * Cleaner notifications (REQ-52, NFR-11, NFR-12).
 *
 * Server component, no client JS. The signed-in cleaner's own notifications
 * (new bookings, boarder cancellations, approvals by a boarder or SMC),
 * newest first. The cleaner id comes from the verified session only. Copy
 * carries the room key and slot only: no names, contact numbers or roll
 * numbers.
 * Opening this page marks what it lists as read, bounded by the newest listed
 * id, so a notification that arrives meanwhile stays unread. Links to this
 * page are plain <a> (no prefetch), and nothing here refreshes it live.
 */
export default async function CleanerNotificationsPage() {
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

  // Expire anything past its day end BEFORE reading the list.
  const now = new Date();
  await safeExpirySweep(now);
  const rows = await listCleanerNotifications(cleaner.cleanerUserId);
  const today = istDateOf(now);

  // Rendered from `rows` (read before this update), so this visit still tags them New.
  // The nav bell gets no `unread` (no badge): every listed row is read once this
  // page is open, and the New tags already show which were unread.
  const upToId = latestId(rows);
  if (hasUnread(rows) && upToId !== null) {
    try {
      await markNotificationsRead({ recipient: "cleaner", recipientId: cleaner.cleanerUserId, upToId, now });
    } catch (err) {
      console.error("[cleaner] mark notifications read failed:", err);
    }
  }

  return (
    <>
      <TopBar
        area="Cleaning"
        home="/cleaner"
        links={CLEANER_NAV_LINKS}
        current="/cleaner/notifications"
        logout={logoutCleanerAction}
        meta={<strong>{cleaner.displayName}</strong>}
      />
      <main id="main" className="page">
        <div className="wrap wrap-s stack-l">
          <div className="page-head">
            <div>
              <h1>Notifications</h1>
              <p>New bookings, cancellations and approvals for the rooms you clean.</p>
            </div>
          </div>

          {rows.length === 0 ? (
            <div className="empty">No notifications yet.</div>
          ) : (
            <ul className="lines">
              {rows.map((row) => (
                <li key={row.id}>
                  <span>
                    {notificationText(row, "cleaner", today)}
                    <span className="small muted cl-sub">{notificationTime(row.createdAt, today)}</span>
                  </span>
                  {row.readAt === null && <span className="tag tag-pink">New</span>}
                </li>
              ))}
            </ul>
          )}

          <Link href="/cleaner" className="btn btn-quiet">
            Back to To-do
          </Link>
        </div>
      </main>
    </>
  );
}
