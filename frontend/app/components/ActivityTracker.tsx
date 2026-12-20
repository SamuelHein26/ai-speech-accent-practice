"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { API_BASE } from "../lib/api";

export default function ActivityTracker() {
  const pathname = usePathname();
  const lastTrackedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!pathname || pathname.startsWith("/admin")) return;
    if (lastTrackedRef.current === pathname) return;
    lastTrackedRef.current = pathname;

    const token = typeof window !== "undefined" ? localStorage.getItem("token") : null;
    void fetch(`${API_BASE}/activity/track`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ event_type: "page_view", path: pathname }),
      keepalive: true,
    }).catch(() => {});
  }, [pathname]);

  return null;
}
