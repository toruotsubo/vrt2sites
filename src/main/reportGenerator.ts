import fs from 'fs/promises'
import path from 'path'
import { getLocale, getMessages } from '../locales'
import { getRowDisplayPath } from '../shared/pagesJson'
import type { AlignedUrlRow, DeviceComparisonResult, SiteConfig, VrtSummary } from '../shared/types'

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

  if (result.status === 'ng') {
    const pct = result.diffPercent !== undefined ? ` (${result.diffPercent}%)` : ''
    const diffSrc = result.diffImageRelPath ? `./${result.diffImageRelPath}` : ''
    const siteASrc = result.siteAScreenshotRelPath ? `./${result.siteAScreenshotRelPath}` : ''
    const siteBSrc = result.siteBScreenshotRelPath ? `./${result.siteBScreenshotRelPath}` : ''
    return `<button type="button" class="badge badge-ng clickable" data-path="${escapeHtml(pagePath)}" data-device="${escapeHtml(deviceLabel)}" data-diff="${escapeHtml(diffSrc)}" data-sitea="${escapeHtml(siteASrc)}" data-siteb="${escapeHtml(siteBSrc)}" data-percent="${escapeHtml(String(result.diffPercent ?? ''))}">${escapeHtml(labels.ng)}${escapeHtml(pct)}</button>`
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
  const msg = getMessages().report

  const tableRowsHtml = rows
    .map((row) => {
      const rowClass = row.existsInBoth ? '' : 'row-unmatched'
      const titleA = row.siteA ? row.siteA.title || '-' : msg.onlyOneSide
      const titleB = row.siteB ? row.siteB.title || '-' : msg.onlyOneSide
      const displayPath = getRowDisplayPath(row)
      const actionNote =
        row.actions && row.actions.length > 0
          ? `<div style="font-size:11px;color:var(--muted);margin-top:2px;">JSON (${row.actions.length} actions)</div>`
          : ''
      const pcHtml = row.existsInBoth
        ? renderStatusCell(row.pc, displayPath, 'PC', msg)
        : `<span class="badge badge-unmatched">-</span>`
      const spHtml = row.existsInBoth
        ? renderStatusCell(row.sp, displayPath, 'SP', msg)
        : `<span class="badge badge-unmatched">-</span>`

      return `<tr class="${rowClass}">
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
  <title>${escapeHtml(msg.pageTitle)}</title>
  <style>
    :root {
      --bg: #f8fafc;
      --card: #ffffff;
      --border: #e2e8f0;
      --fg: #0f172a;
      --muted: #64748b;
      --ok-bg: #dcfce7;
      --ok-fg: #15803d;
      --ng-bg: #fee2e2;
      --ng-fg: #b91c1c;
      --err-bg: #fef3c7;
      --err-fg: #b45309;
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
    .badge-ng { background: var(--ng-bg); color: var(--ng-fg); }
    .badge-err { background: var(--err-bg); color: var(--err-fg); }
    .badge-pending, .badge-unmatched { background: var(--pending-bg); color: var(--pending-fg); }
    .clickable { cursor: pointer; transition: filter 0.15s; }
    .clickable:hover { filter: brightness(0.95); }
    .modal-backdrop {
      position: fixed; inset: 0; background: rgba(15, 23, 42, 0.7);
      display: none; align-items: center; justify-content: center; padding: 24px; z-index: 100;
    }
    .modal-backdrop.open { display: flex; }
    .modal {
      background: var(--card); border-radius: 12px; max-width: 92vw; max-height: 92vh;
      width: 1040px; display: flex; flex-direction: column; overflow: hidden;
    }
    .modal-header {
      display: flex; align-items: center; justify-content: space-between;
      padding: 16px 20px; border-bottom: 1px solid var(--border);
    }
    .modal-title { font-weight: 600; font-size: 16px; }
    .modal-close {
      background: transparent; border: 1px solid var(--border); border-radius: 8px;
      padding: 6px 12px; cursor: pointer; font-size: 13px;
    }
    .modal-tabs {
      display: flex; gap: 8px; padding: 12px 20px; border-bottom: 1px solid var(--border); background: #f8fafc;
    }
    .tab-btn {
      padding: 6px 12px; border-radius: 8px; border: 1px solid var(--border);
      background: var(--card); cursor: pointer; font-size: 13px;
    }
    .tab-btn.active { background: #0f172a; color: #ffffff; border-color: #0f172a; }
    .modal-body { overflow: auto; padding: 20px; text-align: center; background: #e2e8f0; }
    .modal-body img { max-width: 100%; height: auto; background: #ffffff; box-shadow: 0 4px 16px rgba(0,0,0,0.12); }
  </style>
</head>
<body>
  <div class="container">
    <h1>${escapeHtml(msg.heading)}</h1>
    <div class="meta">${escapeHtml(msg.executedAt)}: ${escapeHtml(summary.executedAt)}</div>

    <div class="cards">
      <div class="card">
        <div class="card-label">${escapeHtml(msg.siteA)}</div>
        <div class="card-value">${escapeHtml(siteA.url)}</div>
      </div>
      <div class="card">
        <div class="card-label">${escapeHtml(msg.siteB)}</div>
        <div class="card-value">${escapeHtml(siteB.url)}</div>
      </div>
      <div class="card">
        <div class="card-label">${escapeHtml(msg.pcSummary)}</div>
        <div class="card-value">OK: ${summary.pcOk} / NG: ${summary.pcNg} / ${escapeHtml(msg.error)}: ${summary.pcError}</div>
      </div>
      <div class="card">
        <div class="card-label">${escapeHtml(msg.spSummary)}</div>
        <div class="card-value">OK: ${summary.spOk} / NG: ${summary.spNg} / ${escapeHtml(msg.error)}: ${summary.spError}</div>
      </div>
    </div>

    <div class="table-wrap">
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
        </tbody>
      </table>
    </div>
  </div>

  <div id="diffModal" class="modal-backdrop" role="dialog" aria-modal="true">
    <div class="modal">
      <div class="modal-header">
        <div id="modalTitle" class="modal-title">${escapeHtml(msg.modalTitle)}</div>
        <button id="modalClose" type="button" class="modal-close">${escapeHtml(msg.close)}</button>
      </div>
      <div class="modal-tabs">
        <button type="button" class="tab-btn active" data-tab="diff">${escapeHtml(msg.tabDiff)}</button>
        <button type="button" class="tab-btn" data-tab="sitea">${escapeHtml(msg.tabSiteA)}</button>
        <button type="button" class="tab-btn" data-tab="siteb">${escapeHtml(msg.tabSiteB)}</button>
      </div>
      <div class="modal-body">
        <img id="modalImg" src="" alt="diff" />
      </div>
    </div>
  </div>

  <script>
    (function () {
      var backdrop = document.getElementById('diffModal');
      var titleEl = document.getElementById('modalTitle');
      var imgEl = document.getElementById('modalImg');
      var closeBtn = document.getElementById('modalClose');
      var tabBtns = document.querySelectorAll('.tab-btn');
      var currentSources = { diff: '', sitea: '', siteb: '' };

      function setTab(tab) {
        tabBtns.forEach(function (btn) {
          btn.classList.toggle('active', btn.getAttribute('data-tab') === tab);
        });
        imgEl.src = currentSources[tab] || '';
      }

      document.addEventListener('click', function (e) {
        var trigger = e.target.closest('button.badge-ng');
        if (!trigger) return;
        currentSources.diff = trigger.getAttribute('data-diff') || '';
        currentSources.sitea = trigger.getAttribute('data-sitea') || '';
        currentSources.siteb = trigger.getAttribute('data-siteb') || '';
        var p = trigger.getAttribute('data-path') || '';
        var dev = trigger.getAttribute('data-device') || '';
        var pct = trigger.getAttribute('data-percent') || '';
        titleEl.textContent = p + ' (' + dev + (pct ? ' / ' + pct + '%' : '') + ')';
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
