import { PANTRY_HISTORY_COPY as H, type PantryPagerState } from "@/lib/pantry-history";

// Previous, Page n of m, Next. Plain links; nothing when there is one page.
export function PantryPager({ pager, hrefOf }: { pager: PantryPagerState; hrefOf: (page: number) => string }) {
  if (pager.totalPages <= 1 && !pager.pastEnd) return null;
  const step = (to: number | null, label: string) =>
    to !== null ? (
      <a href={hrefOf(to)} className="page-link">{label}</a>
    ) : (
      <span className="page-link muted" aria-disabled="true">{label}</span>
    );
  return (
    <nav className="pagination" aria-label="Pagination">
      {step(pager.prevPage, H.prev)}
      <span className="page-link" aria-current="page">
        Page {pager.page} of {pager.totalPages}
      </span>
      {step(pager.nextPage, H.next)}
    </nav>
  );
}
