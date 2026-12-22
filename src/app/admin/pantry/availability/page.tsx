import { redirect } from "next/navigation";
import { getActiveAdmin, getVerifiedAdminSession } from "@/lib/admin-guard";
import { PantryAdminTabs } from "@/components/pantry/PantryAdminTabs";
import { PantryPager } from "@/components/pantry/PantryPager";
import { listPantryAvailabilityEvents } from "@/lib/pantry-history-db";
import { PANTRY_STAFF_COPY as C } from "@/lib/pantry-staff";
import { PANTRY_AVAILABILITY_PATH, PANTRY_EVENTS_PAGE_SIZE, PANTRY_HISTORY_COPY as H, pagerOf, pantryEventRows, pantryEventsHref, parsePageParam } from "@/lib/pantry-history";
import { AdminNav } from "../../AdminNav";

export const dynamic = "force-dynamic";

// Admin availability history (SPEC v4.0): every Disable and Enable.
export default async function AdminPantryAvailabilityPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getVerifiedAdminSession();
  if (!session) redirect("/admin/login");

  const admin = await getActiveAdmin();
  if (!admin) {
    return (
      <>
        <AdminNav currentPath="/admin/pantry" session={session} />
        <main id="main" className="page">
          <div className="wrap wrap-s">
            <div className="alert alert-error" role="alert"><strong>{C.inactiveTitle}</strong>{C.inactiveAdmin}</div>
          </div>
        </main>
      </>
    );
  }

  const { page, ignored } = parsePageParam((await searchParams).page);

  const shell = (body: React.ReactNode) => (
    <>
      <AdminNav currentPath="/admin/pantry" session={session} />
      <main id="main" className="page">
        <div className="wrap wrap-m stack-l">
          <div className="page-head"><h1>{H.eventsTitle}</h1></div>
          <PantryAdminTabs current={PANTRY_AVAILABILITY_PATH} />
          {body}
        </div>
      </main>
    </>
  );

  let data;
  try {
    data = await listPantryAvailabilityEvents(page);
  } catch (err) {
    console.error("[pantry] availability load failed:", err);
    return shell(
      <>
        <div className="alert alert-error" role="alert"><strong>{H.loadErrorTitle}</strong>{H.loadErrorBody}</div>
        <a href={PANTRY_AVAILABILITY_PATH} className="btn">{H.tryAgain}</a>
      </>
    );
  }

  const pager = pagerOf({ page, total: data.total, size: PANTRY_EVENTS_PAGE_SIZE });

  return shell(
    <>
      {ignored && (
        <div className="alert alert-error small" role="status">
          <strong>{H.ignoredTitle}</strong>
          page
        </div>
      )}
      {data.rows.length > 0 ? (
        <div className="table-wrap"><table>
          <thead><tr>{Object.values(H.eventHeads).map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>
            {pantryEventRows(data.rows, new Date()).map((r) => (
              <tr key={r.id}><td className="nowrap">{r.when}</td><td><span className={r.tagClass}>{r.actionLabel}</span></td><td>{r.reason ?? <span className="muted">{H.none}</span>}</td><td>{r.by}</td></tr>
            ))}
          </tbody>
        </table></div>
      ) : pager.pastEnd ? (
        <div className="empty">{H.pastEnd} <a href={pantryEventsHref()} className="btn">{H.firstPage}</a></div>
      ) : (
        <div className="empty">{H.eventsEmpty}</div>
      )}
      <PantryPager pager={pager} hrefOf={(p) => pantryEventsHref(p)} />
    </>
  );
}
