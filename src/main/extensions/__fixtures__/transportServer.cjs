/* global require, process, URL, fetch -- this fixture runs in a spawned Node process */
/* eslint-disable @typescript-eslint/no-require-imports -- the extension server fixture is CommonJS */
const http = require('node:http')
const { WebSocketServer } = require('ws')

const authorization = `Bearer ${process.env.COOPERATE_TOKEN}`
const authorized = request => Boolean(process.env.COOPERATE_TOKEN) && request.headers.authorization === authorization

const server = http.createServer(async (request, response) => {
  if (request.url === '/health') return response.end('ready')
  if (!authorized(request)) return response.writeHead(401).end()

  const url = new URL(request.url, 'http://localhost')
  if (url.pathname === '/echo' && request.method === 'POST') {
    response.setHeader('x-echo-query', url.searchParams.get('probe') ?? '')
    request.pipe(response)
    return
  }
  if (url.pathname === '/host') {
    const host = await fetch(process.env.COOPERATE_API, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'cate.workspace.get' }),
    })
    return response.writeHead(host.status, { 'content-type': 'application/json' }).end(await host.text())
  }
  return response.writeHead(404).end()
})

const sockets = new WebSocketServer({ noServer: true })
server.on('upgrade', (request, socket, head) => {
  if (request.url !== '/socket' || !authorized(request)) return socket.destroy()
  sockets.handleUpgrade(request, socket, head, connection => {
    connection.on('message', (data, binary) => connection.send(data, { binary }))
  })
})

server.listen(Number(process.env.PORT), process.env.HOST)
