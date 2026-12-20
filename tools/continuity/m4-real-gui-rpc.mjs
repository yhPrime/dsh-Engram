#!/usr/bin/env node
/**
 * Official DSH Host RPC helper for the isolated M4 real-GUI run.
 *
 * Read-only login: exchanges the one-time URL already printed by the owned
 * isolated host for its scoped cookie. It never prints, stores, or accepts a
 * credential argument. Talks only to 127.0.0.1 origin found in <root>/out.
 *
 * Usage (the default root is this validation's synthetic instance):
 *   node tools/continuity/m4-real-gui-rpc.mjs list
 *   node tools/continuity/m4-real-gui-rpc.mjs state <sessionId>
 *   node tools/continuity/m4-real-gui-rpc.mjs create "<title>" [cwd]
 *   node tools/continuity/m4-real-gui-rpc.mjs rename <sessionId> "<title>"
 * Options: --root <isolated-root> --log <filename-in-out> --json
 *
 * This is an operator-side validation harness, NOT product code. create/rename
 * mutate only the explicitly selected isolated DSH instance. Never point it at
 * the real desktop profile. Only http://127.0.0.1 / localhost and a root under
 * D:/DSH-data/tmp/m4-gui-* are accepted.
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const argv = process.argv.slice(2)
function option(name, fallback) { const i = argv.indexOf(name); if (i < 0) return fallback; const v = argv[i + 1]; if (!v) throw new Error('missing value for ' + name); argv.splice(i, 2); return v }
const root = path.resolve(option('--root', 'D:/DSH-data/tmp/m4-gui-operated-20261220')).replaceAll('\\', '/').replace(/\/+$/, '')
if (!/^[A-Za-z]:\/DSH-data\/tmp\/m4-gui-[^/]+$/.test(root)) throw new Error('refusing root outside D:/DSH-data/tmp/m4-gui-*')
const logName = option('--log', 'gui4-stdout.log')
const json = argv.includes('--json'); if (json) argv.splice(argv.indexOf('--json'), 1)
const [action, ...rest] = argv
if (!['list', 'state', 'create', 'rename'].includes(action)) throw new Error('action must be list|state|create|rename')

const logPath = path.join(root, 'out', logName)
const log = fs.readFileSync(logPath, 'utf8')
const line = log.split(/\r?\n/).find((x) => x.includes('dsh web: '))
if (!line) throw new Error('no local dsh web URL in selected isolated log')
const url = new URL(line.slice(line.indexOf('dsh web: ') + 9).trim())
if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('refusing non-loopback host')
const origin = url.origin
const token = url.searchParams.get('token') || ''
if (!token) throw new Error('local URL carries no bootstrap token')
const redact = (value) => String(value).replaceAll(token, '[REDACTED]').replaceAll(encodeURIComponent(token), '[REDACTED]')

async function authenticate() {
  const res = await fetch(origin + '/?token=' + encodeURIComponent(token), { redirect: 'manual' })
  const cookie = (res.headers.getSetCookie ? res.headers.getSetCookie() : []).map((x) => x.split(';')[0]).join('; ')
  if (!cookie) throw new Error('isolated host authentication failed: HTTP ' + res.status)
  return cookie
}

async function rpc(cookie, endpoint, args) {
  const rpcId = randomUUID()
  const res = await fetch(origin + '/api/' + endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin },
    body: JSON.stringify({ type: 'client-request', rpcId, method: endpoint, payload: { args } }),
  })
  if (!res.ok) throw new Error('RPC transport HTTP ' + res.status)
  const envelope = await res.json()
  if (envelope.type !== 'server-response' || envelope.rpcId !== rpcId || !envelope.result) throw new Error('malformed RPC envelope')
  if (!envelope.result.ok) throw new Error('RPC ' + endpoint + ': ' + JSON.stringify(envelope.result.error))
  return envelope.result.value
}

const cookie = await authenticate()
let value
if (action === 'list') {
  value = await rpc(cookie, 'session/list', { _request: {} })
  if (!json) {
    console.log('sessions=' + value.items.length)
    for (const row of value.items) {
      const v = row.projections && row.projections.values || {}
      console.log([row.sessionId, JSON.stringify(v.title ?? null), 'blank=' + Boolean(row.blank), 'running=' + Boolean(row.running), 'cwd=' + row.cwd].join(' | '))
    }
  }
} else if (action === 'state') {
  if (!rest[0]) throw new Error('state requires sessionId')
  value = await rpc(cookie, 'session/state', { request: { sessionId: rest[0] } })
  if (!json) console.log(JSON.stringify(value))
} else if (action === 'create') {
  if (!rest[0]) throw new Error('create requires title')
  const title = rest[0]
  const cwd = rest[1] || path.join(root, 'workspace')
  if (!path.resolve(cwd).replaceAll('\\', '/').startsWith(root + '/')) throw new Error('create cwd must be inside selected isolated root')
  const made = await rpc(cookie, 'session/create', { request: { cwd } })
  const renamed = await rpc(cookie, 'session/rename', { request: { sessionId: made.sessionId, title } })
  value = { sessionId: made.sessionId, agentPreset: made.agentPreset ?? null, title: renamed.title, seq: renamed.seq, cwd }
  if (!json) console.log(JSON.stringify(value))
} else {
  if (!rest[0] || !rest[1]) throw new Error('rename requires sessionId and title')
  value = await rpc(cookie, 'session/rename', { request: { sessionId: rest[0], title: rest[1] } })
  if (!json) console.log(JSON.stringify(value))
}
if (json) console.log(redact(JSON.stringify(value, null, 2)))
