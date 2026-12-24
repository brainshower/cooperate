// Activity metadata lives beside this extension’s tool definitions. The text
// fields hold resource keys (checked in shared/agentActivityTemplates.ts); this
// file imports nothing, so the extension bundle stays free of the app’s i18n.
export const activityTemplates = {
  "board_add": {
    "template": "overview:activity.tool.board.update",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.addCard.running",
    "doneVerb": "chat:activity.verb.addCard.done"
  },
  "board_archive": {
    "template": "overview:activity.tool.board.update",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.archiveCard.running",
    "doneVerb": "chat:activity.verb.archiveCard.done"
  },
  "board_assign": {
    "template": "overview:activity.tool.board.update",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.assignCard.running",
    "doneVerb": "chat:activity.verb.assignCard.done"
  },
  "board_changes": {
    "template": "overview:activity.tool.board.update",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.readBoard.running",
    "doneVerb": "chat:activity.verb.readBoard.done"
  },
  "board_comment": {
    "template": "overview:activity.tool.board.update",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.commentOn.running",
    "doneVerb": "chat:activity.verb.commentOn.done"
  },
  "board_create": {
    "template": "overview:activity.tool.board.update",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.createBoard.running",
    "doneVerb": "chat:activity.verb.createBoard.done"
  },
  "board_edit": {
    "template": "overview:activity.tool.board.update",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.updateBoard.running",
    "doneVerb": "chat:activity.verb.updateBoard.done"
  },
  "board_history": {
    "template": "overview:activity.tool.board.read",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.readBoard.running",
    "doneVerb": "chat:activity.verb.readBoard.done"
  },
  "board_join": {
    "template": "overview:activity.tool.board.update",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.joinBoard.running",
    "doneVerb": "chat:activity.verb.joinBoard.done"
  },
  "board_link": {
    "template": "overview:activity.tool.board.update",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.updateBoard.running",
    "doneVerb": "chat:activity.verb.updateBoard.done"
  },
  "board_list": {
    "template": "overview:activity.tool.board.read",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.readBoard.running",
    "doneVerb": "chat:activity.verb.readBoard.done"
  },
  "board_move": {
    "template": "overview:activity.tool.board.update",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.moveCard.running",
    "doneVerb": "chat:activity.verb.moveCard.done"
  },
  "board_next": {
    "template": "overview:activity.tool.board.update",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.readBoard.running",
    "doneVerb": "chat:activity.verb.readBoard.done"
  },
  "board_read": {
    "template": "overview:activity.tool.board.read",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.readBoard.running",
    "doneVerb": "chat:activity.verb.readBoard.done"
  },
  "board_reorder": {
    "template": "overview:activity.tool.board.update",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.updateBoard.running",
    "doneVerb": "chat:activity.verb.updateBoard.done"
  },
  "board_restore": {
    "template": "overview:activity.tool.board.update",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.restoreCard.running",
    "doneVerb": "chat:activity.verb.restoreCard.done"
  },
  "board_set_blocked": {
    "template": "overview:activity.tool.board.update",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.blockCard.running",
    "doneVerb": "chat:activity.verb.blockCard.done"
  },
  "board_show": {
    "template": "overview:activity.tool.board.read",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.readBoard.running",
    "doneVerb": "chat:activity.verb.readBoard.done"
  },
  "board_unlink": {
    "template": "overview:activity.tool.board.update",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.updateBoard.running",
    "doneVerb": "chat:activity.verb.updateBoard.done"
  },
  "todo_board": {
    "template": "overview:activity.tool.board.openTodo",
    "kind": "board",
    "family": "board",
    "runningVerb": "chat:activity.verb.updateBoard.running",
    "doneVerb": "chat:activity.verb.updateBoard.done"
  }
} as const
