import { describe, expect, it } from "vitest";
import { AD_POPUP_MUTE_MS, shouldShowAdPopup } from "./ad-popup";

const NOW = Date.UTC(2026, 11, 30, 12, 0, 0);
const DAY_MS = 24 * 60 * 60 * 1000;

describe("shouldShowAdPopup", () => {
  it("shows when no mute timestamp is stored", () => {
    expect(shouldShowAdPopup(null, NOW)).toBe(true);
    expect(shouldShowAdPopup("", NOW)).toBe(true);
  });

  it("shows when the stored value is invalid", () => {
    expect(shouldShowAdPopup("not-a-number", NOW)).toBe(true);
  });

  it("hides within thirty days of opting out", () => {
    expect(shouldShowAdPopup(String(NOW - 6 * DAY_MS), NOW)).toBe(false);
    expect(shouldShowAdPopup(String(NOW - 29 * DAY_MS), NOW)).toBe(false);
    expect(shouldShowAdPopup(String(NOW - (AD_POPUP_MUTE_MS - 1)), NOW)).toBe(false);
  });

  it("shows again once thirty days have elapsed", () => {
    expect(shouldShowAdPopup(String(NOW - AD_POPUP_MUTE_MS), NOW)).toBe(true);
    expect(shouldShowAdPopup(String(NOW - 31 * DAY_MS), NOW)).toBe(true);
  });

  it("hides when the stored timestamp is in the future", () => {
    expect(shouldShowAdPopup(String(NOW + 60_000), NOW)).toBe(false);
  });
});
