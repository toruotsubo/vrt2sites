import { useState } from 'react'
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileJson,
  FilterX,
  FolderOpen,
  Loader2,
  Play,
  RotateCcw,
  Search,
  Settings2,
  XCircle
} from 'lucide-react'
import { t, type LanguagePreference } from '@locales/index'
import type { BrowserCheckResult, FixedElementsMode, ProgressEvent, VrtSettings } from '@shared/types'
import { Button } from '@renderer/components/ui/button'
import { Card, CardContent, CardHeader } from '@renderer/components/ui/card'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { Input } from '@renderer/components/ui/input'
import { Label } from '@renderer/components/ui/label'

interface SidebarNavProps {
  browserStatus: BrowserCheckResult | null
  outputDir: string
  excludeDirsText: string
  hasValidExcludeDirs: boolean
  settings: VrtSettings
  isCrawling: boolean
  isRunningVrt: boolean
  canFetchUrls: boolean
  canStartVrt: boolean
  hasRows: boolean
  progress: ProgressEvent | null
  reportPath: string | null
  onOutputDirChange: (dir: string) => void
  onExcludeDirsTextChange: (text: string) => void
  onApplyExcludeDirs: () => void
  onBrowseOutputDir: () => void
  onSettingsChange: (next: VrtSettings) => void
  onFetchUrls: () => void
  onCancelCrawl: () => void
  onLoadPagesJson: () => void
  onDownloadSampleJson: () => void
  onStartVrt: () => void
  onCancelVrt: () => void
  onClear: () => void
  onOpenReport: () => void
  onOpenOutputDir: () => void
}

export function SidebarNav({
  browserStatus,
  outputDir,
  excludeDirsText,
  hasValidExcludeDirs,
  settings,
  isCrawling,
  isRunningVrt,
  canFetchUrls,
  canStartVrt,
  hasRows,
  progress,
  reportPath,
  onOutputDirChange,
  onExcludeDirsTextChange,
  onApplyExcludeDirs,
  onBrowseOutputDir,
  onSettingsChange,
  onFetchUrls,
  onCancelCrawl,
  onLoadPagesJson,
  onDownloadSampleJson,
  onStartVrt,
  onCancelVrt,
  onClear,
  onOpenReport,
  onOpenOutputDir
}: SidebarNavProps) {
  const [settingsOpen, setSettingsOpen] = useState(false)
  const isBusy = isCrawling || isRunningVrt

  const updateNumberSetting = (
    key: keyof VrtSettings,
    raw: string,
    min: number,
    max: number,
    integer = false
  ) => {
    const num = Number(raw)
    if (Number.isNaN(num)) return
    const clamped = Math.min(max, Math.max(min, num))
    onSettingsChange({ ...settings, [key]: integer ? Math.round(clamped) : clamped })
  }

  return (
    <aside className="flex w-full shrink-0 flex-col gap-6 md:w-80">
      <Card>
        <CardContent className="space-y-4 pt-6">
          <div className="flex gap-2">
            <Button
              type="button"
              variant={hasRows ? 'outline' : 'default'}
              className="flex-1"
              disabled={!canFetchUrls || isBusy}
              onClick={onFetchUrls}
            >
              {isCrawling ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t('nav.fetchingUrls')}
                </>
              ) : (
                <>
                  <Search className="h-4 w-4" />
                  {t('nav.fetchUrls')}
                </>
              )}
            </Button>
            {isCrawling && (
              <Button
                type="button"
                variant="destructive"
                size="default"
                className="shrink-0"
                onClick={onCancelCrawl}
              >
                <XCircle className="h-4 w-4" />
                {t('nav.cancel')}
              </Button>
            )}
          </div>

          <div className="space-y-1.5">
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={isBusy}
              onClick={onLoadPagesJson}
            >
              <FileJson className="h-4 w-4" />
              {t('nav.loadPagesJson')}
            </Button>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t('nav.loadPagesJsonHint')}{' '}
              <button
                type="button"
                disabled={isBusy}
                onClick={onDownloadSampleJson}
                className="inline font-medium text-primary underline underline-offset-2 transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
              >
                {t('nav.downloadSampleJson')}
              </button>
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="exclude-dirs">{t('nav.excludeDirsLabel')}</Label>
            <textarea
              id="exclude-dirs"
              rows={2}
              placeholder={t('nav.excludeDirsPlaceholder')}
              value={excludeDirsText}
              disabled={isBusy}
              onChange={(e) => onExcludeDirsTextChange(e.target.value)}
              className="flex min-h-[56px] w-full resize-y rounded-lg border border-input bg-background px-3 py-2 font-mono text-xs leading-relaxed text-foreground ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50"
            />
            {hasRows && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 w-full text-xs"
                disabled={isBusy || !hasValidExcludeDirs}
                onClick={onApplyExcludeDirs}
              >
                <FilterX className="h-3.5 w-3.5" />
                {t('nav.applyExcludeDirs')}
              </Button>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="output-dir">{t('nav.outputDirLabel')}</Label>
            <div className="flex gap-2">
              <Input
                id="output-dir"
                type="text"
                placeholder={t('nav.outputDirPlaceholder')}
                value={outputDir}
                disabled={isBusy}
                onChange={(e) => onOutputDirChange(e.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                size="default"
                disabled={isBusy}
                onClick={onBrowseOutputDir}
              >
                <FolderOpen className="h-4 w-4" />
                {t('nav.browseFolder')}
              </Button>
            </div>
          </div>

          <div className="flex gap-2">
            <Button
              type="button"
              variant="default"
              className="flex-1"
              disabled={!canStartVrt || isBusy || browserStatus?.available === false}
              onClick={onStartVrt}
            >
              {isRunningVrt ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t('nav.runningVrt')}
                </>
              ) : (
                <>
                  <Play className="h-4 w-4" />
                  {t('nav.startVrt')}
                </>
              )}
            </Button>
            {isRunningVrt && (
              <Button
                type="button"
                variant="destructive"
                size="default"
                className="shrink-0"
                onClick={onCancelVrt}
              >
                <XCircle className="h-4 w-4" />
                {t('nav.cancel')}
              </Button>
            )}
          </div>

          <Button
            type="button"
            variant="outline"
            className="w-full"
            disabled={isBusy}
            onClick={onClear}
          >
            <RotateCcw className="h-4 w-4" />
            {t('nav.clear')}
          </Button>

          {progress && isBusy && (
            <div className="space-y-2 rounded-lg bg-muted p-4 text-xs text-muted-foreground">
              <div className="font-medium text-foreground">{progress.message}</div>
              {progress.detail && <div className="truncate font-mono">{progress.detail}</div>}
              {progress.total > 0 && (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-background">
                  <div
                    className="h-full bg-primary transition-all duration-300"
                    style={{
                      width: `${Math.min(100, Math.round((progress.current / progress.total) * 100))}%`
                    }}
                  />
                </div>
              )}
            </div>
          )}

          {reportPath && !isBusy && (
            <div className="space-y-2 border-t pt-4">
              <Button type="button" variant="outline" className="w-full" onClick={onOpenReport}>
                <ExternalLink className="h-4 w-4" />
                {t('nav.openReport')}
              </Button>
              <Button type="button" variant="ghost" className="w-full" onClick={onOpenOutputDir}>
                <FolderOpen className="h-4 w-4" />
                {t('nav.openOutputDir')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-4">
          <button
            type="button"
            className="flex w-full items-center justify-between text-left transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md"
            onClick={() => setSettingsOpen((prev) => !prev)}
          >
            <span className="flex items-center gap-2 text-lg font-semibold">
              <Settings2 className="h-4 w-4 text-muted-foreground" />
              {t('settings.title')}
            </span>
            {settingsOpen ? (
              <ChevronUp className="h-4 w-4 text-muted-foreground" />
            ) : (
              <ChevronDown className="h-4 w-4 text-muted-foreground" />
            )}
          </button>
        </CardHeader>

        {settingsOpen && (
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label>{t('settings.pcViewport')}</Label>
              <div className="grid grid-cols-2 gap-2">
                <Input
                  type="number"
                  min={320}
                  max={3840}
                  disabled={isBusy}
                  value={settings.pcWidth}
                  onChange={(e) => updateNumberSetting('pcWidth', e.target.value, 320, 3840)}
                />
                <Input
                  type="number"
                  min={320}
                  max={3840}
                  disabled={isBusy}
                  value={settings.pcHeight}
                  onChange={(e) => updateNumberSetting('pcHeight', e.target.value, 320, 3840)}
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label>{t('settings.spViewport')}</Label>
              <div className="grid grid-cols-2 gap-2">
                <Input
                  type="number"
                  min={240}
                  max={1200}
                  disabled={isBusy}
                  value={settings.spWidth}
                  onChange={(e) => updateNumberSetting('spWidth', e.target.value, 240, 1200)}
                />
                <Input
                  type="number"
                  min={320}
                  max={2400}
                  disabled={isBusy}
                  value={settings.spHeight}
                  onChange={(e) => updateNumberSetting('spHeight', e.target.value, 320, 2400)}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-2">
                <Label htmlFor="setting-warn-diff" className="text-xs">
                  {t('settings.warnDiffPercent')}
                </Label>
                <Input
                  id="setting-warn-diff"
                  type="number"
                  step={0.5}
                  min={0}
                  max={100}
                  disabled={isBusy}
                  value={settings.warnDiffPercent}
                  onChange={(e) => updateNumberSetting('warnDiffPercent', e.target.value, 0, 100)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="setting-ng-diff" className="text-xs">
                  {t('settings.ngDiffPercent')}
                </Label>
                <Input
                  id="setting-ng-diff"
                  type="number"
                  step={0.5}
                  min={0}
                  max={100}
                  disabled={isBusy}
                  value={settings.ngDiffPercent}
                  onChange={(e) => updateNumberSetting('ngDiffPercent', e.target.value, 0, 100)}
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="setting-color-threshold" className="text-xs">
                {t('settings.colorThreshold')}
              </Label>
              <Input
                id="setting-color-threshold"
                type="number"
                step={0.05}
                min={0}
                max={1}
                disabled={isBusy}
                value={settings.colorThreshold}
                onChange={(e) => updateNumberSetting('colorThreshold', e.target.value, 0, 1)}
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-2">
                <Label htmlFor="setting-max-pages" className="text-xs">
                  {t('settings.maxPages')}
                </Label>
                <Input
                  id="setting-max-pages"
                  type="number"
                  min={1}
                  max={2000}
                  disabled={isBusy}
                  value={settings.maxPages}
                  onChange={(e) => updateNumberSetting('maxPages', e.target.value, 1, 2000)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="setting-max-depth" className="text-xs">
                  {t('settings.maxDepth')}
                </Label>
                <Input
                  id="setting-max-depth"
                  type="number"
                  min={0}
                  max={10}
                  disabled={isBusy}
                  value={settings.maxDepth}
                  onChange={(e) => updateNumberSetting('maxDepth', e.target.value, 0, 10)}
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="setting-fixed-mode" className="text-xs">
                {t('settings.fixedElementsMode')}
              </Label>
              <select
                id="setting-fixed-mode"
                disabled={isBusy}
                value={settings.fixedElementsMode}
                onChange={(e) =>
                  onSettingsChange({
                    ...settings,
                    fixedElementsMode: e.target.value as FixedElementsMode
                  })
                }
                className="flex h-10 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <option value="keep">{t('settings.fixedModeKeep')}</option>
                <option value="unfix">{t('settings.fixedModeUnfix')}</option>
                <option value="hide">{t('settings.fixedModeHide')}</option>
              </select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="setting-timeout" className="text-xs">
                {t('settings.pageTimeout')}
              </Label>
              <Input
                id="setting-timeout"
                type="number"
                step={1000}
                min={3000}
                max={120000}
                disabled={isBusy}
                value={settings.pageTimeoutMs}
                onChange={(e) => updateNumberSetting('pageTimeoutMs', e.target.value, 3000, 120000)}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="setting-iframe-delay" className="text-xs leading-snug">
                {t('settings.crossOriginIframeDelayMs')}
              </Label>
              <Input
                id="setting-iframe-delay"
                type="number"
                step={500}
                min={0}
                max={10000}
                disabled={isBusy}
                value={settings.crossOriginIframeDelayMs}
                onChange={(e) =>
                  updateNumberSetting('crossOriginIframeDelayMs', e.target.value, 0, 10000, true)
                }
              />
            </div>

            <div className="flex items-start gap-2 pt-1">
              <Checkbox
                id="setting-ignore-https-errors"
                checked={settings.ignoreHttpsErrors}
                disabled={isBusy}
                onCheckedChange={(checked) =>
                  onSettingsChange({
                    ...settings,
                    ignoreHttpsErrors: checked === true
                  })
                }
                className="mt-0.5"
              />
              <Label
                htmlFor="setting-ignore-https-errors"
                className="cursor-pointer text-xs font-normal leading-snug text-muted-foreground"
              >
                {t('settings.ignoreHttpsErrors')}
              </Label>
            </div>

            <div className="space-y-2">
              <Label htmlFor="setting-language" className="text-xs">
                {t('settings.language')}
              </Label>
              <select
                id="setting-language"
                disabled={isBusy}
                value={settings.language}
                onChange={(e) =>
                  onSettingsChange({
                    ...settings,
                    language: e.target.value as LanguagePreference
                  })
                }
                className="flex h-10 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <option value="auto">{t('settings.languageAuto')}</option>
                <option value="ja">{t('settings.languageJa')}</option>
                <option value="en">{t('settings.languageEn')}</option>
              </select>
            </div>

            <div className="border-t pt-3 text-right text-[11px] text-muted-foreground">
              {t('settings.version', { version: __APP_VERSION__ })}
            </div>
          </CardContent>
        )}
      </Card>
    </aside>
  )
}
