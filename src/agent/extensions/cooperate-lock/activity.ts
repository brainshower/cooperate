// Activity metadata lives beside this extension’s tool definitions. The text
// fields hold resource keys (checked in shared/agentActivityTemplates.ts); this
// file imports nothing, so the extension bundle stays free of the app’s i18n.
export const activityTemplates = {
  "lock_acquire": {
    "template": "overview:activity.tool.lock.acquire",
    "kind": "tool",
    "family": "lock",
    "runningVerb": "chat:activity.verb.lock.running",
    "doneVerb": "chat:activity.verb.lock.done"
  },
  "lock_list": {
    "template": "overview:activity.tool.list",
    "kind": "tool",
    "family": "lock",
    "runningVerb": "chat:activity.verb.list.running",
    "doneVerb": "chat:activity.verb.listLocks.done"
  },
  "lock_release": {
    "template": "overview:activity.tool.lock.release",
    "kind": "tool",
    "family": "lock",
    "runningVerb": "chat:activity.verb.release.running",
    "doneVerb": "chat:activity.verb.release.done"
  }
} as const
