import { redirect } from "next/navigation";
import { getActiveAdmin, getVerifiedAdminSession } from "@/lib/admin-guard";
import { PantryAdminTabs } from "@/components/pantry/PantryAdminTabs";
import { PantryPager } from "@/components/pantry/PantryPager";
import { listPantryAudit } from "@/lib/pantry-history-db";
import { PANTRY_STAFF_COPY as C } from "@/lib/pantry-staff";
import { PANTRY_AUDIT_ACTION_LIST, PANTRY_AUDIT_LABELS, PANTRY_AUDIT_PAGE_SIZE, PANTRY_AUDIT_PATH, PANTRY_HISTORY_COPY as H, pagerOf, pantryAuditHref, pantryAuditRows, parsePageParam, parsePantryAuditAction } from "@/lib/pantry-history";
import { AdminNav } from "../../AdminNav";

export const dynamic = "force-dynamic";

// Admin pantry audit log (SPEC v4.0); details are text.
export default async function AdminPantryAuditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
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

  const sp = await searchParams;
  const action = parsePantryAuditAction(sp.action);
  const { page } = parsePageParam(sp.page);

  const shell = (body: React.ReactNode) => (
    <>
      <AdminNav currentPath="/admin/pantry" session={session} />
      <main id="main" className="page">
        <div className="wrap wrap-m stack-l">
          <div className="page-head"><h1>{H.auditTitle}</h1></div>
          <PantryAdminTabs current={PANTRY_AUDIT_PATH} />
          {body}
        </div>
      </main>
    </>
  );

  let data;
  try {
    data = await listPantryAudit({ action, page });
  } catch (err) {
    console.error("[pantry] audit load failed:", err);
    return shell(
      <>
        <div className="alert alert-error" role="alert"><strong>{H.loadErrorTitle}</strong>{H.loadErrorBody}</div>
        <a href={PANTRY_AUDIT_PATH} className="btn">{H.tryAgain}</a>
      </>
    );
  }

  const pager = pagerOf({ page, total: data.total, size: PANTRY_AUDIT_PAGE_SIZE });

  return shell(
    <>
      <nav aria-label="Filter by action" className="row">
        {[null, ...PANTRY_AUDIT_ACTION_LIST].map((v) => (
          <a key={v ?? "all"} href={pantryAuditHref(v)} className={v === action ? "btn btn-sm btn-ink" : "btn btn-sm"} aria-current={v === action ? "page" : undefined}>{v ? PANTRY_AUDIT_LABELS[v] : H.allActions}</a>
        ))}
      </nav>
      {data.rows.length > 0 ? (
        <div className="table-wrap"><table>
          <thead><tr>{Object.values(H.auditHeads).map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>
            {pantryAuditRows(data.rows, new Date()).map((r) => (
              <tr key={r.id}><td className="nowrap">{r.when}</td><td>{r.actionLabel}</td><td>{r.by}</td><td className="mono">{r.target}</td><td>{r.detail || <span className="muted">{H.none}</span>}</td></tr>
            ))}
          </tbody>
        </table></div>
      ) : pager.pastEnd ? (
        <div className="empty">{H.pastEnd} <a href={pantryAuditHref(action)} className="btn">{H.firstPage}</a></div>
      ) : (
        <div className="empty">{H.auditEmpty}</div>
      )}
      <PantryPager pager={pager} hrefOf={(p) => pantryAuditHref(action, p)} />
    </>
  );
}
