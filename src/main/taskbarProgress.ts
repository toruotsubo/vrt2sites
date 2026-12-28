import type { ProgressBarOptions } from 'electron'
import type { ProgressEvent } from '../shared/types'

export interface TaskbarProgressTarget {
  isDestroyed: () => boolean
  setProgressBar: (progress: number, options?: ProgressBarOptions) => void
}

export interface TaskbarProgressSpec {
  progress: number
  options?: ProgressBarOptions
}

export interface TaskbarProgressControllerOptions {
  platform?: NodeJS.Platform
  activeErrorDurationMs?: number
}

const DEFAULT_ACTIVE_ERROR_DURATION_MS = 4000

/**
 * Computes the Electron BrowserWindow.setProgressBar arguments for a given progress event.
 * - Crawl phase uses indeterminate mode because total page count is unknown until completion.
 * - VRT phase uses indeterminate mode before the first step completes, then determinate [0, 1].
 */
export function resolveTaskbarProgress(
  event: ProgressEvent,
  platform: NodeJS.Platform = process.platform
): TaskbarProgressSpec {
  const isWin32 = platform === 'win32'

  if (event.phase === 'crawl') {
    return isWin32
      ? { progress: 2, options: { mode: 'indeterminate' } }
      : { progress: 2 }
  }

  if (event.total <= 0 || event.current <= 0) {
    return isWin32
      ? { progress: 2, options: { mode: 'indeterminate' } }
      : { progress: 2 }
  }

  const ratio = Math.min(1, Math.max(0, event.current / event.total))
  return isWin32
    ? { progress: ratio, options: { mode: 'normal' } }
    : { progress: ratio }
}

export class TaskbarProgressController {
  private readonly getTarget: () => TaskbarProgressTarget | null
  private readonly platform: NodeJS.Platform
  private readonly activeErrorDurationMs: number
  private errorActive = false
  private errorClearTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    getTarget: () => TaskbarProgressTarget | null,
    options: TaskbarProgressControllerOptions = {}
  ) {
    this.getTarget = getTarget
    this.platform = options.platform ?? process.platform
    this.activeErrorDurationMs = options.activeErrorDurationMs ?? DEFAULT_ACTIVE_ERROR_DURATION_MS
  }

  private clearErrorTimer(): void {
    if (this.errorClearTimer !== null) {
      clearTimeout(this.errorClearTimer)
      this.errorClearTimer = null
    }
  }

  private apply(spec: TaskbarProgressSpec): void {
    const target = this.getTarget()
    if (!target || target.isDestroyed()) {
      return
    }
    if (spec.options) {
      target.setProgressBar(spec.progress, spec.options)
    } else {
      target.setProgressBar(spec.progress)
    }
  }

  private removeBar(): void {
    this.apply(
      this.platform === 'win32'
        ? { progress: -1, options: { mode: 'none' } }
        : { progress: -1 }
    )
  }

  startIndeterminate(): void {
    this.clearErrorTimer()
    this.errorActive = false
    this.apply(
      this.platform === 'win32'
        ? { progress: 2, options: { mode: 'indeterminate' } }
        : { progress: 2 }
    )
  }

  update(event: ProgressEvent): void {
    this.clearErrorTimer()
    this.errorActive = false
    this.apply(resolveTaskbarProgress(event, this.platform))
  }

  showError(isWindowInactive: boolean): void {
    this.clearErrorTimer()
    if (this.platform !== 'win32') {
      this.errorActive = false
      this.removeBar()
      return
    }

    this.errorActive = true
    this.apply({ progress: 1, options: { mode: 'error' } })

    // When the window is already active, auto-clear the red error bar after a short duration
    // since a subsequent focus event will not fire. When inactive, keep it until focus returns.
    if (!isWindowInactive && this.activeErrorDurationMs > 0) {
      this.errorClearTimer = setTimeout(() => {
        this.errorClearTimer = null
        this.clearError()
      }, this.activeErrorDurationMs)
      this.errorClearTimer.unref?.()
    }
  }

  clearError(): void {
    this.clearErrorTimer()
    if (!this.errorActive) {
      return
    }
    this.errorActive = false
    this.removeBar()
  }

  clear(): void {
    this.clearErrorTimer()
    this.errorActive = false
    this.removeBar()
  }

  reset(): void {
    this.clearErrorTimer()
    this.errorActive = false
  }
}
