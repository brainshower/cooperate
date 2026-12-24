// Reaches the host API only through the global the registry names: the
// installer of this fixture (fixtures/extensions.ts) fills the brand token
// below, as seeding fills the extension skills' code. The page draws what the
// host answered, then says it is on screen.
import { useEffect, useState } from "react"
import { createRoot } from "react-dom/client"

const host = window["{{brand.pinned.extensionGlobal}}"]

function App() {
  const [version, setVersion] = useState(null)
  useEffect(() => { host.version().then(setVersion) }, [])
  useEffect(() => { if (version !== null) host.panel.ready() }, [version])
  return (
    <div data-panel="host-global" data-loaded={version !== null ? "true" : "false"} data-version={version ?? ""} data-panel-id={host.panel.id}>
      <h1>Host API version {version ?? "…"}</h1>
    </div>
  )
}

createRoot(document.getElementById("root")).render(<App />)
