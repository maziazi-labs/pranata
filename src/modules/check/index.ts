import type { ModuleName } from '../../core/types';

export const MODULE_NAME: ModuleName = 'check';

export { onPullRequest } from './onPullRequest';
export type { PullRequestEvent } from './onPullRequest';

export { runCheck } from './pipeline';
export type { CheckRunInput, CheckRunResult } from './pipeline';

export { toAuditResult } from './audit';
export type { AuditFinding, AuditFindingKind } from './audit';

export {
  REASON_CHANGES_UNREADABLE,
  REASON_DECISION_PAGE_UNREADABLE,
  REASON_MODEL_HELD,
  REASON_NO_TICKET,
  REASON_PR_UNREADABLE,
  REASON_REPOSITORY_UNREADABLE,
  REASON_STORE_UNREADABLE,
  REASON_TICKET_UNREADABLE,
} from './reasons';
