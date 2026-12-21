import Link from "next/link";
import { redirect } from "next/navigation";
import { getCleanerSession } from "@/lib/auth";
import { getActiveCleaner } from "@/lib/cleaner-guard";
import { logoutCleanerAction } from "@/actions/cleaner-auth";
import { TopBar } from "@/components/TopBar";
import { CleanerLiveRefresh } from "@/components/cleaner/CleanerLiveRefresh";
import { getCleaningSchedule, safeExpirySweep } from "@/lib/cleaning-db";
import { listCleanerDay } from "@/lib/cleaner-todo-db";
import { countCleanerUnread } from "@/lib/notifications-db";
import {
  CLEANER_NAV_LINKS,
  cleanerHref,
  dayTabs,
  parseCleanerDate,
  parseCleanerNotice,
  parseOpenId,
} from "@/lib/cleaner-todo";
import { formatIstTime, generateSlots } from "@/lib/cleaning-rules";
import { TodoItem } from "./TodoItem";

export const dynamic = "force-dynamic";

/**
 * Cleaner To-do (REQ-47, REQ-48, REQ-50, NFR-11, NFR-12).
 *
 * Server component. Every request of the chosen day (today and the horizon)
 * in slot order, one native <details> accordion each (TodoItem). The expiry
 * sweep runs before any read. CleanerLiveRefresh is the page's only client
 * component. Never shows roll numbers.
 */
export default async function CleanerHomePage({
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

  // Expire anything past its day end BEFORE reading the list.
  // Three database round trips instead of five: the schedule (which the sweep
  // never changes) loads while the sweep runs, then the list and the unread
  // count load together. The no-op `.catch` only stops an early rejection
  // being reported as unhandled; the real `await` below still throws.
  const now = new Date();
  const schedulePromise = getCleaningSchedule();
  schedulePromise.catch(() => {});
  await safeExpirySweep(now);

  const [sp, schedule] = await Promise.all([searchParams, schedulePromise]);
  const date = parseCleanerDate(sp.d, now, schedule);
  const itemsPromise = listCleanerDay(date);
  itemsPromise.catch(() => {});
  const unread = await countCleanerUnread(cleaner.cleanerUserId).catch(() => 0);
  const items = await itemsPromise;
  const notice = parseCleanerNotice(sp);
  const openId = parseOpenId(sp.open);
  const denyId = parseOpenId(sp.deny);
  const tabs = dayTabs(now, schedule, date, "todo");
  const workingDay = generateSlots(date, schedule).length > 0;

  return (
    <>
      <TopBar
        area="Cleaning"
        home="/cleaner"
        links={CLEANER_NAV_LINKS}
        current="/cleaner"
        logout={logoutCleanerAction}
        meta={<strong>{cleaner.displayName}</strong>}
        unread={unread}
      />
      <main id="main" className="page">
        <div className="wrap wrap-s">
          <div className="page-head">
            <div>
              <h1>To-do</h1>
              <p>Updated {formatIstTime(now)}. This list refreshes by itself while open.</p>
            </div>
          </div>

          {/* The page's only client component */}
          <CleanerLiveRefresh />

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
                <Link href={cleanerHref("todo", { date })} className="btn btn-quiet btn-sm">
                  Dismiss
                </Link>
              </div>
            </div>
          )}

          {items.length === 0 ? (
            <div className="empty">{workingDay ? "No bookings for this day." : "Not a working day."}</div>
          ) : (
            <div className="cl-list">
              {items.map((item) => (
                <TodoItem
                  key={item.id}
                  item={item}
                  now={now}
                  date={date}
                  open={openId === item.id}
                  denyOpen={denyId === item.id}
                />
              ))}
            </div>
          )}
        </div>
      </main>
    </>
  );
}
