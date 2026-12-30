export const AD_POPUP_STORAGE_KEY = "v2ex-ad-popup-state";
export const AD_POPUP_MUTE_MS = 30 * 24 * 60 * 60 * 1000;

export function shouldShowAdPopup(
  storedMutedAt: string | null,
  now: number = Date.now(),
): boolean {
  if (storedMutedAt == null || storedMutedAt.trim() === "") return true;

  const mutedAt = Number(storedMutedAt);
  if (!Number.isFinite(mutedAt)) return true;

  return now - mutedAt >= AD_POPUP_MUTE_MS;
}
