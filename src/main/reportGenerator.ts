import fs from 'fs/promises'
import path from 'path'
import { getLocale, getMessages, t } from '../locales'
import { getRowDisplayPath } from '../shared/pagesJson'
import { stripUrlCredentials } from '../shared/sanitize'
import type { AlignedUrlRow, DeviceComparisonResult, SiteConfig, VrtSummary } from '../shared/types'
import { isRowNeedsReview } from '../shared/vrtFilter'

interface HtmlReportInput {
  outputDir: string
  siteA: SiteConfig
  siteB: SiteConfig
  rows: AlignedUrlRow[]
  summary: VrtSummary
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatRelativeScreenshotSrc(relPath?: string): string {
  if (!relPath) {
    return ''
  }
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '')
  if (
    !normalized.startsWith('screenshots/') ||
    normalized.includes('..') ||
    !normalized.toLowerCase().endsWith('.png')
  ) {
    return ''
  }
  return `./${encodeURI(normalized)}`
}

function renderStatusCell(
  result: DeviceComparisonResult,
  pagePath: string,
  deviceLabel: string,
  labels: ReturnType<typeof getMessages>['report']
): string {
  if (result.status === 'ok') {
    const pct = result.diffPercent !== undefined ? ` (${result.diffPercent}%)` : ''
    return `<span class="badge badge-ok">${escapeHtml(labels.ok)}${escapeHtml(pct)}</span>`
  }

  if (result.status === 'warn' || result.status === 'ng') {
    const pct = result.diffPercent !== undefined ? ` (${result.diffPercent}%)` : ''
    const diffSrc = formatRelativeScreenshotSrc(result.diffImageRelPath)
    const siteASrc = formatRelativeScreenshotSrc(result.siteAScreenshotRelPath)
    const siteBSrc = formatRelativeScreenshotSrc(result.siteBScreenshotRelPath)
    const modalTitle = t('modal.title', { path: pagePath, device: deviceLabel })
    const diffInfo =
      result.diffPixels !== undefined && result.totalPixels !== undefined
        ? t('modal.diffInfo', {
            diffPixels: result.diffPixels.toLocaleString(),
            totalPixels: result.totalPixels.toLocaleString(),
            diffPercent: result.diffPercent ?? 0
          })
        : ''
    const badgeClass = result.status === 'warn' ? 'badge-warn' : 'badge-ng'
    const labelText = result.status === 'warn' ? labels.warn : labels.ng
    return `<button type="button" class="badge ${badgeClass} clickable" data-title="${escapeHtml(modalTitle)}" data-diff-info="${escapeHtml(diffInfo)}" data-diff="${escapeHtml(diffSrc)}" data-sitea="${escapeHtml(siteASrc)}" data-siteb="${escapeHtml(siteBSrc)}">${escapeHtml(labelText)}${escapeHtml(pct)}</button>`
  }

  if (result.status === 'error') {
    return `<span class="badge badge-err" title="${escapeHtml(result.error ?? '')}">${escapeHtml(labels.error)}</span>`
  }

  if (result.status === 'skipped') {
    return `<span class="badge badge-pending">${escapeHtml(labels.skipped)}</span>`
  }

  return `<span class="badge badge-pending">${escapeHtml(labels.pending)}</span>`
}

/**
 * Generates a standalone offline HTML report in the output directory root.
 * References screenshots via relative paths (./screenshots/...) and omits passwords.
 */
export async function generateHtmlReport(input: HtmlReportInput): Promise<string> {
  const { outputDir, siteA, siteB, rows, summary } = input
  const messages = getMessages()
  const msg = messages.report
  const modalMsg = messages.modal
  const tableMsg = messages.table

  const totalRows = rows.length
  const needsReviewCount = rows.filter(isRowNeedsReview).length
  const initialVisibleCountText = t('report.visibleCount', {
    visible: totalRows,
    total: totalRows
  })

  const tableRowsHtml = rows
    .map((row) => {
      const rowClass = row.existsInBoth ? '' : 'row-unmatched'
      const needsReviewAttr = isRowNeedsReview(row) ? 'true' : 'false'
      const titleA = row.siteA ? row.siteA.title || '-' : msg.onlyOneSide
      const titleB = row.siteB ? row.siteB.title || '-' : msg.onlyOneSide
      const displayPath = getRowDisplayPath(row)
      const actionNote =
        row.actions && row.actions.length > 0
          ? `<div style="font-size:11px;color:var(--muted);margin-top:2px;">JSON (${row.actions.length} actions)</div>`
          : ''
      const pcHtml = row.existsInBoth
        ? renderStatusCell(row.pc, displayPath, tableMsg.pcLabel, msg)
        : `<span class="badge badge-unmatched">-</span>`
      const spHtml = row.existsInBoth
        ? renderStatusCell(row.sp, displayPath, tableMsg.spLabel, msg)
        : `<span class="badge badge-unmatched">-</span>`

      return `<tr class="${rowClass}" data-needs-review="${needsReviewAttr}">
        <td class="col-path">${escapeHtml(displayPath)}${actionNote}</td>
        <td>${escapeHtml(titleA)}</td>
        <td>${escapeHtml(titleB)}</td>
        <td class="col-status">${pcHtml}</td>
        <td class="col-status">${spHtml}</td>
      </tr>`
    })
    .join('\n')

  const html = `<!DOCTYPE html>
<html lang="${escapeHtml(getLocale())}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none';"
  />
  <title>${escapeHtml(msg.pageTitle)}</title>
  <style>
    :root {
      --bg: hsl(210, 20%, 98%);
      --card: #ffffff;
      --border: hsl(214.3, 31.8%, 91.4%);
      --fg: hsl(222.2, 84%, 4.9%);
      --muted: hsl(215.4, 16.3%, 46.9%);
      --muted-bg: hsl(210, 40%, 96.1%);
      --secondary: hsl(210, 40%, 96.1%);
      --secondary-fg: hsl(222.2, 47.4%, 11.2%);
      --accent: hsl(210, 40%, 94%);
      --accent-fg: hsl(222.2, 47.4%, 11.2%);
      --ok-bg: #dcfce7;
      --ok-fg: #15803d;
      --warn-bg: #fef9c3;
      --warn-fg: #a16207;
      --ng-bg: #fee2e2;
      --ng-fg: #b91c1c;
      --err-bg: #ffedd5;
      --err-fg: #c2410c;
      --pending-bg: #f1f5f9;
      --pending-fg: #64748b;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Yu Gothic UI", sans-serif;
      background: var(--bg);
      color: var(--fg);
      line-height: 1.5;
    }
    .container { max-width: 1280px; margin: 0 auto; }
    h1 { font-size: 24px; margin: 0 0 4px; }
    .meta { color: var(--muted); font-size: 13px; margin-bottom: 20px; }
    .cards {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 16px;
      margin-bottom: 24px;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px;
    }
    .card-label { font-size: 12px; color: var(--muted); margin-bottom: 4px; }
    .card-value { font-size: 15px; font-weight: 600; word-break: break-all; }
    .table-wrap {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      overflow: hidden;
    }
    .table-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      border-bottom: 1px solid var(--border);
      background: var(--card);
    }
    .table-count {
      font-size: 13px;
      color: var(--muted);
    }
    .filter-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 34px;
      padding: 0 12px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--card);
      color: var(--fg);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      transition: background-color 0.15s, color 0.15s, border-color 0.15s;
    }
    .filter-btn:hover { background: var(--accent); color: var(--accent-fg); }
    .filter-btn.active {
      background: var(--fg);
      border-color: var(--fg);
      color: #ffffff;
    }
    .filter-btn.active:hover { filter: brightness(1.1); }
    .filter-btn:focus-visible { outline: 2px solid var(--fg); outline-offset: 2px; }
    .filter-count {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 20px;
      padding: 2px 6px;
      border-radius: 9999px;
      font-size: 11px;
      line-height: 1;
      background: var(--muted-bg);
      color: var(--muted);
    }
    .filter-btn.active .filter-count {
      background: rgba(255, 255, 255, 0.2);
      color: #ffffff;
    }
    .filter-empty-row td {
      text-align: center;
      color: var(--muted);
      padding: 32px 16px;
    }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th, td { padding: 12px 16px; text-align: left; border-bottom: 1px solid var(--border); }
    th { background: #f1f5f9; font-size: 12px; color: var(--muted); text-transform: uppercase; }
    tr:last-child td { border-bottom: none; }
    tr.row-unmatched td { color: var(--ng-fg); background: #fff5f5; }
    .col-path { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; }
    .col-status { white-space: nowrap; }
    .badge {
      display: inline-flex;
      align-items: center;
      padding: 4px 10px;
      border-radius: 9999px;
      font-size: 12px;
      font-weight: 600;
      border: none;
    }
    .badge-ok { background: var(--ok-bg); color: var(--ok-fg); }
    .badge-warn { background: var(--warn-bg); color: var(--warn-fg); }
    .badge-ng { background: var(--ng-bg); color: var(--ng-fg); }
    .badge-err { background: var(--err-bg); color: var(--err-fg); }
    .badge-pending, .badge-unmatched { background: var(--pending-bg); color: var(--pending-fg); }
    .clickable { cursor: pointer; transition: filter 0.15s; }
    .clickable:hover { filter: brightness(0.95); }
    .modal-backdrop {
      position: fixed;
      inset: 0;
      z-index: 100;
      background: hsla(222.2, 84%, 4.9%, 0.6);
      backdrop-filter: blur(4px);
      -webkit-backdrop-filter: blur(4px);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }
    .modal-backdrop.open { display: flex; }
    .modal {
      position: relative;
      background: var(--card);
      color: var(--fg);
      border: 1px solid var(--border);
      border-radius: 12px;
      width: 92vw;
      max-width: 1024px;
      max-height: 90vh;
      padding: 24px;
      display: flex;
      flex-direction: column;
      gap: 16px;
      overflow: hidden;
      box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -4px rgba(0, 0, 0, 0.1);
    }
    .modal-close {
      position: absolute;
      right: 16px;
      top: 16px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: none;
      background: transparent;
      border-radius: 6px;
      padding: 4px;
      color: var(--muted);
      cursor: pointer;
      transition: background-color 0.15s, color 0.15s;
    }
    .modal-close:hover { background: var(--accent); color: var(--fg); }
    .modal-close:focus-visible { outline: 2px solid var(--fg); outline-offset: 2px; }
    .modal-header {
      display: flex;
      flex-direction: column;
      gap: 6px;
      text-align: left;
      padding-right: 32px;
    }
    .modal-title {
      font-size: 18px;
      font-weight: 600;
      line-height: 1.2;
      letter-spacing: -0.025em;
      margin: 0;
    }
    .modal-desc {
      font-size: 14px;
      color: var(--muted);
      margin: 0;
    }
    .modal-desc:empty { display: none; }
    .modal-tabs {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      border-bottom: 1px solid var(--border);
      padding-bottom: 12px;
    }
    .tab-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 32px;
      padding: 0 12px;
      border-radius: 6px;
      border: none;
      background: transparent;
      color: var(--fg);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 0.15s, color 0.15s;
    }
    .tab-btn:hover { background: var(--accent); color: var(--accent-fg); }
    .tab-btn.active {
      background: var(--secondary);
      color: var(--secondary-fg);
      box-shadow: 0 1px 2px 0 rgba(0, 0, 0, 0.05);
    }
    .tab-btn.active:hover { background: hsla(210, 40%, 96.1%, 0.8); }
    .tab-btn:focus-visible { outline: 2px solid var(--fg); outline-offset: 2px; }
    .modal-body {
      flex: 1;
      min-height: 0;
      overflow: auto;
      border-radius: 8px;
      background: var(--muted-bg);
      padding: 16px;
    }
    .modal-single {
      display: flex;
      justify-content: center;
      align-items: flex-start;
    }
    .modal-single.hidden { display: none; }
    .modal-single img {
      max-width: 100%;
      height: auto;
      display: block;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--card);
      box-shadow: 0 1px 2px 0 rgba(0, 0, 0, 0.05);
    }
    .modal-side-by-side {
      display: none;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 16px;
    }
    .modal-side-by-side.active { display: grid; }
    .side-col {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .side-col.hidden { display: none; }
    .side-col-label {
      font-size: 12px;
      font-weight: 600;
      color: var(--muted);
      text-align: left;
    }
    .side-col img {
      width: 100%;
      height: auto;
      display: block;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--card);
      box-shadow: 0 1px 2px 0 rgba(0, 0, 0, 0.05);
    }
    @media (max-width: 767px) {
      .modal-side-by-side { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <div class="container">
    <h1>${escapeHtml(msg.heading)}</h1>
    <div class="meta">${escapeHtml(msg.executedAt)}: ${escapeHtml(summary.executedAt)}</div>

    <div class="cards">
      <div class="card">
        <div class="card-label">${escapeHtml(msg.siteA)}</div>
        <div class="card-value">${escapeHtml(stripUrlCredentials(siteA.url))}</div>
      </div>
      <div class="card">
        <div class="card-label">${escapeHtml(msg.siteB)}</div>
        <div class="card-value">${escapeHtml(stripUrlCredentials(siteB.url))}</div>
      </div>
      <div class="card">
        <div class="card-label">${escapeHtml(msg.pcSummary)}</div>
        <div class="card-value">OK: ${summary.pcOk} / ${escapeHtml(msg.warn)}: ${summary.pcWarn} / NG: ${summary.pcNg} / ${escapeHtml(msg.error)}: ${summary.pcError}</div>
      </div>
      <div class="card">
        <div class="card-label">${escapeHtml(msg.spSummary)}</div>
        <div class="card-value">OK: ${summary.spOk} / ${escapeHtml(msg.warn)}: ${summary.spWarn} / NG: ${summary.spNg} / ${escapeHtml(msg.error)}: ${summary.spError}</div>
      </div>
    </div>

    <div class="table-wrap">
      <div class="table-toolbar">
        <div id="visibleCount" class="table-count">${escapeHtml(initialVisibleCountText)}</div>
        <button id="filterNeedsReview" type="button" class="filter-btn" aria-pressed="false">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
          </svg>
          <span>${escapeHtml(msg.filterNeedsReview)}</span>
          <span class="filter-count">${needsReviewCount}</span>
        </button>
      </div>
      <table>
        <thead>
          <tr>
            <th>${escapeHtml(msg.colPath)}</th>
            <th>${escapeHtml(msg.colSiteATitle)}</th>
            <th>${escapeHtml(msg.colSiteBTitle)}</th>
            <th>${escapeHtml(msg.colPc)}</th>
            <th>${escapeHtml(msg.colSp)}</th>
          </tr>
        </thead>
        <tbody>
          ${tableRowsHtml}
          <tr id="emptyFilterRow" class="filter-empty-row" hidden>
            <td colspan="5">${escapeHtml(msg.filterNeedsReviewEmpty)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>

  <div id="diffModal" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
    <div class="modal">
      <button id="modalClose" type="button" class="modal-close" aria-label="${escapeHtml(modalMsg.close)}">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </svg>
      </button>
      <div class="modal-header">
        <h2 id="modalTitle" class="modal-title">${escapeHtml(msg.modalTitle)}</h2>
        <p id="modalDesc" class="modal-desc"></p>
      </div>
      <div class="modal-tabs">
        <button type="button" class="tab-btn active" data-tab="diff">${escapeHtml(modalMsg.tabDiff)}</button>
        <button type="button" class="tab-btn" data-tab="siteA">${escapeHtml(modalMsg.tabSiteA)}</button>
        <button type="button" class="tab-btn" data-tab="siteB">${escapeHtml(modalMsg.tabSiteB)}</button>
        <button type="button" class="tab-btn" data-tab="sideBySide">${escapeHtml(modalMsg.tabSideBySide)}</button>
      </div>
      <div id="modalBody" class="modal-body">
        <div id="modalSingle" class="modal-single">
          <img id="modalImg" src="" alt="" />
        </div>
        <div id="modalSideBySide" class="modal-side-by-side">
          <div id="sideColSiteA" class="side-col">
            <div class="side-col-label">${escapeHtml(modalMsg.tabSiteA)}</div>
            <img id="sideImgSiteA" src="" alt="${escapeHtml(modalMsg.tabSiteA)}" />
          </div>
          <div id="sideColDiff" class="side-col">
            <div class="side-col-label">${escapeHtml(modalMsg.tabDiff)}</div>
            <img id="sideImgDiff" src="" alt="${escapeHtml(modalMsg.tabDiff)}" />
          </div>
          <div id="sideColSiteB" class="side-col">
            <div class="side-col-label">${escapeHtml(modalMsg.tabSiteB)}</div>
            <img id="sideImgSiteB" src="" alt="${escapeHtml(modalMsg.tabSiteB)}" />
          </div>
        </div>
      </div>
    </div>
  </div>

  <script>
    (function () {
      var filterBtn = document.getElementById('filterNeedsReview');
      var visibleCountEl = document.getElementById('visibleCount');
      var emptyFilterRow = document.getElementById('emptyFilterRow');
      var dataRows = Array.prototype.slice.call(document.querySelectorAll('tbody tr[data-needs-review]'));
      var visibleCountTemplate = ${JSON.stringify(msg.visibleCount).replace(/</g, '\\u003c')};
      var onlyNeedsReview = false;

      function applyFilter() {
        var visible = 0;
        dataRows.forEach(function (row) {
          var hide = onlyNeedsReview && row.getAttribute('data-needs-review') !== 'true';
          row.hidden = hide;
          if (!hide) visible += 1;
        });
        if (filterBtn) {
          filterBtn.classList.toggle('active', onlyNeedsReview);
          filterBtn.setAttribute('aria-pressed', String(onlyNeedsReview));
        }
        if (visibleCountEl) {
          visibleCountEl.textContent = visibleCountTemplate
            .replace('{visible}', String(visible))
            .replace('{total}', String(dataRows.length));
        }
        if (emptyFilterRow) {
          emptyFilterRow.hidden = !(onlyNeedsReview && visible === 0);
        }
      }

      if (filterBtn) {
        filterBtn.addEventListener('click', function () {
          onlyNeedsReview = !onlyNeedsReview;
          applyFilter();
        });
      }

      var backdrop = document.getElementById('diffModal');
      var titleEl = document.getElementById('modalTitle');
      var descEl = document.getElementById('modalDesc');
      var bodyEl = document.getElementById('modalBody');
      var singleWrap = document.getElementById('modalSingle');
      var imgEl = document.getElementById('modalImg');
      var sideWrap = document.getElementById('modalSideBySide');
      var sideColSiteA = document.getElementById('sideColSiteA');
      var sideColDiff = document.getElementById('sideColDiff');
      var sideColSiteB = document.getElementById('sideColSiteB');
      var sideImgSiteA = document.getElementById('sideImgSiteA');
      var sideImgDiff = document.getElementById('sideImgDiff');
      var sideImgSiteB = document.getElementById('sideImgSiteB');
      var closeBtn = document.getElementById('modalClose');
      var tabBtns = document.querySelectorAll('.tab-btn');
      var currentSources = { diff: '', siteA: '', siteB: '' };
      var tabAlts = {
        diff: ${JSON.stringify(modalMsg.tabDiff).replace(/</g, '\\u003c')},
        siteA: ${JSON.stringify(modalMsg.tabSiteA).replace(/</g, '\\u003c')},
        siteB: ${JSON.stringify(modalMsg.tabSiteB).replace(/</g, '\\u003c')}
      };

      function setTab(tab) {
        tabBtns.forEach(function (btn) {
          btn.classList.toggle('active', btn.getAttribute('data-tab') === tab);
        });
        bodyEl.scrollTop = 0;

        if (tab === 'sideBySide') {
          singleWrap.classList.add('hidden');
          sideWrap.classList.add('active');
          sideColSiteA.classList.toggle('hidden', !currentSources.siteA);
          sideColDiff.classList.toggle('hidden', !currentSources.diff);
          sideColSiteB.classList.toggle('hidden', !currentSources.siteB);
          sideImgSiteA.src = currentSources.siteA || '';
          sideImgDiff.src = currentSources.diff || '';
          sideImgSiteB.src = currentSources.siteB || '';
        } else {
          sideWrap.classList.remove('active');
          singleWrap.classList.remove('hidden');
          var src = currentSources[tab] || '';
          imgEl.src = src;
          imgEl.alt = tabAlts[tab] || '';
          imgEl.style.display = src ? 'block' : 'none';
        }
      }

      document.addEventListener('click', function (e) {
        var trigger = e.target.closest('button.badge-ng, button.badge-warn');
        if (!trigger) return;
        currentSources.diff = trigger.getAttribute('data-diff') || '';
        currentSources.siteA = trigger.getAttribute('data-sitea') || '';
        currentSources.siteB = trigger.getAttribute('data-siteb') || '';
        titleEl.textContent = trigger.getAttribute('data-title') || '';
        descEl.textContent = trigger.getAttribute('data-diff-info') || '';
        setTab('diff');
        backdrop.classList.add('open');
      });

      tabBtns.forEach(function (btn) {
        btn.addEventListener('click', function () {
          setTab(btn.getAttribute('data-tab'));
        });
      });

      function closeModal() {
        backdrop.classList.remove('open');
      }

      closeBtn.addEventListener('click', closeModal);
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop) closeModal();
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') closeModal();
      });
    })();
  </script>
</body>
</html>
`

  const reportPath = path.join(outputDir, 'report.html')
  await fs.writeFile(reportPath, html, 'utf-8')
  return reportPath
}
