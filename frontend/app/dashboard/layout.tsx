"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import AuthGuard from "../components/AuthGuard";

const tabs = [
  { href: "/dashboard/monologue", label: "Monologue" },
  { href: "/dashboard/accent", label: "Accent Training" },
];

export default function DashboardLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();

  return (
    <AuthGuard>
      <div className="w-full flex-1 bg-ui-page transition-colors">
        <main className="page-container">
          <div className="space-y-8">
            <nav aria-label="Dashboard sections" className="flex justify-center">
              <div className="inline-flex flex-wrap justify-center gap-1 rounded-full border border-ui-border bg-ui-surface p-1.5 shadow-sm">
                {tabs.map((tab) => {
                  const isActive =
                    pathname === tab.href || pathname?.startsWith(`${tab.href}/`);
                  return (
                    <Link
                      key={tab.href}
                      href={tab.href}
                      aria-current={isActive ? "page" : undefined}
                      className={`rounded-full px-4 py-2 text-sm font-semibold transition-colors ${
                        isActive
                          ? "bg-brand-sage/15 text-ui-sage shadow-xs"
                          : "text-ui-muted hover:bg-brand-sage/10 hover:text-ui-sage"
                      }`}
                    >
                      {tab.label}
                    </Link>
                  );
                })}
              </div>
            </nav>

            {children}
          </div>
        </main>
      </div>
    </AuthGuard>
  );
}
