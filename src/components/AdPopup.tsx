"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AD_POPUP_STORAGE_KEY,
  shouldShowAdPopup,
} from "@/lib/ad-popup";

const AD_IMAGE_URL = "https://i.v2ex.co/5XdvZSum.png";
const AD_LINK_URL = "https://oon.nz/r/NRZ";

function persistAdMute() {
  try {
    localStorage.setItem(AD_POPUP_STORAGE_KEY, String(Date.now()));
  } catch {
    // Ignore: without storage the popup simply shows on the next visit.
  }
}

export function AdPopup() {
  const [open, setOpen] = useState(false);
  const checkedRef = useRef(false);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // Guard against React StrictMode running this effect twice in development.
    if (checkedRef.current) return;
    checkedRef.current = true;

    let stored: string | null = null;
    try {
      stored = localStorage.getItem(AD_POPUP_STORAGE_KEY);
    } catch {
      // Storage may be unavailable in private mode; still show the popup.
    }
    if (!shouldShowAdPopup(stored)) return;

    setOpen(true);
  }, []);

  const dismiss = useCallback(() => {
    setOpen(false);
  }, []);

  const muteForMonth = useCallback(() => {
    persistAdMute();
    setOpen(false);
  }, []);

  useEffect(() => {
    if (!open) return;

    closeButtonRef.current?.focus();

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") dismiss();
    }
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, dismiss]);

  if (!open) return null;

  return (
    <div
      className="ad-popup-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
    >
      <div className="ad-popup-card" role="dialog" aria-modal="true" aria-label="广告">
        <span className="ad-popup-tag">广告</span>
        <button
          ref={closeButtonRef}
          type="button"
          className="ad-popup-close"
          onClick={dismiss}
          aria-label="关闭广告"
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
        <a
          className="ad-popup-link"
          href={AD_LINK_URL}
          target="_blank"
          rel="noopener noreferrer sponsored"
          onClick={() => window.setTimeout(dismiss, 0)}
        >
          <img
            className="ad-popup-image"
            src={AD_IMAGE_URL}
            alt="广告"
            width={1086}
            height={1448}
            decoding="async"
            fetchPriority="high"
          />
        </a>
        <div className="ad-popup-actions">
          <button type="button" className="ad-popup-action" onClick={dismiss}>
            关闭
          </button>
          <button
            type="button"
            className="ad-popup-action ad-popup-action-muted"
            onClick={muteForMonth}
          >
            30 天内不展示
          </button>
        </div>
      </div>
    </div>
  );
}
