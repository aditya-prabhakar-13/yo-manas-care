"use client";

import { useActionState, useState } from "react";
import { createCleanerUserAction, type CleanerManageState } from "@/actions/cleaning-manage";

const initialState: CleanerManageState = {};

export function CreateCleanerModal() {
  const [isOpen, setIsOpen] = useState(false);
  const [state, action, isPending] = useActionState(
    createCleanerUserAction,
    initialState
  );
  const [copied, setCopied] = useState(false);

  function handleCopy(text: string) {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="btn btn-ink"
      >
        Add cleaner
      </button>

      {isOpen && (
        <div className="scrim">
          <div
            className="dialog card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-cleaner-title"
          >
            <div className="card-head">
              <h2 id="create-cleaner-title">Add cleaner account</h2>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="btn btn-quiet btn-sm"
              >
                Close
              </button>
            </div>

            {state.success && state.generatedPassword ? (
              <div className="stack">
                <div className="alert stack" role="status">
                  <p>
                    <strong>Copy this password now.</strong>
                    It is hashed and will never be shown again.
                  </p>
                  <dl className="kv">
                    <div>
                      <dt>Name</dt>
                      <dd>{state.displayName}</dd>
                    </div>
                    <div>
                      <dt>Username</dt>
                      <dd>{state.username}</dd>
                    </div>
                    <div>
                      <dt>Login page</dt>
                      <dd className="mono">/cleaner/login</dd>
                    </div>
                    <div>
                      <dt>One-time password</dt>
                      <dd className="mono big">
                        {state.generatedPassword}
                      </dd>
                    </div>
                  </dl>
                </div>
                <div className="actions">
                  <button
                    type="button"
                    onClick={() => handleCopy(state.generatedPassword!)}
                    className="btn btn-primary"
                  >
                    {copied ? "Copied" : "Copy password"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsOpen(false)}
                    className="btn"
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <form action={action} className="form">
                {state.error && <div className="alert alert-error">{state.error}</div>}

                <div className="field">
                  <label htmlFor="cleaner-username">Username</label>
                  <input
                    id="cleaner-username"
                    name="username"
                    type="text"
                    required
                    autoComplete="off"
                    autoCapitalize="none"
                    placeholder="e.g. cleaner.ravi"
                  />
                  <p className="hint">3 to 30 characters: a-z 0-9 . _ -</p>
                </div>

                <div className="field">
                  <label htmlFor="cleaner-display-name">Name</label>
                  <input
                    id="cleaner-display-name"
                    name="displayName"
                    type="text"
                    required
                    maxLength={60}
                    autoComplete="off"
                  />
                  <p className="hint">Shown to boarders on their booking and to SMC.</p>
                </div>

                <div className="field">
                  <label htmlFor="cleaner-phone">Phone (optional)</label>
                  <input
                    id="cleaner-phone"
                    name="phone"
                    type="tel"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={16}
                  />
                  <p className="hint">10-digit mobile, starts with 6 to 9. Shown to SMC.</p>
                </div>

                <p className="hint">A one-time password will be generated.</p>

                <div className="actions">
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={isPending}
                  >
                    {isPending ? "Creating…" : "Create account"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsOpen(false)}
                    className="btn"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </>
  );
}
