// Activity metadata lives beside this extension’s tool definitions. The text
// fields hold resource keys (checked in shared/agentActivityTemplates.ts); this
// file imports nothing, so the extension bundle stays free of the app’s i18n.
export const activityTemplates = {
  "terminal_clear_target": {
    "template": "overview:activity.tool.terminal.clearTarget",
    "kind": "terminal",
    "family": "terminal",
    "runningVerb": "chat:activity.verb.clearTarget.running",
    "doneVerb": "chat:activity.verb.clearTarget.done"
  },
  "terminal_list": {
    "template": "overview:activity.tool.terminal.list",
    "kind": "terminal",
    "family": "terminal",
    "runningVerb": "chat:activity.verb.list.running",
    "doneVerb": "chat:activity.verb.list.done"
  },
  "terminal_select": {
    "template": "overview:activity.tool.terminal.select",
    "kind": "terminal",
    "family": "terminal",
    "runningVerb": "chat:activity.verb.select.running",
    "doneVerb": "chat:activity.verb.select.done"
  },
  "terminal_read": {
    "template": "overview:activity.tool.terminal.read",
    "kind": "terminal",
    "family": "terminal",
    "runningVerb": "chat:activity.verb.read.running",
    "doneVerb": "chat:activity.verb.read.done"
  },
  "terminal_acquire": {
    "template": "overview:activity.tool.terminal.acquire",
    "kind": "terminal",
    "family": "terminal",
    "runningVerb": "chat:activity.verb.request.running",
    "doneVerb": "chat:activity.verb.request.done"
  },
  "terminal_release": {
    "template": "overview:activity.tool.terminal.release",
    "kind": "terminal",
    "family": "terminal",
    "runningVerb": "chat:activity.verb.release.running",
    "doneVerb": "chat:activity.verb.release.done"
  },
  "terminal_type": {
    "template": "overview:activity.tool.terminal.type",
    "kind": "terminal",
    "family": "terminal",
    "runningVerb": "chat:activity.verb.type.running",
    "doneVerb": "chat:activity.verb.type.done"
  },
  "terminal_press": {
    "template": "overview:activity.tool.terminal.press",
    "kind": "terminal",
    "family": "terminal",
    "runningVerb": "chat:activity.verb.press.running",
    "doneVerb": "chat:activity.verb.press.done"
  }
} as const
