// Activity metadata lives beside this extension’s tool definitions. The text
// fields hold resource keys (checked in shared/agentActivityTemplates.ts); this
// file imports nothing, so the extension bundle stays free of the app’s i18n.
export const activityTemplates = {
  "map_relocate": {
    "template": "overview:activity.tool.map.move",
    "kind": "map",
    "family": "map",
    "runningVerb": "chat:activity.verb.moveMap.running",
    "doneVerb": "chat:activity.verb.moveMap.done"
  },
  "map_apply": {
    "template": "overview:activity.tool.map.update",
    "kind": "map",
    "family": "map",
    "runningVerb": "chat:activity.verb.updateMap.running",
    "doneVerb": "chat:activity.verb.updateMap.done"
  },
  "map_changes": {
    "template": "overview:activity.tool.map.read",
    "kind": "map",
    "family": "map",
    "runningVerb": "chat:activity.verb.readMap.running",
    "doneVerb": "chat:activity.verb.readMap.done"
  },
  "map_create": {
    "template": "overview:activity.tool.map.update",
    "kind": "map",
    "family": "map",
    "runningVerb": "chat:activity.verb.createMap.running",
    "doneVerb": "chat:activity.verb.createMap.done"
  },
  "map_join": {
    "template": "overview:activity.tool.map.update",
    "kind": "map",
    "family": "map",
    "runningVerb": "chat:activity.verb.updateMap.running",
    "doneVerb": "chat:activity.verb.updateMap.done"
  },
  "map_list": {
    "template": "overview:activity.tool.map.read",
    "kind": "map",
    "family": "map",
    "runningVerb": "chat:activity.verb.readMap.running",
    "doneVerb": "chat:activity.verb.readMap.done"
  },
  "map_read": {
    "template": "overview:activity.tool.map.read",
    "kind": "map",
    "family": "map",
    "runningVerb": "chat:activity.verb.readMap.running",
    "doneVerb": "chat:activity.verb.readMap.done"
  },
  "map_search": {
    "template": "overview:activity.tool.map.read",
    "kind": "map",
    "family": "map",
    "runningVerb": "chat:activity.verb.readMap.running",
    "doneVerb": "chat:activity.verb.readMap.done"
  }
} as const
