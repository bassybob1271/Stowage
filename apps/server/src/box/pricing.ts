/**
 * BazzyBox pricing. Money is kept in millicredits (mc) as integers:
 * 1 credit = $0.01 = 1,000 mc. Integer math avoids float drift in the wallet.
 *
 * The "balanced" price set (Nov 2026; see docs/BAZZYBOX.md and the plans-vs-B2 sheet):
 *   Pay as you go  $10 per TB-month (a penny a GB), metered daily past the free space, no period to renew
 *   Lite   $4.99 / 30 days for 1 TB
 *   Flex   $14.99 / 30 days for 3 TB   (Dropbox Professional, 3 TB: $19.99)
 *   Studio $79.99 / 30 days for 15 TB  (Dropbox Advanced, 3 seats, 15 TB: $90)
 * Extra storage on every monthly plan: $9.50 per TB-month, metered daily, so growth always
 * covers Backblaze B2 ($6.95/TB-month). Each plan pays for its own B2 storage until members
 * fill about 72–77% of it on average. Sends are free up to a monthly allowance, then 4 credits per GB.
 */

export const MC_PER_CREDIT = 1000;
export const DAY_MS = 86_400_000;
export const PERIOD_DAYS = 30;
export const TB = 1e12;
export const GB = 1e9;

export type PlanId = 'free' | 'payg' | 'lite' | 'flex' | 'studio';

export interface Plan {
  id: PlanId;
  label: string;
  /** Price per 30-day period, in credits. */
  priceCredits: number;
  includedBytes: number;
  /** Extra storage price per TB-month in credits; null = hard cap at includedBytes. */
  overageCreditsPerTbMonth: number | null;
  /** Free share-link (send) bytes per 30 days. */
  sendFreeBytes: number;
}

export function plans(freeGb = 10): Record<PlanId, Plan> {
  return {
    free: { id: 'free', label: 'Free', priceCredits: 0, includedBytes: freeGb * GB, overageCreditsPerTbMonth: null, sendFreeBytes: 2 * GB },
    payg: { id: 'payg', label: 'Pay as you go', priceCredits: 0, includedBytes: freeGb * GB, overageCreditsPerTbMonth: 1000, sendFreeBytes: 2 * GB },
    lite: { id: 'lite', label: 'BazzyBox Lite', priceCredits: 499, includedBytes: 1 * TB, overageCreditsPerTbMonth: 950, sendFreeBytes: 10 * GB },
    flex: { id: 'flex', label: 'BazzyBox Flex', priceCredits: 1499, includedBytes: 3 * TB, overageCreditsPerTbMonth: 950, sendFreeBytes: 50 * GB },
    studio: { id: 'studio', label: 'BazzyBox Studio', priceCredits: 7999, includedBytes: 15 * TB, overageCreditsPerTbMonth: 950, sendFreeBytes: 250 * GB },
  };
}

/** Sends past the free allowance: credits per GB. MASV charges $0.25/GB; this is $0.04. */
export const SEND_CREDITS_PER_GB = 4;

/** Credit packs sold through Stripe Checkout. Bigger packs carry a bonus. */
export const PACKS = {
  p10: { usdCents: 1000, credits: 1000 },
  p25: { usdCents: 2500, credits: 2600 },
  p50: { usdCents: 5000, credits: 5300 },
  p100: { usdCents: 10000, credits: 11000 },
} as const;
export type PackId = keyof typeof PACKS;

/** Uploads are allowed past the included space only while the wallet covers this many days of the extra. */
export const OVERAGE_RUNWAY_DAYS = 7;

/** Millicredits charged for one day of `overBytes` past the plan's included space. */
export function dailyOverageMc(plan: Plan, overBytes: number): number {
  if (overBytes <= 0 || plan.overageCreditsPerTbMonth === null) return 0;
  return Math.ceil((overBytes / TB) * plan.overageCreditsPerTbMonth * MC_PER_CREDIT / PERIOD_DAYS);
}

/** What a plan costs for 30 days with `bytes` stored, in millicredits; null if they don't fit. */
export function monthlyMc(plan: Plan, bytes: number): number | null {
  if (bytes > plan.includedBytes && plan.overageCreditsPerTbMonth === null) return null;
  return plan.priceCredits * MC_PER_CREDIT + dailyOverageMc(plan, bytes - plan.includedBytes) * PERIOD_DAYS;
}

/** Only worth mentioning a switch from $1 a month up. */
export const SUGGEST_FROM_MC = 100 * MC_PER_CREDIT;

/** The paid plan that would cost least for what's stored now, if it beats the current one by $1 a month or more. */
export function cheaperPlan(all: Record<PlanId, Plan>, current: Plan, bytes: number): { id: PlanId; label: string; saveCredits: number } | null {
  const now = monthlyMc(current, bytes);
  if (current.id === 'free' || now === null) return null;
  let best: { p: Plan; mc: number } | null = null;
  for (const p of Object.values(all)) {
    const mc = p.id === 'free' ? null : monthlyMc(p, bytes);
    if (mc !== null && (!best || mc < best.mc)) best = { p, mc };
  }
  if (!best || best.p.id === current.id || now - best.mc < SUGGEST_FROM_MC) return null;
  return { id: best.p.id, label: best.p.label, saveCredits: Math.round((now - best.mc) / MC_PER_CREDIT) };
}

/** Largest total stored size an upload may reach, given the plan and wallet. */
export function allowedBytes(plan: Plan, walletMc: number): number {
  if (plan.overageCreditsPerTbMonth === null || walletMc <= 0) return plan.includedBytes;
  const mcPerTbDay = (plan.overageCreditsPerTbMonth * MC_PER_CREDIT) / PERIOD_DAYS;
  const extraTb = walletMc / (mcPerTbDay * OVERAGE_RUNWAY_DAYS);
  return plan.includedBytes + Math.floor(extraTb * TB);
}

/** Unused part of a paid period, returned to the wallet on downgrade or cancel. */
export function proratedRefundMc(plan: Plan, periodStart: number, periodEnd: number, now: number): number {
  if (plan.priceCredits <= 0 || now >= periodEnd) return 0;
  const total = periodEnd - periodStart;
  if (total <= 0) return 0;
  const left = Math.min(total, periodEnd - Math.max(now, periodStart));
  return Math.floor((plan.priceCredits * MC_PER_CREDIT * left) / total);
}

/** Millicredits for `bytes` of sends, given bytes already sent this period. */
export function sendChargeMc(plan: Plan, sentBefore: number, bytes: number): number {
  const freeLeft = Math.max(0, plan.sendFreeBytes - sentBefore);
  const billable = Math.max(0, bytes - freeLeft);
  return Math.ceil((billable / GB) * SEND_CREDITS_PER_GB * MC_PER_CREDIT);
}

export const credits = (mc: number) => mc / MC_PER_CREDIT;
