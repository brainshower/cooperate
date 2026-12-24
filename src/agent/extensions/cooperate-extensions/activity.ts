// Activity metadata lives beside this extension’s tool definitions. The text
// fields hold resource keys (checked in shared/agentActivityTemplates.ts); this
// file imports nothing, so the extension bundle stays free of the app’s i18n.
export const activityTemplates = {
  "extension_call": {
    "template": "overview:activity.tool.extension.call",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.callExtension.running",
    "doneVerb": "chat:activity.verb.callExtension.done"
  },
  "extension_list": {
    "template": "overview:activity.tool.extension.list",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.listExtensions.running",
    "doneVerb": "chat:activity.verb.listExtensions.done"
  },
  "extension_describe": {
    "template": "overview:activity.tool.extension.describe",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.describeExtension.running",
    "doneVerb": "chat:activity.verb.describeExtension.done"
  },
  "extension_add": {
    "template": "overview:activity.tool.extension.add",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.installExtension.running",
    "doneVerb": "chat:activity.verb.installExtension.done"
  },
  "extension_open": {
    "template": "overview:activity.tool.extension.open",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.openExtension.running",
    "doneVerb": "chat:activity.verb.openExtension.done"
  },
  "extension_reload": {
    "template": "overview:activity.tool.extension.reload",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.reloadExtension.running",
    "doneVerb": "chat:activity.verb.reloadExtension.done"
  },
  "extension_screenshot": {
    "template": "overview:activity.tool.extension.screenshot",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.checkExtension.running",
    "doneVerb": "chat:activity.verb.checkExtension.done"
  },
  "extension_logs": {
    "template": "overview:activity.tool.extension.logs",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.readExtensionLogs.running",
    "doneVerb": "chat:activity.verb.readExtensionLogs.done"
  },
  "extension_history": {
    "template": "overview:activity.tool.extension.history",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.readExtensionHistory.running",
    "doneVerb": "chat:activity.verb.readExtensionHistory.done"
  }
} as const
