import { API_BASE } from "../lib/api";

export class AuthExpiredError extends Error {
  constructor(message = "Session expired. Please log in again.") {
    super(message);
    this.name = "AuthExpiredError";
  }
}

const BASE_URL = API_BASE || "http://127.0.0.1:8000";

export type ShadowingWordFeedbackItem = {
  text: string;
  status: "match" | "unclear" | "mismatch" | "missing";
  note?: string | null;
  spoken?: string | null;
  confidence?: number | null;
};

export type SessionSummaryResponse = {
  id: number;
  session_id: string;
  created_at: string;
  duration_seconds: number | null;
  final_transcript: string | null;
  feedback?: string | null;
  filler_word_count: number | null;
  audio_available: boolean;
};

export type ShadowingAttemptSummaryResponse = {
  attempt_id: string;
  created_at: string;
  reference_transcript: string;
  user_transcript: string | null;
  reference_duration_seconds: number | null;
  user_duration_seconds: number | null;
  reference_wpm: number | null;
  user_wpm: number | null;
  accuracy_score: number | null;
  pacing_score: number | null;
  overall_score: number | null;
  words?: ShadowingWordFeedbackItem[];
  feedback?: string | null;
  user_audio_available: boolean;
  reference_audio_available: boolean;
};

export type AudioFetchResult = {
  blob: Blob;
  mimeType: string | null;
};

async function readError(res: Response): Promise<string> {
  try {
    const data = await res.json();
    return (data?.detail as string) || res.statusText || `HTTP ${res.status}`;
  } catch {
    return res.statusText || `HTTP ${res.status}`;
  }
}

async function fetchJsonWithAuth<T>(path: string, token: string): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    },
  });

  if (res.status === 401) {
    throw new AuthExpiredError();
  }

  if (!res.ok) {
    throw new Error(await readError(res));
  }

  return (await res.json()) as T;
}

export async function fetchAudioWithAuth(path: string, token: string): Promise<AudioFetchResult> {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (res.status === 401) {
    throw new AuthExpiredError();
  }

  if (!res.ok) {
    throw new Error(await readError(res));
  }

  const blob = await res.blob();
  const mimeType = res.headers.get("Content-Type");
  return { blob, mimeType };
}

export function audioExtensionFromMime(mimeType: string | null): string {
  const base = (mimeType || "").split(";")[0].trim().toLowerCase();
  const mapping: Record<string, string> = {
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "audio/ogg": "ogg",
    "audio/webm": "webm",
  };
  return mapping[base] || "webm";
}

export async function fetchMonologueRecording(sessionId: string, token: string) {
  const summary = await fetchJsonWithAuth<SessionSummaryResponse>(`/session/${sessionId}`, token);

  if (!summary.audio_available) {
    throw new Error("Audio unavailable for this session.");
  }

  const audio = await fetchAudioWithAuth(`/session/${sessionId}/audio`, token);

  return { summary, ...audio };
}

export async function fetchShadowingRecording(
  attemptId: string,
  token: string,
  kind: "user" | "reference" = "user"
) {
  const summary = await fetchJsonWithAuth<ShadowingAttemptSummaryResponse>(
    `/shadowing/${attemptId}`,
    token
  );

  const available =
    kind === "user" ? summary.user_audio_available : summary.reference_audio_available;
  if (!available) {
    throw new Error(
      kind === "user"
        ? "Your recording is unavailable for this attempt."
        : "Reference audio is unavailable for this attempt."
    );
  }

  const audio = await fetchAudioWithAuth(`/shadowing/${attemptId}/audio?kind=${kind}`, token);
  return { summary, ...audio };
}
