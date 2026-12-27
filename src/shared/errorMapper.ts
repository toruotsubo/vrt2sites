import { t } from '../locales'

const NET_ERROR_PATTERNS: Array<{ pattern: RegExp; key: string }> = [
  { pattern: /ERR_NAME_NOT_RESOLVED/i, key: 'errors.net.nameNotResolved' },
  { pattern: /ERR_INVALID_AUTH_CREDENTIALS/i, key: 'errors.net.invalidAuthCredentials' },
  { pattern: /ERR_CONNECTION_REFUSED/i, key: 'errors.net.connectionRefused' },
  { pattern: /ERR_CONNECTION_TIMED_OUT/i, key: 'errors.net.timedOut' },
  { pattern: /Timeout\s+\d+ms\s+exceeded/i, key: 'errors.net.timedOut' },
  { pattern: /ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED/i, key: 'errors.net.connectionReset' },
  { pattern: /ERR_EMPTY_RESPONSE/i, key: 'errors.net.emptyResponse' },
  {
    pattern: /ERR_ADDRESS_UNREACHABLE|ERR_INTERNET_DISCONNECTED/i,
    key: 'errors.net.networkUnreachable'
  },
  {
    pattern: /ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED/i,
    key: 'errors.net.proxyFailed'
  },
  { pattern: /ERR_TOO_MANY_REDIRECTS/i, key: 'errors.net.tooManyRedirects' },
  {
    pattern:
      /is interrupted by another navigation|Execution context was destroyed, most likely because of a navigation/i,
    key: 'errors.net.navigationInterrupted'
  },
  { pattern: /ERR_ABORTED/i, key: 'errors.net.aborted' },
  { pattern: /ERR_UNSAFE_PORT/i, key: 'errors.net.unsafePort' },
  { pattern: /ERR_INVALID_URL/i, key: 'errors.net.invalidUrl' },
  { pattern: /ERR_SSL_PROTOCOL_ERROR/i, key: 'errors.net.sslProtocolError' },
  { pattern: /ERR_SSL_VERSION_OR_CIPHER_MISMATCH/i, key: 'errors.net.sslVersionMismatch' },
  { pattern: /ERR_CERT_[A-Z_]+/i, key: 'errors.net.certError' }
]

/**
 * Strips Electron IPC wrapper prefixes ("Error invoking remote method 'vrt:...': Error: ")
 * and Playwright multi-line "Call log:" diagnostics from raw error messages.
 */
export function stripRawErrorNoise(raw: string): string {
  const withoutIpc = raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')

  const firstLine = withoutIpc.split(/\r?\n/)[0]?.trim() ?? ''
  return firstLine.replace(/^page\.goto:\s*/i, '').trim()
}

/**
 * Translates raw Playwright/Chromium network & navigation errors into user-friendly localized messages.
 */
export function formatBrowserError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '')
  for (const entry of NET_ERROR_PATTERNS) {
    if (entry.pattern.test(raw)) {
      return t(entry.key)
    }
  }

  const cleaned = stripRawErrorNoise(raw)
  return cleaned || t('errors.unknownError')
}

/**
 * Returns a user-friendly localized error message for HTTP 4xx/5xx responses.
 */
export function formatHttpStatusError(siteLabel: string, url: string, status: number): string {
  if (status === 401) {
    return t('errors.authFailed', { siteLabel, url })
  }
  if (status === 403) {
    return t('errors.forbidden', { siteLabel, url })
  }
  if (status === 404) {
    return t('errors.notFound', { siteLabel, url })
  }
  if (status === 407) {
    return t('errors.proxyAuthRequired', { siteLabel, url })
  }
  if (status >= 500) {
    return t('errors.serverError', { siteLabel, url, status })
  }
  return t('errors.httpError', { siteLabel, url, status })
}
