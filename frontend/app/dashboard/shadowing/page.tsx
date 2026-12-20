"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import ConfirmDialog from "../../components/ConfirmDialog";
import { API_BASE as ENV_API_BASE } from "../../lib/api";
import {
  AuthExpiredError,
  audioExtensionFromMime,
  fetchShadowingRecording,
  type ShadowingAttemptSummaryResponse,
  type ShadowingWordFeedbackItem,
} from "../listenRecording";

const API_BASE = ENV_API_BASE || "http://127.0.0.1:8000";
const PAGE_SIZE = 5;

function formatAttemptDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString();
  }
}

function HighlightedReference({
  words,
  fallbackText,
}: {
  words?: ShadowingWordFeedbackItem[];
  fallbackText: string;
}) {
  if (!words || words.length === 0) {
    return <p className="text-sm leading-relaxed text-ui-text">{fallbackText}</p>;
  }
  return (
    <p className="text-sm leading-relaxed text-ui-text">
      {words.map((word, idx) => {
        const cls =
          word.status === "missing"
            ? "line-through text-ui-accent/80"
            : word.status === "mismatch"
            ? "underline decoration-2 decoration-brand-secondary text-ui-accent"
            : word.status === "unclear"
            ? "underline decoration-dotted decoration-2 decoration-amber-500 text-ui-text"
            : "text-ui-text";
        return (
          <span key={`${word.text}-${idx}`}>
            <span className={cls} title={word.note || undefined}>
              {word.text}
            </span>
            {idx < words.length - 1 ? " " : ""}
          </span>
        );
      })}
    </p>
  );
}

export default function ShadowingDashboardPage() {
  const [history, setHistory] = useState<ShadowingAttemptSummaryResponse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedFeedback, setExpandedFeedback] = useState<Record<string, boolean>>({});
  const [expandedWords, setExpandedWords] = useState<Record<string, boolean>>({});
  const [openPlayers, setOpenPlayers] = useState<Record<string, boolean>>({});
  const [loadingAudioKey, setLoadingAudioKey] = useState<string | null>(null);
  const [audioErrors, setAudioErrors] = useState<Record<string, string>>({});

  // Keyed by `${attemptId}:user` or `${attemptId}:reference`
  const [audioSources, setAudioSources] = useState<
    Record<string, { url: string; mimeType: string | null }>
  >({});
  const audioSourcesRef = useRef<Record<string, { url: string; mimeType: string | null }>>({});
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);

  const handleSessionExpired = useCallback(() => {
    localStorage.removeItem("token");
    window.dispatchEvent(new Event("authChange"));
  }, []);

  useEffect(() => {
    return () => {
      Object.values(audioSourcesRef.current).forEach(({ url }) => {
        if (url.startsWith("blob:")) URL.revokeObjectURL(url);
      });
    };
  }, []);

  const removeAttemptAudio = useCallback((attemptId: string) => {
    setAudioSources((prev) => {
      const next = { ...prev };
      for (const suffix of ["user", "reference"]) {
        const key = `${attemptId}:${suffix}`;
        if (next[key]?.url.startsWith("blob:")) {
          URL.revokeObjectURL(next[key].url);
        }
        delete next[key];
      }
      audioSourcesRef.current = next;
      return next;
    });
  }, []);

  useEffect(() => {
    const token = localStorage.getItem("token");
    if (!token) {
      setError("Please log in to review your shadowing history.");
      setLoading(false);
      return;
    }

    const fetchHistory = async () => {
      try {
        const response = await fetch(`${API_BASE}/shadowing/history`, {
          headers: { Authorization: "Bearer " + token },
        });
        if (response.status === 401) {
          handleSessionExpired();
          throw new Error("Session expired. Please log in again.");
        }
        if (!response.ok) {
          const detail = (await response.json().catch(() => ({}))) as { detail?: string };
          throw new Error(detail.detail || "Unable to load shadowing history.");
        }
        const data = (await response.json()) as ShadowingAttemptSummaryResponse[];
        setHistory(data);
        setCurrentPage(1);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Unable to load shadowing history.");
      } finally {
        setLoading(false);
      }
    };

    void fetchHistory();
  }, [handleSessionExpired]);

  const stats = useMemo(() => {
    const scores = history
      .map((a) => a.overall_score)
      .filter((s): s is number => typeof s === "number");
    const pacing = history
      .map((a) => a.pacing_score)
      .filter((s): s is number => typeof s === "number");
    const avgOverall =
      scores.length > 0 ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null;
    const avgPacing =
      pacing.length > 0 ? Math.round(pacing.reduce((a, b) => a + b, 0) / pacing.length) : null;
    return {
      count: history.length,
      avgOverall: avgOverall !== null ? `${avgOverall} / 100` : "—",
      avgPacing: avgPacing !== null ? `${avgPacing}%` : "—",
    };
  }, [history]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return history;
    return history.filter(
      (a) =>
        a.reference_transcript.toLowerCase().includes(q) ||
        (a.user_transcript && a.user_transcript.toLowerCase().includes(q)) ||
        (a.feedback && a.feedback.toLowerCase().includes(q))
    );
  }, [history, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));

  useEffect(() => {
    setCurrentPage((prev) => Math.min(prev, totalPages));
  }, [totalPages]);

  const paginated = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filtered.slice(start, start + PAGE_SIZE);
  }, [filtered, currentPage]);

  const handleToggleAudio = useCallback(
    async (attemptId: string, kind: "user" | "reference") => {
      const key = `${attemptId}:${kind}`;
      if (audioSourcesRef.current[key]) {
        setOpenPlayers((prev) => ({ ...prev, [key]: !prev[key] }));
        return;
      }

      const token = localStorage.getItem("token");
      if (!token) {
        setAudioErrors((prev) => ({
          ...prev,
          [attemptId]: "Please log in again to load this recording.",
        }));
        return;
      }

      setLoadingAudioKey(key);
      setAudioErrors((prev) => {
        const next = { ...prev };
        delete next[attemptId];
        return next;
      });

      try {
        const { blob, mimeType } = await fetchShadowingRecording(attemptId, token, kind);
        const url = URL.createObjectURL(blob);
        setAudioSources((prev) => {
          const next = { ...prev, [key]: { url, mimeType } };
          audioSourcesRef.current = next;
          return next;
        });
        setOpenPlayers((prev) => ({ ...prev, [key]: true }));
      } catch (err) {
        if (err instanceof AuthExpiredError) {
          handleSessionExpired();
          setAudioErrors((prev) => ({ ...prev, [attemptId]: err.message }));
        } else {
          setAudioErrors((prev) => ({
            ...prev,
            [attemptId]: err instanceof Error ? err.message : "Unable to load audio.",
          }));
        }
      } finally {
        setLoadingAudioKey(null);
      }
    },
    [handleSessionExpired]
  );

  const confirmDeleteAttempt = useCallback(async () => {
    if (!pendingDeleteId) return;
    const attemptId = pendingDeleteId;
    const token = localStorage.getItem("token");
    if (!token) {
      setPendingDeleteId(null);
      setDeleteError("Please log in again to delete recordings.");
      return;
    }

    setDeleteError(null);
    setDeletingId(attemptId);

    try {
      const response = await fetch(`${API_BASE}/shadowing/${attemptId}`, {
        method: "DELETE",
        headers: { Authorization: "Bearer " + token },
      });
      if (response.status === 401) {
        handleSessionExpired();
        throw new Error("Session expired. Please log in again.");
      }
      if (!response.ok) {
        const detail = (await response.json().catch(() => ({}))) as { detail?: string };
        throw new Error(detail.detail || "Failed to delete shadowing attempt.");
      }
      setHistory((prev) => prev.filter((a) => a.attempt_id !== attemptId));
      removeAttemptAudio(attemptId);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Unable to delete attempt.");
    } finally {
      setDeletingId(null);
      setPendingDeleteId(null);
    }
  }, [handleSessionExpired, pendingDeleteId, removeAttemptAudio]);

  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <header className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-end">
        <div className="space-y-2">
          <p className="page-eyebrow">Shadowing library</p>
          <h1 className="page-title">Shadowing history</h1>
          <p className="text-sm sm:text-base text-ui-muted">
            Listen back to your shadowing takes, compare pacing with reference clips, and revisit
            coaching notes.
          </p>
        </div>
        <Link href="/shadowing" className="button-primary shrink-0">
          New shadowing take
        </Link>
      </header>

      {!loading && !error && history.length > 0 && (
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-2xl border border-ui-border bg-ui-surface p-5 shadow-xs">
            <dt className="text-xs font-semibold uppercase tracking-widest text-ui-muted">
              Saved attempts
            </dt>
            <dd className="mt-2 text-2xl font-semibold tabular-nums text-ui-text">
              {stats.count}
            </dd>
          </div>
          <div className="rounded-2xl border border-ui-border bg-ui-surface p-5 shadow-xs">
            <dt className="text-xs font-semibold uppercase tracking-widest text-ui-muted">
              Avg. overall match
            </dt>
            <dd className="mt-2 text-2xl font-semibold tabular-nums text-ui-sage">
              {stats.avgOverall}
            </dd>
          </div>
          <div className="rounded-2xl border border-ui-border bg-ui-surface p-5 shadow-xs">
            <dt className="text-xs font-semibold uppercase tracking-widest text-ui-muted">
              Avg. pacing match
            </dt>
            <dd className="mt-2 text-2xl font-semibold tabular-nums text-ui-text">
              {stats.avgPacing}
            </dd>
          </div>
        </dl>
      )}

      {deleteError && (
        <p
          role="alert"
          className="rounded-2xl border border-brand-primary/30 bg-brand-primary/10 px-4 py-3 text-sm text-ui-text"
        >
          {deleteError}
        </p>
      )}

      {loading ? (
        <div className="rounded-3xl border border-ui-border bg-ui-surface p-10 text-center shadow-xs">
          <p className="text-sm text-ui-muted">Loading shadowing history…</p>
        </div>
      ) : error ? (
        <div className="rounded-3xl border border-brand-primary/30 bg-ui-surface p-8 text-center shadow-xs">
          <p className="text-sm text-ui-accent">{error}</p>
        </div>
      ) : history.length === 0 ? (
        <div className="rounded-3xl border border-ui-border bg-ui-surface p-10 text-center space-y-4 shadow-xs">
          <p className="text-base font-medium text-ui-text">No shadowing attempts saved yet</p>
          <p className="mx-auto max-w-md text-sm text-ui-muted">
            Upload or record a short 10-second reference clip, shadow it until you’re happy with the
            take, and save your comparison and coaching feedback here.
          </p>
          <Link href="/shadowing" className="button-primary">
            Try Shadowing Mode
          </Link>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              placeholder="Search reference clips, transcripts, or feedback…"
              aria-label="Search shadowing history"
              className="form-input sm:max-w-sm py-2.5 text-sm"
            />
            <p className="text-xs text-ui-muted">
              Showing {paginated.length} of {filtered.length}
            </p>
          </div>

          {filtered.length === 0 ? (
            <div className="rounded-3xl border border-ui-border bg-ui-surface p-8 text-center">
              <p className="text-sm text-ui-muted">
                No shadowing attempts matched &ldquo;{searchQuery}&rdquo;.
              </p>
            </div>
          ) : (
            <ul className="space-y-4">
              {paginated.map((attempt) => {
                const userKey = `${attempt.attempt_id}:user`;
                const refKey = `${attempt.attempt_id}:reference`;
                const userAudio = audioSources[userKey];
                const refAudio = audioSources[refKey];
                const userPlayerOpen = Boolean(userAudio && openPlayers[userKey]);
                const refPlayerOpen = Boolean(refAudio && openPlayers[refKey]);
                const issues = (attempt.words || []).filter((w) => w.status !== "match");
                const feedbackOpen = Boolean(expandedFeedback[attempt.attempt_id]);
                const wordsOpen = Boolean(expandedWords[attempt.attempt_id]);
                const rowError = audioErrors[attempt.attempt_id];

                return (
                  <li
                    key={attempt.attempt_id}
                    className="rounded-3xl border border-ui-border bg-ui-surface p-5 sm:p-6 shadow-xs transition hover:border-brand-sage/40 space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <time
                          dateTime={attempt.created_at}
                          className="text-sm font-semibold text-ui-text"
                        >
                          {formatAttemptDate(attempt.created_at)}
                        </time>
                        {typeof attempt.overall_score === "number" && (
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums ${
                              attempt.overall_score >= 80
                                ? "bg-brand-sage/15 text-ui-sage"
                                : "bg-brand-primary/10 text-ui-accent"
                            }`}
                          >
                            Overall: {Math.round(attempt.overall_score)} / 100
                          </span>
                        )}
                        {typeof attempt.accuracy_score === "number" && (
                          <span className="rounded-full bg-ui-surface-muted px-2.5 py-0.5 text-xs font-medium text-ui-muted">
                            Accuracy {Math.round(attempt.accuracy_score)}%
                          </span>
                        )}
                        {typeof attempt.pacing_score === "number" && (
                          <span className="rounded-full bg-ui-surface-muted px-2.5 py-0.5 text-xs font-medium text-ui-muted">
                            Pacing {Math.round(attempt.pacing_score)}%
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {attempt.user_audio_available && (
                          <button
                            type="button"
                            disabled={loadingAudioKey === userKey}
                            onClick={() => void handleToggleAudio(attempt.attempt_id, "user")}
                            className="cursor-pointer rounded-full border border-brand-sage/35 bg-brand-sage/10 px-3.5 py-1.5 text-xs font-semibold text-ui-sage transition hover:bg-brand-sage/20 disabled:opacity-60"
                          >
                            {loadingAudioKey === userKey
                              ? "Loading…"
                              : userPlayerOpen
                              ? "Hide my take"
                              : "Listen my take"}
                          </button>
                        )}

                        {attempt.reference_audio_available && (
                          <button
                            type="button"
                            disabled={loadingAudioKey === refKey}
                            onClick={() => void handleToggleAudio(attempt.attempt_id, "reference")}
                            className="cursor-pointer rounded-full border border-ui-border px-3.5 py-1.5 text-xs font-semibold text-ui-text transition hover:border-brand-sage hover:text-ui-sage disabled:opacity-60"
                          >
                            {loadingAudioKey === refKey
                              ? "Loading…"
                              : refPlayerOpen
                              ? "Hide reference"
                              : "Listen reference"}
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={deletingId === attempt.attempt_id}
                          onClick={() => setPendingDeleteId(attempt.attempt_id)}
                          className="cursor-pointer rounded-full border border-ui-border px-3.5 py-1.5 text-xs font-medium text-ui-muted transition hover:border-brand-primary/40 hover:text-ui-accent disabled:opacity-60"
                        >
                          {deletingId === attempt.attempt_id ? "Removing…" : "Delete"}
                        </button>
                      </div>
                    </div>

                    {rowError && (
                      <p role="alert" className="text-xs text-ui-accent">
                        {rowError}
                      </p>
                    )}

                    {(userPlayerOpen || refPlayerOpen) && (
                      <div className="space-y-2.5">
                        {userPlayerOpen && userAudio && (
                          <div className="flex flex-col gap-2 rounded-2xl border border-ui-border bg-ui-surface-muted/60 p-3.5 sm:flex-row sm:items-center">
                            <span className="shrink-0 text-xs font-semibold text-ui-sage">
                              Your take
                            </span>
                            <audio key={userAudio.url} controls className="h-10 w-full">
                              <source
                                src={userAudio.url}
                                type={userAudio.mimeType || "audio/webm"}
                              />
                            </audio>
                            <a
                              href={userAudio.url}
                              download={`shadowing-take-${attempt.attempt_id.slice(
                                0,
                                8
                              )}.${audioExtensionFromMime(userAudio.mimeType)}`}
                              className="shrink-0 rounded-full border border-ui-border bg-ui-surface px-3 py-1.5 text-center text-xs font-semibold text-ui-text hover:border-brand-sage hover:text-ui-sage"
                            >
                              Download
                            </a>
                          </div>
                        )}

                        {refPlayerOpen && refAudio && (
                          <div className="flex flex-col gap-2 rounded-2xl border border-dashed border-brand-sage/35 bg-brand-sage/5 p-3.5 sm:flex-row sm:items-center">
                            <span className="shrink-0 text-xs font-semibold text-ui-muted">
                              Reference
                            </span>
                            <audio key={refAudio.url} controls className="h-10 w-full">
                              <source
                                src={refAudio.url}
                                type={refAudio.mimeType || "audio/webm"}
                              />
                            </audio>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="rounded-2xl border border-dashed border-brand-sage/35 bg-brand-sage/5 p-3.5 space-y-1">
                        <p className="text-[11px] font-semibold uppercase tracking-widest text-ui-sage">
                          Reference ({attempt.reference_duration_seconds?.toFixed(1) ?? "—"}s
                          {attempt.reference_wpm ? ` • ${attempt.reference_wpm} WPM` : ""})
                        </p>
                        <HighlightedReference
                          words={attempt.words}
                          fallbackText={attempt.reference_transcript}
                        />
                      </div>

                      <div className="rounded-2xl border border-ui-border bg-ui-surface-muted/40 p-3.5 space-y-1">
                        <p className="text-[11px] font-semibold uppercase tracking-widest text-ui-muted">
                          Your speech ({attempt.user_duration_seconds?.toFixed(1) ?? "—"}s
                          {attempt.user_wpm ? ` • ${attempt.user_wpm} WPM` : ""})
                        </p>
                        <p className="text-sm leading-relaxed text-ui-text">
                          {attempt.user_transcript || (
                            <span className="italic text-ui-muted">No transcript stored.</span>
                          )}
                        </p>
                      </div>
                    </div>

                    {attempt.feedback && (
                      <div className="rounded-2xl border border-brand-sage/25 bg-brand-sage/5 px-4 py-3">
                        <button
                          type="button"
                          aria-expanded={feedbackOpen}
                          onClick={() =>
                            setExpandedFeedback((prev) => ({
                              ...prev,
                              [attempt.attempt_id]: !feedbackOpen,
                            }))
                          }
                          className="flex w-full cursor-pointer items-center justify-between text-left text-xs font-semibold uppercase tracking-widest text-ui-sage"
                        >
                          <span>Coaching feedback</span>
                          <span className="text-[11px] font-medium normal-case tracking-normal">
                            {feedbackOpen ? "Hide" : "View notes"}
                          </span>
                        </button>
                        {feedbackOpen && (
                          <p className="mt-3 whitespace-pre-line text-sm leading-relaxed text-ui-text">
                            {attempt.feedback}
                          </p>
                        )}
                      </div>
                    )}

                    {issues.length > 0 && (
                      <div className="rounded-2xl border border-ui-border bg-ui-surface-muted/35 px-4 py-3">
                        <button
                          type="button"
                          aria-expanded={wordsOpen}
                          onClick={() =>
                            setExpandedWords((prev) => ({
                              ...prev,
                              [attempt.attempt_id]: !wordsOpen,
                            }))
                          }
                          className="flex w-full cursor-pointer items-center justify-between text-left text-xs font-semibold uppercase tracking-widest text-ui-text"
                        >
                          <span>Words to refine ({issues.length})</span>
                          <span className="text-[11px] font-medium normal-case tracking-normal text-ui-sage">
                            {wordsOpen ? "Hide" : "View details"}
                          </span>
                        </button>
                        {wordsOpen && (
                          <ul className="mt-3 divide-y divide-ui-border text-xs">
                            {issues.map((w, idx) => (
                              <li
                                key={`${w.text}-${idx}`}
                                className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-baseline sm:justify-between"
                              >
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-semibold text-ui-text">{w.text}</span>
                                  <span className="rounded-full bg-ui-surface px-2 py-0.5 text-[11px] text-ui-accent">
                                    {w.status}
                                  </span>
                                  {w.spoken && (
                                    <span className="text-ui-muted">
                                      heard &ldquo;{w.spoken}&rdquo;
                                    </span>
                                  )}
                                </div>
                                <p className="text-ui-muted sm:max-w-md sm:text-right">
                                  {w.note}
                                </p>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {totalPages > 1 && (
            <nav aria-label="Pagination" className="flex items-center justify-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                className="cursor-pointer rounded-full border border-ui-border bg-ui-surface px-3.5 py-1.5 text-xs font-semibold text-ui-text hover:border-brand-sage hover:text-ui-sage disabled:opacity-50"
              >
                Previous
              </button>
              <span className="px-2 text-xs text-ui-muted tabular-nums">
                Page {currentPage} of {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                className="cursor-pointer rounded-full border border-ui-border bg-ui-surface px-3.5 py-1.5 text-xs font-semibold text-ui-text hover:border-brand-sage hover:text-ui-sage disabled:opacity-50"
              >
                Next
              </button>
            </nav>
          )}
        </div>
      )}
      <ConfirmDialog
        open={Boolean(pendingDeleteId)}
        title="Delete shadowing attempt?"
        description="This permanently deletes this shadowing attempt, its feedback, and saved recordings."
        confirmLabel="Delete"
        tone="danger"
        loading={Boolean(deletingId)}
        onConfirm={() => void confirmDeleteAttempt()}
        onCancel={() => setPendingDeleteId(null)}
      />
    </div>
  );
}
