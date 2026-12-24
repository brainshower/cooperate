// Activity metadata lives beside this extension’s tool definitions. The text
// fields hold resource keys (checked in shared/agentActivityTemplates.ts); this
// file imports nothing, so the extension bundle stays free of the app’s i18n.
export const activityTemplates = {
  "agent_overview": {
    "template": "overview:activity.tool.team.readOverview",
    "kind": "tool",
    "family": "agents",
    "runningVerb": "chat:activity.verb.inspect.running",
    "doneVerb": "chat:activity.verb.inspect.done"
  },
  "agent_wait": {
    "template": "overview:activity.waiting.named",
    "kind": "wait",
    "family": "agents",
    "runningVerb": "chat:activity.verb.wait.running",
    "doneVerb": "chat:activity.verb.wait.done"
  },
  "close_panel": {
    "template": "overview:activity.tool.team.close",
    "kind": "tool",
    "family": "agents",
    "runningVerb": "chat:activity.verb.close.running",
    "doneVerb": "chat:activity.verb.close.done"
  },
  "read_panel_messages": {
    "template": "overview:activity.tool.team.readMessages",
    "kind": "tool",
    "family": "agents",
    "runningVerb": "chat:activity.verb.readMessagesFrom.running",
    "doneVerb": "chat:activity.verb.readMessagesFrom.done"
  },
  "report_outcome": {
    "template": "overview:activity.tool.team.report",
    "kind": "tool",
    "family": "agents",
    "runningVerb": "chat:activity.verb.report.running",
    "doneVerb": "chat:activity.verb.report.done"
  },
  "set_goal": {
    "template": "overview:activity.tool.setGoal",
    "kind": "tool",
    "family": "agents",
    "runningVerb": "chat:activity.verb.setGoal.running",
    "doneVerb": "chat:activity.verb.setGoal.done"
  },
  "spawn_agent": {
    "template": "overview:activity.waiting.named",
    "kind": "wait",
    "family": "agents",
    "runningVerb": "chat:activity.verb.start.running",
    "doneVerb": "chat:activity.verb.start.done"
  },
  "terminate_agent": {
    "template": "overview:activity.tool.team.stop",
    "kind": "tool",
    "family": "agents",
    "runningVerb": "chat:activity.verb.stop.running",
    "doneVerb": "chat:activity.verb.stop.done"
  }
} as const
