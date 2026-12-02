import { AgentEvent2, registerEvent2Class } from '#/app/event/event2';

export interface QuotaAutoContinueScheduledPayload {
  readonly agentId: string;
  readonly resetAt: number;
  readonly firesAt: number;
}

export class QuotaAutoContinueScheduled extends AgentEvent2<QuotaAutoContinueScheduledPayload> {
  static override readonly type = 'quota.auto_continue.scheduled';
  static override readonly observable = true;

  declare readonly resetAt: number;
  declare readonly firesAt: number;
}

registerEvent2Class(QuotaAutoContinueScheduled);
