import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthManagedUsageResult } from '@moonshot-ai/kimi-code-oauth';

import type { KimiErrorPayload } from '#/_base/errors/serialize';
import { TurnEnded } from '#/agent/loop/turnOps';
import { TurnStarted } from '#/agent/loop/turnEvents';
import { IOAuthService } from '#/app/auth/auth';
import { IEventBus } from '#/app/event/eventBus';
import { IFlagService } from '#/app/flag/flag';
import { QUOTA_AUTO_CONTINUE_FLAG_ID } from '#/features/quotaAutoContinue/flag';
import { QuotaAutoContinueScheduled } from '#/features/quotaAutoContinue/quotaAutoContinueEvents';
import { IAgentQuotaAutoContinueService } from '#/features/quotaAutoContinue/quotaAutoContinueService';

import { appService, createTestAgent, type TestAgentContext } from '../../harness';
import { stubOAuthService } from '../../stubs';

const RESET_OFFSET_MS = 30 * 60_000;
const GRACE_MS = 60_000;

function okUsage(resetAtMs: number): AuthManagedUsageResult {
  return {
    kind: 'ok',
    quota: {
      usages: {
        limit5h: { usedRatio: 1, resetAt: new Date(resetAtMs).toISOString() },
      },
      extraUsage: null,
    },
  };
}

function quotaPayload(): KimiErrorPayload {
  return {
    code: 'provider.api_error' as KimiErrorPayload['code'],
    message: 'quota exhausted',
    name: 'APIProviderQuotaExhaustedError',
    retryable: false,
  };
}

async function settle(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
}

describe('quota auto-continue agent wiring', () => {
  let ctx: TestAgentContext | undefined;

  afterEach(async () => {
    if (ctx === undefined) return;
    try {
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  it('arms a continuation for a quota failure and clears it when a turn starts', async () => {
    const resetAt = Date.now() + RESET_OFFSET_MS;
    const getManagedUsage = vi.fn(async () => okUsage(resetAt));
    ctx = createTestAgent(
      appService(IOAuthService, {
        ...stubOAuthService(),
        getManagedUsage,
      } as unknown as IOAuthService),
    );
    const service = ctx.get(IAgentQuotaAutoContinueService);
    const eventBus = ctx.get(IEventBus);
    const flags = ctx.get(IFlagService);
    const scheduled: QuotaAutoContinueScheduled[] = [];
    eventBus.subscribe(QuotaAutoContinueScheduled, (event) => scheduled.push(event));

    eventBus.publish(
      new TurnEnded({ agentId: 'main', turnId: 1, reason: 'failed', error: quotaPayload() }),
    );
    await settle();
    expect(service.hasPending()).toBe(false);
    expect(getManagedUsage).not.toHaveBeenCalled();

    flags.setConfigOverrides({ [QUOTA_AUTO_CONTINUE_FLAG_ID]: true });
    eventBus.publish(
      new TurnEnded({ agentId: 'main', turnId: 2, reason: 'failed', error: quotaPayload() }),
    );
    await settle();
    expect(getManagedUsage).toHaveBeenCalledTimes(1);
    expect(service.hasPending()).toBe(true);
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]).toMatchObject({
      agentId: 'main',
      resetAt,
      firesAt: resetAt + GRACE_MS,
    });

    eventBus.publish(new TurnStarted({ agentId: 'main', turnId: 3, origin: { kind: 'user' } }));
    expect(service.hasPending()).toBe(false);

    eventBus.publish(
      new TurnEnded({ agentId: 'main', turnId: 4, reason: 'failed', error: quotaPayload() }),
    );
    await settle();
    expect(service.hasPending()).toBe(true);
  });
});
