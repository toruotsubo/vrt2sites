import fs from 'fs/promises'
import path from 'path'
import type { BrowserContext, Page } from 'playwright-core'
import pixelmatch from 'pixelmatch'
import { PNG } from 'pngjs'
import { getLocale, t } from '../locales'
import { formatBrowserError } from '../shared/errorMapper'
import { getRowDevices, getRowDisplayPath, resolveRelativeSiteUrl } from '../shared/pagesJson'
import {
  extractBaseDirectory,
  getDistinctDomainLabels,
  hasCrossOriginIframeSrc,
  isWithinBaseDirectory,
  parseSiteUrl,
  sanitizePagePathForFilename,
  sanitizeVrtSettings
} from '../shared/sanitize'
import type {
  AlignedUrlRow,
  DeviceComparisonResult,
  DeviceType,
  FixedElementsMode,
  PageAction,
  ProgressEvent,
  VrtRequest,
  VrtResponse,
  VrtSummary
} from '../shared/types'
import { createSiteContext, launchSystemBrowser, navigateWithRecovery } from './browser'
import { generateVrtConfigFile } from './configGenerator'
import { generateHtmlReport } from './reportGenerator'

function padPngToSize(source: PNG, targetWidth: number, targetHeight: number): PNG {
  if (source.width === targetWidth && source.height === targetHeight) {
    return source
  }

  const padded = new PNG({ width: targetWidth, height: targetHeight })
  // Fill with opaque white so extra canvas height/width is deterministic
  padded.data.fill(255)
  PNG.bitblt(source, padded, 0, 0, source.width, source.height, 0, 0)
  return padded
}

export function comparePngBuffers(
  bufferA: Buffer,
  bufferB: Buffer,
  colorThreshold: number,
  warnDiffPercent: number,
  ngDiffPercent: number
): {
  status: 'ok' | 'warn' | 'ng'
  passed: boolean
  diffPixels: number
  totalPixels: number
  diffPercent: number
  diffBuffer: Buffer
} {
  const pngA = PNG.sync.read(bufferA)
  const pngB = PNG.sync.read(bufferB)

  const width = Math.max(pngA.width, pngB.width)
  const height = Math.max(pngA.height, pngB.height)
  const paddedA = padPngToSize(pngA, width, height)
  const paddedB = padPngToSize(pngB, width, height)
  const diffPng = new PNG({ width, height })

  const diffPixels = pixelmatch(paddedA.data, paddedB.data, diffPng.data, width, height, {
    threshold: colorThreshold
  })

  const totalPixels = width * height
  const diffPercent = totalPixels > 0 ? Number(((diffPixels / totalPixels) * 100).toFixed(4)) : 0
  let status: 'ok' | 'warn' | 'ng' = 'ok'
  if (diffPercent > 0) {
    if (diffPercent >= ngDiffPercent) {
      status = 'ng'
    } else if (diffPercent >= warnDiffPercent) {
      status = 'warn'
    }
  }
  const passed = status === 'ok'

  return {
    status,
    passed,
    diffPixels,
    totalPixels,
    diffPercent,
    diffBuffer: PNG.sync.write(diffPng)
  }
}

const MAX_SINGLE_SHOT_PHYSICAL_HEIGHT = 15000
const MAX_CAPTURE_HEIGHT_CSS = 40000

/**
 * Captures an ultra-tall page (exceeding Chromium's ~16,384px GPU texture limit)
 * by scrolling viewport-sized slices and stitching them into a single PNG.
 */
async function captureStitchedFullPage(
  page: Page,
  totalHeightCss: number,
  viewportHeightCss: number,
  fixedElementsMode: FixedElementsMode
): Promise<Buffer> {
  const clampedHeightCss = Math.min(totalHeightCss, MAX_CAPTURE_HEIGHT_CSS)
  const stepCss = Math.max(viewportHeightCss, 100)

  let stitched: PNG | null = null
  let effectiveScale = 1
  let hiddenFixedForLaterSlices = false

  for (let offsetY = 0; offsetY < clampedHeightCss; offsetY += stepCss) {
    // When fixedElementsMode is 'keep', hide fixed/sticky elements on slices after y=0
    // so headers/banners do not repeat on every stitched tile.
    if (offsetY > 0 && fixedElementsMode === 'keep' && !hiddenFixedForLaterSlices) {
      hiddenFixedForLaterSlices = true
      await page.evaluate(() => {
        for (const node of Array.from(document.querySelectorAll('*'))) {
          if (!(node instanceof HTMLElement)) continue
          const pos = window.getComputedStyle(node).position
          if (pos === 'fixed' || pos === 'sticky') {
            node.style.setProperty('visibility', 'hidden', 'important')
            node.style.setProperty('opacity', '0', 'important')
          }
        }
      })
    }

    await page.evaluate((y: number) => {
      window.scrollTo({ top: y, left: 0, behavior: 'instant' })
    }, offsetY)

    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    )

    const actualScrollY = await page.evaluate(() => Math.round(window.scrollY))
    const sliceBuffer = await page.screenshot({
      fullPage: false,
      animations: 'disabled',
      type: 'png'
    })
    const slicePng = PNG.sync.read(sliceBuffer)

    if (!stitched) {
      // Derive exact PNG-px-to-CSS-px ratio (handles both DPR and mobile zoom-out when viewport meta is absent)
      effectiveScale = viewportHeightCss > 0 ? slicePng.height / viewportHeightCss : 1
      const targetHeightPx = Math.max(1, Math.round(clampedHeightCss * effectiveScale))
      stitched = new PNG({ width: slicePng.width, height: targetHeightPx })
      stitched.data.fill(255)
    }

    const destY = Math.round(offsetY * effectiveScale)
    const srcY = Math.max(0, Math.round((offsetY - actualScrollY) * effectiveScale))
    const availableSrcHeight = slicePng.height - srcY
    const remainingDestHeight = stitched.height - destY
    const copyHeight = Math.min(availableSrcHeight, remainingDestHeight)
    const copyWidth = Math.min(slicePng.width, stitched.width)

    if (copyHeight > 0 && copyWidth > 0) {
      PNG.bitblt(slicePng, stitched, 0, srcY, copyWidth, copyHeight, 0, destY)
    }
  }

  if (!stitched) {
    return await page.screenshot({
      fullPage: true,
      animations: 'disabled',
      type: 'png'
    })
  }

  return PNG.sync.write(stitched)
}

async function executePageActions(
  page: Page,
  actions: PageAction[],
  timeoutMs: number
): Promise<void> {
  for (const action of actions) {
    switch (action.type) {
      case 'click':
        await page.locator(action.selector).first().click({ timeout: timeoutMs })
        break
      case 'hover':
        await page.locator(action.selector).first().hover({ timeout: timeoutMs })
        break
      case 'fill':
        await page.locator(action.selector).first().fill(action.value, { timeout: timeoutMs })
        break
      case 'selectOption':
        await page
          .locator(action.selector)
          .first()
          .selectOption(action.value, { timeout: timeoutMs })
        break
      case 'press':
        if (action.selector) {
          await page.locator(action.selector).first().press(action.key, { timeout: timeoutMs })
        } else {
          await page.keyboard.press(action.key)
        }
        break
      case 'wait':
        await page.waitForTimeout(action.ms)
        break
      case 'waitForSelector':
        await page.locator(action.selector).first().waitFor({
          state: action.state ?? 'visible',
          timeout: action.timeoutMs ?? timeoutMs
        })
        break
      case 'scrollTo':
        if (action.selector) {
          await page
            .locator(action.selector)
            .first()
            .scrollIntoViewIfNeeded({ timeout: timeoutMs })
        }
        if (action.y !== undefined) {
          await page.evaluate((y: number) => {
            window.scrollTo({ top: y, left: 0, behavior: 'instant' })
          }, action.y)
        }
        break
    }
  }

  if (actions.length > 0) {
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    )
  }
}

function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve()
  }
  if (signal?.aborted) {
    return Promise.reject(new Error('Aborted'))
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error('Aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function captureFullPage(
  context: BrowserContext,
  url: string,
  timeoutMs: number,
  fixedElementsMode: FixedElementsMode,
  actions: PageAction[] = [],
  crossOriginIframeDelayMs = 0,
  signal?: AbortSignal
): Promise<{ buffer: Buffer; title: string }> {
  const page = await context.newPage()
  try {
    await navigateWithRecovery(page, url, {
      waitUntil: 'load',
      timeoutMs,
      settleNetworkIdleMs: 4000,
      signal
    })

    if (crossOriginIframeDelayMs > 0) {
      const iframeSrcs = await page
        .evaluate(() =>
          Array.from(document.querySelectorAll('iframe'))
            .map((el) => (el.getAttribute('src') ?? '').trim())
            .filter(Boolean)
        )
        .catch(() => [] as string[])
      const childFrameUrls = page
        .frames()
        .filter((frame) => frame !== page.mainFrame())
        .map((frame) => frame.url())
      if (hasCrossOriginIframeSrc(page.url(), [...iframeSrcs, ...childFrameUrls])) {
        await waitWithAbort(crossOriginIframeDelayMs, signal)
      }
    }

    // Wait for fonts and scroll incrementally to the true bottom with behavior: 'instant'
    // so scroll-reveal effects (IntersectionObserver / AOS / GSAP) and lazy images trigger reliably.
    await page.evaluate(async () => {
      if (document.fonts && document.fonts.ready) {
        await document.fonts.ready
      }

      const maxScrollCap = 40000
      const step = Math.max(Math.floor(window.innerHeight * 0.7), 300)
      let y = 0

      while (
        y <
        Math.min(
          Math.max(document.body?.scrollHeight ?? 0, document.documentElement?.scrollHeight ?? 0),
          maxScrollCap
        )
      ) {
        window.scrollTo({ top: y, left: 0, behavior: 'instant' })
        await new Promise((resolve) => setTimeout(resolve, 120))
        y += step
      }

      // Jump explicitly to the exact bottom of the document
      const finalBottom = Math.min(
        Math.max(document.body?.scrollHeight ?? 0, document.documentElement?.scrollHeight ?? 0),
        maxScrollCap
      )
      window.scrollTo({ top: finalBottom, left: 0, behavior: 'instant' })
    })

    // Wait 0.5s at the bottom for scroll-triggered animations / lazy assets to settle
    await page.waitForTimeout(500)

    // Wait briefly for newly triggered images to finish loading (bounded to avoid hanging)
    await page.evaluate(async () => {
      const pendingImgs = Array.from(document.querySelectorAll('img')).filter(
        (img) => !img.complete
      )
      if (pendingImgs.length === 0) return
      await Promise.race([
        Promise.all(
          pendingImgs.map(
            (img) =>
              new Promise<void>((resolve) => {
                img.addEventListener('load', () => resolve(), { once: true })
                img.addEventListener('error', () => resolve(), { once: true })
              })
          )
        ),
        new Promise<void>((resolve) => setTimeout(resolve, 2000))
      ])
    })

    // Return instantly to the top (y = 0) and wait 0.5s so fixed headers & scroll listeners stabilize
    await page.evaluate(() => {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
    })
    await page.waitForTimeout(500)

    // Execute user-defined page actions after scroll preparation and before capturing
    if (actions.length > 0) {
      await executePageActions(page, actions, timeoutMs)
    }

    const title = (await page.title().catch(() => '')).trim()

    if (fixedElementsMode !== 'keep') {
      await page.evaluate((mode: FixedElementsMode) => {
        const docHeight = Math.max(
          document.body?.scrollHeight ?? 0,
          document.documentElement?.scrollHeight ?? 0
        )
        const viewportHeight = window.innerHeight

        // Collect targets and measurements before mutating styles to avoid layout thrashing
        const targets: Array<{
          el: HTMLElement
          position: string
          top: string
          bottom: string
          rectTop: number
          rectHeight: number
        }> = []

        for (const node of Array.from(document.querySelectorAll('*'))) {
          if (!(node instanceof HTMLElement)) continue
          const style = window.getComputedStyle(node)
          if (style.position === 'fixed' || style.position === 'sticky') {
            const rect = node.getBoundingClientRect()
            targets.push({
              el: node,
              position: style.position,
              top: style.top,
              bottom: style.bottom,
              rectTop: rect.top,
              rectHeight: rect.height
            })
          }
        }

        for (const item of targets) {
          if (mode === 'hide') {
            item.el.style.setProperty('visibility', 'hidden', 'important')
            item.el.style.setProperty('opacity', '0', 'important')
            item.el.style.setProperty('pointer-events', 'none', 'important')
          } else if (mode === 'unfix') {
            if (item.position === 'sticky') {
              item.el.style.setProperty('position', 'relative', 'important')
            } else {
              // Fixed elements: keep top-anchored bars at top of document,
              // place bottom-anchored banners/buttons at bottom of document instead of mid-page.
              const isBottomAnchored =
                (item.bottom !== 'auto' && item.top === 'auto') ||
                item.rectTop >= viewportHeight / 2

              item.el.style.setProperty('position', 'absolute', 'important')
              item.el.style.setProperty('bottom', 'auto', 'important')
              if (isBottomAnchored) {
                const bottomMargin = Math.max(0, viewportHeight - (item.rectTop + item.rectHeight))
                const targetTop = Math.max(0, Math.round(docHeight - item.rectHeight - bottomMargin))
                item.el.style.setProperty('top', `${targetTop}px`, 'important')
              } else {
                item.el.style.setProperty('top', `${Math.max(0, Math.round(item.rectTop))}px`, 'important')
              }
            }
          }
        }
      }, fixedElementsMode)

      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      )
    }

    const metrics = await page.evaluate(() => ({
      totalHeight: Math.max(
        document.body?.scrollHeight ?? 0,
        document.documentElement?.scrollHeight ?? 0
      ),
      viewportHeight: window.innerHeight,
      dpr: window.devicePixelRatio || 1
    }))

    const configuredViewportHeight = page.viewportSize()?.height ?? metrics.viewportHeight
    const estimatedScaleY =
      (configuredViewportHeight * metrics.dpr) / Math.max(metrics.viewportHeight, 1)

    if (metrics.totalHeight * estimatedScaleY > MAX_SINGLE_SHOT_PHYSICAL_HEIGHT) {
      const buffer = await captureStitchedFullPage(
        page,
        metrics.totalHeight,
        metrics.viewportHeight,
        fixedElementsMode
      )
      return { buffer, title }
    }

    const buffer = await page.screenshot({
      fullPage: true,
      animations: 'disabled',
      type: 'png'
    })
    return { buffer, title }
  } finally {
    await page.close().catch(() => undefined)
  }
}

function isSystemProtectedDirectory(resolvedPath: string): boolean {
  const parsed = path.parse(resolvedPath)
  // Reject filesystem / drive root (e.g. "C:\", "/")
  if (parsed.root === resolvedPath) {
    return true
  }

  if (process.platform === 'win32') {
    const lower = resolvedPath.toLowerCase()
    const protectedRoots = [
      process.env.SystemRoot,
      process.env.WINDIR,
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
      process.env.ProgramData
    ]
      .filter((dir): dir is string => Boolean(dir?.trim()))
      .map((dir) => path.resolve(dir).toLowerCase())

    for (const root of protectedRoots) {
      if (lower === root || lower.startsWith(`${root}${path.sep}`)) {
        return true
      }
    }
  } else {
    const protectedUnix = ['/bin', '/sbin', '/usr', '/etc', '/sys', '/proc', '/dev', '/boot', '/lib']
    for (const root of protectedUnix) {
      if (resolvedPath === root || resolvedPath.startsWith(`${root}/`)) {
        return true
      }
    }
  }

  return false
}

/**
 * Validates and resolves a user-supplied VRT output directory, rejecting UNC/network paths,
 * control characters, filesystem roots, and OS system directories.
 */
export function validateOutputDirectory(rawOutputDir: string): string {
  const trimmed = (rawOutputDir ?? '').trim()
  if (!trimmed) {
    throw new Error(t('errors.missingOutputDir'))
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed) || trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    throw new Error(t('errors.invalidOutputDir'))
  }
  const resolved = path.resolve(trimmed)
  if (resolved.startsWith('\\\\') || isSystemProtectedDirectory(resolved)) {
    throw new Error(t('errors.invalidOutputDir'))
  }
  return resolved
}

async function prepareScreenshotsDir(outputDir: string): Promise<string> {
  await fs.mkdir(outputDir, { recursive: true })
  const screenshotsDir = path.join(outputDir, 'screenshots')
  await fs.mkdir(screenshotsDir, { recursive: true })

  // Remove old PNG artifacts from previous runs in the same output directory
  const existing = await fs.readdir(screenshotsDir)
  await Promise.all(
    existing
      .filter((name) => name.toLowerCase().endsWith('.png'))
      .map((name) => fs.unlink(path.join(screenshotsDir, name)).catch(() => undefined))
  )

  return screenshotsDir
}

/**
 * Generates vrt.config.ts, captures & compares screenshots for all checked pages (PC & SP),
 * writes output images following AGENTS.md naming rules, and generates report.html.
 */
export async function runVrtComparison(
  request: VrtRequest,
  onProgress: (event: ProgressEvent) => void,
  signal: AbortSignal
): Promise<VrtResponse> {
  const { siteA, siteB } = request
  const outputDir = validateOutputDirectory(request.outputDir)
  const settings = sanitizeVrtSettings(request.settings)

  let parsedSiteA: URL
  let parsedSiteB: URL
  try {
    parsedSiteA = parseSiteUrl(siteA.url)
  } catch {
    throw new Error(t('errors.invalidUrlA'))
  }
  try {
    parsedSiteB = parseSiteUrl(siteB.url)
  } catch {
    throw new Error(t('errors.invalidUrlB'))
  }
  const baseDirA = extractBaseDirectory(parsedSiteA)
  const baseDirB = extractBaseDirectory(parsedSiteB)

  const rows: AlignedUrlRow[] = request.rows.map((row) => {
    const targetDevices = getRowDevices(row)
    const resolvedFullUrlA =
      row.source === 'json' || !row.siteA?.fullUrl
        ? resolveRelativeSiteUrl(siteA.url, row.path)
        : row.siteA.fullUrl
    const resolvedFullUrlB =
      row.source === 'json' || !row.siteB?.fullUrl
        ? resolveRelativeSiteUrl(siteB.url, row.path)
        : row.siteB.fullUrl

    return {
      ...row,
      siteA: row.existsInBoth
        ? {
            path: row.siteA?.path ?? row.path,
            fullUrl: resolvedFullUrlA,
            title: row.siteA?.title ?? '',
            status: row.siteA?.status ?? 0
          }
        : row.siteA,
      siteB: row.existsInBoth
        ? {
            path: row.siteB?.path ?? row.path,
            fullUrl: resolvedFullUrlB,
            title: row.siteB?.title ?? '',
            status: row.siteB?.status ?? 0
          }
        : row.siteB,
      pc: { status: targetDevices.includes('pc') ? 'pending' : 'skipped' },
      sp: { status: targetDevices.includes('sp') ? 'pending' : 'skipped' }
    }
  })

  const checkedRows = rows.filter((row) => row.existsInBoth && row.checked)
  if (checkedRows.length === 0) {
    throw new Error(t('errors.noCheckedUrls'))
  }

  const rowPageKeys = new Map<AlignedUrlRow, string>()
  const usedPageKeys = new Set<string>()
  for (const row of checkedRows) {
    const baseKey = sanitizePagePathForFilename(row.name?.trim() || row.path)
    let uniqueKey = baseKey
    let suffix = 2
    while (usedPageKeys.has(uniqueKey)) {
      uniqueKey = `${baseKey}_${suffix}`
      suffix += 1
    }
    usedPageKeys.add(uniqueKey)
    rowPageKeys.set(row, uniqueKey)
  }

  const totalSteps = checkedRows.reduce((sum, row) => sum + getRowDevices(row).length, 0)
  const executedAt = new Date().toLocaleString(getLocale() === 'ja' ? 'ja-JP' : 'en-US')
  const screenshotsDir = await prepareScreenshotsDir(outputDir)

  onProgress({
    phase: 'vrt',
    message: t('progress.vrtStarting'),
    current: 0,
    total: totalSteps
  })

  const configPath = await generateVrtConfigFile({
    outputDir,
    siteA,
    siteB,
    rows,
    settings,
    excludeDirs: request.excludeDirs,
    generatedAt: executedAt
  })

  const [domainA, domainB] = getDistinctDomainLabels(siteA.url, siteB.url)
  const browser = await launchSystemBrowser()

  let completedSteps = 0

  try {
    const devices: Array<{ type: DeviceType; width: number; height: number }> = [
      { type: 'pc', width: settings.pcWidth, height: settings.pcHeight },
      { type: 'sp', width: settings.spWidth, height: settings.spHeight }
    ]

    for (const device of devices) {
      if (signal.aborted) {
        break
      }

      const deviceRows = checkedRows.filter((row) => getRowDevices(row).includes(device.type))
      if (deviceRows.length === 0) {
        continue
      }

      const contextA = await createSiteContext(browser, siteA, device, {
        ignoreHTTPSErrors: settings.ignoreHttpsErrors
      })
      const contextB = await createSiteContext(browser, siteB, device, {
        ignoreHTTPSErrors: settings.ignoreHttpsErrors
      })

      try {
        for (const row of deviceRows) {
          if (signal.aborted) {
            break
          }

          const deviceLabel = device.type.toUpperCase()
          const displayPath = getRowDisplayPath(row)
          onProgress({
            phase: 'vrt',
            message: t('progress.vrtCapturing', {
              current: completedSteps + 1,
              total: totalSteps,
              path: displayPath,
              device: deviceLabel
            }),
            current: completedSteps,
            total: totalSteps,
            detail: `${displayPath} [${deviceLabel}]`
          })

          let result: DeviceComparisonResult
          try {
            const targetUrlA = parseSiteUrl(row.siteA!.fullUrl)
            const targetUrlB = parseSiteUrl(row.siteB!.fullUrl)
            if (
              targetUrlA.origin !== parsedSiteA.origin ||
              targetUrlB.origin !== parsedSiteB.origin ||
              !isWithinBaseDirectory(targetUrlA.pathname, baseDirA) ||
              !isWithinBaseDirectory(targetUrlB.pathname, baseDirB)
            ) {
              throw new Error('Target URL origin or base directory mismatch')
            }

            const [captureA, captureB] = await Promise.all([
              captureFullPage(
                contextA,
                targetUrlA.toString(),
                settings.pageTimeoutMs,
                settings.fixedElementsMode,
                row.actions ?? [],
                settings.crossOriginIframeDelayMs,
                signal
              ),
              captureFullPage(
                contextB,
                targetUrlB.toString(),
                settings.pageTimeoutMs,
                settings.fixedElementsMode,
                row.actions ?? [],
                settings.crossOriginIframeDelayMs,
                signal
              )
            ])

            if (row.siteA && !row.siteA.title && captureA.title) {
              row.siteA.title = captureA.title
            }
            if (row.siteB && !row.siteB.title && captureB.title) {
              row.siteB.title = captureB.title
            }

            const bufA = captureA.buffer
            const bufB = captureB.buffer

            const comparison = comparePngBuffers(
              bufA,
              bufB,
              settings.colorThreshold,
              settings.warnDiffPercent,
              settings.ngDiffPercent
            )

            const pageKey = rowPageKeys.get(row) ?? sanitizePagePathForFilename(row.path)

            if (comparison.status === 'ok') {
              const filename = `${pageKey}_${device.type}.png`
              await fs.writeFile(path.join(screenshotsDir, filename), bufA)
              result = {
                status: 'ok',
                diffPixels: comparison.diffPixels,
                totalPixels: comparison.totalPixels,
                diffPercent: comparison.diffPercent,
                passedScreenshotRelPath: `screenshots/${filename}`
              }
            } else {
              const fileA = `${pageKey}_${device.type}_${domainA}.png`
              const fileB = `${pageKey}_${device.type}_${domainB}.png`
              const fileDiff = `${pageKey}_${device.type}_diff.png`

              await Promise.all([
                fs.writeFile(path.join(screenshotsDir, fileA), bufA),
                fs.writeFile(path.join(screenshotsDir, fileB), bufB),
                fs.writeFile(path.join(screenshotsDir, fileDiff), comparison.diffBuffer)
              ])

              result = {
                status: comparison.status,
                diffPixels: comparison.diffPixels,
                totalPixels: comparison.totalPixels,
                diffPercent: comparison.diffPercent,
                siteAScreenshotRelPath: `screenshots/${fileA}`,
                siteBScreenshotRelPath: `screenshots/${fileB}`,
                diffImageRelPath: `screenshots/${fileDiff}`
              }
            }
          } catch (err) {
            result = {
              status: 'error',
              error: formatBrowserError(err)
            }
          }

          row[device.type] = result
          completedSteps += 1
        }
      } finally {
        await Promise.all([
          contextA.close().catch(() => undefined),
          contextB.close().catch(() => undefined)
        ])
      }
    }
  } finally {
    await browser.close().catch(() => undefined)
  }

  const summary: VrtSummary = {
    totalChecked: checkedRows.length,
    pcOk: checkedRows.filter((r) => r.pc.status === 'ok').length,
    pcWarn: checkedRows.filter((r) => r.pc.status === 'warn').length,
    pcNg: checkedRows.filter((r) => r.pc.status === 'ng').length,
    pcError: checkedRows.filter((r) => r.pc.status === 'error').length,
    spOk: checkedRows.filter((r) => r.sp.status === 'ok').length,
    spWarn: checkedRows.filter((r) => r.sp.status === 'warn').length,
    spNg: checkedRows.filter((r) => r.sp.status === 'ng').length,
    spError: checkedRows.filter((r) => r.sp.status === 'error').length,
    executedAt
  }

  onProgress({
    phase: 'vrt',
    message: t('progress.vrtGeneratingReport'),
    current: totalSteps,
    total: totalSteps
  })

  const reportPath = await generateHtmlReport({
    outputDir,
    siteA,
    siteB,
    rows,
    summary
  })

  return {
    rows,
    reportPath,
    configPath,
    screenshotsDir,
    summary,
    cancelled: signal.aborted
  }
}
