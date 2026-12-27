import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { summary } from '../src/cli.mjs'

test('portable files have no local runtime dependencies and match source', async () => {
  const dist = new URL('../dist/', import.meta.url)
  const html = await readFile(new URL('release-diff.html', dist), 'utf8')
  assert.ok(html.startsWith('<!doctype html>'))
  assert.match(html, /connect-src 'none'/)
  assert.doesNotMatch(html, /<script[^>]+src=|<a [^>]*href="\/|is:inline|set:html/)
  for (const mode of ['--json','--markdown','--html']) {
    const args = ['--demo', mode, '--metric', '5xx', '--fail-on-pp', '.5']
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('release-diff.mjs',dist)), ...args], { encoding: 'utf8' })
    assert.equal(result.status, 1, result.stderr)
    assert.equal(result.stdout, await summary(args) + '\n')
  }
})
