import Link from "next/link";
import { redirect } from "next/navigation";
import { getVerifiedAdminSession } from "@/lib/admin-guard";
import { ADMIN_BOOKINGS_PATH } from "@/lib/admin-cleaning";
import { safeExpirySweep } from "@/lib/cleaning-db";
import { formatIstDayLabel, formatPhone, formatSlotRange } from "@/lib/cleaning-boarder";
import { formatIstTime, istDateOf } from "@/lib/cleaning-rules";
import { listPendingApprovals, type SmcContact } from "@/lib/smc-cleaning-db";
import { waitLabel } from "@/lib/smc-cleaning";
import { AdminNav } from "../../AdminNav";
import { CleaningTabs } from "../CleaningTabs";

export const dynamic = "force-dynamic";

/**
 * Pending approvals for admins (REQ-55, NFR-11).
 *
 * Server component, read only: the same queue SMC sees (oldest Done first),
 * with no way to complete or cancel. Phones are plain text, never call links.
 * Names and phones only, never roll numbers.
 */

/** "Name, 98765 43210" or "Name, no saved number". */
function contactText(contact: SmcContact): string {
  return contact.phone === null
    ? `${contact.name}, no saved number`
    : `${contact.name}, ${formatPhone(contact.phone)}`;
}

function CleanerText({ contact }: { contact: SmcContact | null }) {
  if (contact === null) return <span className="muted">Not recorded</span>;
  return <span>{contact.phone === null ? contact.name : contactText(contact)}</span>;
}

export default async function AdminCleaningApprovalsPage() {
  // Role-verified guard (NFR-08) before any read.
  const session = await getVerifiedAdminSession();
  if (!session) {
    redirect("/admin/login");
  }

  // Lazy expiry sweep first, so the queue is current.
  const now = new Date();
  await safeExpirySweep(now);
  const items = await listPendingApprovals();
  const today = istDateOf(now);

  return (
    <>
      <AdminNav currentPath="/admin/cleaning" session={session} />
      <main id="main" className="page">
        <div className="wrap wrap-m">
          <div className="page-head">
            <div>
              <h1>Cleaning</h1>
              <p>Cleanings marked done that no occupant has approved yet. SMC resolves these on their cleaning page. This view is read only.</p>
            </div>
          </div>

          <CleaningTabs current="/admin/cleaning/approvals" />

          {items.length === 0 ? (
            <div className="empty">No cleanings are waiting for approval.</div>
          ) : (
            <ul className="stack">
              {items.map((item) => (
                <li key={item.id} className="card">
                  <div className="card-head">
                    <h2>{item.roomKey}</h2>
                    <span className="tag">{waitLabel(item.doneAt, now)}</span>
                  </div>

                  <div className="stack">
                    <dl className="kv">
                      <div>
                        <dt>Slot</dt>
                        <dd>
                          {formatIstDayLabel(istDateOf(item.slotStart), today)},{" "}
                          {formatSlotRange(item.slotStart)}
                        </dd>
                      </div>
                      <div>
                        <dt>Done at</dt>
                        <dd>
                          {formatIstDayLabel(istDateOf(item.doneAt), today)}, {formatIstTime(item.doneAt)}
                        </dd>
                      </div>
                      <div>
                        <dt>Booked by</dt>
                        <dd>{contactText({ name: item.bookerName, phone: item.bookingPhone })}</dd>
                      </div>
                      <div>
                        <dt>Occupants</dt>
                        <dd>
                          {item.occupants.length === 0 ? (
                            <span className="muted">No current occupants</span>
                          ) : (
                            <span className="stack">
                              {item.occupants.map((o, i) => (
                                <span key={i}>{contactText(o)}</span>
                              ))}
                            </span>
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt>Started by</dt>
                        <dd>
                          <CleanerText contact={item.startedBy} />
                        </dd>
                      </div>
                      <div>
                        <dt>Marked done by</dt>
                        <dd>
                          <CleanerText contact={item.doneBy} />
                        </dd>
                      </div>
                    </dl>

                    <div className="row">
                      <Link href={`${ADMIN_BOOKINGS_PATH}/${item.id}`} className="btn btn-sm">
                        Booking history
                      </Link>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </main>
    </>
  );
}
