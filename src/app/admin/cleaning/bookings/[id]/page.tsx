import type { ReactNode } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getVerifiedAdminSession } from "@/lib/admin-guard";
import { getAdminBookingDetail } from "@/lib/admin-cleaning-db";
import {
  ADMIN_BOOKINGS_PATH,
  adminStatusLabel,
  eventActorLabel,
  eventChangeLabel,
} from "@/lib/admin-cleaning";
import { safeExpirySweep } from "@/lib/cleaning-db";
import {
  formatIstDayLabel,
  formatPhone,
  formatSlotRange,
  parseRequestId,
} from "@/lib/cleaning-boarder";
import { istDateOf } from "@/lib/cleaning-rules";
import { formatISTDateTime } from "@/lib/date-utils";
import { AdminNav } from "../../../AdminNav";
import { CleaningTabs } from "../../CleaningTabs";

export const dynamic = "force-dynamic";

function istTime(d: Date | null): string | null {
  return d === null ? null : formatISTDateTime(d);
}

export default async function AdminCleaningBookingDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  // Role-verified guard (NFR-08) before any read.
  const session = await getVerifiedAdminSession();
  if (!session) {
    redirect("/admin/login");
  }

  // Lazy expiry sweep first, so the status shown is current.
  const now = new Date();
  await safeExpirySweep(now);

  const id = parseRequestId((await params).id);
  if (id === null) notFound();
  const b = await getAdminBookingDetail(id);
  if (!b) notFound();

  const approvedBy =
    b.approvedByStudentName !== null
      ? `Boarder ${b.approvedByStudentName}`
      : b.approvedBySmcRoll !== null
        ? `SMC ${b.approvedBySmcRoll}`
        : null;

  // Rows with a null value are left out; Status is always shown.
  const fields: Array<{ label: string; value: ReactNode | null }> = [
    { label: "Room", value: b.roomKey },
    {
      label: "Slot",
      value: `${formatIstDayLabel(istDateOf(b.slotStart), istDateOf(now))}, ${formatSlotRange(b.slotStart)}`,
    },
    {
      label: "Status",
      value: (
        <>
          {adminStatusLabel(b.status, b.slotStart, now)} <span className="mono">{b.status}</span>
        </>
      ),
    },
    { label: "Booked by", value: b.bookerName },
    { label: "Booking phone", value: formatPhone(b.phone) },
    { label: "Booked at", value: istTime(b.createdAt) },
    { label: "Started by", value: b.assignedName },
    { label: "Activated at", value: istTime(b.activatedAt) },
    { label: "Marked done by", value: b.doneByName },
    { label: "Done at", value: istTime(b.doneAt) },
    { label: "Approved at", value: istTime(b.approvedAt) },
    { label: "Approved by", value: approvedBy },
    { label: "Ended at", value: istTime(b.endedAt) },
    { label: "Expires at", value: istTime(b.expiresAt) },
    { label: "Denial reason", value: b.denyReason },
    { label: "SMC note", value: b.smcNote },
  ];

  return (
    <>
      <AdminNav currentPath="/admin/cleaning" session={session} />
      <main id="main" className="page">
        <div className="wrap wrap-m">
          <div className="page-head">
            <div>
              <h1>Cleaning</h1>
              <p>
                Booking {b.id}, room {b.roomKey}.
              </p>
            </div>
            <Link href={ADMIN_BOOKINGS_PATH} className="btn btn-sm">
              Back to bookings
            </Link>
          </div>

          <CleaningTabs current="/admin/cleaning/bookings" />

          <div className="stack-l">
            <section aria-labelledby="booking-heading" className="card">
              <div className="card-head">
                <h2 id="booking-heading">Booking</h2>
              </div>
              <dl className="kv">
                {fields
                  .filter((f) => f.value !== null)
                  .map((f) => (
                    <div key={f.label}>
                      <dt>{f.label}</dt>
                      <dd>{f.value}</dd>
                    </div>
                  ))}
              </dl>
            </section>

            <section aria-labelledby="history-heading" className="card">
              <div className="card-head">
                <h2 id="history-heading">Status history</h2>
              </div>
              {b.events.length === 0 ? (
                <div className="empty">No status events recorded.</div>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Time (IST)</th>
                        <th>Change</th>
                        <th>By</th>
                        <th>Reason</th>
                        <th>Client</th>
                      </tr>
                    </thead>
                    <tbody>
                      {b.events.map((e) => (
                        <tr key={e.id}>
                          <td className="nowrap">{formatISTDateTime(e.createdAt)}</td>
                          <td>{eventChangeLabel(e.fromStatus, e.toStatus)}</td>
                          <td>{eventActorLabel(e.actorType, e.actorName)}</td>
                          <td>{e.reason ?? <span className="muted">None</span>}</td>
                          <td>
                            {e.ipAddress === null && e.userAgent === null ? (
                              <span className="muted">None</span>
                            ) : (
                              <>
                                {e.ipAddress !== null && <div className="mono">{e.ipAddress}</div>}
                                {e.userAgent !== null && <div className="small muted">{e.userAgent}</div>}
                              </>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        </div>
      </main>
    </>
  );
}
