import {
  DEFAULT_VRT_SETTINGS,
  type AlignedUrlRow,
  type CrawledPage,
  type FixedElementsMode,
  type VrtSettings
} from './types'

const EXCLUDED_PROTOCOLS = new Set(['mailto:', 'tel:', 'javascript:', 'data:', 'blob:', 'ftp:'])

const HTML_PAGE_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.shtml',
  '.xhtml',
  '.php',
  '.asp',
  '.aspx',
  '.jsp',
  '.jspx',
  '.cfm',
  '.cgi',
  '.pl'
])

const NON_HTML_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.ico',
  '.bmp',
  '.avif',
  '.pdf',
  '.zip',
  '.tar',
  '.gz',
  '.rar',
  '.7z',
  '.mp3',
  '.mp4',
  '.wav',
  '.ogg',
  '.avi',
  '.mov',
  '.webm',
  '.css',
  '.js',
  '.mjs',
  '.cjs',
  '.map',
  '.json',
  '.xml',
  '.rss',
  '.atom',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.otf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.csv',
  '.txt',
  '.exe',
  '.dmg',
  '.msi'
])

/**
 * Validates and normalizes an input site URL (strips hash fragment and rejects embedded credentials).
 */
export function parseSiteUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim()
  const parsed = new URL(trimmed)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported protocol: ${parsed.protocol}`)
  }
  if (parsed.username || parsed.password) {
    throw new Error('Embedded URL credentials are not allowed; use Basic Authentication fields instead.')
  }
  parsed.hash = ''
  return parsed
}

/**
 * Removes any embedded username/password from a URL string for safe display or file output.
 */
export function stripUrlCredentials(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return ''
  }
  try {
    const parsed = new URL(trimmed)
    parsed.username = ''
    parsed.password = ''
    return parsed.toString()
  } catch {
    return trimmed.replace(/^(https?:\/\/)[^/@\s]+@/i, '$1')
  }
}

function clampFiniteNumber(value: unknown, fallback: number, min: number, max: number, integer = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback
  }
  const clamped = Math.min(max, Math.max(min, value))
  return integer ? Math.round(clamped) : clamped
}

const VALID_FIXED_MODES = new Set<FixedElementsMode>(['keep', 'unfix', 'hide'])

/**
 * Validates and clamps VRT settings at runtime (defends main process & generated vrt.config.ts
 * against out-of-range or non-numeric IPC payloads).
 */
export function sanitizeVrtSettings(raw: Partial<VrtSettings> | undefined | null): VrtSettings {
  const src = raw ?? {}
  const language =
    src.language === 'ja' || src.language === 'en' || src.language === 'auto'
      ? src.language
      : DEFAULT_VRT_SETTINGS.language
  const fixedElementsMode =
    typeof src.fixedElementsMode === 'string' && VALID_FIXED_MODES.has(src.fixedElementsMode)
      ? src.fixedElementsMode
      : DEFAULT_VRT_SETTINGS.fixedElementsMode

  return {
    language,
    pcWidth: clampFiniteNumber(src.pcWidth, DEFAULT_VRT_SETTINGS.pcWidth, 320, 3840, true),
    pcHeight: clampFiniteNumber(src.pcHeight, DEFAULT_VRT_SETTINGS.pcHeight, 320, 3840, true),
    spWidth: clampFiniteNumber(src.spWidth, DEFAULT_VRT_SETTINGS.spWidth, 240, 1200, true),
    spHeight: clampFiniteNumber(src.spHeight, DEFAULT_VRT_SETTINGS.spHeight, 320, 2400, true),
    colorThreshold: clampFiniteNumber(src.colorThreshold, DEFAULT_VRT_SETTINGS.colorThreshold, 0, 1),
    warnDiffPercent: clampFiniteNumber(src.warnDiffPercent, DEFAULT_VRT_SETTINGS.warnDiffPercent, 0, 100),
    ngDiffPercent: clampFiniteNumber(src.ngDiffPercent, DEFAULT_VRT_SETTINGS.ngDiffPercent, 0, 100),
    maxPages: clampFiniteNumber(src.maxPages, DEFAULT_VRT_SETTINGS.maxPages, 1, 2000, true),
    maxDepth: clampFiniteNumber(src.maxDepth, DEFAULT_VRT_SETTINGS.maxDepth, 0, 10, true),
    pageTimeoutMs: clampFiniteNumber(src.pageTimeoutMs, DEFAULT_VRT_SETTINGS.pageTimeoutMs, 3000, 120000, true),
    fixedElementsMode,
    ignoreHttpsErrors: Boolean(src.ignoreHttpsErrors),
    crossOriginIframeDelayMs: clampFiniteNumber(
      src.crossOriginIframeDelayMs,
      DEFAULT_VRT_SETTINGS.crossOriginIframeDelayMs,
      0,
      10000,
      true
    )
  }
}

export function sanitizeCrawlSettings(
  raw: Partial<Pick<VrtSettings, 'maxPages' | 'maxDepth' | 'pageTimeoutMs' | 'ignoreHttpsErrors'>> | undefined | null
): Pick<VrtSettings, 'maxPages' | 'maxDepth' | 'pageTimeoutMs' | 'ignoreHttpsErrors'> {
  const sanitized = sanitizeVrtSettings(raw)
  return {
    maxPages: sanitized.maxPages,
    maxDepth: sanitized.maxDepth,
    pageTimeoutMs: sanitized.pageTimeoutMs,
    ignoreHttpsErrors: sanitized.ignoreHttpsErrors
  }
}

/**
 * Extracts the virtual root directory from an input site URL.
 * Always starts and ends with "/".
 * - "https://example.com" -> "/"
 * - "http://dev.local/siteA/" -> "/siteA/"
 * - "http://dev.local/siteA" -> "/siteA/"
 * - "http://dev.local/example.com" -> "/example.com/"
 * - "http://dev.local/siteA/index.html" -> "/siteA/"
 */
export function extractBaseDirectory(urlObj: URL): string {
  const pathname = urlObj.pathname || '/'
  if (pathname === '/') {
    return '/'
  }
  if (pathname.endsWith('/')) {
    return pathname
  }
  const lastSlash = pathname.lastIndexOf('/')
  const lastSegment = pathname.slice(lastSlash + 1).toLowerCase()
  const dotIndex = lastSegment.lastIndexOf('.')
  if (dotIndex > 0) {
    const ext = lastSegment.slice(dotIndex)
    if (HTML_PAGE_EXTENSIONS.has(ext)) {
      return pathname.slice(0, lastSlash + 1) || '/'
    }
  }
  return `${pathname}/`
}

/**
 * Checks whether a pathname belongs to the virtual root directory.
 */
export function isWithinBaseDirectory(pathname: string, baseDir: string): boolean {
  const normalizedPathname = pathname || '/'
  if (baseDir === '/') {
    return true
  }
  const baseDirWithoutTrailingSlash = baseDir.slice(0, -1)
  return (
    normalizedPathname === baseDirWithoutTrailingSlash ||
    normalizedPathname.startsWith(baseDir)
  )
}

/**
 * Returns the normalized page path relative to the virtual root directory
 * (pathname + search, without hash).
 */
export function normalizeUrlPath(urlObj: URL, baseDir = '/'): string {
  const rawPathname = urlObj.pathname || '/'
  let relativePathname = rawPathname

  if (baseDir !== '/') {
    const prefix = baseDir.slice(0, -1)
    if (rawPathname === prefix) {
      relativePathname = '/'
    } else if (rawPathname.startsWith(baseDir)) {
      relativePathname = rawPathname.slice(prefix.length)
    }
  }

  const search = urlObj.search || ''
  return `${relativePathname}${search}`
}

/**
 * Normalizes a single excluded directory input into canonical "/dir/" format.
 * Returns null for empty entries or root-only "/" to prevent accidentally excluding the whole site.
 */
export function normalizeExcludedDirectory(rawEntry: string): string | null {
  const withoutQueryOrHash = rawEntry.trim().split(/[?#]/)[0] ?? ''
  const unifiedSlashes = withoutQueryOrHash.replace(/\\/g, '/').replace(/\/+/g, '/')
  const stripped = unifiedSlashes.replace(/^\/+|\/+$/g, '')
  if (!stripped) {
    return null
  }
  return `/${stripped}/`
}

/**
 * Parses newline-separated excluded directory entries into unique canonical "/dir/" paths.
 */
export function parseExcludedDirectories(rawText: string): string[] {
  return normalizeExcludedDirectories(rawText.split(/\r?\n/))
}

/**
 * Normalizes and deduplicates an array of excluded directory entries.
 */
export function normalizeExcludedDirectories(entries?: readonly string[]): string[] {
  if (!entries || entries.length === 0) {
    return []
  }
  const seen = new Set<string>()
  const result: string[] = []
  for (const entry of entries) {
    const normalized = normalizeExcludedDirectory(entry)
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized)
      result.push(normalized)
    }
  }
  return result
}

/**
 * Checks whether a normalized site-relative page path matches any excluded directory.
 * Uses directory boundary matching so "/blog/" matches "/blog", "/blog/", "/blog/post-1"
 * and "/blog?page=2", but does NOT match "/blog-archive".
 */
export function isPathExcluded(normalizedPath: string, excludedDirs: readonly string[]): boolean {
  if (excludedDirs.length === 0) {
    return false
  }
  const rawPath = (normalizedPath.split(/[?#]/)[0] ?? '').replace(/\/+/g, '/')
  const pathname = rawPath.startsWith('/') ? rawPath : `/${rawPath}`

  for (const dir of excludedDirs) {
    const normalizedDir =
      dir.startsWith('/') && dir.endsWith('/') && dir.length > 2
        ? dir
        : normalizeExcludedDirectory(dir)
    if (!normalizedDir) {
      continue
    }
    const withoutTrailingSlash = normalizedDir.slice(0, -1)
    if (pathname === withoutTrailingSlash || pathname.startsWith(normalizedDir)) {
      return true
    }
  }
  return false
}

/**
 * Unchecks all rows (including JSON-loaded rows) whose path matches any excluded directory.
 */
export function applyExcludedDirectoriesToRows(
  rows: AlignedUrlRow[],
  excludedDirs: readonly string[]
): { rows: AlignedUrlRow[]; excludedCount: number } {
  const normalizedDirs = normalizeExcludedDirectories(excludedDirs)
  if (normalizedDirs.length === 0) {
    return { rows, excludedCount: 0 }
  }

  let excludedCount = 0
  const nextRows = rows.map((row) => {
    if (row.existsInBoth && row.checked && isPathExcluded(row.path, normalizedDirs)) {
      excludedCount += 1
      return { ...row, checked: false }
    }
    return row
  })

  return { rows: nextRows, excludedCount }
}

/**
 * Resolves a link href against a base URL and returns a canonical URL
 * if it belongs to the same origin and virtual root directory and is likely an HTML page.
 */
export function resolveCrawlableUrl(
  rawHref: string,
  currentPageUrl: string,
  baseOrigin: string,
  baseDir = '/'
): URL | null {
  const trimmed = rawHref.trim()
  if (!trimmed || trimmed.startsWith('#')) {
    return null
  }

  let resolved: URL
  try {
    resolved = new URL(trimmed, currentPageUrl)
  } catch {
    return null
  }

  if (EXCLUDED_PROTOCOLS.has(resolved.protocol)) {
    return null
  }

  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
    return null
  }

  if (resolved.origin !== baseOrigin) {
    return null
  }

  if (!isWithinBaseDirectory(resolved.pathname, baseDir)) {
    return null
  }

  // Strip hash fragment
  resolved.hash = ''

  // Check static/non-HTML extension
  const lowerPath = resolved.pathname.toLowerCase()
  const lastSegment = lowerPath.slice(lowerPath.lastIndexOf('/') + 1)
  const dotIndex = lastSegment.lastIndexOf('.')
  if (dotIndex > 0) {
    const ext = lastSegment.slice(dotIndex)
    if (NON_HTML_EXTENSIONS.has(ext)) {
      return null
    }
  }

  return resolved
}

const WINDOWS_RESERVED_FILENAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i
const MAX_SANITIZED_FILENAME_LENGTH = 120

function shortDeterministicHash(input: string): string {
  let hash = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

/**
 * Sanitizes a page path for screenshot filenames according to AGENTS.md:
 * - Root "/" becomes "index"
 * - Leading and trailing "/" are stripped
 * - "/" and Windows forbidden filename characters (\ / : * ? " < > |), control chars, and "#"/"%" are replaced with "_"
 * - Avoids Windows reserved device names, trailing dots/spaces, dot-only segments, and overly long names
 */
export function sanitizePagePathForFilename(pagePath: string): string {
  const trimmed = pagePath.trim().replace(/^\/+|\/+$/g, '')
  if (!trimmed) {
    return 'index'
  }
  let sanitized = trimmed
    .replace(/[\x00-\x1f\x7f\\/:*?"<>|#%]/g, '_')
    .replace(/[. ]+$/g, '')
  if (!sanitized || /^\.+$/.test(sanitized)) {
    return 'index'
  }
  if (WINDOWS_RESERVED_FILENAME_RE.test(sanitized)) {
    sanitized = `_${sanitized}`
  }
  if (sanitized.length > MAX_SANITIZED_FILENAME_LENGTH) {
    const suffix = `_${shortDeterministicHash(pagePath)}`
    sanitized = `${sanitized.slice(0, MAX_SANITIZED_FILENAME_LENGTH - suffix.length)}${suffix}`
  }
  return sanitized || 'index'
}

/**
 * Sanitizes a site's host (domain + optional port) for screenshot filenames.
 * Replaces Windows forbidden characters including port separator ":" with "_".
 */
export function sanitizeDomainForFilename(siteUrl: string): string {
  try {
    const parsed = new URL(siteUrl)
    return parsed.host.replace(/[\\/:*?"<>|]/g, '_')
  } catch {
    return siteUrl.trim().replace(/[\\/:*?"<>|]/g, '_') || 'site'
  }
}

/**
 * Produces distinct domain labels for two sites so failed screenshots never overwrite each other.
 */
export function getDistinctDomainLabels(urlA: string, urlB: string): [string, string] {
  const labelA = sanitizeDomainForFilename(urlA)
  const labelB = sanitizeDomainForFilename(urlB)
  if (labelA === labelB) {
    return [`${labelA}_siteA`, `${labelB}_siteB`]
  }
  return [labelA, labelB]
}

/**
 * Checks whether any iframe src / child frame URL resolves to a different origin (domain/port/scheme)
 * than the parent page URL. Ignores non-HTTP(S) schemes such as about:blank, data:, blob:, javascript:.
 */
export function hasCrossOriginIframeSrc(
  pageUrl: string,
  iframeSrcs: readonly string[]
): boolean {
  if (iframeSrcs.length === 0) {
    return false
  }
  let baseUrl: URL
  try {
    baseUrl = new URL(pageUrl)
  } catch {
    return false
  }

  for (const rawSrc of iframeSrcs) {
    const trimmed = (rawSrc ?? '').trim()
    if (!trimmed) {
      continue
    }
    let resolved: URL
    try {
      resolved = new URL(trimmed, baseUrl)
    } catch {
      continue
    }
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      continue
    }
    if (resolved.origin !== baseUrl.origin) {
      return true
    }
  }

  return false
}

/**
 * Merges and aligns crawled pages from Site A and Site B, sorted ascending by URL path.
 */
export function alignCrawledPages(pagesA: CrawledPage[], pagesB: CrawledPage[]): AlignedUrlRow[] {
  const mapA = new Map<string, CrawledPage>()
  for (const page of pagesA) {
    if (!mapA.has(page.path)) {
      mapA.set(page.path, page)
    }
  }

  const mapB = new Map<string, CrawledPage>()
  for (const page of pagesB) {
    if (!mapB.has(page.path)) {
      mapB.set(page.path, page)
    }
  }

  const allPaths = Array.from(new Set([...mapA.keys(), ...mapB.keys()])).sort((a, b) =>
    a.localeCompare(b, 'en')
  )

  return allPaths.map((path) => {
    const siteA = mapA.get(path) ?? null
    const siteB = mapB.get(path) ?? null
    const existsInBoth = Boolean(siteA && siteB)

    return {
      path,
      siteA,
      siteB,
      existsInBoth,
      checked: existsInBoth,
      pc: { status: 'pending' },
      sp: { status: 'pending' }
    }
  })
}
