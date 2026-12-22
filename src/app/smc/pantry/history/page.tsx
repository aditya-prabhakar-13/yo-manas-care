import { redirect } from "next/navigation";
import { getSmcSession } from "@/lib/auth";
import { getActiveSmcUser } from "@/lib/smc-guard";
import { logoutSmcAction } from "@/actions/smc-auth";
import { TopBar } from "@/components/TopBar";
import { PantryHistoryFilters } from "@/components/pantry/PantryHistoryFilters";
import { PantryHistoryTable } from "@/components/pantry/PantryHistoryTable";
import { PantryPager } from "@/components/pantry/PantryPager";
import { SMC_NAV_LINKS } from "@/lib/smc-cleaning";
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

export const dynamic = "force-dynamic";

// SMC pantry history (SPEC v4.0): guard, active check, then one filtered read. No client JS.
export default async function SmcPantryHistoryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getSmcSession();
  if (!session) redirect("/smc");

  const bar = () => <TopBar area="SMC" home="/smc" links={SMC_NAV_LINKS} current={PANTRY_STAFF_PATHS.smc} logout={logoutSmcAction} />;

  const smc = await getActiveSmcUser();
  if (!smc) {
    return (
      <>
        {bar()}
        <main id="main" className="page">
          <div className="wrap wrap-s">
            <div className="alert alert-error" role="alert">
              <strong>{C.inactiveTitle}</strong>
              {C.inactiveSmc}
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
      {bar()}
      <main id="main" className="page">
        <div className="wrap wrap-m stack-l">
          <div className="page-head">
            <div>
              <h1>{H.smcTitle}</h1>
              <p>{H.intro}</p>
            </div>
          </div>
          {body}
          <a href={PANTRY_STAFF_PATHS.smc} className="btn btn-quiet">{H.back}</a>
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
        <a href={PANTRY_STAFF_HISTORY_PATHS.smc} className="btn">{H.tryAgain}</a>
      </>
    );
  }

  const pager = pagerOf({ page, total: data.total, size: PANTRY_HISTORY_PAGE_SIZE });

  return shell(
    <>
      <PantryHistoryFilters role="smc" filters={filters} ignored={ignored} />
      <p className="muted">{foundLine(data.total, page, pager.totalPages)}</p>
      {data.rows.length > 0 ? (
        <PantryHistoryTable rows={pantryStaffHistoryRows(data.rows, now)} />
      ) : pager.pastEnd ? (
        <div className="empty">
          {H.pastEnd} <a href={pantryHistoryHref("smc", filters)} className="btn">{H.firstPage}</a>
        </div>
      ) : (
        <div className="empty">{hasPantryHistoryFilters(filters) ? H.emptyFiltered : H.empty}</div>
      )}
      <PantryPager pager={pager} hrefOf={(p) => pantryHistoryHref("smc", filters, p)} />
    </>
  );
}
