import { redirect } from "next/navigation";
import Link from "next/link";
import { getSmcSession } from "@/lib/auth";
import { logoutSmcAction } from "@/actions/smc-auth";
import {
  getArchivedMonths,
  getArchivedComplaints,
} from "@/lib/archive-query";
import { TopBar } from "@/components/TopBar";
import { SMC_NAV_LINKS } from "@/lib/smc-cleaning";
import { CommentCard } from "../complaints/CommentCard";
import { MealFilterBar } from "../complaints/MealFilterBar";

export const dynamic = "force-dynamic";

interface ArchivePageProps {
  searchParams: Promise<{
    month?: string;
    meal?: string;
    page?: string;
  }>;
}

export default async function SmcArchivePage({
  searchParams,
}: ArchivePageProps) {
  const session = await getSmcSession();
  if (!session) {
    redirect("/smc");
  }

  const params = await searchParams;
  const currentMeal = params.meal || "all";
  const currentPage = Math.max(1, parseInt(params.page || "1", 10) || 1);

  // 1. Fetch available archived months
  const availableMonths = await getArchivedMonths();

  // 2. Determine target month (default to newest archived month)
  const selectedMonth =
    params.month ||
    (availableMonths.length > 0 ? availableMonths[0].monthKey : undefined);

  // 3. Query archived complaints for selected month
  const { complaints, total, totalPages, page, monthLabel } =
    await getArchivedComplaints({
      monthKey: selectedMonth,
      meal: currentMeal,
      page: currentPage,
      pageSize: 25,
    });

  function buildPaginationUrl(targetPage: number) {
    const p = new URLSearchParams();
    if (selectedMonth) p.set("month", selectedMonth);
    if (currentMeal !== "all") p.set("meal", currentMeal);
    p.set("page", targetPage.toString());
    return `/smc/archive?${p.toString()}`;
  }

  return (
    <>
      <TopBar
        area="SMC"
        home="/smc"
        links={SMC_NAV_LINKS}
        current="/smc/archive"
        logout={logoutSmcAction}
        meta={
          <span className="muted">
            SMC: <strong className="mono">{session.rollNumber}</strong>
          </span>
        }
      />
      <main id="main" className="page">
        <div className="wrap wrap-m">
          <div className="page-head">
            <div>
              <h1>Archive</h1>
              <p>SMC review portal</p>
            </div>
            {selectedMonth && (
              <div className="actions">
                <a
                  href={`/api/export/complaints?format=xlsx&view=archive&month=${selectedMonth}&meal=${currentMeal}`}
                  download
                  className="btn btn-sm"
                >
                  Excel (.xlsx)
                </a>
                <a
                  href={`/api/export/complaints?format=pdf&view=archive&month=${selectedMonth}&meal=${currentMeal}`}
                  download
                  className="btn btn-sm"
                >
                  PDF (.pdf)
                </a>
              </div>
            )}
          </div>

          <div className="stack">
            {/* ── Month and meal filters ─────────────────────────────── */}
            <div className="panel stack">
              <div className="field">
                <span className="label">Select archived month</span>
                {availableMonths.length === 0 ? (
                  <p className="muted">No archived months available yet.</p>
                ) : (
                  <div className="row">
                    {availableMonths.map((m) => {
                      const isSelected = m.monthKey === selectedMonth;
                      const p = new URLSearchParams();
                      p.set("month", m.monthKey);
                      if (currentMeal !== "all") p.set("meal", currentMeal);
                      p.set("page", "1");

                      return (
                        <Link
                          key={m.monthKey}
                          href={`/smc/archive?${p.toString()}`}
                          className={isSelected ? "btn btn-sm btn-ink" : "btn btn-sm"}
                          aria-current={isSelected ? "true" : undefined}
                        >
                          {m.label}
                          <span className="tag tag-lime">{m.count}</span>
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>

              <MealFilterBar
                currentMeal={currentMeal}
                basePath="/smc/archive"
                extraParams={selectedMonth ? { month: selectedMonth } : {}}
              />
            </div>

            {/* ── Archive count ──────────────────────────────────────── */}
            <div className="row between small muted">
              <span>
                {selectedMonth
                  ? `Showing ${complaints.length} of ${total} complaints: ${monthLabel}`
                  : "No archived complaints"}
              </span>
              {totalPages > 0 && (
                <span>
                  Page {page} of {totalPages}
                </span>
              )}
            </div>

            {/* ── Archived complaints ────────────────────────────────── */}
            {complaints.length === 0 ? (
              <div className="empty">
                No archived complaints found for this selection.
              </div>
            ) : (
              <div className="stack">
                {complaints.map((c) => (
                  <CommentCard key={c.id} complaint={c} />
                ))}
              </div>
            )}
          </div>

          {/* ── Pagination ───────────────────────────────────────────── */}
          {totalPages > 1 && (
            <nav className="pagination" aria-label="Pagination">
              {page > 1 ? (
                <Link href={buildPaginationUrl(page - 1)} className="page-link">
                  Previous page
                </Link>
              ) : (
                <span className="page-link muted" aria-disabled="true">
                  Previous page
                </span>
              )}

              <span className="page-link active">
                Page {page} / {totalPages}
              </span>

              {page < totalPages ? (
                <Link href={buildPaginationUrl(page + 1)} className="page-link">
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
