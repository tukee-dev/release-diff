// Run from this package against a local agency-site checkout. No credentials or network.
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'

const [, , target, flag] = process.argv
if (!target || (flag && flag !== '--check')) throw Error('Usage: npm run sync -- ../agency-site [--check]')
const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8')
const dest = file => resolve(target, file)
if (JSON.parse(await readFile(dest('package.json'), 'utf8')).name !== 'tukee-dev') throw Error('Expected agency-site checkout')
const prefix = 'src/tools/release-diff/'
const files = [
  ...['engine.mjs', 'report.mjs', 'styles.css', 'app.js', 'bundle.mjs'].map(file => ['src/' + file, prefix + file]),
  ['web/release-diff.astro', 'src/pages/tools/release-diff.astro'],
  ['src/cli.mjs', 'scripts/release-diff.mjs', text => text.replaceAll("from './", "from '../" + prefix)],
  ['tests/cli.test.mjs', 'tests/release-diff.test.mjs', text => text.replaceAll('../src/cli.mjs', '../scripts/release-diff.mjs')
    .replaceAll('../src/', '../' + prefix)],
  ['GUIDE.md', 'docs/release-diff.md', text => text.replaceAll('dist/release-diff.mjs','scripts/release-diff.mjs')
    .replace('You can copy\n' + String.fromCharCode(96) + 'scripts/release-diff.mjs' + String.fromCharCode(96) + ' to another host.',
      'For a stand-alone script, download the CLI from /tools/release-diff/overview.')]
]
for (const [source, path, transform = x => x] of files) {
  const data = transform(await read(source))
  if (flag) {
    if (await readFile(dest(path), 'utf8') !== data) throw Error('Stale copy: ' + path)
  } else {
    await mkdir(dirname(dest(path)), { recursive: true })
    await writeFile(dest(path), data)
  }
}
