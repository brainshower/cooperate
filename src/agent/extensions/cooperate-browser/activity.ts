// Activity metadata lives beside this extension’s tool definitions. The text
// fields hold resource keys (checked in shared/agentActivityTemplates.ts); this
// file imports nothing, so the extension bundle stays free of the app’s i18n.
export const activityTemplates = {
  "browser_click": {
    "template": "overview:activity.tool.browser.click",
    "kind": "browser",
    "family": "browser",
    "runningVerb": "chat:activity.verb.click.running",
    "doneVerb": "chat:activity.verb.click.done"
  },
  "browser_close": {
    "template": "overview:activity.tool.browser.close",
    "kind": "browser",
    "family": "browser",
    "runningVerb": "chat:activity.verb.closeBrowser.running",
    "doneVerb": "chat:activity.verb.closeBrowser.done"
  },
  "browser_navigate": {
    "template": "overview:activity.tool.browser.browse",
    "kind": "browser",
    "family": "browser",
    "runningVerb": "chat:activity.verb.browse.running",
    "doneVerb": "chat:activity.verb.browse.done"
  },
  "browser_open": {
    "template": "overview:activity.tool.browser.browse",
    "kind": "browser",
    "family": "browser",
    "runningVerb": "chat:activity.verb.browse.running",
    "doneVerb": "chat:activity.verb.browse.done"
  },
  "browser_search": {
    "template": "overview:activity.tool.browser.search",
    "kind": "browser",
    "family": "browser",
    "runningVerb": "chat:activity.verb.searchPage.running",
    "doneVerb": "chat:activity.verb.searchPage.done"
  },
  "browser_read": {
    "template": "overview:activity.tool.browser.read",
    "kind": "browser",
    "family": "browser",
    "runningVerb": "chat:activity.verb.readPage.running",
    "doneVerb": "chat:activity.verb.readPage.done"
  },
  "browser_snapshot": {
    "template": "overview:activity.tool.browser.inspect",
    "kind": "browser",
    "family": "browser",
    "runningVerb": "chat:activity.verb.inspectPage.running",
    "doneVerb": "chat:activity.verb.inspectPage.done"
  }
} as const
