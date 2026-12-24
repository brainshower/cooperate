// Fixture extensions (Extensions Test Plan §3). The same manifests back the
// unit tests here and the folders the end-to-end fixtures install.

import { checkManifest, type ExtensionDeclaration, type ManifestProbe } from '../extensionDeclaration'

/** A probe for a folder that holds every file a manifest names. */
export const completeFolder: ManifestProbe = { fileExists: () => true, dirExists: () => true, exportsUpgrade: () => true }

/** One kind `board`; records `note` and `group`; a same-item link. Format 1. */
export const NOTES_MANIFEST = {
  id: 'notes-fixture', name: 'Notes Fixture', icon: 'note-pencil',
  whenToUse: 'Loose notes that belong together but aren\'t tasks yet. One board per topic.',
  howTo: 'Press + Note to add a note.',
  panels: [{ id: 'board', label: 'Notes Fixture' }],
  cateApi: ['workspace.read', 'ui.notify'],
  data: {
    formatVersion: 1,
    newItemsIn: 'workspace',
    sample: 'sample',
    itemKinds: {
      board: { label: 'board', plural: 'boards', actions: ['new', 'open', 'rename', 'archive', 'delete'], records: ['note', 'group'] },
    },
    recordKinds: {
      note: { label: 'note', plural: 'notes',
        fields: {
          color: { meaning: 'Paper color', type: 'choice', allowed: ['yellow', 'pink', 'blue', 'green'] },
          x: { meaning: 'Position on the board, across', type: 'number', required: true },
          y: { meaning: 'Position on the board, down', type: 'number', required: true },
          w: { meaning: 'Width', type: 'number', min: 80, max: 600 },
          tags: { meaning: 'Labels', type: 'list', of: 'text' },
          done: { meaning: 'Dealt with', type: 'yesno' },
          group: { meaning: 'The group it belongs to', type: 'link', to: { kind: 'group', scope: 'same-item' } },
          picture: { meaning: 'A picture on the note', type: 'file' },
        },
        body: { meaning: 'The note\'s text', type: 'markdown', required: true } },
      group: { label: 'group', plural: 'groups',
        fields: {
          name: { meaning: 'The group\'s name', type: 'text', required: true },
          color: { meaning: 'Tint', type: 'choice', allowed: ['blue', 'pink', 'green', 'gray'] },
        } },
    },
  },
} as const

/** The format-2 variant: notes gain a `due` date, with an upgrade. */
export const NOTES_V2_MANIFEST = {
  ...NOTES_MANIFEST,
  data: {
    ...NOTES_MANIFEST.data,
    formatVersion: 2,
    upgrade: 'upgrade.js',
    recordKinds: {
      ...NOTES_MANIFEST.data.recordKinds,
      note: { ...NOTES_MANIFEST.data.recordKinds.note,
        fields: { ...NOTES_MANIFEST.data.recordKinds.note.fields, due: { meaning: 'When it is due', type: 'date' } } },
    },
  },
} as const

/** Kinds `pipeline` and `contact-list`; an other-item link from a deal to a person. */
export const TRACKER_MANIFEST = {
  id: 'tracker-fixture', name: 'Tracker Fixture', icon: 'address-book',
  whenToUse: 'Deals moving through stages, and the people involved.',
  panels: [{ id: 'tracker', label: 'Tracker Fixture' }],
  cateApi: [],
  data: {
    itemKinds: {
      pipeline: { label: 'pipeline', plural: 'pipelines', actions: ['new', 'open', 'rename', 'archive', 'delete'], records: ['deal', 'stage'] },
      'contact-list': { label: 'contact list', plural: 'contact lists', actions: ['new', 'open', 'rename', 'archive', 'delete'], records: ['person', 'company'] },
    },
    recordKinds: {
      deal: { label: 'deal', plural: 'deals',
        fields: {
          name: { meaning: 'What the deal is called', type: 'text', required: true },
          value: { meaning: 'Value in dollars', type: 'number', min: 0 },
          closes: { meaning: 'Expected close date', type: 'date' },
          stage: { meaning: 'The stage it is in', type: 'link', to: { kind: 'stage', scope: 'same-item' } },
          contact: { meaning: 'Who we deal with', type: 'link', to: { kind: 'person', scope: 'other-item', itemKind: 'contact-list' } },
        } },
      stage: { label: 'stage', plural: 'stages', fields: { name: { meaning: 'The stage\'s name', type: 'text', required: true } } },
      person: { label: 'person', plural: 'people',
        fields: {
          name: { meaning: 'Full name', type: 'text', required: true },
          company: { meaning: 'Where they work', type: 'link', to: { kind: 'company', scope: 'same-item' } },
        } },
      company: { label: 'company', plural: 'companies', fields: { name: { meaning: 'The company\'s name', type: 'text', required: true } } },
    },
  },
} as const

/** A single kind with no records; reads deals and notes, changes deals. */
export const DASHBOARD_MANIFEST = {
  id: 'dashboard-fixture', name: 'Dashboard Fixture', icon: 'chart-bar',
  whenToUse: 'One view of the deals and notes across the workspace.',
  panels: [{ id: 'dashboard', label: 'Dashboard Fixture' }],
  cateApi: [],
  data: { itemKinds: { dashboard: { label: 'dashboard', plural: 'dashboards', actions: ['open'], single: true } } },
  reads: [{ extension: 'tracker-fixture', kinds: ['deal'] }, { extension: 'notes-fixture', kinds: ['note'] }],
  changes: [{ extension: 'tracker-fixture', kinds: ['deal'] }],
} as const

/** Runs its own program. */
export const SERVER_MANIFEST = {
  id: 'server-fixture', name: 'Server Fixture', icon: 'hard-drives',
  whenToUse: 'A fixture that runs its own program.',
  panels: [{ id: 'main', label: 'Server Fixture' }],
  server: { command: 'node server.js' },
  data: { itemKinds: { log: { label: 'log', plural: 'logs', actions: ['new', 'open', 'rename', 'archive', 'delete'], records: ['line'] } },
    recordKinds: { line: { label: 'line', plural: 'lines', fields: {} } } },
} as const

/** Loads, then throws. */
export const BROKEN_MANIFEST = {
  id: 'broken-fixture', name: 'Broken Fixture', icon: 'bug',
  whenToUse: 'A fixture whose panel throws on load.',
  panels: [{ id: 'main', label: 'Broken Fixture' }],
  data: { itemKinds: { thing: { label: 'thing', plural: 'things', actions: ['new', 'open', 'rename', 'archive', 'delete'], records: [] } } },
} as const

/** Several problems at once (its folder also has no index.html). */
export const INVALID_MANIFEST = {
  id: 'invalid-fixture', name: 'Invalid Fixture',
  whenToUse: 'A fixture that fails the checks.',
  panels: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
  cateApi: ['terminal'],
  data: {
    formatVersion: 2,
    itemKinds: { board: { actions: ['new', 'open', 'delete-by-agent'], records: ['note', 'ghost'] } },
    recordKinds: {
      note: { fields: {
        color: { meaning: 'Paper color', type: 'choice', allowed: [] },
        id: { meaning: 'Mine', type: 'text' },
        w: { meaning: 'Width', type: 'number', min: 600, max: 80 },
      } },
    },
  },
} as const

/** Things in groups, moved by dragging (Drag and Drop Test Plan §4.1.4): a thing's place is its
 *  group (a link to the group's record) and its order in it, which cannot go below 0. */
export const DRAG_MANIFEST = {
  id: 'drag-fixture', name: 'Drag Fixture', icon: 'squares-four',
  whenToUse: 'A fixture whose things are dragged between groups.',
  panels: [{ id: 'groups', label: 'Drag Fixture' }],
  cateApi: [],
  data: {
    itemKinds: {
      set: { label: 'set', plural: 'sets', actions: ['new', 'open', 'rename', 'archive', 'delete'], records: ['thing', 'group'] },
    },
    recordKinds: {
      thing: { label: 'thing', plural: 'things',
        fields: {
          name: { meaning: 'What the thing is called', type: 'text', required: true },
          group: { meaning: 'The group it is in', type: 'link', required: true, to: { kind: 'group', scope: 'same-item' } },
          order: { meaning: 'Its place in the group, lowest first', type: 'number', required: true, min: 0 },
        } },
      group: { label: 'group', plural: 'groups',
        fields: {
          name: { meaning: 'The group\'s name', type: 'text', required: true },
          order: { meaning: 'Its place among the groups, lowest first', type: 'number', required: true },
        } },
    },
  },
} as const

export const FIXTURE_MANIFESTS = { 'notes-fixture': NOTES_MANIFEST, 'tracker-fixture': TRACKER_MANIFEST, 'dashboard-fixture': DASHBOARD_MANIFEST, 'server-fixture': SERVER_MANIFEST, 'broken-fixture': BROKEN_MANIFEST } as const

/** The checked declaration of a manifest that must be valid. */
export function declarationOf(manifest: unknown): ExtensionDeclaration {
  const { declaration, problems } = checkManifest(manifest, completeFolder)
  if (!declaration) throw new Error(`fixture manifest is invalid: ${JSON.stringify(problems)}`)
  return declaration
}
