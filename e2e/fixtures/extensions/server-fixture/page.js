/* global window, document, fetch, WebSocket, URL, location -- the panel's page, run in its webview, not the app's code */
// The server fixture's page (Always-On Server Test Plan §4.11), plain JS served by its own
// program. Everything it learns goes on the root's data-* attributes for the tests to read:
//   data-build         the build marker baked into its files (build.js: a or b)
//   data-program       its program's answer to ./where (pid, working folder, API port)
//   data-write-result  Write: cate.storage.set, then the key read back (set answers nothing)
//   data-api-attempts  API check: how many presses its handler took, counted before it asks
//                      the program (Always-On Server Fixes T-E-23.3.16)
//   data-api-check     API check: the program's answer to ./api-check
//   data-echo          Echo: what the program's WebSocket echo sent back
//   data-read-result   Read: the answer to cate.workspace.read of server-fixture-read.txt, as given
//                      (the file's text, or the refusal: { error: "scope-denied", method })
// Every URL is relative to the panel's route (/ext/<token>/), never root-absolute.
const host = window["{{brand.pinned.extensionGlobal}}"]
const root = document.querySelector("[data-panel]")
const show = (name, value) => { root.dataset[name] = JSON.stringify(value === undefined ? null : value) }
const settle = promise => promise.then(value => value, error => ({ ok: false, error: String((error && error.message) || error) }))
const getJson = url => fetch(url).then(response => response.json())

root.dataset.build = window.serverFixtureBuild || ""
document.querySelector("[data-build-text]").textContent = `Build ${root.dataset.build}`

document.querySelector("[data-write]").addEventListener("click", async () => {
  await settle(host.storage.set("page-write", "written-by-page"))
  show("writeResult", await settle(host.storage.get("page-write")))
})
document.querySelector("[data-api-check]").addEventListener("click", async () => {
  root.dataset.apiAttempts = String(Number(root.dataset.apiAttempts || 0) + 1)
  show("apiCheck", await settle(getJson("./api-check?value=checked-by-program")))
})
document.querySelector("[data-read]").addEventListener("click", async () => {
  show("readResult", await settle(host.workspace.read("server-fixture-read.txt")))
})
document.querySelector("[data-echo]").addEventListener("click", () => {
  const socket = new WebSocket(new URL("./echo", location.href).href.replace(/^http/, "ws"))
  socket.onopen = () => socket.send("ping")
  socket.onmessage = event => { show("echo", String(event.data)); socket.close() }
  socket.onerror = () => show("echo", { ok: false, error: "socket error" })
})

settle(getJson("./where")).then(program => {
  show("program", program)
  root.dataset.loaded = "true"
  host.panel.ready()
})
