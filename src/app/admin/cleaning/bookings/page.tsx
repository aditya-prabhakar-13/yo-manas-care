import Link from "next/link";
import { redirect } from "next/navigation";
import { getVerifiedAdminSession } from "@/lib/admin-guard";
import {
  ADMIN_BOOKINGS_PAGE_SIZE,
  listAdminBookings,
  listCleanerOptions,
} from "@/lib/admin-cleaning-db";
import {
  ADMIN_BOOKINGS_PATH,
  ADMIN_STATUS_FILTERS,
  ADMIN_STATUS_LABELS,
  BOOKING_FILTER_FIELDS,
  adminBookingsHref,
  adminStatusLabel,
  hasBookingFilters,
  parseBookingFilters,
  type AdminStatusFilter,
} from "@/lib/admin-cleaning";
import { safeExpirySweep } from "@/lib/cleaning-db";
import { formatIstDayLabel, formatSlotRange } from "@/lib/cleaning-boarder";
import { istDateOf } from "@/lib/cleaning-rules";
import { AdminNav } from "../../AdminNav";
import { CleaningTabs } from "../CleaningTabs";

export const dynamic = "force-dynamic";

function statusFilterLabel(value: AdminStatusFilter): string {
  return value === "delayed" ? "Delayed" : ADMIN_STATUS_LABELS[value];
}

const ERROR_STATUSES = new Set(["denied_by_cleaner", "cancelled_by_smc", "expired"]);

function statusTagClass(status: string): string {
  if (status === "completed") return "tag tag-lime";
  if (ERROR_STATUSES.has(status)) return "tag tag-error";
  return "tag";
}

export default async function AdminCleaningBookingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Role-verified guard (NFR-08) before any read.
  const session = await getVerifiedAdminSession();
  if (!session) {
    redirect("/admin/login");
  }

  // Lazy expiry sweep first, so every status shown is current.
  const now = new Date();
  await safeExpirySweep(now);

  // Only parsed filters ever reach the query; invalid values are listed in `ignored`.
  const { filters, page, ignored } = parseBookingFilters(await searchParams);

  const [{ rows, total }, cleaners] = await Promise.all([
    listAdminBookings(filters, now, page),
    listCleanerOptions(),
  ]);
  const totalPages = Math.max(1, Math.ceil(total / ADMIN_BOOKINGS_PAGE_SIZE));
  const filtered = hasBookingFilters(filters);
  const today = istDateOf(now);

  return (
    <>
      <AdminNav currentPath="/admin/cleaning" session={session} />
      <main id="main" className="page">
        <div className="wrap wrap-m">
          <div className="page-head">
            <div>
              <h1>Cleaning</h1>
              <p>All room cleaning bookings and their history.</p>
            </div>
          </div>

          <CleaningTabs current="/admin/cleaning/bookings" />

          <div className="stack-l">
            <form method="get" action={ADMIN_BOOKINGS_PATH} className="panel stack">
              <div className="grid">
                <div className="field">
                  <label htmlFor="bookings-from">From date (IST)</label>
                  <input
                    id="bookings-from"
                    type="date"
                    name={BOOKING_FILTER_FIELDS.from}
                    defaultValue={filters.from ?? ""}
                  />
                </div>
                <div className="field">
                  <label htmlFor="bookings-to">To date (IST)</label>
                  <input
                    id="bookings-to"
                    type="date"
                    name={BOOKING_FILTER_FIELDS.to}
                    defaultValue={filters.to ?? ""}
                  />
                </div>
                <div className="field">
                  <label htmlFor="bookings-room">Room</label>
                  <input
                    id="bookings-room"
                    type="text"
                    name={BOOKING_FILTER_FIELDS.room}
                    defaultValue={filters.room ?? ""}
                    placeholder="B-223"
                    maxLength={24}
                  />
                </div>
                <div className="field">
                  <label htmlFor="bookings-cleaner">Cleaner</label>
                  <select
                    id="bookings-cleaner"
                    name={BOOKING_FILTER_FIELDS.cleaner}
                    defaultValue={filters.cleanerId === null ? "" : String(filters.cleanerId)}
                  >
                    <option value="">Any cleaner</option>
                    {cleaners.map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.isActive ? c.displayName : `${c.displayName} (inactive)`}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="bookings-status">Status</label>
                  <select
                    id="bookings-status"
                    name={BOOKING_FILTER_FIELDS.status}
                    defaultValue={filters.status ?? ""}
                  >
                    <option value="">Any status</option>
                    {ADMIN_STATUS_FILTERS.map((s) => (
                      <option key={s} value={s}>
                        {statusFilterLabel(s)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="row">
                <button type="submit" className="btn btn-ink">
                  Apply filters
                </button>
                {filtered && (
                  <Link href={ADMIN_BOOKINGS_PATH} className="btn">
                    Clear filters
                  </Link>
                )}
              </div>
            </form>

            {ignored.length > 0 && (
              <div className="alert alert-error" role="status">
                <strong>Some filters were ignored</strong>
                {ignored.join(", ")}
              </div>
            )}

            <p className="muted">
              {total} {total === 1 ? "booking" : "bookings"} found. Page {page} of {totalPages}.
            </p>

            {rows.length === 0 ? (
              <div className="empty">
                {filtered ? "No bookings match these filters." : "No bookings yet."}
              </div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Slot</th>
                      <th>Room</th>
                      <th>Status</th>
                      <th>Booked by</th>
                      <th>Cleaner</th>
                      <th>Reason or note</th>
                      <th className="right">History</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const reason = r.denyReason ?? r.smcNote;
                      return (
                        <tr key={r.id}>
                          <td className="nowrap">
                            {formatIstDayLabel(istDateOf(r.slotStart), today)}
                            <div className="small muted">{formatSlotRange(r.slotStart)}</div>
                          </td>
                          <td>
                            <strong>{r.roomKey}</strong>
                          </td>
                          <td>
                            <span className={statusTagClass(r.status)}>
                              {adminStatusLabel(r.status, r.slotStart, now)}
                            </span>
                          </td>
                          <td>{r.bookerName}</td>
                          <td>
                            {r.assignedName === null && r.doneByName === null ? (
                              <span className="muted">None</span>
                            ) : (
                              <>
                                {r.assignedName !== null && <div>Started by {r.assignedName}</div>}
                                {r.doneByName !== null && <div>Done by {r.doneByName}</div>}
                              </>
                            )}
                          </td>
                          <td>{reason ?? <span className="muted">None</span>}</td>
                          <td className="right">
                            <Link href={`${ADMIN_BOOKINGS_PATH}/${r.id}`} className="btn btn-sm">
                              Details
                            </Link>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {totalPages > 1 && (
            <nav className="pagination" aria-label="Pagination">
              {page > 1 ? (
                <Link href={adminBookingsHref(filters, page - 1)} className="page-link">
                  Previous page
                </Link>
              ) : (
                <span className="page-link muted" aria-disabled="true">
                  Previous page
                </span>
              )}

              <span className="page-link" aria-current="page">
                Page {page} of {totalPages}
              </span>

              {page < totalPages ? (
                <Link href={adminBookingsHref(filters, page + 1)} className="page-link">
                  Next page
                </Link>
              ) : (
                <span className="page-link muted" aria-disabled="true">
                  Next page
                </span>
              )}
            </nav>
          )}
        </div>
      </main>
    </>
  );
}
