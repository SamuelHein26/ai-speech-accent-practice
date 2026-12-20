"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE } from "../lib/api";
import { createAudioRecorder, recordingFilename } from "../lib/recording";

const MAX_REFERENCE_SECONDS = 10;
const MAX_SHADOWING_SECONDS = 20;

type ReferenceAnalysis = {
  transcript: string;
  duration_seconds: number;
  word_count: number;
  speaking_rate_wpm: number | null;
};

type ShadowingWordFeedback = {
  text: string;
  status: "match" | "unclear" | "mismatch" | "missing";
  note?: string | null;
  spoken?: string | null;
  confidence?: number | null;
};

type ShadowingEvaluationResponse = {
  attempt_id: string;
  overall_score: number;
  accuracy_score: number;
  pacing_score: number;
  reference_duration_seconds: number | null;
  user_duration_seconds: number | null;
  reference_wpm: number | null;
  user_wpm: number | null;
  reference_transcript: string;
  user_transcript: string;
  words: ShadowingWordFeedback[];
  feedback: string;
};

function formatTimer(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60)
    .toString()
    .padStart(2, "0");
  const secs = (safe % 60).toString().padStart(2, "0");
  return `${mins}:${secs}`;
}

async function probeAudioDuration(blob: Blob): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const audio = new Audio();
    const cleanup = () => {
      audio.src = "";
      URL.revokeObjectURL(url);
    };
    audio.preload = "metadata";
    audio.onloadedmetadata = () => {
      const dur = Number.isFinite(audio.duration) ? audio.duration : null;
      cleanup();
      resolve(dur);
    };
    audio.onerror = () => {
      cleanup();
      resolve(null);
    };
    audio.src = url;
  });
}

export default function ShadowingPage() {
  // Reference clip state
  const [refBlob, setRefBlob] = useState<Blob | null>(null);
  const [refFilename, setRefFilename] = useState("reference.webm");
  const [refUrl, setRefUrl] = useState<string | null>(null);
  const [refAnalysis, setRefAnalysis] = useState<ReferenceAnalysis | null>(null);
  const [isAnalyzingRef, setIsAnalyzingRef] = useState(false);
  const [isRecordingRef, setIsRecordingRef] = useState(false);
  const [refElapsed, setRefElapsed] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<0.75 | 1 | 1.25>(1);
  const [loopRef, setLoopRef] = useState(false);

  // User shadowing take state (draft until user clicks Analyze & Compare)
  const [isRecordingTake, setIsRecordingTake] = useState(false);
  const [takeElapsed, setTakeElapsed] = useState(0);
  const [takeBlob, setTakeBlob] = useState<Blob | null>(null);
  const [takeFilename, setTakeFilename] = useState("comftalk-shadowing.webm");
  const [takeUrl, setTakeUrl] = useState<string | null>(null);
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [result, setResult] = useState<ShadowingEvaluationResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const refUrlRef = useRef<string | null>(null);
  const takeUrlRef = useRef<string | null>(null);
  const refAudioElRef = useRef<HTMLAudioElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const setManagedRefUrl = useCallback((next: string | null) => {
    if (refUrlRef.current && refUrlRef.current !== next) {
      URL.revokeObjectURL(refUrlRef.current);
    }
    refUrlRef.current = next;
    setRefUrl(next);
  }, []);

  const setManagedTakeUrl = useCallback((next: string | null) => {
    if (takeUrlRef.current && takeUrlRef.current !== next) {
      URL.revokeObjectURL(takeUrlRef.current);
    }
    takeUrlRef.current = next;
    setTakeUrl(next);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimer();
      const recorder = recorderRef.current;
      if (recorder) {
        recorder.onstop = null;
        recorder.stream.getTracks().forEach((t) => t.stop());
      }
      if (refUrlRef.current) URL.revokeObjectURL(refUrlRef.current);
      if (takeUrlRef.current) URL.revokeObjectURL(takeUrlRef.current);
    };
  }, [clearTimer]);

  useEffect(() => {
    if (refAudioElRef.current) {
      refAudioElRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, refUrl]);

  const analyzeReference = useCallback(
    async (blob: Blob, filename: string) => {
      setError(null);
      setResult(null);
      setTakeBlob(null);
      setManagedTakeUrl(null);

      const probedDuration = await probeAudioDuration(blob);
      if (probedDuration !== null && probedDuration > MAX_REFERENCE_SECONDS + 0.5) {
        setError(
          `That clip is ${probedDuration.toFixed(1)}s long. Please choose a clip of ${MAX_REFERENCE_SECONDS} seconds or shorter.`
        );
        return;
      }

      setRefBlob(blob);
      setRefFilename(filename);
      setManagedRefUrl(URL.createObjectURL(blob));
      setRefAnalysis(null);
      setIsAnalyzingRef(true);

      try {
        const token = localStorage.getItem("token");
        if (!token) throw new Error("Sign in again to analyze a reference clip.");

        const form = new FormData();
        form.append("audio", blob, filename);

        const response = await fetch(`${API_BASE}/shadowing/analyze-reference`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          body: form,
        });

        if (!response.ok) {
          const detail = (await response.json().catch(() => ({}))) as { detail?: string };
          throw new Error(
            typeof detail.detail === "string"
              ? detail.detail
              : "Could not analyze the reference clip."
          );
        }

        const data = (await response.json()) as ReferenceAnalysis;
        if (!mountedRef.current) return;
        setRefAnalysis(data);
      } catch (err) {
        if (!mountedRef.current) return;
        setError(err instanceof Error ? err.message : "Could not analyze the reference clip.");
        setRefAnalysis(null);
      } finally {
        if (mountedRef.current) setIsAnalyzingRef(false);
      }
    },
    [setManagedRefUrl, setManagedTakeUrl]
  );

  const handleFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    await analyzeReference(file, file.name);
  };

  const stopActiveRecorder = useCallback(() => {
    clearTimer();
    const rec = recorderRef.current;
    if (rec && rec.state !== "inactive") {
      rec.stop();
    }
  }, [clearTimer]);

  const startReferenceRecording = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setError("Your browser doesn't support microphone recording.");
      return;
    }
    setError(null);
    let stream: MediaStream | undefined;
    try {
      const activeStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream = activeStream;
      if (!mountedRef.current) {
        activeStream.getTracks().forEach((t) => t.stop());
        return;
      }

      const recorder = createAudioRecorder(activeStream);
      chunksRef.current = [];
      recorder.ondataavailable = (evt) => {
        if (evt.data.size > 0) chunksRef.current.push(evt.data);
      };
      recorder.onstop = () => {
        clearTimer();
        activeStream.getTracks().forEach((t) => t.stop());
        if (!mountedRef.current) return;
        setIsRecordingRef(false);
        const mimeType = recorder.mimeType || chunksRef.current[0]?.type || "audio/webm";
        const blob = new Blob(chunksRef.current, { type: mimeType });
        chunksRef.current = [];
        if (blob.size > 0) {
          const fname = recordingFilename("reference", mimeType);
          void analyzeReference(blob, fname);
        } else {
          setError("No audio was recorded. Try again.");
        }
      };

      recorder.start();
      recorderRef.current = recorder;
      setIsRecordingRef(true);
      setRefElapsed(0);
      const startedAt = Date.now();
      timerRef.current = window.setInterval(() => {
        const secs = (Date.now() - startedAt) / 1000;
        setRefElapsed(Math.min(secs, MAX_REFERENCE_SECONDS));
        if (secs >= MAX_REFERENCE_SECONDS) {
          stopActiveRecorder();
        }
      }, 100);
    } catch (err) {
      stream?.getTracks().forEach((t) => t.stop());
      setError(err instanceof Error ? err.message : "Unable to access microphone.");
    }
  }, [analyzeReference, clearTimer, stopActiveRecorder]);

  const startTakeRecording = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setError("Your browser doesn't support microphone recording.");
      return;
    }
    setError(null);
    setResult(null);
    let stream: MediaStream | undefined;
    try {
      const activeStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream = activeStream;
      if (!mountedRef.current) {
        activeStream.getTracks().forEach((t) => t.stop());
        return;
      }

      const recorder = createAudioRecorder(activeStream);
      chunksRef.current = [];
      recorder.ondataavailable = (evt) => {
        if (evt.data.size > 0) chunksRef.current.push(evt.data);
      };
      recorder.onstop = () => {
        clearTimer();
        activeStream.getTracks().forEach((t) => t.stop());
        if (!mountedRef.current) return;
        setIsRecordingTake(false);
        const mimeType = recorder.mimeType || chunksRef.current[0]?.type || "audio/webm";
        const blob = new Blob(chunksRef.current, { type: mimeType });
        chunksRef.current = [];
        if (blob.size > 0) {
          setTakeBlob(blob);
          setTakeFilename(recordingFilename("shadowing", mimeType));
          setManagedTakeUrl(URL.createObjectURL(blob));
        } else {
          setError("No audio was recorded. Try again.");
        }
      };

      recorder.start();
      recorderRef.current = recorder;
      setIsRecordingTake(true);
      setTakeElapsed(0);
      const startedAt = Date.now();
      timerRef.current = window.setInterval(() => {
        const secs = (Date.now() - startedAt) / 1000;
        setTakeElapsed(Math.min(secs, MAX_SHADOWING_SECONDS));
        if (secs >= MAX_SHADOWING_SECONDS) {
          stopActiveRecorder();
        }
      }, 100);
    } catch (err) {
      stream?.getTracks().forEach((t) => t.stop());
      setError(err instanceof Error ? err.message : "Unable to access microphone.");
    }
  }, [clearTimer, setManagedTakeUrl, stopActiveRecorder]);

  const submitForComparison = useCallback(async () => {
    if (!refAnalysis || !takeBlob) return;
    setError(null);
    setIsEvaluating(true);

    try {
      const token = localStorage.getItem("token");
      if (!token) throw new Error("Sign in again to evaluate your shadowing attempt.");

      const form = new FormData();
      form.append("reference_transcript", refAnalysis.transcript);
      form.append("reference_duration_seconds", String(refAnalysis.duration_seconds));
      if (refAnalysis.speaking_rate_wpm !== null) {
        form.append("reference_wpm", String(refAnalysis.speaking_rate_wpm));
      }
      form.append("user_audio", takeBlob, takeFilename);
      if (refBlob) {
        form.append("reference_audio", refBlob, refFilename);
      }

      const response = await fetch(`${API_BASE}/shadowing/evaluate`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });

      if (!response.ok) {
        const detail = (await response.json().catch(() => ({}))) as { detail?: string };
        throw new Error(
          typeof detail.detail === "string"
            ? detail.detail
            : "Could not evaluate your shadowing recording."
        );
      }

      const data = (await response.json()) as ShadowingEvaluationResponse;
      if (!mountedRef.current) return;
      setResult(data);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : "Unable to analyze your shadowing take.");
    } finally {
      if (mountedRef.current) setIsEvaluating(false);
    }
  }, [refAnalysis, refBlob, refFilename, takeBlob, takeFilename]);

  const resetAll = () => {
    stopActiveRecorder();
    setRefBlob(null);
    setRefAnalysis(null);
    setManagedRefUrl(null);
    setTakeBlob(null);
    setManagedTakeUrl(null);
    setResult(null);
    setError(null);
  };

  const retryTakeOnly = () => {
    setTakeBlob(null);
    setManagedTakeUrl(null);
    setResult(null);
    setError(null);
  };

  const currentStep = result ? 3 : refAnalysis ? 2 : 1;
  const isBusy = isAnalyzingRef || isRecordingRef || isRecordingTake || isEvaluating;

  return (
    <div className="w-full bg-ui-page transition-colors">
      <main className="page-container">
        <div className="mx-auto max-w-3xl space-y-8">
          <header className="text-center space-y-2">
            <p className="page-eyebrow">Shadowing practice</p>
            <h1 className="page-title">Listen closely, then shadow it back</h1>
            <p className="mx-auto max-w-2xl text-sm sm:text-base text-ui-muted">
              Add a short clip (up to {MAX_REFERENCE_SECONDS} seconds), practise shadowing until you
              have a take you like, then compare your accuracy, pacing, and coaching notes.
            </p>
          </header>

          {/* Step progress strip */}
          <ol className="grid grid-cols-3 gap-2 text-center text-xs font-semibold">
            {[
              { n: 1, label: "1. Reference clip" },
              { n: 2, label: "2. Shadow & preview" },
              { n: 3, label: "3. Compare & review" },
            ].map((step) => {
              const active = currentStep === step.n;
              const done = currentStep > step.n;
              return (
                <li
                  key={step.n}
                  className={`rounded-full border px-3 py-2 transition ${
                    active
                      ? "border-brand-sage/40 bg-brand-sage/15 text-ui-sage"
                      : done
                      ? "border-ui-border bg-ui-surface text-ui-text"
                      : "border-ui-border bg-ui-surface/50 text-ui-muted"
                  }`}
                >
                  {step.label}
                </li>
              );
            })}
          </ol>

          {error && (
            <div
              role="alert"
              className="rounded-2xl border border-brand-primary/35 bg-brand-primary/10 px-4 py-3 text-sm text-ui-text"
            >
              {error}
            </div>
          )}

          {/* STEP 1: REFERENCE CLIP */}
          <section className="rounded-3xl border border-ui-border bg-ui-surface p-6 sm:p-8 shadow-sm space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-ui-text">
                  Step 1 — Reference clip (max {MAX_REFERENCE_SECONDS}s)
                </h2>
                <p className="text-xs text-ui-muted">
                  Upload any short English audio clip or record one directly.
                </p>
              </div>
              {refUrl && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={resetAll}
                  className="cursor-pointer rounded-full border border-ui-border px-3.5 py-1.5 text-xs font-semibold text-ui-muted transition hover:border-brand-sage hover:text-ui-sage disabled:opacity-50"
                >
                  Change clip
                </button>
              )}
            </div>

            {!refUrl && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-brand-sage/45 bg-brand-sage/5 p-6 text-center">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="audio/*"
                    onChange={(e) => void handleFileSelected(e)}
                    className="hidden"
                  />
                  <p className="text-sm font-medium text-ui-text">Upload an audio clip</p>
                  <p className="text-xs text-ui-muted">MP3, WAV, M4A, OGG, or WebM (≤ 10s)</p>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => fileInputRef.current?.click()}
                    className="button-primary"
                  >
                    Choose audio file
                  </button>
                </div>

                <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-ui-border bg-ui-surface-muted/40 p-6 text-center">
                  <p className="text-sm font-medium text-ui-text">Or record a reference clip</p>
                  <p className="text-xs text-ui-muted">
                    {isRecordingRef
                      ? `${formatTimer(refElapsed)} / 00:10`
                      : "Capture up to 10 seconds from your mic"}
                  </p>
                  <button
                    type="button"
                    disabled={isAnalyzingRef || isRecordingTake || isEvaluating}
                    onClick={() =>
                      isRecordingRef ? stopActiveRecorder() : void startReferenceRecording()
                    }
                    className="cursor-pointer rounded-xl border border-brand-sage/40 bg-brand-sage/10 px-5 py-2.5 text-sm font-semibold text-ui-sage transition hover:bg-brand-sage/20 disabled:opacity-50"
                  >
                    {isRecordingRef ? "Stop clip" : "Record clip"}
                  </button>
                </div>
              </div>
            )}

            {refUrl && (
              <div className="space-y-4">
                <div className="rounded-2xl border border-ui-border bg-ui-surface-muted/50 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-ui-text">Reference audio</span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {([0.75, 1, 1.25] as const).map((rate) => (
                        <button
                          key={rate}
                          type="button"
                          onClick={() => setPlaybackRate(rate)}
                          className={`cursor-pointer rounded-full px-2.5 py-0.5 font-semibold transition ${
                            playbackRate === rate
                              ? "bg-brand-sage/20 text-ui-sage"
                              : "bg-ui-surface text-ui-muted hover:text-ui-text"
                          }`}
                        >
                          {rate}x
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => setLoopRef((v) => !v)}
                        className={`cursor-pointer rounded-full px-2.5 py-0.5 font-semibold transition ${
                          loopRef
                            ? "bg-brand-sage/20 text-ui-sage"
                            : "bg-ui-surface text-ui-muted hover:text-ui-text"
                        }`}
                      >
                        {loopRef ? "Loop: On" : "Loop: Off"}
                      </button>
                    </div>
                  </div>
                  <audio
                    ref={refAudioElRef}
                    controls
                    loop={loopRef}
                    src={refUrl}
                    className="w-full"
                  />
                </div>

                {isAnalyzingRef && (
                  <p role="status" className="text-sm text-ui-muted">
                    Analyzing reference clip speech and pacing…
                  </p>
                )}

                {refAnalysis && (
                  <div className="rounded-2xl border border-dashed border-brand-sage/45 bg-brand-sage/5 p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold uppercase tracking-widest text-ui-sage">
                        Analyzed transcript
                      </p>
                      <div className="flex flex-wrap gap-2 text-xs text-ui-muted">
                        <span className="rounded-full bg-ui-surface px-2.5 py-0.5">
                          {refAnalysis.duration_seconds.toFixed(1)}s
                        </span>
                        <span className="rounded-full bg-ui-surface px-2.5 py-0.5">
                          {refAnalysis.word_count} words
                        </span>
                        {refAnalysis.speaking_rate_wpm && (
                          <span className="rounded-full bg-ui-surface px-2.5 py-0.5 font-semibold text-ui-sage">
                            {refAnalysis.speaking_rate_wpm} WPM
                          </span>
                        )}
                      </div>
                    </div>

                    {result ? (
                      <HighlightedTranscript words={result.words} />
                    ) : (
                      <p className="text-base leading-relaxed text-ui-text">
                        {refAnalysis.transcript}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* STEP 2: RECORD & PREVIEW SHADOWING TAKE */}
          {refAnalysis && (
            <section className="rounded-3xl border border-ui-border bg-ui-surface p-6 sm:p-8 shadow-sm space-y-5">
              <div className="space-y-1">
                <h2 className="text-lg font-semibold text-ui-text">
                  Step 2 — Record your shadowing take
                </h2>
                <p className="text-xs text-ui-muted">
                  Replay the reference clip as needed, record your shadowing attempt, and listen back
                  until you’re happy with the take.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={isEvaluating || isAnalyzingRef || isRecordingRef}
                  onClick={() =>
                    isRecordingTake ? stopActiveRecorder() : void startTakeRecording()
                  }
                  className="button-primary"
                >
                  {isRecordingTake
                    ? "Stop recording"
                    : takeBlob
                    ? "Re-record take"
                    : "Record shadowing take"}
                </button>

                {isRecordingTake && (
                  <span className="flex items-center gap-2 text-sm font-medium text-ui-accent">
                    <span className="relative flex h-3 w-3">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand-secondary opacity-75" />
                      <span className="relative inline-flex h-3 w-3 rounded-full bg-brand-secondary" />
                    </span>
                    Recording… {formatTimer(takeElapsed)}
                  </span>
                )}
              </div>

              {takeUrl && !isRecordingTake && (
                <div className="rounded-2xl border border-ui-border bg-ui-surface-muted/50 p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-ui-text">Your shadowing take</span>
                    <a
                      href={takeUrl}
                      download={takeFilename}
                      className="text-xs font-semibold text-ui-sage hover:underline"
                    >
                      Download recording
                    </a>
                  </div>
                  <audio controls src={takeUrl} className="w-full" />

                  {!result && (
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <p className="text-xs text-ui-muted">
                        Happy with this take? Submit it to compare against the reference clip.
                      </p>
                      <button
                        type="button"
                        disabled={isEvaluating}
                        onClick={() => void submitForComparison()}
                        className="button-primary"
                      >
                        {isEvaluating ? "Analyzing & comparing…" : "Analyze & compare"}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {/* STEP 3: COMPARISON & AI FEEDBACK */}
          {result && (
            <section className="rounded-3xl border border-ui-border bg-ui-surface p-6 sm:p-8 shadow-sm space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-widest text-ui-sage">
                    Step 3 — Shadowing review
                  </p>
                  <h2 className="text-xl font-semibold text-ui-text">
                    Comparison & coaching feedback
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={retryTakeOnly}
                  className="cursor-pointer rounded-full border border-brand-sage/35 bg-brand-sage/10 px-4 py-1.5 text-xs font-semibold text-ui-sage transition hover:bg-brand-sage/20"
                >
                  Try another take on this clip
                </button>
              </div>

              <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-2xl border border-ui-border bg-ui-surface-muted/40 p-4">
                  <dt className="text-xs uppercase tracking-widest text-ui-muted">Overall score</dt>
                  <dd className="mt-1 text-2xl font-semibold tabular-nums text-ui-accent">
                    {Math.round(result.overall_score)} / 100
                  </dd>
                </div>
                <div className="rounded-2xl border border-ui-border bg-ui-surface-muted/40 p-4">
                  <dt className="text-xs uppercase tracking-widest text-ui-muted">Word accuracy</dt>
                  <dd className="mt-1 text-2xl font-semibold tabular-nums text-ui-sage">
                    {Math.round(result.accuracy_score)}%
                  </dd>
                </div>
                <div className="rounded-2xl border border-ui-border bg-ui-surface-muted/40 p-4">
                  <dt className="text-xs uppercase tracking-widest text-ui-muted">Pacing match</dt>
                  <dd className="mt-1 text-2xl font-semibold tabular-nums text-ui-text">
                    {Math.round(result.pacing_score)}%
                  </dd>
                  <p className="mt-1 text-[11px] text-ui-muted">
                    Ref: {result.reference_wpm ?? "—"} WPM • You: {result.user_wpm ?? "—"} WPM
                  </p>
                </div>
              </dl>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-2xl border border-dashed border-brand-sage/35 bg-brand-sage/5 p-4 space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-widest text-ui-sage">
                    Reference clip ({result.reference_duration_seconds?.toFixed(1) ?? "—"}s)
                  </p>
                  <HighlightedTranscript words={result.words} />
                </div>
                <div className="rounded-2xl border border-ui-border bg-ui-surface-muted/40 p-4 space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-widest text-ui-muted">
                    Your speech ({result.user_duration_seconds?.toFixed(1) ?? "—"}s)
                  </p>
                  <p className="text-sm leading-relaxed text-ui-text">
                    {result.user_transcript || (
                      <span className="italic text-ui-muted">No speech detected.</span>
                    )}
                  </p>
                </div>
              </div>

              <div className="rounded-2xl border border-brand-sage/30 bg-brand-sage/5 p-5 space-y-2">
                <p className="text-xs font-semibold uppercase tracking-widest text-ui-sage">
                  Coaching feedback
                </p>
                <p className="whitespace-pre-line text-sm leading-relaxed text-ui-text">
                  {result.feedback}
                </p>
              </div>

              <WordComparisonList words={result.words} />
            </section>
          )}
        </div>
      </main>
    </div>
  );
}

function HighlightedTranscript({ words }: { words: ShadowingWordFeedback[] }) {
  return (
    <p className="text-base leading-relaxed text-ui-text">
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

function WordComparisonList({ words }: { words: ShadowingWordFeedback[] }) {
  const issues = words.filter((w) => w.status !== "match");
  if (issues.length === 0) {
    return (
      <div className="rounded-2xl border border-ui-border bg-ui-surface-muted/40 p-4 text-sm text-ui-sage">
        Every word matched the reference clip clearly!
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold uppercase tracking-widest text-ui-muted">
        Words to refine ({issues.length})
      </p>
      <ul className="divide-y divide-ui-border rounded-2xl border border-ui-border bg-ui-surface-muted/25 px-4 text-xs">
        {issues.map((w, idx) => (
          <li
            key={`${w.text}-${idx}`}
            className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-baseline sm:justify-between"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-ui-text">{w.text}</span>
              <span className="rounded-full bg-ui-surface px-2 py-0.5 text-[11px] font-medium text-ui-accent">
                {w.status}
              </span>
              {w.spoken && <span className="text-ui-muted">heard &ldquo;{w.spoken}&rdquo;</span>}
              {typeof w.confidence === "number" && (
                <span className="text-ui-muted">{Math.round(w.confidence * 100)}%</span>
              )}
            </div>
            <p className="text-ui-muted sm:max-w-md sm:text-right">{w.note}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
