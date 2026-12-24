import type { MapOperation } from './maps'
/** Every public operation has one CLI spelling; renderer-only read marks stay out. */
export const MAP_COMMANDS = {
  create: { fields: ['name'], options: ['at', 'visibility', 'description'] },
  list: { fields: [], options: ['archived'] },
  show: { fields: ['map'], options: ['depth', 'format', 'archived'] },
  open: { fields: [], options: ['path'], required: ['path'] },
  read: { fields: ['id'], options: ['from', 'depth', 'archived'] },
  search: { fields: ['map'], options: ['query', 'archived'], required: ['query'] },
  add: { fields: [], options: ['parent', 'title', 'body', 'after'], required: ['parent', 'title'] },
  edit: { fields: ['id'], options: ['title', 'body', 'if-version'] },
  move: { fields: ['id'], options: ['ids', 'parent', 'position', 'after', 'if-version', 'if-versions'] },
  uncomment: { fields: ['id'], options: ['index', 'timestamp', 'author', 'text'], required: ['index', 'timestamp'] },
  comment: { fields: ['id', 'text'], options: [] },
  link: { fields: ['a', 'b'], options: ['note'] }, unlink: { fields: ['a', 'b'], options: [] },
  archive: { fields: ['id'], options: [] }, restore: { fields: ['id'], options: [] }, delete: { fields: ['id'], options: [] },
  apply: { fields: ['ops'], options: [] }, changes: { fields: [], options: ['since', 'limit'] }, release: { fields: [], options: ['to', 'note', 'role', 'model'] },
  seen: { fields: ['id'], options: [] }, export: { fields: ['map'], options: ['archived'] }, history: { fields: ['map'], options: ['since', 'until'] },
  relocate: { fields: ['map', 'path'], options: ['visibility'] },
  rename: { fields: ['map'], options: ['name'], required: ['name'] }, settings: { fields: ['map'], options: ['visibility', 'unarchive', 'description'] },
  archiveMap: { fields: ['map'], options: [] }, deleteMap: { fields: ['map'], options: [] },
  invite: { fields: ['map'], options: ['actor'], required: ['actor'] }, remove: { fields: ['map'], options: ['actor'], required: ['actor'] },
  join: { fields: ['map'], options: ['narrative'], required: ['narrative'] },
} satisfies Record<MapOperation, { fields: string[]; options: string[]; required?: string[] }>
