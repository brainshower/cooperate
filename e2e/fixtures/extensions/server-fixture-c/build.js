/* global window, document -- part of the panel's page, run in its webview */
// The build marker baked into this copy of the fixture's files (variant c), and variant c's
// Open link button: it asks the host to open the link in the Link field (a person's click, so
// `links.open` is the first call its handler makes) and shows the answer on the root as
// data-link-result (the last one) and data-link-answers (how many).
window.serverFixtureBuild = "c"

const linkHost = window["{{brand.pinned.extensionGlobal}}"]
const linkRoot = document.querySelector("[data-panel]")
document.querySelector("[data-open-link]").addEventListener("click", async () => {
  const answer = await linkHost.links.open(document.querySelector("[data-link-field]").value)
    .then(value => value, error => ({ ok: false, error: String((error && error.message) || error) }))
  linkRoot.dataset.linkResult = JSON.stringify(answer === undefined ? null : answer)
  linkRoot.dataset.linkAnswers = String(Number(linkRoot.dataset.linkAnswers || 0) + 1)
})
