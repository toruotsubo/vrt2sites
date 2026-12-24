export interface SiteConfig {
  url: string
  useBasicAuth: boolean
  username: string
  password: string
}

export type FixedElementsMode = 'keep' | 'unfix' | 'hide'

export interface VrtSettings {
  pcWidth: number
  pcHeight: number
  spWidth: number
  spHeight: number
  colorThreshold: number
  maxDiffPercent: number
  maxPages: number
  maxDepth: number
  pageTimeoutMs: number
  fixedElementsMode: FixedElementsMode
}

export const DEFAULT_VRT_SETTINGS: VrtSettings = {
  pcWidth: 1280,
  pcHeight: 800,
  spWidth: 375,
  spHeight: 812,
  colorThreshold: 0.1,
  maxDiffPercent: 0.1,
  maxPages: 100,
  maxDepth: 3,
  pageTimeoutMs: 30000,
  fixedElementsMode: 'keep'
}

export interface CrawledPage {
  path: string
  fullUrl: string
  title: string
  status: number
}

export type DeviceType = 'pc' | 'sp'

export type VrtDeviceStatus = 'pending' | 'ok' | 'ng' | 'error'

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
  path: string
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
  settings: Pick<VrtSettings, 'maxPages' | 'maxDepth' | 'pageTimeoutMs'>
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
}

export interface VrtSummary {
  totalChecked: number
  pcOk: number
  pcNg: number
  pcError: number
  spOk: number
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
  selectOutputDirectory: () => Promise<string | null>
  crawlSites: (request: CrawlRequest) => Promise<CrawlResponse>
  cancelCrawl: () => Promise<void>
  runVrt: (request: VrtRequest) => Promise<VrtResponse>
  cancelVrt: () => Promise<void>
  readOutputImage: (outputDir: string, relativePath: string) => Promise<string>
  openExternalPath: (targetPath: string) => Promise<void>
  onProgress: (callback: (event: ProgressEvent) => void) => () => void
}
