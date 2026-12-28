import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PNG } from 'pngjs'
import {
  getMessages,
  resolveLocaleFromPreference,
  setLocale,
  t
} from '../src/locales'
import { formatBrowserError, formatHttpStatusError, stripRawErrorNoise } from '../src/shared/errorMapper'
import {
  buildJsonAlignedRows,
  getRowId,
  MAX_ACTIONS_PER_PAGE,
  MAX_JSON_PAGES,
  parsePagesJson,
  resolveRelativeSiteUrl,
  SAMPLE_PAGES_JSON
} from '../src/shared/pagesJson'
import {
  alignCrawledPages,
  applyExcludedDirectoriesToRows,
  extractBaseDirectory,
  getDistinctDomainLabels,
  hasCrossOriginIframeSrc,
  isPathExcluded,
  isWithinBaseDirectory,
  normalizeUrlPath,
  parseExcludedDirectories,
  parseSiteUrl,
  resolveCrawlableUrl,
  sanitizeDomainForFilename,
  sanitizePagePathForFilename,
  sanitizeVrtSettings,
  stripUrlCredentials
} from '../src/shared/sanitize'
import { DEFAULT_VRT_SETTINGS, type AlignedUrlRow } from '../src/shared/types'
import { isRowNeedsReview } from '../src/shared/vrtFilter'
import {
  checkAvailableBrowser,
  isNavigationInterruptedError,
  launchSystemBrowser,
  navigateWithRecovery
} from '../src/main/browser'
import { generateVrtConfigFile } from '../src/main/configGenerator'
import { crawlTwoSites } from '../src/main/crawler'
import { generateHtmlReport } from '../src/main/reportGenerator'
import {
  resolveTaskbarProgress,
  TaskbarProgressController,
  type TaskbarProgressTarget
} from '../src/main/taskbarProgress'
import { comparePngBuffers, runVrtComparison, validateOutputDirectory } from '../src/main/vrtRunner'

function createSolidPng(width: number, height: number, r: number, g: number, b: number): Buffer {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (width * y + x) << 2
      png.data[idx] = r
      png.data[idx + 1] = g
      png.data[idx + 2] = b
      png.data[idx + 3] = 255
    }
  }
  return PNG.sync.write(png)
}

function createPartialDiffPng(width: number, height: number, diffPixelCount: number): Buffer {
  const png = new PNG({ width, height })
  for (let i = 0; i < width * height; i++) {
    const idx = i << 2
    const isDiff = i < diffPixelCount
    png.data[idx] = isDiff ? 0 : 255
    png.data[idx + 1] = isDiff ? 0 : 255
    png.data[idx + 2] = isDiff ? 0 : 255
    png.data[idx + 3] = 255
  }
  return PNG.sync.write(png)
}

function runUnitTests(): void {
  // 1. Filename sanitization rules from AGENTS.md
  assert.equal(sanitizePagePathForFilename('/'), 'index')
  assert.equal(sanitizePagePathForFilename(''), 'index')
  assert.equal(sanitizePagePathForFilename('/about/'), 'about')
  assert.equal(sanitizePagePathForFilename('/blog/post-1.html'), 'blog_post-1.html')
  assert.equal(sanitizePagePathForFilename('/search?q=a:b*c'), 'search_q=a_b_c')

  // 2. Domain sanitization & distinct labels
  assert.equal(sanitizeDomainForFilename('http://127.0.0.1:4101/'), '127.0.0.1_4101')
  assert.equal(sanitizeDomainForFilename('https://staging.example.com/path'), 'staging.example.com')
  assert.deepEqual(
    getDistinctDomainLabels('https://example.com/a', 'https://example.com/b'),
    ['example.com_siteA', 'example.com_siteB']
  )

  // 3. Crawl URL filtering & normalization
  assert.equal(
    resolveCrawlableUrl('/about#section', 'https://example.com/', 'https://example.com')?.toString(),
    'https://example.com/about'
  )
  assert.equal(
    resolveCrawlableUrl('https://other.com/page', 'https://example.com/', 'https://example.com'),
    null
  )
  assert.equal(
    resolveCrawlableUrl('/assets/logo.png', 'https://example.com/', 'https://example.com'),
    null
  )
  assert.equal(
    resolveCrawlableUrl('mailto:test@example.com', 'https://example.com/', 'https://example.com'),
    null
  )

  // 3b. Virtual root directory extraction, boundary checks, and relative path normalization
  assert.equal(extractBaseDirectory(new URL('https://example.com/')), '/')
  assert.equal(extractBaseDirectory(new URL('http://dev.local/siteA/')), '/siteA/')
  assert.equal(extractBaseDirectory(new URL('http://dev.local/siteA')), '/siteA/')
  assert.equal(extractBaseDirectory(new URL('http://dev.local/siteA/index.html')), '/siteA/')
  assert.equal(extractBaseDirectory(new URL('http://dev.local/example.com')), '/example.com/')
  assert.equal(extractBaseDirectory(new URL('http://dev.local/a/b/sub')), '/a/b/sub/')

  assert.equal(isWithinBaseDirectory('/siteA', '/siteA/'), true)
  assert.equal(isWithinBaseDirectory('/siteA/', '/siteA/'), true)
  assert.equal(isWithinBaseDirectory('/siteA/about.html', '/siteA/'), true)
  assert.equal(isWithinBaseDirectory('/siteA-other/about.html', '/siteA/'), false)
  assert.equal(isWithinBaseDirectory('/siteB/about.html', '/siteA/'), false)
  assert.equal(isWithinBaseDirectory('/', '/siteA/'), false)

  assert.equal(normalizeUrlPath(new URL('http://dev.local/siteA/'), '/siteA/'), '/')
  assert.equal(normalizeUrlPath(new URL('http://dev.local/siteA'), '/siteA/'), '/')
  assert.equal(normalizeUrlPath(new URL('http://dev.local/siteA/about/team.html'), '/siteA/'), '/about/team.html')

  assert.equal(
    resolveCrawlableUrl('/siteA/about.html', 'http://dev.local/siteA/', 'http://dev.local', '/siteA/')?.toString(),
    'http://dev.local/siteA/about.html'
  )
  assert.equal(
    resolveCrawlableUrl('../siteB/about.html', 'http://dev.local/siteA/', 'http://dev.local', '/siteA/'),
    null
  )
  assert.equal(
    resolveCrawlableUrl('/', 'http://dev.local/siteA/', 'http://dev.local', '/siteA/'),
    null
  )

  // 4. Alignment & sorting
  const aligned = alignCrawledPages(
    [
      { path: '/z', fullUrl: 'http://a/z', title: 'Z', status: 200 },
      { path: '/', fullUrl: 'http://a/', title: 'Home', status: 200 },
      { path: '/only-a', fullUrl: 'http://a/only-a', title: 'Only A', status: 200 }
    ],
    [
      { path: '/', fullUrl: 'http://b/', title: 'Home B', status: 200 },
      { path: '/z', fullUrl: 'http://b/z', title: 'Z B', status: 200 }
    ]
  )
  assert.deepEqual(
    aligned.map((r) => r.path),
    ['/', '/only-a', '/z']
  )
  assert.equal(aligned[0].existsInBoth, true)
  assert.equal(aligned[0].checked, true)
  assert.equal(aligned[1].existsInBoth, false)
  assert.equal(aligned[1].checked, false)

  // 5. Image diff, 3-level threshold (ok / warn / ng) & height-mismatch padding
  const whiteA = createSolidPng(100, 100, 255, 255, 255)
  const whiteB = createSolidPng(100, 100, 255, 255, 255)
  const sameResult = comparePngBuffers(whiteA, whiteB, 0.1, 2, 10)
  assert.equal(sameResult.status, 'ok')
  assert.equal(sameResult.passed, true)
  assert.equal(sameResult.diffPixels, 0)

  // Identical images stay OK even when thresholds are set to 0%
  const zeroThresholdSame = comparePngBuffers(whiteA, whiteB, 0.1, 0, 0)
  assert.equal(zeroThresholdSame.status, 'ok')

  // Boundary checks on 100x100 (10,000px) with default 2% warn / 10% ng
  assert.equal(comparePngBuffers(whiteA, createPartialDiffPng(100, 100, 199), 0.1, 2, 10).status, 'ok')
  assert.equal(comparePngBuffers(whiteA, createPartialDiffPng(100, 100, 200), 0.1, 2, 10).status, 'warn')
  assert.equal(comparePngBuffers(whiteA, createPartialDiffPng(100, 100, 999), 0.1, 2, 10).status, 'warn')
  assert.equal(comparePngBuffers(whiteA, createPartialDiffPng(100, 100, 1000), 0.1, 2, 10).status, 'ng')
  // Custom threshold: 10% diff becomes warn when warn=5%, ng=20%
  assert.equal(comparePngBuffers(whiteA, createPartialDiffPng(100, 100, 1000), 0.1, 5, 20).status, 'warn')

  const blueTall = createSolidPng(100, 140, 30, 60, 200)
  const diffResult = comparePngBuffers(whiteA, blueTall, 0.1, 2, 10)
  assert.equal(diffResult.status, 'ng')
  assert.equal(diffResult.passed, false)
  assert.equal(diffResult.totalPixels, 100 * 140)
  assert.ok(diffResult.diffPixels > 0)

  // 6. Localized error message mapping & IPC noise stripping
  assert.ok(
    formatBrowserError(
      new Error('page.goto: net::ERR_NAME_NOT_RESOLVED at https://missing.invalid/\nCall log:\n  - navigating')
    ).includes('ホスト名が見つかりませんでした')
  )
  assert.ok(
    formatBrowserError(
      new Error('page.goto: net::ERR_INVALID_AUTH_CREDENTIALS at https://example.com/')
    ).includes('Basic認証に失敗しました')
  )
  assert.ok(
    formatBrowserError(new Error('page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:9999/')).includes(
      '接続が拒否されました'
    )
  )
  assert.ok(
    formatBrowserError(new Error('page.goto: Timeout 30000ms exceeded.\nCall log:\n  - nav')).includes(
      'タイムアウトしました'
    )
  )
  assert.ok(
    formatBrowserError(new Error('page.goto: net::ERR_SSL_PROTOCOL_ERROR at https://localhost:3000/')).includes(
      'SSL/TLS接続に失敗しました'
    )
  )
  assert.ok(
    formatBrowserError(
      new Error(
        'page.goto: Navigation to "https://example.com/a" is interrupted by another navigation to "https://example.com/b"'
      )
    ).includes('別の画面遷移')
  )
  assert.equal(
    isNavigationInterruptedError(
      new Error('page.goto: Navigation to "https://a/" is interrupted by another navigation to "https://b/"')
    ),
    true
  )
  assert.equal(isNavigationInterruptedError(new Error('net::ERR_CONNECTION_REFUSED')), false)
  assert.ok(
    formatHttpStatusError('比較元サイト', 'https://example.com/', 403).includes('HTTP 403')
  )
  assert.ok(
    formatHttpStatusError('比較元サイト', 'https://example.com/missing', 404).includes('HTTP 404')
  )
  assert.equal(
    stripRawErrorNoise("Error invoking remote method 'vrt:crawl': Error: 比較元サイトへの接続に失敗しました"),
    '比較元サイトへの接続に失敗しました'
  )

  // 7. Pages JSON parsing, validation, relative URL resolution & row building
  const parsedPages = parsePagesJson(
    JSON.stringify({
      pages: [
        {
          path: 'about#section',
          name: 'about_menu',
          devices: ['sp'],
          actions: [
            { type: 'click', selector: '.menu-btn' },
            { type: 'waitForSelector', selector: '.drawer.open', state: 'visible', timeoutMs: 5000 },
            { type: 'wait', ms: 200 }
          ]
        },
        {
          path: '/form?tab=1',
          actions: [
            { type: 'hover', selector: '.nav-item' },
            { type: 'fill', selector: '#name', value: 'Alice' },
            { type: 'selectOption', selector: '#role', value: 'admin' },
            { type: 'press', key: 'Escape' },
            { type: 'scrollTo', y: 400 }
          ]
        }
      ]
    })
  )
  assert.equal(parsedPages.length, 2)
  assert.equal(parsedPages[0].path, '/about')
  assert.deepEqual(parsedPages[0].devices, ['sp'])
  assert.equal(parsedPages[1].path, '/form?tab=1')
  assert.deepEqual(parsedPages[1].devices, ['pc', 'sp'])

  assert.throws(() => parsePagesJson('{invalid'), /構文エラー/)
  assert.throws(() => parsePagesJson(JSON.stringify({ pages: [] })), /1件以上/)
  assert.throws(
    () => parsePagesJson(JSON.stringify({ pages: [{ path: 'https://example.com/a' }] })),
    /相対パス/
  )
  assert.throws(
    () =>
      parsePagesJson(
        JSON.stringify({ pages: [{ path: '/', actions: [{ type: 'eval', code: '1+1' }] }] })
      ),
    /未対応/
  )
  assert.throws(
    () => parsePagesJson(JSON.stringify({ pages: [{ path: '/', actions: [{ type: 'scrollTo' }] }] })),
    /selector または y/
  )

  assert.equal(
    resolveRelativeSiteUrl('http://dev.local/siteA/', '/about?x=1'),
    'http://dev.local/siteA/about?x=1'
  )
  assert.equal(
    resolveRelativeSiteUrl('http://dev.local/siteA/index.html', '/'),
    'http://dev.local/siteA/'
  )

  const jsonRows1 = buildJsonAlignedRows(parsedPages, 'https://a.example.com/', 'https://b.example.com/', [])
  assert.equal(jsonRows1.length, 2)
  assert.equal(jsonRows1[0].pc.status, 'skipped')
  assert.equal(jsonRows1[0].sp.status, 'pending')
  assert.equal(jsonRows1[0].siteA?.fullUrl, 'https://a.example.com/about')
  const jsonRows2 = buildJsonAlignedRows(parsedPages, 'https://a.example.com/', 'https://b.example.com/', jsonRows1)
  assert.notEqual(getRowId(jsonRows1[0]), getRowId(jsonRows2[0]))

  const sampleParsed = parsePagesJson(SAMPLE_PAGES_JSON)
  assert.equal(sampleParsed.length, 3)
  assert.equal(sampleParsed[0].name, 'top_pc_megamenu')
  assert.equal(sampleParsed[1].name, 'top_sp_menu_open')
  assert.equal(sampleParsed[2].name, 'contact_filled')

  // 8. i18n locale resolution, key parity & English translations
  assert.equal(resolveLocaleFromPreference('auto', 'ja'), 'ja')
  assert.equal(resolveLocaleFromPreference('auto', 'ja-JP'), 'ja')
  assert.equal(resolveLocaleFromPreference('auto', 'en-US'), 'en')
  assert.equal(resolveLocaleFromPreference('auto', 'fr-FR'), 'en')
  assert.equal(resolveLocaleFromPreference('auto', 'zh-CN'), 'en')
  assert.equal(resolveLocaleFromPreference('auto', ''), 'en')
  assert.equal(resolveLocaleFromPreference('ja', 'en-US'), 'ja')
  assert.equal(resolveLocaleFromPreference('en', 'ja-JP'), 'en')

  function collectKeys(obj: Record<string, unknown>, prefix = ''): string[] {
    return Object.keys(obj)
      .sort()
      .flatMap((k) => {
        const val = obj[k]
        const fullKey = prefix ? `${prefix}.${k}` : k
        if (val && typeof val === 'object' && !Array.isArray(val)) {
          return collectKeys(val as Record<string, unknown>, fullKey)
        }
        return [fullKey]
      })
  }
  assert.deepEqual(
    collectKeys(getMessages('ja') as unknown as Record<string, unknown>),
    collectKeys(getMessages('en') as unknown as Record<string, unknown>),
    'Locale files ja.json and en.json must have identical keys'
  )

  setLocale('en')
  try {
    assert.equal(t('nav.startVrt'), 'Start VRT')
    assert.equal(t('nav.excludeDirsLabel'), 'Excluded Directories')
    assert.equal(t('settings.languageAuto'), 'Auto')
    assert.equal(t('settings.languageJa'), '日本語')
    assert.equal(t('settings.languageEn'), 'English')
    assert.throws(() => parsePagesJson('{invalid'), /Invalid JSON syntax/)
  } finally {
    setLocale('ja')
  }

  // 9. Excluded directories parsing, boundary matching & row application (including JSON rows)
  assert.deepEqual(
    parseExcludedDirectories('\n  blog \r\n /news/\n/news\n/\n///\n//admin/sub?x=1#top\n'),
    ['/blog/', '/news/', '/admin/sub/']
  )
  const sampleExcluded = ['/blog/', '/news/2025/']
  assert.equal(isPathExcluded('/blog', sampleExcluded), true)
  assert.equal(isPathExcluded('/blog/', sampleExcluded), true)
  assert.equal(isPathExcluded('/blog/post-1.html', sampleExcluded), true)
  assert.equal(isPathExcluded('/blog?page=2', sampleExcluded), true)
  assert.equal(isPathExcluded('/blog-archive', sampleExcluded), false)
  assert.equal(isPathExcluded('/blogger/about', sampleExcluded), false)
  assert.equal(isPathExcluded('/news/2025/01', sampleExcluded), true)
  assert.equal(isPathExcluded('/news/2024/01', sampleExcluded), false)
  assert.equal(isPathExcluded('/', sampleExcluded), false)

  const crawlRowsForExclude = alignCrawledPages(
    [
      { path: '/', fullUrl: 'http://a/', title: 'Home', status: 200 },
      { path: '/blog/post-1', fullUrl: 'http://a/blog/post-1', title: 'Blog 1', status: 200 },
      { path: '/blog-archive', fullUrl: 'http://a/blog-archive', title: 'Archive', status: 200 }
    ],
    [
      { path: '/', fullUrl: 'http://b/', title: 'Home', status: 200 },
      { path: '/blog/post-1', fullUrl: 'http://b/blog/post-1', title: 'Blog 1', status: 200 },
      { path: '/blog-archive', fullUrl: 'http://b/blog-archive', title: 'Archive', status: 200 }
    ]
  )
  const jsonRowsForExclude = buildJsonAlignedRows(
    parsePagesJson(
      JSON.stringify({
        pages: [
          { path: '/blog/custom', name: 'blog_custom' },
          { path: '/about', name: 'about_custom' }
        ]
      })
    ),
    'http://a/',
    'http://b/',
    crawlRowsForExclude
  )
  const combinedForExclude = [...crawlRowsForExclude, ...jsonRowsForExclude]
  const applied = applyExcludedDirectoriesToRows(combinedForExclude, ['blog'])
  assert.equal(applied.excludedCount, 2, 'Should uncheck both crawled and JSON rows under /blog/')
  assert.equal(applied.rows.find((r) => r.path === '/')?.checked, true)
  assert.equal(applied.rows.find((r) => r.path === '/blog/post-1')?.checked, false)
  assert.equal(applied.rows.find((r) => r.path === '/blog-archive')?.checked, true)
  assert.equal(applied.rows.find((r) => r.path === '/blog/custom')?.checked, false)
  assert.equal(applied.rows.find((r) => r.path === '/about')?.checked, true)

  // 10. Security hardening checks
  // 10a. Embedded URL credentials rejection & stripping
  assert.throws(() => parseSiteUrl('https://alice:secret123@example.com/'), /credentials/i)
  assert.equal(
    stripUrlCredentials('https://alice:secret123@staging.example.com/path?x=1'),
    'https://staging.example.com/path?x=1'
  )

  // 10b. Runtime settings sanitization & safe TLS default
  assert.equal(DEFAULT_VRT_SETTINGS.ignoreHttpsErrors, false)
  const tamperedSettings = sanitizeVrtSettings({
    pcWidth: '1280; process.exit(1)' as unknown as number,
    colorThreshold: Number.NaN,
    maxPages: 999999,
    fixedElementsMode: 'evil' as unknown as 'keep',
    ignoreHttpsErrors: undefined
  })
  assert.equal(tamperedSettings.pcWidth, DEFAULT_VRT_SETTINGS.pcWidth)
  assert.equal(tamperedSettings.colorThreshold, DEFAULT_VRT_SETTINGS.colorThreshold)
  assert.equal(tamperedSettings.maxPages, 2000)
  assert.equal(tamperedSettings.fixedElementsMode, 'keep')
  assert.equal(tamperedSettings.ignoreHttpsErrors, false)

  // 10c. Filename sanitization (Windows reserved names, dot segments, URL chars, length cap)
  assert.equal(sanitizePagePathForFilename('CON'), '_CON')
  assert.equal(sanitizePagePathForFilename('nul.html'), '_nul.html')
  assert.equal(sanitizePagePathForFilename('..'), 'index')
  assert.equal(sanitizePagePathForFilename('/a#b%20c'), 'a_b_20c')
  const longName = sanitizePagePathForFilename(`/${'a'.repeat(250)}`)
  assert.ok(longName.length <= 120, `Expected sanitized filename <= 120 chars, got ${longName.length}`)

  // 10d. Output directory validation (UNC, root, OS system folders rejected)
  assert.throws(() => validateOutputDirectory('\\\\evil-server\\share\\out'))
  assert.throws(() => validateOutputDirectory('//evil-server/share/out'))
  if (process.platform === 'win32') {
    assert.throws(() => validateOutputDirectory('C:\\'))
    assert.throws(() => validateOutputDirectory('C:\\Windows\\Temp'))
  }
  assert.ok(validateOutputDirectory(path.join(os.tmpdir(), 'vrt2sites-valid-out')).includes('vrt2sites-valid-out'))

  // 10e. pages.json virtual root boundary & size/count limits
  assert.throws(
    () => resolveRelativeSiteUrl('http://dev.local/siteA/', '/../siteB/secret'),
    /ベースディレクトリ外/
  )
  assert.throws(
    () =>
      parsePagesJson(
        JSON.stringify({
          pages: Array.from({ length: MAX_JSON_PAGES + 1 }, (_, i) => ({ path: `/p${i}` }))
        })
      ),
    /上限/
  )
  assert.throws(
    () =>
      parsePagesJson(
        JSON.stringify({
          pages: [
            {
              path: '/',
              actions: Array.from({ length: MAX_ACTIONS_PER_PAGE + 1 }, () => ({
                type: 'wait',
                ms: 10
              }))
            }
          ]
        })
      ),
    /上限/
  )

  // 11. Taskbar progress calculation & controller state transitions
  assert.deepEqual(
    resolveTaskbarProgress({ phase: 'crawl', message: 'crawling', current: 3, total: 100 }, 'win32'),
    { progress: 2, options: { mode: 'indeterminate' } }
  )
  assert.deepEqual(
    resolveTaskbarProgress({ phase: 'crawl', message: 'crawling', current: 3, total: 100 }, 'darwin'),
    { progress: 2 }
  )
  assert.deepEqual(
    resolveTaskbarProgress({ phase: 'vrt', message: 'starting', current: 0, total: 4 }, 'win32'),
    { progress: 2, options: { mode: 'indeterminate' } }
  )
  assert.deepEqual(
    resolveTaskbarProgress({ phase: 'vrt', message: 'capturing', current: 2, total: 4 }, 'win32'),
    { progress: 0.5, options: { mode: 'normal' } }
  )
  assert.deepEqual(
    resolveTaskbarProgress({ phase: 'vrt', message: 'capturing', current: 6, total: 4 }, 'darwin'),
    { progress: 1 }
  )

  const winCalls: Array<{ progress: number; mode?: string }> = []
  let winDestroyed = false
  const mockWinTarget: TaskbarProgressTarget = {
    isDestroyed: () => winDestroyed,
    setProgressBar: (progress, options) => {
      winCalls.push({ progress, mode: options?.mode })
    }
  }
  const winController = new TaskbarProgressController(() => mockWinTarget, {
    platform: 'win32',
    activeErrorDurationMs: 0
  })
  winController.startIndeterminate()
  winController.update({ phase: 'vrt', message: 'step', current: 1, total: 4 })
  winController.clear()
  // clearError when no error is active must be a no-op
  winController.clearError()
  // Inactive error keeps red error bar until focus (clearError)
  winController.showError(true)
  winController.clearError()
  // Destroyed window must not receive setProgressBar calls
  winDestroyed = true
  winController.startIndeterminate()

  assert.deepEqual(winCalls, [
    { progress: 2, mode: 'indeterminate' },
    { progress: 0.25, mode: 'normal' },
    { progress: -1, mode: 'none' },
    { progress: 1, mode: 'error' },
    { progress: -1, mode: 'none' }
  ])

  const macCalls: Array<{ progress: number; mode?: string }> = []
  const macController = new TaskbarProgressController(
    () => ({
      isDestroyed: () => false,
      setProgressBar: (progress, options) => {
        macCalls.push({ progress, mode: options?.mode })
      }
    }),
    { platform: 'darwin' }
  )
  macController.showError(true)
  assert.deepEqual(macCalls, [{ progress: -1, mode: undefined }])

  // 12. Needs-review row filtering (Plan B: warn / ng / error / single-side only; exclude all-OK & pending)
  const makeFilterRow = (
    overrides: Partial<AlignedUrlRow>
  ): AlignedUrlRow => ({
    path: '/sample',
    siteA: { path: '/sample', fullUrl: 'https://a.example.com/sample', title: 'A', status: 200 },
    siteB: { path: '/sample', fullUrl: 'https://b.example.com/sample', title: 'B', status: 200 },
    existsInBoth: true,
    checked: true,
    pc: { status: 'ok', diffPercent: 0 },
    sp: { status: 'ok', diffPercent: 0 },
    ...overrides
  })
  assert.equal(isRowNeedsReview(makeFilterRow({})), false)
  assert.equal(isRowNeedsReview(makeFilterRow({ sp: { status: 'skipped' } })), false)
  assert.equal(
    isRowNeedsReview(makeFilterRow({ checked: false, pc: { status: 'pending' }, sp: { status: 'pending' } })),
    false
  )
  assert.equal(
    isRowNeedsReview(makeFilterRow({ checked: false, pc: { status: 'pending' }, sp: { status: 'skipped' } })),
    false
  )
  assert.equal(isRowNeedsReview(makeFilterRow({ pc: { status: 'warn', diffPercent: 3 } })), true)
  assert.equal(isRowNeedsReview(makeFilterRow({ sp: { status: 'ng', diffPercent: 15 } })), true)
  assert.equal(isRowNeedsReview(makeFilterRow({ pc: { status: 'error', error: 'timeout' } })), true)
  assert.equal(
    isRowNeedsReview(
      makeFilterRow({
        siteB: null,
        existsInBoth: false,
        checked: false,
        pc: { status: 'pending' },
        sp: { status: 'pending' }
      })
    ),
    true
  )

  // 13. Cross-origin iframe delay setting sanitization & origin detection
  assert.equal(DEFAULT_VRT_SETTINGS.crossOriginIframeDelayMs, 0)
  assert.equal(sanitizeVrtSettings({ crossOriginIframeDelayMs: -300 }).crossOriginIframeDelayMs, 0)
  assert.equal(sanitizeVrtSettings({ crossOriginIframeDelayMs: 25000 }).crossOriginIframeDelayMs, 10000)
  assert.equal(sanitizeVrtSettings({ crossOriginIframeDelayMs: 1500.6 }).crossOriginIframeDelayMs, 1501)
  assert.equal(sanitizeVrtSettings({ crossOriginIframeDelayMs: Number.NaN }).crossOriginIframeDelayMs, 0)

  assert.equal(hasCrossOriginIframeSrc('https://example.com/page', []), false)
  assert.equal(hasCrossOriginIframeSrc('https://example.com/page', ['/embed.html', 'https://example.com/other']), false)
  assert.equal(hasCrossOriginIframeSrc('https://example.com/page', ['about:blank', 'data:text/html,hi', 'javascript:void(0)']), false)
  assert.equal(hasCrossOriginIframeSrc('https://example.com/page', ['https://other.example.org/widget']), true)
  assert.equal(hasCrossOriginIframeSrc('https://example.com/page', ['https://sub.example.com/widget']), true)
  assert.equal(hasCrossOriginIframeSrc('https://example.com/page', ['//cdn.other.net/frame']), true)
  assert.equal(hasCrossOriginIframeSrc('http://127.0.0.1:4101/page', ['http://127.0.0.1:4102/embed']), true)

  console.log('[PASS] Unit tests succeeded')
}

function startMockServer(
  routes: Record<string, string>,
  basicAuth?: { username: string; password: string }
): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (basicAuth) {
        const expected =
          'Basic ' + Buffer.from(`${basicAuth.username}:${basicAuth.password}`).toString('base64')
        if (req.headers.authorization !== expected) {
          res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"' })
          res.end('Unauthorized')
          return
        }
      }

      const reqPath = (req.url ?? '/').split('?')[0]
      if (reqPath in routes) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(routes[reqPath])
        return
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' })
      res.end('Not Found')
    })

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      resolve({ server, port })
    })
  })
}

async function runEndToEndTest(): Promise<void> {
  const browserCheck = await checkAvailableBrowser()
  assert.equal(browserCheck.available, true, `Expected Chrome or Edge: ${browserCheck.error}`)
  console.log(`[INFO] Detected browser: ${browserCheck.browserName}`)

  const SECRET_PASSWORD = 'super-secret-password-999'

  const siteA = await startMockServer(
    {
      '/': `<!doctype html><html><head><title>Home</title><style>body{margin:0;background:#ffffff;font-family:sans-serif;padding:24px}</style></head>
            <body><h1>Identical Home</h1>
            <a href="/diff.html">Diff</a>
            <a href="/only-a.html">Only A</a>
            <a href="/ignore.png">Image</a>
            <a href="#top">Anchor</a>
            <script>
              const a = document.createElement('a');
              a.href = '/js-page.html';
              a.textContent = 'JS Link';
              document.body.appendChild(a);
            </script>
            </body></html>`,
      '/diff.html': `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0" /><title>Diff Page</title><style>body{margin:0;background:#ffffff;padding:24px}.box{width:200px;height:120px;background:#2563eb;}</style></head>
            <body><h1>Version A</h1><div class="box"></div></body></html>`,
      '/only-a.html': `<!doctype html><html><head><title>Only A</title></head><body>Only A</body></html>`,
      '/js-page.html': `<!doctype html><html><head><title>JS Page</title><style>body{margin:0;background:#f8fafc;padding:24px}</style></head><body>JS Rendered Same</body></html>`
    },
    { username: 'tester', password: SECRET_PASSWORD }
  )

  const siteB = await startMockServer(
    {
      '/': `<!doctype html><html><head><title>Home</title><style>body{margin:0;background:#ffffff;font-family:sans-serif;padding:24px}</style></head>
            <body><h1>Identical Home</h1>
            <a href="/diff.html">Diff</a>
            <a href="/ignore.png">Image</a>
            <a href="#top">Anchor</a>
            <script>
              const a = document.createElement('a');
              a.href = '/js-page.html';
              a.textContent = 'JS Link';
              document.body.appendChild(a);
            </script>
            </body></html>`,
      '/diff.html': `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0" /><title>Diff Page</title><style>body{margin:0;background:#ffffff;padding:24px}.box{width:200px;height:260px;background:#dc2626;}</style></head>
            <body><h1>Version B Changed</h1><div class="box"></div></body></html>`,
      '/js-page.html': `<!doctype html><html><head><title>JS Page</title><style>body{margin:0;background:#f8fafc;padding:24px}</style></head><body>JS Rendered Same</body></html>`
    },
    { username: 'tester', password: SECRET_PASSWORD }
  )

  const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vrt2sites-e2e-'))

  try {
    const siteAConfig = {
      url: `http://127.0.0.1:${siteA.port}/`,
      useBasicAuth: true,
      username: 'tester',
      password: SECRET_PASSWORD
    }
    const siteBConfig = {
      url: `http://127.0.0.1:${siteB.port}/`,
      useBasicAuth: true,
      username: 'tester',
      password: SECRET_PASSWORD
    }

    const crawlController = new AbortController()
    const crawlRes = await crawlTwoSites(
      {
        siteA: siteAConfig,
        siteB: siteBConfig,
        settings: {
          maxPages: 20,
          maxDepth: 2,
          pageTimeoutMs: 15000
        }
      },
      () => undefined,
      crawlController.signal
    )

    assert.equal(crawlRes.siteACount, 4)
    assert.equal(crawlRes.siteBCount, 3)
    assert.deepEqual(
      crawlRes.rows.map((r) => r.path),
      ['/', '/diff.html', '/js-page.html', '/only-a.html']
    )

    const onlyARow = crawlRes.rows.find((r) => r.path === '/only-a.html')!
    assert.equal(onlyARow.existsInBoth, false)
    assert.equal(onlyARow.checked, false)

    // Uncheck /js-page.html to verify user exclusion
    const rowsForVrt = crawlRes.rows.map((r) =>
      r.path === '/js-page.html' ? { ...r, checked: false } : r
    )

    const vrtController = new AbortController()
    const vrtRes = await runVrtComparison(
      {
        siteA: siteAConfig,
        siteB: siteBConfig,
        rows: rowsForVrt,
        outputDir,
        settings: { ...DEFAULT_VRT_SETTINGS, pageTimeoutMs: 15000 }
      },
      () => undefined,
      vrtController.signal
    )

    assert.equal(vrtRes.summary.totalChecked, 2)
    assert.equal(vrtRes.summary.pcOk, 1)
    assert.equal(vrtRes.summary.pcWarn, 1)
    assert.equal(vrtRes.summary.pcNg, 0)
    assert.equal(vrtRes.summary.spOk, 1)
    assert.equal(vrtRes.summary.spWarn, 0)
    assert.equal(vrtRes.summary.spNg, 1)

    // Verify exact screenshot naming conventions
    const files = await fs.readdir(vrtRes.screenshotsDir)
    const domainA = `127.0.0.1_${siteA.port}`
    const domainB = `127.0.0.1_${siteB.port}`

    assert.ok(files.includes('index_pc.png'), `Missing passed PC screenshot. Found: ${files.join(', ')}`)
    assert.ok(files.includes('index_sp.png'), 'Missing passed SP screenshot')
    assert.ok(files.includes(`diff.html_pc_${domainA}.png`), 'Missing failed PC Site A screenshot')
    assert.ok(files.includes(`diff.html_pc_${domainB}.png`), 'Missing failed PC Site B screenshot')
    assert.ok(files.includes('diff.html_pc_diff.png'), 'Missing failed PC diff screenshot')
    assert.ok(files.includes(`diff.html_sp_${domainA}.png`), 'Missing failed SP Site A screenshot')
    assert.ok(files.includes(`diff.html_sp_${domainB}.png`), 'Missing failed SP Site B screenshot')
    assert.ok(files.includes('diff.html_sp_diff.png'), 'Missing failed SP diff screenshot')

    // Security check: ensure Basic Auth password is NEVER written to vrt.config.ts or report.html
    const configContent = await fs.readFile(vrtRes.configPath, 'utf-8')
    const reportContent = await fs.readFile(vrtRes.reportPath, 'utf-8')

    assert.equal(configContent.includes(SECRET_PASSWORD), false, 'Password leaked in vrt.config.ts!')
    assert.equal(reportContent.includes(SECRET_PASSWORD), false, 'Password leaked in report.html!')
    assert.ok(configContent.includes('VRT_SITE_A_PASSWORD'), 'Missing env placeholder in vrt.config.ts')
    assert.ok(reportContent.includes('./screenshots/diff.html_pc_diff.png'), 'Missing relative diff link in report.html')
    assert.ok(reportContent.includes('class="badge badge-warn clickable"'), 'Missing clickable warn badge in report.html')
    assert.ok(reportContent.includes('class="badge badge-ng clickable"'), 'Missing clickable ng badge in report.html')
    assert.ok(reportContent.includes('data-tab="sideBySide"'), 'Missing sideBySide tab in report.html diff modal')
    assert.ok(reportContent.includes('data-diff-info="差分ピクセル:'), 'Missing diff pixel info in report.html diff modal')
    assert.ok(reportContent.includes('data-title="差分確認 - /diff.html (PC)"'), 'Missing formatted modal title in report.html')
    assert.ok(reportContent.includes('id="filterNeedsReview"'), 'Missing needs-review filter button in report.html')
    assert.ok(reportContent.includes('<span>要確認</span>'), 'Missing Japanese needs-review button label in report.html')
    assert.ok(reportContent.includes('<span class="filter-count">2</span>'), 'Expected 2 needs-review rows (/diff.html and /only-a.html)')
    assert.equal((reportContent.match(/data-needs-review="true"/g) ?? []).length, 2)
    assert.equal((reportContent.match(/data-needs-review="false"/g) ?? []).length, 2)

    // Verify interactive filtering behavior in report.html via real browser
    const reportBrowser = await launchSystemBrowser()
    try {
      const reportPage = await reportBrowser.newPage()
      await reportPage.goto(`file:///${vrtRes.reportPath.replace(/\\/g, '/')}`, { waitUntil: 'domcontentloaded' })
      const getVisibleRowPaths = () =>
        reportPage.evaluate(() =>
          Array.from(document.querySelectorAll('tbody tr[data-needs-review]'))
            .filter((el) => !(el as HTMLElement).hidden)
            .map((el) => el.querySelector('.col-path')?.textContent?.trim() ?? '')
        )

      assert.deepEqual(await getVisibleRowPaths(), ['/', '/diff.html', '/js-page.html', '/only-a.html'])
      await reportPage.click('#filterNeedsReview')
      assert.deepEqual(await getVisibleRowPaths(), ['/diff.html', '/only-a.html'])
      assert.equal(await reportPage.getAttribute('#filterNeedsReview', 'aria-pressed'), 'true')
      assert.equal(await reportPage.textContent('#visibleCount'), '表示: 2 / 4 件')
      await reportPage.click('#filterNeedsReview')
      assert.deepEqual(await getVisibleRowPaths(), ['/', '/diff.html', '/js-page.html', '/only-a.html'])
      assert.equal(await reportPage.getAttribute('#filterNeedsReview', 'aria-pressed'), 'false')
    } finally {
      await reportBrowser.close().catch(() => undefined)
    }

    console.log('[PASS] End-to-end crawl + VRT + config + HTML report + security verification succeeded')
  } finally {
    await fs.rm(outputDir, { recursive: true, force: true }).catch(() => undefined)
    siteA.server.close()
    siteB.server.close()
  }
}

async function runSubdirectoryVirtualRootTest(): Promise<void> {
  // Single dev server hosting multiple sites in subdirectories (/siteA/, /siteB/, /other/)
  const devServer = await startMockServer({
    '/': `<!doctype html><html><head><title>Server Root</title></head><body>Root</body></html>`,
    '/other/': `<!doctype html><html><head><title>Other Site</title></head><body>Other</body></html>`,
    '/siteA/': `<!doctype html><html><head><title>Site A Home</title></head><body>
      <a href="about.html">About</a>
      <a href="/siteA/sub/page.html">Sub</a>
      <a href="/other/">Out of scope other</a>
      <a href="/siteB/">Out of scope siteB</a>
      <a href="/">Out of scope root</a>
    </body></html>`,
    '/siteA/about.html': `<!doctype html><html><head><title>Site A About</title></head><body>About A</body></html>`,
    '/siteA/sub/page.html': `<!doctype html><html><head><title>Site A Sub</title></head><body>Sub A</body></html>`,
    '/siteB/': `<!doctype html><html><head><title>Site B Home</title></head><body>
      <a href="about.html">About</a>
      <a href="/other/">Out of scope</a>
    </body></html>`,
    '/siteB/about.html': `<!doctype html><html><head><title>Site B About</title></head><body>About B</body></html>`
  })

  try {
    const controller = new AbortController()
    const crawlRes = await crawlTwoSites(
      {
        siteA: {
          url: `http://127.0.0.1:${devServer.port}/siteA/`,
          useBasicAuth: false,
          username: '',
          password: ''
        },
        siteB: {
          url: `http://127.0.0.1:${devServer.port}/siteB/`,
          useBasicAuth: false,
          username: '',
          password: ''
        },
        settings: {
          maxPages: 20,
          maxDepth: 3,
          pageTimeoutMs: 15000
        }
      },
      () => undefined,
      controller.signal
    )

    // Must NOT include /other/, /, or cross-site pages; paths must be normalized relative to virtual root
    assert.deepEqual(
      crawlRes.rows.map((r) => r.path),
      ['/', '/about.html', '/sub/page.html']
    )
    assert.equal(crawlRes.rows[0].existsInBoth, true)
    assert.equal(crawlRes.rows[0].siteA?.fullUrl, `http://127.0.0.1:${devServer.port}/siteA/`)
    assert.equal(crawlRes.rows[0].siteB?.fullUrl, `http://127.0.0.1:${devServer.port}/siteB/`)
    assert.equal(crawlRes.rows[1].existsInBoth, true)
    assert.equal(crawlRes.rows[2].existsInBoth, false)
    console.log('[PASS] Subdirectory virtual root crawl & alignment test succeeded')
  } finally {
    devServer.server.close()
  }
}

async function runScrollRevealAndFixedModeTest(): Promise<void> {
  const scrollRevealHtml = `<!doctype html>
  <html>
    <head>
      <title>Scroll Reveal & Fixed Test</title>
      <style>
        html { scroll-behavior: smooth; }
        body { margin: 0; background: #ffffff; }
        .fixed-header { position: fixed; top: 0; left: 0; right: 0; height: 60px; background: #2563eb; }
        .fixed-footer { position: fixed; bottom: 0; left: 0; right: 0; height: 60px; background: #16a34a; }
        .spacer { height: 2200px; background: #ffffff; }
        #reveal { height: 200px; background: #dc2626; opacity: 0; transition: opacity 0.2s ease; }
        #reveal.visible { opacity: 1; }
      </style>
    </head>
    <body>
      <div class="fixed-header">Header</div>
      <div class="spacer"></div>
      <div id="reveal">Revealed at bottom</div>
      <div class="fixed-footer">Footer</div>
      <script>
        const target = document.getElementById('reveal');
        const io = new IntersectionObserver((entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) target.classList.add('visible');
          }
        }, { threshold: 0.1 });
        io.observe(target);
      </script>
    </body>
  </html>`

  const srv = await startMockServer({ '/': scrollRevealHtml })
  const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vrt2sites-scroll-'))

  try {
    const site = {
      url: `http://127.0.0.1:${srv.port}/`,
      useBasicAuth: false,
      username: '',
      password: ''
    }
    const rows = [
      {
        path: '/',
        siteA: { path: '/', fullUrl: site.url, title: 'Scroll Reveal & Fixed Test', status: 200 },
        siteB: { path: '/', fullUrl: site.url, title: 'Scroll Reveal & Fixed Test', status: 200 },
        existsInBoth: true,
        checked: true,
        pc: { status: 'pending' as const },
        sp: { status: 'pending' as const }
      }
    ]

    // Test with fixedElementsMode: 'hide' -> bottom reveal must be red, top fixed header must be hidden (white)
    const hideRes = await runVrtComparison(
      {
        siteA: site,
        siteB: site,
        rows,
        outputDir,
        settings: {
          ...DEFAULT_VRT_SETTINGS,
          fixedElementsMode: 'hide',
          pageTimeoutMs: 15000
        }
      },
      () => undefined,
      new AbortController().signal
    )
    assert.equal(hideRes.summary.pcOk, 1)
    assert.equal(hideRes.summary.spOk, 1)

    const pcPng = PNG.sync.read(await fs.readFile(path.join(outputDir, 'screenshots', 'index_pc.png')))
    // Check top pixel (y = 20): fixed header should be hidden -> white (255, 255, 255)
    const topIdx = (pcPng.width * 20 + 20) << 2
    assert.equal(pcPng.data[topIdx], 255, 'Expected hidden fixed header at top')
    assert.equal(pcPng.data[topIdx + 1], 255)
    assert.equal(pcPng.data[topIdx + 2], 255)

    // Check reveal block pixel (y = 2280): must be red (#dc2626 -> R > 200, G < 60, B < 60)
    const revealIdx = (pcPng.width * 2280 + 20) << 2
    assert.ok(
      pcPng.data[revealIdx] > 200 && pcPng.data[revealIdx + 1] < 60 && pcPng.data[revealIdx + 2] < 60,
      `Expected scroll-revealed red pixel at y=2280, got rgb(${pcPng.data[revealIdx]}, ${pcPng.data[revealIdx + 1]}, ${pcPng.data[revealIdx + 2]})`
    )

    // Test with fixedElementsMode: 'unfix' -> top fixed header stays blue, no errors
    const unfixRes = await runVrtComparison(
      {
        siteA: site,
        siteB: site,
        rows,
        outputDir,
        settings: {
          ...DEFAULT_VRT_SETTINGS,
          fixedElementsMode: 'unfix',
          pageTimeoutMs: 15000
        }
      },
      () => undefined,
      new AbortController().signal
    )
    assert.equal(unfixRes.summary.pcOk, 1)
    const unfixPng = PNG.sync.read(await fs.readFile(path.join(outputDir, 'screenshots', 'index_pc.png')))
    const unfixTopIdx = (unfixPng.width * 20 + 20) << 2
    assert.ok(
      unfixPng.data[unfixTopIdx + 2] > 200 && unfixPng.data[unfixTopIdx] < 80,
      'Expected blue fixed header at top in unfix mode'
    )

    console.log('[PASS] Scroll-reveal & fixedElementsMode (hide / unfix) test succeeded')
  } finally {
    await fs.rm(outputDir, { recursive: true, force: true }).catch(() => undefined)
    srv.server.close()
  }
}

async function runUltraTallSpPageTest(): Promise<void> {
  // 18,500px tall page (> 16,384px Chromium GPU texture limit)
  // Top (0..200): blue, Middle (200..18000): white, Bottom (18000..18500): green
  const ultraTallHtml = `<!doctype html>
  <html>
    <head>
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <title>Ultra Tall Page</title>
      <style>
        body { margin: 0; background: #ffffff; }
        .top-band { height: 200px; background: #2563eb; }
        .mid-band { height: 17800px; background: #ffffff; }
        .bottom-band { height: 500px; background: #16a34a; }
      </style>
    </head>
    <body>
      <div class="top-band">Top</div>
      <div class="mid-band">Middle</div>
      <div class="bottom-band">Bottom</div>
    </body>
  </html>`

  const srv = await startMockServer({ '/': ultraTallHtml })
  const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vrt2sites-tall-'))

  try {
    const site = {
      url: `http://127.0.0.1:${srv.port}/`,
      useBasicAuth: false,
      username: '',
      password: ''
    }
    const rows = [
      {
        path: '/',
        siteA: { path: '/', fullUrl: site.url, title: 'Ultra Tall Page', status: 200 },
        siteB: { path: '/', fullUrl: site.url, title: 'Ultra Tall Page', status: 200 },
        existsInBoth: true,
        checked: true,
        pc: { status: 'pending' as const },
        sp: { status: 'pending' as const }
      }
    ]

    const res = await runVrtComparison(
      {
        siteA: site,
        siteB: site,
        rows,
        outputDir,
        settings: {
          ...DEFAULT_VRT_SETTINGS,
          pageTimeoutMs: 20000
        }
      },
      () => undefined,
      new AbortController().signal
    )

    assert.equal(res.summary.pcOk, 1)
    assert.equal(res.summary.spOk, 1)

    const spPng = PNG.sync.read(await fs.readFile(path.join(outputDir, 'screenshots', 'index_sp.png')))
    assert.equal(spPng.width, DEFAULT_VRT_SETTINGS.spWidth, 'Expected SP deviceScaleFactor=1 width')
    assert.equal(spPng.height, 18500, 'Expected full 18,500px stitched height')

    // Top band (y = 50): blue (#2563eb)
    const topIdx = (spPng.width * 50 + 50) << 2
    assert.ok(
      spPng.data[topIdx + 2] > 200 && spPng.data[topIdx] < 80,
      `Expected blue top band at y=50, got rgb(${spPng.data[topIdx]}, ${spPng.data[topIdx + 1]}, ${spPng.data[topIdx + 2]})`
    )

    // Past 16,384px (y = 16500): must still be white (#ffffff), NOT wrapped blue top band!
    const past16kIdx = (spPng.width * 16500 + 50) << 2
    assert.ok(
      spPng.data[past16kIdx] > 240 && spPng.data[past16kIdx + 1] > 240 && spPng.data[past16kIdx + 2] > 240,
      `Expected white past 16384px at y=16500 (no top wrap-around), got rgb(${spPng.data[past16kIdx]}, ${spPng.data[past16kIdx + 1]}, ${spPng.data[past16kIdx + 2]})`
    )

    // Bottom band (y = 18250): green (#16a34a)
    const bottomIdx = (spPng.width * 18250 + 50) << 2
    assert.ok(
      spPng.data[bottomIdx + 1] > 140 && spPng.data[bottomIdx] < 80 && spPng.data[bottomIdx + 2] < 100,
      `Expected green bottom band at y=18250, got rgb(${spPng.data[bottomIdx]}, ${spPng.data[bottomIdx + 1]}, ${spPng.data[bottomIdx + 2]})`
    )

    console.log('[PASS] Ultra-tall SP page (18,500px stitched capture, deviceScaleFactor=1) test succeeded')
  } finally {
    await fs.rm(outputDir, { recursive: true, force: true }).catch(() => undefined)
    srv.server.close()
  }
}

async function runJsonPagesAndActionsTest(): Promise<void> {
  const interactiveHtmlA = `<!doctype html>
  <html>
    <head>
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <title>Interactive Page</title>
      <style>
        body { margin: 0; background: #ffffff; font-family: sans-serif; padding: 20px; }
        #drawer { display: none; width: 300px; height: 220px; background: #16a34a; color: #fff; }
        #drawer.open { display: block; }
        #hover-box { width: 200px; height: 80px; background: #e2e8f0; }
        #hover-box:hover { background: #2563eb; }
        #result { margin-top: 16px; width: 200px; height: 80px; background: #ffffff; }
        #result.filled { background: #9333ea; }
      </style>
    </head>
    <body>
      <button id="menu-btn" type="button">Menu</button>
      <div id="drawer">Drawer Menu A</div>
      <div id="hover-box">Hover me</div>
      <input id="name-input" type="text" />
      <select id="plan-select">
        <option value="free">Free</option>
        <option value="pro">Pro</option>
      </select>
      <div id="result"></div>
      <script>
        document.getElementById('menu-btn').addEventListener('click', () => {
          document.getElementById('drawer').classList.add('open');
        });
        function syncForm() {
          const val = document.getElementById('name-input').value;
          const plan = document.getElementById('plan-select').value;
          if (val === 'tester' && plan === 'pro') {
            document.getElementById('result').classList.add('filled');
          }
        }
        document.getElementById('name-input').addEventListener('input', syncForm);
        document.getElementById('plan-select').addEventListener('change', syncForm);
      </script>
    </body>
  </html>`

  const interactiveHtmlB = interactiveHtmlA.replace('background: #16a34a', 'background: #dc2626')

  const srvA = await startMockServer({ '/': interactiveHtmlA })
  const srvB = await startMockServer({ '/': interactiveHtmlB })
  const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vrt2sites-json-'))

  try {
    const siteA = {
      url: `http://127.0.0.1:${srvA.port}/`,
      useBasicAuth: false,
      username: '',
      password: ''
    }
    const siteB = {
      url: `http://127.0.0.1:${srvB.port}/`,
      useBasicAuth: false,
      username: '',
      password: ''
    }

    const pages = parsePagesJson(
      JSON.stringify({
        pages: [
          {
            path: '/',
            name: 'sp_menu_open',
            devices: ['sp'],
            actions: [
              { type: 'click', selector: '#menu-btn' },
              { type: 'waitForSelector', selector: '#drawer.open' },
              { type: 'wait', ms: 100 }
            ]
          },
          {
            path: '/',
            name: 'pc_form_state',
            devices: ['pc'],
            actions: [
              { type: 'fill', selector: '#name-input', value: 'tester' },
              { type: 'selectOption', selector: '#plan-select', value: 'pro' },
              { type: 'hover', selector: '#hover-box' },
              { type: 'wait', ms: 100 }
            ]
          }
        ]
      })
    )

    // Simulate JSON loaded BEFORE entering URLs (empty URLs passed to buildJsonAlignedRows)
    const rows = buildJsonAlignedRows(pages, '', '', [])

    const res = await runVrtComparison(
      {
        siteA,
        siteB,
        rows,
        outputDir,
        settings: { ...DEFAULT_VRT_SETTINGS, pageTimeoutMs: 15000 }
      },
      () => undefined,
      new AbortController().signal
    )

    // Row 0 (sp_menu_open): PC skipped, SP NG (green drawer vs red drawer)
    assert.equal(res.rows[0].pc.status, 'skipped')
    assert.equal(res.rows[0].sp.status, 'ng')
    assert.equal(res.rows[0].siteA?.title, 'Interactive Page')

    // Row 1 (pc_form_state): PC OK (both purple filled + blue hovered), SP skipped
    assert.equal(res.rows[1].pc.status, 'ok')
    assert.equal(res.rows[1].sp.status, 'skipped')

    const files = await fs.readdir(res.screenshotsDir)
    assert.ok(files.includes('sp_menu_open_sp_diff.png'), `Missing sp_menu_open_sp_diff.png: ${files.join(', ')}`)
    assert.ok(files.includes('pc_form_state_pc.png'), `Missing pc_form_state_pc.png: ${files.join(', ')}`)

    // Confirm form action actually rendered purple #result.filled in pc_form_state_pc.png
    const pcPng = PNG.sync.read(await fs.readFile(path.join(res.screenshotsDir, 'pc_form_state_pc.png')))
    let foundPurple = false
    for (let i = 0; i < pcPng.data.length; i += 4) {
      if (pcPng.data[i] > 120 && pcPng.data[i] < 170 && pcPng.data[i + 1] < 80 && pcPng.data[i + 2] > 200) {
        foundPurple = true
        break
      }
    }
    assert.equal(foundPurple, true, 'Expected fill + selectOption action to turn #result purple')

    const configContent = await fs.readFile(res.configPath, 'utf-8')
    assert.ok(configContent.includes('sp_menu_open'), 'Expected custom page in vrt.config.ts')
    assert.ok(configContent.includes('waitForSelector'), 'Expected actions in vrt.config.ts')

    console.log('[PASS] JSON pages & Playwright actions (device filter + post-scroll execution) test succeeded')
  } finally {
    await fs.rm(outputDir, { recursive: true, force: true }).catch(() => undefined)
    srvA.server.close()
    srvB.server.close()
  }
}

async function runExcludeDirectoriesTest(): Promise<void> {
  const requestedPathsA: string[] = []
  const requestedPathsB: string[] = []

  const createExcludeServer = (
    requestedPaths: string[],
    label: string
  ): Promise<{ server: http.Server; port: number }> =>
    new Promise((resolve) => {
      const server = http.createServer((req, res) => {
        const reqPath = (req.url ?? '/').split('?')[0]
        requestedPaths.push(reqPath)

        if (reqPath === '/go-blog') {
          res.writeHead(302, { Location: '/blog/redirected' })
          res.end()
          return
        }

        const routes: Record<string, string> = {
          '/': `<html><head><title>Home ${label}</title></head><body>
            <a href="/about">About</a>
            <a href="/blog/">Blog</a>
            <a href="/blog/post-1">Blog Post</a>
            <a href="/blog-archive">Blog Archive</a>
            <a href="/go-blog">Redirect to Blog</a>
          </body></html>`,
          '/about': `<html><head><title>About ${label}</title></head><body><h1>About</h1></body></html>`,
          '/blog/': `<html><head><title>Blog ${label}</title></head><body><a href="/blog/post-2">Post 2</a></body></html>`,
          '/blog/post-1': `<html><head><title>Post 1 ${label}</title></head><body><h1>Post 1</h1></body></html>`,
          '/blog/redirected': `<html><head><title>Redirected ${label}</title></head><body><h1>Redirected</h1></body></html>`,
          '/blog-archive': `<html><head><title>Archive ${label}</title></head><body><h1>Archive</h1></body></html>`
        }

        if (reqPath in routes) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(routes[reqPath])
          return
        }
        res.writeHead(404, { 'Content-Type': 'text/plain' })
        res.end('Not Found')
      })

      server.listen(0, '127.0.0.1', () => {
        const addr = server.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        resolve({ server, port })
      })
    })

  const srvA = await createExcludeServer(requestedPathsA, 'A')
  const srvB = await createExcludeServer(requestedPathsB, 'B')
  const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vrt2sites-exclude-test-'))

  try {
    const siteA = {
      url: `http://127.0.0.1:${srvA.port}/`,
      useBasicAuth: false,
      username: '',
      password: ''
    }
    const siteB = {
      url: `http://127.0.0.1:${srvB.port}/`,
      useBasicAuth: false,
      username: '',
      password: ''
    }

    const crawlRes = await crawlTwoSites(
      {
        siteA,
        siteB,
        settings: { maxPages: 20, maxDepth: 3, pageTimeoutMs: 15000 },
        excludeDirs: ['blog']
      },
      () => undefined,
      new AbortController().signal
    )

    assert.deepEqual(
      crawlRes.rows.map((r) => r.path),
      ['/', '/about', '/blog-archive'],
      `Unexpected crawled paths: ${crawlRes.rows.map((r) => r.path).join(', ')}`
    )
    assert.equal(
      requestedPathsA.includes('/blog/') || requestedPathsA.includes('/blog/post-1'),
      false,
      'Crawler should skip requesting directly linked excluded directory URLs'
    )

    const configPath = await generateVrtConfigFile({
      outputDir,
      siteA,
      siteB,
      rows: crawlRes.rows,
      settings: DEFAULT_VRT_SETTINGS,
      excludeDirs: ['blog', '/news/'],
      generatedAt: '2026-12-26 15:00:00'
    })
    const configContent = await fs.readFile(configPath, 'utf-8')
    assert.ok(
      configContent.includes('excludeDirs: ["/blog/","/news/"]'),
      `Expected excludeDirs in vrt.config.ts: ${configContent}`
    )

    console.log('[PASS] Excluded directories crawl & redirect filtering test succeeded')
  } finally {
    await fs.rm(outputDir, { recursive: true, force: true }).catch(() => undefined)
    srvA.server.close()
    srvB.server.close()
  }
}

async function runNavigationInterruptionRecoveryTest(): Promise<void> {
  const createRedirectHeavyServer = (
    label: string
  ): Promise<{ server: http.Server; port: number }> =>
    new Promise((resolve) => {
      const server = http.createServer((req, res) => {
        const reqPath = (req.url ?? '/').split('?')[0]

        if (reqPath === '/') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(`<!doctype html><html><head><title>Home ${label}</title></head><body>
            <a href="/delayed-redirect">Delayed Redirect</a>
            <a href="/slow-page">Slow Page</a>
            <a href="/js-redirect">JS Redirect</a>
            <a href="/meta-refresh">Meta Refresh</a>
            <a href="/waf-cookie">WAF Cookie</a>
          </body></html>`)
          return
        }

        if (reqPath === '/delayed-redirect') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(
            `<!doctype html><html><head><title>Redirecting</title></head><body><script>setTimeout(() => { window.location.href = "/delayed-dest"; }, 40);</script></body></html>`
          )
          return
        }

        if (reqPath === '/delayed-dest') {
          setTimeout(() => {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
            res.end(`<!doctype html><html><head><title>Delayed Dest ${label}</title></head><body>Dest</body></html>`)
          }, 40)
          return
        }

        if (reqPath === '/slow-page') {
          setTimeout(() => {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
            res.end(`<!doctype html><html><head><title>Slow Page ${label}</title></head><body>Slow</body></html>`)
          }, 250)
          return
        }

        if (reqPath === '/js-redirect') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.write(
            '<!doctype html><html><head><script>window.location.replace("/js-dest");</script></head><body>'
          )
          setTimeout(() => {
            res.end('redirecting...</body></html>')
          }, 150)
          return
        }

        if (reqPath === '/js-dest') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(`<!doctype html><html><head><title>JS Dest ${label}</title></head><body>JS Dest</body></html>`)
          return
        }

        if (reqPath === '/meta-refresh') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(
            '<!doctype html><html><head><meta http-equiv="refresh" content="0;url=/meta-dest"><title>Refreshing</title></head><body>Meta</body></html>'
          )
          return
        }

        if (reqPath === '/meta-dest') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(`<!doctype html><html><head><title>Meta Dest ${label}</title></head><body>Meta Dest</body></html>`)
          return
        }

        if (reqPath === '/waf-cookie') {
          const cookie = req.headers.cookie ?? ''
          if (!cookie.includes('waf_ok=1')) {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
            res.end(
              '<!doctype html><html><head><title>Checking...</title><script>document.cookie="waf_ok=1; path=/"; location.reload();</script></head><body>Checking</body></html>'
            )
            return
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(`<!doctype html><html><head><title>WAF Passed ${label}</title></head><body>Passed</body></html>`)
          return
        }

        res.writeHead(404, { 'Content-Type': 'text/plain' })
        res.end('Not Found')
      })

      server.listen(0, '127.0.0.1', () => {
        const addr = server.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        resolve({ server, port })
      })
    })

  const srvA = await createRedirectHeavyServer('A')
  const srvB = await createRedirectHeavyServer('B')

  try {
    const crawlRes = await crawlTwoSites(
      {
        siteA: {
          url: `http://127.0.0.1:${srvA.port}/`,
          useBasicAuth: false,
          username: '',
          password: ''
        },
        siteB: {
          url: `http://127.0.0.1:${srvB.port}/`,
          useBasicAuth: false,
          username: '',
          password: ''
        },
        settings: { maxPages: 20, maxDepth: 2, pageTimeoutMs: 15000 }
      },
      () => undefined,
      new AbortController().signal
    )

    assert.deepEqual(
      crawlRes.warnings,
      [],
      `Expected no crawl warnings on redirect-heavy server, got: ${crawlRes.warnings.join(' | ')}`
    )
    assert.deepEqual(
      crawlRes.rows.map((r) => r.path),
      ['/', '/delayed-dest', '/js-dest', '/meta-dest', '/slow-page', '/waf-cookie']
    )
    assert.equal(crawlRes.rows.find((r) => r.path === '/waf-cookie')?.siteA?.title, 'WAF Passed A')
    assert.equal(crawlRes.rows.find((r) => r.path === '/meta-dest')?.siteA?.title, 'Meta Dest A')
    assert.equal(crawlRes.rows.find((r) => r.path === '/js-dest')?.siteA?.title, 'JS Dest A')
    assert.equal(crawlRes.rows.find((r) => r.path === '/slow-page')?.siteA?.title, 'Slow Page A')

    // Directly verify navigateWithRecovery survives an overlapping in-flight navigation interruption
    const browser = await launchSystemBrowser()
    try {
      const context = await browser.newContext()
      const page = await context.newPage()
      await page.goto(`http://127.0.0.1:${srvA.port}/js-dest`, { waitUntil: 'domcontentloaded' })
      await page.evaluate(() => {
        window.location.href = '/delayed-dest'
      })
      await new Promise((r) => setTimeout(r, 45))
      const recovered = await navigateWithRecovery(page, `http://127.0.0.1:${srvA.port}/slow-page`, {
        waitUntil: 'domcontentloaded',
        timeoutMs: 10000,
        settleNetworkIdleMs: 1000
      })
      assert.equal(recovered?.status(), 200)
      assert.ok(
        page.url().endsWith('/delayed-dest') || page.url().endsWith('/slow-page'),
        `Unexpected recovered URL: ${page.url()}`
      )
      await context.close()
    } finally {
      await browser.close()
    }

    console.log('[PASS] Navigation interruption & client-side redirect recovery test succeeded')
  } finally {
    srvA.server.close()
    srvB.server.close()
  }
}

async function runGeneratorSecurityTest(): Promise<void> {
  const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vrt2sites-sec-'))
  try {
    const configPath = await generateVrtConfigFile({
      outputDir,
      siteA: {
        url: 'https://user:leaked-pass@a.example.com/',
        useBasicAuth: true,
        username: 'user',
        password: 'super-secret-password'
      },
      siteB: {
        url: 'https://b.example.com/',
        useBasicAuth: false,
        username: '',
        password: ''
      },
      rows: [],
      settings: {
        ...DEFAULT_VRT_SETTINGS,
        pcWidth: '1280 }; console.log("injected"); const x = {' as unknown as number
      },
      generatedAt: '2026-12-27\nconsole.log("comment-injected")'
    })
    const cfg = await fs.readFile(configPath, 'utf-8')
    assert.equal(cfg.includes('leaked-pass'), false, 'Embedded URL password must be stripped in vrt.config.ts')
    assert.equal(cfg.includes('super-secret-password'), false, 'Basic Auth password must not appear in vrt.config.ts')
    assert.equal(cfg.includes('console.log("injected")'), false, 'Non-numeric setting must not be injected')
    assert.equal(cfg.includes('\nconsole.log("comment-injected")'), false, 'Newline in generatedAt must not break comment')

    const reportPath = await generateHtmlReport({
      outputDir,
      siteA: {
        url: 'https://user:leaked-pass@a.example.com/',
        useBasicAuth: false,
        username: '',
        password: ''
      },
      siteB: {
        url: 'https://b.example.com/',
        useBasicAuth: false,
        username: '',
        password: ''
      },
      rows: [
        {
          path: '/x',
          siteA: { path: '/x', fullUrl: 'https://a.example.com/x', title: '<script>alert(1)</script>', status: 200 },
          siteB: { path: '/x', fullUrl: 'https://b.example.com/x', title: 'Safe', status: 200 },
          existsInBoth: true,
          checked: true,
          pc: {
            status: 'ng',
            diffPixels: 10,
            totalPixels: 100,
            diffPercent: 10,
            diffImageRelPath: '../outside.png',
            siteAScreenshotRelPath: 'screenshots/ok_pc_a.png',
            siteBScreenshotRelPath: 'screenshots/ok_pc_b.png'
          },
          sp: { status: 'ok', diffPercent: 0 }
        }
      ],
      summary: {
        totalChecked: 1,
        pcOk: 0,
        pcWarn: 0,
        pcNg: 1,
        pcError: 0,
        spOk: 1,
        spWarn: 0,
        spNg: 0,
        spError: 0,
        executedAt: '2026-12-27'
      }
    })
    const report = await fs.readFile(reportPath, 'utf-8')
    assert.equal(report.includes('leaked-pass'), false, 'Embedded URL password must be stripped in report.html')
    assert.equal(report.includes('<script>alert(1)</script>'), false, 'Title must be HTML-escaped')
    assert.equal(report.includes('../outside.png'), false, 'Traversal screenshot path must be rejected')
    assert.ok(report.includes('Content-Security-Policy'), 'report.html must include offline CSP header')
    console.log('[PASS] Generator security hardening test succeeded')
  } finally {
    await fs.rm(outputDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

async function runTaskbarActiveErrorAutoClearTest(): Promise<void> {
  const calls: Array<{ progress: number; mode?: string }> = []
  const controller = new TaskbarProgressController(
    () => ({
      isDestroyed: () => false,
      setProgressBar: (progress, options) => {
        calls.push({ progress, mode: options?.mode })
      }
    }),
    { platform: 'win32', activeErrorDurationMs: 25 }
  )
  controller.showError(false)
  assert.deepEqual(calls, [{ progress: 1, mode: 'error' }])
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.deepEqual(calls, [
    { progress: 1, mode: 'error' },
    { progress: -1, mode: 'none' }
  ])
  console.log('[PASS] Taskbar active-error auto-clear test succeeded')
}

async function runCrossOriginIframeDelayTest(): Promise<void> {
  const embedSrv = await startMockServer({
    '/widget': `<!doctype html><html><head><style>body{margin:0;background:#dc2626;width:300px;height:300px;}</style></head>
      <body><script>setTimeout(function(){ document.body.style.background = '#16a34a'; }, 1200);</script></body></html>`
  })
  const hostSrv = await startMockServer({
    '/with-cross-iframe': `<!doctype html><html><head><title>Cross Iframe</title><style>body{margin:0;background:#ffffff;}</style></head>
      <body><iframe src="http://127.0.0.1:${embedSrv.port}/widget" style="display:block;width:300px;height:300px;border:0;"></iframe></body></html>`,
    '/local-frame': `<!doctype html><html><head><style>body{margin:0;background:#2563eb;}</style></head><body>Local</body></html>`,
    '/same-origin-iframe': `<!doctype html><html><head><title>Same Iframe</title><style>body{margin:0;background:#ffffff;}</style></head>
      <body><iframe src="/local-frame" style="display:block;width:300px;height:300px;border:0;"></iframe></body></html>`
  })
  const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vrt2sites-iframe-delay-'))

  try {
    const site = {
      url: `http://127.0.0.1:${hostSrv.port}/`,
      useBasicAuth: false,
      username: '',
      password: ''
    }

    // 1. Cross-origin iframe page waits crossOriginIframeDelayMs (2000ms) so 1.2s delayed green render is captured
    const crossRow: AlignedUrlRow = {
      path: '/with-cross-iframe',
      devices: ['pc'],
      siteA: { path: '/with-cross-iframe', fullUrl: `${site.url}with-cross-iframe`, title: 'Cross Iframe', status: 200 },
      siteB: { path: '/with-cross-iframe', fullUrl: `${site.url}with-cross-iframe`, title: 'Cross Iframe', status: 200 },
      existsInBoth: true,
      checked: true,
      pc: { status: 'pending' },
      sp: { status: 'skipped' }
    }
    const crossStart = Date.now()
    const crossRes = await runVrtComparison(
      {
        siteA: site,
        siteB: site,
        rows: [crossRow],
        outputDir,
        settings: {
          ...DEFAULT_VRT_SETTINGS,
          pageTimeoutMs: 15000,
          crossOriginIframeDelayMs: 2000
        }
      },
      () => undefined,
      new AbortController().signal
    )
    const crossElapsed = Date.now() - crossStart
    assert.ok(crossElapsed >= 1900, `Expected at least ~2000ms delay for cross-origin iframe, took ${crossElapsed}ms`)
    assert.equal(crossRes.summary.pcOk, 1)

    const configText = await fs.readFile(crossRes.configPath, 'utf-8')
    assert.ok(configText.includes('crossOriginIframeDelayMs: 2000'), 'Expected crossOriginIframeDelayMs in vrt.config.ts')

    const shotBuf = await fs.readFile(path.join(crossRes.screenshotsDir, 'with-cross-iframe_pc.png'))
    const shotPng = PNG.sync.read(shotBuf)
    const pixelIdx = (shotPng.width * 100 + 100) << 2
    const r = shotPng.data[pixelIdx]
    const g = shotPng.data[pixelIdx + 1]
    const b = shotPng.data[pixelIdx + 2]
    assert.ok(g > 150 && r < 80, `Expected iframe to render green (#16a34a) after 2000ms delay, got rgb(${r},${g},${b})`)

    // 2. Same-origin iframe page must NOT wait 8000ms
    const sameRow: AlignedUrlRow = {
      path: '/same-origin-iframe',
      devices: ['pc'],
      siteA: { path: '/same-origin-iframe', fullUrl: `${site.url}same-origin-iframe`, title: 'Same Iframe', status: 200 },
      siteB: { path: '/same-origin-iframe', fullUrl: `${site.url}same-origin-iframe`, title: 'Same Iframe', status: 200 },
      existsInBoth: true,
      checked: true,
      pc: { status: 'pending' },
      sp: { status: 'skipped' }
    }
    const sameStart = Date.now()
    const sameRes = await runVrtComparison(
      {
        siteA: site,
        siteB: site,
        rows: [sameRow],
        outputDir,
        settings: {
          ...DEFAULT_VRT_SETTINGS,
          pageTimeoutMs: 15000,
          crossOriginIframeDelayMs: 8000
        }
      },
      () => undefined,
      new AbortController().signal
    )
    const sameElapsed = Date.now() - sameStart
    assert.equal(sameRes.summary.pcOk, 1)
    assert.ok(sameElapsed < 6500, `Expected same-origin iframe page to skip 8000ms delay, took ${sameElapsed}ms`)

    console.log('[PASS] Cross-origin iframe inspection delay test succeeded')
  } finally {
    await fs.rm(outputDir, { recursive: true, force: true }).catch(() => undefined)
    embedSrv.server.close()
    hostSrv.server.close()
  }
}

async function main(): Promise<void> {
  runUnitTests()
  await runTaskbarActiveErrorAutoClearTest()
  await runGeneratorSecurityTest()
  await runEndToEndTest()
  await runSubdirectoryVirtualRootTest()
  await runScrollRevealAndFixedModeTest()
  await runUltraTallSpPageTest()
  await runJsonPagesAndActionsTest()
  await runExcludeDirectoriesTest()
  await runNavigationInterruptionRecoveryTest()
  await runCrossOriginIframeDelayTest()
}

main().catch((err) => {
  console.error('[FAIL]', err)
  process.exit(1)
})
