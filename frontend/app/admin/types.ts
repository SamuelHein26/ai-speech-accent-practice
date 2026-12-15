import type {
  AccentAttemptSummaryResponse,
  AccentWordFeedbackItem,
  SessionSummaryResponse,
} from "../dashboard/listenRecording";

export type UserRole = "user" | "admin" | "primary_admin";

export type AdminDailyPoint = {
  date: string;
  monologues: number;
  accents: number;
  users: number;
};

export type AdminUserItem = {
  id: number;
  username: string;
  email: string;
  role: UserRole;
  created_at: string;
  monologue_count: number;
  accent_count: number;
};

export type AdminSessionItem = {
  id: number;
  session_id: string;
  user_id: number;
  username: string;
  email: string;
  created_at: string;
  duration_seconds: number | null;
  final_transcript: string | null;
  feedback?: string | null;
  filler_word_count: number | null;
  audio_available: boolean;
};

export type AdminAccentAttemptItem = {
  attempt_id: string;
  user_id: number;
  username: string;
  email: string;
  created_at: string;
  accent_target: string;
  expected_text?: string | null;
  score: number | null;
  transcript: string | null;
  words?: AccentWordFeedbackItem[];
  audio_available: boolean;
};

export type AdminOverviewData = {
  role: "admin" | "primary_admin";
  users: number;
  admins: number;
  new_users_7d: number;
  monologue_sessions: number;
  monologue_sessions_7d: number;
  total_speaking_seconds: number;
  avg_filler_words: number | null;
  archived_monologue_audio: number;
  accent_attempts: number;
  accent_attempts_7d: number;
  avg_accent_score: number | null;
  american_attempts: number;
  british_attempts: number;
  archived_accent_audio: number;
  daily_activity: AdminDailyPoint[];
  recent_users: AdminUserItem[];
  recent_sessions: AdminSessionItem[];
};

export type AdminUserListResponse = {
  items: AdminUserItem[];
  total: number;
  page: number;
  page_size: number;
};

export type AdminUserDetailResponse = {
  user: AdminUserItem;
  recent_sessions: SessionSummaryResponse[];
  recent_attempts: AccentAttemptSummaryResponse[];
};

export type AdminSessionListResponse = {
  items: AdminSessionItem[];
  total: number;
  page: number;
  page_size: number;
};

export type AdminAccentAttemptListResponse = {
  items: AdminAccentAttemptItem[];
  total: number;
  page: number;
  page_size: number;
};
