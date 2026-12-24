// Format 2 adds a `due` date to notes. Notes saved before it have none, so
// every record passes through as it is.
export function upgrade(fromVersion, item) {
  return item
}
