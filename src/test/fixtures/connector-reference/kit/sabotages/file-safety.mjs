// Mistakes in how every engine puts its copy in place, one at a time. Each must be caught.
// `find` must appear exactly once in its file.
const F = 'kit/file-safety.mjs'
export default [
  { format: 'all', name: 'a copy replaces the file before it\'s on the disk', file: F, find: 'export function replaceWith(tmp, p) { syncFile(tmp); renameSync(tmp, p)', replace: 'export function replaceWith(tmp, p) { renameSync(tmp, p)' },
  { format: 'all', name: 'the swap isn\'t on the disk when the write says it\'s done', file: F, find: 'renameSync(tmp, p); syncDir(dirname(p)) }', replace: 'renameSync(tmp, p) }' },
  { format: 'all', name: 'a new file is put in place before it\'s on the disk', file: F, find: 'export function placeNew(tmp, p) { syncFile(tmp); linkSync(tmp, p)', replace: 'export function placeNew(tmp, p) { linkSync(tmp, p)' },
]
