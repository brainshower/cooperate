// Activity metadata lives beside this extension's tool definitions. The text
// fields hold resource keys (checked in shared/agentActivityTemplates.ts); this
// file imports nothing, so the extension bundle stays free of the app's i18n.
// PPTX Presentations REQ-017: the deck rows use the file family (a file icon,
// the subject opens or reveals the file).
export const activityTemplates = {
  "pptx_outline": {
    "template": "overview:activity.tool.pptx.outline",
    "kind": "tool",
    "family": "file",
    "runningVerb": "chat:activity.verb.readDeck.running",
    "doneVerb": "chat:activity.verb.readDeck.done"
  },
  "pptx_run": {
    "template": "overview:activity.tool.pptx.run",
    "kind": "tool",
    "family": "file",
    "runningVerb": "chat:activity.verb.editDeck.running",
    "doneVerb": "chat:activity.verb.editDeck.done"
  },
  "pptx_render": {
    "template": "overview:activity.tool.pptx.render",
    "kind": "tool",
    "family": "file",
    "runningVerb": "chat:activity.verb.renderSlides.running",
    "doneVerb": "chat:activity.verb.renderSlides.done"
  },
  "pptx_pdf": {
    "template": "overview:activity.tool.pptx.pdf",
    "kind": "tool",
    "family": "file",
    "runningVerb": "chat:activity.verb.saveDeckPdf.running",
    "doneVerb": "chat:activity.verb.saveDeckPdf.done"
  }
} as const
