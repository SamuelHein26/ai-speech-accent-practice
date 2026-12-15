"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { API_BASE as ENV_API_BASE } from "../../lib/api";
import { AuthExpiredError, fetchAccentRecording } from "../listenRecording";

const API_BASE = ENV_API_BASE || "http://127.0.0.1:8000";

const PAGE_SIZE = 5;

type AccentAttemptSummary = {
  attempt_id: string;
  created_at: string;
  accent_target: string;
  expected_text?: string | null;
  score: number | null;
  transcript: string | null;
  audio_available: boolean;
};

const formatAccentLabel = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1);

export default function AccentDashboardPage() {
  const [accentHistory, setAccentHistory] = useState<AccentAttemptSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadingAudioId, setLoadingAudioId] = useState<string | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);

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
      if (pendingRevokesRef.current.length) {
        pendingRevokesRef.current.forEach((url) => {
          if (url.startsWith("blob:")) {
            URL.revokeObjectURL(url);
          }
        });
        pendingRevokesRef.current = [];
      }
      Object.values(audioSourcesRef.current).forEach(({ url }) => {
        if (url.startsWith("blob:")) {
          URL.revokeObjectURL(url);
        }
      });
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
        if (!existing) {
          audioSourcesRef.current = prev;
          return prev;
        }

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
    setCurrentPage((prev) => {
      const total = Math.max(1, Math.ceil(accentHistory.length / PAGE_SIZE));
      return Math.min(prev, total);
    });
  }, [accentHistory.length]);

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
          const detail = (await response.json().catch(() => ({}))) as {
            detail?: string;
          };
          throw new Error(
            detail.detail || "Unable to load accent practice history."
          );
        }

        const data = (await response.json()) as AccentAttemptSummary[];
        setAccentHistory(data);
        setCurrentPage(1);
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : "Unable to load accent practice history.";
        setError(message);
      } finally {
        setLoading(false);
      }
    };

    fetchAccent();
  }, [handleSessionExpired]);
  const hasRecordings = accentHistory.length > 0;
  const totalPages = Math.max(1, Math.ceil(accentHistory.length / PAGE_SIZE));

  const paginatedAttempts = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return accentHistory.slice(start, start + PAGE_SIZE);
  }, [accentHistory, currentPage]);

  const pageNumbers = useMemo(
    () => Array.from({ length: totalPages }, (_, idx) => idx + 1),
    [totalPages]
  );

  const handleLoadAudio = useCallback(
    async (attemptId: string) => {
      const token = localStorage.getItem("token");
      if (!token) {
        setAudioError("Please log in again to load this recording.");
        return;
      }

      if (audioSourcesRef.current[attemptId]) {
        setAudioError(null);
        return;
      }

      setLoadingAudioId(attemptId);
      setAudioError(null);

      try {
        const { summary, blob, mimeType } = await fetchAccentRecording(
          attemptId,
          token
        );

        setAccentHistory((prev) =>
          prev.map((attempt) =>
            attempt.attempt_id === attemptId
              ? {
                  ...attempt,
                  accent_target: summary.accent_target,
                  expected_text: summary.expected_text ?? attempt.expected_text,
                  score: summary.score,
                  transcript: summary.transcript,
                  audio_available: summary.audio_available,
                }
              : attempt
          )
        );

        const objectUrl = URL.createObjectURL(blob);
        upsertAudioSource(attemptId, { url: objectUrl, mimeType });
      } catch (err) {
        if (err instanceof AuthExpiredError) {
          handleSessionExpired();
          setAudioError(err.message);
        } else {
          const message =
            err instanceof Error
              ? err.message
              : "Unable to fetch accent practice audio.";
          setAudioError(message);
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
          "Delete this accent training attempt? This action cannot be undone."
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
          const detail = (await response.json().catch(() => ({}))) as {
            detail?: string;
          };
          throw new Error(detail.detail || "Failed to delete accent attempt.");
        }

        // Remove from table
        setAccentHistory((prev) =>
          prev.filter((attempt) => attempt.attempt_id !== attemptId)
        );

        // Remove local audio source + schedule blob revoke
        removeAudioSource(attemptId);
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : "Unable to delete accent attempt.";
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
        <h1 className="page-title">
          Accent training history
        </h1>
        <p className="text-sm sm:text-base text-ui-muted">
          Listen back to targeted accent exercises separate from your monologue
          recordings.
        </p>
      </header>

      <section className="bg-ui-surface rounded-3xl shadow-lg border border-ui-border p-6 sm:p-8">
        <div className="flex flex-col gap-1 mb-6 text-center">
          <h2 className="text-2xl font-semibold text-ui-text">
            Accent practice library
          </h2>
          <p className="text-sm text-ui-muted">
            Review pronunciation scores, transcripts, and audio from your
            focused accent drills.
          </p>
        </div>

        {loading ? (
          <p className="text-center text-ui-muted">
            Loading accent practice history...
          </p>
        ) : error ? (
          <p className="text-center text-ui-accent text-sm">{error}</p>
        ) : !hasRecordings ? (
          <p className="text-center text-ui-muted">
            You haven&apos;t saved any accent training attempts yet. Visit the
            accent page to capture your first clip.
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
                    Accent
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-semibold text-ui-muted uppercase tracking-wider">
                    Score
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-semibold text-ui-muted uppercase tracking-wider">
                    Transcript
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
                {paginatedAttempts.map((attempt) => {
                  const audioEntry = audioSources[attempt.attempt_id];
                  const audioUrl = audioEntry?.url;
                  const audioType = audioEntry?.mimeType || "audio/webm";

                  return (
                    <tr
                      key={attempt.attempt_id}
                      className="hover:bg-brand-sage/5 transition"
                    >
                      <td className="px-4 py-3 align-top text-sm text-ui-text">
                        {new Date(attempt.created_at).toLocaleString()}
                      </td>

                      <td className="px-4 py-3 align-top text-sm text-ui-muted">
                        {formatAccentLabel(attempt.accent_target)}
                      </td>

                      <td className="px-4 py-3 align-top text-sm font-semibold text-ui-accent">
                        {typeof attempt.score === "number"
                          ? `${Math.round(attempt.score)} / 100`
                          : "—"}
                      </td>

                      <td className="px-4 py-3 align-top text-sm text-ui-muted space-y-1">
                        {attempt.expected_text && (
                          <p className="max-w-sm text-xs text-ui-text">
                            <span className="font-semibold">Prompt:</span> {attempt.expected_text}
                          </p>
                        )}
                        <span className="block max-w-sm whitespace-pre-line">
                          {attempt.transcript ? (
                            attempt.expected_text ? (
                              <>
                                <span className="text-xs font-semibold text-ui-muted">Heard:</span>{" "}
                                {attempt.transcript}
                              </>
                            ) : (
                              attempt.transcript
                            )
                          ) : (
                            "Transcript unavailable"
                          )}
                        </span>
                      </td>

                      <td className="px-4 py-3 align-top text-sm text-ui-muted space-y-2">
                        {attempt.audio_available ? (
                          <>
                            <button
                              className="px-3.5 py-1.5 rounded-lg bg-brand-secondary text-ui-on-brand font-medium hover:bg-brand-sage hover:text-brand-on-sage transition cursor-pointer text-sm disabled:opacity-60"
                              onClick={() =>
                                handleLoadAudio(attempt.attempt_id)
                              }
                              disabled={
                                loadingAudioId === attempt.attempt_id
                              }
                            >
                              {loadingAudioId === attempt.attempt_id
                                ? "Loading..."
                                : audioUrl
                                ? "Reload recording"
                                : "Listen recording"}
                            </button>

                            {audioUrl && (
                              <audio key={audioUrl} controls className="w-full">
                                <source
                                  src={audioUrl}
                                  type={audioType}
                                />
                                Your browser does not support audio
                                playback.
                              </audio>
                            )}
                          </>
                        ) : (
                          <span className="text-xs text-ui-muted">
                            Audio unavailable
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3 align-top text-sm text-ui-muted">
                        <button
                          onClick={() =>
                            handleDeleteAttempt(attempt.attempt_id)
                          }
                          disabled={deletingId === attempt.attempt_id}
                          className="px-3 py-1.5 rounded-lg border border-ui-border text-ui-accent font-medium hover:bg-brand-sage/10 dark:hover:bg-brand-sage/20 transition cursor-pointer text-sm disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                          {deletingId === attempt.attempt_id
                            ? "Removing..."
                            : "Delete"}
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
          <p className="mt-4 text-center text-sm text-ui-accent">
            {audioError}
          </p>
        )}

        {deleteError && (
          <p
            className="mt-2 text-center text-sm text-ui-accent"
            role="alert"
          >
            {deleteError}
          </p>
        )}
      </section>
    </div>
  );
}
