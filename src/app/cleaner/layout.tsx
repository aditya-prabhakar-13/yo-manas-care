import type { Metadata } from "next";
import "../cleaning.css";
import "./cleaner.css";

/**
 * Cleaner segment layout (REQ-42). Overrides the root manifest so cleaner
 * pages link only /manifest-cleaner.json (id/start_url/scope "/cleaner"),
 * making the cleaner portal its own installable PWA; boarder pages keep
 * /manifest.json. Also loads the route-scoped cleaning stylesheet.
 */
export const metadata: Metadata = {
  title: "Yo Manas Cleaning",
  applicationName: "Yo Manas Cleaning",
  manifest: "/manifest-cleaner.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Yo Manas Cleaning",
  },
};

export default function CleanerLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <div className="cl-root">{children}</div>;
}
