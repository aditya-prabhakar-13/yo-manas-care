import Link from "next/link";
import { redirect } from "next/navigation";
import { getVerifiedAdminSession } from "@/lib/admin-guard";
import { ADMIN_AUDIT_PAGE_SIZE, listCleaningAudit } from "@/lib/admin-cleaning-db";
import {
  ADMIN_AUDIT_PATH,
  ADMIN_BOOKINGS_PATH,
  CLEANING_AUDIT_ACTIONS,
  CLEANING_AUDIT_LABELS,
  adminAuditHref,
  parseAuditActionFilter,
} from "@/lib/admin-cleaning";
import { formatISTDateTime } from "@/lib/date-utils";
import { AdminNav } from "../../AdminNav";
import { CleaningTabs } from "../CleaningTabs";

export const dynamic = "force-dynamic";

const MAX_PAGE = 1000;

/** Digits only, 1 to MAX_PAGE; anything else is page 1. */
function parsePage(v: string | string[] | undefined): number {
  if (typeof v !== "string" || !/^\d{1,4}$/.test(v)) return 1;
  const n = Number(v);
  return n >= 1 && n <= MAX_PAGE ? n : 1;
}

/**
 * Cleaning audit log for admins (REQ-55, NFR-11).
 *
 * Server component, read only: cleaner account changes, SMC decisions on
 * cleanings and schedule changes, newest first, 50 a page. The action filter
 * only ever reaches the query through parseAuditActionFilter. Details are
 * rendered as stored text, never as HTML.
 */
export default async function AdminCleaningAuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Role-verified guard (NFR-08) before any read.
  const session = await getVerifiedAdminSession();
  if (!session) {
    redirect("/admin/login");
  }

  const sp = await searchParams;
  const action = parseAuditActionFilter(typeof sp.action === "string" ? sp.action : null);
  const page = parsePage(sp.page);

  const { rows, total } = await listCleaningAudit({ action, page });
  const totalPages = Math.max(1, Math.ceil(total / ADMIN_AUDIT_PAGE_SIZE));

  const filters: Array<{ value: string | null; label: string }> = [
    { value: null, label: "All actions" },
    ...CLEANING_AUDIT_ACTIONS.map((a) => ({ value: a, label: CLEANING_AUDIT_LABELS[a] ?? a })),
  ];

  return (
    <>
      <AdminNav currentPath="/admin/cleaning" session={session} />
      <main id="main" className="page">
        <div className="wrap wrap-m">
          <div className="page-head">
            <div>
              <h1>Cleaning</h1>
              <p>Changes to cleaner accounts, SMC decisions on cleanings and schedule changes.</p>
            </div>
          </div>

          <CleaningTabs current="/admin/cleaning/audit" />

          <div className="stack-l">
            <form method="get" action={ADMIN_AUDIT_PATH} className="row" aria-label="Filter by action">
              <label htmlFor="audit-action" className="label">
                Action
              </label>
              <select
                id="audit-action"
                name="action"
                defaultValue={action ?? ""}
                style={{ width: "auto", maxWidth: "100%" }}
              >
                {filters.map((f) => (
                  <option key={f.value ?? "all"} value={f.value ?? ""}>
                    {f.label}
                  </option>
                ))}
              </select>
              <button type="submit" className="btn btn-ink">
                Apply
              </button>
              {action !== null && (
                <Link href={adminAuditHref(null)} className="btn">
                  Clear
                </Link>
              )}
            </form>

            <p className="muted">
              {total} entries found. Page {page} of {totalPages}.
            </p>

            {rows.length === 0 ? (
              <div className="empty">No cleaning audit entries yet.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Time (IST)</th>
                      <th>Actor</th>
                      <th>Action</th>
                      <th>Target</th>
                      <th>Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id}>
                        <td className="muted nowrap">{formatISTDateTime(r.createdAt)}</td>
                        <td>
                          <strong>{r.actorId}</strong> <span className="tag">{r.actorType}</span>
                        </td>
                        <td>
                          {CLEANING_AUDIT_LABELS[r.action] ?? r.action}
                          <div>
                            <span className="mono small">{r.action}</span>
                          </div>
                        </td>
                        <td>
                          {r.targetType === null ? (
                            <span className="muted">None</span>
                          ) : r.targetType === "cleaning_request" &&
                            r.targetId !== null &&
                            /^\d+$/.test(r.targetId) ? (
                            <Link href={`${ADMIN_BOOKINGS_PATH}/${r.targetId}`}>
                              {r.targetType} {r.targetId}
                            </Link>
                          ) : (
                            `${r.targetType} ${r.targetId ?? ""}`.trim()
                          )}
                        </td>
                        <td>
                          <span className="small muted" style={{ overflowWrap: "anywhere" }}>
                            {r.details ?? "None"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {totalPages > 1 && (
            <nav className="pagination" aria-label="Pagination">
              {page > 1 ? (
                <Link href={adminAuditHref(action, page - 1)} className="page-link">
                  Previous page
                </Link>
              ) : (
                <span className="page-link muted" aria-disabled="true">
                  Previous page
                </span>
              )}

              <span className="page-link" aria-current="page">
                Page {page} of {totalPages}
              </span>

              {page < totalPages ? (
                <Link href={adminAuditHref(action, page + 1)} className="page-link">
                  Next page
                </Link>
              ) : (
                <span className="page-link muted" aria-disabled="true">
                  Next page
                </span>
              )}
            </nav>
          )}
        </div>
      </main>
    </>
  );
}
