"use client";

import { useActionState, useState } from "react";
import { formatISTDateTime } from "@/lib/date-utils";
import {
  resetCleanerPasswordAction,
  toggleCleanerStatusAction,
  type CleanerManageState,
} from "@/actions/cleaning-manage";

/** The only cleaner columns the admin page sends to the client (never the password hash). */
export interface CleanerAccountRow {
  id: number;
  username: string;
  displayName: string;
  phone: string | null;
  isActive: boolean;
  createdAt: Date;
}

interface CleanerManageListProps {
  users: CleanerAccountRow[];
}

const initialState: CleanerManageState = {};

export function CleanerManageList({ users }: CleanerManageListProps) {
  const [resetState, resetAction, isResetting] = useActionState(
    resetCleanerPasswordAction,
    initialState
  );
  const [copied, setCopied] = useState(false);

  function handleCopy(text: string) {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="card">
      <div className="card-head">
        <h3>Cleaner accounts ({users.length})</h3>
      </div>

      <div className="stack">
        {resetState.error && <div className="alert alert-error">{resetState.error}</div>}

        {resetState.success && resetState.generatedPassword && (
          <div className="alert stack" role="status">
            <p>
              <strong>Copy this password now.</strong>
              It is hashed and will never be shown again.
            </p>
            <dl className="kv">
              <div>
                <dt>Password reset for</dt>
                <dd>{resetState.username}</dd>
              </div>
              <div>
                <dt>New one-time password</dt>
                <dd className="mono big">
                  {resetState.generatedPassword}
                </dd>
              </div>
            </dl>
            <div className="actions">
              <button
                type="button"
                onClick={() => handleCopy(resetState.generatedPassword!)}
                className="btn btn-sm"
              >
                {copied ? "Copied" : "Copy password"}
              </button>
            </div>
          </div>
        )}

        {users.length === 0 ? (
          <div className="empty">No cleaner accounts yet.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Username</th>
                  <th scope="col">Phone</th>
                  <th scope="col">Created (IST)</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <strong>{u.displayName}</strong>
                    </td>
                    <td className="mono">{u.username}</td>
                    <td className="nowrap">
                      {u.phone ?? <span className="muted">Not set</span>}
                    </td>
                    <td className="muted nowrap">{formatISTDateTime(u.createdAt)}</td>
                    <td>
                      {u.isActive ? (
                        <span className="tag tag-lime">Active</span>
                      ) : (
                        <span className="tag tag-error">Deactivated</span>
                      )}
                    </td>
                    <td>
                      <div className="actions" style={{ justifyContent: "flex-end" }}>
                        <form action={resetAction}>
                          <input type="hidden" name="userId" value={u.id} />
                          <button
                            type="submit"
                            disabled={isResetting}
                            className="btn btn-sm"
                          >
                            Reset password
                          </button>
                        </form>

                        <form action={toggleCleanerStatusAction}>
                          <input type="hidden" name="userId" value={u.id} />
                          <button
                            type="submit"
                            className={u.isActive ? "btn btn-danger btn-sm" : "btn btn-sm"}
                          >
                            {u.isActive ? "Deactivate" : "Activate"}
                          </button>
                        </form>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
