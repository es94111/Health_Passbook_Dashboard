import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../check-lockfile.mjs', import.meta.url))

const native = (version) => ({ version, optional: true, os: ['linux'], cpu: ['x64'] })
const css = (version) => ({ version, optionalDependencies: { 'css-linux-x64': version } })

/** Commits `baseline`, leaves `current` in the working tree, runs the check. */
function check(baseline, current, ...args) {
  const root = mkdtempSync(join(tmpdir(), 'check-lockfile-'))
  const lockfile = join(root, 'package-lock.json')
  const write = (packages) => writeFileSync(lockfile, JSON.stringify({ lockfileVersion: 3, packages }))
  const git = (...gitArgs) => execFileSync('git', [
    '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
    ...gitArgs,
  ], { cwd: root, stdio: 'ignore' })
  try {
    git('init')
    write(baseline)
    git('add', 'package-lock.json')
    git('commit', '-m', 'baseline')
    write(current)
    const { status, stderr } = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8' })
    return { status, stderr, packages: JSON.parse(readFileSync(lockfile, 'utf8')).packages }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('reports and restores a top-level platform entry that is still depended on', () => {
  const baseline = { 'node_modules/css': css('2.0.0'), 'node_modules/css-linux-x64': native('2.0.0') }
  const current = { 'node_modules/css': css('2.0.0') }

  const report = check(baseline, current)
  assert.equal(report.status, 1)
  assert.match(report.stderr, /- node_modules\/css-linux-x64$/m)
  assert.deepEqual(check(baseline, current, '--fix').packages, baseline)
})

test('reports a nested platform entry its parent subtree still depends on', () => {
  const kept = {
    'node_modules/css': css('2.0.0'),
    'node_modules/css-linux-x64': native('2.0.0'),
    'node_modules/tool': { version: '1.0.0', dependencies: { css: '1.0.0' } },
    'node_modules/tool/node_modules/css': css('1.0.0'),
  }
  const nested = 'node_modules/tool/node_modules/css-linux-x64'
  const report = check({ ...kept, [nested]: native('1.0.0') }, kept)
  assert.equal(report.status, 1)
  assert.ok(report.stderr.includes(`- ${nested}\n`))
})

test('restores in one pass an entry whose only dependent was pruned with it', () => {
  const wasm = 'node_modules/css-wasm32'
  const baseline = {
    'node_modules/css': { version: '2.0.0', optionalDependencies: { 'css-wasm32': '2.0.0' } },
    [wasm]: { version: '2.0.0', optional: true, cpu: ['wasm32'], dependencies: { core: '1.0.0' } },
    [`${wasm}/node_modules/core`]: { version: '1.0.0', optional: true, dependencies: { threads: '1.0.0' } },
    [`${wasm}/node_modules/threads`]: { version: '1.0.0', optional: true },
  }
  const { [wasm]: kept, 'node_modules/css': css } = baseline
  const current = { 'node_modules/css': css, [wasm]: kept }
  assert.equal(check(baseline, current).status, 1)
  assert.deepEqual(check(baseline, current, '--fix').packages, baseline)
  assert.deepEqual(check(baseline, { 'node_modules/css': css }, '--fix').packages, baseline)
})

test('accepts dropping a nested leftover that only the top-level copy references', () => {
  const kept = {
    'node_modules/css': css('2.0.0'),
    'node_modules/css-linux-x64': native('2.0.0'),
    'node_modules/tool': { version: '1.0.0', dependencies: { css: '2.0.0' } },
  }
  const report = check({ ...kept, 'node_modules/tool/node_modules/css-linux-x64': native('1.0.0') }, kept)
  assert.equal(report.status, 0, report.stderr)
})

test('reports a platform field dropped from an unchanged entry', () => {
  const entry = { version: '1.0.0', optional: true, libc: ['musl'] }
  const report = check({ 'node_modules/css-musl': entry }, { 'node_modules/css-musl': { ...entry, libc: undefined } })
  assert.equal(report.status, 1)
  assert.match(report.stderr, /css-musl \(libc\)/)
})
