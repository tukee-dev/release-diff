import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { bundle } from '../src/bundle.mjs'

const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8')
const [template, styles, engine, renderer, app, cli] = await Promise.all([
  'web/release-diff.astro', 'src/styles.css', 'src/engine.mjs', 'src/report.mjs', 'src/app.js', 'src/cli.mjs'
].map(read))
const values = { styles, engine, renderer, app }
const html = template.replaceAll('\r\n', '\n').replace(/^---[\s\S]+?\n---\n/, '')
  .replace('href={SITE_URL + "/tools/release-diff"}', 'href="https://tukee.dev/tools/release-diff"')
  .replace('href={"mailto:" + CONTACT.email + "?subject=Release%20Diff%20feedback"}',
    'href="mailto:hello@tukee.dev?subject=Release%20Diff%20feedback"')
  .replaceAll('href="/', 'href="https://tukee.dev/')
  .replace(/ is:inline set:html=\{(\w+)\}>/g, (_, key) => '>' + values[key])
if (/href=\{|set:html|is:inline|>undefined</.test(html)) throw Error('Unsupported template expression')
const dist = new URL('../dist/', import.meta.url)
await mkdir(dist, { recursive: true })
await writeFile(new URL('release-diff.html', dist), html)
await writeFile(new URL('release-diff.mjs', dist), bundle(cli, engine, renderer), { mode: 0o755 })
