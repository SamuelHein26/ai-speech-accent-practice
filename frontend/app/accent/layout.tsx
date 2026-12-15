import type { ReactNode } from "react";
import AuthGuard from "../components/AuthGuard";
import PracticeModeSwitcher from "../components/PracticeModeSwitcher";

export default function AccentLayout({ children }: { children: ReactNode }) {
  return (
    <AuthGuard verifyOnEntry>
      <PracticeModeSwitcher />
      {children}
    </AuthGuard>
  );
}
