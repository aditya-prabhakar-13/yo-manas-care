"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** How often a visible cleaner page re-reads the server (REQ-47). */
export const CLEANER_REFRESH_MS = 20_000;

/** True while the cleaner is typing (a reason, a phone), so a refresh would interrupt. */
function isTyping(): boolean {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select";
}

/**
 * The only client JS of the cleaner app (NFR-12). Refreshes the server page
 * about every 20 s while the tab is visible, once more when it becomes
 * visible again, and never while a form field has focus. Renders nothing.
 */
export function CleanerLiveRefresh(): null {
  const router = useRouter();

  useEffect(() => {
    let timer: number | undefined;
    const start = () => {
      if (timer !== undefined) return;
      timer = window.setInterval(() => {
        if (!isTyping()) router.refresh();
      }, CLEANER_REFRESH_MS);
    };
    const stop = () => {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        if (!isTyping()) router.refresh();
        stop();
        start();
      } else {
        stop();
      }
    };
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [router]);

  return null;
}
