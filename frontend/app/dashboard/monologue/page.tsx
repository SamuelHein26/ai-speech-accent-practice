"use client";

import Link from "next/link";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import ConfirmDialog from "../../components/ConfirmDialog";
import { API_BASE as ENV_API_BASE } from "../../lib/api";
import {
  AuthExpiredError,
  audioExtensionFromMime,
  fetchMonologueRecording,
  type SessionSummaryResponse,
} from "../listenRecording";

const API_BASE = ENV_API_BASE || "http://127.0.0.1:8000";
const PAGE_SIZE = 5;
const TRANSCRIPT_PREVIEW_CHARS = 320;

const FILLER_PHRASES = [
  "um",
  "uh",
  "erm",
  "hmm",
  "like",
  "so",
  "actually",
  "basically",
  "literally",
  "you know",
  "i mean",
  "kind of",
  "sort of",
] as const;

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const tokenRegex = new RegExp(
  `(\\[pause\\s+[\\d.]+s\\])|\\b(${FILLER_PHRASES.map((phrase) =>
    escapeRegex(phrase).replace(/\\s+/g, "\\\\s+")
  ).join("|")})\\b`,
  "gi"
);

function renderAnnotatedTranscript(text: string): ReactNode[] {
  if (!text) return [];
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;
  let match: RegExpExecArray | null;
  tokenRegex.lastIndex = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    const start = match.index;
    if (start > lastIndex) {
      nodes.push(<Fragment key={`t-${key++}`}>{text.slice(lastIndex, start)}</Fragment>);
    }
    const full = match[0];
    if (match[1]) {
      nodes.push(
        <span
          key={`p-${key++}`}
          className="mx-0.5 inline-flex items-center rounded-full border border-ui-border bg-ui-surface-muted px-2 py-0.5 text-xs font-medium text-ui-muted"
        >
          {full.replace(/^\[|\]$/g, "")}
        </span>
      );
    } else {
      nodes.push(
        <mark
          key={`f-${key++}`}
          className="rounded bg-brand-primary/15 px-1 text-ui-text dark:bg-brand-primary/25"
        >
          {full}
        </mark>
      );
    }
    lastIndex = start + full.length;
  }

  if (lastIndex < text.length) {
    nodes.push(<Fragment key={`t-${key++}`}>{text.slice(lastIndex)}</Fragment>);
  }
  return nodes.length ? nodes : [text];
}

function countPauses(transcript: string | null): number {
  if (!transcript) return 0;
  const matches = transcript.match(/\[pause\s+[\d.]+s\]/gi);
  return matches ? matches.length : 0;
}

function formatDuration(seconds: number | null): string {
  if (seconds === null || seconds === undefined) return "—";
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

function formatTotalSpeakingTime(totalSeconds: number): string {
  if (totalSeconds <= 0) return "0m";
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const hours = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${mins}m`;
}

function formatSessionDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString();
  }
}

export default function MonologueDashboardPage() {
  const [history, setHistory] = useState<SessionSummaryResponse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedTranscripts, setExpandedTranscripts] = useState<Record<string, boolean>>({});
  const [expandedFeedback, setExpandedFeedback] = useState<Record<string, boolean>>({});
  const [openPlayers, setOpenPlayers] = useState<Record<string, boolean>>({});
  const [loadingAudioId, setLoadingAudioId] = useState<string | null>(null);
  const [audioErrors, setAudioErrors] = useState<Record<string, string>>({});
  const [audioSources, setAudioSources] = useState<
    Record<string, { url: string; mimeType: string | null }>
  >({});
  const audioSourcesRef = useRef<Record<string, { url: string; mimeType: string | null }>>({});
  const pendingRevokesRef = useRef<string[]>([]);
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
    (sessionId: string, nextValue: { url: string; mimeType: string | null }) => {
      setAudioSources((prev) => {
        const existing = prev[sessionId];
        if (
          existing &&
          existing.url === nextValue.url &&
          existing.mimeType === nextValue.mimeType
        ) {
          audioSourcesRef.current = prev;
          return prev;
        }
        const next = { ...prev, [sessionId]: nextValue };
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
    (sessionId: string) => {
      setAudioSources((prev) => {
        const existing = prev[sessionId];
        if (!existing) return prev;
        const next = { ...prev };
        delete next[sessionId];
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
      setError("Please log in to view your dashboard.");
      setLoading(false);
      return;
    }

    const fetchHistory = async () => {
      try {
        const response = await fetch(`${API_BASE}/session/history`, {
          headers: { Authorization: "Bearer " + token },
        });

        if (response.status === 401) {
          handleSessionExpired();
          throw new Error("Session expired. Please log in again.");
        }

        if (!response.ok) {
          const detail = (await response.json().catch(() => ({}))) as { detail?: string };
          throw new Error(detail.detail || "Unable to load session history.");
        }

        const data = (await response.json()) as SessionSummaryResponse[];
        setHistory(data);
        setCurrentPage(1);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unable to load dashboard.";
        setError(message);
      } finally {
        setLoading(false);
      }
    };

    void fetchHistory();
  }, [handleSessionExpired]);

  const stats = useMemo(() => {
    const totalSeconds = history.reduce((acc, s) => acc + (s.duration_seconds || 0), 0);
    const fillerValues = history
      .map((s) => s.filler_word_count)
      .filter((v): v is number => typeof v === "number");
    const avgFiller =
      fillerValues.length > 0
        ? (fillerValues.reduce((a, b) => a + b, 0) / fillerValues.length).toFixed(1)
        : "—";
    return {
      count: history.length,
      totalTime: formatTotalSpeakingTime(totalSeconds),
      avgFiller,
    };
  }, [history]);

  const filteredHistory = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return history;
    return history.filter(
      (s) =>
        (s.final_transcript && s.final_transcript.toLowerCase().includes(q)) ||
        (s.feedback && s.feedback.toLowerCase().includes(q))
    );
  }, [history, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredHistory.length / PAGE_SIZE));

  useEffect(() => {
    setCurrentPage((prev) => Math.min(prev, totalPages));
  }, [totalPages]);

  const paginatedHistory = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredHistory.slice(start, start + PAGE_SIZE);
  }, [filteredHistory, currentPage]);

  const handleToggleAudio = useCallback(
    async (sessionId: string) => {
      if (audioSourcesRef.current[sessionId]) {
        setOpenPlayers((prev) => ({ ...prev, [sessionId]: !prev[sessionId] }));
        return;
      }

      const token = localStorage.getItem("token");
      if (!token) {
        setAudioErrors((prev) => ({
          ...prev,
          [sessionId]: "Please log in again to load this recording.",
        }));
        return;
      }

      setLoadingAudioId(sessionId);
      setAudioErrors((prev) => {
        const next = { ...prev };
        delete next[sessionId];
        return next;
      });

      try {
        const { summary, blob, mimeType } = await fetchMonologueRecording(sessionId, token);

        setHistory((prev) =>
          prev.map((session) =>
            session.session_id === sessionId
              ? {
                  ...session,
                  duration_seconds: summary.duration_seconds,
                  final_transcript: summary.final_transcript,
                  feedback: summary.feedback ?? session.feedback,
                  filler_word_count: summary.filler_word_count,
                  audio_available: summary.audio_available,
                }
              : session
          )
        );

        const objectUrl = URL.createObjectURL(blob);
        upsertAudioSource(sessionId, { url: objectUrl, mimeType });
        setOpenPlayers((prev) => ({ ...prev, [sessionId]: true }));
      } catch (err) {
        if (err instanceof AuthExpiredError) {
          handleSessionExpired();
          setAudioErrors((prev) => ({ ...prev, [sessionId]: err.message }));
        } else {
          const message = err instanceof Error ? err.message : "Unable to fetch audio.";
          setAudioErrors((prev) => ({ ...prev, [sessionId]: message }));
        }
      } finally {
        setLoadingAudioId(null);
      }
    },
    [handleSessionExpired, upsertAudioSource]
  );

  const confirmDeleteRecording = useCallback(async () => {
    if (!pendingDeleteId) return;
    const sessionId = pendingDeleteId;
    const token = localStorage.getItem("token");
    if (!token) {
      setPendingDeleteId(null);
      setDeleteError("Please log in again to delete recordings.");
      return;
    }

    setDeleteError(null);
    setDeletingId(sessionId);

    try {
      const response = await fetch(`${API_BASE}/session/${sessionId}`, {
        method: "DELETE",
        headers: { Authorization: "Bearer " + token },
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
      removeAudioSource(sessionId);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unable to delete recording.";
      setDeleteError(message);
    } finally {
      setDeletingId(null);
      setPendingDeleteId(null);
    }
  }, [handleSessionExpired, pendingDeleteId, removeAudioSource]);

  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <header className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-end">
        <div className="space-y-2">
          <p className="page-eyebrow">Practice journal</p>
          <h1 className="page-title">Monologue history</h1>
          <p className="text-sm sm:text-base text-ui-muted">
            Revisit your transcripts, coaching notes, and saved speaking takes.
          </p>
        </div>
        <Link href="/monologue" className="button-primary shrink-0">
          New monologue
        </Link>
      </header>

      {!loading && !error && history.length > 0 && (
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-2xl border border-ui-border bg-ui-surface p-5 shadow-xs">
            <dt className="text-xs font-semibold uppercase tracking-widest text-ui-muted">
              Saved sessions
            </dt>
            <dd className="mt-2 text-2xl font-semibold tabular-nums text-ui-text">
              {stats.count}
            </dd>
          </div>
          <div className="rounded-2xl border border-ui-border bg-ui-surface p-5 shadow-xs">
            <dt className="text-xs font-semibold uppercase tracking-widest text-ui-muted">
              Speaking time
            </dt>
            <dd className="mt-2 text-2xl font-semibold tabular-nums text-ui-sage">
              {stats.totalTime}
            </dd>
          </div>
          <div className="rounded-2xl border border-ui-border bg-ui-surface p-5 shadow-xs">
            <dt className="text-xs font-semibold uppercase tracking-widest text-ui-muted">
              Avg. filler words
            </dt>
            <dd className="mt-2 text-2xl font-semibold tabular-nums text-ui-text">
              {stats.avgFiller}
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
          <p className="text-sm text-ui-muted">Loading your monologue sessions…</p>
        </div>
      ) : error ? (
        <div className="rounded-3xl border border-brand-primary/30 bg-ui-surface p-8 text-center shadow-xs">
          <p className="text-sm text-ui-accent">{error}</p>
        </div>
      ) : history.length === 0 ? (
        <div className="rounded-3xl border border-ui-border bg-ui-surface p-10 text-center space-y-4 shadow-xs">
          <p className="text-base font-medium text-ui-text">No monologue sessions saved yet</p>
          <p className="mx-auto max-w-md text-sm text-ui-muted">
            Speak freely for up to three minutes with live transcription, topic prompts, and coaching feedback.
          </p>
          <Link href="/monologue" className="button-primary">
            Start your first monologue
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
              placeholder="Search transcripts or coaching notes…"
              aria-label="Search monologue sessions"
              className="form-input sm:max-w-sm py-2.5 text-sm"
            />
            <p className="text-xs text-ui-muted">
              Showing {paginatedHistory.length} of {filteredHistory.length} session
              {filteredHistory.length === 1 ? "" : "s"}
            </p>
          </div>

          {filteredHistory.length === 0 ? (
            <div className="rounded-3xl border border-ui-border bg-ui-surface p-8 text-center">
              <p className="text-sm text-ui-muted">No sessions matched &ldquo;{searchQuery}&rdquo;.</p>
            </div>
          ) : (
            <ul className="space-y-4">
              {paginatedHistory.map((session) => {
                const audioEntry = audioSources[session.session_id];
                const audioUrl = audioEntry?.url;
                const audioType = audioEntry?.mimeType || "audio/webm";
                const playerVisible = Boolean(audioUrl && openPlayers[session.session_id]);
                const rawTranscript = session.final_transcript || "";
                const isLong = rawTranscript.length > TRANSCRIPT_PREVIEW_CHARS;
                const isExpanded = Boolean(expandedTranscripts[session.session_id]);
                const displayedTranscript =
                  isLong && !isExpanded
                    ? `${rawTranscript.slice(0, TRANSCRIPT_PREVIEW_CHARS).trimEnd()}…`
                    : rawTranscript;
                const pauseCount = countPauses(session.final_transcript);
                const feedbackOpen = Boolean(expandedFeedback[session.session_id]);
                const rowAudioError = audioErrors[session.session_id];

                return (
                  <li
                    key={session.session_id}
                    className="rounded-3xl border border-ui-border bg-ui-surface p-5 sm:p-6 shadow-xs transition hover:border-brand-sage/40 space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <time
                          dateTime={session.created_at}
                          className="text-sm font-semibold text-ui-text"
                        >
                          {formatSessionDate(session.created_at)}
                        </time>
                        <span className="rounded-full bg-ui-surface-muted px-2.5 py-0.5 text-xs font-medium text-ui-muted">
                          {formatDuration(session.duration_seconds)}
                        </span>
                        {typeof session.filler_word_count === "number" && (
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                              session.filler_word_count === 0
                                ? "bg-brand-sage/15 text-ui-sage"
                                : "bg-brand-primary/10 text-ui-accent"
                            }`}
                          >
                            {session.filler_word_count} filler{" "}
                            {session.filler_word_count === 1 ? "word" : "words"}
                          </span>
                        )}
                        {pauseCount > 0 && (
                          <span className="rounded-full bg-ui-surface-muted px-2.5 py-0.5 text-xs font-medium text-ui-muted">
                            {pauseCount} {pauseCount === 1 ? "pause" : "pauses"}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {session.audio_available ? (
                          <button
                            type="button"
                            onClick={() => void handleToggleAudio(session.session_id)}
                            disabled={loadingAudioId === session.session_id}
                            className="cursor-pointer rounded-full border border-brand-sage/35 bg-brand-sage/10 px-3.5 py-1.5 text-xs font-semibold text-ui-sage transition hover:bg-brand-sage/20 disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            {loadingAudioId === session.session_id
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
                          onClick={() => setPendingDeleteId(session.session_id)}
                          disabled={deletingId === session.session_id}
                          className="cursor-pointer rounded-full border border-ui-border px-3.5 py-1.5 text-xs font-medium text-ui-muted transition hover:border-brand-primary/40 hover:text-ui-accent disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {deletingId === session.session_id ? "Removing…" : "Delete"}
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
                          download={`comftalk-monologue-${session.session_id.slice(0, 8)}.${audioExtensionFromMime(audioEntry?.mimeType ?? null)}`}
                          className="shrink-0 rounded-full border border-ui-border bg-ui-surface px-3.5 py-1.5 text-center text-xs font-semibold text-ui-text transition hover:border-brand-sage hover:text-ui-sage"
                        >
                          Download
                        </a>
                      </div>
                    )}

                    <div className="space-y-2">
                      {rawTranscript ? (
                        <>
                          <p className="whitespace-pre-wrap text-sm leading-relaxed text-ui-text">
                            {renderAnnotatedTranscript(displayedTranscript)}
                          </p>
                          {isLong && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedTranscripts((prev) => ({
                                  ...prev,
                                  [session.session_id]: !isExpanded,
                                }))
                              }
                              className="cursor-pointer text-xs font-semibold text-ui-sage hover:underline"
                            >
                              {isExpanded ? "Show less" : "Read full transcript"}
                            </button>
                          )}
                        </>
                      ) : (
                        <p className="text-sm italic text-ui-muted">
                          No transcript stored for this session.
                        </p>
                      )}
                    </div>

                    {session.feedback && (
                      <div className="rounded-2xl border border-brand-sage/25 bg-brand-sage/5 px-4 py-3">
                        <button
                          type="button"
                          aria-expanded={feedbackOpen}
                          onClick={() =>
                            setExpandedFeedback((prev) => ({
                              ...prev,
                              [session.session_id]: !feedbackOpen,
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
                            {session.feedback}
                          </p>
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
      <ConfirmDialog
        open={Boolean(pendingDeleteId)}
        title="Delete monologue session?"
        description="This permanently deletes this session, its transcript, coaching notes, and saved recording."
        confirmLabel="Delete"
        tone="danger"
        loading={Boolean(deletingId)}
        onConfirm={() => void confirmDeleteRecording()}
        onCancel={() => setPendingDeleteId(null)}
      />
    </div>
  );
}
