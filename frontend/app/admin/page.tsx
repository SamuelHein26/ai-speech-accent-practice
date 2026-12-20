"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import ConfirmDialog from "../components/ConfirmDialog";
import ThemeToggle from "../components/ThemeToggle";
import { API_BASE } from "../lib/api";
import { loginHref } from "../lib/auth";
import {
  MiniSparkline,
  PracticeBreakdownDonut,
  WebsiteActivityChart,
} from "./AdminCharts";
import type {
  AdminActivityListResponse,
  AdminOverviewData,
  AdminUserItem,
  AdminUserListResponse,
  UserRole,
} from "./types";

type AdminSection = "dashboard" | "users" | "activity";
type RoleFilter = "all" | UserRole;
type UserSort = "newest" | "most_active" | "oldest";

type PendingConfirm = {
  title: string;
  description: string;
  confirmLabel: string;
  tone: "primary" | "danger";
  action: () => Promise<void> | void;
};

const PAGE_SIZE = 10;

const EVENT_LABELS: Record<string, string> = {
  page_view: "Page view",
  login: "Sign in",
  register: "Registration",
  monologue_completed: "Monologue",
  shadowing_completed: "Shadowing",
  profile_updated: "Profile update",
  role_changed: "Role change",
  primary_transferred: "Primary transfer",
  user_deleted: "Account deleted",
};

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
    return "border border-brand-secondary/35 bg-brand-secondary/15 text-ui-accent";
  }
  if (role === "admin") {
    return "border border-brand-sage/35 bg-brand-sage/15 text-ui-sage";
  }
  return "border border-ui-border bg-ui-surface-muted text-ui-muted";
}

function eventBadgeClass(eventType: string): string {
  if (eventType === "page_view") {
    return "border border-brand-secondary/30 bg-brand-secondary/10 text-ui-accent";
  }
  if (eventType === "monologue_completed" || eventType === "shadowing_completed") {
    return "border border-brand-sage/30 bg-brand-sage/15 text-ui-sage";
  }
  if (eventType === "user_deleted" || eventType === "role_changed" || eventType === "primary_transferred") {
    return "border border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300";
  }
  return "border border-ui-border bg-ui-surface-muted text-ui-muted";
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
  const [chartMode, setChartMode] = useState<"traffic" | "practice">("traffic");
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
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Users state
  const [usersData, setUsersData] = useState<AdminUserListResponse | null>(null);
  const [usersLoading, setUsersLoading] = useState(false);
  const [userSearch, setUserSearch] = useState("");
  const [userRoleFilter, setUserRoleFilter] = useState<RoleFilter>("all");
  const [userSort, setUserSort] = useState<UserSort>("newest");
  const [userPage, setUserPage] = useState(1);
  const [busyUserId, setBusyUserId] = useState<number | null>(null);

  // Website activity state
  const [activityData, setActivityData] = useState<AdminActivityListResponse | null>(null);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityEventFilter, setActivityEventFilter] = useState("all");
  const [activitySearch, setActivitySearch] = useState("");
  const [activityPage, setActivityPage] = useState(1);

  const handleUnauthorized = useCallback(() => {
    localStorage.removeItem("token");
    window.dispatchEvent(new Event("authChange"));
    router.replace(loginHref("/admin"));
  }, [router]);

  const executeLogout = useCallback(() => {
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

  const loadActivity = useCallback(async () => {
    const token = localStorage.getItem("token");
    if (!token) {
      handleUnauthorized();
      return;
    }
    setActivityLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(activityPage),
        page_size: "15",
      });
      if (activityEventFilter !== "all") params.set("event_type", activityEventFilter);
      if (activitySearch.trim()) params.set("search", activitySearch.trim());

      const res = await fetch(`${API_BASE}/admin/activity?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) throw new Error(await readErrorMessage(res, "Unable to load website activity."));
      setActivityData((await res.json()) as AdminActivityListResponse);
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Unable to load website activity.",
      });
    } finally {
      setActivityLoading(false);
    }
  }, [activityEventFilter, activityPage, activitySearch, handleUnauthorized]);

  useEffect(() => {
    if (!overview) return;
    if (section === "users") void loadUsers();
  }, [section, overview, loadUsers]);

  useEffect(() => {
    if (!overview) return;
    if (section === "activity") void loadActivity();
  }, [section, overview, loadActivity]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await loadOverview();
      if (section === "users") await loadUsers();
      if (section === "activity") await loadActivity();
    } finally {
      setRefreshing(false);
    }
  };

  const handleGlobalSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = globalSearch.trim();
    if (!q) return;
    if (section === "activity") {
      setActivitySearch(q);
      setActivityPage(1);
    } else {
      setUserSearch(q);
      setUserPage(1);
      setSection("users");
    }
  };

  const runConfirmedAction = async () => {
    if (!pendingConfirm) return;
    setConfirmBusy(true);
    try {
      await pendingConfirm.action();
    } finally {
      setConfirmBusy(false);
      setPendingConfirm(null);
    }
  };

  const handleRoleChange = (user: AdminUserItem, nextRole: "user" | "admin") => {
    setPendingConfirm({
      title: nextRole === "admin" ? "Grant Admin access?" : "Demote Admin to User?",
      description:
        nextRole === "admin"
          ? `${user.username} (${user.email}) will gain access to the Admin Dashboard.`
          : `${user.username} (${user.email}) will lose Admin Dashboard access.`,
      confirmLabel: nextRole === "admin" ? "Make Admin" : "Demote to User",
      tone: nextRole === "admin" ? "primary" : "danger",
      action: async () => {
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
      },
    });
  };

  const handleTransferPrimary = (user: AdminUserItem) => {
    setPendingConfirm({
      title: "Transfer Primary Admin ownership?",
      description: `Transfer Primary Admin ownership to ${user.username} (${user.email})?\n\nYour account will become a standard Admin, and ${user.username} will become the sole Primary Admin.`,
      confirmLabel: "Transfer Primary",
      tone: "danger",
      action: async () => {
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
        } catch (err) {
          setNotice({
            kind: "error",
            text: err instanceof Error ? err.message : "Unable to transfer primary admin role.",
          });
        } finally {
          setBusyUserId(null);
        }
      },
    });
  };

  const handleDeleteUser = (user: AdminUserItem) => {
    setPendingConfirm({
      title: `Delete ${user.username}?`,
      description: `Permanently delete ${user.username} (${user.email})?\n\nThis removes ${user.monologue_count} monologue session(s), ${user.shadowing_count} shadowing attempt(s), and any archived recordings.`,
      confirmLabel: "Delete Account",
      tone: "danger",
      action: async () => {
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
      },
    });
  };

  const requestLogout = () => {
    setPendingConfirm({
      title: "Log out of ComfTalk?",
      description: "You will need to sign in again to access the Admin Dashboard.",
      confirmLabel: "Log out",
      tone: "danger",
      action: executeLogout,
    });
  };

  if (accessError) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-ui-page p-6">
        <div className="w-full max-w-md rounded-3xl border border-ui-border bg-ui-surface p-8 text-center shadow-sm space-y-4">
          <h1 className="text-xl font-bold text-ui-text">Admin Access Required</h1>
          <p role="alert" className="text-sm text-ui-muted">
            {accessError}
          </p>
          <Link href="/dashboard" className="button-primary">
            Back to ComfTalk
          </Link>
        </div>
      </div>
    );
  }

  if (!overview) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-ui-page p-6">
        <p role="status" className="text-sm text-ui-muted">
          Loading Admin Dashboard…
        </p>
      </div>
    );
  }

  const isPrimaryAdmin = overview.role === "primary_admin";
  const adminName = currentAdmin?.username || "Admin";
  const adminInitials = initialsOf(adminName);

  const userTotalPages = usersData ? Math.max(1, Math.ceil(usersData.total / PAGE_SIZE)) : 1;
  const activityTotalPages = activityData
    ? Math.max(1, Math.ceil(activityData.total / 15))
    : 1;

  const dailyUsers = overview.daily_activity.map((d) => d.users);
  const dailyViews = overview.daily_activity.map((d) => d.page_views);
  const dailyPractices = overview.daily_activity.map((d) => d.monologues + d.shadowings);
  const dailyShadowings = overview.daily_activity.map((d) => d.shadowings);
  const totalPractices = overview.monologue_sessions + overview.shadowing_attempts;
  const maxPageViews = Math.max(...overview.top_pages.map((p) => p.views), 1);

  const navGroups: {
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
        {
          key: "activity",
          label: "Website Activity",
          badge: overview.page_views_7d,
          icon: (
            <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 12h4l3-7 4 14 3-7h4" />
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
      ],
    },
  ];

  const renderSidebarContent = (isMobile = false) => {
    const compact = !isMobile && sidebarCollapsed;
    return (
      <div className="flex h-full flex-col bg-[#1e1b1c] text-[#f1f0f0]">
        {/* Brand + aligned Collapse Toggle inside the header bar */}
        <div
          className={`flex h-16 items-center border-b border-white/10 px-3.5 ${
            compact ? "justify-center" : "justify-between"
          }`}
        >
          {!compact && (
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-secondary text-sm font-bold text-ui-on-brand shadow-xs">
                C_
              </div>
              <div className="min-w-0 leading-tight">
                <p className="truncate text-sm font-bold text-white">ComfTalk</p>
                <p className="text-[10px] font-medium uppercase tracking-[0.18em] text-[#c5c3c3]">
                  ADMIN
                </p>
              </div>
            </div>
          )}

          {!isMobile && (
            <button
              type="button"
              onClick={() => setSidebarCollapsed((v) => !v)}
              aria-label={compact ? "Expand sidebar" : "Collapse sidebar"}
              title={compact ? "Expand sidebar" : "Collapse sidebar"}
              className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-white/12 bg-white/5 text-[#c5c3c3] transition hover:border-brand-secondary/50 hover:bg-brand-secondary/15 hover:text-brand-primary"
            >
              <svg
                className={`h-4 w-4 transition-transform ${compact ? "rotate-180" : ""}`}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 18l-6-6 6-6" />
              </svg>
            </button>
          )}
        </div>

        {/* Navigation groups */}
        <nav className="flex-1 overflow-y-auto px-3 py-5 space-y-6" aria-label="Admin navigation">
          {navGroups.map((group) => (
            <div key={group.group} className="space-y-1.5">
              {!compact && (
                <p className="px-2.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-[#9b989a]">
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
                        className={`flex w-full cursor-pointer items-center ${
                          compact ? "justify-center" : "justify-between"
                        } gap-2.5 rounded-xl px-2.5 py-2 text-sm font-medium transition-colors ${
                          active
                            ? "bg-brand-secondary/20 text-brand-primary"
                            : "text-[#c5c3c3] hover:bg-white/6 hover:text-white"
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
                                ? "bg-brand-secondary/30 text-ui-on-brand"
                                : "bg-white/8 text-[#c5c3c3]"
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

          <div className="space-y-1.5 border-t border-white/10 pt-5">
            {!compact && (
              <p className="px-2.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-[#9b989a]">
                WORKSPACE
              </p>
            )}
            <Link
              href="/dashboard"
              title={compact ? "Back to ComfTalk" : undefined}
              className={`flex items-center ${
                compact ? "justify-center" : ""
              } gap-2.5 rounded-xl px-2.5 py-2 text-sm font-medium text-[#c5c3c3] transition-colors hover:bg-white/6 hover:text-white`}
            >
              <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 18l-6-6 6-6" />
              </svg>
              {!compact && <span>Back to ComfTalk</span>}
            </Link>
          </div>
        </nav>

        {/* Bottom admin profile strip */}
        <div className="border-t border-white/10 p-3">
          <div className={`flex items-center ${compact ? "justify-center" : "justify-between"} gap-2`}>
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-secondary text-xs font-bold text-ui-on-brand">
                {adminInitials}
              </div>
              {!compact && (
                <div className="min-w-0 leading-tight">
                  <p className="truncate text-xs font-semibold text-white">{adminName}</p>
                  <p className="truncate text-[11px] text-[#9b989a]">{roleLabel(overview.role)}</p>
                </div>
              )}
            </div>
            {!compact && (
              <button
                type="button"
                onClick={requestLogout}
                title="Log out"
                aria-label="Log out"
                className="cursor-pointer rounded-lg p-1.5 text-[#9b989a] transition hover:bg-brand-secondary/15 hover:text-brand-primary"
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
    <div className="flex min-h-dvh w-full bg-ui-page text-ui-text transition-colors">
      {/* Desktop Sidebar */}
      <aside
        className={`hidden shrink-0 border-r border-white/10 transition-all duration-200 lg:block ${
          sidebarCollapsed ? "w-[72px]" : "w-60"
        }`}
      >
        {renderSidebarContent(false)}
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

      {/* Right Workspace Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Utility Bar */}
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-ui-border bg-ui-surface/95 px-4 backdrop-blur sm:px-6">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open menu"
              className="cursor-pointer rounded-lg p-2 text-ui-text hover:bg-brand-secondary/10 lg:hidden"
            >
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>

            <form onSubmit={handleGlobalSearchSubmit} className="relative w-full max-w-sm">
              <svg
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ui-muted"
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
                placeholder="Search users or website activity…"
                className="w-full rounded-xl border border-ui-border bg-ui-page py-1.5 pl-9 pr-12 text-xs sm:text-sm text-ui-text placeholder:text-ui-muted transition focus:border-brand-secondary focus:bg-ui-surface focus:outline-none"
              />
              <kbd className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded border border-ui-border bg-ui-surface px-1.5 py-0.5 text-[10px] font-medium text-ui-muted sm:inline-block">
                ⌘K
              </kbd>
            </form>
          </div>

          <div className="flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-brand-secondary px-3.5 py-2 text-xs font-semibold text-ui-on-brand shadow-xs transition hover:bg-brand-sage hover:text-brand-on-sage disabled:opacity-60"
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
              className="flex h-9 w-9 items-center justify-center rounded-full border border-brand-secondary/40 bg-brand-secondary/15 text-xs font-bold text-ui-accent transition hover:bg-brand-secondary hover:text-ui-on-brand"
            >
              {adminInitials}
            </Link>
          </div>
        </header>

        {/* Main Content Canvas */}
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-8 space-y-6">
          {notice && (
            <div
              role="status"
              className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-sm ${
                notice.kind === "ok"
                  ? "border-brand-sage/35 bg-brand-sage/10 text-ui-text"
                  : "border-brand-secondary/35 bg-brand-secondary/10 text-ui-text"
              }`}
            >
              <span>{notice.text}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="cursor-pointer text-xs font-semibold text-ui-muted hover:text-ui-text"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* ================= DASHBOARD OVERVIEW ================= */}
          {section === "dashboard" && (
            <div className="space-y-6">
              <div>
                <p className="page-eyebrow text-xs">Admin workspace</p>
                <h1 className="mt-1 text-2xl font-bold tracking-tight text-ui-text">
                  Platform Overview
                </h1>
                <p className="mt-1 text-xs sm:text-sm text-ui-muted">
                  Real-time website traffic, account growth, and practice activity across ComfTalk
                </p>
              </div>

              {/* 4 KPI Stat Cards with ComfTalk Orange & Sage Sparklines */}
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <div className="flex flex-col justify-between overflow-hidden rounded-2xl border border-ui-border bg-ui-surface shadow-xs">
                  <div className="flex items-start justify-between p-5 pb-2">
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-ui-muted">Registered Users</p>
                      <p className="text-2xl font-bold tabular-nums text-ui-text">
                        {overview.users.toLocaleString()}
                      </p>
                      <p className="text-xs font-medium text-ui-sage">
                        ↗ +{overview.new_users_7d} this week • {overview.admins} admin
                        {overview.admins === 1 ? "" : "s"}
                      </p>
                    </div>
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-secondary/15 text-ui-accent">
                      <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                        <circle cx="9" cy="7" r="4" />
                      </svg>
                    </div>
                  </div>
                  <MiniSparkline values={dailyUsers} stroke="#fb6b6b" fill="#fb6b6b" />
                </div>

                <div className="flex flex-col justify-between overflow-hidden rounded-2xl border border-ui-border bg-ui-surface shadow-xs">
                  <div className="flex items-start justify-between p-5 pb-2">
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-ui-muted">Page Views (7d)</p>
                      <p className="text-2xl font-bold tabular-nums text-ui-text">
                        {overview.page_views_7d.toLocaleString()}
                      </p>
                      <p className="text-xs font-medium text-ui-accent">
                        {overview.active_users_7d} active signed-in user
                        {overview.active_users_7d === 1 ? "" : "s"}
                      </p>
                    </div>
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-secondary/15 text-ui-accent">
                      <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M3 12h4l3-7 4 14 3-7h4" />
                      </svg>
                    </div>
                  </div>
                  <MiniSparkline values={dailyViews} stroke="#fb6b6b" fill="#fb6b6b" />
                </div>

                <div className="flex flex-col justify-between overflow-hidden rounded-2xl border border-ui-border bg-ui-surface shadow-xs">
                  <div className="flex items-start justify-between p-5 pb-2">
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-ui-muted">Total Practices</p>
                      <p className="text-2xl font-bold tabular-nums text-ui-text">
                        {totalPractices.toLocaleString()}
                      </p>
                      <p className="text-xs font-medium text-ui-sage">
                        +{overview.monologue_sessions_7d + overview.shadowing_attempts_7d} this week •{" "}
                        {formatSpeakingTime(overview.total_speaking_seconds)}
                      </p>
                    </div>
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-sage/15 text-ui-sage">
                      <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                        <path strokeLinecap="round" strokeLinejoin="round" d="M19 10v1a7 7 0 0 1-14 0v-1M12 18v4" />
                      </svg>
                    </div>
                  </div>
                  <MiniSparkline values={dailyPractices} stroke="#4d9078" fill="#4d9078" />
                </div>

                <div className="flex flex-col justify-between overflow-hidden rounded-2xl border border-ui-border bg-ui-surface shadow-xs">
                  <div className="flex items-start justify-between p-5 pb-2">
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-ui-muted">Avg. Shadowing Match</p>
                      <p className="text-2xl font-bold tabular-nums text-ui-text">
                        {overview.avg_shadowing_score !== null
                          ? `${overview.avg_shadowing_score}%`
                          : "—"}
                      </p>
                      <p className="text-xs font-medium text-ui-muted">
                        Pacing:{" "}
                        {overview.avg_pacing_score !== null ? `${overview.avg_pacing_score}%` : "—"} •{" "}
                        Fillers: {overview.avg_filler_words ?? "—"}
                      </p>
                    </div>
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
                      <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z" />
                      </svg>
                    </div>
                  </div>
                  <MiniSparkline values={dailyShadowings} stroke="#f59e0b" fill="#f59e0b" />
                </div>
              </div>

              {/* Row 2: Activity Chart (2/3) + Practice Breakdown Donut (1/3) */}
              <div className="grid gap-5 lg:grid-cols-3">
                <section className="rounded-2xl border border-ui-border bg-ui-surface p-6 shadow-xs lg:col-span-2 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="text-base font-bold text-ui-text">Website & Practice Activity</h2>
                      <p className="text-xs text-ui-muted">
                        14-day daily trend across page visits and completed speaking sessions
                      </p>
                    </div>
                    <div className="inline-flex rounded-full border border-ui-border bg-ui-page p-1 text-xs font-semibold">
                      <button
                        type="button"
                        onClick={() => setChartMode("traffic")}
                        className={`cursor-pointer rounded-full px-3 py-1 transition ${
                          chartMode === "traffic"
                            ? "bg-brand-secondary text-ui-on-brand"
                            : "text-ui-muted hover:text-ui-text"
                        }`}
                      >
                        Page views
                      </button>
                      <button
                        type="button"
                        onClick={() => setChartMode("practice")}
                        className={`cursor-pointer rounded-full px-3 py-1 transition ${
                          chartMode === "practice"
                            ? "bg-brand-sage text-brand-on-sage"
                            : "text-ui-muted hover:text-ui-text"
                        }`}
                      >
                        Practices
                      </button>
                    </div>
                  </div>
                  <WebsiteActivityChart data={overview.daily_activity} mode={chartMode} />
                </section>

                <section className="rounded-2xl border border-ui-border bg-ui-surface p-6 shadow-xs space-y-4">
                  <div>
                    <h2 className="text-base font-bold text-ui-text">Practice Breakdown</h2>
                    <p className="text-xs text-ui-muted">Distribution across speaking modes</p>
                  </div>
                  <PracticeBreakdownDonut
                    monologues={overview.monologue_sessions}
                    shadowings={overview.shadowing_attempts}
                  />
                </section>
              </div>

              {/* Row 3: Top Visited Pages + Recent Website Activity */}
              <div className="grid gap-5 lg:grid-cols-2">
                <section className="rounded-2xl border border-ui-border bg-ui-surface p-6 shadow-xs space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h2 className="text-base font-bold text-ui-text">Top Pages (Last 7 Days)</h2>
                      <p className="text-xs text-ui-muted">Most visited routes on ComfTalk</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSection("activity")}
                      className="cursor-pointer text-xs font-semibold text-ui-accent hover:underline"
                    >
                      Activity log
                    </button>
                  </div>

                  {overview.top_pages.length === 0 ? (
                    <p className="py-6 text-center text-xs text-ui-muted">
                      Page views will appear here as visitors navigate the site.
                    </p>
                  ) : (
                    <ul className="space-y-3">
                      {overview.top_pages.map((page) => {
                        const widthPct = Math.max(8, Math.round((page.views / maxPageViews) * 100));
                        return (
                          <li key={page.path} className="space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-mono font-medium text-ui-text">{page.path}</span>
                              <span className="tabular-nums font-semibold text-ui-muted">
                                {page.views} view{page.views === 1 ? "" : "s"}
                              </span>
                            </div>
                            <div className="h-2 w-full overflow-hidden rounded-full bg-ui-surface-muted">
                              <div
                                className="h-full rounded-full bg-brand-secondary"
                                style={{ width: `${widthPct}%` }}
                              />
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>

                <section className="rounded-2xl border border-ui-border bg-ui-surface p-6 shadow-xs space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h2 className="text-base font-bold text-ui-text">Recent Website Activity</h2>
                      <p className="text-xs text-ui-muted">Latest sign-ins, visits, and practice events</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSection("activity")}
                      className="cursor-pointer text-xs font-semibold text-ui-accent hover:underline"
                    >
                      View all
                    </button>
                  </div>

                  {overview.recent_activity.length === 0 ? (
                    <p className="py-6 text-center text-xs text-ui-muted">
                      No activity logged yet.
                    </p>
                  ) : (
                    <ul className="divide-y divide-ui-border">
                      {overview.recent_activity.slice(0, 6).map((evt) => (
                        <li
                          key={evt.id}
                          className="flex items-center justify-between gap-3 py-2.5 text-xs"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${eventBadgeClass(
                                  evt.event_type
                                )}`}
                              >
                                {EVENT_LABELS[evt.event_type] || evt.event_type}
                              </span>
                              <span className="truncate font-semibold text-ui-text">
                                {evt.username || "Visitor"}
                              </span>
                              {evt.path && (
                                <span className="truncate font-mono text-[11px] text-ui-muted">
                                  {evt.path}
                                </span>
                              )}
                            </div>
                            {evt.details && (
                              <p className="truncate text-ui-muted">{evt.details}</p>
                            )}
                          </div>
                          <span className="shrink-0 text-[11px] text-ui-muted">
                            {formatDate(evt.created_at)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            </div>
          )}

          {/* ================= WEBSITE ACTIVITY LOG ================= */}
          {section === "activity" && (
            <div className="space-y-5">
              <div>
                <p className="page-eyebrow text-xs">Monitoring</p>
                <h1 className="mt-1 text-2xl font-bold tracking-tight text-ui-text">
                  Website Activity
                </h1>
                <p className="mt-1 text-xs sm:text-sm text-ui-muted">
                  Live log of page visits, sign-ins, registrations, completed practices, and admin actions
                </p>
              </div>

              <div className="flex flex-col gap-3 rounded-2xl border border-ui-border bg-ui-surface p-4 shadow-xs sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                <input
                  type="search"
                  value={activitySearch}
                  onChange={(e) => {
                    setActivitySearch(e.target.value);
                    setActivityPage(1);
                  }}
                  placeholder="Search user, route, or details…"
                  aria-label="Search website activity"
                  className="form-input py-2 text-sm sm:w-72"
                />

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Filter by event type"
                    value={activityEventFilter}
                    onChange={(e) => {
                      setActivityEventFilter(e.target.value);
                      setActivityPage(1);
                    }}
                    className="rounded-xl border border-ui-border bg-ui-page px-3.5 py-2 text-xs font-semibold text-ui-text focus:border-brand-secondary focus:outline-none"
                  >
                    <option value="all">All events</option>
                    <option value="page_view">Page views</option>
                    <option value="login">Sign-ins</option>
                    <option value="register">Registrations</option>
                    <option value="monologue_completed">Monologues</option>
                    <option value="shadowing_completed">Shadowing</option>
                    <option value="profile_updated">Profile updates</option>
                    <option value="role_changed">Role changes</option>
                    <option value="user_deleted">Deleted accounts</option>
                  </select>

                  <span className="text-xs text-ui-muted">
                    {activityData ? `${activityData.total} event(s)` : ""}
                  </span>
                </div>
              </div>

              {activityLoading && !activityData ? (
                <div className="rounded-2xl border border-ui-border bg-ui-surface p-10 text-center text-sm text-ui-muted">
                  Loading website activity…
                </div>
              ) : !activityData || activityData.items.length === 0 ? (
                <div className="rounded-2xl border border-ui-border bg-ui-surface p-10 text-center text-sm text-ui-muted">
                  No activity events found.
                </div>
              ) : (
                <ul className="divide-y divide-ui-border rounded-2xl border border-ui-border bg-ui-surface px-5 shadow-xs">
                  {activityData.items.map((evt) => (
                    <li
                      key={evt.id}
                      className="flex flex-col gap-2 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span
                            className={`rounded-full px-2.5 py-0.5 font-semibold ${eventBadgeClass(
                              evt.event_type
                            )}`}
                          >
                            {EVENT_LABELS[evt.event_type] || evt.event_type}
                          </span>
                          <span className="font-semibold text-ui-text">
                            {evt.username || "Anonymous visitor"}
                          </span>
                          {evt.email && <span className="text-ui-muted">({evt.email})</span>}
                          {evt.path && (
                            <span className="rounded bg-ui-surface-muted px-2 py-0.5 font-mono text-[11px] text-ui-text">
                              {evt.path}
                            </span>
                          )}
                        </div>
                        {evt.details && <p className="text-xs text-ui-muted">{evt.details}</p>}
                      </div>
                      <time className="shrink-0 text-xs text-ui-muted">
                        {formatDate(evt.created_at)}
                      </time>
                    </li>
                  ))}
                </ul>
              )}

              {activityTotalPages > 1 && (
                <div className="flex items-center justify-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setActivityPage((p) => Math.max(1, p - 1))}
                    disabled={activityPage === 1}
                    className="cursor-pointer rounded-xl border border-ui-border bg-ui-surface px-3.5 py-1.5 text-xs font-semibold text-ui-text disabled:opacity-50"
                  >
                    Previous
                  </button>
                  <span className="text-xs text-ui-muted tabular-nums">
                    Page {activityPage} of {activityTotalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => setActivityPage((p) => Math.min(activityTotalPages, p + 1))}
                    disabled={activityPage === activityTotalPages}
                    className="cursor-pointer rounded-xl border border-ui-border bg-ui-surface px-3.5 py-1.5 text-xs font-semibold text-ui-text disabled:opacity-50"
                  >
                    Next
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ================= USERS & ROLES ================= */}
          {section === "users" && (
            <div className="space-y-5">
              <div>
                <p className="page-eyebrow text-xs">Account directory</p>
                <h1 className="mt-1 text-2xl font-bold tracking-tight text-ui-text">
                  Users & Roles
                </h1>
                <p className="mt-1 text-xs sm:text-sm text-ui-muted">
                  {isPrimaryAdmin
                    ? "Manage accounts, promote or demote admins, transfer primary ownership, or remove accounts."
                    : "Review registered members and remove non-admin accounts."}
                </p>
              </div>

              <div className="flex flex-col gap-3 rounded-2xl border border-ui-border bg-ui-surface p-4 shadow-xs sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                <input
                  type="search"
                  value={userSearch}
                  onChange={(e) => {
                    setUserSearch(e.target.value);
                    setUserPage(1);
                  }}
                  placeholder="Filter by username or email…"
                  aria-label="Filter accounts"
                  className="form-input py-2 text-sm sm:w-72"
                />

                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex rounded-full border border-ui-border bg-ui-page p-1">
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
                          className={`cursor-pointer rounded-full px-3 py-1 text-xs font-semibold transition ${
                            active
                              ? "bg-brand-secondary text-ui-on-brand"
                              : "text-ui-muted hover:text-ui-text"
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
                    className="rounded-xl border border-ui-border bg-ui-page px-3.5 py-2 text-xs font-semibold text-ui-text focus:border-brand-secondary focus:outline-none"
                  >
                    <option value="newest">Newest first</option>
                    <option value="most_active">Most active</option>
                    <option value="oldest">Oldest first</option>
                  </select>
                </div>
              </div>

              {usersLoading && !usersData ? (
                <div className="rounded-2xl border border-ui-border bg-ui-surface p-10 text-center text-sm text-ui-muted">
                  Loading accounts…
                </div>
              ) : !usersData || usersData.items.length === 0 ? (
                <div className="rounded-2xl border border-ui-border bg-ui-surface p-10 text-center text-sm text-ui-muted">
                  No accounts matched your filters.
                </div>
              ) : (
                <ul className="space-y-3">
                  {usersData.items.map((user) => {
                    const isSelf = currentAdmin?.id === user.id;
                    const isTargetPrimary = user.role === "primary_admin";
                    const canDelete =
                      !isSelf && !isTargetPrimary && (isPrimaryAdmin || user.role === "user");
                    const isBusy = busyUserId === user.id;

                    return (
                      <li
                        key={user.id}
                        className="rounded-2xl border border-ui-border bg-ui-surface p-5 shadow-xs"
                      >
                        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                          <div className="flex items-start gap-3">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-secondary/15 text-xs font-bold text-ui-accent">
                              {initialsOf(user.username)}
                            </div>
                            <div className="space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-bold text-ui-text">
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
                                  <span className="rounded-full bg-ui-surface-muted px-2 py-0.5 text-[10px] font-semibold text-ui-muted">
                                    You
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-ui-muted">{user.email}</p>
                              <p className="text-xs text-ui-muted">
                                Joined {formatDate(user.created_at)} • {user.monologue_count}{" "}
                                monologues • {user.shadowing_count} shadowing attempts
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            {isPrimaryAdmin && !isSelf && !isTargetPrimary && (
                              <>
                                {user.role === "user" ? (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleRoleChange(user, "admin")}
                                    className="cursor-pointer rounded-xl border border-brand-sage/35 bg-brand-sage/15 px-3 py-1.5 text-xs font-semibold text-ui-sage transition hover:bg-brand-sage/25 disabled:opacity-60"
                                  >
                                    Make Admin
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleRoleChange(user, "user")}
                                    className="cursor-pointer rounded-xl border border-ui-border px-3 py-1.5 text-xs font-semibold text-ui-muted transition hover:text-ui-text disabled:opacity-60"
                                  >
                                    Demote
                                  </button>
                                )}

                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleTransferPrimary(user)}
                                  className="cursor-pointer rounded-xl border border-brand-secondary/35 bg-brand-secondary/10 px-3 py-1.5 text-xs font-semibold text-ui-accent transition hover:bg-brand-secondary hover:text-ui-on-brand disabled:opacity-60"
                                >
                                  Transfer Primary
                                </button>
                              </>
                            )}

                            {canDelete && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleDeleteUser(user)}
                                className="cursor-pointer rounded-xl border border-brand-secondary/35 px-3 py-1.5 text-xs font-semibold text-ui-accent transition hover:bg-brand-secondary/15 disabled:opacity-60"
                              >
                                Delete
                              </button>
                            )}
                          </div>
                        </div>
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
                    className="cursor-pointer rounded-xl border border-ui-border bg-ui-surface px-3.5 py-1.5 text-xs font-semibold text-ui-text disabled:opacity-50"
                  >
                    Previous
                  </button>
                  <span className="text-xs text-ui-muted tabular-nums">
                    Page {userPage} of {userTotalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => setUserPage((p) => Math.min(userTotalPages, p + 1))}
                    disabled={userPage === userTotalPages}
                    className="cursor-pointer rounded-xl border border-ui-border bg-ui-surface px-3.5 py-1.5 text-xs font-semibold text-ui-text disabled:opacity-50"
                  >
                    Next
                  </button>
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      <ConfirmDialog
        open={Boolean(pendingConfirm)}
        title={pendingConfirm?.title ?? ""}
        description={pendingConfirm?.description ?? ""}
        confirmLabel={pendingConfirm?.confirmLabel ?? "Confirm"}
        tone={pendingConfirm?.tone ?? "primary"}
        loading={confirmBusy}
        onConfirm={() => void runConfirmedAction()}
        onCancel={() => setPendingConfirm(null)}
      />
    </div>
  );
}
