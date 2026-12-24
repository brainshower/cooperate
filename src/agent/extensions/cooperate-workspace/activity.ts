// Activity metadata lives beside this extension’s tool definitions. The text
// fields hold resource keys (checked in shared/agentActivityTemplates.ts); this
// file imports nothing, so the extension bundle stays free of the app’s i18n.
export const activityTemplates = {
  "show_target": {
    "template": "overview:activity.tool.show",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.show.running",
    "doneVerb": "chat:activity.verb.show.done"
  },
  "workspace_search": {
    "template": "overview:activity.tool.searchWorkspace",
    "kind": "search",
    "family": "search",
    "runningVerb": "chat:activity.verb.search.running",
    "doneVerb": "chat:activity.verb.search.done"
  },
  "workspace_read": {
    "template": "overview:activity.tool.read",
    "kind": "file",
    "family": "file",
    "runningVerb": "chat:activity.verb.read.running",
    "doneVerb": "chat:activity.verb.read.done"
  },
  "workspace_outline": {
    "template": "overview:activity.tool.outline",
    "kind": "file",
    "family": "file",
    "runningVerb": "chat:activity.verb.outline.running",
    "doneVerb": "chat:activity.verb.outline.done"
  }
} as const
