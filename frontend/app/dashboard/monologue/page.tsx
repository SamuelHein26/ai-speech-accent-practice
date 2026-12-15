"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { API_BASE as ENV_API_BASE } from "../../lib/api";
import { AuthExpiredError, fetchMonologueRecording } from "../listenRecording";

const API_BASE = ENV_API_BASE || "http://127.0.0.1:8000";
const PAGE_SIZE = 5;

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

export default function MonologueDashboardPage() {
  const [history, setHistory] = useState<SessionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadingAudioId, setLoadingAudioId] = useState<string | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [audioSources, setAudioSources] = useState<
    Record<string, { url: string; mimeType: string | null }>
  >({});
  const audioSourcesRef = useRef<Record<string, { url: string; mimeType: string | null }>>({});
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
      if (pendingRevokesRef.current.length) {
        pendingRevokesRef.current.forEach((url) => {
          if (url.startsWith("blob:")) {
            URL.revokeObjectURL(url);
          }
        });
        pendingRevokesRef.current = [];
      }
      Object.values(audioSourcesRef.current).forEach(({ url }) => URL.revokeObjectURL(url));
    };
  }, []);

  useEffect(() => {
    if (!pendingRevokesRef.current.length) {
      return;
    }
    const urls = pendingRevokesRef.current.splice(0);
    urls.forEach((url) => {
      if (url.startsWith("blob:")) {
        URL.revokeObjectURL(url);
      }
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
        if (!existing) {
          audioSourcesRef.current = prev;
          return prev;
        }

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
    setCurrentPage((prev) => {
      const total = Math.max(1, Math.ceil(history.length / PAGE_SIZE));
      return Math.min(prev, total);
    });
  }, [history.length]);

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

        const data = (await response.json()) as SessionSummary[];
        setHistory(data);
        setCurrentPage(1);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unable to load dashboard.";
        setError(message);
      } finally {
        setLoading(false);
      }
    };

    fetchHistory();
  }, [handleSessionExpired]);

  const hasRecordings = history.length > 0;
  const totalPages = Math.max(1, Math.ceil(history.length / PAGE_SIZE));
  const paginatedHistory = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return history.slice(start, start + PAGE_SIZE);
  }, [history, currentPage]);

  const pageNumbers = useMemo(
    () => Array.from({ length: totalPages }, (_, idx) => idx + 1),
    [totalPages]
  );

  const handleLoadAudio = useCallback(
    async (sessionId: string) => {
      const token = localStorage.getItem("token");
      if (!token) {
        setAudioError("Please log in again to load this recording.");
        return;
      }

      if (audioSourcesRef.current[sessionId]) {
        setAudioError(null);
        return;
      }

      setLoadingAudioId(sessionId);
      setAudioError(null);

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
      } catch (err) {
        if (err instanceof AuthExpiredError) {
          handleSessionExpired();
          setAudioError(err.message);
        } else {
          const message = err instanceof Error ? err.message : "Unable to fetch audio.";
          setAudioError(message);
        }
      } finally {
        setLoadingAudioId(null);
      }
    },
    [handleSessionExpired, upsertAudioSource]
  );

  const handleDeleteRecording = useCallback(
    async (sessionId: string) => {
      if (!window.confirm("Delete this monologue recording? This action cannot be undone.")) {
        return;
      }

      const token = localStorage.getItem("token");
      if (!token) {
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
      }
    },
    [handleSessionExpired, removeAudioSource]
  );

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-2 text-center">
        <h1 className="page-title">Your monologue dashboard</h1>
        <p className="text-sm sm:text-base text-ui-muted">
          Review your practice sessions, revisit transcripts, and listen to saved recordings.
        </p>
      </header>

      <section className="bg-ui-surface rounded-3xl shadow-lg border border-ui-border p-6 sm:p-8">
        <div className="flex flex-col gap-1 mb-6 text-center">
          <h2 className="text-2xl font-semibold text-ui-text">Monologue sessions</h2>
          <p className="text-sm text-ui-muted">
            Review transcripts, filler-word counts, and replay your long-form practice takes.
          </p>
        </div>
        {loading ? (
          <p className="text-center text-ui-muted">Loading session history...</p>
        ) : error ? (
          <p className="text-center text-ui-accent text-sm">{error}</p>
        ) : !hasRecordings ? (
          <p className="text-center text-ui-muted">
            You have no saved sessions yet. Start a monologue to build your library!
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-ui-border dark:divide-ui-border">
              <thead className="bg-ui-surface-muted/80">
                <tr>
                  <th className="px-4 py-3 text-left text-xs font-semibold text-ui-muted uppercase tracking-wider">
                    Recorded
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-semibold text-ui-muted uppercase tracking-wider">
                    Transcript
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-semibold text-ui-muted uppercase tracking-wider">
                    Filler words
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-semibold text-ui-muted uppercase tracking-wider">
                    Duration
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-semibold text-ui-muted uppercase tracking-wider">
                    Audio
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-semibold text-ui-muted uppercase tracking-wider">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ui-border dark:divide-ui-border">
                {paginatedHistory.map((session) => {
                  const audioEntry = audioSources[session.session_id];
                  const audioUrl = audioEntry?.url;
                  const audioType = audioEntry?.mimeType || "audio/wav";
                  return (
                    <tr key={session.session_id} className="hover:bg-brand-sage/5 transition">
                      <td className="px-4 py-3 align-top text-sm text-ui-text">
                        {new Date(session.created_at).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 align-top text-sm text-ui-muted space-y-2">
                        <span className="block max-w-sm whitespace-pre-line">
                          {session.final_transcript || "Transcript unavailable"}
                        </span>
                        {session.feedback && (
                          <details className="max-w-sm rounded-xl border border-ui-border bg-ui-surface-muted/50 px-3 py-2 text-xs text-ui-text">
                            <summary className="cursor-pointer font-medium text-ui-sage">
                              AI coaching feedback
                            </summary>
                            <p className="mt-2 whitespace-pre-line leading-relaxed text-ui-muted">
                              {session.feedback}
                            </p>
                          </details>
                        )}
                      </td>
                      <td className="px-4 py-3 align-top text-sm text-ui-text">
                        {typeof session.filler_word_count === "number" ? session.filler_word_count : "—"}
                      </td>
                      <td className="px-4 py-3 align-top text-sm text-ui-muted">
                        {session.duration_seconds ? `${session.duration_seconds}s` : "Unknown"}
                      </td>
                      <td className="px-4 py-3 align-top text-sm text-ui-muted space-y-2">
                        {session.audio_available ? (
                          <>
                            <button
                              className="px-3.5 py-1.5 rounded-lg bg-brand-secondary text-ui-on-brand font-medium hover:bg-brand-sage hover:text-brand-on-sage transition cursor-pointer text-sm disabled:opacity-60"
                              onClick={() => handleLoadAudio(session.session_id)}
                              disabled={loadingAudioId === session.session_id}
                            >
                              {loadingAudioId === session.session_id
                                ? "Loading..."
                                : audioUrl
                                ? "Reload recording"
                                : "Listen recording"}
                            </button>
                            {audioUrl && (
                              <audio key={audioUrl} controls className="w-full">
                                <source src={audioUrl} type={audioType} />
                                Your browser does not support audio playback.
                              </audio>
                            )}
                          </>
                        ) : (
                          <span className="text-xs text-ui-muted">Audio unavailable</span>
                        )}
                      </td>
                      <td className="px-4 py-3 align-top text-sm text-ui-muted">
                        <button
                          onClick={() => handleDeleteRecording(session.session_id)}
                          disabled={deletingId === session.session_id}
                          className="px-3 py-1.5 rounded-lg border border-ui-border text-ui-accent font-medium hover:bg-brand-sage/10 dark:hover:bg-brand-sage/20 transition cursor-pointer text-sm disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                          {deletingId === session.session_id ? "Removing..." : "Delete"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {totalPages > 1 && hasRecordings && (
          <div className="mt-6 flex justify-center gap-2">
            {pageNumbers.map((page) => (
              <button
                key={page}
                onClick={() => setCurrentPage(page)}
                className={`px-3 py-1 rounded-full text-sm font-medium transition-colors cursor-pointer ${
                  page === currentPage
                    ? "bg-brand-secondary text-ui-on-brand shadow"
                    : "bg-ui-surface-muted text-ui-text hover:bg-brand-sage/10"
                }`}
              >
                {page}
              </button>
            ))}
          </div>
        )}

        {audioError && (
          <p className="mt-4 text-center text-sm text-ui-accent">{audioError}</p>
        )}
        {deleteError && (
          <p className="mt-2 text-center text-sm text-ui-accent" role="alert">
            {deleteError}
          </p>
        )}
      </section>
    </div>
  );
}
