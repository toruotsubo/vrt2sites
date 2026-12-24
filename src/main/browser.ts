import fs from 'fs'
import { chromium, type Browser, type BrowserContext } from 'playwright-core'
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

/**
 * Creates a Playwright BrowserContext configured for a site (Basic Auth + optional device emulation).
 */
export async function createSiteContext(
  browser: Browser,
  site: SiteConfig,
  device?: { type: DeviceType; width: number; height: number }
): Promise<BrowserContext> {
  const siteOrigin = parseSiteUrl(site.url).origin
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
      ignoreHTTPSErrors: true
    })
  }

  if (device.type === 'sp') {
    return browser.newContext({
      httpCredentials,
      ignoreHTTPSErrors: true,
      viewport: { width: device.width, height: device.height },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
      userAgent: MOBILE_USER_AGENT
    })
  }

  return browser.newContext({
    httpCredentials,
    ignoreHTTPSErrors: true,
    viewport: { width: device.width, height: device.height }
  })
}
