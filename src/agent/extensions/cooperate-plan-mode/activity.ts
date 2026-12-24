// Activity metadata lives beside this extension’s tool definitions. The text
// fields hold resource keys (checked in shared/agentActivityTemplates.ts); this
// file imports nothing, so the extension bundle stays free of the app’s i18n.
export const activityTemplates = {
  "plan_complete": {
    "template": "overview:activity.tool.plan.prepare",
    "kind": "tool",
    "family": "agents",
    "runningVerb": "chat:activity.verb.preparePlan.running",
    "doneVerb": "chat:activity.verb.preparePlan.done"
  }
} as const
