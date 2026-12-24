// Activity metadata lives beside this extension’s tool definitions. The text
// fields hold resource keys (checked in shared/agentActivityTemplates.ts); this
// file imports nothing, so the extension bundle stays free of the app’s i18n.
export const activityTemplates = {
  "artifact_create": {
    "template": "overview:activity.tool.artifact.create",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.makeArtifact.running",
    "doneVerb": "chat:activity.verb.makeArtifact.done"
  },
  "artifact_open": {
    "template": "overview:activity.tool.artifact.open",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.openArtifact.running",
    "doneVerb": "chat:activity.verb.openArtifact.done"
  },
  "artifact_show": {
    "template": "overview:activity.tool.artifact.show",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.showArtifact.running",
    "doneVerb": "chat:activity.verb.showArtifact.done"
  },
  "artifact_list": {
    "template": "overview:activity.tool.artifact.list",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.listArtifacts.running",
    "doneVerb": "chat:activity.verb.listArtifacts.done"
  },
  "artifact_rename": {
    "template": "overview:activity.tool.artifact.rename",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.renameArtifact.running",
    "doneVerb": "chat:activity.verb.renameArtifact.done"
  },
  "artifact_screenshot": {
    "template": "overview:activity.tool.artifact.check",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.checkArtifact.running",
    "doneVerb": "chat:activity.verb.checkArtifact.done"
  },
  "artifact_changes": {
    "template": "overview:activity.tool.artifact.changes",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.readArtifactChanges.running",
    "doneVerb": "chat:activity.verb.readArtifactChanges.done"
  }
} as const
