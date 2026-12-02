import { describe, expect, it } from 'vitest';

import {
  CompactionCancelled,
  PromptCompleted,
  QuotaAutoContinueScheduled,
} from '@moonshot-ai/agent-core-v2';

import { translateDomainEvent } from '#/v2/event-mapper';

describe('translateDomainEvent', () => {
  it('stamps forwarded domain events with the session and agent ids', () => {
    const translated = translateDomainEvent(
      new CompactionCancelled({ agentId: 'main' }),
      'session-1',
      'main',
    );

    expect(translated).toMatchObject({
      type: 'compaction.cancelled',
      sessionId: 'session-1',
      agentId: 'main',
    });
  });

  it('keeps the blocked and failed prompt completions in the v1 stream', () => {
    const translated = translateDomainEvent(
      new PromptCompleted({
        agentId: 'main',
        promptId: 'prompt-1',
        finishedAt: '2026-01-01T00:00:00.000Z',
        reason: 'failed',
      }),
      'session-1',
      'main',
    );

    expect(translated).toMatchObject({ type: 'prompt.completed', reason: 'failed' });
  });

  it('drops the quota auto-continue scheduled domain event from the v1 stream', () => {
    const translated = translateDomainEvent(
      new QuotaAutoContinueScheduled({
        agentId: 'main',
        resetAt: 1_800_000_000_000,
        firesAt: 1_800_000_060_000,
      }),
      'session-1',
      'main',
    );

    expect(translated).toBeUndefined();
  });
});
