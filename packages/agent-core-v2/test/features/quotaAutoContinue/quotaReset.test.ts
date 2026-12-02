import { describe, expect, it } from 'vitest';
import type { AuthManagedUsageResult, ManagedQuotaUsages } from '@moonshot-ai/kimi-code-oauth';

import { selectQuotaResetAt } from '#/features/quotaAutoContinue/quotaReset';

const NOW = 1_800_000_000_000;

function iso(offsetMs: number): string {
  return new Date(NOW + offsetMs).toISOString();
}

function okUsage(usages: ManagedQuotaUsages): AuthManagedUsageResult {
  return { kind: 'ok', quota: { usages, extraUsage: null } };
}

describe('selectQuotaResetAt', () => {
  it('skips exhausted windows without a usable reset time', () => {
    const usage = okUsage({
      limit5h: { usedRatio: 1, resetAt: 'not-a-date' },
      limit7d: { usedRatio: 2, resetAt: iso(60_000) },
    });
    expect(selectQuotaResetAt(usage, NOW)).toBe(NOW + 60_000);
  });

  it('prefers the earliest reset among exhausted windows', () => {
    const usage = okUsage({
      limit5h: { usedRatio: 1.2, resetAt: iso(3_600_000) },
      limit7d: { usedRatio: 1, resetAt: iso(600_000) },
    });
    expect(selectQuotaResetAt(usage, NOW)).toBe(NOW + 600_000);
  });

  it('prefers an exhausted window over an earlier non-exhausted one', () => {
    const usage = okUsage({
      limit5h: { usedRatio: 0.4, resetAt: iso(120_000) },
      limit7d: { usedRatio: 1, resetAt: iso(900_000) },
    });
    expect(selectQuotaResetAt(usage, NOW)).toBe(NOW + 900_000);
  });

  it('falls back to the 5h window reset when no window is exhausted', () => {
    const usage = okUsage({
      limit5h: { usedRatio: 0.8, resetAt: iso(300_000) },
      limit7d: { usedRatio: 0.2, resetAt: iso(600_000) },
    });
    expect(selectQuotaResetAt(usage, NOW)).toBe(NOW + 300_000);
  });

  it('ignores reset times that are already in the past', () => {
    const usage = okUsage({
      limit5h: { usedRatio: 1, resetAt: iso(-1) },
      limit7d: { usedRatio: 1, resetAt: iso(-60_000) },
    });
    expect(selectQuotaResetAt(usage, NOW)).toBeUndefined();
  });

  it('returns undefined when the fallback window has no reset time', () => {
    const usage = okUsage({
      limit7d: { usedRatio: 0.3 },
      monthTotal: { usedRatio: 0.1, resetAt: iso(120_000) },
    });
    expect(selectQuotaResetAt(usage, NOW)).toBeUndefined();
  });

  it('returns undefined when the exhausted fallback window reset is missing', () => {
    const usage = okUsage({ limit5h: { usedRatio: 1 } });
    expect(selectQuotaResetAt(usage, NOW)).toBeUndefined();
  });

  it('returns undefined for a failed usage lookup', () => {
    expect(selectQuotaResetAt({ kind: 'error', message: 'usage unavailable' }, NOW)).toBeUndefined();
  });
});
