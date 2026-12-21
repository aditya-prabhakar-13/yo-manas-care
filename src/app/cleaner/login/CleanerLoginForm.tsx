"use client";

import { useActionState } from "react";
import { loginCleanerAction, type CleanerLoginState } from "@/actions/cleaner-auth";

const initialState: CleanerLoginState = {};

export function CleanerLoginForm() {
  const [state, action, isPending] = useActionState(
    loginCleanerAction,
    initialState
  );

  return (
    <form action={action} className="form">
      {state.error && (
        <div className="alert alert-error" role="alert">
          <strong>Login error</strong>
          <span>{state.error}</span>
        </div>
      )}

      <div className="field">
        <label htmlFor="cleaner-username">Username</label>
        <input
          id="cleaner-username"
          type="text"
          name="username"
          required
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="e.g. ravi"
        />
      </div>

      <div className="field">
        <label htmlFor="cleaner-password">Password</label>
        <input
          id="cleaner-password"
          type="password"
          name="password"
          required
          autoComplete="current-password"
        />
      </div>

      <button
        type="submit"
        className="btn btn-primary btn-block"
        disabled={isPending}
      >
        {isPending ? "Checking…" : "Log in"}
      </button>
    </form>
  );
}
