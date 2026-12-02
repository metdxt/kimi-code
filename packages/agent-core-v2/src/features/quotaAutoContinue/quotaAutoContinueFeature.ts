import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';

import {
  IAgentQuotaAutoContinueService,
  QuotaAutoContinueService,
} from './quotaAutoContinueService';

export class QuotaAutoContinueFeature extends Feature {
  static override readonly name = 'quotaAutoContinue';

  constructor() {
    super();
    this.contributeAgentService(IAgentQuotaAutoContinueService, QuotaAutoContinueService);
  }
}

registerFeature(QuotaAutoContinueFeature);
