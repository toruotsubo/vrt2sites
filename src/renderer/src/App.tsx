import { useEffect, useMemo, useState } from 'react'
import { AlertCircle, CheckCircle2, X } from 'lucide-react'
import { t } from '@locales/index'
import { formatBrowserError } from '@shared/errorMapper'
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

const EMPTY_SITE: SiteConfig = {
  url: '',
  useBasicAuth: false,
  username: '',
  password: ''
}

export function App() {
  const [siteA, setSiteA] = useState<SiteConfig>({ ...EMPTY_SITE })
  const [siteB, setSiteB] = useState<SiteConfig>({ ...EMPTY_SITE })
  const [outputDir, setOutputDir] = useState('')
  const [settings, setSettings] = useState<VrtSettings>({ ...DEFAULT_VRT_SETTINGS })
  const [rows, setRows] = useState<AlignedUrlRow[]>([])

  const [browserStatus, setBrowserStatus] = useState<BrowserCheckResult | null>(null)
  const [isCrawling, setIsCrawling] = useState(false)
  const [isRunningVrt, setIsRunningVrt] = useState(false)
  const [progress, setProgress] = useState<ProgressEvent | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [reportPath, setReportPath] = useState<string | null>(null)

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
    void window.vrt2sites.checkBrowser().then(setBrowserStatus).catch(() => {
      setBrowserStatus({ available: false, error: t('browser.notFound') })
    })

    const unsubscribe = window.vrt2sites.onProgress((event) => {
      setProgress(event)
    })
    return unsubscribe
  }, [])

  const isBusy = isCrawling || isRunningVrt

  const checkedCount = useMemo(
    () => rows.filter((r) => r.existsInBoth && r.checked).length,
    [rows]
  )

  const canStartVrt = rows.length > 0 && checkedCount > 0 && outputDir.trim().length > 0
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
    setProgress(null)
    setIsCrawling(true)

    try {
      const response = await window.vrt2sites.crawlSites({
        siteA,
        siteB,
        settings: {
          maxPages: settings.maxPages,
          maxDepth: settings.maxDepth,
          pageTimeoutMs: settings.pageTimeoutMs
        }
      })

      setRows(response.rows)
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
    setIsRunningVrt(true)

    try {
      const response = await window.vrt2sites.runVrt({
        siteA,
        siteB,
        rows,
        outputDir: outputDir.trim(),
        settings
      })

      setRows(response.rows)
      setReportPath(response.reportPath)

      if (response.cancelled) {
        setStatusMessage(t('progress.vrtCancelled'))
      } else {
        setStatusMessage(
          t('progress.vrtDone', {
            pcOk: response.summary.pcOk,
            pcNg: response.summary.pcNg,
            spOk: response.summary.spOk,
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

  // Clear resets URLs, Basic Auth, fetched list, and VRT results while preserving outputDir and settings
  const handleClear = () => {
    setSiteA({ ...EMPTY_SITE })
    setSiteB({ ...EMPTY_SITE })
    setRows([])
    setStatusMessage(null)
    setErrorMessage(null)
    setWarnings([])
    setReportPath(null)
    setProgress(null)
  }

  const handleToggleRow = (targetPath: string, checked: boolean) => {
    setRows((prev) =>
      prev.map((row) => (row.path === targetPath ? { ...row, checked } : row))
    )
  }

  const handleToggleAll = (checked: boolean) => {
    setRows((prev) =>
      prev.map((row) => (row.existsInBoth ? { ...row, checked } : row))
    )
  }

  const handleOpenDiff = (row: AlignedUrlRow, device: DeviceType) => {
    setDiffModalState({ open: true, row, device })
  }

  return (
    <div className="min-h-screen bg-background p-6 text-foreground">
      <div className="mx-auto flex max-w-7xl flex-col gap-6 md:flex-row">
        <SidebarNav
          browserStatus={browserStatus}
          outputDir={outputDir}
          settings={settings}
          isCrawling={isCrawling}
          isRunningVrt={isRunningVrt}
          canFetchUrls={canFetchUrls}
          canStartVrt={canStartVrt}
          hasRows={rows.length > 0}
          progress={progress}
          reportPath={reportPath}
          onOutputDirChange={setOutputDir}
          onBrowseOutputDir={handleBrowseOutputDir}
          onSettingsChange={setSettings}
          onFetchUrls={handleFetchUrls}
          onCancelCrawl={handleCancelCrawl}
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
            canFetchFromEmpty={canFetchUrls}
            onToggleRow={handleToggleRow}
            onToggleAll={handleToggleAll}
            onOpenDiff={handleOpenDiff}
            onFetchUrls={handleFetchUrls}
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
