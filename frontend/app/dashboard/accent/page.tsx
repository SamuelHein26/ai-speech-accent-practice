"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { API_BASE as ENV_API_BASE } from "../../lib/api";
import {
  AuthExpiredError,
  audioExtensionFromMime,
  fetchAccentRecording,
  type AccentAttemptSummaryResponse,
  type AccentWordFeedbackItem,
} from "../listenRecording";

const API_BASE = ENV_API_BASE || "http://127.0.0.1:8000";
const PAGE_SIZE = 5;

type AccentFilter = "all" | "american" | "british";

const formatAccentLabel = (value: string) =>
  value.toLowerCase() === "british"
    ? "British English"
    : value.toLowerCase() === "american"
    ? "American English"
    : value.charAt(0).toUpperCase() + value.slice(1);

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

function PromptWithWordHighlights({
  words,
  fallbackText,
}: {
  words?: AccentWordFeedbackItem[];
  fallbackText?: string | null;
}) {
  if (!words || words.length === 0) {
    if (!fallbackText) return null;
    return <p className="text-sm leading-relaxed text-ui-text">{fallbackText}</p>;
  }

  return (
    <p className="text-sm leading-relaxed text-ui-text">
      {words.map((word, idx) => {
        const isIssue = word.status !== "ok";
        return (
          <span key={`${word.text}-${idx}`}>
            <span
              title={word.note || undefined}
              className={
                isIssue
                  ? "underline decoration-2 decoration-brand-secondary text-ui-accent"
                  : "text-ui-text"
              }
            >
              {word.text}
            </span>
            {idx < words.length - 1 ? " " : ""}
          </span>
        );
      })}
    </p>
  );
}

export default function AccentDashboardPage() {
  const [accentHistory, setAccentHistory] = useState<AccentAttemptSummaryResponse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [accentFilter, setAccentFilter] = useState<AccentFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedWords, setExpandedWords] = useState<Record<string, boolean>>({});
  const [openPlayers, setOpenPlayers] = useState<Record<string, boolean>>({});
  const [loadingAudioId, setLoadingAudioId] = useState<string | null>(null);
  const [audioErrors, setAudioErrors] = useState<Record<string, string>>({});

  const [audioSources, setAudioSources] = useState<
    Record<string, { url: string; mimeType: string | null }>
  >({});
  const audioSourcesRef = useRef<
    Record<string, { url: string; mimeType: string | null }>
  >({});
  const pendingRevokesRef = useRef<string[]>([]);

  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);

  const handleSessionExpired = useCallback(() => {
    localStorage.removeItem("token");
    window.dispatchEvent(new Event("authChange"));
  }, []);

  useEffect(() => {
    return () => {
      pendingRevokesRef.current.forEach((url) => {
        if (url.startsWith("blob:")) URL.revokeObjectURL(url);
      });
      pendingRevokesRef.current = [];
      Object.values(audioSourcesRef.current).forEach(({ url }) => {
        if (url.startsWith("blob:")) URL.revokeObjectURL(url);
      });
    };
  }, []);

  useEffect(() => {
    if (!pendingRevokesRef.current.length) return;
    const urls = pendingRevokesRef.current.splice(0);
    urls.forEach((url) => {
      if (url.startsWith("blob:")) URL.revokeObjectURL(url);
    });
  }, [audioSources]);

  const queueForRevoke = useCallback((url: string | null | undefined) => {
    if (url && url.startsWith("blob:")) {
      pendingRevokesRef.current.push(url);
    }
  }, []);

  const upsertAudioSource = useCallback(
    (attemptId: string, nextValue: { url: string; mimeType: string | null }) => {
      setAudioSources((prev) => {
        const existing = prev[attemptId];
        if (
          existing &&
          existing.url === nextValue.url &&
          existing.mimeType === nextValue.mimeType
        ) {
          audioSourcesRef.current = prev;
          return prev;
        }
        const next = { ...prev, [attemptId]: nextValue };
        if (existing?.url && existing.url !== nextValue.url) {
          queueForRevoke(existing.url);
        }
        audioSourcesRef.current = next;
        return next;
      });
    },
    [queueForRevoke]
  );

  const removeAudioSource = useCallback(
    (attemptId: string) => {
      setAudioSources((prev) => {
        const existing = prev[attemptId];
        if (!existing) return prev;
        const next = { ...prev };
        delete next[attemptId];
        queueForRevoke(existing.url);
        audioSourcesRef.current = next;
        return next;
      });
    },
    [queueForRevoke]
  );

  useEffect(() => {
    const token = localStorage.getItem("token");
    if (!token) {
      setError("Please log in to review accent practice attempts.");
      setLoading(false);
      return;
    }

    const fetchAccent = async () => {
      try {
        const response = await fetch(`${API_BASE}/accent/history`, {
          headers: { Authorization: "Bearer " + token },
        });

        if (response.status === 401) {
          handleSessionExpired();
          throw new Error("Session expired. Please log in again.");
        }

        if (!response.ok) {
          const detail = (await response.json().catch(() => ({}))) as { detail?: string };
          throw new Error(detail.detail || "Unable to load accent practice history.");
        }

        const data = (await response.json()) as AccentAttemptSummaryResponse[];
        setAccentHistory(data);
        setCurrentPage(1);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Unable to load accent practice history.";
        setError(message);
      } finally {
        setLoading(false);
      }
    };

    void fetchAccent();
  }, [handleSessionExpired]);

  const stats = useMemo(() => {
    const scores = accentHistory
      .map((a) => a.score)
      .filter((s): s is number => typeof s === "number");
    const avg =
      scores.length > 0
        ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
        : null;
    const best = scores.length > 0 ? Math.round(Math.max(...scores)) : null;
    return {
      count: accentHistory.length,
      avgScore: avg !== null ? `${avg} / 100` : "—",
      bestScore: best !== null ? `${best} / 100` : "—",
    };
  }, [accentHistory]);

  const filteredAttempts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return accentHistory.filter((a) => {
      if (accentFilter !== "all" && a.accent_target.toLowerCase() !== accentFilter) {
        return false;
      }
      if (!q) return true;
      return (
        (a.expected_text && a.expected_text.toLowerCase().includes(q)) ||
        (a.transcript && a.transcript.toLowerCase().includes(q))
      );
    });
  }, [accentHistory, accentFilter, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredAttempts.length / PAGE_SIZE));

  useEffect(() => {
    setCurrentPage((prev) => Math.min(prev, totalPages));
  }, [totalPages]);

  const paginatedAttempts = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredAttempts.slice(start, start + PAGE_SIZE);
  }, [filteredAttempts, currentPage]);

  const handleToggleAudio = useCallback(
    async (attemptId: string) => {
      if (audioSourcesRef.current[attemptId]) {
        setOpenPlayers((prev) => ({ ...prev, [attemptId]: !prev[attemptId] }));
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

      setLoadingAudioId(attemptId);
      setAudioErrors((prev) => {
        const next = { ...prev };
        delete next[attemptId];
        return next;
      });

      try {
        const { summary, blob, mimeType } = await fetchAccentRecording(attemptId, token);

        setAccentHistory((prev) =>
          prev.map((attempt) =>
            attempt.attempt_id === attemptId
              ? {
                  ...attempt,
                  accent_target: summary.accent_target,
                  expected_text: summary.expected_text ?? attempt.expected_text,
                  score: summary.score,
                  transcript: summary.transcript,
                  words: summary.words ?? attempt.words,
                  audio_available: summary.audio_available,
                }
              : attempt
          )
        );

        const objectUrl = URL.createObjectURL(blob);
        upsertAudioSource(attemptId, { url: objectUrl, mimeType });
        setOpenPlayers((prev) => ({ ...prev, [attemptId]: true }));
      } catch (err) {
        if (err instanceof AuthExpiredError) {
          handleSessionExpired();
          setAudioErrors((prev) => ({ ...prev, [attemptId]: err.message }));
        } else {
          const message =
            err instanceof Error ? err.message : "Unable to fetch accent practice audio.";
          setAudioErrors((prev) => ({ ...prev, [attemptId]: message }));
        }
      } finally {
        setLoadingAudioId(null);
      }
    },
    [handleSessionExpired, upsertAudioSource]
  );

  const handleDeleteAttempt = useCallback(
    async (attemptId: string) => {
      if (
        !window.confirm(
          "Delete this accent practice attempt and its saved recording? This cannot be undone."
        )
      ) {
        return;
      }

      const token = localStorage.getItem("token");
      if (!token) {
        setDeleteError("Please log in again to delete recordings.");
        return;
      }

      setDeleteError(null);
      setDeletingId(attemptId);

      try {
        const response = await fetch(`${API_BASE}/accent/${attemptId}`, {
          method: "DELETE",
          headers: { Authorization: "Bearer " + token },
        });

        if (response.status === 401) {
          handleSessionExpired();
          throw new Error("Session expired. Please log in again.");
        }

        if (!response.ok) {
          const detail = (await response.json().catch(() => ({}))) as { detail?: string };
          throw new Error(detail.detail || "Failed to delete accent attempt.");
        }

        setAccentHistory((prev) =>
          prev.filter((attempt) => attempt.attempt_id !== attemptId)
        );
        removeAudioSource(attemptId);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Unable to delete accent attempt.";
        setDeleteError(message);
      } finally {
        setDeletingId(null);
      }
    },
    [handleSessionExpired, removeAudioSource]
  );

  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <header className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-end">
        <div className="space-y-2">
          <p className="page-eyebrow">Pronunciation drills</p>
          <h1 className="page-title">Accent training history</h1>
          <p className="text-sm sm:text-base text-ui-muted">
            Compare target prompts with what was heard, review word notes, and replay takes.
          </p>
        </div>
        <Link href="/accent" className="button-primary shrink-0">
          Practise accent
        </Link>
      </header>

      {!loading && !error && accentHistory.length > 0 && (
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
              Average clarity
            </dt>
            <dd className="mt-2 text-2xl font-semibold tabular-nums text-ui-sage">
              {stats.avgScore}
            </dd>
          </div>
          <div className="rounded-2xl border border-ui-border bg-ui-surface p-5 shadow-xs">
            <dt className="text-xs font-semibold uppercase tracking-widest text-ui-muted">
              Best score
            </dt>
            <dd className="mt-2 text-2xl font-semibold tabular-nums text-ui-accent">
              {stats.bestScore}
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
          <p className="text-sm text-ui-muted">Loading accent practice history…</p>
        </div>
      ) : error ? (
        <div className="rounded-3xl border border-brand-primary/30 bg-ui-surface p-8 text-center shadow-xs">
          <p className="text-sm text-ui-accent">{error}</p>
        </div>
      ) : accentHistory.length === 0 ? (
        <div className="rounded-3xl border border-ui-border bg-ui-surface p-10 text-center space-y-4 shadow-xs">
          <p className="text-base font-medium text-ui-text">No accent attempts saved yet</p>
          <p className="mx-auto max-w-md text-sm text-ui-muted">
            Read a short phrase aloud for American or British English and get word-by-word pronunciation feedback.
          </p>
          <Link href="/accent" className="button-primary">
            Try Accent Training
          </Link>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-3">
              <div className="inline-flex rounded-full border border-ui-border bg-ui-surface p-1">
                {(
                  [
                    { key: "all", label: "All" },
                    { key: "american", label: "American" },
                    { key: "british", label: "British" },
                  ] as const
                ).map((opt) => {
                  const active = accentFilter === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setAccentFilter(opt.key);
                        setCurrentPage(1);
                      }}
                      className={`cursor-pointer rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                        active
                          ? "bg-brand-sage/15 text-ui-sage"
                          : "text-ui-muted hover:text-ui-sage"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <input
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                placeholder="Search prompts or transcripts…"
                aria-label="Search accent attempts"
                className="form-input sm:w-64 py-2 text-sm"
              />
            </div>

            <p className="text-xs text-ui-muted">
              Showing {paginatedAttempts.length} of {filteredAttempts.length}
            </p>
          </div>

          {filteredAttempts.length === 0 ? (
            <div className="rounded-3xl border border-ui-border bg-ui-surface p-8 text-center">
              <p className="text-sm text-ui-muted">No accent attempts matched your filter.</p>
            </div>
          ) : (
            <ul className="space-y-4">
              {paginatedAttempts.map((attempt) => {
                const audioEntry = audioSources[attempt.attempt_id];
                const audioUrl = audioEntry?.url;
                const audioType = audioEntry?.mimeType || "audio/webm";
                const playerVisible = Boolean(audioUrl && openPlayers[attempt.attempt_id]);
                const wordIssues = (attempt.words || []).filter((w) => w.status !== "ok");
                const wordsOpen = Boolean(expandedWords[attempt.attempt_id]);
                const rowAudioError = audioErrors[attempt.attempt_id];
                const roundedScore =
                  typeof attempt.score === "number" ? Math.round(attempt.score) : null;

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
                        <span className="rounded-full bg-brand-sage/12 px-2.5 py-0.5 text-xs font-semibold text-ui-sage">
                          {formatAccentLabel(attempt.accent_target)}
                        </span>
                        {roundedScore !== null && (
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums ${
                              roundedScore >= 85
                                ? "bg-brand-sage/15 text-ui-sage"
                                : "bg-brand-primary/10 text-ui-accent"
                            }`}
                          >
                            Score: {roundedScore} / 100
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {attempt.audio_available ? (
                          <button
                            type="button"
                            onClick={() => void handleToggleAudio(attempt.attempt_id)}
                            disabled={loadingAudioId === attempt.attempt_id}
                            className="cursor-pointer rounded-full border border-brand-sage/35 bg-brand-sage/10 px-3.5 py-1.5 text-xs font-semibold text-ui-sage transition hover:bg-brand-sage/20 disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            {loadingAudioId === attempt.attempt_id
                              ? "Loading audio…"
                              : playerVisible
                              ? "Hide player"
                              : "Listen"}
                          </button>
                        ) : (
                          <span className="rounded-full border border-ui-border px-3 py-1 text-xs text-ui-muted">
                            No saved audio
                          </span>
                        )}

                        <button
                          type="button"
                          onClick={() => void handleDeleteAttempt(attempt.attempt_id)}
                          disabled={deletingId === attempt.attempt_id}
                          className="cursor-pointer rounded-full border border-ui-border px-3.5 py-1.5 text-xs font-medium text-ui-muted transition hover:border-brand-primary/40 hover:text-ui-accent disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {deletingId === attempt.attempt_id ? "Removing…" : "Delete"}
                        </button>
                      </div>
                    </div>

                    {rowAudioError && (
                      <p role="alert" className="text-xs text-ui-accent">
                        {rowAudioError}
                      </p>
                    )}

                    {playerVisible && audioUrl && (
                      <div className="flex flex-col gap-2 rounded-2xl border border-ui-border bg-ui-surface-muted/60 p-3.5 sm:flex-row sm:items-center">
                        <audio key={audioUrl} controls className="h-10 w-full">
                          <source src={audioUrl} type={audioType} />
                          Your browser does not support audio playback.
                        </audio>
                        <a
                          href={audioUrl}
                          download={`comftalk-accent-${attempt.attempt_id.slice(0, 8)}.${audioExtensionFromMime(audioEntry?.mimeType ?? null)}`}
                          className="shrink-0 rounded-full border border-ui-border bg-ui-surface px-3.5 py-1.5 text-center text-xs font-semibold text-ui-text transition hover:border-brand-sage hover:text-ui-sage"
                        >
                          Download
                        </a>
                      </div>
                    )}

                    <div className="grid gap-3 sm:grid-cols-2">
                      {(attempt.expected_text || (attempt.words && attempt.words.length > 0)) && (
                        <div className="rounded-2xl border border-dashed border-brand-sage/35 bg-brand-sage/5 p-3.5 space-y-1">
                          <p className="text-[11px] font-semibold uppercase tracking-widest text-ui-sage">
                            Target phrase
                          </p>
                          <PromptWithWordHighlights
                            words={attempt.words}
                            fallbackText={attempt.expected_text}
                          />
                        </div>
                      )}

                      <div className="rounded-2xl border border-ui-border bg-ui-surface-muted/40 p-3.5 space-y-1">
                        <p className="text-[11px] font-semibold uppercase tracking-widest text-ui-muted">
                          Recognised speech
                        </p>
                        <p className="text-sm leading-relaxed text-ui-text">
                          {attempt.transcript || (
                            <span className="italic text-ui-muted">No transcript stored.</span>
                          )}
                        </p>
                      </div>
                    </div>

                    {wordIssues.length > 0 && (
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
                          <span>
                            Words to polish ({wordIssues.length})
                          </span>
                          <span className="text-[11px] font-medium normal-case tracking-normal text-ui-sage">
                            {wordsOpen ? "Hide" : "View details"}
                          </span>
                        </button>

                        {wordsOpen && (
                          <ul className="mt-3 divide-y divide-ui-border text-xs">
                            {wordIssues.map((w, idx) => (
                              <li
                                key={`${w.text}-${idx}`}
                                className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-baseline sm:justify-between"
                              >
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-semibold text-ui-text">{w.text}</span>
                                  {w.spoken && (
                                    <span className="text-ui-muted">
                                      heard &ldquo;{w.spoken}&rdquo;
                                    </span>
                                  )}
                                  {typeof w.confidence === "number" && (
                                    <span className="rounded-full bg-ui-surface px-2 py-0.5 text-[11px] text-ui-muted">
                                      {Math.round(w.confidence * 100)}%
                                    </span>
                                  )}
                                </div>
                                <p className="text-ui-muted sm:max-w-md sm:text-right">
                                  {w.note || "Practise enunciating this word clearly."}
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
                className="cursor-pointer rounded-full border border-ui-border bg-ui-surface px-3.5 py-1.5 text-xs font-semibold text-ui-text transition hover:border-brand-sage hover:text-ui-sage disabled:cursor-not-allowed disabled:opacity-50"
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
                className="cursor-pointer rounded-full border border-ui-border bg-ui-surface px-3.5 py-1.5 text-xs font-semibold text-ui-text transition hover:border-brand-sage hover:text-ui-sage disabled:cursor-not-allowed disabled:opacity-50"
              >
                Next
              </button>
            </nav>
          )}
        </div>
      )}
    </div>
  );
}
