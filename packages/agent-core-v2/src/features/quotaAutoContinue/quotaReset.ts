import type {
  AuthManagedUsageResult,
  ManagedQuotaEntry,
  ManagedQuotaUsages,
} from '@moonshot-ai/kimi-code-oauth';

const QUOTA_WINDOW_KEYS = ['limit5h', 'limit7d', 'monthTotal', 'monthCode'] as const;

export const QUOTA_EXHAUSTED_USED_RATIO = 1;

export function selectQuotaResetAt(
  usage: AuthManagedUsageResult,
  nowMs: number,
): number | undefined {
  if (usage.kind !== 'ok') return undefined;
  return selectResetAtFromUsages(usage.quota.usages, nowMs);
}

function selectResetAtFromUsages(usages: ManagedQuotaUsages, nowMs: number): number | undefined {
  let exhaustedEarliest: number | undefined;
  for (const key of QUOTA_WINDOW_KEYS) {
    const entry = usages[key];
    if (entry === undefined) continue;
    const resetAt = parseResetAt(entry, nowMs);
    if (resetAt === undefined) continue;
    if (entry.usedRatio < QUOTA_EXHAUSTED_USED_RATIO) continue;
    if (exhaustedEarliest === undefined || resetAt < exhaustedEarliest) exhaustedEarliest = resetAt;
  }
  if (exhaustedEarliest !== undefined) return exhaustedEarliest;
  const limit5h = usages.limit5h;
  return limit5h === undefined ? undefined : parseResetAt(limit5h, nowMs);
}

function parseResetAt(entry: ManagedQuotaEntry, nowMs: number): number | undefined {
  if (entry.resetAt === undefined) return undefined;
  const parsed = Date.parse(entry.resetAt);
  if (!Number.isFinite(parsed) || parsed <= nowMs) return undefined;
  return parsed;
}
