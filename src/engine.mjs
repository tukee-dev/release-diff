// A single module for the browser worker and the offline command line.
const MONTHS = 'JanFebMarAprMayJunJulAugSepOctNovDec'
const LIMIT = 64 * 1024 * 1024
const SLOTS = 24
const BOT = /bot|crawler|spider|slurp|headlesschrome|pingdom|uptimerobot|lighthouse/i
const ROW = /^\S+\s+\S+\s+\S+\s+\[(\d\d?)\/([A-Za-z]{3})\/(\d{4}):(\d\d):(\d\d):(\d\d) ([+-])(\d\d)(\d\d)\]\s+"([A-Z]{1,16}) (\/[^\s"]*) HTTP\/\d(?:\.\d)?"\s+([1-5]\d\d)\s+(?:\d+|-)(?:\s|$)/
const AGENT = /^"(?:[^"\\]|\\.)*"\s+"((?:[^"\\]|\\.)*)"/

export function parseLine(line) {
  const match = ROW.exec(line)
  if (!match) return null
  const [, d, mon, y, h, m, s, sign, zh, zm, method, uri, code] = match
  const month = MONTHS.indexOf(mon) / 3
  if (!Number.isInteger(month) || +y < 1000 || +h > 23 || +m > 59 || +s > 59 || +zh > 23 || +zm > 59) return null
  const ms = Date.UTC(+y, month, +d, +h, +m, +s)
  if (new Date(ms).getUTCDate() !== +d) return null
  const offset = (sign === '+' ? 1 : -1) * (60 * +zh + +zm) * 60000
  const agent = AGENT.exec(line.slice(match[0].length).trimStart())?.[1]
  const path = uri.split(/[?#]/, 1)[0].replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '�')
  return { time: ms - offset, method, path, status: +code, bot: !!agent && BOT.test(agent), unknownAgent: !agent || agent === '-' }
}

async function eachLine(file, visit) {
  if (file.size > LIMIT) throw Error('Each file must be at most 64 MiB. Export a shorter time range.')
  const magic = new Uint8Array(await file.slice(0, 2).arrayBuffer())
  let stream = file.stream()
  const gzip = magic[0] === 31 && magic[1] === 139
  if (gzip) {
    if (typeof DecompressionStream === 'undefined') throw Error('Unzip this log first. Gzip is unavailable in this browser.')
    stream = stream.pipeThrough(new DecompressionStream('gzip'))
  }
  const reader = stream.getReader()
  const utf8 = new TextDecoder('utf-8', { fatal: true })
  function decode(bytes, stream) {
    try { return utf8.decode(bytes, { stream }) }
    catch { throw Error('Cannot read this file as UTF-8. Convert the log before comparing it.') }
  }
  let tail = '', bytes = 0
  try {
    for (;;) {
      let chunk
      try { chunk = await reader.read() }
      catch { throw Error('Cannot read this file. Check the log or extract the gzip archive first.') }
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > LIMIT) throw Error('Expanded file exceeds 64 MiB. Select a smaller window.')
      const lines = (tail + decode(chunk.value, true)).split('\n')
      tail = lines.pop()
      if (tail.length > 32768) throw Error('A log line exceeds 32 KiB. Check the format.')
      for (const line of lines) {
        if (line.length > 32768) throw Error('A log line exceeds 32 KiB. Check the format.')
        if (line.trim()) visit(line)
      }
    }
    tail += decode(undefined, false)
    if (tail.trim()) visit(tail)
  } finally { await reader.cancel().catch(() => {}) }
}

const blank = () => ({ hits: 0, missing: 0, server: 0 })
const windowData = () => ({
  ...blank(), start: Infinity, end: -Infinity,
  slots: Array.from({ length: SLOTS }, blank),
})
const count = (bucket, status) => {
  bucket.hits++
  if (status === 404) bucket.missing++
  if (status >= 500) bucket.server++
}

export const errors = (b, kind = 'all') => kind === 'all' ? b.server + b.missing : b[kind]
export const rate = (b, kind) => b.hits ? errors(b, kind) / b.hits : null

// A missing denominator is never interpreted as a fix or a new failure.
export function describe(row, kind = 'all') {
  const { before, after } = row
  let change = null, finding, impact = 0
  if (!before.hits) finding = 'After only'
  else if (!after.hits) finding = 'Before only'
  else {
    change = rate(after, kind) - rate(before, kind)
    impact = change * after.hits
    finding = change > 0 ? (errors(before, kind) ? 'Worse' : 'New errors')
      : change < 0 ? (errors(after, kind) ? 'Improved' : 'Cleared') : 'Unchanged'
  }
  return { ...row, change, finding, impact }
}

export function ranked(routes, kind = 'all') {
  return routes.filter(r => errors(r.before, kind) + errors(r.after, kind))
    .map(r => describe(r, kind))
    .sort((a, b) => b.impact - a.impact || errors(b.after, kind) - errors(a.after, kind)
      || errors(b.before, kind) - errors(a.before, kind) || a.path.localeCompare(b.path))
}

export async function compare({ files, split, skipBots = true }, progress = () => {}) {
  if (files.length === 1 && !Number.isFinite(split)) throw Error('Choose a deployment time in UTC.')
  if (files.length < 1 || files.length > 2) throw Error('Select one or two logs.')
  const windows = [windowData(), windowData()]
  const stats = { lines: 0, invalid: 0, excluded: 0, unknown: 0, skipBots }
  const groups = new Map()
  // First pass finds actual time bounds, even for rotated logs in reverse order.
  // Second pass fills the histogram without retaining individual requests.
  for (let pass = 0; pass < 2; pass++) {
    for (const [i, file] of files.entries()) {
      progress(pass ? 'Comparing routes…' : 'Reading time ranges…')
      await eachLine(file, line => {
        if (!pass) stats.lines++
        const entry = parseLine(line)
        if (!entry) { if (!pass) stats.invalid++; return }
        if (skipBots && entry.bot) { if (!pass) stats.excluded++; return }
        const { method, path, status, time } = entry
        const part = files.length === 1 ? Number(time >= split) : i
        const w = windows[part]
        if (!pass) {
          if (entry.unknownAgent) stats.unknown++
          w.start = Math.min(w.start, time)
          w.end = Math.max(w.end, time)
          count(w, status)
          return
        }
        const bin = Math.floor(SLOTS * (time - w.start) / (w.end - w.start + 1000))
        count(w.slots[bin], status)
        const key = method + ' ' + path
        if (!groups.has(key)) {
          if (groups.size >= 50000) throw Error('More than 50,000 routes. Choose a narrower time window.')
          groups.set(key, { method, path, before: blank(), after: blank() })
        }
        const r = groups.get(key)
        count(part ? r.after : r.before, status)
      })
    }
    if (!pass) {
      if (!windows.some(w => w.hits)) throw Error('No usable requests. Check the Common or Combined format and the bot filter.')
      const missing = windows.findIndex(w => !w.hits)
      if (missing !== -1) {
        const w = windows[1 - missing]
        const stamp = t => new Date(t).toISOString().slice(0, 19).replace('T', ' ')
        throw Error('No usable requests in the ' + (missing ? 'after' : 'before') + ' window. Data spans ' +
          stamp(w.start) + ' to ' + stamp(w.end) + ' UTC. Check the dates, format and bot filter.')
      }
    }
  }
  const [before, after] = windows
  const routes = [...groups.values()].filter(r => errors(r.before) + errors(r.after))
  return { before, after, routes, totalRoutes: groups.size, stats, split: files.length === 1 ? split : null }
}

// Both the example and real logs go through exactly the same parser.
export function sample() {
  const release = Date.UTC(2026, 9, 8, 14)
  const pattern = [2,3,7,9,10,7,4,8,6,6,2,4,3,4,6,3,5,4,2,4,2,2,3,1]
  const lines = []
  for (let k = 0; k < SLOTS * 2; k++) {
    const post = k >= SLOTS
    const n = k % SLOTS
    const spike = pattern[n]
    let cursor = 0
    function add(route, hits, failures, code, agent = 'Mozilla/5.0') {
      for (let j = 0; j < hits; j++) {
        const t = new Date(release + ((k - SLOTS) * 150 + (cursor++ * 37) % 150) * 1000)
        const stamp = '08/Oct/2026:' + t.toISOString().slice(11, 19) + ' +0000'
        lines.push('192.0.2.1 - - [' + stamp + '] "' + route + ' HTTP/1.1" ' +
          (j < failures ? code : 200) + ' 320 "-" "' + agent + '"')
      }
    }
    add('GET /', 56 + n % 15, 0)
    add('POST /checkout/payment', 21 + n % 8, post ? spike : 0, 502)
    add('GET /collections/summer', 52 + n % 11, post ? Math.floor(spike * .65) : +(n % 6 === 0), 404)
    add('GET /assets/cart.js', 47, post ? Math.round(spike / 3) : 0, 404)
    add('GET /api/search?q=shoes', 35, post ? +(n % 2 === 0) : +(n % 7 === 0), 503)
    add('GET /products/runner', 32, post ? +(n % 4 === 1) : +(n % 8 === 1), 404)
    add('GET /images/hero.webp', 44, post ? 0 : +(n % 2 === 1), 404)
    add('POST /cart/add', 23, post ? +(n % 9 === 0) : +(n % 3 === 1), 500)
    add('GET /account', 14, +(n % 7 === 0), 500)
    if (post) add('GET /sale', 30, +(n % 3 === 2), 404)
    add('GET /catalog/page/107', 5, 5, 404, 'ExampleBot')
  }
  return { files: [new Blob([lines.join('\n')])], split: release }
}

if (typeof self !== 'undefined' && typeof document === 'undefined') {
  self.onmessage = async ({ data }) => {
    try {
      const input = data.demo ? { ...sample(), skipBots: data.skipBots } : data
      const result = await compare(input, progress => self.postMessage({ progress }))
      self.postMessage({ result })
    } catch (e) { self.postMessage({ error: e.message }) }
  }
}

const formatCount = n => n.toLocaleString('en-US')
export function warnings(data, kind = 'all') {
  const { before, after, stats } = data
  const list = []
  if (before.end >= after.start) list.push('Windows overlap or appear reversed. Check the file order.')
  if (stats.invalid) list.push(formatCount(stats.invalid) + ' lines could not be parsed. Verify coverage before sharing.')
  if (Math.min(before.hits, after.hits) < 100) list.push('Small sample. Check individual counts before drawing conclusions.')
  const durations = [before, after].map(w => w.end - w.start + 1000)
  const hits = [before.hits, after.hits]
  if (Math.max(...durations) > 2 * Math.min(...durations))
    list.push('Observed time spans differ by more than 2×. Verify that the log extracts cover comparable periods.')
  if (Math.max(...hits) > 2 * Math.min(...hits))
    list.push('Request counts differ by more than 2×. Check traffic mix and log coverage.')
  if (rate(after, kind) <= rate(before, kind) &&
      data.routes.some(r => r.before.hits && r.after.hits && rate(r.after, kind) > rate(r.before, kind)))
    list.push('The overall rate did not rise, but individual routes worsened. Review route findings.')
  if (stats.skipBots && stats.unknown) list.push('No user agent for ' + formatCount(stats.unknown) + ' requests. These stay in the comparison.')
  return list.join(' ')
}
export function coverage(data) {
  const s = data.stats
  return formatCount(s.lines) + ' lines · ' + formatCount(s.invalid) + ' skipped · ' +
    (s.skipBots ? formatCount(s.excluded) + ' likely bots excluded' : 'bot filter off')
}
export function advice(r, kind = 'all') {
  if (!r.before.hits || !r.after.hits) return 'This route only appears in one window. Compare like-for-like traffic before drawing conclusions.'
  if (r.change < 0) return 'Check another period with similar traffic to confirm the improvement.'
  if (r.change === 0) return 'The rate stayed the same in these two windows. Check the original issue if it still affects customers.'
  const server = kind === 'server' || (kind === 'all' && rate(r.after, 'server') - rate(r.before, 'server') >
    rate(r.after, 'missing') - rate(r.before, 'missing'))
  return server ? 'Check application and upstream errors for this route around the release. Reproduce in staging before changing production.'
    : 'Check links, asset paths and redirect rules. Verify the intended destination before adding a redirect.'
}
