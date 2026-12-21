import { redirect } from "next/navigation";
import Link from "next/link";
import { getSmcSession } from "@/lib/auth";
import { logoutSmcAction } from "@/actions/smc-auth";
import { getActiveComplaints } from "@/lib/complaints-query";
import { TopBar } from "@/components/TopBar";
import { SMC_NAV_LINKS } from "@/lib/smc-cleaning";
import { CommentCard } from "./CommentCard";
import { MealFilterBar } from "./MealFilterBar";

export const dynamic = "force-dynamic";

interface ComplaintsPageProps {
  searchParams: Promise<{
    meal?: string;
    page?: string;
  }>;
}

export default async function SmcComplaintsPage({
  searchParams,
}: ComplaintsPageProps) {
  const session = await getSmcSession();
  if (!session) {
    redirect("/smc");
  }

  const params = await searchParams;
  const currentMeal = params.meal || "all";
  const currentPage = Math.max(1, parseInt(params.page || "1", 10) || 1);

  const { complaints, total, totalPages, page } = await getActiveComplaints({
    meal: currentMeal,
    page: currentPage,
    pageSize: 25,
  });

  function buildPaginationUrl(targetPage: number) {
    const p = new URLSearchParams();
    if (currentMeal !== "all") p.set("meal", currentMeal);
    p.set("page", targetPage.toString());
    return `/smc/complaints?${p.toString()}`;
  }

  return (
    <>
      <TopBar
        area="SMC"
        home="/smc"
        links={SMC_NAV_LINKS}
        current="/smc/complaints"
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
              <h1>Active complaints</h1>
              <p>SMC review portal</p>
            </div>
            <div className="actions">
              <a
                href={`/api/export/complaints?format=xlsx&view=active&meal=${currentMeal}`}
                download
                className="btn btn-sm"
              >
                Excel (.xlsx)
              </a>
              <a
                href={`/api/export/complaints?format=pdf&view=active&meal=${currentMeal}`}
                download
                className="btn btn-sm"
              >
                PDF (.pdf)
              </a>
            </div>
          </div>

          <div className="stack">
            {/* ── Meal filter ────────────────────────────────────────── */}
            <MealFilterBar currentMeal={currentMeal} />

            {/* ── Queue count ────────────────────────────────────────── */}
            <div className="row between small muted">
              <span>
                Showing {complaints.length} of {total} active complaints
              </span>
              <span>
                Page {page} of {totalPages}
              </span>
            </div>

            {/* ── Complaints queue ───────────────────────────────────── */}
            {complaints.length === 0 ? (
              <div className="empty">
                No active complaints found for this selection.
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
