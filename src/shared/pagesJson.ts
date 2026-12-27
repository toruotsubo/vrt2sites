import { t } from '../locales'
import { extractBaseDirectory, isWithinBaseDirectory, parseSiteUrl } from './sanitize'
import type { AlignedUrlRow, DeviceType, PageAction, PageDefinition } from './types'

const VALID_DEVICES = new Set<DeviceType>(['pc', 'sp'])
const VALID_WAIT_STATES = new Set(['attached', 'detached', 'visible', 'hidden'])
const MAX_WAIT_MS = 60000
const MIN_SELECTOR_TIMEOUT_MS = 100
const MAX_SELECTOR_TIMEOUT_MS = 120000
export const MAX_PAGES_JSON_BYTES = 5 * 1024 * 1024
export const MAX_JSON_PAGES = 2000
export const MAX_ACTIONS_PER_PAGE = 50

export const SAMPLE_PAGES_JSON = `{
  "pages": [
    {
      "path": "/",
      "name": "top_pc_megamenu",
      "devices": ["pc"],
      "actions": [
        { "type": "hover", "selector": ".global-nav > li:first-child" },
        { "type": "wait", "ms": 300 }
      ]
    },
    {
      "path": "/",
      "name": "top_sp_menu_open",
      "devices": ["sp"],
      "actions": [
        { "type": "click", "selector": ".hamburger-button" },
        { "type": "waitForSelector", "selector": ".drawer-menu.is-open" },
        { "type": "wait", "ms": 300 }
      ]
    },
    {
      "path": "/contact",
      "name": "contact_filled",
      "devices": ["pc", "sp"],
      "actions": [
        { "type": "fill", "selector": "input[name=\\"email\\"]", "value": "test@example.com" },
        { "type": "selectOption", "selector": "select[name=\\"category\\"]", "value": "support" },
        { "type": "scrollTo", "selector": "button[type=\\"submit\\"]" }
      ]
    }
  ]
}
`

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeRelativePagePath(rawPath: string, entryIndex: number): string {
  const trimmed = rawPath.trim()
  if (!trimmed) {
    throw new Error(t('errors.json.pathEmpty', { index: entryIndex }))
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) || trimmed.startsWith('//')) {
    throw new Error(t('errors.json.pathMustBeRelative', { index: entryIndex }))
  }

  const hashIndex = trimmed.indexOf('#')
  const withoutHash = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed
  if (!withoutHash) {
    return '/'
  }
  return withoutHash.startsWith('/') ? withoutHash : `/${withoutHash}`
}

function validateNonEmptyString(value: unknown, fieldPath: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(t('errors.json.nonEmptyString', { field: fieldPath }))
  }
  return value.trim()
}

function validateAction(raw: unknown, entryIndex: number, actionIndex: number): PageAction {
  const prefix = `pages[${entryIndex}].actions[${actionIndex}]`
  if (!isPlainObject(raw)) {
    throw new Error(t('errors.json.actionNotObject', { prefix }))
  }

  const type = raw.type
  if (typeof type !== 'string') {
    throw new Error(t('errors.json.actionTypeRequired', { prefix }))
  }

  switch (type) {
    case 'click': {
      const selector = validateNonEmptyString(raw.selector, `${prefix}.selector`)
      return { type: 'click', selector }
    }
    case 'hover': {
      const selector = validateNonEmptyString(raw.selector, `${prefix}.selector`)
      return { type: 'hover', selector }
    }
    case 'fill': {
      const selector = validateNonEmptyString(raw.selector, `${prefix}.selector`)
      if (typeof raw.value !== 'string') {
        throw new Error(t('errors.json.fillValueNotString', { prefix }))
      }
      return { type: 'fill', selector, value: raw.value }
    }
    case 'selectOption': {
      const selector = validateNonEmptyString(raw.selector, `${prefix}.selector`)
      if (typeof raw.value === 'string') {
        return { type: 'selectOption', selector, value: raw.value }
      }
      if (Array.isArray(raw.value) && raw.value.every((v) => typeof v === 'string')) {
        return { type: 'selectOption', selector, value: raw.value }
      }
      throw new Error(t('errors.json.selectValueInvalid', { prefix }))
    }
    case 'press': {
      const key = validateNonEmptyString(raw.key, `${prefix}.key`)
      let selector: string | undefined
      if (raw.selector !== undefined) {
        selector = validateNonEmptyString(raw.selector, `${prefix}.selector`)
      }
      return selector ? { type: 'press', key, selector } : { type: 'press', key }
    }
    case 'wait': {
      if (
        typeof raw.ms !== 'number' ||
        !Number.isFinite(raw.ms) ||
        raw.ms < 0 ||
        raw.ms > MAX_WAIT_MS
      ) {
        throw new Error(t('errors.json.waitMsInvalid', { prefix, max: MAX_WAIT_MS }))
      }
      return { type: 'wait', ms: Math.round(raw.ms) }
    }
    case 'waitForSelector': {
      const selector = validateNonEmptyString(raw.selector, `${prefix}.selector`)
      let state: 'attached' | 'detached' | 'visible' | 'hidden' | undefined
      if (raw.state !== undefined) {
        if (typeof raw.state !== 'string' || !VALID_WAIT_STATES.has(raw.state)) {
          throw new Error(t('errors.json.waitStateInvalid', { prefix }))
        }
        state = raw.state as 'attached' | 'detached' | 'visible' | 'hidden'
      }
      let timeoutMs: number | undefined
      if (raw.timeoutMs !== undefined) {
        if (
          typeof raw.timeoutMs !== 'number' ||
          !Number.isFinite(raw.timeoutMs) ||
          raw.timeoutMs < MIN_SELECTOR_TIMEOUT_MS ||
          raw.timeoutMs > MAX_SELECTOR_TIMEOUT_MS
        ) {
          throw new Error(
            t('errors.json.timeoutInvalid', {
              prefix,
              min: MIN_SELECTOR_TIMEOUT_MS,
              max: MAX_SELECTOR_TIMEOUT_MS
            })
          )
        }
        timeoutMs = Math.round(raw.timeoutMs)
      }
      return {
        type: 'waitForSelector',
        selector,
        ...(state ? { state } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {})
      }
    }
    case 'scrollTo': {
      let selector: string | undefined
      if (raw.selector !== undefined) {
        selector = validateNonEmptyString(raw.selector, `${prefix}.selector`)
      }
      let y: number | undefined
      if (raw.y !== undefined) {
        if (typeof raw.y !== 'number' || !Number.isFinite(raw.y) || raw.y < 0) {
          throw new Error(t('errors.json.scrollYInvalid', { prefix }))
        }
        y = Math.round(raw.y)
      }
      if (!selector && y === undefined) {
        throw new Error(t('errors.json.scrollTargetRequired', { prefix }))
      }
      return {
        type: 'scrollTo',
        ...(selector ? { selector } : {}),
        ...(y !== undefined ? { y } : {})
      }
    }
    default:
      throw new Error(t('errors.json.actionTypeUnsupported', { prefix, type }))
  }
}

/**
 * Parses and validates a user-provided pages JSON file.
 * Supports `{ "pages": [...] }` as well as a top-level array `[...]`.
 */
export function parsePagesJson(rawText: string): PageDefinition[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new Error(t('errors.json.syntaxError', { detail }))
  }

  let rawPages: unknown
  if (Array.isArray(parsed)) {
    rawPages = parsed
  } else if (isPlainObject(parsed) && Array.isArray(parsed.pages)) {
    rawPages = parsed.pages
  } else {
    throw new Error(t('errors.json.invalidRoot'))
  }

  if (!Array.isArray(rawPages) || rawPages.length === 0) {
    throw new Error(t('errors.json.emptyPages'))
  }
  if (rawPages.length > MAX_JSON_PAGES) {
    throw new Error(t('errors.json.tooManyPages', { max: MAX_JSON_PAGES }))
  }

  return rawPages.map((entry, idx) => {
    if (!isPlainObject(entry)) {
      throw new Error(t('errors.json.entryNotObject', { index: idx }))
    }
    if (typeof entry.path !== 'string') {
      throw new Error(t('errors.json.pathNotString', { index: idx }))
    }
    const normalizedPath = normalizeRelativePagePath(entry.path, idx)

    let name: string | undefined
    if (entry.name !== undefined) {
      name = validateNonEmptyString(entry.name, `pages[${idx}].name`)
    }

    let devices: DeviceType[] = ['pc', 'sp']
    if (entry.devices !== undefined) {
      if (!Array.isArray(entry.devices) || entry.devices.length === 0) {
        throw new Error(t('errors.json.devicesInvalid', { index: idx }))
      }
      const uniqueDevices: DeviceType[] = []
      for (const dev of entry.devices) {
        if (typeof dev !== 'string' || !VALID_DEVICES.has(dev as DeviceType)) {
          throw new Error(t('errors.json.devicesUnknown', { index: idx }))
        }
        if (!uniqueDevices.includes(dev as DeviceType)) {
          uniqueDevices.push(dev as DeviceType)
        }
      }
      devices = uniqueDevices
    }

    let actions: PageAction[] = []
    if (entry.actions !== undefined) {
      if (!Array.isArray(entry.actions)) {
        throw new Error(t('errors.json.actionsNotArray', { index: idx }))
      }
      if (entry.actions.length > MAX_ACTIONS_PER_PAGE) {
        throw new Error(
          t('errors.json.tooManyActions', { index: idx, max: MAX_ACTIONS_PER_PAGE })
        )
      }
      actions = entry.actions.map((action, actionIdx) => validateAction(action, idx, actionIdx))
    }

    return {
      path: normalizedPath,
      ...(name ? { name } : {}),
      devices,
      ...(actions.length > 0 ? { actions } : {})
    }
  })
}

/**
 * Resolves a relative page path (e.g. "/about?tab=1") against a site base URL,
 * respecting any virtual root subdirectory in the base URL.
 */
export function resolveRelativeSiteUrl(baseSiteUrl: string, relativePath: string): string {
  const baseUrl = parseSiteUrl(baseSiteUrl)
  const baseDir = extractBaseDirectory(baseUrl)
  const trimmedPath = relativePath.trim()
  const normalizedRel = trimmedPath.startsWith('/') ? trimmedPath : `/${trimmedPath}`

  const queryIndex = normalizedRel.indexOf('?')
  const pathnamePart = queryIndex >= 0 ? normalizedRel.slice(0, queryIndex) : normalizedRel
  const searchPart = queryIndex >= 0 ? normalizedRel.slice(queryIndex) : ''

  const combinedPathname =
    baseDir === '/'
      ? pathnamePart
      : `${baseDir.slice(0, -1)}${pathnamePart === '/' ? '/' : pathnamePart}`

  const resolved = new URL(baseUrl.origin)
  resolved.pathname = combinedPathname
  resolved.search = searchPart
  resolved.hash = ''
  if (!isWithinBaseDirectory(resolved.pathname, baseDir)) {
    throw new Error(t('errors.json.pathOutsideBaseDir', { path: relativePath }))
  }
  return resolved.toString()
}

export function getRowId(row: AlignedUrlRow): string {
  return row.id ?? row.path
}

export function getRowDevices(row: AlignedUrlRow): DeviceType[] {
  if (row.devices && row.devices.length > 0) {
    return row.devices
  }
  return ['pc', 'sp']
}

export function getRowDisplayPath(row: AlignedUrlRow): string {
  return row.name ? `${row.path} (${row.name})` : row.path
}

function tryResolveUrl(baseUrl: string, relativePath: string): string {
  if (!baseUrl.trim()) return ''
  try {
    return resolveRelativeSiteUrl(baseUrl, relativePath)
  } catch {
    return ''
  }
}

/**
 * Converts parsed PageDefinition entries into AlignedUrlRow items ready to append to the table.
 */
export function buildJsonAlignedRows(
  pages: PageDefinition[],
  siteAUrl: string,
  siteBUrl: string,
  existingRows: AlignedUrlRow[]
): AlignedUrlRow[] {
  const usedIds = new Set(existingRows.map(getRowId))

  return pages.map((page) => {
    const baseId = `json:${page.name ?? page.path}`
    let uniqueId = baseId
    let suffix = 2
    while (usedIds.has(uniqueId)) {
      uniqueId = `${baseId}#${suffix}`
      suffix += 1
    }
    usedIds.add(uniqueId)

    const devices = page.devices && page.devices.length > 0 ? page.devices : (['pc', 'sp'] as DeviceType[])
    const fullUrlA = tryResolveUrl(siteAUrl, page.path)
    const fullUrlB = tryResolveUrl(siteBUrl, page.path)

    return {
      id: uniqueId,
      path: page.path,
      ...(page.name ? { name: page.name } : {}),
      source: 'json',
      devices,
      ...(page.actions && page.actions.length > 0 ? { actions: page.actions } : {}),
      siteA: {
        path: page.path,
        fullUrl: fullUrlA,
        title: '',
        status: 0
      },
      siteB: {
        path: page.path,
        fullUrl: fullUrlB,
        title: '',
        status: 0
      },
      existsInBoth: true,
      checked: true,
      pc: { status: devices.includes('pc') ? 'pending' : 'skipped' },
      sp: { status: devices.includes('sp') ? 'pending' : 'skipped' }
    }
  })
}
