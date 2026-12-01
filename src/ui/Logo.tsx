/** MediaGrab mark: viewfinder corners, a download arrow and the category track stripe. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 128 128" className={className} aria-hidden focusable="false">
      <defs>
        <clipPath id="mg-logo-stripe">
          <rect x="26" y="98" width="76" height="9" rx="4.5" />
        </clipPath>
      </defs>
      <rect x="4" y="4" width="120" height="120" rx="30" fill="#1c2026" />
      <g fill="none" stroke="#f4f6f8" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M27 44V36a9 9 0 0 1 9-9h8" />
        <path d="M84 27h8a9 9 0 0 1 9 9v8" />
        <path d="M64 38v40" />
        <path d="M47 63l17 17 17-17" />
      </g>
      <g clipPath="url(#mg-logo-stripe)">
        <rect x="26" y="98" width="16" height="9" fill="#3b6fe0" />
        <rect x="42" y="98" width="15" height="9" fill="#1e9e6a" />
        <rect x="57" y="98" width="15" height="9" fill="#c98400" />
        <rect x="72" y="98" width="15" height="9" fill="#8b5cf6" />
        <rect x="87" y="98" width="15" height="9" fill="#0e9aa7" />
      </g>
    </svg>
  );
}
