import Link from "next/link";
import { redirect } from "next/navigation";
import { getSmcSession } from "@/lib/auth";
import { getActiveSmcUser } from "@/lib/smc-guard";
import { logoutSmcAction } from "@/actions/smc-auth";
import { TopBar } from "@/components/TopBar";
import { safeExpirySweep } from "@/lib/cleaning-db";
import { listPendingApprovals } from "@/lib/smc-cleaning-db";
import {
  SMC_CLEANING_PATH,
  SMC_NAV_LINKS,
  parseCancelOpen,
  parseSmcNotice,
  smcCleaningHref,
} from "@/lib/smc-cleaning";
import { PendingItem } from "./PendingItem";

export const dynamic = "force-dynamic";

/**
 * SMC cleaning approvals queue (REQ-53, NFR-11).
 *
 * Server component, plain forms, no client JS and no cleaning stylesheet
 * (global classes only). Every cleaning marked done that no occupant has
 * approved yet, oldest Done first. Cleaned is one tap; Cancel cleaning opens a
 * second step (?cancel=<id>) with an optional note. The expiry sweep runs
 * before the list is read. Never shows a boarder's roll number.
 */
export default async function SmcCleaningPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getSmcSession();
  if (!session) redirect("/smc");

  // Deactivated (but role-valid) account: do NOT redirect to /smc: it would
  // bounce a logged-in member straight back here (loop).
  const smc = await getActiveSmcUser();
  if (!smc) {
    return (
      <>
        <TopBar
          area="SMC"
          home="/smc"
          links={SMC_NAV_LINKS}
          current={SMC_CLEANING_PATH}
          logout={logoutSmcAction}
        />
        <main id="main" className="page">
          <div className="wrap wrap-s">
            <div className="alert alert-error" role="alert">
              <strong>Account not active</strong>
              Ask the hostel office to reactivate your SMC account.
            </div>
          </div>
        </main>
      </>
    );
  }

  // Expire anything past its day end BEFORE reading the queue.
  const now = new Date();
  await safeExpirySweep(now);

  const items = await listPendingApprovals();
  const sp = await searchParams;
  const notice = parseSmcNotice(sp);
  const cancelId = parseCancelOpen(sp.cancel);

  return (
    <>
      <TopBar
        area="SMC"
        home="/smc"
        links={SMC_NAV_LINKS}
        current={SMC_CLEANING_PATH}
        logout={logoutSmcAction}
        meta={
          <span className="muted">
            SMC: <strong className="mono">{smc.rollNumber}</strong>
          </span>
        }
      />
      <main id="main" className="page">
        <div className="wrap wrap-m">
          <div className="page-head">
            <div>
              <h1>Cleaning approvals</h1>
              <p>Cleanings marked done that no occupant has approved yet. Call the room and the cleaner, then decide.</p>
            </div>
          </div>

          <div className="stack">
            {notice && (
              <div
                className={notice.tone === "success" ? "alert alert-success" : "alert alert-error"}
                role={notice.tone === "success" ? "status" : "alert"}
              >
                <div className="row between">
                  <span>{notice.text}</span>
                  <Link href={smcCleaningHref({})} className="btn btn-quiet btn-sm">
                    Dismiss
                  </Link>
                </div>
              </div>
            )}

            {items.length === 0 ? (
              <div className="empty">No cleanings are waiting for approval.</div>
            ) : (
              <ul className="stack">
                {items.map((item) => (
                  <PendingItem key={item.id} item={item} now={now} cancelId={cancelId} />
                ))}
              </ul>
            )}
          </div>
        </div>
      </main>
    </>
  );
}
