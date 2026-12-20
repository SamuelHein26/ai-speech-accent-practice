"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export default function Footer() {
  const pathname = usePathname();
  if (pathname?.startsWith("/admin")) {
    return null;
  }

  return (
    <footer className="w-full bg-ui-surface py-4">
      <div className="mx-auto px-4 sm:px-6 lg:px-8 flex flex-col md:flex-row items-center justify-between gap-4 text-center md:text-left">
        <div className="flex space-x-6 text-ui-text text-xs font-medium">
          <Link href="/about" className="hover:text-ui-sage transition">
            About
          </Link>
          <Link href="/privacy" className="hover:text-ui-sage transition">
            Privacy Policy
          </Link>
          <Link href="/terms" className="hover:text-ui-sage transition">
            Terms of Service
          </Link>
        </div>

        <p className="text-xs text-ui-muted">
          © {new Date().getFullYear()} ComfTalk — AI Speech & Shadowing Practice. All rights reserved.
        </p>
      </div>
    </footer>
  );
}
