// Workspace files as a newer release in the contract range writes them
// (Remote Connection INV-12): `newer` adds, at every level of the file, a field
// this release has no name for. With `newer` false the same file is what this
// release's renderer rebuilds from its own state. Each unknown field's value
// names where it sits, so a field carried to the wrong item shows.

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const at = (newer: boolean, where: string): Json => (newer ? { [`future_${where}`]: `at-${where}` } : {})

const stack = (newer: boolean, id: string, panelIds: string[]): Json =>
  ({ type: 'tabs', id, panelIds, activeIndex: 0, ...at(newer, id) })

const zone = (newer: boolean, position: string, layout: Json | null): Json =>
  ({ position, visible: true, size: 240, layout, ...at(newer, `zone-${position}`) })

const dockState = (newer: boolean, prefix: string, center: Json): Json => ({
  ...at(newer, `${prefix}-dockState`),
  zones: {
    ...at(newer, `${prefix}-zones`),
    left: zone(newer, 'left', stack(newer, `${prefix}-left-stack`, [])),
    right: zone(newer, 'right', null),
    bottom: zone(newer, 'bottom', null),
    center: zone(newer, 'center', center),
  },
})

const node = (newer: boolean, id: string, panelId: string): Json => ({
  id, zOrder: 0, creationIndex: 0,
  origin: { x: 10, y: 20, ...at(newer, `${id}-origin`) },
  size: { width: 300, height: 200, ...at(newer, `${id}-size`) },
  preMaximizeOrigin: { x: 0, y: 0, ...at(newer, `${id}-preMaxOrigin`) },
  preMaximizeSize: { width: 1, height: 1, ...at(newer, `${id}-preMaxSize`) },
  dockLayout: {
    type: 'split', id: `${id}-split`, direction: 'vertical', ratios: [0.5, 0.5], ...at(newer, `${id}-split`),
    children: [stack(newer, `${id}-stack-a`, [panelId]), stack(newer, `${id}-stack-b`, [])],
  },
  ...at(newer, id),
})

const section = (newer: boolean, id: string, members: string[]): Json => ({
  id, name: `Section ${id}`, colorKey: 'blue', appearance: 'outline', memberNodeIds: members,
  bounds: { x: 0, y: 0, w: 500, h: 400, ...at(newer, `${id}-bounds`) },
  ...at(newer, id),
})

const browserTab = (newer: boolean, id: string): Json =>
  ({ id, url: `https://example.test/${id}`, title: id, ...at(newer, id) })

const pdfPagesWindow = (newer: boolean, prefix: string): Json => ({
  layout: 'grid', size: 200, bounds: { x: 1, y: 2, width: 3, height: 4, ...at(newer, `${prefix}-pdf-bounds`) },
  ...at(newer, `${prefix}-pdf-window`),
})

const search = (newer: boolean, prefix: string): Json => ({
  workspaceId: 'ws-1', query: 'needle', mode: 'text', ...at(newer, `${prefix}-search`),
  results: { hits: [], stats: { files: 0 } },
})

export function workspaceFile(newer: boolean): Json {
  return {
    version: 1, name: 'Shared', color: '#336699', ...at(newer, 'workspace'),
    dockState: dockState(newer, 'ws', {
      type: 'split', id: 'ws-root', direction: 'horizontal', ratios: [0.3, 0.7], ...at(newer, 'ws-root'),
      children: [stack(newer, 'ws-stack-browser', ['browser']), stack(newer, 'ws-stack-canvas', ['canvas'])],
    }),
    panels: {
      browser: {
        type: 'browser', title: 'Browser', activeTabId: 'tab-1', ...at(newer, 'panel-browser'),
        tabs: [browserTab(newer, 'tab-1'), browserTab(newer, 'tab-2')],
      },
      pdf: { type: 'document', title: 'a.pdf', filePath: 'a.pdf', documentType: 'pdf', pdfPagesWindow: pdfPagesWindow(newer, 'ws'), ...at(newer, 'panel-pdf') },
      search: { type: 'search', title: 'Search', search: search(newer, 'ws'), ...at(newer, 'panel-search') },
      canvas: { type: 'canvas', title: 'Canvas', ...at(newer, 'panel-canvas') },
    },
    canvases: {
      canvas: {
        id: 'canvas', zoomLevel: 1, ...at(newer, 'canvas'),
        viewportOffset: { x: 0, y: 0, ...at(newer, 'canvas-viewport') },
        sections: [section(newer, 'section-1', ['node-1']), section(newer, 'section-2', ['node-2'])],
        canvasNodes: { 'node-1': node(newer, 'node-1', 'pdf'), 'node-2': node(newer, 'node-2', 'search') },
      },
    },
    mediaTranscripts: { 'talk.mp4': 'talk.vtt' },
  }
}

const codingAgentRun = (newer: boolean, prefix: string): Json => ({
  id: `${prefix}-run`, agentId: 'claude-code', panelId: 'term', ownerPanelId: 'chat', prompt: 'Do it', createdAt: 1,
  followUps: [
    { prompt: 'And this', sentAt: 2, ...at(newer, `${prefix}-followUp-1`) },
    { prompt: 'And that', sentAt: 3, ...at(newer, `${prefix}-followUp-2`) },
  ],
  ...at(newer, `${prefix}-run`),
})

const agentSession = (newer: boolean, prefix: string): Json =>
  ({ agentId: 'claude-code', sessionId: `${prefix}-session`, cwd: '/work', ...at(newer, `${prefix}-agentSession`) })

const panelState = (newer: boolean, id: string): Json => ({
  id, type: 'browser', title: id, isDirty: false, owner: null, creatorActorId: 'human:one', activeTabId: `${id}-tab`,
  tabs: [browserTab(newer, `${id}-tab`)],
  workerIdentity: { actorId: 'agent:one', displayName: 'One', ...at(newer, `${id}-workerIdentity`) },
  pdfPagesWindow: pdfPagesWindow(newer, id),
  search: search(newer, id),
  agentSession: agentSession(newer, id),
  codingAgentRun: codingAgentRun(newer, id),
  codingAgentLaunch: { runId: `${id}-run`, agentId: 'claude-code', prompt: 'Do it', ownerPanelId: 'chat', ...at(newer, `${id}-launch`) },
  ...at(newer, `panelState-${id}`),
})

const dockWindow = (newer: boolean, name: string): Json => ({
  workspaceId: 'ws-1', ...at(newer, `window-${name}`),
  bounds: { x: 0, y: 0, width: 800, height: 600, ...at(newer, `window-${name}-bounds`) },
  dockState: dockState(newer, name, stack(newer, `${name}-center-stack`, [`${name}-panel`])),
  panels: { [`${name}-panel`]: panelState(newer, `${name}-panel`) },
  terminalCwds: { [`${name}-panel`]: '/work' },
  canvasStates: {
    [`${name}-canvas`]: {
      zoomLevel: 1, ...at(newer, `${name}-canvasState`),
      viewportOffset: { x: 0, y: 0, ...at(newer, `${name}-canvasState-viewport`) },
      sections: [section(newer, `${name}-section`, [`${name}-node`])],
      nodes: { [`${name}-node`]: node(newer, `${name}-node`, `${name}-panel`) },
    },
  },
})

export function sessionFile(newer: boolean): Json {
  return {
    version: 1, workspaceId: 'ws-1', ...at(newer, 'session'),
    panels: {
      term: {
        panelId: 'term', workingDirectory: '/work', ...at(newer, 'session-term'),
        agentSession: agentSession(newer, 'term'),
        codingAgentRun: codingAgentRun(newer, 'term'),
      },
      editor: { panelId: 'editor', unsavedContent: 'draft', ...at(newer, 'session-editor') },
    },
    dockWindows: [dockWindow(newer, 'first'), dockWindow(newer, 'second')],
    worktrees: [
      { id: 'wt-1', path: '/work/.wt/1', color: '#f00', ...at(newer, 'wt-1') },
      { id: 'wt-2', path: '/work/.wt/2', color: '#0f0', ...at(newer, 'wt-2') },
    ],
    connection: {
      kind: 'server', runtimeId: 'rt-1', host: 'server.test', user: 'me', remotePath: '/srv/work', ...at(newer, 'connection'),
      addresses: [
        { host: 'server.test', user: 'me', port: 22, ...at(newer, 'address-1') },
        { host: 'server.lan', user: 'me', port: 2222, ...at(newer, 'address-2') },
      ],
    },
  }
}

const chat = (newer: boolean, id: string): Json => ({
  id, title: `Chat ${id}`, createdAt: 1, updatedAt: 2, lastMessageAt: 3, ...at(newer, `chat-${id}`),
  model: { provider: 'custom-1', model: 'm-1', method: 'custom', endpointName: 'Lab', ...at(newer, `${id}-model`) },
})

export function chatsFile(newer: boolean): Json {
  return {
    version: 1, ...at(newer, 'chats'), watchedChatId: 'voice',
    chats: [
      chat(newer, 'typed'),
      {
        ...chat(newer, 'worker'), workerManaged: true,
        workerIdentity: { actorId: 'agent:pi:w', displayName: 'Worker', ...at(newer, 'worker-identity') },
      },
      {
        ...chat(newer, 'voice'),
        voice: {
          thinkingLevel: null, createdVia: 'key', lastActiveAt: 1, overviewAutoOpened: false, ...at(newer, 'voice'),
          model: { provider: 'p', id: 'v-1', ...at(newer, 'voice-model') },
          interrupted: { at: 5, lastUserMessage: 'hi', ...at(newer, 'voice-interrupted') },
          lastGuardedCall: { toolName: 'write', argsHash: 'abc', ...at(newer, 'voice-guarded') },
        },
      },
    ],
  }
}
