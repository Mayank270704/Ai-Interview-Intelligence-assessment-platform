import type { ClaimVerificationStatus } from "@/services/api/types";

import Icon, { type IconName } from "./Icon";

/*
 * Status is never colour alone. The three status inks are hard to tell apart
 * with red-green colour blindness (measured: red vs amber collapse under
 * deuteranopia), so every tag carries its own icon shape and a word, and the
 * word is required by the type.
 */

export type StatusTone = "supported" | "uncertain" | "unsupported" | "info" | "neutral";

const TONE_ICON: Record<StatusTone, IconName | null> = {
  supported: "status-supported",
  uncertain: "status-uncertain",
  unsupported: "status-unsupported",
  info: "info",
  neutral: null,
};

const TONE_CLASS: Record<StatusTone, string> = {
  supported: "status-tag--verified",
  uncertain: "status-tag--unclear",
  unsupported: "status-tag--unsupported",
  info: "status-tag--info",
  neutral: "",
};

interface StatusTagProps {
  tone: StatusTone;
  /** The visible word. Required: colour and icon alone never carry status. */
  children: string;
}

export function StatusTag({ tone, children }: StatusTagProps) {
  const icon = TONE_ICON[tone];
  return (
    <span className={["status-tag", TONE_CLASS[tone]].filter(Boolean).join(" ")}>
      {icon && <Icon name={icon} size={14} />}
      {children}
    </span>
  );
}

/** The backend's claim vocabulary, in the words the interface uses. */
export const CLAIM_STATUS: Record<ClaimVerificationStatus, { tone: StatusTone; label: string }> = {
  supported: { tone: "supported", label: "Supported" },
  uncertain: { tone: "uncertain", label: "Uncertain" },
  unsupported: { tone: "unsupported", label: "Unsupported" },
};

/** A plain label such as a skill or keyword: no status, no icon. */
export function TokenList({ items, label }: { items: readonly string[]; label: string }) {
  if (items.length === 0) {
    return null;
  }
  return (
    <ul className="token-list" aria-label={label}>
      {items.map((item) => (
        <li key={item} className="token">
          {item}
        </li>
      ))}
    </ul>
  );
}
