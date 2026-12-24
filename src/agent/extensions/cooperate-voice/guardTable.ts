// Which tools the repeated-write skip guards (Voice Interface §7.9).
//
// A Cate tool is guarded when the host method it calls is a write — the same
// classification `pauseBlocksMethod` makes in main — except `set_goal`,
// `report_outcome` and `ask_user`. Pi's `write` and `edit` are guarded; `bash`
// and every read never are. This extension runs inside Pi, outside the app
// tree, so the table is written out here; `guardTable.test.ts` checks it
// against the extension sources and `pauseBlocksMethod`, so a new Cate tool
// cannot be missed.

export interface GuardEntry {
  /** The host method the tool calls; null for a tool that calls none. */
  method: string | null
  guarded: boolean
  /** Arguments the host sees, where the classification depends on them. */
  sample?: Record<string, unknown>
}

/** Never guarded, whatever their host method is (REQ-029 c1). */
export const GUARD_EXEMPT = ['set_goal', 'report_outcome', 'ask_user'] as const

export const PI_GUARD_TABLE: Record<string, GuardEntry> = {
  write: { method: null, guarded: true },
  edit: { method: null, guarded: true },
  read: { method: null, guarded: false },
  bash: { method: null, guarded: false },
  grep: { method: null, guarded: false },
  find: { method: null, guarded: false },
  ls: { method: null, guarded: false },
}

export const CATE_GUARD_TABLE: Record<string, GuardEntry> = {
  // External tools use the host's permission checks for action calls.
  external_tools_search: { method: 'cate.tools.list', guarded: false },
  external_tools_describe: { method: 'cate.tools.describe', guarded: false },
  external_tools_call: { method: 'cate.tools.call', guarded: true },
  external_tools_propose: { method: 'cate.tools.propose', guarded: true },
  // cate-map
  map_create: { method: 'cate.map.create', guarded: true },
  map_list: { method: 'cate.map.list', guarded: false },
  map_join: { method: 'cate.map.join', guarded: true },
  map_relocate: { method: 'cate.map.relocate', guarded: true },
  map_read: { method: 'cate.map.read', guarded: false },
  map_search: { method: 'cate.map.search', guarded: false },
  map_apply: { method: 'cate.map.apply', guarded: true },
  map_changes: { method: 'cate.map.changes', guarded: false },
  // cate-artifact
  artifact_create: { method: 'cate.artifact.create', guarded: true },
  artifact_open: { method: 'cate.artifact.open', guarded: true },
  artifact_show: { method: 'cate.artifact.show', guarded: true },
  artifact_list: { method: 'cate.artifact.list', guarded: false },
  artifact_rename: { method: 'cate.artifact.rename', guarded: true },
  artifact_screenshot: { method: 'cate.artifact.screenshot', guarded: false },
  artifact_changes: { method: 'cate.artifact.changes', guarded: false },
  // cate-data
  data_list: { method: 'cate.data.list', guarded: false },
  data_describe: { method: 'cate.data.describe', guarded: false },
  data_show: { method: 'cate.data.show', guarded: false },
  data_records: { method: 'cate.data.records', guarded: false },
  data_read: { method: 'cate.data.read', guarded: false },
  data_history: { method: 'cate.data.history', guarded: false },
  data_join: { method: 'cate.data.join', guarded: true },
  data_new: { method: 'cate.data.new', guarded: true },
  data_set: { method: 'cate.data.set', guarded: true },
  data_add: { method: 'cate.data.add', guarded: true },
  data_edit: { method: 'cate.data.edit', guarded: true },
  data_remove: { method: 'cate.data.remove', guarded: true },
  data_attach: { method: 'cate.data.attach', guarded: true },
  data_detach: { method: 'cate.data.detach', guarded: true },
  data_apply: { method: 'cate.data.apply', guarded: true },
  data_archive: { method: 'cate.data.archive', guarded: true },
  data_restore: { method: 'cate.data.restore', guarded: true },
  data_backups: { method: 'cate.data.backups', guarded: false },
  data_revert: { method: 'cate.data.revert', guarded: true },
  data_sheets: { method: 'cate.data.sheets', guarded: false },
  data_switch: { method: 'cate.data.switch', guarded: true },
  // cate-extensions
  extension_call: { method: 'cate.extension.call', guarded: true },
  extension_list: { method: 'cate.extension.list', guarded: false },
  extension_describe: { method: 'cate.extension.describe', guarded: false },
  extension_add: { method: 'cate.extension.add', guarded: true },
  extension_history: { method: 'cate.extension.history', guarded: false },
  extension_open: { method: 'cate.extension.open', guarded: true },
  extension_reload: { method: 'cate.extension.reload', guarded: true },
  extension_screenshot: { method: 'cate.extension.screenshot', guarded: false },
  extension_logs: { method: 'cate.extension.logs', guarded: false },
  // cate-kanban
  board_create: { method: 'cate.board.create', guarded: true },
  board_list: { method: 'cate.board.list', guarded: false },
  board_show: { method: 'cate.board.show', guarded: false },
  board_read: { method: 'cate.board.readCard', guarded: false },
  // Reading a board's delta advances the caller's marker, so the host counts it a write.
  board_changes: { method: 'cate.board.changes', guarded: true },
  board_history: { method: 'cate.board.history', guarded: false },
  board_add: { method: 'cate.board.add', guarded: true },
  board_edit: { method: 'cate.board.edit', guarded: true },
  board_move: { method: 'cate.board.move', guarded: true },
  board_reorder: { method: 'cate.board.reorder', guarded: true },
  board_assign: { method: 'cate.board.assign', guarded: true },
  board_comment: { method: 'cate.board.comment', guarded: true },
  board_link: { method: 'cate.board.link', guarded: true },
  board_unlink: { method: 'cate.board.unlink', guarded: true },
  board_set_blocked: { method: 'cate.board.setBlocked', guarded: true },
  board_archive: { method: 'cate.board.archive', guarded: true },
  board_restore: { method: 'cate.board.restore', guarded: true },
  board_next: { method: 'cate.board.next', guarded: true },
  board_join: { method: 'cate.board.join', guarded: true },
  todo_board: { method: 'cate.board.todo', guarded: true },
  // cate-team
  spawn_agent: { method: 'cate.agent.spawnMany', guarded: true },
  report_outcome: { method: 'cate.agent.return', guarded: false },
  terminate_agent: { method: 'cate.agent.terminate', guarded: true },
  close_panel: { method: 'cate.panel.close', guarded: true },
  read_panel_messages: { method: 'cate.panel.messages', guarded: false },
  agent_overview: { method: 'cate.agent.overview', guarded: false },
  set_goal: { method: 'cate.agent.setGoal', guarded: false },
  // cate-agent-wait
  agent_wait: { method: 'cate.agent.wait', guarded: false },
  rate_limit_pause: { method: null, guarded: false },
  // cate-ask-user
  ask_user: { method: 'cate.panel.requestClaim', guarded: false },
  // cate-browser
  browser_open: { method: 'cate.browser.open', guarded: true },
  browser_search: { method: 'cate.browser.search', guarded: false },
  browser_read: { method: 'cate.browser.readCommand', guarded: false, sample: { command: ['read'] } },
  browser_snapshot: { method: 'cate.browser.readCommand', guarded: false, sample: { command: ['snapshot', '-i'] } },
  browser_navigate: { method: 'cate.browser.open', guarded: true },
  browser_click: { method: 'cate.browser.command', guarded: true, sample: { command: ['click', '@e1'] } },
  browser_close: { method: 'cate.panel.close', guarded: true },
  // cate-lock
  lock_acquire: { method: 'cate.lock.acquire', guarded: true },
  lock_release: { method: 'cate.lock.release', guarded: true },
  lock_list: { method: 'cate.lock.list', guarded: false },
  // cate-terminal
  terminal_list: { method: 'cate.panel.list', guarded: false },
  terminal_select: { method: 'cate.panel.target.set', guarded: false },
  terminal_clear_target: { method: 'cate.panel.target.clear', guarded: false },
  terminal_read: { method: 'cate.terminal.read', guarded: false },
  terminal_acquire: { method: 'cate.panel.claim', guarded: true },
  terminal_release: { method: 'cate.panel.release', guarded: true },
  terminal_type: { method: 'cate.terminal.type', guarded: true },
  terminal_press: { method: 'cate.terminal.press', guarded: true },
  // cate-workspace
  workspace_search: { method: 'cate.workspace.search', guarded: false },
  show_target: { method: 'cate.show', guarded: true },
  workspace_read: { method: 'cate.workspace.read', guarded: false },
  workspace_outline: { method: 'cate.workspace.outline', guarded: false },
  // cate-media
  media_open: { method: 'cate.media.open', guarded: true },
  media_control: { method: 'cate.media.control', guarded: true },
  media_play_range: { method: 'cate.media.playRange', guarded: true },
  media_state: { method: 'cate.media.state', guarded: false },
  media_frame: { method: 'cate.media.frame', guarded: true },
  media_transcript: { method: 'cate.media.transcript', guarded: false },
  // cate-pptx (PPTX Presentations REQ-004 AC6)
  pptx_outline: { method: 'cate.pptx.outline', guarded: false },
  pptx_run: { method: 'cate.pptx.run', guarded: true },
  pptx_render: { method: 'cate.pptx.render', guarded: false },
  pptx_pdf: { method: 'cate.pptx.pdf', guarded: true },
  // cate-plan-mode
  plan_complete: { method: null, guarded: false },
}

export const GUARD_TABLE: Record<string, GuardEntry> = { ...PI_GUARD_TABLE, ...CATE_GUARD_TABLE }

/** Unknown tools (MCP servers, user extensions) are not guarded: the skip only
 *  covers calls Cate can classify. */
export function isGuarded(toolName: string): boolean {
  return GUARD_TABLE[toolName]?.guarded === true
}
