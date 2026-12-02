import { type FlagDefinitionInput, registerFlagDefinition } from '#/app/flag/flagRegistry';

export const QUOTA_AUTO_CONTINUE_FLAG_ID = 'quota_auto_continue';
export const QUOTA_AUTO_CONTINUE_FLAG_ENV = 'KIMI_CODE_EXPERIMENTAL_QUOTA_AUTO_CONTINUE';

export const quotaAutoContinueFlag: FlagDefinitionInput = {
  id: QUOTA_AUTO_CONTINUE_FLAG_ID,
  title: 'Auto-continue after quota reset',
  description:
    'Wait for the exhausted plan quota window to reset, then continue the interrupted turn automatically.',
  env: QUOTA_AUTO_CONTINUE_FLAG_ENV,
  stages: {
    tui: 'experimental',
    desktop: 'experimental',
    web: 'experimental',
  },
  effectTiming: 'immediate',
};

registerFlagDefinition(quotaAutoContinueFlag);
