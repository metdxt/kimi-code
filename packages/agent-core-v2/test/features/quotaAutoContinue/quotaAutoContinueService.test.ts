import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthManagedUsageResult } from '@moonshot-ai/kimi-code-oauth';
import type { Message } from '@moonshot-ai/core/llm/message';

import type { KimiErrorPayload } from '#/_base/errors/serialize';
import type { IDisposable } from '#/_base/di/lifecycle';
import type { ILogService } from '#/_base/log/log';
import type { IAgentLoopService, LoopSnapshot } from '#/agent/loop/loop';
import type { IEventDispatcher } from '#/state/eventDispatcher';
import { TurnEnded } from '#/agent/loop/turnOps';
import { TurnStarted } from '#/agent/loop/turnEvents';
import type { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { IOAuthService } from '#/app/auth/auth';
import type { IEventBus } from '#/app/event/eventBus';
import type { IFlagService } from '#/app/flag/flag';
import { wrapSystemReminder } from '#/features/reminder/systemReminder';
import { QUOTA_AUTO_CONTINUE_FLAG_ID } from '#/features/quotaAutoContinue/flag';
import { QuotaAutoContinueScheduled } from '#/features/quotaAutoContinue/quotaAutoContinueEvents';
import {
  QUOTA_RESET_CONTINUE_REMINDER,
  QuotaAutoContinueService,
} from '#/features/quotaAutoContinue/quotaAutoContinueService';

const NOW = 1_800_000_000_000;
const RESET_OFFSET_MS = 10 * 60_000;
const GRACE_MS = 60_000;
const FIRE_OFFSET_MS = RESET_OFFSET_MS + GRACE_MS;
const CHUNK_MS = 30 * 60_000;

type EventHandler = (event: unknown) => void;

class FakeEventBus {
  private readonly handlers = new Map<unknown, EventHandler[]>();

  readonly subscribe = vi.fn((cls: unknown, handler: EventHandler): IDisposable => {
    const handlers = this.handlers.get(cls) ?? [];
    handlers.push(handler);
    this.handlers.set(cls, handlers);
    return { dispose: () => undefined };
  });

  emit(cls: unknown, event: unknown): void {
    for (const handler of this.handlers.get(cls) ?? []) handler(event);
  }
}

function idleSnapshot(): LoopSnapshot {
  return {
    state: 'idle',
    queue: [],
    notificationCount: 0,
    paused: false,
    hasPendingRequests: false,
  };
}

function createLoop() {
  const snapshot = idleSnapshot();
  const start = vi.fn(async (): Promise<void> => {});
  const continueTurn = vi.fn((_reminders?: readonly Message[]): void => {});
  const service = {
    start,
    snapshot: () => snapshot,
    continueTurn,
  } as unknown as IAgentLoopService;
  return {
    start,
    continueTurn,
    service,
    setSnapshot(patch: Partial<LoopSnapshot>): void {
      Object.assign(snapshot, patch);
    },
  };
}

function okUsage(resetOffsetMs: number, usedRatio = 1): AuthManagedUsageResult {
  return {
    kind: 'ok',
    quota: {
      usages: {
        limit5h: {
          usedRatio,
          resetAt: new Date(NOW + resetOffsetMs).toISOString(),
        },
      },
      extraUsage: null,
    },
  };
}

function quotaError(): KimiErrorPayload {
  return {
    code: 'provider.api_error' as KimiErrorPayload['code'],
    message: 'quota exhausted',
    name: 'APIProviderQuotaExhaustedError',
    retryable: false,
  };
}

function createFlags(enabled: boolean) {
  const state = { enabled };
  const service = {
    enabled: vi.fn((id: string): boolean => state.enabled && id === QUOTA_AUTO_CONTINUE_FLAG_ID),
  } as unknown as IFlagService;
  return { state, service };
}

function createAuth(getUsage: () => Promise<AuthManagedUsageResult>) {
  return { getManagedUsage: vi.fn(getUsage) };
}

function createDispatcher(
  dispatch: (event: QuotaAutoContinueScheduled) => Promise<void> = async () => {},
) {
  return { dispatch: vi.fn(dispatch) };
}

function createLogs(): ILogService {
  return {
    _serviceBrand: undefined,
    level: 'off',
    setLevel: vi.fn(),
    flush: vi.fn(async (): Promise<void> => {}),
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(),
  };
}

interface SetupOptions {
  readonly enabled?: boolean;
  readonly agentId?: string;
  readonly usage?: AuthManagedUsageResult;
  readonly getManagedUsage?: () => Promise<AuthManagedUsageResult>;
  readonly dispatch?: () => Promise<void>;
}

function setup(options: SetupOptions = {}) {
  const flags = createFlags(options.enabled ?? true);
  const eventBus = new FakeEventBus();
  const dispatcher = createDispatcher(options.dispatch);
  const loop = createLoop();
  const defaultUsage = options.usage ?? okUsage(RESET_OFFSET_MS);
  const auth = createAuth(options.getManagedUsage ?? (async () => defaultUsage));
  const service = new QuotaAutoContinueService(
    { agentId: options.agentId ?? 'main' } as unknown as IAgentScopeContext,
    eventBus as unknown as IEventBus,
    dispatcher as unknown as IEventDispatcher,
    flags.service,
    auth as unknown as IOAuthService,
    loop.service,
    createLogs(),
  );
  return { service, eventBus, dispatcher, loop, flags, auth };
}

function failTurn(
  eventBus: FakeEventBus,
  error: KimiErrorPayload | undefined = quotaError(),
  agentId = 'main',
): void {
  eventBus.emit(TurnEnded, new TurnEnded({ agentId, turnId: 1, reason: 'failed', error }));
}

async function settle(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
}

describe('QuotaAutoContinueService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('emits the scheduled event with the reset time and fire time when a wait is armed', async () => {
    const fake = setup();
    failTurn(fake.eventBus);
    await settle();

    expect(fake.dispatcher.dispatch).toHaveBeenCalledTimes(1);
    const [scheduled] = fake.dispatcher.dispatch.mock.calls[0]!;
    expect(scheduled).toBeInstanceOf(QuotaAutoContinueScheduled);
    expect(scheduled).toMatchObject({
      agentId: 'main',
      resetAt: NOW + RESET_OFFSET_MS,
      firesAt: NOW + FIRE_OFFSET_MS,
    });
  });

  it('keeps the wait armed when the scheduled event dispatch fails', async () => {
    const fake = setup({
      dispatch: async () => {
        throw new Error('dispatch failed');
      },
    });
    failTurn(fake.eventBus);
    await settle();
    expect(fake.service.hasPending()).toBe(true);

    await vi.advanceTimersByTimeAsync(FIRE_OFFSET_MS);
    expect(fake.loop.continueTurn).toHaveBeenCalledTimes(1);
  });

  it('continues the interrupted turn after the exhausted window resets', async () => {
    const fake = setup();
    failTurn(fake.eventBus);
    await settle();
    expect(fake.service.hasPending()).toBe(true);

    await vi.advanceTimersByTimeAsync(RESET_OFFSET_MS);
    expect(fake.loop.continueTurn).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(GRACE_MS);
    expect(fake.loop.start).toHaveBeenCalledTimes(1);
    expect(fake.loop.continueTurn).toHaveBeenCalledTimes(1);
    expect(fake.service.hasPending()).toBe(false);

    const [reminders] = fake.loop.continueTurn.mock.calls[0]!;
    const message = reminders![0]!;
    expect(message.role).toBe('user');
    expect(message.content).toEqual([
      { type: 'text', text: wrapSystemReminder(QUOTA_RESET_CONTINUE_REMINDER) },
    ]);
    expect(message.attributes?.origin).toEqual({ kind: 'injection', variant: 'turn_continue' });
  });

  it('detects quota exhaustion through the provider error code in the cause chain', async () => {
    const fake = setup();
    const payload: KimiErrorPayload = {
      code: 'provider.api_error' as KimiErrorPayload['code'],
      message: 'wrapped',
      retryable: false,
      cause: {
        code: 'provider.api_error' as KimiErrorPayload['code'],
        message: 'quota exhausted',
        retryable: false,
        details: { providerErrorCode: 'insufficient_quota' },
      },
    };
    failTurn(fake.eventBus, payload);
    await settle();
    expect(fake.service.hasPending()).toBe(true);
  });

  it('does nothing when the feature is disabled', async () => {
    const fake = setup({ enabled: false });
    failTurn(fake.eventBus);
    await settle();
    expect(fake.service.hasPending()).toBe(false);
    expect(fake.auth.getManagedUsage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(FIRE_OFFSET_MS);
    expect(fake.loop.continueTurn).not.toHaveBeenCalled();
  });

  it('aborts when the feature is disabled before the timer fires', async () => {
    const fake = setup();
    failTurn(fake.eventBus);
    await settle();
    expect(fake.service.hasPending()).toBe(true);

    fake.flags.state.enabled = false;
    await vi.advanceTimersByTimeAsync(FIRE_OFFSET_MS);
    expect(fake.loop.start).not.toHaveBeenCalled();
    expect(fake.loop.continueTurn).not.toHaveBeenCalled();
  });

  it('ignores failures that are not quota exhaustion', async () => {
    const fake = setup();
    failTurn(fake.eventBus, {
      code: 'provider.api_error' as KimiErrorPayload['code'],
      message: 'bad request',
      name: 'APIStatusError',
      retryable: false,
    });
    await settle();
    expect(fake.service.hasPending()).toBe(false);
    expect(fake.auth.getManagedUsage).not.toHaveBeenCalled();
  });

  it('ignores a failed usage lookup', async () => {
    const fake = setup({
      getManagedUsage: async () => ({ kind: 'error', message: 'usage unavailable' }),
    });
    failTurn(fake.eventBus);
    await settle();
    expect(fake.service.hasPending()).toBe(false);
  });

  it('ignores a usage lookup that throws', async () => {
    const fake = setup({
      getManagedUsage: async () => {
        throw new Error('network down');
      },
    });
    failTurn(fake.eventBus);
    await settle();
    expect(fake.service.hasPending()).toBe(false);
  });

  it('does not continue while the agent loop is busy', async () => {
    const fake = setup();
    failTurn(fake.eventBus);
    await settle();
    fake.loop.setSnapshot({ state: 'running' });
    await vi.advanceTimersByTimeAsync(FIRE_OFFSET_MS);
    expect(fake.loop.start).toHaveBeenCalledTimes(1);
    expect(fake.loop.continueTurn).not.toHaveBeenCalled();
    expect(fake.service.hasPending()).toBe(false);
  });

  it('does not re-arm for a reset time that did not advance', async () => {
    const fake = setup();
    failTurn(fake.eventBus);
    await settle();
    await vi.advanceTimersByTimeAsync(FIRE_OFFSET_MS);
    expect(fake.loop.continueTurn).toHaveBeenCalledTimes(1);

    failTurn(fake.eventBus);
    await settle();
    expect(fake.service.hasPending()).toBe(false);
    expect(fake.dispatcher.dispatch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(FIRE_OFFSET_MS);
    expect(fake.loop.continueTurn).toHaveBeenCalledTimes(1);
  });

  it('cancels the wait when a new turn starts', async () => {
    const fake = setup();
    failTurn(fake.eventBus);
    await settle();
    expect(fake.service.hasPending()).toBe(true);

    fake.eventBus.emit(TurnStarted, new TurnStarted({ agentId: 'main', turnId: 2, origin: { kind: 'user' } }));
    expect(fake.service.hasPending()).toBe(false);
    await vi.advanceTimersByTimeAsync(FIRE_OFFSET_MS);
    expect(fake.loop.continueTurn).not.toHaveBeenCalled();
  });

  it('cancels the wait on dispose', async () => {
    const fake = setup();
    failTurn(fake.eventBus);
    await settle();
    fake.service.dispose();
    expect(fake.service.hasPending()).toBe(false);
    await vi.advanceTimersByTimeAsync(FIRE_OFFSET_MS);
    expect(fake.loop.continueTurn).not.toHaveBeenCalled();
  });

  it('ignores turns of other agents', async () => {
    const fake = setup({ agentId: 'sub-1' });
    failTurn(fake.eventBus, quotaError(), 'main');
    await settle();
    expect(fake.service.hasPending()).toBe(false);
  });

  it('chains timer chunks for waits longer than the chunk size', async () => {
    const fake = setup({ usage: okUsage(45 * 60_000) });
    failTurn(fake.eventBus);
    await settle();

    await vi.advanceTimersByTimeAsync(CHUNK_MS);
    expect(fake.loop.continueTurn).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(16 * 60_000);
    expect(fake.loop.continueTurn).toHaveBeenCalledTimes(1);
  });
});
