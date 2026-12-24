// Activity metadata lives beside this extension’s tool definitions. The text
// fields hold resource keys (checked in shared/agentActivityTemplates.ts); this
// file imports nothing, so the extension bundle stays free of the app’s i18n.
export const activityTemplates = {
  "agent_wait": {
    "template": "overview:activity.waiting.named",
    "kind": "wait",
    "family": "agents",
    "runningVerb": "chat:activity.verb.wait.running",
    "doneVerb": "chat:activity.verb.wait.done"
  },
  "rate_limit_pause": {
    "template": "overview:activity.waiting.named",
    "kind": "wait",
    "family": "agents",
    "runningVerb": "chat:activity.verb.wait.running",
    "doneVerb": "chat:activity.verb.wait.done"
  }
} as const
