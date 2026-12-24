import { activityTemplates as terminalTemplates } from '../agent/extensions/cooperate-terminal/activity'
import type { ActivityKind } from './agentOverview'
import type { ActivityFamily } from './activityRowTypes'
import type { AppKey } from './i18n'
import { activityTemplates as templates0 } from '../agent/extensions/cooperate-browser/activity'
import { activityTemplates as templates1 } from '../agent/extensions/cooperate-kanban/activity'
import { activityTemplates as templates2 } from '../agent/extensions/cooperate-map/activity'
import { activityTemplates as templates3 } from '../agent/extensions/cooperate-lock/activity'
import { activityTemplates as templates4 } from '../agent/extensions/cooperate-team/activity'
import { activityTemplates as templates5 } from '../agent/extensions/cooperate-agent-wait/activity'
import { activityTemplates as templates6 } from '../agent/extensions/cooperate-ask-user/activity'
import { activityTemplates as templates7 } from '../agent/extensions/cooperate-plan-mode/activity'
import { activityTemplates as templates8 } from '../agent/extensions/cooperate-workspace/activity'
import { activityTemplates as templates9 } from '../agent/extensions/cooperate-artifact/activity'
import { activityTemplates as templates10 } from '../agent/extensions/cooperate-data/activity'
import { activityTemplates as templates11 } from '../agent/extensions/cooperate-extensions/activity'
import { activityTemplates as templates12 } from '../agent/extensions/cooperate-media/activity'
import { activityTemplates as templates13 } from '../agent/extensions/cooperate-pptx/activity'
/** One Cate tool's activity wording, as resource keys: `template` is the
 *  overview activity line, the verbs head the tool's chat row. Resolved where
 *  shown (shared/agentActivity.ts), never at module load. */
export interface ActivityTemplate { template: AppKey; kind: ActivityKind; family: ActivityFamily; runningVerb: AppKey; doneVerb: AppKey }
export const cateActivityTemplates: Record<string, ActivityTemplate> = { ...terminalTemplates, ...templates0, ...templates1, ...templates2, ...templates3, ...templates4, ...templates5, ...templates6, ...templates7, ...templates8, ...templates9, ...templates10, ...templates11, ...templates12, ...templates13 }
