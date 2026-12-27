// Capture the original document before any user-selected values or results exist.
const shell = '<!doctype html>\n' + document.documentElement.outerHTML
  .replaceAll('href="/', 'href="https://tukee.dev/')
const $ = id => document.getElementById(id)
const sourceURL = id => URL.createObjectURL(new Blob([$(id).textContent], { type: 'text/javascript' }))
const moduleURL = sourceURL('engine')
// A module worker can fail CORS checks under file:// (opaque origin).
// The engine is self-contained. Reuse its declarations as a classic worker.
const workerURL = URL.createObjectURL(new Blob([
  "'use strict'\n" + $('engine').textContent.replace(/^export /gm, '')
], { type: 'text/javascript' }))

function node(tag, value, cls) {
  const el = document.createElement(tag)
  if (value !== undefined) el.textContent = value
  if (cls) el.className = cls
  return el
}
const integer = n => n.toLocaleString('en-US')
function decimal(n) {
  return n > 0 && n < 0.005 ? '<0.01' : n.toFixed(2)
}
const percent = n => n === null ? '—' : decimal(n * 100) + '%'
const delta = n => n === null ? '—' : (n < 0 ? '−' : n > 0 ? '+' : '') + decimal(Math.abs(n) * 100) + ' pp'
const tone = n => n === null ? 'other' : n > 0 ? 'worse' : n < 0 ? 'better' : 'same'
const stamp = t => new Date(t).toISOString().slice(0, 19).replace('T', ' ')
const span = w => stamp(w.start) + ' – ' + stamp(w.end).slice(stamp(w.start).slice(0,10) === stamp(w.end).slice(0,10) ? 11 : 0)
const side = i => i ? 'After' : 'Before'
const label = { all: '404 + 5xx', missing: '404', server: '5xx' }
const pageSize = 10

function save(content, type, filename) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const a = node('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
$('offline').onclick = () => save(shell, 'text/html;charset=utf-8', 'tukee-release-diff.html')

function group(id, key, pick) {
  const buttons = [...$(id).querySelectorAll('button')]
  const select = value => {
    buttons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset[key] === value)))
    pick(value)
  }
  buttons.forEach(b => b.onclick = () => select(b.dataset[key]))
  return select
}
function addRow(table, values, heading = false) {
  const row = node('tr')
  for (const value of values) row.append(node(heading ? 'th' : 'td', value))
  table.append(row)
  return row
}
function breakdown(table, before, after, headers = true) {
  if (headers) addRow(table, ['Metric', 'Before', 'After'], true)
  for (const [title, key] of [['Requests', 'hits'], ['404 Not found', 'missing'], ['5xx Server errors', 'server']]) {
    addRow(table, [title, integer(before[key]), integer(after[key])])
  }
}

async function start() {
  const engine = await import(moduleURL)
  const { ranked, errors, rate, advice, warnings, coverage } = engine
  const { handout } = await import(sourceURL('renderer'))
  let data, worker, mode = 'pair', kind = 'all', demo = true
  let routes = [], filtered = [], page = 0
  let copyGeneration = 0
  const importer = $('importer')
  const sources = [$('a'), $('b')]
  const resetFile = input => {
    input.parentNode.querySelector('b').textContent = input.files[0]?.name || 'Choose or drop a file'
  }
  for (const input of sources) {
    input.onchange = () => resetFile(input)
    const drop = input.parentNode
    drop.ondragover = e => { e.preventDefault(); drop.classList.add('over') }
    drop.ondragleave = () => drop.classList.remove('over')
    drop.ondrop = e => {
      e.preventDefault()
      drop.classList.remove('over')
      if (e.dataTransfer.files.length !== 1) {
        $('message').textContent = 'Drop one log in each box.'
        return
      }
      input.files = e.dataTransfer.files
      resetFile(input)
    }
  }
  const inputMode = group('source', 'input', value => {
    mode = value
    $('drops').hidden = mode === 'paste'
    $('second').hidden = mode !== 'pair'
    $('time').hidden = mode === 'pair'
    $('when').disabled = mode === 'pair'
    $('paste').hidden = mode !== 'paste'
    $('labelA').textContent = mode === 'pair' ? 'Before release' : 'Access log'
    $('message').textContent = ''
  })
  document.querySelectorAll('.close').forEach(b => b.onclick = () => b.closest('dialog').close())
  $('open').onclick = () => importer.showModal()
  $('loadDemo').onclick = () => run({ demo: true, skipBots: $('bots').checked })
  $('reset').onclick = () => run({ demo: true, skipBots: true })
  $('form').onsubmit = e => {
    e.preventDefault()
    if (mode === 'paste' && $('raw').value.length > 4000000) {
      return message('Paste up to 4 million characters, or use One file for a longer log.', true)
    }
    const files = mode === 'paste' ? [new Blob([$('raw').value])]
      : sources.slice(0, mode === 'pair' ? 2 : 1).map(f => f.files[0])
    if (files.some(f => !f?.size)) return message('Choose a non-empty log for each window.', true)
    const split = $('when').valueAsNumber
    if (mode !== 'pair' && !Number.isFinite(split)) return message('Set the deployment time in UTC.', true)
    run({ files, split, skipBots: $('bots').checked })
  }
  function message(text, error = false) {
    const target = importer.open ? $('message') : $('status')
    target.textContent = text
    target.className = error ? 'error' : ''
  }
  function finish() {
    worker?.terminate()
    worker = undefined
    $('run').disabled = $('loadDemo').disabled = $('open').disabled = false
  }
  importer.onclose = () => {
    finish()
    $('form').reset()
    sources.forEach(resetFile)
    inputMode('pair')
  }
  // Clearing an import must not depend on the next worker finishing.
  function clearResults() {
    data = undefined
    filtered = []
    routes = []
    $('results').hidden = true
    $('export').disabled = true
    $('reset').hidden = true
    $('mode').textContent = 'Demo data'
    $('mode').classList.remove('actual')
    $('comment').value = $('project').value = $('author').value = $('query').value = ''
    $('filter').value = 'all'
    $('paths').checked = false
    $('tip').hidden = true
    $('plot').removeAttribute('aria-label')
    for (const id of ['paper', 'detail', 'info-title', 'report-scope', 'rows', 'tip', 'plot',
      'rateA', 'rateB', 'delta', 'ticks', 'axis', 'bounds', 'warnings', 'counts', 'coverage',
      'route-count', 'showing', 'empty', 'message']) $(id).replaceChildren()
    privacy()
  }
  function run(input) {
    finish()
    if (input.demo) {
      clearResults()
      $('form').reset()
      sources.forEach(resetFile)
    }
    let current
    try { current = new Worker(workerURL) }
    catch { return message('The local worker is unavailable. Try a current browser.', true) }
    worker = current
    $('run').disabled = $('loadDemo').disabled = $('open').disabled = true
    message('Preparing comparison…')
    current.onerror = () => {
      if (worker !== current) return
      finish()
      message('Could not start the local worker. Try a current browser.', true)
    }
    current.onmessage = ({ data: event }) => {
      if (worker !== current) return
      if (event.progress) return message(event.progress)
      finish()
      if (event.error) return message(event.error, true)
      message('')
      if (importer.open) importer.close()
      clearResults()
      demo = !!input.demo
      data = event.result
      $('mode').textContent = demo ? 'Demo data' : 'Your logs'
      $('mode').classList.toggle('actual', !demo)
      $('reset').hidden = demo
      $('export').disabled = false
      $('results').hidden = false
      $('status').textContent = ''
      selectMetric('all')
    }
    current.postMessage(input)
  }

  function drawChart() {
    const { before, after, split } = data
    const first = rate(before, kind), second = rate(after, kind)
    $('rateA').textContent = percent(first)
    $('rateB').textContent = percent(second)
    $('delta').textContent = delta(second - first)
    $('delta').className = tone(second - first)
    $('marker').textContent = split === null ? 'Compare' : 'Deploy'
    const plot = $('plot')
    plot.setAttribute('aria-label', label[kind] + ' error rates. Before ' + percent(first) + ', after ' + percent(second) + '.')
    plot.replaceChildren()
    $('ticks').replaceChildren()
    $('axis').replaceChildren()
    $('tip').hidden = true
    const slots = before.slots.concat(after.slots)
    const peak = Math.max(...slots.map(b => (rate(b, kind) || 0) * 100))
    const ceiling = peak ? [.04, .08, .2, .4, 1, 2, 4, 6, 8, 10, 20, 40, 60, 80, 100].find(n => n >= peak) : 1
    for (let k = 0; k <= 4; k++) {
      const tick = node('span')
      tick.style.bottom = (k * 25) + '%'
      tick.append(node('b', +(ceiling * k / 4).toFixed(4) + '%'))
      $('ticks').append(tick)
    }
    ;[before, after].forEach((w, index) => {
      const duration = w.end - w.start + 1000
      w.slots.forEach((b, i) => {
        const bin = node('div', undefined, 'bin')
        const bar = node('i', undefined, index ? 'after' : 'before')
        const value = rate(b, kind)
        if (value) {
          bar.style.height = (value * 10000 / ceiling) + '%'
          bin.append(bar)
        }
        bin.onpointerenter = () => {
          const tip = $('tip')
          const time = stamp(w.start + Math.ceil(i * duration / w.slots.length / 1000) * 1000)
          tip.textContent = side(index) + ' · ' + time.slice(11) + ' UTC\n' +
            (b.hits ? integer(errors(b, kind)) + ' / ' + integer(b.hits) + ' · ' + percent(value) : 'No requests')
          tip.hidden = false
          tip.style.left = Math.max(-28, Math.min(bin.offsetLeft - tip.offsetWidth / 2, plot.clientWidth - tip.offsetWidth)) + 'px'
        }
        bin.onpointerleave = () => { $('tip').hidden = true }
        plot.append(bin)
      })
    })
    const timeLabel = w => [w.start, (w.start + w.end + 1000) / 2, w.end].map(t => stamp(t).slice(11, w.end - w.start < 600000 ? 19 : 16))
    const a = timeLabel(before), b = timeLabel(after)
    for (const str of [a[0], a[1], split === null ? 'UTC' : stamp(split).slice(11, split % 60000 ? 19 : 16), b[1], b[2]]) $('axis').append(node('span', str))
  }

  const selectMetric = group('metric', 'kind', value => {
    kind = value
    routes = ranked(data.routes, kind)
    drawChart()
    const { before, after } = data
    $('counts').replaceChildren()
    breakdown($('counts'), before, after, false)
    addRow($('counts'), [label[kind] + ' errors', integer(errors(before, kind)), integer(errors(after, kind))])
    $('bounds').replaceChildren(node('div', span(before)), node('div', span(after) + ' UTC'))
    $('coverage').textContent = coverage(data)
    $('warnings').textContent = warnings(data, kind)
    $('warnings').hidden = !warnings(data, kind)
    filter()
  })

  $('filter').onchange = $('query').oninput = () => filter()
  $('prev').onclick = () => { page--; renderRows() }
  $('next').onclick = () => { page++; renderRows() }
  function filter() {
    const search = $('query').value.toLowerCase().trim()
    const option = $('filter').value
    filtered = routes.filter(r => (option === 'all' || tone(r.change) === option) &&
      (r.method + ' ' + r.path).toLowerCase().includes(search))
    page = 0
    renderRows()
  }
  function renderRows() {
    const start = page * pageSize, end = Math.min(start + pageSize, filtered.length)
    $('route-count').textContent = integer(filtered.length)
    $('rows').replaceChildren()
    $('showing').textContent = (end ? integer(start + 1) + '–' + integer(end) + ' of ' : '') + integer(filtered.length) + (filtered.length === 1 ? ' route' : ' routes')
    $('prev').disabled = !page
    $('next').disabled = end >= filtered.length
    $('empty').hidden = !!filtered.length
    $('empty').textContent = routes.length ? 'No routes match. Try a different filter.' : 'No ' + label[kind] + ' errors in these logs.'
    for (const r of filtered.slice(start, end)) {
      const row = addRow($('rows'), ['', percent(rate(r.before, kind)), percent(rate(r.after, kind)), delta(r.change), '', ''])
      const button = node('button', undefined, 'path')
      button.append(node('b', r.method, 'method' + (r.method === 'GET' ? '' : ' write')), node('span', r.path))
      row.cells[0].append(button)
      row.cells[3].className = tone(r.change)
      row.cells[4].append(node('span', r.finding, 'tag ' + tone(r.change)))
      const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      const use = document.createElementNS(arrow.namespaceURI, 'use')
      arrow.setAttribute('class', 'ic')
      use.setAttribute('href', '#right')
      arrow.append(use)
      row.cells[5].append(arrow)
      ;['Before','After','Change'].forEach((s, i) => { row.cells[i + 1].dataset.label = s })
      row.onclick = () => detail(r)
    }
  }

  $('info').onclose = () => {
    copyGeneration++
    $('detail').replaceChildren()
  }
  function show(title, ...content) {
    copyGeneration++
    $('info-title').textContent = title
    $('detail').replaceChildren(...content)
    $('info').showModal()
  }
  function detail(r) {
    const table = node('table')
    breakdown(table, r.before, r.after)
    addRow(table, [label[kind] + ' rate', percent(rate(r.before, kind)), percent(rate(r.after, kind))])
    const copy = node('button', 'Copy issue with path')
    copy.onclick = async () => {
      const generation = ++copyGeneration
      const content = [demo ? 'SAMPLE DATA' : 'Release comparison', r.method + ' ' + r.path, label[kind] + ' · ' + r.finding,
        ...[r.before,r.after].map((w, i) => span(i ? data.after : data.before) + ' UTC · ' + errors(w, kind) + ' errors / ' + w.hits + ' requests'),
        coverage(data), advice(r, kind)].join('\n')
      try {
        await navigator.clipboard.writeText(content)
        if (generation === copyGeneration) copy.textContent = 'Copied'
      } catch {
        if (generation === copyGeneration && $('info').open) fallback(content, $('detail'))
      }
    }
    show(r.finding, node('code', r.method + ' ' + r.path), table, node('h3', 'What to check'), node('p', advice(r, kind)),
      node('p', 'Copy includes the path. Review it for private information.', 'fine'), copy)
  }
  $('guide').onclick = () => show('How it works',
    node('p', 'Start with the demo store or import two comparable windows from one server. For a single log, set the exact deployment time in UTC.'),
    node('h3', 'Supported input'),
    node('p', 'Nginx or Apache Common and Combined access logs, with paths starting in /. Use one site per log and keep the same routing and logging configuration.'),
    node('code', '192.0.2.1 - - [08/Oct/2026:14:03:00 +0000] "GET /cart HTTP/1.1" 502 320 "-" "Mozilla/5.0"'),
    node('h3', 'Reading the comparison'),
    node('p', 'All errors counts HTTP 404 and 500–599. Every rate divides these errors by all requests in the same window and scope. The chart uses 24 equal intervals per window, from first to last observed second. Hover over a bar for its counts.'),
    node('p', 'Routes group by method and exact path without query or fragment. Change is in percentage points (pp). The list shows only routes with selected errors. The largest estimated excess comes first, measured as the change in rate multiplied by after requests. A dash means no traffic.'),
    node('h3', 'What stays private'),
    node('p', 'The app reads your files in this tab. It never submits them or checks live URLs. Save offline downloads a clean HTML copy with synthetic data. Clear logs or close this tab when finished. Do not send raw logs to Tukee.'))
  $('coverage').onclick = () => show('Log coverage',
    node('p', coverage(data)), node('code', 'Before · ' + span(data.before) + ' UTC\nAfter · ' + span(data.after) + ' UTC'),
    node('p', integer(data.totalRoutes) + ' distinct routes. ' + integer(routes.length) + ' had a ' + label[kind] + ' error. Skipped lines are excluded from every rate.'),
    node('p', 'Bot detection uses common user-agent keywords. ' + integer(data.stats.unknown) + ' requests have no user agent and remain in the comparison. A bot can look like a real browser.'),
    node('p', 'Each half of the chart has its own time scale. For a reliable comparison select windows of similar length and traffic mix. Origin logs may omit requests served by a CDN.'))

  const report = $('report')
  function privacy() {
    // Invalidate pending clipboard fallbacks when paths are hidden or a report is cleared.
    copyGeneration++
    const paths = $('paths').checked
    $('privacy').textContent = paths ? 'Review paths for private data or access tokens before sharing. Query strings and fragments are removed.' :
      'Paths are replaced by route numbers. Exports include aggregate counts, methods and time windows.'
    $('privacy').classList.toggle('error', paths)
    $('copy-status').textContent = ''
    report.querySelector('textarea[readonly]')?.remove()
  }
  $('paths').onchange = privacy
  $('export').onclick = () => {
    $('report-scope').textContent = (demo ? 'Demo data. ' : '') + label[kind] + ' · ' + integer(routes.length) +
      (routes.length === 1 ? ' route. ' : ' routes. ') + 'CSV includes all affected routes, HTML and PDF the first eight, summary the first three. Table filters do not limit exports.'
    $('paths').checked = false
    privacy()
    report.showModal()
  }
  report.onclose = () => {
    $('paths').checked = false
    $('paper').replaceChildren()
    privacy()
  }
  function fallback(text, container) {
    container.querySelector('textarea[readonly]')?.remove()
    const area = node('textarea')
    area.readOnly = true
    area.rows = 7
    area.setAttribute('aria-label', 'Select and copy manually')
    area.value = text
    container.append(area)
    area.select()
  }
  const routeName = (r, i) => r.method + ' ' + (report.open && $('paths').checked ? r.path : 'Route ' + (i + 1))
  const title = () => $('project').value.trim() || 'Release comparison'
  const byline = () => (demo ? 'SAMPLE DATA · ' : '') + ($('author').value.trim() || 'Release Diff') + ' · ' + label[kind]
  const headline = () => 'Error rate ' + percent(rate(data.before, kind)) + ' → ' + percent(rate(data.after, kind)) +
    ' (' + delta(rate(data.after, kind) - rate(data.before, kind)) + ')'
  const intervals = () => ['Before · ' + span(data.before) + ' UTC', 'After · ' + span(data.after) + ' UTC']
  const caution = 'These are HTTP requests. They cannot establish lost orders or prove that a deployment caused a change.'
  $('copy').onclick = async () => {
    const generation = ++copyGeneration
    const summary = [byline(), title(), headline(), ...intervals(), coverage(data), warnings(data, kind),
      ...routes.slice(0, 3).map((r, i) => routeName(r, i) + ' · ' + r.finding + ' · ' +
        percent(rate(r.before, kind)) + ' (' + errors(r.before, kind) + '/' + r.before.hits + ') → ' +
        percent(rate(r.after, kind)) + ' (' + errors(r.after, kind) + '/' + r.after.hits + ')'),
      caution].filter(Boolean).join('\n')
    try {
      await navigator.clipboard.writeText(summary)
      if (generation === copyGeneration) $('copy-status').textContent = 'Summary copied.'
    } catch {
      if (generation !== copyGeneration || !report.open) return
      fallback(summary, report)
      $('copy-status').textContent = 'Select the summary below and copy it.'
    }
  }
  $('csv').onclick = () => {
    const values = [['dataset','type','route','before_start_utc','before_end_utc','after_start_utc','after_end_utc',
      'before_requests','before_errors','after_requests','after_errors','change_pp','finding','skipped_lines','excluded_bots','bot_filter']]
    routes.forEach((r, i) => values.push([demo ? 'demo' : 'import', label[kind], routeName(r,i).replaceAll(';', '%3B'),
      stamp(data.before.start), stamp(data.before.end), stamp(data.after.start), stamp(data.after.end),
      r.before.hits, errors(r.before, kind), r.after.hits, errors(r.after, kind),
      r.change === null ? '' : (100 * r.change).toFixed(6), r.finding, data.stats.invalid, data.stats.excluded, data.stats.skipBots]))
    // Route fields start with a validated HTTP method. Encode semicolons so a
    // spreadsheet that splits on them cannot start a new cell with a formula.
    const csv = values.map(row => row.map(v => '"' + String(v).replaceAll('"','""') + '"').join(',')).join('\r\n')
    save(csv, 'text/csv;charset=utf-8', demo ? 'release-diff-demo.csv' : 'release-diff.csv')
  }
  function renderReport() {
    return handout(data, engine, { demo, kind, paths: report.open && $('paths').checked,
      title: title(), author: $('author').value.trim(), note: $('comment').value.trim() })
  }
  $('html').onclick = () => save(renderReport().html, 'text/html;charset=utf-8',
    demo ? 'release-diff-demo.html' : 'release-diff-report.html')
  function paper() {
    if (!data) return
    const { css, article } = renderReport()
    // Exactly the same escaped fragment as the standalone, script-free handoff.
    const parsed = new DOMParser().parseFromString(article, 'text/html')
    $('paper').replaceChildren(node('style', css), parsed.body.firstElementChild)
  }
  $('print').onclick = () => { paper(); window.print() }
  window.addEventListener('beforeprint', paper)
  window.addEventListener('afterprint', () => $('paper').replaceChildren())
  run({ demo: true, skipBots: true })
}
start().catch(() => { $('status').textContent = 'This tool needs a browser with local JavaScript modules and workers. Try a current desktop browser.' })
