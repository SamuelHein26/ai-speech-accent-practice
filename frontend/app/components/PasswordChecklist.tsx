"use client";

export type PasswordRuleStatus = {
  minLength: boolean;
  hasUpper: boolean;
  hasNumber: boolean;
  hasSpecial: boolean;
  withinMaxBytes: boolean;
  noNullByte: boolean;
  allMet: boolean;
};

export function checkPasswordRules(password: string): PasswordRuleStatus {
  const minLength = Array.from(password).length >= 12 && Boolean(password.trim());
  const hasUpper = /[A-Z]/.test(password);
  const hasNumber = /[0-9]/.test(password);
  const hasSpecial = /[^A-Za-z0-9\s]/.test(password);
  const withinMaxBytes = new TextEncoder().encode(password).length <= 72;
  const noNullByte = !password.includes("\0");
  return {
    minLength,
    hasUpper,
    hasNumber,
    hasSpecial,
    withinMaxBytes,
    noNullByte,
    allMet: minLength && hasUpper && hasNumber && hasSpecial && withinMaxBytes && noNullByte,
  };
}

export default function PasswordChecklist({ password }: { password: string }) {
  const rules = checkPasswordRules(password);
  const items = [
    { key: "len", met: rules.minLength, label: "At least 12 characters" },
    { key: "upper", met: rules.hasUpper, label: "At least one uppercase letter (A–Z)" },
    { key: "num", met: rules.hasNumber, label: "At least one number (0–9)" },
    { key: "spec", met: rules.hasSpecial, label: "At least one special character (!@#$…)" },
  ];

  return (
    <div className="mt-2 rounded-xl border border-ui-border bg-ui-surface-muted/50 px-3.5 py-2.5">
      <ul className="space-y-1.5 text-xs" aria-label="Password requirements">
        {items.map((item) => (
          <li
            key={item.key}
            className={`flex items-center gap-2 transition-colors ${
              item.met ? "text-ui-sage font-medium" : "text-ui-muted"
            }`}
          >
            <span
              aria-hidden="true"
              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] ${
                item.met
                  ? "bg-brand-sage/20 text-ui-sage"
                  : "border border-ui-border-strong text-transparent"
              }`}
            >
              ✓
            </span>
            <span>{item.label}</span>
          </li>
        ))}
        {!rules.withinMaxBytes && (
          <li className="text-xs font-medium text-ui-accent">
            Password must be 72 bytes or fewer.
          </li>
        )}
        {!rules.noNullByte && (
          <li className="text-xs font-medium text-ui-accent">
            Password contains an unsupported character.
          </li>
        )}
      </ul>
    </div>
  );
}
