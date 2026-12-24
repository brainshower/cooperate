// =============================================================================
// localStorage shim for the test run.
//
// Node 26 ships an experimental `localStorage` global that stays **undefined**
// unless the process is started with `--localstorage-file`. It is a real own
// property of globalThis, so jsdom's environment setup does not install its
// own — which leaves `localStorage` undefined in the jsdom environment too, not
// just in `node`. Anything calling `localStorage.getItem(...)` then fails with
// "Cannot read properties of undefined" rather than the "is not defined" that
// would make the cause obvious.
//
// This is a property of the toolchain, not of the code under test: the same
// suites pass on a Node without the experimental global. Rather than pin a Node
// version or pass a flag that would make tests share one on-disk store, install
// an in-memory Storage when — and only when — the global is missing. A real
// localStorage (a future Node, or a jsdom that got there first) is left alone.
// =============================================================================

function createMemoryStorage(): Storage {
  const entries = new Map<string, string>()
  return {
    get length() {
      return entries.size
    },
    clear: () => {
      entries.clear()
    },
    getItem: (key: string) => (entries.has(key) ? entries.get(key)! : null),
    key: (index: number) => [...entries.keys()][index] ?? null,
    removeItem: (key: string) => {
      entries.delete(key)
    },
    setItem: (key: string, value: string) => {
      entries.set(String(key), String(value))
    },
  } as Storage
}

if (typeof globalThis.localStorage === 'undefined') {
  Object.defineProperty(globalThis, 'localStorage', {
    value: createMemoryStorage(),
    configurable: true,
    writable: true,
  })
}
