"use client";

import { FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import ConfirmDialog from "../components/ConfirmDialog";
import PasswordChecklist, { checkPasswordRules } from "../components/PasswordChecklist";
import { API_BASE } from "../lib/api";
import { loginHref } from "../lib/auth";

type UserProfile = {
  id: number;
  username: string;
  email: string;
  created_at: string;
  role?: "user" | "admin" | "primary_admin";
  total_sessions: number;
  total_shadowing_attempts?: number;
};

type SessionSummary = {
  id: number;
  session_id: string;
  created_at: string;
  duration_seconds: number | null;
  final_transcript: string | null;
  feedback?: string | null;
  filler_word_count: number | null;
  audio_available: boolean;
};

type AvailabilityState = "idle" | "checking" | "available" | "taken";

export default function ProfilePage() {
  const router = useRouter();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [history, setHistory] = useState<SessionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Username change state
  const [usernameInput, setUsernameInput] = useState("");
  const [usernameAvailability, setUsernameAvailability] = useState<AvailabilityState>("idle");
  const [usernameMessage, setUsernameMessage] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);
  const [confirmUsernameOpen, setConfirmUsernameOpen] = useState(false);
  const [savingUsername, setSavingUsername] = useState(false);

  // Change password modal state
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);
  const passwordDialogRef = useRef<HTMLDialogElement>(null);
  const passwordDialogTitleId = useId();

  // Recording deletion state
  const [pendingDeleteSessionId, setPendingDeleteSessionId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const handleSessionExpired = () => {
    localStorage.removeItem("token");
    window.dispatchEvent(new Event("authChange"));
  };

  useEffect(() => {
    const dialog = passwordDialogRef.current;
    if (!dialog) return;
    if (passwordModalOpen && !dialog.open) {
      dialog.showModal();
    } else if (!passwordModalOpen && dialog.open) {
      dialog.close();
    }
  }, [passwordModalOpen]);

  useEffect(() => {
    const token = localStorage.getItem("token");
    if (!token) {
      setError("Please log in to view your profile.");
      setLoading(false);
      return;
    }

    const fetchProfile = async () => {
      try {
        const [profileRes, historyRes] = await Promise.all([
          fetch(`${API_BASE}/users/me`, {
            headers: { Authorization: `Bearer ${token}` },
          }),
          fetch(`${API_BASE}/session/history`, {
            headers: { Authorization: `Bearer ${token}` },
          }),
        ]);

        if (profileRes.status === 401 || historyRes.status === 401) {
          handleSessionExpired();
          throw new Error("Session expired. Please log in again.");
        }

        if (!profileRes.ok) {
          const detail = (await profileRes.json().catch(() => ({}))) as { detail?: string };
          throw new Error(detail.detail || "Unable to load profile details.");
        }
        if (!historyRes.ok) {
          const detail = (await historyRes.json().catch(() => ({}))) as { detail?: string };
          throw new Error(detail.detail || "Unable to load recording history.");
        }

        const profileData = (await profileRes.json()) as UserProfile;
        const historyData = (await historyRes.json()) as SessionSummary[];

        setProfile(profileData);
        setHistory(historyData);
        setUsernameInput(profileData.username);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Something went wrong.");
      } finally {
        setLoading(false);
      }
    };

    void fetchProfile();
  }, []);

  // Debounced live username availability check
  const trimmedUsername = usernameInput.trim();
  useEffect(() => {
    if (!profile) return;
    if (!trimmedUsername || trimmedUsername === profile.username) {
      setUsernameAvailability("idle");
      return;
    }

    const token = localStorage.getItem("token");
    const controller = new AbortController();
    setUsernameAvailability("checking");

    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ username: trimmedUsername });
        const res = await fetch(`${API_BASE}/users/check-availability?${params.toString()}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          signal: controller.signal,
        });
        if (!res.ok || controller.signal.aborted) return;
        const data = (await res.json()) as { username_available?: boolean | null };
        if (controller.signal.aborted) return;
        setUsernameAvailability(data.username_available === false ? "taken" : "available");
      } catch {
        if (!controller.signal.aborted) setUsernameAvailability("idle");
      }
    }, 350);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [profile, trimmedUsername]);

  const formattedJoinedDate = useMemo(() => {
    if (!profile) return "";
    return new Intl.DateTimeFormat(undefined, {
      year: "numeric",
      month: "long",
      day: "numeric",
    }).format(new Date(profile.created_at));
  }, [profile]);

  const recentHistory = useMemo(() => history.slice(0, 5), [history]);
  const newPasswordRules = checkPasswordRules(newPassword);
  const confirmMismatch =
    Boolean(confirmNewPassword) && confirmNewPassword !== newPassword;

  const requestUsernameSave = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!profile) return;
    setUsernameMessage(null);
    if (!trimmedUsername) {
      setUsernameMessage({ kind: "error", text: "Username cannot be empty." });
      return;
    }
    if (trimmedUsername === profile.username) {
      setUsernameMessage({ kind: "error", text: "Enter a new username to update." });
      return;
    }
    if (usernameAvailability === "taken") {
      setUsernameMessage({ kind: "error", text: "That username is already taken." });
      return;
    }
    setConfirmUsernameOpen(true);
  };

  const confirmUsernameSave = async () => {
    if (!profile) return;
    const token = localStorage.getItem("token");
    if (!token) {
      setConfirmUsernameOpen(false);
      setError("Please log in again to update your profile.");
      return;
    }

    setSavingUsername(true);
    setUsernameMessage(null);
    try {
      const response = await fetch(`${API_BASE}/users/me`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
        },
        body: JSON.stringify({ username: trimmedUsername }),
      });

      if (response.status === 401) {
        handleSessionExpired();
        throw new Error("Session expired. Please log in again.");
      }

      if (!response.ok) {
        const detail = (await response.json().catch(() => ({}))) as { detail?: string };
        throw new Error(detail.detail || "Could not update username.");
      }

      const updated = (await response.json()) as UserProfile;
      setProfile((prev) => (prev ? { ...prev, username: updated.username } : updated));
      setUsernameInput(updated.username);
      setUsernameAvailability("idle");
      setUsernameMessage({ kind: "ok", text: "Username updated successfully." });
      window.dispatchEvent(new Event("authChange"));
    } catch (err) {
      setUsernameMessage({
        kind: "error",
        text: err instanceof Error ? err.message : "Update failed.",
      });
    } finally {
      setSavingUsername(false);
      setConfirmUsernameOpen(false);
    }
  };

  const openPasswordModal = () => {
    setCurrentPassword("");
    setNewPassword("");
    setConfirmNewPassword("");
    setShowPasswords(false);
    setPasswordError(null);
    setPasswordModalOpen(true);
  };

  const handleChangePasswordSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPasswordError(null);

    if (!currentPassword) {
      setPasswordError("Enter your current password.");
      return;
    }
    if (!newPasswordRules.allMet) {
      setPasswordError("Your new password must meet all requirements below.");
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPasswordError("New passwords do not match.");
      return;
    }

    const token = localStorage.getItem("token");
    if (!token) {
      setPasswordModalOpen(false);
      setError("Please log in again to change your password.");
      return;
    }

    setSavingPassword(true);
    try {
      const response = await fetch(`${API_BASE}/users/me`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
        },
        body: JSON.stringify({
          current_password: currentPassword,
          password: newPassword,
        }),
      });

      if (response.status === 401) {
        handleSessionExpired();
        throw new Error("Session expired. Please log in again.");
      }

      if (!response.ok) {
        const detail = (await response.json().catch(() => ({}))) as { detail?: string };
        throw new Error(detail.detail || "Could not change password.");
      }

      setPasswordModalOpen(false);
      setPasswordSuccess("Password updated successfully.");
    } catch (err) {
      setPasswordError(err instanceof Error ? err.message : "Could not change password.");
    } finally {
      setSavingPassword(false);
    }
  };

  const confirmDeleteRecording = async () => {
    if (!pendingDeleteSessionId) return;
    const sessionId = pendingDeleteSessionId;
    const token = localStorage.getItem("token");
    if (!token) {
      setPendingDeleteSessionId(null);
      setDeleteError("Please log in again to delete recordings.");
      return;
    }

    setDeleteError(null);
    setDeletingId(sessionId);

    try {
      const response = await fetch(`${API_BASE}/session/${sessionId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });

      if (response.status === 401) {
        handleSessionExpired();
        throw new Error("Session expired. Please log in again.");
      }

      if (!response.ok) {
        const detail = (await response.json().catch(() => ({}))) as { detail?: string };
        throw new Error(detail.detail || "Failed to delete recording.");
      }

      setHistory((prev) => prev.filter((session) => session.session_id !== sessionId));
      setProfile((prev) =>
        prev ? { ...prev, total_sessions: Math.max(0, prev.total_sessions - 1) } : prev
      );
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Unable to delete recording.");
    } finally {
      setDeletingId(null);
      setPendingDeleteSessionId(null);
    }
  };

  return (
    <div className="w-full bg-ui-page transition-colors">
      <main className="page-container">
        <div className="mx-auto max-w-4xl space-y-8">
          <section className="rounded-3xl border border-ui-border bg-ui-surface p-6 shadow-sm sm:p-8">
            {loading ? (
              <p className="text-center text-ui-muted">Loading profile…</p>
            ) : error ? (
              <div className="space-y-4 text-center">
                <p className="text-sm text-ui-accent">{error}</p>
                <button
                  type="button"
                  className="button-primary"
                  onClick={() => router.push(loginHref("/profile"))}
                >
                  Go to login
                </button>
              </div>
            ) : profile ? (
              <div className="space-y-8">
                <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-4">
                    <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full border-2 border-brand-secondary/50 bg-brand-secondary/15 text-ui-accent">
                      <svg
                        xmlns="http://www.w3.org/2000/svg"
                        viewBox="0 0 24 24"
                        fill="currentColor"
                        aria-hidden="true"
                        className="h-8 w-8"
                      >
                        <path
                          fillRule="evenodd"
                          d="M7.5 6a4.5 4.5 0 1 1 9 0 4.5 4.5 0 0 1-9 0ZM3.751 20.105a8.25 8.25 0 0 1 16.498 0 .75.75 0 0 1-.437.695A18.683 18.683 0 0 1 12 22.5c-2.786 0-5.433-.608-7.812-1.7a.75.75 0 0 1-.437-.695Z"
                          clipRule="evenodd"
                        />
                      </svg>
                    </div>
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h1 className="page-title">{profile.username}</h1>
                        {profile.role && profile.role !== "user" && (
                          <span className="rounded-full border border-brand-sage/30 bg-brand-sage/15 px-2.5 py-0.5 text-xs font-semibold text-ui-sage">
                            {profile.role === "primary_admin" ? "Primary admin" : "Admin"}
                          </span>
                        )}
                      </div>
                      <p className="text-sm text-ui-muted">{profile.email}</p>
                      <p className="text-xs text-ui-muted">
                        Joined {formattedJoinedDate} • {profile.total_sessions} monologue sessions •{" "}
                        {profile.total_shadowing_attempts ?? 0} shadowing attempts
                      </p>
                    </div>
                  </div>
                </header>

                {passwordSuccess && (
                  <div
                    role="status"
                    className="flex items-center justify-between rounded-2xl border border-brand-sage/35 bg-brand-sage/10 px-4 py-3 text-sm text-ui-text"
                  >
                    <span>{passwordSuccess}</span>
                    <button
                      type="button"
                      onClick={() => setPasswordSuccess(null)}
                      className="cursor-pointer text-xs font-semibold text-ui-sage"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                <div className="grid gap-6 md:grid-cols-2">
                  {/* Change Username */}
                  <form
                    onSubmit={requestUsernameSave}
                    className="flex flex-col justify-between gap-4 rounded-2xl border border-ui-border bg-ui-surface-muted/35 p-5"
                  >
                    <div className="space-y-2">
                      <label className="form-label" htmlFor="username-update">
                        Username
                      </label>
                      <input
                        id="username-update"
                        type="text"
                        value={usernameInput}
                        onChange={(event) => {
                          setUsernameInput(event.target.value);
                          setUsernameMessage(null);
                        }}
                        className="form-input py-2.5"
                      />
                      {trimmedUsername && trimmedUsername !== profile.username && (
                        <p
                          aria-live="polite"
                          className={
                            usernameAvailability === "taken"
                              ? "text-xs font-medium text-ui-accent"
                              : usernameAvailability === "available"
                              ? "text-xs font-medium text-ui-sage"
                              : "text-xs text-ui-muted"
                          }
                        >
                          {usernameAvailability === "checking"
                            ? "Checking availability…"
                            : usernameAvailability === "taken"
                            ? "This username is already taken."
                            : usernameAvailability === "available"
                            ? "Username is available."
                            : ""}
                        </p>
                      )}
                      {usernameMessage && (
                        <p
                          className={
                            usernameMessage.kind === "ok"
                              ? "text-xs font-medium text-ui-sage"
                              : "text-xs font-medium text-ui-accent"
                          }
                        >
                          {usernameMessage.text}
                        </p>
                      )}
                    </div>

                    <div>
                      <button
                        type="submit"
                        disabled={
                          savingUsername ||
                          usernameAvailability === "checking" ||
                          usernameAvailability === "taken" ||
                          !trimmedUsername ||
                          trimmedUsername === profile.username
                        }
                        className="button-primary py-2.5"
                      >
                        {savingUsername ? "Updating…" : "Update username"}
                      </button>
                    </div>
                  </form>

                  {/* Password Security Card */}
                  <div className="flex flex-col justify-between gap-4 rounded-2xl border border-ui-border bg-ui-surface-muted/35 p-5">
                    <div className="space-y-1.5">
                      <h2 className="text-sm font-semibold text-ui-text">Password & Security</h2>
                      <p className="text-xs leading-relaxed text-ui-muted">
                        Use a strong password with at least 12 characters, including an uppercase
                        letter, a number, and a special character.
                      </p>
                    </div>
                    <div>
                      <button
                        type="button"
                        onClick={openPasswordModal}
                        className="cursor-pointer rounded-xl border border-brand-secondary/40 bg-brand-secondary/10 px-4 py-2.5 text-sm font-semibold text-ui-accent transition hover:bg-brand-secondary hover:text-ui-on-brand"
                      >
                        Change password
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}
          </section>

          <section className="rounded-3xl border border-ui-border bg-ui-surface p-6 shadow-sm sm:p-8">
            <div className="mb-6 flex items-center justify-between">
              <h2 className="text-2xl font-semibold text-ui-text">Recent recordings</h2>
              <button
                type="button"
                className="cursor-pointer text-sm font-semibold text-ui-accent hover:text-ui-sage hover:underline"
                onClick={() => router.push("/dashboard")}
              >
                View dashboard
              </button>
            </div>
            {loading ? (
              <p className="text-ui-muted">Loading sessions…</p>
            ) : recentHistory.length === 0 ? (
              <p className="text-ui-muted">
                No recordings saved yet. Start a monologue to build your history!
              </p>
            ) : (
              <ul className="space-y-4">
                {recentHistory.map((session) => (
                  <li
                    key={session.session_id}
                    className="flex flex-col justify-between gap-3 rounded-2xl border border-ui-border px-4 py-3 sm:flex-row sm:items-center"
                  >
                    <div className="space-y-1">
                      <p className="font-medium text-ui-text">
                        {new Date(session.created_at).toLocaleString()}
                      </p>
                      <p className="line-clamp-2 text-sm text-ui-muted">
                        {session.final_transcript || "Transcript unavailable"}
                      </p>
                      <p className="text-xs text-ui-muted">
                        Filler words:{" "}
                        {typeof session.filler_word_count === "number"
                          ? session.filler_word_count
                          : "—"}
                      </p>
                    </div>
                    <div className="flex flex-col gap-2 sm:items-end">
                      <span className="text-xs text-ui-muted">
                        {session.duration_seconds ? `${session.duration_seconds}s` : "Duration unknown"}
                      </span>
                      <button
                        type="button"
                        onClick={() => setPendingDeleteSessionId(session.session_id)}
                        disabled={deletingId === session.session_id}
                        className="cursor-pointer self-start rounded-lg border border-ui-border px-3 py-1.5 text-xs font-semibold text-ui-accent transition hover:bg-brand-primary/10 disabled:opacity-60 sm:self-end"
                      >
                        {deletingId === session.session_id ? "Removing…" : "Delete"}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {deleteError && (
              <p className="mt-4 text-sm text-ui-accent" role="alert">
                {deleteError}
              </p>
            )}
          </section>
        </div>
      </main>

      {/* Change Password Pop-up Modal */}
      {passwordModalOpen && (
        <dialog
          ref={passwordDialogRef}
          onCancel={(e) => {
            e.preventDefault();
            if (!savingPassword) setPasswordModalOpen(false);
          }}
          aria-labelledby={passwordDialogTitleId}
          className="m-auto w-11/12 max-w-md rounded-3xl border border-ui-border bg-ui-surface p-6 text-ui-text shadow-xl backdrop:bg-black/50 sm:p-7"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="page-eyebrow text-xs">Security</p>
              <h2 id={passwordDialogTitleId} className="mt-1 text-xl font-semibold text-ui-text">
                Change password
              </h2>
            </div>
            <button
              type="button"
              disabled={savingPassword}
              onClick={() => setPasswordModalOpen(false)}
              aria-label="Close password dialog"
              className="cursor-pointer rounded-lg px-2 py-1 text-sm text-ui-muted hover:bg-brand-sage/10 hover:text-ui-text"
            >
              ✕
            </button>
          </div>

          <form onSubmit={handleChangePasswordSubmit} className="mt-5 space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="modal-current-password" className="form-label">
                Current password
              </label>
              <input
                id="modal-current-password"
                type={showPasswords ? "text" : "password"}
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                required
                className="form-input py-2.5"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor="modal-new-password" className="form-label">
                  New password
                </label>
                <button
                  type="button"
                  onClick={() => setShowPasswords((v) => !v)}
                  className="cursor-pointer text-xs font-semibold text-ui-muted hover:text-ui-sage"
                >
                  {showPasswords ? "Hide passwords" : "Show passwords"}
                </button>
              </div>
              <input
                id="modal-new-password"
                type={showPasswords ? "text" : "password"}
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
                className="form-input py-2.5"
              />
              <PasswordChecklist password={newPassword} />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="modal-confirm-password" className="form-label">
                Confirm new password
              </label>
              <input
                id="modal-confirm-password"
                type={showPasswords ? "text" : "password"}
                autoComplete="new-password"
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                required
                className="form-input py-2.5"
              />
              {confirmNewPassword && (
                <p
                  className={
                    confirmMismatch
                      ? "text-xs font-medium text-ui-accent"
                      : "text-xs font-medium text-ui-sage"
                  }
                >
                  {confirmMismatch ? "Passwords do not match." : "Passwords match."}
                </p>
              )}
            </div>

            {passwordError && (
              <p
                role="alert"
                className="rounded-xl border border-brand-primary/30 bg-brand-primary/10 px-3 py-2 text-xs text-ui-text"
              >
                {passwordError}
              </p>
            )}

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                disabled={savingPassword}
                onClick={() => setPasswordModalOpen(false)}
                className="cursor-pointer rounded-xl border border-ui-border px-4 py-2.5 text-sm font-semibold text-ui-text hover:bg-brand-sage/10"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingPassword || !newPasswordRules.allMet || confirmMismatch}
                className="button-primary py-2.5"
              >
                {savingPassword ? "Saving…" : "Save password"}
              </button>
            </div>
          </form>
        </dialog>
      )}

      <ConfirmDialog
        open={confirmUsernameOpen}
        title="Update username?"
        description={`Change your username from "${profile?.username ?? ""}" to "${trimmedUsername}"?`}
        confirmLabel="Update username"
        loading={savingUsername}
        onConfirm={() => void confirmUsernameSave()}
        onCancel={() => setConfirmUsernameOpen(false)}
      />

      <ConfirmDialog
        open={Boolean(pendingDeleteSessionId)}
        title="Delete monologue session?"
        description="This permanently deletes the session, transcript, and saved recording."
        confirmLabel="Delete"
        tone="danger"
        loading={Boolean(deletingId)}
        onConfirm={() => void confirmDeleteRecording()}
        onCancel={() => setPendingDeleteSessionId(null)}
      />
    </div>
  );
}
