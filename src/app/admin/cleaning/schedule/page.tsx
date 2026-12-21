import { redirect } from "next/navigation";
import { getVerifiedAdminSession } from "@/lib/admin-guard";
import { getScheduleSettings } from "@/lib/admin-cleaning-db";
import { describeSchedule, minuteToTimeInput, WEEKDAY_OPTIONS } from "@/lib/admin-cleaning";
import { SLOT_MINUTES } from "@/lib/cleaning-rules";
import { formatISTDateTime } from "@/lib/date-utils";
import { AdminNav } from "../../AdminNav";
import { CleaningTabs } from "../CleaningTabs";
import { ScheduleForm } from "./ScheduleForm";

export const dynamic = "force-dynamic";

export default async function AdminCleaningSchedulePage() {
  // Role-verified guard (NFR-08) before any read.
  const session = await getVerifiedAdminSession();
  if (!session) {
    redirect("/admin/login");
  }

  const settings = await getScheduleSettings();
  const s = settings.schedule;
  const d = describeSchedule(s);

  const initial = {
    firstSlot: minuteToTimeInput(s.firstSlotMinute),
    dayEnd: minuteToTimeInput(s.dayEndMinute),
    horizonDays: String(s.horizonDays),
  };
  const days = WEEKDAY_OPTIONS.map((o) => ({
    value: String(o.value),
    label: o.label,
    checked: ((s.workingDaysMask >> o.value) & 1) === 1,
  }));

  return (
    <>
      <AdminNav currentPath="/admin/cleaning" session={session} />
      <main id="main" className="page">
        <div className="wrap wrap-m">
          <div className="page-head">
            <div>
              <h1>Cleaning</h1>
              <p>Schedule for room cleaning slots.</p>
            </div>
          </div>

          <CleaningTabs current="/admin/cleaning/schedule" />

          <div className="stack-l">
            <section aria-labelledby="schedule-current-heading" className="card">
              <div className="card-head">
                <h2 id="schedule-current-heading">Current schedule</h2>
              </div>
              <div className="stack">
                <dl className="kv">
                  <div>
                    <dt>Slots a day</dt>
                    <dd>
                      {d.slotsPerDay} of {SLOT_MINUTES} minutes each
                    </dd>
                  </div>
                  <div>
                    <dt>First slot</dt>
                    <dd>{d.firstSlot}</dd>
                  </div>
                  <div>
                    <dt>Last slot</dt>
                    <dd>{d.lastSlot}</dd>
                  </div>
                  <div>
                    <dt>Day ends</dt>
                    <dd>{d.dayEnd}</dd>
                  </div>
                  <div>
                    <dt>Working days</dt>
                    <dd>{d.days}</dd>
                  </div>
                  <div>
                    <dt>Booking horizon</dt>
                    <dd>{d.horizon}</dd>
                  </div>
                  <div>
                    <dt>Last changed</dt>
                    <dd>
                      {settings.isDefault || settings.updatedAt === null
                        ? "Never changed. Using the defaults."
                        : `${formatISTDateTime(settings.updatedAt)} by ${settings.updatedBy ?? "an admin"}`}
                    </dd>
                  </div>
                </dl>
                <p className="muted">
                  Changes apply to new bookings only. Bookings already made keep their slot and their day end.
                </p>
              </div>
            </section>

            <section aria-labelledby="schedule-change-heading" className="panel">
              <div className="card-head">
                <h2 id="schedule-change-heading">Change schedule</h2>
              </div>
              <ScheduleForm initial={initial} days={days} />
            </section>
          </div>
        </div>
      </main>
    </>
  );
}
