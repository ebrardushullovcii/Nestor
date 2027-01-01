/** A compact window glyph: distinct from the globe used for pages and tabs. */
export function BrowserGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      className="browser-glyph"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.5" />
      <path d="M1.75 6.25h12.5" />
      <circle cx="4.4" cy="4.5" r="0.55" fill="currentColor" stroke="none" />
      <circle cx="6.4" cy="4.5" r="0.55" fill="currentColor" stroke="none" />
    </svg>
  );
}
