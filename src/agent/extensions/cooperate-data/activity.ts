// Activity metadata lives beside this extension’s tool definitions. The text
// fields hold resource keys (checked in shared/agentActivityTemplates.ts); this
// file imports nothing, so the extension bundle stays free of the app’s i18n.
export const activityTemplates = {
  "data_list": {
    "template": "overview:activity.tool.data.list",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.listData.running",
    "doneVerb": "chat:activity.verb.listData.done"
  },
  "data_describe": {
    "template": "overview:activity.tool.data.describe",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.describeData.running",
    "doneVerb": "chat:activity.verb.describeData.done"
  },
  "data_show": {
    "template": "overview:activity.tool.data.show",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.showItem.running",
    "doneVerb": "chat:activity.verb.showItem.done"
  },
  "data_records": {
    "template": "overview:activity.tool.data.records",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.listRecords.running",
    "doneVerb": "chat:activity.verb.listRecords.done"
  },
  "data_read": {
    "template": "overview:activity.tool.data.read",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.readRecord.running",
    "doneVerb": "chat:activity.verb.readRecord.done"
  },
  "data_history": {
    "template": "overview:activity.tool.data.history",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.readItemHistory.running",
    "doneVerb": "chat:activity.verb.readItemHistory.done"
  },
  "data_join": {
    "template": "overview:activity.tool.data.join",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.askItemControl.running",
    "doneVerb": "chat:activity.verb.askItemControl.done"
  },
  "data_new": {
    "template": "overview:activity.tool.data.new",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.makeItem.running",
    "doneVerb": "chat:activity.verb.makeItem.done"
  },
  "data_set": {
    "template": "overview:activity.tool.data.set",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.changeItem.running",
    "doneVerb": "chat:activity.verb.changeItem.done"
  },
  "data_add": {
    "template": "overview:activity.tool.data.add",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.addRecord.running",
    "doneVerb": "chat:activity.verb.addRecord.done"
  },
  "data_edit": {
    "template": "overview:activity.tool.data.edit",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.editRecord.running",
    "doneVerb": "chat:activity.verb.editRecord.done"
  },
  "data_remove": {
    "template": "overview:activity.tool.data.remove",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.removeRecord.running",
    "doneVerb": "chat:activity.verb.removeRecord.done"
  },
  "data_attach": {
    "template": "overview:activity.tool.data.attach",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.attachFile.running",
    "doneVerb": "chat:activity.verb.attachFile.done"
  },
  "data_detach": {
    "template": "overview:activity.tool.data.detach",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.detachFile.running",
    "doneVerb": "chat:activity.verb.detachFile.done"
  },
  "data_apply": {
    "template": "overview:activity.tool.data.apply",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.changeRecords.running",
    "doneVerb": "chat:activity.verb.changeRecords.done"
  },
  "data_archive": {
    "template": "overview:activity.tool.data.archive",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.archiveItem.running",
    "doneVerb": "chat:activity.verb.archiveItem.done"
  },
  "data_restore": {
    "template": "overview:activity.tool.data.restore",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.restoreItem.running",
    "doneVerb": "chat:activity.verb.restoreItem.done"
  },
  "data_backups": {
    "template": "overview:activity.tool.data.backups",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.listItemBackups.running",
    "doneVerb": "chat:activity.verb.listItemBackups.done"
  },
  "data_revert": {
    "template": "overview:activity.tool.data.revert",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.revertItem.running",
    "doneVerb": "chat:activity.verb.revertItem.done"
  },
  "data_sheets": {
    "template": "overview:activity.tool.data.sheets",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.readSheets.running",
    "doneVerb": "chat:activity.verb.readSheets.done"
  },
  "data_switch": {
    "template": "overview:activity.tool.data.switch",
    "kind": "tool",
    "family": "artifact",
    "runningVerb": "chat:activity.verb.switchSheet.running",
    "doneVerb": "chat:activity.verb.switchSheet.done"
  }
} as const
