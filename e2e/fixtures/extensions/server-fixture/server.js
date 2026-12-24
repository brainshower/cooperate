/* eslint-disable @typescript-eslint/no-require-imports, no-undef -- a plain Node program the extension runs, not the app's code */
// The server fixture's own program (Always-On Server Test Plan §4.11). With `server` in the
// manifest every panel request comes here, so it serves the page as well as:
//   /health      the ready check
//   /where       which process this is: pid, working folder, the API port it was given
//   /api-check   calls the API it was given with its token (storage.set of ?value=, then get)
//   /requests    how many /api-check requests it has had (Always-On Server Fixes T-E-23.3.16)
//   /echo        a WebSocket echo
// It listens on loopback only and never hands out its token.
const http = require("http")
const crypto = require("crypto")
const fs = require("fs")
const path = require("path")

const API = process.env["{{brand.pinned.envPrefix}}API"] || ""
const TOKEN = process.env["{{brand.pinned.envPrefix}}TOKEN"] || ""
const FILES = { "/": "index.html", "/index.html": "index.html", "/page.js": "page.js", "/build.js": "build.js" }
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8" }

function sendJson(response, status, value) {
  response.writeHead(status, { "content-type": "application/json" })
  response.end(JSON.stringify(value))
}

/** One call to the API this program was given: `{ method, args }` with its bearer; the answer's `result`. */
function invoke(method, args) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ method, args })
    const request = http.request(API, { method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), authorization: `Bearer ${TOKEN}` } }, response => {
      let text = ""
      response.setEncoding("utf8")
      response.on("data", chunk => { text += chunk })
      response.on("end", () => {
        try { const parsed = JSON.parse(text); resolve(parsed && typeof parsed === "object" && "result" in parsed ? parsed.result : parsed) } catch { resolve({ status: response.statusCode, text }) }
      })
    })
    request.on("error", reject)
    request.end(body)
  })
}

async function apiCheck(value) {
  try {
    const set = await invoke("cate.storage.set", { key: "api-check", value })
    const read = await invoke("cate.storage.get", { key: "api-check" })
    return { ok: read === value, value: read, set }
  } catch (error) {
    return { ok: false, error: String(error && error.message) }
  }
}

let apiCheckRequests = 0

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://127.0.0.1")
  if (url.pathname === "/requests") { sendJson(response, 200, { apiCheck: apiCheckRequests }); return }
  if (url.pathname === "/health") { response.writeHead(200, { "content-type": "text/plain" }); response.end("ok"); return }
  if (url.pathname === "/where") {
    sendJson(response, 200, { pid: process.pid, cwd: process.cwd(), apiPort: API ? Number(new URL(API).port) : null })
    return
  }
  if (url.pathname === "/api-check") { apiCheckRequests += 1; sendJson(response, 200, await apiCheck(url.searchParams.get("value") || "")); return }
  const file = FILES[url.pathname]
  if (!file) { response.writeHead(404, { "content-type": "text/plain" }); response.end("not found"); return }
  response.writeHead(200, { "content-type": TYPES[path.extname(file)] })
  response.end(fs.readFileSync(path.join(__dirname, file)))
})

/** One WebSocket frame from the server (never masked). */
function frame(opcode, payload) {
  const length = payload.length
  const head = length < 126 ? Buffer.from([0x80 | opcode, length])
    : length < 65536 ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 0xff])
      : Buffer.concat([Buffer.from([0x80 | opcode, 127]), Buffer.alloc(4), Buffer.from([length >>> 24, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff])])
  return Buffer.concat([head, payload])
}

// The echo: each text or binary message comes back as it was; a ping gets a pong, a close a close.
server.on("upgrade", (request, socket) => {
  const key = request.headers["sec-websocket-key"]
  if (new URL(request.url, "http://127.0.0.1").pathname !== "/echo" || !key) { socket.destroy(); return }
  const accept = crypto.createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64")
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
  let buffered = Buffer.alloc(0)
  socket.on("data", chunk => {
    buffered = Buffer.concat([buffered, chunk])
    for (;;) {
      if (buffered.length < 2) return
      const opcode = buffered[0] & 0x0f
      const masked = (buffered[1] & 0x80) !== 0
      let length = buffered[1] & 0x7f
      let offset = 2
      if (length === 126) { if (buffered.length < 4) return; length = buffered.readUInt16BE(2); offset = 4 }
      else if (length === 127) { if (buffered.length < 10) return; length = Number(buffered.readBigUInt64BE(2)); offset = 10 }
      const mask = masked ? buffered.subarray(offset, offset + 4) : null
      if (masked) offset += 4
      if (buffered.length < offset + length) return
      const payload = Buffer.from(buffered.subarray(offset, offset + length))
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4]
      buffered = buffered.subarray(offset + length)
      if (opcode === 0x1 || opcode === 0x2) socket.write(frame(opcode, payload))
      else if (opcode === 0x9) socket.write(frame(0xa, payload))
      else if (opcode === 0x8) { socket.end(frame(0x8, payload)); return }
    }
  })
  socket.on("error", () => socket.destroy())
})

server.listen(Number(process.env.PORT), "127.0.0.1")
