import test from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { compare, errors, parseLine, ranked, rate, sample } from '../src/engine.mjs'
import { summary } from '../src/cli.mjs'

const cut = Date.UTC(2026, 9, 8, 14)
const log = (status, uri = '/abc', time = '14:00:00 +0000', agent = 'Browser') =>
  '192.0.2.1 - - [08/Oct/2026:' + time + '] "GET ' + uri + ' HTTP/2.0" ' + status + ' - "https://private.example/" "' + agent + '"'
const pair = (a, b, skipBots = true) => compare({ files: [new Blob([a]), new Blob([b])], skipBots })

test('parser keeps only method, path, status, time and user agent flags', () => {
  assert.deepEqual(parseLine(log(404, '/a?key=secret', '16:00:00 +0200')), {
    method: 'GET', path: '/a', status: 404, time: cut, bot: false, unknownAgent: false,
  })
  assert.equal(parseLine(log(200, '/a#private', '09:30:00 -0430')).time, cut)
  assert.equal(parseLine(log(200, '/a#private')).path, '/a')
  assert.equal(parseLine(log(200).split(' "https:')[0]).unknownAgent, true)
})
test('invalid dates, codes and unsupported formats are skipped', () => {
  for (const bad of ['not a log', log(600), log(0), log(200).replace('08/Oct','30/Feb'),
    log(200).replace('Oct','XYZ'), log(200).replace('14:00','24:00'), log(200).replace('+0000','+0160')])
    assert.equal(parseLine(bad), null)
})
test('one unordered log, inclusive split, CRLF, no final newline, 404 and 5xx only', async () => {
  const part = [log(503), log(404), log(429), log(200,'/abc','13:59:59 +0000'), 'bad'].join('\r\n')
  const result = await compare({ files: [new Blob([part])], split: cut })
  assert.equal(result.stats.invalid, 1)
  assert.equal(result.before.hits, 1)
  assert.equal(result.after.hits, 3)
  assert.equal(rate(result.after), 2 / 3)
  assert.equal(rate(result.after,'server'), 1 / 3)
  assert.equal(rate(result.after,'missing'), 1 / 3)
  assert.equal(result.after.slots.reduce((a,b) => a + b.hits, 0), 3)
})
test('changing traffic is normalized and absence is never called recovery', async () => {
  const data = await pair([log(404), log(404, '/gone')].join('\n'), [log(404), log(200), log(500,'/fresh')].join('\n'))
  const routes = ranked(data.routes)
  assert.equal(routes.find(r => r.path === '/abc').finding, 'Improved')
  assert.equal(routes.find(r => r.path === '/gone').finding, 'Before only')
  assert.equal(routes.find(r => r.path === '/fresh').change, null)
  assert.equal(ranked(data.routes, 'server').length, 1)
  assert.equal(ranked(data.routes, 'missing').length, 2)
})
test('do not merge two methods and remove query values from stored aggregates', async () => {
  const result = await pair(log(200, '/a?token=PRIVATE'),
    [log(500, '/a?token=SECRET'), log(500, '/a').replace('GET', 'POST')].join('\n'))
  assert.equal(result.routes.length, 2)
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|SECRET|192\.0\.2|https:|Browser/)
})
test('combined logs can skip bots and retain Common requests', async () => {
  const bot = log(502, '/a', '14:00:00 +0000', 'GoogleBot')
  const after = bot + '\n' + log(200).split(' "https:')[0]
  assert.equal((await pair(log(200), after)).stats.excluded, 1)
  assert.equal((await pair(log(200), after, false)).after.hits, 2)
})
test('gzip, chunk boundaries, invalid gzip', async () => {
  const text = (log(502, '/über') + '\n').repeat(2000)
  const data = await compare({ files: [new Blob([text]), new Blob([gzipSync(text)])] })
  assert.equal(data.before.hits, 2000)
  assert.equal(data.after.hits, 2000)
  assert.equal(data.routes[0].path, '/über')
  assert.equal(data.routes.length, 1)
  await assert.rejects(compare({ files: [new Blob([text]), new Blob([gzipSync(text).subarray(0,20)])] }), /read this file/)
})
test('clear errors for empty, one-sided, oversized and over-long input', async () => {
  await assert.rejects(pair('', 'oops'), /No usable requests/)
  await assert.rejects(pair(log(200), ''), /after window/)
  await assert.rejects(compare({ files: [new Blob([log(200)])], split: cut }), /before window/)
  await assert.rejects(compare({ files: [new Blob([log(200)])] }), /deployment time/)
  await assert.rejects(pair('z'.repeat(32769), log(200)), /32 KiB/)
  await assert.rejects(compare({ files: [{ size: 70000000 }], split: cut }), /64 MiB/)
})
test('synthetic store goes through the full pipeline', async () => {
  const { before, after, stats, routes } = await compare(sample())
  assert.equal(stats.lines, before.hits + after.hits + stats.excluded)
  assert.equal(stats.lines, 17184)
  assert.equal(errors(before), 35)
  assert.equal(errors(after), 230)
  assert.equal(ranked(routes)[0].path, '/checkout/payment')
  for (const w of [before, after]) for (const key of ['hits', 'missing', 'server'])
    assert.equal(w.slots.reduce((sum, s) => sum + s[key], 0), w[key])
})
test('CLI checks split syntax, reads from disk and hides paths by default', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'release-diff-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir,'sample.log.gz')
  await writeFile(file, gzipSync(log(200, '/private', '13:00:00 +0000') + '\n' + log(503,'/private?secret')))
  const args = [file, '--split', '2026-10-08T14:00:00Z']
  const result = JSON.parse(await summary([...args, '--json']))
  assert.equal(result.findings[0].route, 'GET Route 1')
  assert.equal(result.after.errorRate, 1)
  assert.equal(result.overlap, false)
  assert.match(await summary([...args,'--paths']), /GET \/private /)
  assert.doesNotMatch(await summary([...args,'--paths']), /secret/)
  await assert.rejects(summary([file, '--split', '2026-02-31T12:00:00Z']), /UTC/)
})

test('HTML report is inert, escapes labels and uses the selected metric', async () => {
  const { handout } = await import('../src/report.mjs')
  const engine = await import('../src/engine.mjs')
  const data = await pair(log(200), [log(502, '/<svg/onload=bad>'), log(404,'/not-found')].join('\n'))
  const { html } = handout(data, engine, { paths: true, kind: 'server', title: '</title><script>1</script>',
    author: '<img src=secret>', note: 'a & b' })
  assert.doesNotMatch(html, /<script|<img|<svg\/|not-found|192\.0\.2|https:\/\/private/)
  assert.match(html, /&lt;svg\/onload=bad&gt;/)
  assert.match(html, /a &amp; b/)
  assert.match(html, /50.00%/)
  assert.match(html, /Small sample/)
  assert.match(html, /overlap/)
})
test('HTML export is private by default, marked as sample and readable offline', async () => {
  const html = await summary(['--demo', '--html'])
  assert.match(html, /SAMPLE DATA/)
  assert.match(html, /POST Route 1/)
  assert.match(html, /107 \/ 588/)
  assert.doesNotMatch(html, /\/checkout|\/collections|<script|<link|https?:|@import/)
  assert.match(await summary(['--demo','--html','--paths']), /\/checkout\/payment/)
  await assert.rejects(summary(['--demo','--html','--json']), /either/)
})
test('extended Combined logs ignore forwarded addresses and retain no IP field', async () => {
  const line = log(502, '/cart?user=hidden') + ' "198.51.100.100, 203.0.113.1"'
  const result = await pair(log(200, '/cart'), line)
  assert.equal(result.routes[0].after.server, 1)
  assert.doesNotMatch(JSON.stringify(result), /hidden|198\.51|203\.0/)
})

import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const program = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const pipe = (input, ...args) => spawnSync(process.execPath, [program, '-', '--split', '2026-10-08T14:00:00Z', ...args],
  { input, encoding: 'utf8' })
const before = (log(200, '/hidden','13:41:08 +0000') + '\n').repeat(100)
const after = (log(200, '/hidden') + '\n').repeat(99) + log(502, '/hidden?x=secret')

test('stdin gzip, exact threshold, selected metric and Markdown without paths', () => {
  const res = pipe(gzipSync(before + after), '--metric', '5xx', '--fail-on-pp', '1', '--json')
  assert.equal(res.status, 1, res.stderr)
  assert.equal(JSON.parse(res.stdout).gate.result, 'fail')
  const md = pipe(before + after, '--markdown', '--metric', '404', '--fail-on-pp', '.5')
  assert.equal(md.status, 0)
  assert.match(md.stdout, /pass at \+0.5 pp/)
  assert.doesNotMatch(md.stdout, /hidden|secret/)
})
test('unusable threshold data never passes as healthy', async t => {
  for (const data of [before + log(200), before + after + '\ninvalid']) {
    const res = pipe(data, '--fail-on-pp', '.5')
    assert.equal(res.status, 2)
    assert.match(res.stderr, /Inconclusive/)
    assert.equal(res.stdout, '')
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'release-diff-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir,'sample.log')
  await writeFile(file, before)
  await assert.rejects(summary([file, file, '--fail-on-pp', '1']), /overlap/)
  for (const val of ['0','101','Infinity','1e-22','-1','1.1111111',' '])
    await assert.rejects(summary(['--demo','--fail-on-pp=' + val]), /fail-on-pp/)
  await assert.rejects(summary(['--demo','--metric','500']), /metric/)
  await assert.rejects(summary(['--demo','--paths','--markdown']), /Markdown/)
})

test('invalid UTF-8 cannot merge paths in CI', () => {
  const damaged = Buffer.concat([Buffer.from(before + after + '\n' + log(200,'/x').split('/x')[0]),
    Buffer.from([47,255]), Buffer.from(log(200,'/x').split('/x')[1])])
  const result = pipe(damaged, '--fail-on-pp','1')
  assert.equal(result.status, 2)
  assert.match(result.stderr, /UTF-8/)
})

test('a small, explicit share of unparsed lines does not block the threshold', () => {
  const row = (code, hour, i) => `192.0.2.1 - - [08/Oct/2026:${hour}:${String(i / 60 | 0).padStart(2, '0')}:${String(i % 60).padStart(2, '0')} +0000] "GET /a HTTP/1.1" ${code} 1 "-" "Mozilla/5.0"`
  const rows = (code, hour) => Array.from({ length: 150 }, (_, i) => row(code, hour, i)).join('\n') + '\n'
  const input = rows(200, 13) + '192.0.2.9 - - [08/Oct/2026:13:59:00 +0000] "\\x16\\x03\\x01" 400 157 "-" "-"\n' + rows(502, 14)
  const cli = new URL('../src/cli.mjs', import.meta.url)
  const go = (...extra) => spawnSync(process.execPath, [fileURLToPath(cli), '-', '--split', '2026-10-08T14:00:00Z', '--fail-on-pp', '1', ...extra], { input, encoding: 'utf8' })
  assert.equal(go().status, 2)
  assert.match(go().stderr, /max-skipped-pct/)
  assert.equal(go('--max-skipped-pct', '0.1').status, 2)
  const ok = go('--max-skipped-pct', '1')
  assert.equal(ok.status, 1, ok.stderr)
  assert.match(ok.stdout, /1 skipped/)
  assert.equal(go('--max-skipped-pct', '100').status, 2)
})
test('C1 controls and direction marks are replaced in paths', () => {
  const line = '192.0.2.1 - - [08/Oct/2026:13:00:00 +0000] "GET /a\u009b31m\u200e\u061c HTTP/1.1" 404 1'
  assert.equal(parseLine(line).path, '/a\ufffd31m\ufffd\ufffd')
})

test('aggregate improvement can hide a regression on an individual route', () => {
  const prior = (log(200, '/checkout', '13:59:00 +0000') + '\n').repeat(10) +
    (log(502, '/other', '13:59:00 +0000') + '\n').repeat(90)
  const later = (log(502, '/checkout') + '\n').repeat(10) +
    (log(200, '/other') + '\n').repeat(90)
  for (const mode of ['--json', '--markdown', '--html']) {
    const res = pipe(prior + later, '--metric', '5xx', '--fail-on-pp', '.5', mode)
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /overall rate did not rise, but individual routes worsened/)
    assert.doesNotMatch(res.stdout, /\/checkout|\/other/)
    if (mode === '--html') assert.match(res.stdout, /Aggregate release threshold: <b>PASS<\/b>/)
    if (mode === '--markdown') assert.match(res.stdout, /0\.000% \(0\/10\) → 100\.000% \(10\/10\)/)
    if (mode === '--json') assert.equal(JSON.parse(res.stdout).gate.result, 'pass')
  }
  const otherMetric = pipe(prior + later, '--metric', '404', '--json')
  assert.doesNotMatch(otherMetric.stdout, /individual routes worsened/)
})

test('different observed time spans and traffic counts prompt review but do not invalidate a check', () => {
  const prior = log(200, '/a', '13:00:00 +0000') + '\n' +
    (log(200, '/a', '13:59:59 +0000') + '\n').repeat(99)
  const later = (log(200, '/a') + '\n').repeat(300)
  const res = pipe(prior + later, '--fail-on-pp', '.5')
  assert.equal(res.status, 0, res.stderr)
  assert.match(res.stdout, /Observed time spans differ by more than 2×/)
  assert.match(res.stdout, /Request counts differ by more than 2×/)
  assert.match(res.stdout, /Observed HTTP changes are not proof/)
})

test('a failing aggregate threshold is included in the exported HTML', () => {
  const res = pipe(before + after, '--metric', '5xx', '--fail-on-pp', '.5', '--html')
  assert.equal(res.status, 1, res.stderr)
  assert.match(res.stdout, /Aggregate release threshold: <b>FAIL<\/b> at \+0.5 pp/)
})
