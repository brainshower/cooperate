// Everything the panel reads and saves goes through window.{{brand.pinned.extensionGlobal}}.data: the same
// commands the agent has, made as the user. Nothing here touches files.
/* global window, setTimeout, clearTimeout */
import { useCallback, useEffect, useState } from "react"

const {{brand.pinned.extensionGlobal}} = window.{{brand.pinned.extensionGlobal}}

export const EXTENSION = "reading-shelf"

// What the user sees for each allowed value of a book's status.
export const STATUS = { "to-read": "To read", reading: "Reading", finished: "Finished" }

// A refusal is not thrown by the host: the call resolves to { ok: false, code, message }.
export async function data(command, args) {
  const result = await {{brand.pinned.extensionGlobal}}.data[command](args)
  if (result && result.ok === false) {
    const error = new Error(result.message)
    error.code = result.code
    throw error
  }
  return result
}

// Every record of a kind: in one item ({ item, kind }) or across the
// extension's items ({ extension, kind }). Lists come in pages.
export async function everyRecord(args) {
  const records = []
  let cursor = null
  do {
    const page = await data("records", { ...args, limit: 200, ...(cursor ? { cursor } : {}) })
    records.push(...page.records)
    cursor = page.nextCursor
  } while (cursor)
  return records
}

let shown = false

// Loads what a view shows and keeps it current. `load` must be stable (wrap it
// in useCallback). Returns { status, value, message, reload, save, problem, marked }.
export function useLoaded(load) {
  const [state, setState] = useState({ status: "loading" })
  const [problem, setProblem] = useState(null)
  const [marked, setMarked] = useState([])

  const reload = useCallback(async () => {
    try {
      setState({ status: "ready", value: await load() })
    } catch (error) {
      setState({ status: "error", message: error.message })
    }
    // The first render with real content is on screen: tell the frame once.
    if (!shown) {
      shown = true
      {{brand.pinned.extensionGlobal}}.panel.ready()
    }
  }, [load])

  useEffect(() => {
    setState({ status: "loading" })
    reload()
    let timer
    // Every change to the open item arrives here, whoever made it: this panel,
    // the agent, another extension or a hand edit. Reload, and mark for a
    // moment what the agent changed.
    const stop = {{brand.pinned.extensionGlobal}}.data.onChange(({ changes, by }) => {
      reload()
      if (by.kind !== "agent") return
      setMarked(changes.map(change => change.record).filter(Boolean))
      clearTimeout(timer)
      timer = setTimeout(() => setMarked([]), 2500)
    })
    return () => {
      stop()
      clearTimeout(timer)
    }
  }, [reload])

  // Saving doesn't reload: the change comes back through onChange.
  const save = useCallback(async (command, args) => {
    try {
      const result = await data(command, args)
      setProblem(null)
      return result
    } catch (error) {
      setProblem(error.message)
      return null
    }
  }, [])

  return { ...state, reload, save, problem, marked }
}
