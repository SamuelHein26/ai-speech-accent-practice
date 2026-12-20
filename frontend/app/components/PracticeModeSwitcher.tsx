"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const modes = [
  { href: "/monologue", label: "Monologue Mode" },
  { href: "/shadowing", label: "Shadowing Mode" },
];

export default function PracticeModeSwitcher() {
  const pathname = usePathname();

  return (
    <div className="w-full bg-ui-page transition-colors">
      <nav
        aria-label="Practice modes"
        className="mx-auto flex w-full max-w-6xl justify-center px-4 pt-6 sm:px-6 sm:pt-8 lg:px-8"
      >
        <div className="inline-flex flex-wrap justify-center gap-1.5 rounded-full border border-brand-secondary bg-brand-secondary p-1.5 shadow-sm">
          {modes.map((mode) => {
            const isActive =
              pathname === mode.href || pathname?.startsWith(`${mode.href}/`);
            return (
              <Link
                key={mode.href}
                href={mode.href}
                aria-current={isActive ? "page" : undefined}
                className={`rounded-full px-4 py-2 text-sm font-semibold transition-colors ${
                  isActive
                    ? "bg-ui-surface text-ui-text shadow-xs"
                    : "text-ui-on-brand hover:bg-brand-sage hover:text-brand-on-sage"
                }`}
              >
                {mode.label}
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
