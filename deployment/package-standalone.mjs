import { cpSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { basename, join, relative, resolve, sep } from 'node:path'

const destination = resolve(process.argv[2] ?? 'build/standalone-release')
const revision = process.env.GITHUB_SHA ?? null
const privateFile = /^\.env(?:\.|$)|^(?:\.npmrc|id_rsa|id_ed25519)$|\.(?:pem|key|p12|pfx|sqlite3?)$/i
const options = {
  recursive: true,
  filter(path) {
    if (privateFile.test(basename(path))) return false
    const stat = lstatSync(path)
    if (!stat.isFile() && !stat.isDirectory()) throw new Error('Standalone input contains an unexpected link or special file')
    return true
  },
}

// Require a new destination so stale files from a previous build cannot ship.
mkdirSync(join(destination, '..'), { recursive: true })
mkdirSync(destination)
const nextOutput = realpathSync('.next')
const standalone = join(nextOutput, 'standalone')
const sharpAliases = []
cpSync(standalone, destination, {
  ...options,
  filter(path) {
    if (!lstatSync(path).isSymbolicLink()) return options.filter(path)
    const alias = relative(standalone, path).split(sep).join('/')
    const sharp = join(standalone, 'node_modules', 'sharp')
    // Turbopack traces Sharp as an alias of the emitted local package. Archive regular files only.
    if (!/^\.next\/node_modules\/sharp-[a-f0-9]+$/.test(alias) || realpathSync(path) !== sharp) {
      throw new Error('Standalone input contains an unexpected link')
    }
    sharpAliases.push({ alias, sharp })
    return false
  },
})
for (const { alias, sharp } of sharpAliases) {
  cpSync(sharp, join(destination, alias), options)
}
cpSync('public', join(destination, 'public'), options)
if (/^[a-f0-9]{40}$/.test(revision ?? '')) {
  writeFileSync(join(destination, 'public', 'maintflow-revision.txt'), `${revision}\n`)
}
cpSync(join(nextOutput, 'static'), join(destination, '.next', 'static'), options)
cpSync('deployment/start-standalone.mjs', join(destination, 'start.mjs'))
const publicKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
writeFileSync(join(destination, 'release.json'), JSON.stringify({
  revision,
  platform: process.platform,
  arch: process.arch,
  node: process.version,
  target: process.env.RELEASE_TARGET ?? null,
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? null,
  publicKeySha256: publicKey ? createHash('sha256').update(publicKey).digest('hex') : null,
}, null, 2) + '\n')
