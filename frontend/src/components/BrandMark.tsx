/**
 * The product mark: a sheet of transcript lines with one line highlighted --
 * the marked transcript, drawn at 24px. Kept in sync with src/app/icon.svg.
 * Decorative: it always sits beside the wordmark.
 */
export default function BrandMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <rect width="24" height="24" rx="5" fill="#1b2436" />
      <rect x="5" y="6" width="14" height="2" rx="1" fill="#ffffff" />
      <rect x="4" y="10" width="13" height="4" rx="1" fill="#f7d774" />
      <rect x="5" y="11" width="10" height="2" rx="1" fill="#1b2436" />
      <rect x="5" y="16" width="11" height="2" rx="1" fill="#ffffff" />
    </svg>
  );
}
