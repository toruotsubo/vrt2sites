import type { AlignedUrlRow, VrtDeviceStatus } from './types'

const NEEDS_REVIEW_STATUSES = new Set<VrtDeviceStatus>(['warn', 'ng', 'error'])

/**
 * Returns true if the row requires review:
 * - Exists on only one site (!existsInBoth), OR
 * - Either PC or SP comparison resulted in 'warn', 'ng', or 'error'.
 *
 * Rows where all tested devices are 'ok', or rows not yet executed ('pending' / 'skipped' only),
 * return false.
 */
export function isRowNeedsReview(row: AlignedUrlRow): boolean {
  if (!row.existsInBoth) {
    return true
  }
  return NEEDS_REVIEW_STATUSES.has(row.pc.status) || NEEDS_REVIEW_STATUSES.has(row.sp.status)
}
