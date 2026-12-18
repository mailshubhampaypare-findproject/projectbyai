export const INFLUENCER_DISCOUNT_PERCENT = 10;
export const OWNED_PROJECT_COMMISSION_RATE = 70;
export const CONTRIBUTOR_PROJECT_COMMISSION_RATE = 15;
export const REFERRAL_STORAGE_KEY = "projectbyai_referral_attribution";
export const REFERRAL_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export interface StoredReferralAttribution {
  code: string;
  capturedAt: number;
  expiresAt: number;
}

export function normalizeReferralCode(raw: string): string {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

export function saveReferralAttribution(rawCode: string): StoredReferralAttribution | null {
  if (typeof window === "undefined") return null;
  const code = normalizeReferralCode(rawCode);
  if (code.length < 3 || code.length > 24) return null;
  const now = Date.now();
  const payload: StoredReferralAttribution = {
    code,
    capturedAt: now,
    expiresAt: now + REFERRAL_TTL_MS,
  };
  try {
    window.localStorage.setItem(REFERRAL_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors in restricted browsing modes
  }
  return payload;
}

export function getStoredReferralAttribution(): StoredReferralAttribution | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(REFERRAL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredReferralAttribution;
    if (!parsed?.code || !parsed?.expiresAt || Date.now() > parsed.expiresAt) {
      window.localStorage.removeItem(REFERRAL_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function computeDiscountedPrice(
  originalPrice: number,
  discountType?: string | null,
  discountValue?: number | string | null,
): { finalPrice: number; discountAmount: number } {
  const safeOriginal = Math.max(0, Number(originalPrice) || 0);
  if (!discountType || discountValue === null || discountValue === undefined) {
    return { finalPrice: safeOriginal, discountAmount: 0 };
  }
  const numericVal = Math.max(0, Number(discountValue) || 0);
  const rawDiscount =
    discountType === "percentage"
      ? Math.round(safeOriginal * (numericVal / 100))
      : Math.round(numericVal);
  const finalPrice = Math.max(0, Math.round(safeOriginal - rawDiscount));
  return {
    finalPrice,
    discountAmount: Math.max(0, safeOriginal - finalPrice),
  };
}

export function computeInfluencerCommission(
  netPaidAmount: number,
  isContributorProject: boolean,
): { rate: number; commissionAmount: number } {
  const rate = isContributorProject
    ? CONTRIBUTOR_PROJECT_COMMISSION_RATE
    : OWNED_PROJECT_COMMISSION_RATE;
  const safeNet = Math.max(0, Number(netPaidAmount) || 0);
  return {
    rate,
    commissionAmount: Math.round((safeNet * rate) / 100),
  };
}
