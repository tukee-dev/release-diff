#!/usr/bin/env node
// Release Diff · MIT License · Copyright (c) 2026 Viacheslav Nikolaev
// Source and full license: https://github.com/tukee-dev/release-diff
import { openAsBlob, realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import * as engine from './engine.mjs'
import { handout } from './report.mjs'
const { compare, errors, ranked, rate, sample } = engine

const usage = [
  'Release Diff · Compare production HTTP behavior before and after deployment · Tukee',
  'node release-diff.mjs before.log.gz after.log',
  'node release-diff.mjs access.log --split 2026-10-08T14:00:00Z',
  'node release-diff.mjs - --split 2026-10-08T14:00:00Z < access.log',
  'node release-diff.mjs --demo',
  'Options: --metric all|404|5xx, --json | --html | --markdown, --paths, --include-bots',
  '--fail-on-pp N  exit 1 if the selected error rate rises by at least N percentage points.',
  'Requires 100 requests per window and chronological windows. Invalid input exits 2.',
  '--max-skipped-pct N  with --fail-on-pp, accept up to N percent unparsed lines. Default 0.',
].join('\n')
const asDate = t => new Date(t).toISOString()
const pct = n => n === null ? '—' : (n * 100).toFixed(3) + '%'
const evidence = f => [pct(f.beforeRate) + ' (' + f.beforeErrors + '/' + f.beforeRequests + ')',
  pct(f.afterRate) + ' (' + f.afterErrors + '/' + f.afterRequests + ')'].join(' → ')
const scopeNote = 'Observed HTTP changes are not proof that the deployment caused them.'

async function readInput(path) {
  if (path !== '-') return openAsBlob(path)
  if (process.stdin.isTTY) throw Error('Pipe an access log to stdin.')
  const chunks = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    bytes += chunk.length
    if (bytes > 64 * 1024 * 1024) throw Error('Input exceeds 64 MiB.')
    chunks.push(chunk)
  }
  return new Blob(chunks)
}

function markdown(report) {
  const { before, after, findings, gate, metric } = report
  const lines = [
    '### Release Diff · ' + (report.demo ? 'SAMPLE DATA · ' : '') + metric,
    '', '| Window (UTC) | Requests | 404 | 5xx | Selected rate |', '|---|---:|---:|---:|---:|',
    ...[before, after].map(w => '| ' + w.start + ' – ' + w.end + ' | ' + w.requests +
      ' | ' + w.http404 + ' | ' + w.http5xx + ' | ' + pct(w.errorRate) + ' |'),
    '', 'Change ' + report.changePp.toFixed(3) + ' pp' + (gate ? ' · ' + gate.result + ' at +' + gate.thresholdPp + ' pp' : ''),
    '', report.coverage, report.warning, '',
    ...findings.slice(0, 8).map(f => '- ' + f.route + ' · ' + f.finding + ' · ' + evidence(f)),
    '', scopeNote,
  ]
  return lines.join('\n')
}

export async function run(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    split: { type: 'string' }, json: { type: 'boolean' }, paths: { type: 'boolean' },
    html: { type: 'boolean' }, 'include-bots': { type: 'boolean' }, demo: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' }, markdown: { type: 'boolean' },
    metric: { type: 'string', default: 'all' }, 'fail-on-pp': { type: 'string' },
    'max-skipped-pct': { type: 'string' },
  } })
  if (values.help) return { text: usage, code: 0 }
  if ([values.json, values.html, values.markdown].filter(Boolean).length > 1)
    throw Error('Choose either --json, --html or --markdown.')
  if (values.markdown && values.paths) throw Error('Markdown always hides paths. Remove --paths.')
  const kind = new Map([['all','all'],['404','missing'],['5xx','server']]).get(values.metric)
  if (!kind) throw Error('Use --metric all, 404 or 5xx.')
  const threshold = values['fail-on-pp']
  if (threshold !== undefined && (!/^(?:\d+(?:\.\d{1,6})?|\.\d{1,6})$/.test(threshold) ||
      +threshold <= 0 || +threshold > 100)) throw Error('Use --fail-on-pp between 0 (exclusive) and 100 with up to 6 decimals.')
  const skipped = values['max-skipped-pct']
  if (skipped !== undefined && (threshold === undefined || !/^(?:\d+(?:\.\d{1,6})?|\.\d{1,6})$/.test(skipped) || +skipped >= 100))
    throw Error('Use --max-skipped-pct from 0 to below 100 together with --fail-on-pp.')
  let input
  if (values.demo && !positionals.length && values.split === undefined) input = sample()
  else if (!values.demo && ((positionals.length === 2 && values.split === undefined) ||
      (positionals.length === 1 && values.split))) {
    const split = Date.parse(values.split)
    if (values.split && (!Number.isFinite(split) || asDate(split).replace('.000Z', 'Z') !== values.split))
      throw Error('Use an exact UTC timestamp, e.g. 2026-10-08T14:00:00Z.')
    if (positionals.filter(p => p === '-').length > 1) throw Error('Use stdin once.')
    input = { files: await Promise.all(positionals.map(readInput)), split }
  } else throw Error(usage)
  const data = await compare({ ...input, skipBots: !values['include-bots'] })
  const { before, after, stats, routes } = data
  const overlap = before.end >= after.start
  const changePp = (rate(after, kind) - rate(before, kind)) * 100
  let gate = null
  if (threshold !== undefined) {
    const tooManySkipped = stats.invalid * 100 > +(skipped ?? 0) * stats.lines
    if (overlap || tooManySkipped || Math.min(before.hits, after.hits) < 100)
      throw Error('Inconclusive threshold check. ' + engine.warnings(data, kind) +
        (tooManySkipped ? ' Use --max-skipped-pct to accept a small share, such as scanner noise.' : ''))
    // Compare integer products to avoid rounding a value at the threshold.
    const delta = BigInt(errors(after, kind)) * BigInt(before.hits) - BigInt(errors(before, kind)) * BigInt(after.hits)
    const limit = BigInt(Math.round(+threshold * 1e6)) * BigInt(before.hits) * BigInt(after.hits)
    gate = { thresholdPp: +threshold, result: delta * 100000000n >= limit ? 'fail' : 'pass' }
  }
  const code = gate?.result === 'fail' ? 1 : 0
  if (values.html) return { code, text: handout(data, engine, { demo: values.demo, paths: values.paths, kind, gate }).html }
  const window = w => ({ start: asDate(w.start), end: asDate(w.end), requests: w.hits, http404: w.missing,
    http5xx: w.server, errorRate: rate(w, kind) })
  const findings = ranked(routes, kind).map((r, i) => ({
    route: r.method + ' ' + (values.paths ? r.path : 'Route ' + (i + 1)), finding: r.finding,
    beforeRequests: r.before.hits, beforeErrors: errors(r.before, kind), beforeRate: rate(r.before, kind),
    afterRequests: r.after.hits, afterErrors: errors(r.after, kind), afterRate: rate(r.after, kind),
  }))
  const report = { schema: 'release-diff/1', demo: !!values.demo, metric: values.metric, before: window(before),
    after: window(after), changePp, gate, overlap, stats, coverage: engine.coverage(data), warning: engine.warnings(data, kind), findings }
  if (values.json) return { code, text: JSON.stringify(report, null, 2) }
  if (values.markdown) return { code, text: markdown(report) }
  const line = w => w.start + ' to ' + w.end + '  ' + w.requests + ' requests, ' + w.http404 + ' HTTP 404, ' +
    w.http5xx + ' HTTP 5xx, rate ' + pct(w.errorRate)
  return { code, text: [values.demo ? 'SAMPLE DATA · Release Diff' : 'Release Diff', 'Before  ' + line(report.before),
    'After   ' + line(report.after), values.metric + ' change ' + changePp.toFixed(3) + ' pp' +
    (gate ? ' · threshold ' + gate.thresholdPp + ' pp · ' + gate.result : ''), report.coverage, report.warning,
    'Affected routes ' + findings.length + ' (first 10)',
    ...findings.slice(0, 10).map(f => [f.route, f.finding, evidence(f)].join('  ·  ')),
    scopeNote
  ].filter(Boolean).join('\n') }
}
export async function summary(args) { return (await run(args)).text }

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const { text, code } = await run(process.argv.slice(2))
    process.exitCode = code
    process.stdout.once('error', error => {
      process.exitCode = 2
      console.error('Cannot write report: ' + error.message)
    })
    process.stdout.write(text + '\n')
  } catch (error) { console.error(error.message); process.exitCode = 2 }
}
