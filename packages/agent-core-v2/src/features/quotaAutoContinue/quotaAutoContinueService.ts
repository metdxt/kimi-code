import type { AuthManagedUsageResult } from '@moonshot-ai/kimi-code-oauth';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import type { KimiErrorPayload } from '#/_base/errors/serialize';
import { ILogService } from '#/_base/log/log';
import { historyEntryFromContext } from '#/agent/loop/history';
import { TurnEnded } from '#/agent/loop/turnOps';
import { IAgentLoopService } from '#/agent/loop/loop';
import { TurnStarted } from '#/agent/loop/turnEvents';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IOAuthService } from '#/app/auth/auth';
import { IEventBus } from '#/app/event/eventBus';
import { IFlagService } from '#/app/flag/flag';
import { wrapSystemReminder } from '#/features/reminder/systemReminder';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { QUOTA_AUTO_CONTINUE_FLAG_ID } from './flag';
import { QuotaAutoContinueScheduled } from './quotaAutoContinueEvents';
import { selectQuotaResetAt } from './quotaReset';

export const QUOTA_RESET_CONTINUE_REMINDER =
  'The plan quota window has reset. Continue the interrupted work from where it stopped; do not repeat steps that already completed.';

const QUOTA_CONTINUE_VARIANT = 'turn_continue';
const QUOTA_EXHAUSTED_ERROR_NAME = 'APIProviderQuotaExhaustedError';
const QUOTA_PROVIDER_ERROR_CODES = new Set(['insufficient_quota', 'exceeded_current_quota_error']);
const QUOTA_RESET_GRACE_MS = 60_000;
const MIN_FIRE_DELAY_MS = 5_000;
const MAX_TIMER_CHUNK_MS = 30 * 60 * 1000;
const REARM_RESET_AT_TOLERANCE_MS = 1_000;

export interface IAgentQuotaAutoContinueService {
  readonly _serviceBrand: undefined;

  hasPending(): boolean;
}

export const IAgentQuotaAutoContinueService: ServiceIdentifier<IAgentQuotaAutoContinueService> =
  createDecorator<IAgentQuotaAutoContinueService>('agentQuotaAutoContinueService');

export class QuotaAutoContinueService
  extends Service
  implements IAgentQuotaAutoContinueService
{
  declare readonly _serviceBrand: undefined;

  private readonly agentId: string;
  private timer: IDisposable | undefined;
  private pendingResetAt: number | undefined;
  private lastFiredResetAt: number | undefined;
  private waitEpoch = 0;

  constructor(
    @IAgentScopeContext agentCtx: IAgentScopeContext,
    @IEventBus eventBus: IEventBus,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IFlagService private readonly flags: IFlagService,
    @IOAuthService private readonly auth: IOAuthService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    this.agentId = agentCtx.agentId;
    if (this.agentId !== MAIN_AGENT_ID) return;
    this._register(
      eventBus.subscribe(TurnStarted, (event) => {
        if (event.agentId !== this.agentId) return;
        this.cancelWait();
      }),
    );
    this._register(
      eventBus.subscribe(TurnEnded, (event) => {
        if (event.agentId !== this.agentId) return;
        if (event.reason !== 'failed') return;
        this.cancelWait();
        void this.handleQuotaFailure(event.error).catch((error: unknown) => {
          this.log.warn('quota auto-continue failed to inspect the turn failure', {
            agentId: this.agentId,
            error,
          });
        });
      }),
    );
    this._register(toDisposable(() => this.cancelWait()));
  }

  hasPending(): boolean {
    return this.pendingResetAt !== undefined;
  }

  private async handleQuotaFailure(error: KimiErrorPayload | undefined): Promise<void> {
    if (!this.flags.enabled(QUOTA_AUTO_CONTINUE_FLAG_ID)) return;
    if (!isQuotaExhaustedPayload(error)) return;
    const epoch = this.waitEpoch;
    let usage: AuthManagedUsageResult;
    try {
      usage = await this.auth.getManagedUsage();
    } catch (cause) {
      this.log.warn('quota auto-continue could not read the managed usage', {
        agentId: this.agentId,
        error: cause,
      });
      return;
    }
    if (this._store.isDisposed || this.waitEpoch !== epoch) return;
    if (!this.flags.enabled(QUOTA_AUTO_CONTINUE_FLAG_ID)) return;
    const resetAt = selectQuotaResetAt(usage, Date.now());
    if (resetAt === undefined) return;
    this.arm(resetAt);
  }

  private arm(resetAt: number): void {
    const lastFired = this.lastFiredResetAt;
    if (lastFired !== undefined && resetAt <= lastFired + REARM_RESET_AT_TOLERANCE_MS) {
      this.log.debug('quota auto-continue not re-armed: the reset time did not advance', {
        agentId: this.agentId,
        resetAt,
        lastFiredResetAt: lastFired,
      });
      return;
    }
    this.cancelWait();
    this.pendingResetAt = resetAt;
    const now = Date.now();
    const deadline = Math.max(resetAt + QUOTA_RESET_GRACE_MS, now + MIN_FIRE_DELAY_MS);
    this.scheduleFire(deadline);
    this.log.info('quota auto-continue armed', { agentId: this.agentId, resetAt, deadline });
    void this.dispatcher
      .dispatch(
        new QuotaAutoContinueScheduled({
          agentId: this.agentId,
          resetAt,
          firesAt: deadline,
        }),
      )
      .catch((error: unknown) => {
        this.log.warn('quota auto-continue scheduled event dispatch failed', {
          agentId: this.agentId,
          error,
        });
      });
  }

  private scheduleFire(deadline: number): void {
    const delay = Math.min(Math.max(deadline - Date.now(), 0), MAX_TIMER_CHUNK_MS);
    const timeout = setTimeout(() => this.onTimer(deadline), delay);
    timeout.unref?.();
    this.timer = toDisposable(() => clearTimeout(timeout));
  }

  private onTimer(deadline: number): void {
    this.timer = undefined;
    if (this._store.isDisposed || this.pendingResetAt === undefined) return;
    if (Date.now() < deadline) {
      this.scheduleFire(deadline);
      return;
    }
    void this.fire().catch((error: unknown) => {
      this.log.warn('quota auto-continue failed to resume the interrupted turn', {
        agentId: this.agentId,
        error,
      });
    });
  }

  private async fire(): Promise<void> {
    const resetAt = this.pendingResetAt;
    if (resetAt === undefined) return;
    this.pendingResetAt = undefined;
    this.lastFiredResetAt = resetAt;
    if (this._store.isDisposed) return;
    if (!this.flags.enabled(QUOTA_AUTO_CONTINUE_FLAG_ID)) {
      this.log.debug('quota auto-continue skipped: the feature is disabled', {
        agentId: this.agentId,
      });
      return;
    }
    await this.loop.start();
    if (this._store.isDisposed) return;
    const snapshot = this.loop.snapshot();
    if (snapshot.state === 'running' || snapshot.paused || snapshot.hasPendingRequests) {
      this.log.debug('quota auto-continue skipped: the agent loop is not idle', {
        agentId: this.agentId,
        state: snapshot.state,
        paused: snapshot.paused,
        hasPendingRequests: snapshot.hasPendingRequests,
      });
      return;
    }
    this.loop.continueTurn([
      historyEntryFromContext({
        role: 'user',
        content: [{ type: 'text', text: wrapSystemReminder(QUOTA_RESET_CONTINUE_REMINDER) }],
        origin: { kind: 'injection', variant: QUOTA_CONTINUE_VARIANT },
      }),
    ]);
    this.log.info('quota auto-continue resumed the interrupted turn', {
      agentId: this.agentId,
      resetAt,
    });
  }

  private cancelWait(): void {
    this.waitEpoch += 1;
    this.pendingResetAt = undefined;
    if (this.timer !== undefined) {
      this.timer.dispose();
      this.timer = undefined;
    }
  }
}

function isQuotaExhaustedPayload(payload: KimiErrorPayload | undefined): boolean {
  const seen = new Set<KimiErrorPayload>();
  let current = payload;
  while (current !== undefined && !seen.has(current)) {
    seen.add(current);
    if (current.name === QUOTA_EXHAUSTED_ERROR_NAME) return true;
    const providerErrorCode = current.details?.['providerErrorCode'];
    if (typeof providerErrorCode === 'string' && QUOTA_PROVIDER_ERROR_CODES.has(providerErrorCode)) {
      return true;
    }
    current = current.cause;
  }
  return false;
}
