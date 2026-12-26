import type { Browser } from 'playwright-core'
import { t } from '../locales'
import { formatBrowserError, formatHttpStatusError } from '../shared/errorMapper'
import {
  alignCrawledPages,
  extractBaseDirectory,
  isPathExcluded,
  isWithinBaseDirectory,
  normalizeExcludedDirectories,
  normalizeUrlPath,
  parseSiteUrl,
  resolveCrawlableUrl
} from '../shared/sanitize'
import type {
  CrawledPage,
  CrawlRequest,
  CrawlResponse,
  ProgressEvent,
  SiteConfig
} from '../shared/types'
import { createSiteContext, launchSystemBrowser } from './browser'

interface QueueItem {
  url: string
  depth: number
}

async function crawlSingleSite(
  browser: Browser,
  site: SiteConfig,
  siteLabel: string,
  limits: CrawlRequest['settings'],
  excludeDirs: string[],
  onProgress: (event: ProgressEvent) => void,
  signal: AbortSignal
): Promise<{ pages: CrawledPage[]; warnings: string[] }> {
  const startUrl = parseSiteUrl(site.url)
  const baseOrigin = startUrl.origin
  const baseDir = extractBaseDirectory(startUrl)
  const context = await createSiteContext(browser, site)
  const page = await context.newPage()

  const pages: CrawledPage[] = []
  const warnings: string[] = []
  const visitedPaths = new Set<string>()
  const queuedUrls = new Set<string>()
  const queue: QueueItem[] = [{ url: startUrl.toString(), depth: 0 }]
  queuedUrls.add(startUrl.toString())

  try {
    while (queue.length > 0 && pages.length < limits.maxPages) {
      if (signal.aborted) {
        break
      }

      const item = queue.shift()!
      let responseStatus = 0

      try {
        const response = await page.goto(item.url, {
          waitUntil: 'domcontentloaded',
          timeout: limits.pageTimeoutMs
        })

        // Wait briefly for JS rendering / SPA links without hanging on long-polling
        await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => undefined)

        if (signal.aborted) {
          break
        }

        responseStatus = response?.status() ?? 0
        const contentType = (response?.headers()['content-type'] ?? '').toLowerCase()

        if (responseStatus >= 400) {
          const msg = formatHttpStatusError(siteLabel, item.url, responseStatus)
          if (item.depth === 0) {
            throw new Error(msg)
          }
          warnings.push(msg)
          continue
        }

        if (contentType && !contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
          continue
        }

        const finalUrl = new URL(page.url())
        finalUrl.hash = ''
        if (finalUrl.origin !== baseOrigin || !isWithinBaseDirectory(finalUrl.pathname, baseDir)) {
          continue
        }

        const normalizedPath = normalizeUrlPath(finalUrl, baseDir)
        if (isPathExcluded(normalizedPath, excludeDirs)) {
          continue
        }
        if (visitedPaths.has(normalizedPath)) {
          continue
        }
        visitedPaths.add(normalizedPath)

        const title = (await page.title()).trim()
        pages.push({
          path: normalizedPath,
          fullUrl: finalUrl.toString(),
          title,
          status: responseStatus
        })

        onProgress({
          phase: 'crawl',
          message: t('progress.crawlingSite', {
            siteLabel,
            current: pages.length,
            total: limits.maxPages
          }),
          current: pages.length,
          total: limits.maxPages,
          detail: normalizedPath
        })

        if (item.depth < limits.maxDepth && pages.length < limits.maxPages) {
          const hrefs = await page
            .evaluate(() =>
              Array.from(document.querySelectorAll('a[href]'))
                .map((el) => el.getAttribute('href') ?? '')
                .filter(Boolean)
            )
            .catch(() => [] as string[])

          for (const href of hrefs) {
            const resolved = resolveCrawlableUrl(href, finalUrl.toString(), baseOrigin, baseDir)
            if (!resolved) {
              continue
            }
            const resolvedStr = resolved.toString()
            const resolvedPath = normalizeUrlPath(resolved, baseDir)
            if (isPathExcluded(resolvedPath, excludeDirs)) {
              continue
            }
            if (!visitedPaths.has(resolvedPath) && !queuedUrls.has(resolvedStr)) {
              queuedUrls.add(resolvedStr)
              queue.push({ url: resolvedStr, depth: item.depth + 1 })
            }
          }
        }
      } catch (err) {
        if (signal.aborted) {
          break
        }
        if (item.depth === 0 && responseStatus >= 400) {
          throw err
        }
        const reason = formatBrowserError(err)
        if (item.depth === 0) {
          throw new Error(t('errors.navigationError', { siteLabel, url: item.url, reason }))
        }
        warnings.push(t('errors.navigationError', { siteLabel, url: item.url, reason }))
      }
    }

    if (!signal.aborted && pages.length === 0) {
      warnings.push(t('errors.noHtmlPagesFound', { siteLabel, url: startUrl.toString() }))
    }
  } finally {
    await context.close().catch(() => undefined)
  }

  return { pages, warnings }
}

/**
 * Recursively crawls both Site A and Site B and returns aligned, sorted URL rows.
 */
export async function crawlTwoSites(
  request: CrawlRequest,
  onProgress: (event: ProgressEvent) => void,
  signal: AbortSignal
): Promise<CrawlResponse> {
  // Validate URLs before launching browser
  try {
    parseSiteUrl(request.siteA.url)
  } catch {
    throw new Error(t('errors.invalidUrlA'))
  }
  try {
    parseSiteUrl(request.siteB.url)
  } catch {
    throw new Error(t('errors.invalidUrlB'))
  }

  const excludeDirs = normalizeExcludedDirectories(request.excludeDirs)

  const browser = await launchSystemBrowser()
  try {
    const resultA = await crawlSingleSite(
      browser,
      request.siteA,
      t('site.siteATitle'),
      request.settings,
      excludeDirs,
      onProgress,
      signal
    )

    if (signal.aborted) {
      return {
        rows: alignCrawledPages(resultA.pages, []),
        siteACount: resultA.pages.length,
        siteBCount: 0,
        warnings: resultA.warnings,
        cancelled: true
      }
    }

    const resultB = await crawlSingleSite(
      browser,
      request.siteB,
      t('site.siteBTitle'),
      request.settings,
      excludeDirs,
      onProgress,
      signal
    )

    const rows = alignCrawledPages(resultA.pages, resultB.pages)
    return {
      rows,
      siteACount: resultA.pages.length,
      siteBCount: resultB.pages.length,
      warnings: [...resultA.warnings, ...resultB.warnings],
      cancelled: signal.aborted
    }
  } finally {
    await browser.close().catch(() => undefined)
  }
}
