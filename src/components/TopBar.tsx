import Link from "next/link";
import { NotificationBell } from "./NotificationBell";

// Shared top bar for every role (server component: no client JS, so boarder
// routes stay inside the NFR-03 budget). `plain` links use <a> for routes that
// need a full page load (the /canteen menu's inline live-total script).
// `bell` links render the notification bell, also a plain <a>: opening a
// notifications page marks it read, so it must never be prefetched. `unread`
// is the bell's badge count (none when 0 or omitted).

export interface TopBarLink {
  href: string;
  label: string;
  plain?: boolean;
  bell?: boolean;
}

interface TopBarProps {
  area: string;
  home?: string;
  links?: readonly TopBarLink[];
  current?: string;
  logout?: (formData: FormData) => void | Promise<void>;
  logoutLabel?: string;
  /** Who is signed in, a role tag: shown beside the wordmark. */
  meta?: React.ReactNode;
  /** Unread count for the `bell` link's badge. */
  unread?: number;
}

export function TopBar({ area, home = "/", links = [], current, logout, logoutLabel = "Log out", meta, unread = 0 }: TopBarProps) {
  return (
    <header className="top">
      <a className="skip btn btn-ink btn-sm" href="#main">
        Skip to content
      </a>
      <div className="wrap top-in">
        <Link href={home} className="mark" aria-label={`Yo Manas ${area}, home`}>
          Yo Manas
          <small>{area}</small>
        </Link>
        {meta && <div className="row small">{meta}</div>}
        <nav className="nav" aria-label={area}>
          {links.map((l) => {
            const ariaCurrent = current === l.href ? ("page" as const) : undefined;
            if (l.bell) return <NotificationBell key={l.href} href={l.href} count={unread} current={current === l.href} />;
            return l.plain ? (
              <a key={l.href} href={l.href} aria-current={ariaCurrent}>
                {l.label}
              </a>
            ) : (
              <Link key={l.href} href={l.href} aria-current={ariaCurrent}>
                {l.label}
              </Link>
            );
          })}
          {logout && (
            <form action={logout}>
              <button type="submit" className="btn btn-sm">
                {logoutLabel}
              </button>
            </form>
          )}
        </nav>
      </div>
    </header>
  );
}
