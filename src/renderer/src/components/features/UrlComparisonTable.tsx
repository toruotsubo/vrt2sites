import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  FileJson,
  Filter,
  Globe2,
  Monitor,
  Search,
  Smartphone,
  XCircle
} from 'lucide-react'
import { t } from '@locales/index'
import { getRowId } from '@shared/pagesJson'
import type { AlignedUrlRow, DeviceComparisonResult, DeviceType } from '@shared/types'
import { isRowNeedsReview } from '@shared/vrtFilter'
import { cn } from '@renderer/lib/utils'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@renderer/components/ui/card'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { Skeleton } from '@renderer/components/ui/skeleton'

interface UrlComparisonTableProps {
  rows: AlignedUrlRow[]
  isLoading: boolean
  isBusy: boolean
  showNeedsReviewFilter: boolean
  canFetchFromEmpty: boolean
  onToggleRow: (rowId: string, checked: boolean) => void
  onToggleAll: (checked: boolean) => void
  onOpenDiff: (row: AlignedUrlRow, device: DeviceType) => void
  onFetchUrls: () => void
  onLoadPagesJson: () => void
}

function DeviceStatusIcons({
  device,
  result,
  disabled,
  onClickDiff
}: {
  device: DeviceType
  result: DeviceComparisonResult
  disabled: boolean
  onClickDiff: () => void
}) {
  const deviceLabel = device === 'pc' ? t('table.pcLabel') : t('table.spLabel')
  const isOk = result.status === 'ok'
  const isWarn = result.status === 'warn'
  const isNg = result.status === 'ng'
  const isErr = result.status === 'error'
  const isSkipped = result.status === 'skipped'

  if (isSkipped) {
    const skippedTitle = t('table.skippedTooltip', { device: deviceLabel })
    return (
      <div
        title={skippedTitle}
        aria-label={skippedTitle}
        className="inline-flex items-center gap-1 rounded-md border border-dashed bg-muted/30 px-1.5 py-1 text-muted-foreground/50"
      >
        {device === 'pc' ? (
          <Monitor className="mr-0.5 h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <Smartphone className="mr-0.5 h-3.5 w-3.5" aria-hidden="true" />
        )}
        <span className="px-1 text-xs">—</span>
      </div>
    )
  }

  const okTitle = isOk
    ? t('table.okTooltip', { device: deviceLabel, percent: result.diffPercent ?? 0 })
    : t('table.pendingTooltip', { device: deviceLabel })

  const warnTitle = isWarn
    ? t('table.warnTooltip', { device: deviceLabel, percent: result.diffPercent ?? 0 })
    : t('table.pendingTooltip', { device: deviceLabel })

  const ngTitle = isNg
    ? t('table.ngTooltip', { device: deviceLabel, percent: result.diffPercent ?? 0 })
    : isErr
      ? t('table.errorTooltip', { device: deviceLabel, error: result.error ?? '' })
      : t('table.pendingTooltip', { device: deviceLabel })

  return (
    <div className="inline-flex items-center gap-1 rounded-md border bg-muted/50 px-1.5 py-1">
      {device === 'pc' ? (
        <Monitor className="mr-0.5 h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
      ) : (
        <Smartphone className="mr-0.5 h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
      )}
      <span title={okTitle} aria-label={okTitle} className="inline-flex items-center">
        <CheckCircle2
          className={cn(
            'h-4 w-4 transition-colors',
            isOk ? 'text-success' : 'text-muted-foreground/35'
          )}
        />
      </span>
      {isWarn ? (
        <button
          type="button"
          disabled={disabled}
          title={warnTitle}
          aria-label={warnTitle}
          onClick={onClickDiff}
          className="inline-flex items-center rounded-sm transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:scale-100"
        >
          <AlertTriangle className="h-4 w-4 text-warning" />
        </button>
      ) : (
        <span title={warnTitle} aria-label={warnTitle} className="inline-flex items-center">
          <AlertTriangle className="h-4 w-4 text-muted-foreground/35" />
        </span>
      )}
      {isNg ? (
        <button
          type="button"
          disabled={disabled}
          title={ngTitle}
          aria-label={ngTitle}
          onClick={onClickDiff}
          className="inline-flex items-center rounded-sm transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:scale-100"
        >
          <XCircle className="h-4 w-4 text-destructive" />
        </button>
      ) : (
        <span title={ngTitle} aria-label={ngTitle} className="inline-flex items-center">
          <XCircle
            className={cn(
              'h-4 w-4 transition-colors',
              isErr ? 'text-destructive' : 'text-muted-foreground/35'
            )}
          />
        </span>
      )}
    </div>
  )
}

export function UrlComparisonTable({
  rows,
  isLoading,
  isBusy,
  showNeedsReviewFilter,
  canFetchFromEmpty,
  onToggleRow,
  onToggleAll,
  onOpenDiff,
  onFetchUrls,
  onLoadPagesJson
}: UrlComparisonTableProps) {
  const [needsReviewOnly, setNeedsReviewOnly] = useState(false)

  useEffect(() => {
    if (rows.length === 0 || isLoading || !showNeedsReviewFilter) {
      setNeedsReviewOnly(false)
    }
  }, [rows.length, isLoading, showNeedsReviewFilter])

  const matchedCount = rows.filter((r) => r.existsInBoth).length
  const selectedCount = rows.filter((r) => r.existsInBoth && r.checked).length
  const needsReviewCount = useMemo(() => rows.filter(isRowNeedsReview).length, [rows])
  const visibleRows = useMemo(
    () => (needsReviewOnly ? rows.filter(isRowNeedsReview) : rows),
    [rows, needsReviewOnly]
  )

  return (
    <Card className="flex flex-1 flex-col overflow-hidden">
      <CardHeader className="flex flex-col gap-4 border-b sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <CardTitle>{t('table.title')}</CardTitle>
          {rows.length > 0 && (
            <CardDescription>
              {t('table.summary', {
                total: rows.length,
                matched: matchedCount,
                selected: selectedCount
              })}
            </CardDescription>
          )}
        </div>
        {rows.length > 0 && (showNeedsReviewFilter || matchedCount > 0) && (
          <div className="flex flex-wrap items-center gap-2">
            {showNeedsReviewFilter && (
              <Button
                type="button"
                variant={needsReviewOnly ? 'default' : 'outline'}
                size="sm"
                aria-pressed={needsReviewOnly}
                onClick={() => setNeedsReviewOnly((prev) => !prev)}
              >
                <Filter className="h-3.5 w-3.5" />
                <span>{t('table.filterNeedsReview')}</span>
                <span
                  className={cn(
                    'rounded-full px-1.5 py-0.5 text-[11px] leading-none',
                    needsReviewOnly
                      ? 'bg-primary-foreground/20 text-primary-foreground'
                      : 'bg-muted text-muted-foreground'
                  )}
                >
                  {needsReviewCount}
                </span>
              </Button>
            )}
            {matchedCount > 0 && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isBusy}
                  onClick={() => onToggleAll(true)}
                >
                  {t('table.selectAll')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isBusy}
                  onClick={() => onToggleAll(false)}
                >
                  {t('table.deselectAll')}
                </Button>
              </>
            )}
          </div>
        )}
      </CardHeader>

      <CardContent className="flex-1 p-0">
        {isLoading ? (
          <div className="space-y-4 p-6">
            <div className="text-sm font-medium text-muted-foreground">{t('table.loadingTitle')}</div>
            {[1, 2, 3, 4, 5].map((idx) => (
              <div key={idx} className="grid grid-cols-12 items-center gap-4">
                <Skeleton className="col-span-3 h-8" />
                <Skeleton className="col-span-4 h-10" />
                <Skeleton className="col-span-5 h-10" />
              </div>
            ))}
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-4 px-6 py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <Globe2 className="h-6 w-6" />
            </div>
            <div className="max-w-md space-y-1">
              <h3 className="text-base font-semibold text-foreground">{t('table.emptyTitle')}</h3>
              <p className="text-sm text-muted-foreground">{t('table.emptyDescription')}</p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={!canFetchFromEmpty || isBusy}
                onClick={onFetchUrls}
              >
                <Search className="h-4 w-4" />
                {t('table.emptyCta')}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={isBusy}
                onClick={onLoadPagesJson}
              >
                <FileJson className="h-4 w-4" />
                {t('table.emptyJsonCta')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b bg-muted/50 text-left text-xs font-medium text-muted-foreground">
                  <th className="w-12 px-4 py-3 text-center">{t('table.colTarget')}</th>
                  <th className="w-56 whitespace-nowrap px-4 py-3">{t('table.colStatus')}</th>
                  <th className="px-4 py-3">{t('table.colSiteA')}</th>
                  <th className="px-4 py-3">{t('table.colSiteB')}</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {visibleRows.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-6 py-12 text-center">
                      <div className="flex flex-col items-center gap-3">
                        <p className="text-sm text-muted-foreground">
                          {t('table.filterNeedsReviewEmpty')}
                        </p>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setNeedsReviewOnly(false)}
                        >
                          {t('table.showAll')}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ) : (
                  visibleRows.map((row) => {
                  const rowId = getRowId(row)
                  const isSingleSide = !row.existsInBoth
                  const isJsonRow = row.source === 'json'
                  const actionCount = row.actions?.length ?? 0
                  return (
                    <tr
                      key={rowId}
                      className={cn(
                        'transition-colors hover:bg-accent/50',
                        isSingleSide && 'bg-destructive/5 text-destructive'
                      )}
                    >
                      <td className="px-4 py-3 text-center align-middle">
                        {row.existsInBoth ? (
                          <Checkbox
                            checked={row.checked}
                            disabled={isBusy}
                            aria-label={row.name ? `${row.path} (${row.name})` : row.path}
                            onCheckedChange={(checked) => onToggleRow(rowId, checked === true)}
                          />
                        ) : (
                          <span className="sr-only">{t('table.missingInSite')}</span>
                        )}
                      </td>

                      <td className="px-4 py-3 align-middle">
                        {row.existsInBoth ? (
                          <div className="flex items-center gap-2">
                            <DeviceStatusIcons
                              device="pc"
                              result={row.pc}
                              disabled={isBusy}
                              onClickDiff={() => onOpenDiff(row, 'pc')}
                            />
                            <DeviceStatusIcons
                              device="sp"
                              result={row.sp}
                              disabled={isBusy}
                              onClickDiff={() => onOpenDiff(row, 'sp')}
                            />
                          </div>
                        ) : (
                          <span className="text-xs font-medium text-destructive">
                            {t('table.missingInSite')}
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3 align-top">
                        {row.siteA ? (
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={cn(
                                  'break-all font-mono text-xs font-medium',
                                  isSingleSide ? 'text-destructive' : 'text-foreground'
                                )}
                              >
                                {row.siteA.path}
                              </span>
                              {isJsonRow && (
                                <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                                  {t('table.jsonSourceBadge')}
                                </Badge>
                              )}
                              {row.name && (
                                <Badge variant="outline" className="px-1.5 py-0 font-mono text-[10px]">
                                  {row.name}
                                </Badge>
                              )}
                              {actionCount > 0 && (
                                <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                                  {t('table.actionsCount', { count: actionCount })}
                                </Badge>
                              )}
                            </div>
                            <div
                              className={cn(
                                'text-xs',
                                isSingleSide ? 'text-destructive/80' : 'text-muted-foreground'
                              )}
                            >
                              {row.siteA.title ||
                                (isJsonRow ? t('table.jsonPendingTitle') : t('table.noTitle'))}
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-destructive/70">—</span>
                        )}
                      </td>

                      <td className="px-4 py-3 align-top">
                        {row.siteB ? (
                          <div className="space-y-1">
                            <div
                              className={cn(
                                'break-all font-mono text-xs font-medium',
                                isSingleSide ? 'text-destructive' : 'text-foreground'
                              )}
                            >
                              {row.siteB.path}
                            </div>
                            <div
                              className={cn(
                                'text-xs',
                                isSingleSide ? 'text-destructive/80' : 'text-muted-foreground'
                              )}
                            >
                              {row.siteB.title ||
                                (isJsonRow ? t('table.jsonPendingTitle') : t('table.noTitle'))}
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-destructive/70">—</span>
                        )}
                      </td>
                    </tr>
                  )
                })
                )}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
