import { redirect } from "next/navigation";
import { getActiveAdmin, getVerifiedAdminSession } from "@/lib/admin-guard";
import {
  closePantryBookingByAdminAction,
  disablePantryBookingByAdminAction,
  enablePantryBookingByAdminAction,
} from "@/actions/pantry-admin";
import { CleanerLiveRefresh } from "@/components/cleaner/CleanerLiveRefresh";
import { PantryStatusPanel } from "@/components/pantry/PantryStatusPanel";
import { PantryStaffDialog } from "@/components/pantry/PantryStaffDialog";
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
import { AdminNav } from "../AdminNav";

export const dynamic = "force-dynamic";

// Admin pantry (SPEC v4.0): guard, active check, one status read. No client JS but the refresh.
export default async function AdminPantryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getVerifiedAdminSession();
  if (!session) redirect("/admin/login");

  const admin = await getActiveAdmin();
  if (!admin) {
    return (
      <>
        <AdminNav currentPath="/admin/pantry" session={session} />
        <main id="main" className="page">
          <div className="wrap wrap-s">
            <div className="alert alert-error" role="alert">
              <strong>{C.inactiveTitle}</strong>
              {C.inactiveAdmin}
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
      <AdminNav currentPath="/admin/pantry" session={session} />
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
        <a href={PANTRY_STAFF_PATHS.admin} className="btn">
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
            <a href={pantryStaffHref("admin")} className="btn btn-quiet btn-sm">{C.dismiss}</a>
          </div>
        </div>
      )}
      <PantryStatusPanel role="admin" view={view} />
      <a href={PANTRY_STAFF_HISTORY_PATHS.admin} className="btn btn-quiet">{C.historyLink}</a>
      {dialog && (
        <PantryStaffDialog
          role="admin"
          dialog={dialog}
          error={dialogError}
          actions={{ close: closePantryBookingByAdminAction, disable: disablePantryBookingByAdminAction, enable: enablePantryBookingByAdminAction }}
        />
      )}
    </>
  );
}
