// Static report shared between print, the HTML download and the server-side CLI.
// Keep arbitrary labels and log fields strictly in escaped text, never in CSS/URLs.
const escape = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
const num = n => n.toLocaleString('en-US')
const percent = n => n === null ? '—' : (n > 0 && n < 0.00005 ? '&lt;0.01' : (100 * n).toFixed(2)) + '%'
const stamp = t => new Date(t).toISOString().slice(0,19).replace('T', ' ')
const interval = w => stamp(w.start) + ' – ' + stamp(w.end).slice(stamp(w.start).slice(0,10) === stamp(w.end).slice(0,10) ? 11 : 0)

const css = `
#handout { font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif; color: #172028; font-variant-numeric: tabular-nums; overflow-wrap: anywhere }
#handout * { box-sizing: border-box }
#handout .brand { display: flex; justify-content: space-between; gap: 20px; font-size: 13px; font-weight: 650; color: #08674f; border-bottom: 2px solid #109a78; padding-bottom: 14px }
#handout .brand span { max-width: 62% }
#handout .brand b { font-size: 11px; text-align: right; letter-spacing: 1px }
#handout h1 { margin: 24px 0 4px; font-size: 30px; letter-spacing: -.04em; line-height: 1.2 }
#handout h2 { font-size: 17px; margin: 20px 0 8px; letter-spacing: -.02em }
#handout p { color: #4a5766; margin: 6px 0 }
#handout .pair { display: flex; gap: 16px; margin-top: 20px }
#handout .pair div { flex: 1; padding: 14px 0; border-top: 1px solid #dfe4e5; border-bottom: 1px solid #dfe4e5 }
#handout strong { display: block; font-size: 28px; letter-spacing: -.04em }
#handout .mini { text-transform: uppercase; letter-spacing: .07em; font-weight: 600; font-size: 11px }
#handout svg { width: 100%; margin-top: 15px; display: block }
#handout table { border-collapse: collapse; width: 100%; text-align: right; table-layout: fixed }
#handout th, #handout td { padding: 7px 4px; border-bottom: 1px solid #e3e7e8; font-weight: 450; font-size: 13px; white-space: normal }
#handout tr { break-inside: avoid }
#handout th:first-child, #handout td:first-child { width: 34%; text-align: left; padding-left: 0 }
#handout th { color: #596372; font-size: 12px; font-weight: 600 }
#handout .up { color: #b33a1c }
#handout .down { color: #08674f }
#handout .note { border-left: 3px solid #109a78; padding-left: 12px; white-space: pre-line }
#handout .small { margin-top: 14px; font-size: 12px; color: #576371 }
@media screen and (max-width:560px) {
  #handout .pair { flex-direction: column; gap: 6px }
  #handout td, #handout th { font-size: 11px; padding: 6px 2px }
  #handout .pair div { border-bottom: 0 }
}
@media print {
  @page { margin: 14mm; size: A4 }
  #handout { font-size: 10pt }
  #handout td, #handout th { padding: 1.7mm 0; font-size: 9pt }
  #handout .pair { margin-top: 10px }
  #handout .pair div { padding: 6px 0 }
  #handout h2 { margin-top: 14px }
}`

export function handout(data, engine, { demo = false, paths = false, kind = 'all', title = 'Release comparison',
  author = '', note = '', gate = null } = {}) {
  const { ranked, errors, rate, advice, coverage, warnings } = engine
  const { before, after } = data
  const rows = ranked(data.routes, kind)
  const metric = { all: '404 + 5xx', missing: '404', server: '5xx' }[kind]
  const bins = before.slots.concat(after.slots)
  const peak = Math.max(...bins.map(b => rate(b,kind) || 0))
  const chart = bins.map((b, i) => {
    const height = peak ? 76 * rate(b,kind) / peak : 0
    return `<rect x="${i * 15 + (i >= 24 ? 10 : 0)}" y="${80-height}" width="11" height="${height}" rx="2" fill="${i < 24 ? '#109a78' : '#e97047'}"/>`
  }).join('')
  const article = `<div id="handout">
    <div class="brand"><span>${escape(author || 'Release Diff')}</span><b>${demo ? 'SAMPLE DATA · ' : ''}HTTP ${metric}</b></div>
    <h1>${escape(title)}</h1>
    <p>Share of requests returning ${metric} errors · UTC</p>
    <div class="pair">${ [before, after].map((w, i) =>
      `<div><span class="mini">${i ? 'After' : 'Before'}</span><strong>${percent(rate(w,kind))}</strong>
      ${num(errors(w,kind))} errors in ${num(w.hits)} requests<p>${interval(w)}</p></div>`).join('')}</div>
    <svg viewBox="0 0 728 82" role="img" aria-label="Before and after error rates with a common vertical scale">
      <path d="M0 80H728M363 0V80" stroke="#aab4bd" stroke-dasharray="3 2"/>${chart}
    </svg>
    <p class="small">24 intervals per window · peak ${percent(peak)} · ${escape(coverage(data))}</p>
    ${warnings(data, kind) ? `<p class="up">${escape(warnings(data, kind))}</p>` : ''}
    ${gate ? `<p>Aggregate release threshold: <b>${escape(gate.result.toUpperCase())}</b> at +${escape(gate.thresholdPp)} pp. A passing threshold does not rule out route-level regressions.</p>` : ''}
    <h2>Affected routes · ${Math.min(8, rows.length)} of ${num(rows.length)}</h2>
    <table><thead><tr><th>Route</th><th>Before</th><th>After</th><th>Errors after</th><th>Finding</th></tr></thead>
    <tbody>${rows.slice(0,8).map((r,i) => `<tr><td>${escape(r.method)} ${paths ? escape(r.path) : 'Route ' + (i+1)}</td>
      <td>${percent(rate(r.before, kind))}</td><td>${percent(rate(r.after, kind))}</td>
      <td>${r.after.hits ? num(errors(r.after, kind)) + ' / ' + num(r.after.hits) : '—'}</td>
      <td class="${r.change > 0 ? 'up' : r.change < 0 ? 'down' : ''}">${escape(r.finding)}</td></tr>`).join('')}</tbody></table>
    <p class="small">A dash means no requests in that window. Increases are ranked by excess errors at the later traffic volume.</p>
    <h2>${note ? 'Reviewer note' : 'Next check'}</h2>
    <p class="note">${escape(note || (rows.length ? advice(rows[0], kind) : 'Verify coverage against another time window.'))}</p>
    <p class="small">HTTP requests alone cannot establish lost orders or prove that a deployment caused a change.</p>
  </div>`
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <title>${escape(title)}</title><style>body{max-width:820px;margin:36px auto;padding:0 4%}@media print{body{margin:0;padding:0}}${css}</style>
    </head><body>${article}</body></html>`
  return { article, css, html }
}
