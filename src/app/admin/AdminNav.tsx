import { logoutAdminAction } from "@/actions/admin-auth";
import type { AdminSession } from "@/lib/auth";
import { TopBar } from "@/components/TopBar";

interface AdminNavProps {
  currentPath?: string;
  session: AdminSession;
}

const NAV_ITEMS = [
  { href: "/admin", label: "Dashboard" },
  { href: "/admin/roster", label: "Roster" },
  { href: "/admin/smc", label: "SMC accounts" },
  { href: "/admin/canteen", label: "Canteen" },
  { href: "/admin/cleaning", label: "Cleaning" },
  { href: "/admin/pantry", label: "Pantry" },
  { href: "/admin/gala", label: "Gala dates" },
  { href: "/admin/complaints", label: "Complaints" },
  { href: "/admin/logs", label: "Logs & lockouts" },
  { href: "/admin/export", label: "Exports" },
  { href: "/admin/qr", label: "Table QR" },
];

export function AdminNav({ currentPath = "/admin", session }: AdminNavProps) {
  return (
    <TopBar
      area="Admin"
      home="/admin"
      links={NAV_ITEMS}
      current={currentPath}
      logout={logoutAdminAction}
      meta={
        <>
          <strong>{session.username}</strong>
          {session.isSuperAdmin && <span className="tag tag-ink">Super admin</span>}
        </>
      }
    />
  );
}
