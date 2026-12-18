import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('packages the traced Sharp alias as files and rejects unexpected links', { skip: process.platform === 'win32' }, () => {
  const packager = fileURLToPath(new URL('../deployment/package-standalone.mjs', import.meta.url))
  const fixture = mkdtempSync(join(tmpdir(), 'maintflow-package-test-'))
  try {
    const standalone = join(fixture, '.next', 'standalone')
    const modules = join(standalone, '.next', 'node_modules')
    const sharp = join(standalone, 'node_modules', 'sharp')
    for (const dir of [modules, sharp, join(fixture, '.next', 'static'), join(fixture, 'public'), join(fixture, 'deployment')]) {
      mkdirSync(dir, { recursive: true })
    }
    writeFileSync(join(fixture, 'deployment', 'start-standalone.mjs'), '')
    writeFileSync(join(sharp, 'index.js'), 'synthetic package')
    const alias = 'sharp-abc123'
    symlinkSync('../../node_modules/sharp', join(modules, alias), 'dir')
    const run = (archive) => spawnSync(process.execPath, [packager, archive], { cwd: fixture, encoding: 'utf8' })
    const valid = run('package')
    assert.equal(valid.status, 0, valid.stderr)
    const packagedAlias = join(fixture, 'package', '.next', 'node_modules', alias)
    assert.equal(lstatSync(packagedAlias).isSymbolicLink(), false)
    assert.equal(readFileSync(join(packagedAlias, 'index.js'), 'utf8'), 'synthetic package')

    rmSync(join(modules, alias))
    symlinkSync('../../../../public', join(modules, alias), 'dir')
    const badAlias = run('bad-alias')
    assert.notEqual(badAlias.status, 0)
    assert.match(badAlias.stderr, /unexpected link/)

    rmSync(join(modules, alias))
    symlinkSync('../../node_modules/sharp', join(modules, 'unrelated'), 'dir')
    const unrelated = run('bad-package')
    assert.notEqual(unrelated.status, 0)
    assert.match(unrelated.stderr, /unexpected link/)
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})
