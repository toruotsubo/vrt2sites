import ja from './ja.json'

export type LocaleCode = 'ja'
export type LocaleMessages = typeof ja

const locales: Record<LocaleCode, LocaleMessages> = {
  ja
}

let currentLocale: LocaleCode = 'ja'

export function setLocale(locale: LocaleCode): void {
  if (locales[locale]) {
    currentLocale = locale
  }
}

export function getLocale(): LocaleCode {
  return currentLocale
}

export function getMessages(locale: LocaleCode = currentLocale): LocaleMessages {
  return locales[locale]
}

/**
 * Resolves a dot-separated key from the active locale JSON and interpolates {param} placeholders.
 */
export function t(key: string, params?: Record<string, string | number>): string {
  const parts = key.split('.')
  let value: unknown = locales[currentLocale]
  for (const part of parts) {
    if (value && typeof value === 'object' && part in (value as Record<string, unknown>)) {
      value = (value as Record<string, unknown>)[part]
    } else {
      return key
    }
  }

  if (typeof value !== 'string') {
    return key
  }

  if (!params) {
    return value
  }

  return value.replace(/\{(\w+)\}/g, (_, token: string) =>
    token in params ? String(params[token]) : `{${token}}`
  )
}
