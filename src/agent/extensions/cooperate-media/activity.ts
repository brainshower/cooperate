// Activity metadata lives beside this extension’s tool definitions. The text
// fields hold resource keys (checked in shared/agentActivityTemplates.ts); this
// file imports nothing, so the extension bundle stays free of the app’s i18n.
export const activityTemplates = {
  "media_open": {
    "template": "overview:activity.tool.media.open",
    "kind": "tool",
    "family": "media",
    "runningVerb": "chat:activity.verb.openMedia.running",
    "doneVerb": "chat:activity.verb.openMedia.done"
  },
  "media_control": {
    "template": "overview:activity.tool.media.control",
    "kind": "tool",
    "family": "media",
    "runningVerb": "chat:activity.verb.controlMedia.running",
    "doneVerb": "chat:activity.verb.controlMedia.done"
  },
  "media_play_range": {
    "template": "overview:activity.tool.media.play",
    "kind": "tool",
    "family": "media",
    "runningVerb": "chat:activity.verb.playMedia.running",
    "doneVerb": "chat:activity.verb.playMedia.done"
  },
  "media_state": {
    "template": "overview:activity.tool.media.check",
    "kind": "tool",
    "family": "media",
    "runningVerb": "chat:activity.verb.checkMedia.running",
    "doneVerb": "chat:activity.verb.checkMedia.done"
  },
  "media_frame": {
    "template": "overview:activity.tool.media.frame",
    "kind": "tool",
    "family": "media",
    "runningVerb": "chat:activity.verb.captureFrames.running",
    "doneVerb": "chat:activity.verb.captureFrames.done"
  },
  "media_transcript": {
    "template": "overview:activity.tool.media.transcript",
    "kind": "tool",
    "family": "media",
    "runningVerb": "chat:activity.verb.read.running",
    "doneVerb": "chat:activity.verb.read.done"
  }
} as const
