"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import ThemeToggle from "../components/ThemeToggle";
import { API_BASE } from "../lib/api";
import { loginHref } from "../lib/auth";
import {
  AuthExpiredError,
  audioExtensionFromMime,
  fetchAudioWithAuth,
} from "../dashboard/listenRecording";
import {
  MiniSparkline,
  PracticeBreakdownDonut,
  PracticeVolumeChart,
} from "./AdminCharts";
import type {
  AdminAccentAttemptItem,
  AdminAccentAttemptListResponse,
  AdminOverviewData,
  AdminSessionItem,
  AdminSessionListResponse,
  AdminUserDetailResponse,
  AdminUserItem,
  AdminUserListResponse,
  UserRole,
} from "./types";

type AdminSection = "dashboard" | "users" | "sessions" | "accents";
type RoleFilter = "all" | UserRole;
type UserSort = "newest" | "most_active" | "oldest";
type AccentFilter = "all" | "american" | "british";

const PAGE_SIZE = 8;

function formatDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString();
  }
}

function formatSpeakingTime(totalSeconds: number): string {
  if (totalSeconds <= 0) return "0m";
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const hours = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${mins}m`;
}

function formatDuration(seconds: number | null): string {
  if (seconds === null || seconds === undefined) return "—";
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/[\s._-]+/).filter(Boolean);
  if (parts.length === 0) return "AD";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function roleLabel(role: UserRole): string {
  if (role === "primary_admin") return "Primary Admin";
  if (role === "admin") return "Admin";
  return "User";
}

function roleBadgeClass(role: UserRole): string {
  if (role === "primary_admin") {
    return "border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  }
  if (role === "admin") {
    return "border border-teal-500/30 bg-teal-500/10 text-teal-700 dark:text-teal-300";
  }
  return "border border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300";
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: string };
    return typeof body.detail === "string" ? body.detail : fallback;
  } catch {
    return fallback;
  }
}

export default function AdminConsolePage() {
  const router = useRouter();
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [section, setSection] = useState<AdminSection>("dashboard");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [globalSearch, setGlobalSearch] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const [currentAdmin, setCurrentAdmin] = useState<{
    id: number;
    username: string;
    email: string;
    role: UserRole;
  } | null>(null);
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  // Users state
  const [usersData, setUsersData] = useState<AdminUserListResponse | null>(null);
  const [usersLoading, setUsersLoading] = useState(false);
  const [userSearch, setUserSearch] = useState("");
  const [userRoleFilter, setUserRoleFilter] = useState<RoleFilter>("all");
  const [userSort, setUserSort] = useState<UserSort>("newest");
  const [userPage, setUserPage] = useState(1);
  const [busyUserId, setBusyUserId] = useState<number | null>(null);
  const [inspectedUser, setInspectedUser] = useState<AdminUserDetailResponse | null>(null);
  const [inspectingId, setInspectingId] = useState<number | null>(null);

  // Monologue sessions state
  const [sessionsData, setSessionsData] = useState<AdminSessionListResponse | null>(null);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionSearch, setSessionSearch] = useState("");
  const [sessionUserFilter, setSessionUserFilter] = useState<{
    id: number;
    username: string;
  } | null>(null);
  const [sessionPage, setSessionPage] = useState(1);
  const [expandedSessionFeedback, setExpandedSessionFeedback] = useState<
    Record<string, boolean>
  >({});
  const [expandedSessionTranscript, setExpandedSessionTranscript] = useState<
    Record<string, boolean>
  >({});
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(null);

  // Accent attempts state
  const [accentsData, setAccentsData] = useState<AdminAccentAttemptListResponse | null>(null);
  const [accentsLoading, setAccentsLoading] = useState(false);
  const [accentSearch, setAccentSearch] = useState("");
  const [accentTargetFilter, setAccentTargetFilter] = useState<AccentFilter>("all");
  const [accentUserFilter, setAccentUserFilter] = useState<{
    id: number;
    username: string;
  } | null>(null);
  const [accentPage, setAccentPage] = useState(1);
  const [expandedAccentWords, setExpandedAccentWords] = useState<Record<string, boolean>>({});
  const [deletingAttemptId, setDeletingAttemptId] = useState<string | null>(null);

  // Shared audio playback cache
  const [audioMap, setAudioMap] = useState<
    Record<string, { url: string; mimeType: string | null }>
  >({});
  const audioMapRef = useRef<Record<string, { url: string; mimeType: string | null }>>({});
  const [openAudioKeys, setOpenAudioKeys] = useState<Record<string, boolean>>({});
  const [loadingAudioKey, setLoadingAudioKey] = useState<string | null>(null);

  const handleUnauthorized = useCallback(() => {
    localStorage.removeItem("token");
    window.dispatchEvent(new Event("authChange"));
    router.replace(loginHref("/admin"));
  }, [router]);

  const handleLogout = useCallback(() => {
    localStorage.removeItem("token");
    window.dispatchEvent(new Event("authChange"));
    router.push("/");
  }, [router]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    return () => {
      Object.values(audioMapRef.current).forEach(({ url }) => {
        if (url.startsWith("blob:")) URL.revokeObjectURL(url);
      });
    };
  }, []);

  const revokeAudioKey = useCallback((key: string) => {
    setAudioMap((prev) => {
      const existing = prev[key];
      if (!existing) return prev;
      if (existing.url.startsWith("blob:")) URL.revokeObjectURL(existing.url);
      const next = { ...prev };
      delete next[key];
      audioMapRef.current = next;
      return next;
    });
  }, []);

  const loadOverview = useCallback(async () => {
    const token = localStorage.getItem("token");
    if (!token) {
      handleUnauthorized();
      return;
    }

    try {
      const [overviewRes, meRes] = await Promise.all([
        fetch(`${API_BASE}/admin/overview`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        }),
        fetch(`${API_BASE}/users/me`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        }),
      ]);

      if (overviewRes.status === 401 || meRes.status === 401) {
        handleUnauthorized();
        return;
      }
      if (overviewRes.status === 403) {
        setAccessError("You need an admin account to access the Admin Dashboard.");
        return;
      }
      if (!overviewRes.ok) {
        throw new Error(await readErrorMessage(overviewRes, "Unable to load admin overview."));
      }

      const data = (await overviewRes.json()) as AdminOverviewData;
      setOverview(data);
      setAccessError(null);

      if (meRes.ok) {
        const me = (await meRes.json()) as {
          id: number;
          username: string;
          email: string;
          role: UserRole;
        };
        setCurrentAdmin(me);
      }
    } catch (err) {
      setAccessError(
        err instanceof Error
          ? err.message
          : "Couldn’t load the admin dashboard. Refresh to try again."
      );
    }
  }, [handleUnauthorized]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const loadUsers = useCallback(async () => {
    const token = localStorage.getItem("token");
    if (!token) {
      handleUnauthorized();
      return;
    }
    setUsersLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(userPage),
        page_size: String(PAGE_SIZE),
        sort: userSort,
      });
      if (userSearch.trim()) params.set("search", userSearch.trim());
      if (userRoleFilter !== "all") params.set("role", userRoleFilter);

      const res = await fetch(`${API_BASE}/admin/users?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) throw new Error(await readErrorMessage(res, "Unable to load users."));
      setUsersData((await res.json()) as AdminUserListResponse);
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Unable to load users.",
      });
    } finally {
      setUsersLoading(false);
    }
  }, [handleUnauthorized, userPage, userRoleFilter, userSearch, userSort]);

  const loadSessions = useCallback(async () => {
    const token = localStorage.getItem("token");
    if (!token) {
      handleUnauthorized();
      return;
    }
    setSessionsLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(sessionPage),
        page_size: String(PAGE_SIZE),
      });
      if (sessionSearch.trim()) params.set("search", sessionSearch.trim());
      if (sessionUserFilter) params.set("user_id", String(sessionUserFilter.id));

      const res = await fetch(`${API_BASE}/admin/sessions?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) throw new Error(await readErrorMessage(res, "Unable to load sessions."));
      setSessionsData((await res.json()) as AdminSessionListResponse);
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Unable to load monologue sessions.",
      });
    } finally {
      setSessionsLoading(false);
    }
  }, [handleUnauthorized, sessionPage, sessionSearch, sessionUserFilter]);

  const loadAccents = useCallback(async () => {
    const token = localStorage.getItem("token");
    if (!token) {
      handleUnauthorized();
      return;
    }
    setAccentsLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(accentPage),
        page_size: String(PAGE_SIZE),
      });
      if (accentSearch.trim()) params.set("search", accentSearch.trim());
      if (accentTargetFilter !== "all") params.set("accent", accentTargetFilter);
      if (accentUserFilter) params.set("user_id", String(accentUserFilter.id));

      const res = await fetch(`${API_BASE}/admin/accent-attempts?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) throw new Error(await readErrorMessage(res, "Unable to load accent attempts."));
      setAccentsData((await res.json()) as AdminAccentAttemptListResponse);
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Unable to load accent attempts.",
      });
    } finally {
      setAccentsLoading(false);
    }
  }, [accentPage, accentSearch, accentTargetFilter, accentUserFilter, handleUnauthorized]);

  useEffect(() => {
    if (!overview) return;
    if (section === "users") void loadUsers();
  }, [section, overview, loadUsers]);

  useEffect(() => {
    if (!overview) return;
    if (section === "sessions") void loadSessions();
  }, [section, overview, loadSessions]);

  useEffect(() => {
    if (!overview) return;
    if (section === "accents") void loadAccents();
  }, [section, overview, loadAccents]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await loadOverview();
      if (section === "users") await loadUsers();
      if (section === "sessions") await loadSessions();
      if (section === "accents") await loadAccents();
    } finally {
      setRefreshing(false);
    }
  };

  const handleGlobalSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = globalSearch.trim();
    if (!q) return;
    if (section === "sessions") {
      setSessionSearch(q);
      setSessionPage(1);
    } else if (section === "accents") {
      setAccentSearch(q);
      setAccentPage(1);
    } else {
      setUserSearch(q);
      setUserPage(1);
      setSection("users");
    }
  };

  const handleInspectUser = async (userId: number) => {
    if (inspectedUser?.user.id === userId) {
      setInspectedUser(null);
      return;
    }
    const token = localStorage.getItem("token");
    if (!token) {
      handleUnauthorized();
      return;
    }
    setInspectingId(userId);
    try {
      const res = await fetch(`${API_BASE}/admin/users/${userId}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) throw new Error(await readErrorMessage(res, "Unable to inspect account."));
      setInspectedUser((await res.json()) as AdminUserDetailResponse);
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Unable to inspect account.",
      });
    } finally {
      setInspectingId(null);
    }
  };

  const handleRoleChange = async (user: AdminUserItem, nextRole: "user" | "admin") => {
    const promptText =
      nextRole === "admin"
        ? `Grant admin access to ${user.username}?`
        : `Remove admin access from ${user.username}?`;
    if (!window.confirm(promptText)) return;

    const token = localStorage.getItem("token");
    if (!token) {
      handleUnauthorized();
      return;
    }
    setBusyUserId(user.id);
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE}/admin/users/${user.id}/role`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ role: nextRole }),
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) throw new Error(await readErrorMessage(res, "Unable to update role."));
      const updated = (await res.json()) as AdminUserItem;
      setUsersData((prev) =>
        prev
          ? { ...prev, items: prev.items.map((u) => (u.id === updated.id ? updated : u)) }
          : prev
      );
      if (inspectedUser?.user.id === updated.id) {
        setInspectedUser((prev) => (prev ? { ...prev, user: updated } : prev));
      }
      setNotice({
        kind: "ok",
        text: `${updated.username} is now ${roleLabel(updated.role)}.`,
      });
      void loadOverview();
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Unable to update role.",
      });
    } finally {
      setBusyUserId(null);
    }
  };

  const handleTransferPrimary = async (user: AdminUserItem) => {
    if (
      !window.confirm(
        `Transfer Primary Admin ownership to ${user.username} (${user.email})?\n\nYour account will become a standard Admin, and ${user.username} will become the sole Primary Admin.`
      )
    ) {
      return;
    }

    const token = localStorage.getItem("token");
    if (!token) {
      handleUnauthorized();
      return;
    }
    setBusyUserId(user.id);
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE}/admin/users/${user.id}/transfer-primary`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) {
        throw new Error(await readErrorMessage(res, "Unable to transfer primary admin role."));
      }
      setNotice({
        kind: "ok",
        text: `Primary Admin ownership transferred to ${user.username}.`,
      });
      await Promise.all([loadOverview(), loadUsers()]);
      setInspectedUser(null);
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Unable to transfer primary admin role.",
      });
    } finally {
      setBusyUserId(null);
    }
  };

  const handleDeleteUser = async (user: AdminUserItem) => {
    if (
      !window.confirm(
        `Permanently delete ${user.username} (${user.email})?\n\nThis removes ${user.monologue_count} monologue session(s), ${user.accent_count} accent attempt(s), and any archived recordings.`
      )
    ) {
      return;
    }

    const token = localStorage.getItem("token");
    if (!token) {
      handleUnauthorized();
      return;
    }
    setBusyUserId(user.id);
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE}/admin/users/${user.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) throw new Error(await readErrorMessage(res, "Unable to delete user."));
      if (inspectedUser?.user.id === user.id) setInspectedUser(null);
      setNotice({ kind: "ok", text: `Deleted account ${user.username}.` });
      await Promise.all([loadOverview(), loadUsers()]);
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Unable to delete user.",
      });
    } finally {
      setBusyUserId(null);
    }
  };

  const handleToggleAdminAudio = async (key: string, apiPath: string) => {
    if (audioMapRef.current[key]) {
      setOpenAudioKeys((prev) => ({ ...prev, [key]: !prev[key] }));
      return;
    }

    const token = localStorage.getItem("token");
    if (!token) {
      handleUnauthorized();
      return;
    }
    setLoadingAudioKey(key);
    try {
      const { blob, mimeType } = await fetchAudioWithAuth(apiPath, token);
      const url = URL.createObjectURL(blob);
      setAudioMap((prev) => {
        const next = { ...prev, [key]: { url, mimeType } };
        audioMapRef.current = next;
        return next;
      });
      setOpenAudioKeys((prev) => ({ ...prev, [key]: true }));
    } catch (err) {
      if (err instanceof AuthExpiredError) {
        handleUnauthorized();
        return;
      }
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Unable to load audio file.",
      });
    } finally {
      setLoadingAudioKey(null);
    }
  };

  const handleDeleteSession = async (item: AdminSessionItem) => {
    if (
      !window.confirm(
        `Delete monologue session by ${item.username} from ${formatDate(item.created_at)}?`
      )
    ) {
      return;
    }
    const token = localStorage.getItem("token");
    if (!token) {
      handleUnauthorized();
      return;
    }
    setDeletingSessionId(item.session_id);
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE}/admin/sessions/${item.session_id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) throw new Error(await readErrorMessage(res, "Unable to delete session."));
      revokeAudioKey(`session:${item.session_id}`);
      setNotice({ kind: "ok", text: "Monologue session deleted." });
      await Promise.all([loadOverview(), loadSessions()]);
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Unable to delete session.",
      });
    } finally {
      setDeletingSessionId(null);
    }
  };

  const handleDeleteAccentAttempt = async (item: AdminAccentAttemptItem) => {
    if (
      !window.confirm(
        `Delete accent attempt by ${item.username} from ${formatDate(item.created_at)}?`
      )
    ) {
      return;
    }
    const token = localStorage.getItem("token");
    if (!token) {
      handleUnauthorized();
      return;
    }
    setDeletingAttemptId(item.attempt_id);
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE}/admin/accent-attempts/${item.attempt_id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) {
        throw new Error(await readErrorMessage(res, "Unable to delete accent attempt."));
      }
      revokeAudioKey(`accent:${item.attempt_id}`);
      setNotice({ kind: "ok", text: "Accent attempt deleted." });
      await Promise.all([loadOverview(), loadAccents()]);
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Unable to delete accent attempt.",
      });
    } finally {
      setDeletingAttemptId(null);
    }
  };

  if (accessError) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[#f8faf9] p-6 dark:bg-[#111312]">
        <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-8 text-center shadow-sm dark:border-zinc-800 dark:bg-[#181b1a] space-y-4">
          <h1 className="text-xl font-bold text-zinc-900 dark:text-zinc-100">Admin Access Required</h1>
          <p role="alert" className="text-sm text-zinc-600 dark:text-zinc-400">
            {accessError}
          </p>
          <Link
            href="/dashboard"
            className="inline-flex items-center justify-center rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-700"
          >
            Back to ComfTalk
          </Link>
        </div>
      </div>
    );
  }

  if (!overview) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[#f8faf9] p-6 dark:bg-[#111312]">
        <p role="status" className="text-sm text-zinc-500 dark:text-zinc-400">
          Loading Admin Console…
        </p>
      </div>
    );
  }

  const isPrimaryAdmin = overview.role === "primary_admin";
  const adminName = currentAdmin?.username || "Admin";
  const adminInitials = initialsOf(adminName);

  const userTotalPages = usersData ? Math.max(1, Math.ceil(usersData.total / PAGE_SIZE)) : 1;
  const sessionTotalPages = sessionsData
    ? Math.max(1, Math.ceil(sessionsData.total / PAGE_SIZE))
    : 1;
  const accentTotalPages = accentsData
    ? Math.max(1, Math.ceil(accentsData.total / PAGE_SIZE))
    : 1;

  const dailyUsers = overview.daily_activity.map((d) => d.users);
  const dailyMonologues = overview.daily_activity.map((d) => d.monologues);
  const dailyAccents = overview.daily_activity.map((d) => d.accents);
  const dailyCombined = overview.daily_activity.map((d) => d.monologues + d.accents);

  const navItems: {
    group: string;
    items: {
      key: AdminSection;
      label: string;
      badge?: number;
      icon: React.ReactNode;
    }[];
  }[] = [
    {
      group: "OVERVIEW",
      items: [
        {
          key: "dashboard",
          label: "Dashboard",
          icon: (
            <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <rect x="3" y="3" width="7" height="7" rx="1.5" />
              <rect x="14" y="3" width="7" height="7" rx="1.5" />
              <rect x="3" y="14" width="7" height="7" rx="1.5" />
              <rect x="14" y="14" width="7" height="7" rx="1.5" />
            </svg>
          ),
        },
      ],
    },
    {
      group: "MANAGEMENT",
      items: [
        {
          key: "users",
          label: "Users & Roles",
          badge: overview.users,
          icon: (
            <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path strokeLinecap="round" strokeLinejoin="round" d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
            </svg>
          ),
        },
        {
          key: "sessions",
          label: "Monologues",
          badge: overview.monologue_sessions,
          icon: (
            <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M19 10v1a7 7 0 0 1-14 0v-1M12 18v4" />
            </svg>
          ),
        },
        {
          key: "accents",
          label: "Accent Attempts",
          badge: overview.accent_attempts,
          icon: (
            <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 18v-6a9 9 0 0 1 18 0v6" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3ZM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3Z" />
            </svg>
          ),
        },
      ],
    },
  ];

  const renderSidebarContent = (isMobile = false) => {
    const compact = !isMobile && sidebarCollapsed;
    return (
      <div className="flex h-full flex-col bg-[#0b0d0c] text-zinc-300">
        {/* Brand header */}
        <div className="flex h-16 items-center gap-3 border-b border-white/8 px-4">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-white font-bold text-sm shadow-sm">
            C_
          </div>
          {!compact && (
            <div className="min-w-0 leading-tight">
              <p className="truncate text-sm font-bold text-white">ComfTalk</p>
              <p className="text-[10px] font-medium uppercase tracking-[0.18em] text-zinc-500">
                DASHBOARD
              </p>
            </div>
          )}
        </div>

        {/* Navigation groups */}
        <nav className="flex-1 overflow-y-auto px-3 py-5 space-y-6" aria-label="Admin navigation">
          {navItems.map((group) => (
            <div key={group.group} className="space-y-1.5">
              {!compact && (
                <p className="px-2.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                  {group.group}
                </p>
              )}
              <ul className="space-y-1">
                {group.items.map((item) => {
                  const active = section === item.key;
                  return (
                    <li key={item.key}>
                      <button
                        type="button"
                        onClick={() => {
                          setSection(item.key);
                          setNotice(null);
                          setMobileMenuOpen(false);
                        }}
                        title={compact ? item.label : undefined}
                        className={`flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors ${
                          active
                            ? "bg-emerald-500/15 text-emerald-400"
                            : "text-zinc-400 hover:bg-white/5 hover:text-zinc-100"
                        }`}
                      >
                        <span className="flex items-center gap-2.5 truncate">
                          {item.icon}
                          {!compact && <span className="truncate">{item.label}</span>}
                        </span>
                        {!compact && typeof item.badge === "number" && (
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums ${
                              active
                                ? "bg-emerald-500/25 text-emerald-300"
                                : "bg-white/8 text-zinc-400"
                            }`}
                          >
                            {item.badge}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}

          <div className="space-y-1.5 border-t border-white/8 pt-5">
            {!compact && (
              <p className="px-2.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                WORKSPACE
              </p>
            )}
            <Link
              href="/dashboard"
              title={compact ? "Back to ComfTalk" : undefined}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-zinc-400 transition-colors hover:bg-white/5 hover:text-zinc-100"
            >
              <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 18l-6-6 6-6" />
              </svg>
              {!compact && <span>Back to ComfTalk</span>}
            </Link>
          </div>
        </nav>

        {/* Bottom admin profile footer */}
        <div className="border-t border-white/8 p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-xs font-bold text-white">
                {adminInitials}
              </div>
              {!compact && (
                <div className="min-w-0 leading-tight">
                  <p className="truncate text-xs font-semibold text-white">{adminName}</p>
                  <p className="truncate text-[11px] text-zinc-500">
                    {roleLabel(overview.role)}
                  </p>
                </div>
              )}
            </div>
            {!compact && (
              <button
                type="button"
                onClick={handleLogout}
                title="Log out"
                aria-label="Log out"
                className="cursor-pointer rounded-lg p-1.5 text-zinc-500 transition hover:bg-white/5 hover:text-zinc-200"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex min-h-dvh w-full bg-[#f8faf9] text-zinc-900 dark:bg-[#111312] dark:text-zinc-100">
      {/* Desktop Sidebar */}
      <aside
        className={`relative hidden shrink-0 border-r border-white/8 transition-all duration-200 lg:block ${
          sidebarCollapsed ? "w-[68px]" : "w-60"
        }`}
      >
        {renderSidebarContent(false)}
        <button
          type="button"
          onClick={() => setSidebarCollapsed((v) => !v)}
          aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="absolute -right-3 top-14 z-20 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border border-zinc-700 bg-[#141716] text-zinc-300 shadow-sm transition hover:border-emerald-500 hover:text-white"
        >
          <svg
            className={`h-3.5 w-3.5 transition-transform ${sidebarCollapsed ? "rotate-180" : ""}`}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 18l-6-6 6-6" />
          </svg>
        </button>
      </aside>

      {/* Mobile Sidebar Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="w-64 shrink-0 shadow-2xl">{renderSidebarContent(true)}</div>
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setMobileMenuOpen(false)}
            className="flex-1 bg-black/50"
          />
        </div>
      )}

      {/* Right Main Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Utility Bar */}
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-zinc-200/80 bg-white/95 px-4 backdrop-blur sm:px-6 dark:border-zinc-800 dark:bg-[#151817]/95">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open menu"
              className="cursor-pointer rounded-lg p-2 text-zinc-600 hover:bg-zinc-100 lg:hidden dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>

            <form onSubmit={handleGlobalSearchSubmit} className="relative w-full max-w-sm">
              <svg
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <circle cx="11" cy="11" r="8" />
                <path strokeLinecap="round" d="m21 21-4.35-4.35" />
              </svg>
              <input
                ref={searchInputRef}
                type="search"
                value={globalSearch}
                onChange={(e) => setGlobalSearch(e.target.value)}
                placeholder="Search users, sessions, attempts…"
                className="w-full rounded-lg border border-zinc-200 bg-zinc-50 py-1.5 pl-9 pr-12 text-xs sm:text-sm text-zinc-800 placeholder:text-zinc-400 transition focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500"
              />
              <kbd className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded border border-zinc-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-zinc-400 sm:inline-block dark:border-zinc-700 dark:bg-zinc-800">
                ⌘K
              </kbd>
            </form>
          </div>

          <div className="flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-700 disabled:opacity-60"
            >
              <svg
                className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6" />
              </svg>
              <span>{refreshing ? "Syncing…" : "Refresh"}</span>
            </button>

            <ThemeToggle />

            <Link
              href="/profile"
              title={`${adminName} (${roleLabel(overview.role)})`}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-100 text-xs font-bold text-emerald-700 transition hover:bg-emerald-200 dark:bg-emerald-900/50 dark:text-emerald-300"
            >
              {adminInitials}
            </Link>
          </div>
        </header>

        {/* Main Workspace Canvas */}
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-8 space-y-6">
          {notice && (
            <div
              role="status"
              className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${
                notice.kind === "ok"
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200"
                  : "border-rose-500/30 bg-rose-500/10 text-rose-900 dark:text-rose-200"
              }`}
            >
              <span>{notice.text}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="cursor-pointer text-xs font-semibold opacity-70 hover:opacity-100"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* ================= DASHBOARD OVERVIEW ================= */}
          {section === "dashboard" && (
            <div className="space-y-6">
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
                  Platform Overview
                </h1>
                <p className="mt-1 text-xs sm:text-sm text-zinc-500 dark:text-zinc-400">
                  Real-time practice and account monitoring across ComfTalk
                </p>
              </div>

              {/* 4 KPI Cards with Sparklines */}
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                {/* KPI 1: Users */}
                <div className="flex flex-col justify-between overflow-hidden rounded-2xl border border-zinc-200/90 bg-white shadow-xs dark:border-zinc-800 dark:bg-[#181b1a]">
                  <div className="flex items-start justify-between p-5 pb-2">
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                        Registered Users
                      </p>
                      <p className="text-2xl font-bold tabular-nums text-zinc-900 dark:text-zinc-100">
                        {overview.users.toLocaleString()}
                      </p>
                      <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                        ↗ +{overview.new_users_7d} this week
                      </p>
                    </div>
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400">
                      <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                        <circle cx="9" cy="7" r="4" />
                      </svg>
                    </div>
                  </div>
                  <MiniSparkline values={dailyUsers} stroke="#10b981" fill="#10b981" />
                </div>

                {/* KPI 2: Monologues */}
                <div className="flex flex-col justify-between overflow-hidden rounded-2xl border border-zinc-200/90 bg-white shadow-xs dark:border-zinc-800 dark:bg-[#181b1a]">
                  <div className="flex items-start justify-between p-5 pb-2">
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                        Monologue Sessions
                      </p>
                      <p className="text-2xl font-bold tabular-nums text-zinc-900 dark:text-zinc-100">
                        {overview.monologue_sessions.toLocaleString()}
                      </p>
                      <p className="text-xs font-medium text-teal-600 dark:text-teal-400">
                        ↗ +{overview.monologue_sessions_7d} this week •{" "}
                        {formatSpeakingTime(overview.total_speaking_seconds)}
                      </p>
                    </div>
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-50 text-cyan-600 dark:bg-cyan-500/15 dark:text-cyan-400">
                      <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                        <path strokeLinecap="round" strokeLinejoin="round" d="M19 10v1a7 7 0 0 1-14 0v-1M12 18v4" />
                      </svg>
                    </div>
                  </div>
                  <MiniSparkline values={dailyMonologues} stroke="#0891b2" fill="#06b6d4" />
                </div>

                {/* KPI 3: Accent Attempts */}
                <div className="flex flex-col justify-between overflow-hidden rounded-2xl border border-zinc-200/90 bg-white shadow-xs dark:border-zinc-800 dark:bg-[#181b1a]">
                  <div className="flex items-start justify-between p-5 pb-2">
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                        Accent Attempts
                      </p>
                      <p className="text-2xl font-bold tabular-nums text-zinc-900 dark:text-zinc-100">
                        {overview.accent_attempts.toLocaleString()}
                      </p>
                      <p className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
                        ↗ +{overview.accent_attempts_7d} this week •{" "}
                        {overview.archived_accent_audio} audio
                      </p>
                    </div>
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400">
                      <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M3 18v-6a9 9 0 0 1 18 0v6" />
                        <path strokeLinecap="round" strokeLinejoin="round" d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3ZM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3Z" />
                      </svg>
                    </div>
                  </div>
                  <MiniSparkline values={dailyAccents} stroke="#6366f1" fill="#6366f1" />
                </div>

                {/* KPI 4: Avg Clarity & Fillers */}
                <div className="flex flex-col justify-between overflow-hidden rounded-2xl border border-zinc-200/90 bg-white shadow-xs dark:border-zinc-800 dark:bg-[#181b1a]">
                  <div className="flex items-start justify-between p-5 pb-2">
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                        Avg. Clarity Score
                      </p>
                      <p className="text-2xl font-bold tabular-nums text-zinc-900 dark:text-zinc-100">
                        {overview.avg_accent_score !== null ? `${overview.avg_accent_score}%` : "—"}
                      </p>
                      <p className="text-xs font-medium text-amber-600 dark:text-amber-400">
                        Avg. fillers: {overview.avg_filler_words ?? "—"} • {overview.admins} admin
                        {overview.admins === 1 ? "" : "s"}
                      </p>
                    </div>
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-400">
                      <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z" />
                      </svg>
                    </div>
                  </div>
                  <MiniSparkline values={dailyCombined} stroke="#f59e0b" fill="#f59e0b" />
                </div>
              </div>

              {/* Row 2: Practice Volume (2/3) + Practice Breakdown Donut (1/3) */}
              <div className="grid gap-5 lg:grid-cols-3">
                <section className="rounded-2xl border border-zinc-200/90 bg-white p-6 shadow-xs lg:col-span-2 dark:border-zinc-800 dark:bg-[#181b1a] space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h2 className="text-base font-bold text-zinc-900 dark:text-zinc-100">
                        Practice Volume
                      </h2>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        Completed monologues and accent attempts over the last 14 days
                      </p>
                    </div>
                    <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                      {overview.archived_monologue_audio + overview.archived_accent_audio} archived
                      audio
                    </span>
                  </div>
                  <PracticeVolumeChart data={overview.daily_activity} />
                </section>

                <section className="rounded-2xl border border-zinc-200/90 bg-white p-6 shadow-xs dark:border-zinc-800 dark:bg-[#181b1a] space-y-4">
                  <div>
                    <h2 className="text-base font-bold text-zinc-900 dark:text-zinc-100">
                      Practice Breakdown
                    </h2>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Distribution across speaking modes
                    </p>
                  </div>
                  <PracticeBreakdownDonut
                    monologues={overview.monologue_sessions}
                    american={overview.american_attempts}
                    british={overview.british_attempts}
                  />
                </section>
              </div>

              {/* Row 3: Recent Monologues + Recent Accounts */}
              <div className="grid gap-5 lg:grid-cols-2">
                <section className="rounded-2xl border border-zinc-200/90 bg-white p-6 shadow-xs dark:border-zinc-800 dark:bg-[#181b1a] space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h2 className="text-base font-bold text-zinc-900 dark:text-zinc-100">
                        Recent Monologues
                      </h2>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        Latest recorded speaking sessions
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSection("sessions")}
                      className="cursor-pointer text-xs font-semibold text-emerald-600 hover:underline dark:text-emerald-400"
                    >
                      View all ({overview.monologue_sessions})
                    </button>
                  </div>

                  {overview.recent_sessions.length === 0 ? (
                    <p className="py-6 text-center text-xs text-zinc-400">
                      No monologue sessions recorded yet.
                    </p>
                  ) : (
                    <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                      {overview.recent_sessions.map((s) => (
                        <li
                          key={s.session_id}
                          className="flex items-center justify-between gap-3 py-3 text-xs"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <p className="truncate font-semibold text-zinc-900 dark:text-zinc-100">
                              {s.username}{" "}
                              <span className="font-normal text-zinc-400">
                                • {formatDate(s.created_at)}
                              </span>
                            </p>
                            <p className="truncate text-zinc-500 dark:text-zinc-400">
                              {s.final_transcript || "No transcript stored"}
                            </p>
                          </div>
                          <span className="shrink-0 rounded-full bg-zinc-100 px-2.5 py-0.5 font-medium tabular-nums text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                            {formatDuration(s.duration_seconds)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className="rounded-2xl border border-zinc-200/90 bg-white p-6 shadow-xs dark:border-zinc-800 dark:bg-[#181b1a] space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h2 className="text-base font-bold text-zinc-900 dark:text-zinc-100">
                        Recent Accounts
                      </h2>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        Newest members and admin roles
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSection("users")}
                      className="cursor-pointer text-xs font-semibold text-emerald-600 hover:underline dark:text-emerald-400"
                    >
                      Manage users ({overview.users})
                    </button>
                  </div>

                  {overview.recent_users.length === 0 ? (
                    <p className="py-6 text-center text-xs text-zinc-400">
                      No accounts registered yet.
                    </p>
                  ) : (
                    <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                      {overview.recent_users.map((u) => (
                        <li
                          key={u.id}
                          className="flex items-center justify-between gap-3 py-3 text-xs"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-[11px] font-bold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
                              {initialsOf(u.username)}
                            </div>
                            <div className="min-w-0">
                              <p className="truncate font-semibold text-zinc-900 dark:text-zinc-100">
                                {u.username}
                              </p>
                              <p className="truncate text-zinc-500 dark:text-zinc-400">{u.email}</p>
                            </div>
                          </div>
                          <span
                            className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${roleBadgeClass(
                              u.role
                            )}`}
                          >
                            {roleLabel(u.role)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            </div>
          )}

          {/* ================= USERS & ROLES ================= */}
          {section === "users" && (
            <div className="space-y-5">
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
                  Users & Roles
                </h1>
                <p className="mt-1 text-xs sm:text-sm text-zinc-500 dark:text-zinc-400">
                  {isPrimaryAdmin
                    ? "Inspect accounts, promote or demote admins, transfer primary ownership, or remove accounts."
                    : "Inspect member activity and moderate non-admin accounts."}
                </p>
              </div>

              <div className="flex flex-col gap-3 rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs sm:flex-row sm:flex-wrap sm:items-center sm:justify-between dark:border-zinc-800 dark:bg-[#181b1a]">
                <input
                  type="search"
                  value={userSearch}
                  onChange={(e) => {
                    setUserSearch(e.target.value);
                    setUserPage(1);
                  }}
                  placeholder="Filter by username or email…"
                  aria-label="Filter accounts"
                  className="w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none sm:w-72 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                />

                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-700 dark:bg-zinc-900">
                    {(
                      [
                        { key: "all", label: "All" },
                        { key: "user", label: "Users" },
                        { key: "admin", label: "Admins" },
                        { key: "primary_admin", label: "Primary" },
                      ] as const
                    ).map((opt) => {
                      const active = userRoleFilter === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => {
                            setUserRoleFilter(opt.key);
                            setUserPage(1);
                          }}
                          className={`cursor-pointer rounded-md px-3 py-1 text-xs font-semibold transition ${
                            active
                              ? "bg-white text-emerald-700 shadow-xs dark:bg-zinc-800 dark:text-emerald-300"
                              : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>

                  <select
                    aria-label="Sort users"
                    value={userSort}
                    onChange={(e) => {
                      setUserSort(e.target.value as UserSort);
                      setUserPage(1);
                    }}
                    className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs font-semibold text-zinc-700 focus:border-emerald-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                  >
                    <option value="newest">Newest first</option>
                    <option value="most_active">Most active</option>
                    <option value="oldest">Oldest first</option>
                  </select>
                </div>
              </div>

              {usersLoading && !usersData ? (
                <div className="rounded-2xl border border-zinc-200 bg-white p-10 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:bg-[#181b1a]">
                  Loading accounts…
                </div>
              ) : !usersData || usersData.items.length === 0 ? (
                <div className="rounded-2xl border border-zinc-200 bg-white p-10 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:bg-[#181b1a]">
                  No accounts matched your filters.
                </div>
              ) : (
                <ul className="space-y-3">
                  {usersData.items.map((user) => {
                    const isSelf = currentAdmin?.id === user.id;
                    const isTargetPrimary = user.role === "primary_admin";
                    const canDelete =
                      !isSelf &&
                      !isTargetPrimary &&
                      (isPrimaryAdmin || user.role === "user");
                    const isInspected = inspectedUser?.user.id === user.id;
                    const isBusy = busyUserId === user.id;

                    return (
                      <li
                        key={user.id}
                        className="rounded-2xl border border-zinc-200/90 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-[#181b1a] space-y-4"
                      >
                        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                          <div className="flex items-start gap-3">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-xs font-bold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                              {initialsOf(user.username)}
                            </div>
                            <div className="space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
                                  {user.username}
                                </span>
                                <span
                                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${roleBadgeClass(
                                    user.role
                                  )}`}
                                >
                                  {roleLabel(user.role)}
                                </span>
                                {isSelf && (
                                  <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-semibold text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                                    You
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                                {user.email}
                              </p>
                              <p className="text-xs text-zinc-400">
                                Joined {formatDate(user.created_at)} • {user.monologue_count}{" "}
                                monologues • {user.accent_count} accent attempts
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleInspectUser(user.id)}
                              disabled={inspectingId === user.id}
                              className="cursor-pointer rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-semibold text-zinc-700 transition hover:border-emerald-500 hover:text-emerald-700 disabled:opacity-60 dark:border-zinc-700 dark:text-zinc-200 dark:hover:text-emerald-300"
                            >
                              {inspectingId === user.id
                                ? "Loading…"
                                : isInspected
                                ? "Close"
                                : "Inspect"}
                            </button>

                            {isPrimaryAdmin && !isSelf && !isTargetPrimary && (
                              <>
                                {user.role === "user" ? (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleRoleChange(user, "admin")}
                                    className="cursor-pointer rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-500/20 disabled:opacity-60 dark:text-emerald-300"
                                  >
                                    Make Admin
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleRoleChange(user, "user")}
                                    className="cursor-pointer rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-semibold text-zinc-600 transition hover:bg-zinc-100 disabled:opacity-60 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                                  >
                                    Demote
                                  </button>
                                )}

                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleTransferPrimary(user)}
                                  className="cursor-pointer rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-700 transition hover:bg-amber-500/20 disabled:opacity-60 dark:text-amber-300"
                                >
                                  Transfer Primary
                                </button>
                              </>
                            )}

                            {canDelete && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleDeleteUser(user)}
                                className="cursor-pointer rounded-lg border border-rose-500/30 px-3 py-1.5 text-xs font-semibold text-rose-600 transition hover:bg-rose-500/10 disabled:opacity-60 dark:text-rose-400"
                              >
                                Delete
                              </button>
                            )}
                          </div>
                        </div>

                        {isInspected && inspectedUser && (
                          <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-900/60 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                                Recent activity
                              </p>
                              <div className="flex gap-3 text-xs font-semibold">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSessionUserFilter({ id: user.id, username: user.username });
                                    setSessionPage(1);
                                    setSection("sessions");
                                  }}
                                  className="cursor-pointer text-emerald-600 hover:underline dark:text-emerald-400"
                                >
                                  All monologues ({user.monologue_count})
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAccentUserFilter({ id: user.id, username: user.username });
                                    setAccentPage(1);
                                    setSection("accents");
                                  }}
                                  className="cursor-pointer text-emerald-600 hover:underline dark:text-emerald-400"
                                >
                                  All accents ({user.accent_count})
                                </button>
                              </div>
                            </div>

                            <div className="grid gap-3 md:grid-cols-2">
                              <div className="space-y-1.5">
                                <p className="text-[11px] font-semibold text-zinc-500">
                                  Latest monologues
                                </p>
                                {inspectedUser.recent_sessions.length === 0 ? (
                                  <p className="text-xs italic text-zinc-400">None yet.</p>
                                ) : (
                                  inspectedUser.recent_sessions.map((s) => (
                                    <div
                                      key={s.session_id}
                                      className="rounded-lg border border-zinc-200 bg-white p-2.5 text-xs dark:border-zinc-800 dark:bg-[#181b1a]"
                                    >
                                      <div className="flex justify-between text-zinc-400">
                                        <span>{formatDate(s.created_at)}</span>
                                        <span>{formatDuration(s.duration_seconds)}</span>
                                      </div>
                                      <p className="mt-1 line-clamp-2 text-zinc-700 dark:text-zinc-200">
                                        {s.final_transcript || "No transcript"}
                                      </p>
                                    </div>
                                  ))
                                )}
                              </div>

                              <div className="space-y-1.5">
                                <p className="text-[11px] font-semibold text-zinc-500">
                                  Latest accent attempts
                                </p>
                                {inspectedUser.recent_attempts.length === 0 ? (
                                  <p className="text-xs italic text-zinc-400">None yet.</p>
                                ) : (
                                  inspectedUser.recent_attempts.map((a) => (
                                    <div
                                      key={a.attempt_id}
                                      className="rounded-lg border border-zinc-200 bg-white p-2.5 text-xs dark:border-zinc-800 dark:bg-[#181b1a]"
                                    >
                                      <div className="flex justify-between text-zinc-400">
                                        <span>{formatDate(a.created_at)}</span>
                                        <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                                          {a.accent_target} •{" "}
                                          {typeof a.score === "number"
                                            ? `${Math.round(a.score)}/100`
                                            : "—"}
                                        </span>
                                      </div>
                                      <p className="mt-1 line-clamp-2 text-zinc-700 dark:text-zinc-200">
                                        {a.transcript || a.expected_text || "No transcript"}
                                      </p>
                                    </div>
                                  ))
                                )}
                              </div>
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}

              {userTotalPages > 1 && (
                <div className="flex items-center justify-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setUserPage((p) => Math.max(1, p - 1))}
                    disabled={userPage === 1}
                    className="cursor-pointer rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-700 disabled:opacity-50 dark:border-zinc-700 dark:bg-[#181b1a] dark:text-zinc-200"
                  >
                    Previous
                  </button>
                  <span className="text-xs text-zinc-500 tabular-nums">
                    Page {userPage} of {userTotalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => setUserPage((p) => Math.min(userTotalPages, p + 1))}
                    disabled={userPage === userTotalPages}
                    className="cursor-pointer rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-700 disabled:opacity-50 dark:border-zinc-700 dark:bg-[#181b1a] dark:text-zinc-200"
                  >
                    Next
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ================= MONOLOGUE SESSIONS ================= */}
          {section === "sessions" && (
            <div className="space-y-5">
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
                  Monologue Sessions
                </h1>
                <p className="mt-1 text-xs sm:text-sm text-zinc-500 dark:text-zinc-400">
                  Review saved monologue recordings, transcripts, and AI coaching notes
                </p>
              </div>

              <div className="flex flex-col gap-3 rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between dark:border-zinc-800 dark:bg-[#181b1a]">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="search"
                    value={sessionSearch}
                    onChange={(e) => {
                      setSessionSearch(e.target.value);
                      setSessionPage(1);
                    }}
                    placeholder="Search user, email, or transcript…"
                    aria-label="Search monologue sessions"
                    className="w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none sm:w-80 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                  {sessionUserFilter && (
                    <button
                      type="button"
                      onClick={() => {
                        setSessionUserFilter(null);
                        setSessionPage(1);
                      }}
                      className="cursor-pointer rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300"
                    >
                      User: {sessionUserFilter.username} ×
                    </button>
                  )}
                </div>
                <span className="text-xs text-zinc-500">
                  {sessionsData ? `${sessionsData.total} total session(s)` : ""}
                </span>
              </div>

              {sessionsLoading && !sessionsData ? (
                <div className="rounded-2xl border border-zinc-200 bg-white p-10 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:bg-[#181b1a]">
                  Loading monologue sessions…
                </div>
              ) : !sessionsData || sessionsData.items.length === 0 ? (
                <div className="rounded-2xl border border-zinc-200 bg-white p-10 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:bg-[#181b1a]">
                  No monologue sessions found.
                </div>
              ) : (
                <ul className="space-y-3">
                  {sessionsData.items.map((item) => {
                    const audioKey = `session:${item.session_id}`;
                    const audioEntry = audioMap[audioKey];
                    const playerOpen = Boolean(audioEntry && openAudioKeys[audioKey]);
                    const rawText = item.final_transcript || "";
                    const isLong = rawText.length > 260;
                    const expandedText = Boolean(expandedSessionTranscript[item.session_id]);
                    const feedbackOpen = Boolean(expandedSessionFeedback[item.session_id]);

                    return (
                      <li
                        key={item.session_id}
                        className="rounded-2xl border border-zinc-200/90 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-[#181b1a] space-y-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
                              {item.username}
                            </span>
                            <span className="text-zinc-400">({item.email})</span>
                            <span className="text-zinc-400">• {formatDate(item.created_at)}</span>
                            <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                              {formatDuration(item.duration_seconds)}
                            </span>
                            {typeof item.filler_word_count === "number" && (
                              <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                                {item.filler_word_count} fillers
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            {item.audio_available ? (
                              <button
                                type="button"
                                disabled={loadingAudioKey === audioKey}
                                onClick={() =>
                                  void handleToggleAdminAudio(
                                    audioKey,
                                    `/admin/sessions/${item.session_id}/audio`
                                  )
                                }
                                className="cursor-pointer rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-500/20 disabled:opacity-60 dark:text-emerald-300"
                              >
                                {loadingAudioKey === audioKey
                                  ? "Loading…"
                                  : playerOpen
                                  ? "Hide player"
                                  : "Listen"}
                              </button>
                            ) : (
                              <span className="rounded-lg border border-zinc-200 px-2.5 py-1 text-xs text-zinc-400 dark:border-zinc-700">
                                No audio
                              </span>
                            )}

                            <button
                              type="button"
                              disabled={deletingSessionId === item.session_id}
                              onClick={() => void handleDeleteSession(item)}
                              className="cursor-pointer rounded-lg border border-rose-500/30 px-3 py-1.5 text-xs font-semibold text-rose-600 transition hover:bg-rose-500/10 disabled:opacity-60 dark:text-rose-400"
                            >
                              {deletingSessionId === item.session_id ? "Removing…" : "Delete"}
                            </button>
                          </div>
                        </div>

                        {playerOpen && audioEntry && (
                          <div className="flex flex-col gap-2 rounded-xl border border-zinc-200 bg-zinc-50 p-3 sm:flex-row sm:items-center dark:border-zinc-800 dark:bg-zinc-900/60">
                            <audio key={audioEntry.url} controls className="h-10 w-full">
                              <source
                                src={audioEntry.url}
                                type={audioEntry.mimeType || "audio/webm"}
                              />
                            </audio>
                            <a
                              href={audioEntry.url}
                              download={`monologue-${item.username}-${item.session_id.slice(
                                0,
                                8
                              )}.${audioExtensionFromMime(audioEntry.mimeType)}`}
                              className="shrink-0 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-center text-xs font-semibold text-zinc-700 hover:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                            >
                              Download
                            </a>
                          </div>
                        )}

                        {rawText ? (
                          <div className="space-y-1">
                            <p className="whitespace-pre-wrap text-sm leading-relaxed text-zinc-700 dark:text-zinc-200">
                              {isLong && !expandedText
                                ? `${rawText.slice(0, 260).trimEnd()}…`
                                : rawText}
                            </p>
                            {isLong && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedSessionTranscript((prev) => ({
                                    ...prev,
                                    [item.session_id]: !expandedText,
                                  }))
                                }
                                className="cursor-pointer text-xs font-semibold text-emerald-600 hover:underline dark:text-emerald-400"
                              >
                                {expandedText ? "Show less" : "Read full transcript"}
                              </button>
                            )}
                          </div>
                        ) : (
                          <p className="text-xs italic text-zinc-400">No transcript stored.</p>
                        )}

                        {item.feedback && (
                          <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-4 py-2.5">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedSessionFeedback((prev) => ({
                                  ...prev,
                                  [item.session_id]: !feedbackOpen,
                                }))
                              }
                              className="flex w-full cursor-pointer items-center justify-between text-xs font-semibold text-emerald-700 dark:text-emerald-300"
                            >
                              <span>Coaching feedback</span>
                              <span>{feedbackOpen ? "Hide" : "View"}</span>
                            </button>
                            {feedbackOpen && (
                              <p className="mt-2 whitespace-pre-line text-xs leading-relaxed text-zinc-700 dark:text-zinc-200">
                                {item.feedback}
                              </p>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}

              {sessionTotalPages > 1 && (
                <div className="flex items-center justify-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setSessionPage((p) => Math.max(1, p - 1))}
                    disabled={sessionPage === 1}
                    className="cursor-pointer rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-700 disabled:opacity-50 dark:border-zinc-700 dark:bg-[#181b1a] dark:text-zinc-200"
                  >
                    Previous
                  </button>
                  <span className="text-xs text-zinc-500 tabular-nums">
                    Page {sessionPage} of {sessionTotalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSessionPage((p) => Math.min(sessionTotalPages, p + 1))}
                    disabled={sessionPage === sessionTotalPages}
                    className="cursor-pointer rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-700 disabled:opacity-50 dark:border-zinc-700 dark:bg-[#181b1a] dark:text-zinc-200"
                  >
                    Next
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ================= ACCENT ATTEMPTS ================= */}
          {section === "accents" && (
            <div className="space-y-5">
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
                  Accent Attempts
                </h1>
                <p className="mt-1 text-xs sm:text-sm text-zinc-500 dark:text-zinc-400">
                  Review pronunciation attempts, clarity scores, word notes, and saved clips
                </p>
              </div>

              <div className="flex flex-col gap-3 rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs sm:flex-row sm:flex-wrap sm:items-center sm:justify-between dark:border-zinc-800 dark:bg-[#181b1a]">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-700 dark:bg-zinc-900">
                    {(
                      [
                        { key: "all", label: "All" },
                        { key: "american", label: "American" },
                        { key: "british", label: "British" },
                      ] as const
                    ).map((opt) => {
                      const active = accentTargetFilter === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => {
                            setAccentTargetFilter(opt.key);
                            setAccentPage(1);
                          }}
                          className={`cursor-pointer rounded-md px-3 py-1 text-xs font-semibold transition ${
                            active
                              ? "bg-white text-emerald-700 shadow-xs dark:bg-zinc-800 dark:text-emerald-300"
                              : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>

                  <input
                    type="search"
                    value={accentSearch}
                    onChange={(e) => {
                      setAccentSearch(e.target.value);
                      setAccentPage(1);
                    }}
                    placeholder="Search user, prompt, or transcript…"
                    aria-label="Search accent attempts"
                    className="w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none sm:w-72 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  />

                  {accentUserFilter && (
                    <button
                      type="button"
                      onClick={() => {
                        setAccentUserFilter(null);
                        setAccentPage(1);
                      }}
                      className="cursor-pointer rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300"
                    >
                      User: {accentUserFilter.username} ×
                    </button>
                  )}
                </div>

                <span className="text-xs text-zinc-500">
                  {accentsData ? `${accentsData.total} total attempt(s)` : ""}
                </span>
              </div>

              {accentsLoading && !accentsData ? (
                <div className="rounded-2xl border border-zinc-200 bg-white p-10 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:bg-[#181b1a]">
                  Loading accent attempts…
                </div>
              ) : !accentsData || accentsData.items.length === 0 ? (
                <div className="rounded-2xl border border-zinc-200 bg-white p-10 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:bg-[#181b1a]">
                  No accent attempts found.
                </div>
              ) : (
                <ul className="space-y-3">
                  {accentsData.items.map((item) => {
                    const audioKey = `accent:${item.attempt_id}`;
                    const audioEntry = audioMap[audioKey];
                    const playerOpen = Boolean(audioEntry && openAudioKeys[audioKey]);
                    const issues = (item.words || []).filter((w) => w.status !== "ok");
                    const wordsOpen = Boolean(expandedAccentWords[item.attempt_id]);

                    return (
                      <li
                        key={item.attempt_id}
                        className="rounded-2xl border border-zinc-200/90 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-[#181b1a] space-y-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
                              {item.username}
                            </span>
                            <span className="text-zinc-400">({item.email})</span>
                            <span className="text-zinc-400">• {formatDate(item.created_at)}</span>
                            <span className="rounded-full bg-emerald-500/10 px-2.5 py-0.5 font-semibold text-emerald-700 dark:text-emerald-300">
                              {item.accent_target}
                            </span>
                            {typeof item.score === "number" && (
                              <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 font-semibold tabular-nums text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
                                {Math.round(item.score)} / 100
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            {item.audio_available ? (
                              <button
                                type="button"
                                disabled={loadingAudioKey === audioKey}
                                onClick={() =>
                                  void handleToggleAdminAudio(
                                    audioKey,
                                    `/admin/accent-attempts/${item.attempt_id}/audio`
                                  )
                                }
                                className="cursor-pointer rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-500/20 disabled:opacity-60 dark:text-emerald-300"
                              >
                                {loadingAudioKey === audioKey
                                  ? "Loading…"
                                  : playerOpen
                                  ? "Hide player"
                                  : "Listen"}
                              </button>
                            ) : (
                              <span className="rounded-lg border border-zinc-200 px-2.5 py-1 text-xs text-zinc-400 dark:border-zinc-700">
                                No audio
                              </span>
                            )}

                            <button
                              type="button"
                              disabled={deletingAttemptId === item.attempt_id}
                              onClick={() => void handleDeleteAccentAttempt(item)}
                              className="cursor-pointer rounded-lg border border-rose-500/30 px-3 py-1.5 text-xs font-semibold text-rose-600 transition hover:bg-rose-500/10 disabled:opacity-60 dark:text-rose-400"
                            >
                              {deletingAttemptId === item.attempt_id ? "Removing…" : "Delete"}
                            </button>
                          </div>
                        </div>

                        {playerOpen && audioEntry && (
                          <div className="flex flex-col gap-2 rounded-xl border border-zinc-200 bg-zinc-50 p-3 sm:flex-row sm:items-center dark:border-zinc-800 dark:bg-zinc-900/60">
                            <audio key={audioEntry.url} controls className="h-10 w-full">
                              <source
                                src={audioEntry.url}
                                type={audioEntry.mimeType || "audio/webm"}
                              />
                            </audio>
                            <a
                              href={audioEntry.url}
                              download={`accent-${item.username}-${item.attempt_id.slice(
                                0,
                                8
                              )}.${audioExtensionFromMime(audioEntry.mimeType)}`}
                              className="shrink-0 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-center text-xs font-semibold text-zinc-700 hover:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                            >
                              Download
                            </a>
                          </div>
                        )}

                        <div className="grid gap-3 sm:grid-cols-2 text-xs">
                          {item.expected_text && (
                            <div className="rounded-xl border border-dashed border-emerald-500/30 bg-emerald-500/5 p-3 space-y-1">
                              <p className="font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                                Prompt
                              </p>
                              <p className="text-sm text-zinc-800 dark:text-zinc-100">
                                {item.expected_text}
                              </p>
                            </div>
                          )}
                          <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 space-y-1 dark:border-zinc-800 dark:bg-zinc-900/60">
                            <p className="font-semibold uppercase tracking-wider text-zinc-500">
                              Recognised
                            </p>
                            <p className="text-sm text-zinc-800 dark:text-zinc-100">
                              {item.transcript || <span className="italic text-zinc-400">None</span>}
                            </p>
                          </div>
                        </div>

                        {issues.length > 0 && (
                          <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 px-4 py-2.5 dark:border-zinc-800 dark:bg-zinc-900/50">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedAccentWords((prev) => ({
                                  ...prev,
                                  [item.attempt_id]: !wordsOpen,
                                }))
                              }
                              className="flex w-full cursor-pointer items-center justify-between text-xs font-semibold text-zinc-700 dark:text-zinc-200"
                            >
                              <span>Flagged words ({issues.length})</span>
                              <span className="text-emerald-600 dark:text-emerald-400">
                                {wordsOpen ? "Hide" : "View"}
                              </span>
                            </button>
                            {wordsOpen && (
                              <ul className="mt-2 divide-y divide-zinc-200 text-xs dark:divide-zinc-800">
                                {issues.map((w, idx) => (
                                  <li
                                    key={`${w.text}-${idx}`}
                                    className="flex flex-wrap items-baseline justify-between gap-2 py-2"
                                  >
                                    <span className="font-semibold text-zinc-800 dark:text-zinc-100">
                                      {w.text}{" "}
                                      {w.spoken && (
                                        <span className="font-normal text-zinc-400">
                                          (heard &ldquo;{w.spoken}&rdquo;)
                                        </span>
                                      )}
                                    </span>
                                    <span className="text-zinc-500 dark:text-zinc-400">
                                      {w.note}
                                    </span>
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

              {accentTotalPages > 1 && (
                <div className="flex items-center justify-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setAccentPage((p) => Math.max(1, p - 1))}
                    disabled={accentPage === 1}
                    className="cursor-pointer rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-700 disabled:opacity-50 dark:border-zinc-700 dark:bg-[#181b1a] dark:text-zinc-200"
                  >
                    Previous
                  </button>
                  <span className="text-xs text-zinc-500 tabular-nums">
                    Page {accentPage} of {accentTotalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => setAccentPage((p) => Math.min(accentTotalPages, p + 1))}
                    disabled={accentPage === accentTotalPages}
                    className="cursor-pointer rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-700 disabled:opacity-50 dark:border-zinc-700 dark:bg-[#181b1a] dark:text-zinc-200"
                  >
                    Next
                  </button>
                </div>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
