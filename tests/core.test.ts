import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PNG } from 'pngjs'
import { formatBrowserError, formatHttpStatusError, stripRawErrorNoise } from '../src/shared/errorMapper'
import {
  alignCrawledPages,
  extractBaseDirectory,
  getDistinctDomainLabels,
  isWithinBaseDirectory,
  normalizeUrlPath,
  resolveCrawlableUrl,
  sanitizeDomainForFilename,
  sanitizePagePathForFilename
} from '../src/shared/sanitize'
import { DEFAULT_VRT_SETTINGS } from '../src/shared/types'
import { checkAvailableBrowser } from '../src/main/browser'
import { crawlTwoSites } from '../src/main/crawler'
import { comparePngBuffers, runVrtComparison } from '../src/main/vrtRunner'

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

  // 5. Image diff & height-mismatch padding
  const whiteA = createSolidPng(100, 100, 255, 255, 255)
  const whiteB = createSolidPng(100, 100, 255, 255, 255)
  const sameResult = comparePngBuffers(whiteA, whiteB, 0.1, 0.1)
  assert.equal(sameResult.passed, true)
  assert.equal(sameResult.diffPixels, 0)

  const blueTall = createSolidPng(100, 140, 30, 60, 200)
  const diffResult = comparePngBuffers(whiteA, blueTall, 0.1, 0.1)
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
    formatHttpStatusError('比較元サイト', 'https://example.com/', 403).includes('HTTP 403')
  )
  assert.ok(
    formatHttpStatusError('比較元サイト', 'https://example.com/missing', 404).includes('HTTP 404')
  )
  assert.equal(
    stripRawErrorNoise("Error invoking remote method 'vrt:crawl': Error: 比較元サイトへの接続に失敗しました"),
    '比較元サイトへの接続に失敗しました'
  )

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
      '/diff.html': `<!doctype html><html><head><title>Diff Page</title><style>body{margin:0;background:#ffffff;padding:24px}.box{width:200px;height:120px;background:#2563eb;}</style></head>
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
      '/diff.html': `<!doctype html><html><head><title>Diff Page</title><style>body{margin:0;background:#ffffff;padding:24px}.box{width:200px;height:260px;background:#dc2626;}</style></head>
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
    assert.equal(vrtRes.summary.pcNg, 1)
    assert.equal(vrtRes.summary.spOk, 1)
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

async function main(): Promise<void> {
  runUnitTests()
  await runEndToEndTest()
  await runSubdirectoryVirtualRootTest()
  await runScrollRevealAndFixedModeTest()
  await runUltraTallSpPageTest()
}

main().catch((err) => {
  console.error('[FAIL]', err)
  process.exit(1)
})
