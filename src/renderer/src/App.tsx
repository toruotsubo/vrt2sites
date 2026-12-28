import { useEffect, useMemo, useState } from 'react'
import { AlertCircle, CheckCircle2, X } from 'lucide-react'
import {
  resolveLocaleFromPreference,
  setLocale,
  t,
  type LanguagePreference,
  type LocaleCode
} from '@locales/index'
import { formatBrowserError } from '@shared/errorMapper'
import { buildJsonAlignedRows, getRowId } from '@shared/pagesJson'
import { applyExcludedDirectoriesToRows, parseExcludedDirectories } from '@shared/sanitize'
import {
  DEFAULT_VRT_SETTINGS,
  type AlignedUrlRow,
  type BrowserCheckResult,
  type DeviceType,
  type ProgressEvent,
  type SiteConfig,
  type VrtSettings
} from '@shared/types'
import { DiffModal } from '@renderer/components/features/DiffModal'
import { SidebarNav } from '@renderer/components/features/SidebarNav'
import { SiteConfigCard } from '@renderer/components/features/SiteConfigCard'
import { UrlComparisonTable } from '@renderer/components/features/UrlComparisonTable'

const LANGUAGE_STORAGE_KEY = 'vrt2sites.language'

function readSavedLanguagePreference(): LanguagePreference {
  try {
    const saved = window.localStorage.getItem(LANGUAGE_STORAGE_KEY)
    if (saved === 'auto' || saved === 'ja' || saved === 'en') {
      return saved
    }
  } catch {
    // Ignore storage access errors
  }
  return DEFAULT_VRT_SETTINGS.language
}

const EMPTY_SITE: SiteConfig = {
  url: '',
  useBasicAuth: false,
  username: '',
  password: ''
}

export function App() {
  const initialLanguage = useMemo(() => readSavedLanguagePreference(), [])
  const [activeLocale, setActiveLocale] = useState<LocaleCode>(() => {
    const resolved = resolveLocaleFromPreference(initialLanguage, navigator.language)
    setLocale(resolved)
    return resolved
  })
  const [siteA, setSiteA] = useState<SiteConfig>({ ...EMPTY_SITE })
  const [siteB, setSiteB] = useState<SiteConfig>({ ...EMPTY_SITE })
  const [outputDir, setOutputDir] = useState('')
  const [excludeDirsText, setExcludeDirsText] = useState('')
  const [settings, setSettings] = useState<VrtSettings>(() => ({
    ...DEFAULT_VRT_SETTINGS,
    language: initialLanguage
  }))
  const [rows, setRows] = useState<AlignedUrlRow[]>([])

  const [browserStatus, setBrowserStatus] = useState<BrowserCheckResult | null>(null)
  const [isCrawling, setIsCrawling] = useState(false)
  const [isRunningVrt, setIsRunningVrt] = useState(false)
  const [progress, setProgress] = useState<ProgressEvent | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [reportPath, setReportPath] = useState<string | null>(null)
  const [hasVrtResult, setHasVrtResult] = useState(false)

  const [diffModalState, setDiffModalState] = useState<{
    open: boolean
    row: AlignedUrlRow | null
    device: DeviceType
  }>({
    open: false,
    row: null,
    device: 'pc'
  })

  useEffect(() => {
    let cancelled = false
    try {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, settings.language)
    } catch {
      // Ignore storage access errors
    }

    const immediateLocale = resolveLocaleFromPreference(settings.language, navigator.language)
    setLocale(immediateLocale)
    setActiveLocale(immediateLocale)
    document.documentElement.lang = immediateLocale

    void window.vrt2sites
      .setLanguage(settings.language)
      .then((resolved) => {
        if (cancelled) return
        setLocale(resolved)
        setActiveLocale(resolved)
        document.documentElement.lang = resolved
      })
      .catch(() => undefined)

    return () => {
      cancelled = true
    }
  }, [settings.language])

  useEffect(() => {
    void window.vrt2sites
      .checkBrowser()
      .then((result) => {
        setBrowserStatus(result)
        if (result.available) {
          setStatusMessage(
            (prev) => prev ?? t('browser.detected', { browserName: result.browserName ?? '' })
          )
        } else {
          setErrorMessage((prev) => prev ?? t('browser.notFound'))
        }
      })
      .catch(() => {
        const message = t('browser.notFound')
        setBrowserStatus({ available: false, error: message })
        setErrorMessage((prev) => prev ?? message)
      })

    const unsubscribe = window.vrt2sites.onProgress((event) => {
      setProgress(event)
    })
    return unsubscribe
  }, [])

  const isBusy = isCrawling || isRunningVrt

  const parsedExcludeDirs = useMemo(
    () => parseExcludedDirectories(excludeDirsText),
    [excludeDirsText]
  )

  const checkedCount = useMemo(
    () => rows.filter((r) => r.existsInBoth && r.checked).length,
    [rows]
  )

  const canStartVrt =
    rows.length > 0 &&
    checkedCount > 0 &&
    outputDir.trim().length > 0 &&
    siteA.url.trim().length > 0 &&
    siteB.url.trim().length > 0
  const canFetchUrls =
    siteA.url.trim().length > 0 &&
    siteB.url.trim().length > 0 &&
    browserStatus?.available !== false

  const handleBrowseOutputDir = async () => {
    const selected = await window.vrt2sites.selectOutputDirectory()
    if (selected) {
      setOutputDir(selected)
    }
  }

  const handleFetchUrls = async () => {
    setErrorMessage(null)
    setStatusMessage(null)
    setWarnings([])
    setReportPath(null)
    setHasVrtResult(false)
    setProgress(null)
    setIsCrawling(true)

    try {
      const response = await window.vrt2sites.crawlSites({
        siteA,
        siteB,
        settings: {
          maxPages: settings.maxPages,
          maxDepth: settings.maxDepth,
          pageTimeoutMs: settings.pageTimeoutMs,
          ignoreHttpsErrors: settings.ignoreHttpsErrors
        },
        excludeDirs: parsedExcludeDirs
      })

      setRows((prev) => [...response.rows, ...prev.filter((r) => r.source === 'json')])
      setWarnings(response.warnings)
      if (response.cancelled) {
        setStatusMessage(t('progress.crawlCancelled'))
      } else {
        setStatusMessage(
          t('progress.crawlingDone', {
            siteA: response.siteACount,
            siteB: response.siteBCount
          })
        )
      }
    } catch (err) {
      const reason = formatBrowserError(err)
      setErrorMessage(t('errors.crawlFailed', { reason }))
    } finally {
      setIsCrawling(false)
      setProgress(null)
    }
  }

  const handleCancelCrawl = async () => {
    await window.vrt2sites.cancelCrawl()
  }

  const handleLoadPagesJson = async () => {
    setErrorMessage(null)
    setStatusMessage(null)
    try {
      const response = await window.vrt2sites.loadPagesJson()
      if (!response) {
        return
      }
      setRows((prev) => [
        ...prev,
        ...buildJsonAlignedRows(response.pages, siteA.url, siteB.url, prev)
      ])
      setReportPath(null)
      setStatusMessage(
        t('progress.jsonLoaded', {
          fileName: response.fileName,
          count: response.pages.length
        })
      )
    } catch (err) {
      const reason = formatBrowserError(err)
      setErrorMessage(t('errors.jsonLoadFailed', { reason }))
    }
  }

  const handleSaveSamplePagesJson = async () => {
    setErrorMessage(null)
    try {
      const savedPath = await window.vrt2sites.saveSamplePagesJson()
      if (savedPath) {
        setStatusMessage(t('progress.sampleJsonSaved', { filePath: savedPath }))
      }
    } catch (err) {
      const reason = formatBrowserError(err)
      setErrorMessage(t('errors.sampleJsonSaveFailed', { reason }))
    }
  }

  const handleStartVrt = async () => {
    if (!outputDir.trim()) {
      setErrorMessage(t('errors.missingOutputDir'))
      return
    }
    if (checkedCount === 0) {
      setErrorMessage(t('errors.noCheckedUrls'))
      return
    }

    setErrorMessage(null)
    setStatusMessage(null)
    setProgress(null)
    setHasVrtResult(false)
    setDiffModalState((prev) => ({ ...prev, open: false }))
    setIsRunningVrt(true)

    try {
      const response = await window.vrt2sites.runVrt({
        siteA,
        siteB,
        rows,
        outputDir: outputDir.trim(),
        settings,
        excludeDirs: parsedExcludeDirs
      })

      setRows(response.rows)
      setReportPath(response.reportPath)
      setHasVrtResult(true)

      if (response.cancelled) {
        setStatusMessage(t('progress.vrtCancelled'))
      } else {
        setStatusMessage(
          t('progress.vrtDone', {
            pcOk: response.summary.pcOk,
            pcWarn: response.summary.pcWarn,
            pcNg: response.summary.pcNg,
            spOk: response.summary.spOk,
            spWarn: response.summary.spWarn,
            spNg: response.summary.spNg
          })
        )
      }
    } catch (err) {
      const reason = formatBrowserError(err)
      setErrorMessage(t('errors.vrtFailed', { reason }))
    } finally {
      setIsRunningVrt(false)
      setProgress(null)
    }
  }

  const handleCancelVrt = async () => {
    await window.vrt2sites.cancelVrt()
  }

  const handleApplyExcludeDirs = () => {
    if (parsedExcludeDirs.length === 0) {
      return
    }
    const { rows: nextRows, excludedCount } = applyExcludedDirectoriesToRows(
      rows,
      parsedExcludeDirs
    )
    setRows(nextRows)
    setErrorMessage(null)
    setStatusMessage(
      excludedCount > 0
        ? t('progress.excludeDirsApplied', { count: excludedCount })
        : t('progress.excludeDirsNoMatch')
    )
  }

  // Clear resets URLs, Basic Auth, excluded directories, fetched list, and VRT results while preserving outputDir and settings
  const handleClear = () => {
    setSiteA({ ...EMPTY_SITE })
    setSiteB({ ...EMPTY_SITE })
    setExcludeDirsText('')
    setRows([])
    setStatusMessage(null)
    setErrorMessage(null)
    setWarnings([])
    setReportPath(null)
    setHasVrtResult(false)
    setProgress(null)
  }

  const handleToggleRow = (targetRowId: string, checked: boolean) => {
    setRows((prev) =>
      prev.map((row) => (getRowId(row) === targetRowId ? { ...row, checked } : row))
    )
  }

  const handleToggleAll = (checked: boolean) => {
    setRows((prev) =>
      prev.map((row) => (row.existsInBoth ? { ...row, checked } : row))
    )
  }

  const handleOpenDiff = (row: AlignedUrlRow, device: DeviceType) => {
    if (isBusy) return
    setDiffModalState({ open: true, row, device })
  }

  return (
    <div className="min-h-screen bg-background p-6 text-foreground" data-locale={activeLocale}>
      <div className="mx-auto flex max-w-7xl flex-col gap-6 md:flex-row">
        <SidebarNav
          browserStatus={browserStatus}
          outputDir={outputDir}
          excludeDirsText={excludeDirsText}
          hasValidExcludeDirs={parsedExcludeDirs.length > 0}
          settings={settings}
          isCrawling={isCrawling}
          isRunningVrt={isRunningVrt}
          canFetchUrls={canFetchUrls}
          canStartVrt={canStartVrt}
          hasRows={rows.length > 0}
          progress={progress}
          reportPath={reportPath}
          onOutputDirChange={setOutputDir}
          onExcludeDirsTextChange={setExcludeDirsText}
          onApplyExcludeDirs={handleApplyExcludeDirs}
          onBrowseOutputDir={handleBrowseOutputDir}
          onSettingsChange={setSettings}
          onFetchUrls={handleFetchUrls}
          onCancelCrawl={handleCancelCrawl}
          onLoadPagesJson={handleLoadPagesJson}
          onDownloadSampleJson={handleSaveSamplePagesJson}
          onStartVrt={handleStartVrt}
          onCancelVrt={handleCancelVrt}
          onClear={handleClear}
          onOpenReport={() => {
            if (reportPath) void window.vrt2sites.openExternalPath(reportPath)
          }}
          onOpenOutputDir={() => {
            if (outputDir.trim()) void window.vrt2sites.openExternalPath(outputDir.trim())
          }}
        />

        <main className="flex min-w-0 flex-1 flex-col gap-6">
          {errorMessage && (
            <div
              role="alert"
              className="flex items-start justify-between gap-4 rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{errorMessage}</span>
              </div>
              <button
                type="button"
                className="rounded p-0.5 hover:bg-destructive/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => setErrorMessage(null)}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {statusMessage && (
            <div className="flex items-start justify-between gap-4 rounded-xl border border-success/40 bg-success/10 p-4 text-sm text-success">
              <div className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{statusMessage}</span>
              </div>
              <button
                type="button"
                className="rounded p-0.5 hover:bg-success/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => setStatusMessage(null)}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {warnings.length > 0 && (
            <div className="space-y-1 rounded-xl border bg-muted p-4 text-xs text-muted-foreground">
              {warnings.slice(0, 5).map((warn, idx) => (
                <div key={idx}>{warn}</div>
              ))}
            </div>
          )}

          <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <SiteConfigCard
              idPrefix="siteA"
              title={t('site.siteATitle')}
              urlPlaceholder={t('site.urlPlaceholderA')}
              value={siteA}
              disabled={isBusy}
              onChange={setSiteA}
            />
            <SiteConfigCard
              idPrefix="siteB"
              title={t('site.siteBTitle')}
              urlPlaceholder={t('site.urlPlaceholderB')}
              value={siteB}
              disabled={isBusy}
              onChange={setSiteB}
            />
          </section>

          <UrlComparisonTable
            rows={rows}
            isLoading={isCrawling}
            isBusy={isBusy}
            showNeedsReviewFilter={hasVrtResult && !isBusy}
            canFetchFromEmpty={canFetchUrls}
            onToggleRow={handleToggleRow}
            onToggleAll={handleToggleAll}
            onOpenDiff={handleOpenDiff}
            onFetchUrls={handleFetchUrls}
            onLoadPagesJson={handleLoadPagesJson}
          />
        </main>
      </div>

      <DiffModal
        open={diffModalState.open}
        outputDir={outputDir.trim()}
        row={diffModalState.row}
        device={diffModalState.device}
        onOpenChange={(open) => setDiffModalState((prev) => ({ ...prev, open }))}
      />
    </div>
  )
}
