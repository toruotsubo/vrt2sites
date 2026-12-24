import type { AlignedUrlRow, CrawledPage } from './types'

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
 * Validates and normalizes an input site URL (strips hash fragment).
 */
export function parseSiteUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim()
  const parsed = new URL(trimmed)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported protocol: ${parsed.protocol}`)
  }
  parsed.hash = ''
  return parsed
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

/**
 * Sanitizes a page path for screenshot filenames according to AGENTS.md:
 * - Root "/" becomes "index"
 * - Leading and trailing "/" are stripped
 * - "/" and Windows forbidden filename characters (\ / : * ? " < > |) are replaced with "_"
 */
export function sanitizePagePathForFilename(pagePath: string): string {
  const trimmed = pagePath.trim().replace(/^\/+|\/+$/g, '')
  if (!trimmed) {
    return 'index'
  }
  const sanitized = trimmed.replace(/[\\/:*?"<>|]/g, '_')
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
