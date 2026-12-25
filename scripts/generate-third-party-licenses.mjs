import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'))
const lockfile = JSON.parse(fs.readFileSync(path.join(rootDir, 'package-lock.json'), 'utf8'))
const lockPackages = lockfile.packages ?? {}

const LICENSE_FILE_CANDIDATES = [
  'LICENSE',
  'LICENSE.txt',
  'LICENSE.md',
  'license',
  'license.txt',
  'license.md',
  'LICENCE',
  'LICENCE.txt',
  'LICENCE.md',
  'COPYING',
  'COPYING.txt'
]

const NOTICE_FILE_CANDIDATES = [
  'NOTICE',
  'NOTICE.txt',
  'NOTICE.md',
  'ThirdPartyNotices.txt',
  'CopyrightNotice.txt'
]

function normalizeNewlines(text) {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
}

function readPackageJson(pkgDir) {
  const pkgJsonPath = path.join(pkgDir, 'package.json')
  if (!fs.existsSync(pkgJsonPath)) return {}
  return JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'))
}

function extractRepoUrl(pkgJson) {
  if (typeof pkgJson.homepage === 'string' && pkgJson.homepage.trim()) {
    return pkgJson.homepage.trim()
  }
  const repo = pkgJson.repository
  if (typeof repo === 'string' && repo.trim()) {
    return repo.trim()
  }
  if (repo && typeof repo.url === 'string' && repo.url.trim()) {
    return repo.url.trim().replace(/^git\+/, '').replace(/\.git$/, '')
  }
  return ''
}

function findMatchingFiles(dir, candidates) {
  if (!fs.existsSync(dir)) return []
  const entries = fs.readdirSync(dir)
  const lowerMap = new Map(entries.map((entry) => [entry.toLowerCase(), entry]))
  const found = []
  for (const candidate of candidates) {
    const match = lowerMap.get(candidate.toLowerCase())
    if (match && !found.includes(match)) {
      found.push(match)
    }
  }
  return found
}

function resolveLockKey(depName, parentKey) {
  if (parentKey) {
    const nestedKey = `${parentKey}/node_modules/${depName}`
    if (lockPackages[nestedKey]) return nestedKey
  }
  const topKey = `node_modules/${depName}`
  if (lockPackages[topKey]) return topKey
  return null
}

function collectRuntimePackages() {
  // Include all runtime dependencies plus renderer-bundled packages from devDependencies
  const rootDepNames = [
    ...Object.keys(rootPkg.dependencies ?? {}),
    'react',
    'react-dom',
    'tailwindcss'
  ]

  const visitedKeys = new Set()
  const dedupedByNameVersion = new Map()

  function walk(lockKey) {
    if (!lockKey || visitedKeys.has(lockKey)) return
    visitedKeys.add(lockKey)

    const lockEntry = lockPackages[lockKey]
    if (!lockEntry) return

    const pkgDir = path.join(rootDir, lockKey)
    const pkgJson = readPackageJson(pkgDir)
    const name = pkgJson.name ?? lockKey.split('node_modules/').pop()
    const version = pkgJson.version ?? lockEntry.version ?? 'unknown'
    const license =
      typeof pkgJson.license === 'string'
        ? pkgJson.license
        : pkgJson.license?.type ?? lockEntry.license ?? 'UNKNOWN'

    const id = `${name}@${version}`
    if (!dedupedByNameVersion.has(id)) {
      dedupedByNameVersion.set(id, {
        name,
        version,
        license,
        url: extractRepoUrl(pkgJson),
        dir: pkgDir
      })
    }

    // Only include tailwindcss itself (for generated utility CSS), not its build-time CLI deps
    if (name === 'tailwindcss') return

    for (const depName of Object.keys(lockEntry.dependencies ?? {})) {
      walk(resolveLockKey(depName, lockKey))
    }
  }

  for (const depName of rootDepNames) {
    walk(resolveLockKey(depName, null))
  }

  return Array.from(dedupedByNameVersion.values()).sort((a, b) => {
    const byName = a.name.localeCompare(b.name, 'en')
    return byName !== 0 ? byName : a.version.localeCompare(b.version, 'en')
  })
}

function renderPackageSection(entry) {
  const lines = []
  lines.push('================================================================================')
  lines.push(`Package: ${entry.name}@${entry.version}`)
  lines.push(`License: ${entry.license}`)
  if (entry.url) {
    lines.push(`URL:     ${entry.url}`)
  }
  lines.push('--------------------------------------------------------------------------------')

  const licenseFiles = findMatchingFiles(entry.dir, LICENSE_FILE_CANDIDATES)
  if (licenseFiles.length > 0) {
    const primaryLicensePath = path.join(entry.dir, licenseFiles[0])
    lines.push(normalizeNewlines(fs.readFileSync(primaryLicensePath, 'utf8')))
  } else {
    lines.push(`(No LICENSE file bundled; declared as ${entry.license} in package.json)`)
  }

  const noticeFiles = findMatchingFiles(entry.dir, NOTICE_FILE_CANDIDATES)
  for (const noticeFile of noticeFiles) {
    const noticePath = path.join(entry.dir, noticeFile)
    lines.push('')
    lines.push(`--- ${noticeFile} ---`)
    lines.push(normalizeNewlines(fs.readFileSync(noticePath, 'utf8')))
  }

  // Include bundled third-party sidecar license files (e.g. playwright-core/lib/*.LICENSE)
  const libDir = path.join(entry.dir, 'lib')
  if (entry.name === 'playwright-core' && fs.existsSync(libDir)) {
    const sidecars = fs
      .readdirSync(libDir)
      .filter((f) => f.endsWith('.LICENSE'))
      .sort((a, b) => a.localeCompare(b, 'en'))
    for (const sidecar of sidecars) {
      lines.push('')
      lines.push(`--- lib/${sidecar} ---`)
      lines.push(normalizeNewlines(fs.readFileSync(path.join(libDir, sidecar), 'utf8')))
    }
  }

  return lines.join('\n')
}

function renderElectronSection() {
  const electronDir = path.join(rootDir, 'node_modules', 'electron')
  const electronPkg = readPackageJson(electronDir)
  const distLicensePath = path.join(electronDir, 'dist', 'LICENSE')
  const rootLicensePath = path.join(electronDir, 'LICENSE')
  const licensePath = fs.existsSync(distLicensePath) ? distLicensePath : rootLicensePath
  const licenseText = fs.existsSync(licensePath)
    ? normalizeNewlines(fs.readFileSync(licensePath, 'utf8'))
    : '(See LICENSE.electron.txt distributed alongside the application binary.)'

  return [
    '================================================================================',
    `Runtime: electron@${electronPkg.version ?? 'unknown'}`,
    `License: ${electronPkg.license ?? 'MIT'}`,
    'URL:     https://www.electronjs.org/',
    '--------------------------------------------------------------------------------',
    licenseText,
    '',
    'Note: Chromium, Node.js, V8, FFmpeg, ICU, and other native components bundled',
    'within the Electron runtime are covered by LICENSES.chromium.html and',
    'LICENSE.electron.txt distributed alongside the application executable.'
  ].join('\n')
}

function renderShadcnSection() {
  return [
    '================================================================================',
    'Component Source: shadcn/ui (src/renderer/src/components/ui/)',
    'License: MIT',
    'URL:     https://ui.shadcn.com/',
    '--------------------------------------------------------------------------------',
    'MIT License',
    '',
    'Copyright (c) 2023 shadcn',
    '',
    'Permission is hereby granted, free of charge, to any person obtaining a copy',
    'of this software and associated documentation files (the "Software"), to deal',
    'in the Software without restriction, including without limitation the rights',
    'to use, copy, modify, merge, publish, distribute, sublicense, and/or sell',
    'copies of the Software, and to permit persons to whom the Software is',
    'furnished to do so, subject to the following conditions:',
    '',
    'The above copyright notice and this permission notice shall be included in all',
    'copies or substantial portions of the Software.',
    '',
    'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
    'IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,',
    'FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE',
    'AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER',
    'LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,',
    'OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE',
    'SOFTWARE.'
  ].join('\n')
}

function main() {
  const packages = collectRuntimePackages()

  const summaryLines = packages.map((p) => `- ${p.name}@${p.version} (${p.license})`)

  const output = [
    `${rootPkg.name} v${rootPkg.version} - Third-Party Software Licenses`,
    '',
    'This application incorporates open-source software components listed below.',
    'The Electron runtime and bundled Chromium/Node.js components are also covered',
    'by LICENSE.electron.txt and LICENSES.chromium.html packaged with the binary.',
    '',
    'Summary of Included Runtime Packages:',
    `- electron (MIT) + Chromium/Node.js runtime (see LICENSES.chromium.html)`,
    '- shadcn/ui component primitives (MIT)',
    ...summaryLines,
    '',
    renderElectronSection(),
    '',
    renderShadcnSection(),
    '',
    ...packages.map(renderPackageSection),
    ''
  ].join('\n')

  const outputPath = path.join(rootDir, 'THIRD-PARTY-LICENSES.txt')
  fs.writeFileSync(outputPath, output, 'utf8')
  console.log(
    `Generated ${path.relative(rootDir, outputPath)} (${packages.length} npm packages + Electron + shadcn/ui)`
  )
}

main()
