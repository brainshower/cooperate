// Activity metadata lives beside this extension’s tool definitions. The text
// fields hold resource keys (checked in shared/agentActivityTemplates.ts); this
// file imports nothing, so the extension bundle stays free of the app’s i18n.
export const activityTemplates = {
  "ask_user": {
    "template": "overview:activity.waiting.forAnswer",
    "kind": "question",
    "family": "question",
    "runningVerb": "chat:activity.verb.ask.running",
    "doneVerb": "chat:activity.verb.ask.done"
  }
} as const
