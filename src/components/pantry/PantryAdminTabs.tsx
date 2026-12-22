import { PANTRY_ADMIN_TABS } from "@/lib/pantry-history";

// Admin pantry section tabs (server component). Plain links, no client JS.
export function PantryAdminTabs({ current }: { current: string }) {
  return (
    <nav aria-label="Pantry sections" className="row">
      {PANTRY_ADMIN_TABS.map((t) => (
        <a
          key={t.href}
          href={t.href}
          className={t.href === current ? "btn btn-sm btn-ink" : "btn btn-sm"}
          aria-current={t.href === current ? "page" : undefined}
        >
          {t.label}
        </a>
      ))}
    </nav>
  );
}
