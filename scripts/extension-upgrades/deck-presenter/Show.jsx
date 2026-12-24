import { useEffect, useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import { Button } from "@/components/ui/button"
import { createPresenter } from "./engine.js"
import { loadSettings, saveSettings } from "./data.js"

const host = window.cooperate
function Show() {
  const surface = useRef(null), player = useRef(null), position = useRef(0), generation = useRef(0)
  const [problem, setProblem] = useState(""), [notice, setNotice] = useState("")
  async function refresh() {
    const turn = ++generation.current
    try {
      const context = await host.panel.context()
      if (!context.item) throw new Error("No show is open.")
      const {id, settings} = context.item
      const reply = await host.actions.call("present-deck")
      if (!reply.ok) throw new Error(reply.message)
      const options = await loadSettings(id, settings)
      if (turn !== generation.current || !surface.current) return
      const deck = reply.result
      for (const media of Object.values(deck.media)) media.bytes = Uint8Array.from(media.bytes)
      const old = player.current?.slide ?? position.current
      position.current = Math.min(old, deck.slides.length - 1)
      player.current?.destroy()
      player.current = createPresenter(surface.current, deck, options, value => saveSettings(id, value).catch(e => setProblem(e.message)), [], {slide: position.current, focus: !player.current})
      setNotice(position.current < old ? "That slide is gone. Showing the last slide." : "")
      setProblem("")
    } catch (error) {
      if (turn !== generation.current) return
      if (player.current) { position.current = player.current.slide; player.current.destroy(); player.current = null }
      setProblem(error.message)
    } finally { if (turn === generation.current) host.panel.ready() }
  }
  useEffect(() => {
    void refresh()
    const off = host.data.onChange(() => void refresh())
    return () => { ++generation.current; off(); player.current?.destroy() }
  }, [])
  return <div className="flex h-screen flex-col"><div className="flex items-center justify-end gap-2 p-1">
    {notice && <span role="status">{notice}</span>}<Button size="sm" variant="ghost" onClick={refresh}>Refresh</Button></div>
    {problem && <p role="alert">{problem}</p>}<div className="relative min-h-0 flex-1" ref={surface}/></div>
}
createRoot(document.getElementById("root")).render(<Show/>)
