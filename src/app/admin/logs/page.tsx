import { redirect } from "next/navigation";
import Link from "next/link";
import { getAdminSession } from "@/lib/auth";
import { db } from "@/db";
import {
  lockouts,
  loginAttempts,
  submissionLog,
  auditLog,
} from "@/db/schema";
import { desc, gt } from "drizzle-orm";
import { formatISTDateTime } from "@/lib/date-utils";
import { MEAL_LABELS } from "@/lib/complaint-limits";
import { AdminNav } from "../AdminNav";
import { clearLockoutAction } from "@/actions/lockout-actions";

export const dynamic = "force-dynamic";

interface AdminLogsPageProps {
  searchParams: Promise<{
    tab?: string;
  }>;
}

const TABS = [
  { id: "lockouts", label: "Active lockouts" },
  { id: "logins", label: "Login attempts" },
  { id: "submissions", label: "Submission logs" },
  { id: "audit", label: "Audit trail" },
];

const KEY_TYPE_LABELS: Record<string, string> = {
  roll_number: "Roll number",
  ip: "IP",
};

const USER_TYPE_LABELS: Record<string, string> = {
  boarder: "Boarder",
  smc: "SMC",
  admin: "Admin",
  cleaner: "Cleaner",
};

export default async function AdminLogsPage({ searchParams }: AdminLogsPageProps) {
  const session = await getAdminSession();
  if (!session) {
    redirect("/admin/login");
  }

  const params = await searchParams;
  const currentTab = params.tab || "lockouts";

  // Fetch relevant data based on tab
  const activeLockouts =
    currentTab === "lockouts"
      ? await db
          .select()
          .from(lockouts)
          .where(gt(lockouts.lockedUntil, new Date()))
          .orderBy(desc(lockouts.lockedUntil))
      : [];

  const recentLogins =
    currentTab === "logins"
      ? await db
          .select()
          .from(loginAttempts)
          .orderBy(desc(loginAttempts.attemptedAt))
          .limit(50)
      : [];

  const recentSubmissions =
    currentTab === "submissions"
      ? await db
          .select()
          .from(submissionLog)
          .orderBy(desc(submissionLog.attemptedAt))
          .limit(50)
      : [];

  const recentAudit =
    currentTab === "audit"
      ? await db
          .select()
          .from(auditLog)
          .orderBy(desc(auditLog.createdAt))
          .limit(50)
      : [];

  return (
    <>
      <AdminNav currentPath="/admin/logs" session={session} />
      <main id="main" className="page">
        <div className="wrap">
          <div className="page-head">
            <h1>Logs &amp; lockouts</h1>
          </div>

          <div className="stack-l">
            <div className="row">
              {TABS.map((t) => {
                const isActive = currentTab === t.id;
                return (
                  <Link
                    key={t.id}
                    href={`/admin/logs?tab=${t.id}`}
                    className={isActive ? "btn btn-sm btn-ink" : "btn btn-sm"}
                    aria-current={isActive ? "page" : undefined}
                  >
                    {t.label}
                  </Link>
                );
              })}
            </div>

            {currentTab === "lockouts" && (
              <section className="card">
                <div className="card-head">
                  <h2>Active security lockouts</h2>
                  <span className="tag tag-lime">{activeLockouts.length}</span>
                </div>

                {activeLockouts.length === 0 ? (
                  <div className="empty">No active IP or roll number lockouts.</div>
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Type</th>
                          <th>Target value</th>
                          <th>Locked until (IST)</th>
                          <th>Reason</th>
                          <th className="right">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeLockouts.map((l) => (
                          <tr key={l.id}>
                            <td>
                              <span className="tag">{KEY_TYPE_LABELS[l.keyType] ?? l.keyType}</span>
                            </td>
                            <td>
                              <strong>{l.keyValue}</strong>
                            </td>
                            <td className="nowrap">{formatISTDateTime(l.lockedUntil)}</td>
                            <td className="muted">{l.reason}</td>
                            <td className="right">
                              <form action={clearLockoutAction}>
                                <input type="hidden" name="lockoutId" value={l.id} />
                                <button type="submit" className="btn btn-sm">
                                  Clear lockout
                                </button>
                              </form>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            )}

            {currentTab === "logins" && (
              <section className="card">
                <div className="card-head">
                  <h2>Latest 50 login attempts</h2>
                </div>

                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Time (IST)</th>
                        <th>User type</th>
                        <th>Identifier</th>
                        <th>IP address</th>
                        <th>Outcome</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentLogins.map((lg) => (
                        <tr key={lg.id}>
                          <td className="muted nowrap">{formatISTDateTime(lg.attemptedAt)}</td>
                          <td>{USER_TYPE_LABELS[lg.userType] ?? lg.userType}</td>
                          <td>
                            <strong>{lg.identifier}</strong>
                          </td>
                          <td className="mono">{lg.ipAddress}</td>
                          <td>
                            {lg.outcome === "success" ? (
                              <span className="tag tag-lime">Success</span>
                            ) : lg.outcome === "lockout" ? (
                              <span className="tag tag-error">Locked out</span>
                            ) : (
                              <span className="tag">Failed</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {currentTab === "submissions" && (
              <section className="card">
                <div className="card-head">
                  <h2>Latest 50 complaint submission attempts</h2>
                </div>

                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Time (IST)</th>
                        <th>Roll no</th>
                        <th>Meal</th>
                        <th>IP address</th>
                        <th>Outcome</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentSubmissions.map((s) => (
                        <tr key={s.id}>
                          <td className="muted nowrap">{formatISTDateTime(s.attemptedAt)}</td>
                          <td>
                            <strong>{s.rollNumber}</strong>
                          </td>
                          <td>
                            {s.meal ? (MEAL_LABELS[s.meal] ?? s.meal) : <span className="muted">None</span>}
                          </td>
                          <td className="mono">{s.ipAddress}</td>
                          <td>
                            {s.outcome === "success" ? (
                              <span className="tag tag-lime">Success</span>
                            ) : (
                              <span className="tag mono">{s.outcome}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {currentTab === "audit" && (
              <section className="card">
                <div className="card-head">
                  <h2>Latest 50 administrative audit actions</h2>
                </div>

                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Time (IST)</th>
                        <th>Actor</th>
                        <th>Action</th>
                        <th>Target</th>
                        <th>Details</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentAudit.map((a) => (
                        <tr key={a.id}>
                          <td className="muted nowrap">{formatISTDateTime(a.createdAt)}</td>
                          <td>
                            <strong>{a.actorId}</strong>
                          </td>
                          <td>
                            <span className="tag mono">{a.action}</span>
                          </td>
                          <td>
                            {a.targetType ? (
                              `${a.targetType} #${a.targetId || ""}`
                            ) : (
                              <span className="muted">None</span>
                            )}
                          </td>
                          <td className="muted small" style={{ overflowWrap: "anywhere" }}>
                            {a.details || "None"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
        </div>
      </main>
    </>
  );
}
