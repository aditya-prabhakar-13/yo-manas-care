import Link from "next/link";
import { ADMIN_CLEANING_TABS } from "@/lib/admin-cleaning";

/** Section tabs for /admin/cleaning (server component). */
export function CleaningTabs({ current }: { current: string }) {
  return (
    <nav aria-label="Cleaning sections" className="row" style={{ marginBottom: "var(--space-lg)" }}>
      {ADMIN_CLEANING_TABS.map((t) => {
        const isCurrent = t.href === current;
        return (
          <Link
            key={t.href}
            href={t.href}
            className={isCurrent ? "btn btn-sm btn-ink" : "btn btn-sm"}
            aria-current={isCurrent ? "page" : undefined}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
