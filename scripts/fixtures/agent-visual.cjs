// Loaded by Electron's -r before the isolated driver's main entry. Only the data
// is simulated. Native agent cards, panes, speech capture and tooltips still render.
/* global require, process */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Electron preload
const { ipcMain } = require('electron')
if (!process.env.CATE_APP_DRIVER_SANDBOX) throw new Error('Agent fixtures need an isolated copy')

const now = Date.now()
const artifacts = ['Launch calendar', 'Route comparison'].map((label, index) => ({
  id: 'art_00000' + index, label, folder: 'sample-' + index, file: 'index.html', kind: 'html',
  ready: index === 1, open: false, kept: false, creatorChat: null,
  createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
}))
const fake = new Map([
  ['auth:status', () => [{ id: 'scroll-fixture', connected: true }]],
  ['auth:verify', () => ({ id: 'scroll-fixture', health: 'ok' })],
  ['voice:keyStatus', () => ({ deepgram: 'stored', groq: 'missing' })],
  ['voice:micAccess', () => 'granted'],
  ['voice:requestMicAccess', () => 'granted'],
  ['voice:start', () => null],
  ['voice:audio', () => null],
  ['voice:release', () => null],
  ['voice:finalize', () => ({ transcript: 'Please check the total.', service: 'deepgram',
    model: 'nova-3', audioMs: 1800, finalizeMs: 40 })],
  ['artifact:list', () => artifacts],
  ['extension:item', (_event, { itemId: id }) => id === 'itm_123abc' ? {
    id, extension: 'sticky-board', name: 'Review notes', kind: 'board', savedIn: 'workspace',
    path: 'review-notes', archived: false, missing: false, readOnly: null,
  } : null],
])

// The harness seeds a transcript in memory. Simulate the chat list change
// a server sends after archival without adding an Archive control.
const archivedId = 'archived-trip'
const archived = { id: archivedId, title: 'Route planning', createdAt: now - 1200000,
  updatedAt: now, lastMessageAt: now, archivedAt: now, workerManaged: true }
const lists = new Map()
fake.set('project:chatsLoad', (_event, root) => lists.get(root) ?? [archived])
fake.set('project:chatsSave', (event, root, chats) => {
  // Use the harness's read-only reopen path. Once hosted, restore the
  // original ordinary chat metadata, including the saved timeline.
  const opened = chats.find(chat => chat.id === archivedId && chat.hostPanelId && !chat.timeline)
  lists.set(root, chats.map(chat => chat === opened ? { ...chat, timeline: true, workerManaged: false } : chat))
  if (opened) event.sender.send('project:chatsChanged', root)
})
fake.set('project:timelineLoad', (_event, _root, chatId) => chatId !== archivedId ? null : {
  v: 1, chatId, summaries: {}, sentThrough: 6, judgedThrough: 6, combinedThrough: 0, failures: { count: 0 },
  entries: ['Comparing the two routes', 'Scheduling the trip'].map((label, i) => ({
    id: 'part-' + i, start: 1 + i * 3, startEntryId: 'u' + i * 3, label, startedAt: now - (2 - i) * 600000,
  })),
})
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (name, handler) => handle(name, fake.get(name) ?? handler)
