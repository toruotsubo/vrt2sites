import fs from 'fs'
import { chromium, type Browser, type BrowserContext, type Page, type Request, type Response } from 'playwright-core'
import { t } from '../locales'
import { parseSiteUrl } from '../shared/sanitize'
import type { BrowserCheckResult, DeviceType, SiteConfig } from '../shared/types'

const CHANNEL_PRIORITY: Array<{ channel: 'chrome' | 'msedge'; name: string; winPaths: string[] }> = [
  {
    channel: 'chrome',
    name: 'Google Chrome',
    winPaths: [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      `${process.env.LOCALAPPDATA ?? ''}\\Google\\Chrome\\Application\\chrome.exe`
    ]
  },
  {
    channel: 'msedge',
    name: 'Microsoft Edge',
    winPaths: [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      `${process.env.LOCALAPPDATA ?? ''}\\Microsoft\\Edge\\Application\\msedge.exe`
    ]
  }
]

const MOBILE_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

let cachedChannel: 'chrome' | 'msedge' | null = null

/**
 * Checks whether Google Chrome or Microsoft Edge is available on this system.
 */
export async function checkAvailableBrowser(): Promise<BrowserCheckResult> {
  if (process.platform === 'win32') {
    for (const candidate of CHANNEL_PRIORITY) {
      if (candidate.winPaths.some((p) => p && fs.existsSync(p))) {
        cachedChannel = candidate.channel
        return {
          available: true,
          channel: candidate.channel,
          browserName: candidate.name
        }
      }
    }
  }

  for (const candidate of CHANNEL_PRIORITY) {
    try {
      const browser = await chromium.launch({
        channel: candidate.channel,
        headless: true
      })
      await browser.close()
      cachedChannel = candidate.channel
      return {
        available: true,
        channel: candidate.channel,
        browserName: candidate.name
      }
    } catch {
      // Try next channel
    }
  }

  return {
    available: false,
    error: t('browser.notFound')
  }
}

/**
 * Launches a headless Chromium-based system browser (Chrome or Edge) via Playwright channel.
 */
export async function launchSystemBrowser(): Promise<Browser> {
  const orderedChannels: Array<'chrome' | 'msedge'> = cachedChannel
    ? [cachedChannel, ...CHANNEL_PRIORITY.map((c) => c.channel).filter((c) => c !== cachedChannel)]
    : CHANNEL_PRIORITY.map((c) => c.channel)

  const errors: string[] = []
  for (const channel of orderedChannels) {
    try {
      const browser = await chromium.launch({
        channel,
        headless: true
      })
      cachedChannel = channel
      return browser
    } catch (err) {
      errors.push(`${channel}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  throw new Error(`${t('browser.notFound')} (${errors.join(' / ')})`)
}

export interface SiteContextOptions {
  ignoreHTTPSErrors?: boolean
}

/**
 * Creates a Playwright BrowserContext configured for a site (Basic Auth + optional device emulation).
 */
export async function createSiteContext(
  browser: Browser,
  site: SiteConfig,
  device?: { type: DeviceType; width: number; height: number },
  options?: SiteContextOptions
): Promise<BrowserContext> {
  const siteOrigin = parseSiteUrl(site.url).origin
  const ignoreHTTPSErrors = Boolean(options?.ignoreHTTPSErrors)
  const httpCredentials = site.useBasicAuth
    ? {
        username: site.username,
        password: site.password,
        origin: siteOrigin
      }
    : undefined

  if (!device) {
    return browser.newContext({
      httpCredentials,
      ignoreHTTPSErrors
    })
  }

  if (device.type === 'sp') {
    return browser.newContext({
      httpCredentials,
      ignoreHTTPSErrors,
      viewport: { width: device.width, height: device.height },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
      userAgent: MOBILE_USER_AGENT
    })
  }

  return browser.newContext({
    httpCredentials,
    ignoreHTTPSErrors,
    viewport: { width: device.width, height: device.height }
  })
}

export interface SafeNavigateOptions {
  waitUntil: 'domcontentloaded' | 'load'
  timeoutMs: number
  settleNetworkIdleMs?: number
  maxRetries?: number
  maxClientRedirects?: number
  signal?: AbortSignal
}

/**
 * Checks whether an error was caused by a competing navigation (e.g. client-side JS redirect,
 * meta-refresh, or WAF cookie reload) interrupting an in-flight Playwright navigation.
 */
export function isNavigationInterruptedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '')
  return (
    /is interrupted by another navigation/i.test(msg) ||
    /Execution context was destroyed, most likely because of a navigation/i.test(msg)
  )
}

function isBrowserInternalUrl(rawUrl: string): boolean {
  return /^(about:|chrome-error:|chrome:|edge:)/i.test(rawUrl.trim())
}

function extractInterruptedTargetUrl(err: unknown): string | null {
  const msg = err instanceof Error ? err.message : String(err ?? '')
  const match = msg.match(/is interrupted by another navigation to "([^"]+)"/i)
  return match?.[1] ?? null
}

/**
 * Navigates to a URL while gracefully recovering from competing client-side navigations
 * (such as JS location redirects, meta-refresh, or WAF/session reload loops) and tracking
 * the final main-frame HTTP response.
 */
export async function navigateWithRecovery(
  page: Page,
  url: string,
  options: SafeNavigateOptions
): Promise<Response | null> {
  const {
    waitUntil,
    timeoutMs,
    settleNetworkIdleMs = 0,
    maxRetries = 2,
    maxClientRedirects = 5,
    signal
  } = options

  const deadline = Date.now() + Math.max(timeoutMs, 1000)
  const getRemainingMs = (): number => deadline - Date.now()

  let mainFrameNavRequestCount = 0
  let lastMainFrameResponse: Response | null = null

  const onRequest = (req: Request): void => {
    if (req.frame() === page.mainFrame() && req.isNavigationRequest()) {
      mainFrameNavRequestCount += 1
    }
  }
  const onResponse = (res: Response): void => {
    if (res.frame() === page.mainFrame() && res.request().isNavigationRequest()) {
      lastMainFrameResponse = res
    }
  }

  page.on('request', onRequest)
  page.on('response', onResponse)

  try {
    let gotoResponse: Response | null = null
    let navigated = false

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (signal?.aborted) {
        return lastMainFrameResponse
      }

      const remaining = getRemainingMs()
      if (remaining <= 0) {
        throw new Error(`Timeout ${timeoutMs}ms exceeded.`)
      }

      try {
        gotoResponse = await page.goto(url, {
          waitUntil,
          timeout: remaining
        })
        navigated = true
        break
      } catch (err) {
        if (signal?.aborted || !isNavigationInterruptedError(err)) {
          throw err
        }

        const interruptedTarget = extractInterruptedTargetUrl(err)
        if (interruptedTarget && isBrowserInternalUrl(interruptedTarget)) {
          if (attempt < maxRetries && getRemainingMs() > 500) {
            await page.waitForTimeout(200).catch(() => undefined)
            continue
          }
          throw err
        }

        const waitRemaining = getRemainingMs()
        if (waitRemaining <= 0) {
          throw err
        }

        if (isBrowserInternalUrl(page.url())) {
          await page
            .waitForURL((u) => !isBrowserInternalUrl(u.href), {
              timeout: Math.min(3000, waitRemaining)
            })
            .catch(() => undefined)
        }

        if (isBrowserInternalUrl(page.url())) {
          if (attempt < maxRetries && getRemainingMs() > 500) {
            await page.waitForTimeout(200).catch(() => undefined)
            continue
          }
          throw err
        }

        for (let hop = 0; hop < maxClientRedirects; hop += 1) {
          const loadRemaining = getRemainingMs()
          if (loadRemaining <= 0 || signal?.aborted) {
            break
          }
          try {
            await page.waitForLoadState(waitUntil, { timeout: loadRemaining })
            break
          } catch (waitErr) {
            if (!isNavigationInterruptedError(waitErr)) {
              throw waitErr
            }
          }
        }

        navigated = true
        break
      }
    }

    if (!navigated) {
      throw new Error(`Navigation to "${url}" failed after retries`)
    }

    if (settleNetworkIdleMs > 0) {
      for (let redirectHop = 0; redirectHop < maxClientRedirects; redirectHop += 1) {
        if (signal?.aborted) {
          break
        }
        const remaining = getRemainingMs()
        if (remaining <= 0) {
          break
        }

        const navCountBeforeSettle = mainFrameNavRequestCount
        await page
          .waitForLoadState('networkidle', {
            timeout: Math.min(settleNetworkIdleMs, remaining)
          })
          .catch(() => undefined)

        if (mainFrameNavRequestCount === navCountBeforeSettle) {
          break
        }

        const afterRedirectRemaining = getRemainingMs()
        if (afterRedirectRemaining <= 0) {
          break
        }
        await page
          .waitForLoadState(waitUntil, { timeout: afterRedirectRemaining })
          .catch(() => undefined)
      }
    }

    return lastMainFrameResponse ?? gotoResponse
  } finally {
    page.off('request', onRequest)
    page.off('response', onResponse)
  }
}
