import en from './en.json'
import ja from './ja.json'

export type LocaleCode = 'ja' | 'en'
export type LanguagePreference = 'auto' | LocaleCode
export type LocaleMessages = typeof ja

const locales: Record<LocaleCode, LocaleMessages> = {
  ja,
  en
}

let currentLocale: LocaleCode = 'ja'

/**
 * Resolves a user language preference ('auto' | 'ja' | 'en') to a concrete LocaleCode.
 * In 'auto' mode, Japanese OS locales (e.g. 'ja', 'ja-JP') map to 'ja' and all others map to 'en'.
 */
export function resolveLocaleFromPreference(
  preference: LanguagePreference,
  systemLocale?: string
): LocaleCode {
  if (preference === 'ja' || preference === 'en') {
    return preference
  }
  const normalized = (systemLocale ?? '').trim().toLowerCase()
  if (normalized === 'ja' || normalized.startsWith('ja-') || normalized.startsWith('ja_')) {
    return 'ja'
  }
  return 'en'
}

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
