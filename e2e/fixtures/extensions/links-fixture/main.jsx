// The Panel Links fixture (Panel Links Test Plan §3): a link box and an Open
// button, standing in for a link in a note. Pressing Open asks the host to open
// what the box holds and writes the answer on the root (`data-answer`, the last
// one; `data-answers`, how many). On load the page also asks to open a link with
// no click, as a panel must not be able to, and writes that answer
// (`data-on-load`). The installer fills the brand token below.
import { useEffect, useState } from "react"
import { createRoot } from "react-dom/client"

const host = window["{{brand.pinned.extensionGlobal}}"]

function App() {
  const [onLoad, setOnLoad] = useState(null)
  const [answers, setAnswers] = useState([])
  useEffect(() => { host.links.open("https://example.test/on-load").then(setOnLoad) }, [])
  useEffect(() => { if (onLoad) host.panel.ready() }, [onLoad])
  const open = async () => {
    const answer = await host.links.open(document.querySelector("#href").value)
    setAnswers(list => [...list, answer])
  }
  return (
    <div data-panel="links" data-loaded={onLoad ? "true" : "false"} data-on-load={JSON.stringify(onLoad)}
      data-answers={answers.length} data-answer={JSON.stringify(answers.at(-1) ?? null)}>
      <input id="href" aria-label="Link" />
      <button id="open" type="button" onClick={open}>Open</button>
    </div>
  )
}

createRoot(document.getElementById("root")).render(<App />)
