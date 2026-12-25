export function BrandMark({ size = 36 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role="img"
      aria-label="V2EX 行情"
      className="brand-mark"
    >
      <defs>
        <linearGradient id="brand-mark-gradient" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#9945FF" />
          <stop offset="1" stopColor="#14F195" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="16" fill="url(#brand-mark-gradient)" />
      <g fill="#0b0c10">
        <path d="M21 17.5h25.5l-5 6.5H16z" />
        <path d="M48 29.5H22.5l5 7H43z" />
        <path d="M21 41h25.5l-5 6.5H16z" />
      </g>
    </svg>
  );
}

export function SolanaMark({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      aria-hidden="true"
      focusable="false"
      className="solana-mark"
    >
      <defs>
        <linearGradient id="solana-mark-gradient" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#9945FF" />
          <stop offset="1" stopColor="#14F195" />
        </linearGradient>
      </defs>
      <rect width="28" height="28" rx="8" fill="var(--surface-2)" />
      <g fill="url(#solana-mark-gradient)">
        <path d="M7.2 9.6c0-.5.4-.9.9-.9h11.2c.5 0 .8.6.4 1l-1.8 1.8c-.2.2-.4.3-.6.3H6.8c-.5 0-.8-.6-.4-1l.8-1.2Z" />
        <path d="M20.8 12.8c.5 0 .8.6.4 1l-1.8 1.8c-.2.2-.4.3-.6.3H7.6c-.5 0-.8-.6-.4-1l1.8-1.8c.2-.2.4-.3.6-.3h11.2Z" />
        <path d="M7.2 18.5c0-.5.4-.9.9-.9h11.2c.5 0 .8.6.4 1l-1.8 1.8c-.2.2-.4.3-.6.3H6.8c-.5 0-.8-.6-.4-1l.8-1.2Z" />
      </g>
    </svg>
  );
}
