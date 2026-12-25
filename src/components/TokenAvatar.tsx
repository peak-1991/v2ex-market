"use client";

import { useState } from "react";

export function TokenAvatar({
  src,
  symbol,
  size = 52,
}: {
  src: string | null;
  symbol: string;
  size?: number;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = Boolean(src && failedSrc !== src);
  const letter = (symbol.trim().charAt(0) || "V").toUpperCase();

  return (
    <span
      className="token-avatar"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {showImage && src ? (
        <img
          src={src}
          alt=""
          width={size}
          height={size}
          referrerPolicy="no-referrer"
          loading="eager"
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <span className="token-avatar-fallback">{letter}</span>
      )}
    </span>
  );
}
