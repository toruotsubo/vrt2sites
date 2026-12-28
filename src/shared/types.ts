import type { LanguagePreference, LocaleCode } from '../locales'

export interface SiteConfig {
  url: string
  useBasicAuth: boolean
  username: string
  password: string
}

export type FixedElementsMode = 'keep' | 'unfix' | 'hide'

export interface VrtSettings {
  language: LanguagePreference
  pcWidth: number
  pcHeight: number
  spWidth: number
  spHeight: number
  colorThreshold: number
  warnDiffPercent: number
  ngDiffPercent: number
  maxPages: number
  maxDepth: number
  pageTimeoutMs: number
  fixedElementsMode: FixedElementsMode
  ignoreHttpsErrors: boolean
  crossOriginIframeDelayMs: number
}

export const DEFAULT_VRT_SETTINGS: VrtSettings = {
  language: 'auto',
  pcWidth: 1280,
  pcHeight: 800,
  spWidth: 375,
  spHeight: 812,
  colorThreshold: 0.1,
  warnDiffPercent: 2,
  ngDiffPercent: 10,
  maxPages: 100,
  maxDepth: 4,
  pageTimeoutMs: 60000,
  fixedElementsMode: 'keep',
  ignoreHttpsErrors: false,
  crossOriginIframeDelayMs: 0
}

export interface CrawledPage {
  path: string
  fullUrl: string
  title: string
  status: number
}

export type DeviceType = 'pc' | 'sp'

export type VrtDeviceStatus = 'pending' | 'ok' | 'warn' | 'ng' | 'error' | 'skipped'

export type PageAction =
  | { type: 'click'; selector: string }
  | { type: 'hover'; selector: string }
  | { type: 'fill'; selector: string; value: string }
  | { type: 'selectOption'; selector: string; value: string | string[] }
  | { type: 'press'; key: string; selector?: string }
  | { type: 'wait'; ms: number }
  | {
      type: 'waitForSelector'
      selector: string
      state?: 'attached' | 'detached' | 'visible' | 'hidden'
      timeoutMs?: number
    }
  | { type: 'scrollTo'; selector?: string; y?: number }

export interface PageDefinition {
  path: string
  name?: string
  devices?: DeviceType[]
  actions?: PageAction[]
}

export interface LoadPagesJsonResponse {
  filePath: string
  fileName: string
  pages: PageDefinition[]
}

export interface DeviceComparisonResult {
  status: VrtDeviceStatus
  diffPixels?: number
  totalPixels?: number
  diffPercent?: number
  passedScreenshotRelPath?: string
  siteAScreenshotRelPath?: string
  siteBScreenshotRelPath?: string
  diffImageRelPath?: string
  error?: string
}

export interface AlignedUrlRow {
  id?: string
  path: string
  name?: string
  source?: 'crawl' | 'json'
  devices?: DeviceType[]
  actions?: PageAction[]
  siteA: CrawledPage | null
  siteB: CrawledPage | null
  existsInBoth: boolean
  checked: boolean
  pc: DeviceComparisonResult
  sp: DeviceComparisonResult
}

export interface CrawlRequest {
  siteA: SiteConfig
  siteB: SiteConfig
  settings: Pick<VrtSettings, 'maxPages' | 'maxDepth' | 'pageTimeoutMs'> & {
    ignoreHttpsErrors?: boolean
  }
  excludeDirs?: string[]
}

export interface CrawlResponse {
  rows: AlignedUrlRow[]
  siteACount: number
  siteBCount: number
  warnings: string[]
  cancelled?: boolean
}

export interface VrtRequest {
  siteA: SiteConfig
  siteB: SiteConfig
  rows: AlignedUrlRow[]
  outputDir: string
  settings: VrtSettings
  excludeDirs?: string[]
}

export interface VrtSummary {
  totalChecked: number
  pcOk: number
  pcWarn: number
  pcNg: number
  pcError: number
  spOk: number
  spWarn: number
  spNg: number
  spError: number
  executedAt: string
}

export interface VrtResponse {
  rows: AlignedUrlRow[]
  reportPath: string
  configPath: string
  screenshotsDir: string
  summary: VrtSummary
  cancelled?: boolean
}

export interface ProgressEvent {
  phase: 'crawl' | 'vrt'
  message: string
  current: number
  total: number
  detail?: string
}

export interface BrowserCheckResult {
  available: boolean
  channel?: 'chrome' | 'msedge'
  browserName?: string
  error?: string
}

export interface Vrt2SitesApi {
  checkBrowser: () => Promise<BrowserCheckResult>
  setLanguage: (preference: LanguagePreference) => Promise<LocaleCode>
  selectOutputDirectory: () => Promise<string | null>
  loadPagesJson: () => Promise<LoadPagesJsonResponse | null>
  saveSamplePagesJson: () => Promise<string | null>
  crawlSites: (request: CrawlRequest) => Promise<CrawlResponse>
  cancelCrawl: () => Promise<void>
  runVrt: (request: VrtRequest) => Promise<VrtResponse>
  cancelVrt: () => Promise<void>
  readOutputImage: (outputDir: string, relativePath: string) => Promise<string>
  openExternalPath: (targetPath: string) => Promise<void>
  onProgress: (callback: (event: ProgressEvent) => void) => () => void
}
