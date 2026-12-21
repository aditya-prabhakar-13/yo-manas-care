import { bellCount, bellLabel } from "@/lib/cleaning-notifications";

/**
 * The notification bell (REQ-52): the one link to /cleaning/notifications and
 * /cleaner/notifications. One per screen: the /cleaning page head (boarders
 * have no nav bell) and the cleaner nav (TopBar `bell` link, on every cleaner
 * page that shows the nav).
 *
 * Server component, no client JS. Opening a notifications page marks what it
 * lists as read, so this is a plain <a> (a full page load), never a next/link
 * that could prefetch and render the page in the background. The SVG is
 * decorative; the link's name says how many are unread. The count badge
 * appears only when there is something unread.
 */
export function NotificationBell({
  href,
  count = 0,
  className,
  current = false,
}: {
  href: string;
  count?: number;
  className?: string;
  current?: boolean;
}) {
  const badge = bellCount(count);
  return (
    <a href={href} className={className} aria-label={bellLabel(count)} aria-current={current ? "page" : undefined}>
      <svg
        aria-hidden="true"
        focusable="false"
        width="1.5em"
        height="1.5em"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 8 2.5 8h-17S6 15 6 9" />
        <path d="M10 20.5a2.2 2.2 0 0 0 4 0" />
      </svg>
      {badge !== null && (
        <span className="tag tag-pink" aria-hidden="true">
          {badge}
        </span>
      )}
    </a>
  );
}
