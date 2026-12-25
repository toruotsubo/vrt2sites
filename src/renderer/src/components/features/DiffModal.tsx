import { useEffect, useState } from 'react'
import { t } from '@locales/index'
import { getRowDisplayPath } from '@shared/pagesJson'
import type { AlignedUrlRow, DeviceType } from '@shared/types'
import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import { Skeleton } from '@renderer/components/ui/skeleton'

interface DiffModalProps {
  open: boolean
  outputDir: string
  row: AlignedUrlRow | null
  device: DeviceType
  onOpenChange: (open: boolean) => void
}

type ViewTab = 'diff' | 'siteA' | 'siteB' | 'sideBySide'

interface LoadedImages {
  diff: string | null
  siteA: string | null
  siteB: string | null
}

export function DiffModal({ open, outputDir, row, device, onOpenChange }: DiffModalProps) {
  const [activeTab, setActiveTab] = useState<ViewTab>('diff')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [images, setImages] = useState<LoadedImages>({ diff: null, siteA: null, siteB: null })

  const result = row ? row[device] : null
  const deviceLabel = device === 'pc' ? t('table.pcLabel') : t('table.spLabel')

  useEffect(() => {
    if (!open || !row || !result || !outputDir) {
      return
    }

    let cancelled = false
    setActiveTab('diff')
    setLoading(true)
    setError(null)
    setImages({ diff: null, siteA: null, siteB: null })

    const loadAll = async () => {
      try {
        const [diff, siteA, siteB] = await Promise.all([
          result.diffImageRelPath
            ? window.vrt2sites.readOutputImage(outputDir, result.diffImageRelPath)
            : Promise.resolve(null),
          result.siteAScreenshotRelPath
            ? window.vrt2sites.readOutputImage(outputDir, result.siteAScreenshotRelPath)
            : Promise.resolve(null),
          result.siteBScreenshotRelPath
            ? window.vrt2sites.readOutputImage(outputDir, result.siteBScreenshotRelPath)
            : Promise.resolve(null)
        ])
        if (!cancelled) {
          setImages({ diff, siteA, siteB })
        }
      } catch {
        if (!cancelled) {
          setError(t('modal.loadError'))
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }

    void loadAll()
    return () => {
      cancelled = true
    }
  }, [open, row, device, outputDir, result])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>
            {t('modal.title', {
              path: row ? getRowDisplayPath(row) : '',
              device: deviceLabel
            })}
          </DialogTitle>
          {result && result.diffPixels !== undefined && result.totalPixels !== undefined && (
            <DialogDescription>
              {t('modal.diffInfo', {
                diffPixels: result.diffPixels.toLocaleString(),
                totalPixels: result.totalPixels.toLocaleString(),
                diffPercent: result.diffPercent ?? 0
              })}
            </DialogDescription>
          )}
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2 border-b pb-3">
          {(
            [
              ['diff', t('modal.tabDiff')],
              ['siteA', t('modal.tabSiteA')],
              ['siteB', t('modal.tabSiteB')],
              ['sideBySide', t('modal.tabSideBySide')]
            ] as Array<[ViewTab, string]>
          ).map(([tabKey, label]) => (
            <Button
              key={tabKey}
              type="button"
              size="sm"
              variant={activeTab === tabKey ? 'secondary' : 'ghost'}
              onClick={() => setActiveTab(tabKey)}
            >
              {label}
            </Button>
          ))}
        </div>

        <div className="flex-1 overflow-auto rounded-lg bg-muted p-4">
          {loading ? (
            <div className="space-y-4">
              <div className="text-sm text-muted-foreground">{t('modal.loadingImage')}</div>
              <Skeleton className="h-96 w-full" />
            </div>
          ) : error ? (
            <div className="py-12 text-center text-sm text-destructive">{error}</div>
          ) : activeTab === 'sideBySide' ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {images.siteA && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-muted-foreground">
                    {t('modal.tabSiteA')}
                  </div>
                  <img src={images.siteA} alt={t('modal.tabSiteA')} className="w-full rounded border bg-card shadow-sm" />
                </div>
              )}
              {images.diff && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-muted-foreground">
                    {t('modal.tabDiff')}
                  </div>
                  <img src={images.diff} alt={t('modal.tabDiff')} className="w-full rounded border bg-card shadow-sm" />
                </div>
              )}
              {images.siteB && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-muted-foreground">
                    {t('modal.tabSiteB')}
                  </div>
                  <img src={images.siteB} alt={t('modal.tabSiteB')} className="w-full rounded border bg-card shadow-sm" />
                </div>
              )}
            </div>
          ) : (
            <div className="flex justify-center">
              {activeTab === 'diff' && images.diff && (
                <img src={images.diff} alt={t('modal.tabDiff')} className="max-w-full rounded border bg-card shadow-sm" />
              )}
              {activeTab === 'siteA' && images.siteA && (
                <img src={images.siteA} alt={t('modal.tabSiteA')} className="max-w-full rounded border bg-card shadow-sm" />
              )}
              {activeTab === 'siteB' && images.siteB && (
                <img src={images.siteB} alt={t('modal.tabSiteB')} className="max-w-full rounded border bg-card shadow-sm" />
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
