export type UserRole = "user" | "admin" | "primary_admin";

export type AdminDailyPoint = {
  date: string;
  monologues: number;
  shadowings: number;
  users: number;
  page_views: number;
};

export type AdminTopPageItem = {
  path: string;
  views: number;
};

export type AdminActivityItem = {
  id: number;
  event_type: string;
  path: string | null;
  details: string | null;
  user_id: number | null;
  username: string | null;
  email: string | null;
  created_at: string;
};

export type AdminActivityListResponse = {
  items: AdminActivityItem[];
  total: number;
  page: number;
  page_size: number;
};

export type AdminUserItem = {
  id: number;
  username: string;
  email: string;
  role: UserRole;
  created_at: string;
  monologue_count: number;
  shadowing_count: number;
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
  shadowing_attempts: number;
  shadowing_attempts_7d: number;
  avg_shadowing_score: number | null;
  avg_pacing_score: number | null;
  archived_shadowing_audio: number;
  page_views_7d: number;
  active_users_7d: number;
  top_pages: AdminTopPageItem[];
  recent_activity: AdminActivityItem[];
  daily_activity: AdminDailyPoint[];
  recent_users: AdminUserItem[];
};

export type AdminUserListResponse = {
  items: AdminUserItem[];
  total: number;
  page: number;
  page_size: number;
};
