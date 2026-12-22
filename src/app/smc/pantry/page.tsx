import { redirect } from "next/navigation";
import { getSmcSession } from "@/lib/auth";
import { getActiveSmcUser } from "@/lib/smc-guard";
import { logoutSmcAction } from "@/actions/smc-auth";
import {
  closePantryBookingBySmcAction,
  disablePantryBookingBySmcAction,
  enablePantryBookingBySmcAction,
} from "@/actions/pantry-smc";
import { TopBar } from "@/components/TopBar";
import { CleanerLiveRefresh } from "@/components/cleaner/CleanerLiveRefresh";
import { PantryStatusPanel } from "@/components/pantry/PantryStatusPanel";
import { PantryStaffDialog } from "@/components/pantry/PantryStaffDialog";
import { SMC_NAV_LINKS } from "@/lib/smc-cleaning";
import { getPantryStatus } from "@/lib/pantry-db";
import { PANTRY_ERROR_MESSAGES } from "@/lib/pantry-rules";
import { formatIstTime } from "@/lib/cleaning-rules";
import {
  PANTRY_STAFF_COPY as C,
  PANTRY_STAFF_HISTORY_PATHS,
  PANTRY_STAFF_PATHS,
  buildPantryStaffView,
  pantryStaffHref,
  parseStaffConfirm,
  parseStaffNotice,
  staffDialogOf,
} from "@/lib/pantry-staff";

export const dynamic = "force-dynamic";

// SMC pantry (SPEC v4.0): guard, active check, one status read. No client JS but the refresh.
export default async function SmcPantryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getSmcSession();
  if (!session) redirect("/smc");

  const bar = (meta?: React.ReactNode) => (
    <TopBar area="SMC" home="/smc" links={SMC_NAV_LINKS} current={PANTRY_STAFF_PATHS.smc} logout={logoutSmcAction} meta={meta} />
  );

  const smc = await getActiveSmcUser();
  if (!smc) {
    return (
      <>
        {bar()}
        <main id="main" className="page">
          <div className="wrap wrap-s">
            <div className="alert alert-error" role="alert">
              <strong>{C.inactiveTitle}</strong>
              {C.inactiveSmc}
            </div>
          </div>
        </main>
      </>
    );
  }

  const now = new Date();
  const q = await searchParams;

  const shell = (body: React.ReactNode) => (
    <>
      {bar(
        <span className="muted">
          SMC: <strong className="mono">{smc.rollNumber}</strong>
        </span>
      )}
      <main id="main" className="page">
        <div className="wrap wrap-m stack-l">
          <div className="page-head">
            <div>
              <h1>{C.title}</h1>
              <p>{`${C.intro} Updated ${formatIstTime(now)}. ${C.updated}`}</p>
            </div>
          </div>
          <CleanerLiveRefresh />
          {body}
        </div>
      </main>
    </>
  );

  let status;
  try {
    status = await getPantryStatus();
  } catch (err) {
    console.error("[pantry] staff page load failed:", err);
    return shell(
      <>
        <div className="alert alert-error" role="alert">
          <strong>{C.loadErrorTitle}</strong>
          {C.loadErrorBody}
        </div>
        <a href={PANTRY_STAFF_PATHS.smc} className="btn">
          {C.tryAgain}
        </a>
      </>
    );
  }

  const view = buildPantryStaffView({ status, now });
  const { dialog, stale } = staffDialogOf({ view, confirm: parseStaffConfirm(q.confirm), bookingRef: q.booking });
  const notice = parseStaffNotice(q);
  const dialogError = dialog !== null && notice !== null && notice.tone === "error" ? notice.text : null;

  return shell(
    <>
      {stale && <div className="alert alert-error" role="alert">{PANTRY_ERROR_MESSAGES[stale]}</div>}
      {notice && !stale && dialogError === null && (
        <div className={`alert alert-${notice.tone}`} role={notice.tone === "success" ? "status" : "alert"}>
          <div className="row between">
            <span>{notice.text}</span>
            <a href={pantryStaffHref("smc")} className="btn btn-quiet btn-sm">{C.dismiss}</a>
          </div>
        </div>
      )}
      <PantryStatusPanel role="smc" view={view} />
      <a href={PANTRY_STAFF_HISTORY_PATHS.smc} className="btn btn-quiet">{C.historyLink}</a>
      {dialog && (
        <PantryStaffDialog
          role="smc"
          dialog={dialog}
          error={dialogError}
          actions={{ close: closePantryBookingBySmcAction, disable: disablePantryBookingBySmcAction, enable: enablePantryBookingBySmcAction }}
        />
      )}
    </>
  );
}
