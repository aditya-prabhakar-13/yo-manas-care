import { redirect } from "next/navigation";
import { getActiveAdmin, getVerifiedAdminSession } from "@/lib/admin-guard";
import { PantryHistoryFilters } from "@/components/pantry/PantryHistoryFilters";
import { PantryHistoryTable } from "@/components/pantry/PantryHistoryTable";
import { PantryPager } from "@/components/pantry/PantryPager";
import { PantryAdminTabs } from "@/components/pantry/PantryAdminTabs";
import { listPantryBookingHistory } from "@/lib/pantry-history-db";
import { PANTRY_STAFF_COPY as C, PANTRY_STAFF_HISTORY_PATHS, PANTRY_STAFF_PATHS } from "@/lib/pantry-staff";
import {
  PANTRY_HISTORY_COPY as H,
  PANTRY_HISTORY_PAGE_SIZE,
  foundLine,
  hasPantryHistoryFilters,
  pagerOf,
  pantryHistoryHref,
  pantryStaffHistoryRows,
  parsePantryHistoryFilters,
} from "@/lib/pantry-history";
import { AdminNav } from "../../AdminNav";

export const dynamic = "force-dynamic";

// Admin pantry history (SPEC v4.0): guard, active check, then one filtered read. No client JS.
export default async function AdminPantryHistoryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getVerifiedAdminSession();
  if (!session) redirect("/admin/login");

  const admin = await getActiveAdmin();
  if (!admin) {
    return (
      <>
        <AdminNav currentPath="/admin/pantry" session={session} />
        <main id="main" className="page">
          <div className="wrap wrap-s">
            <div className="alert alert-error" role="alert">
              <strong>{C.inactiveTitle}</strong>
              {C.inactiveAdmin}
            </div>
          </div>
        </main>
      </>
    );
  }

  const now = new Date();
  const { filters, page, ignored } = parsePantryHistoryFilters(await searchParams);

  const shell = (body: React.ReactNode) => (
    <>
      <AdminNav currentPath="/admin/pantry" session={session} />
      <main id="main" className="page">
        <div className="wrap wrap-m stack-l">
          <div className="page-head">
            <div>
              <h1>{H.adminTitle}</h1>
              <p>{H.intro}</p>
            </div>
          </div>
          <PantryAdminTabs current={PANTRY_STAFF_HISTORY_PATHS.admin} />
          {body}
          <a href={PANTRY_STAFF_PATHS.admin} className="btn btn-quiet">{H.back}</a>
        </div>
      </main>
    </>
  );

  let data;
  try {
    data = await listPantryBookingHistory(filters, page);
  } catch (err) {
    console.error("[pantry] history load failed:", err);
    return shell(
      <>
        <div className="alert alert-error" role="alert">
          <strong>{H.loadErrorTitle}</strong>
          {H.loadErrorBody}
        </div>
        <a href={PANTRY_STAFF_HISTORY_PATHS.admin} className="btn">{H.tryAgain}</a>
      </>
    );
  }

  const pager = pagerOf({ page, total: data.total, size: PANTRY_HISTORY_PAGE_SIZE });

  return shell(
    <>
      <PantryHistoryFilters role="admin" filters={filters} ignored={ignored} />
      <p className="muted">{foundLine(data.total, page, pager.totalPages)}</p>
      {data.rows.length > 0 ? (
        <PantryHistoryTable rows={pantryStaffHistoryRows(data.rows, now)} />
      ) : pager.pastEnd ? (
        <div className="empty">
          {H.pastEnd} <a href={pantryHistoryHref("admin", filters)} className="btn">{H.firstPage}</a>
        </div>
      ) : (
        <div className="empty">{hasPantryHistoryFilters(filters) ? H.emptyFiltered : H.empty}</div>
      )}
      <PantryPager pager={pager} hrefOf={(p) => pantryHistoryHref("admin", filters, p)} />
    </>
  );
}
