(() => {
    function escapeHtml(value) {
        return String(value ?? '')
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;')
            .replaceAll('"', '&quot;')
            .replaceAll("'", '&#039;');
    }

    function coveragePercent(value) {
        if (value == null || !Number.isFinite(Number(value))) return '—';
        const numeric = Number(value);
        if (numeric < 100 && numeric > 99.9) return '>99.9%';
        return `${numeric.toFixed(1)}%`;
    }

    let retentionData = null;
    let retentionRequestId = 0;

    function renderRetention() {
        const data = retentionData;
        if (!data) return;
        const matrix = document.getElementById('retention-matrix');
        const cohorts = data.cohorts || [];
        if (!cohorts.length) {
            matrix.innerHTML = '<p class="analytics-empty">No verified option-sale activity for this chain yet.</p>';
            document.getElementById('retention-summary').innerHTML = '';
            return;
        }
        const maxValue = 100;
        matrix.innerHTML = `<table class="retention-table"><caption>Return rate by first observed sale month (UTC)</caption><thead><tr><th scope="col">First observed</th>${data.months.map(month => `<th scope="col">Month ${month}</th>`).join('')}</tr></thead><tbody>${cohorts.map(row => `<tr><th scope="row">${escapeHtml(row.cohort)}</th>${row.cells.map(cell => {
            if (!cell) return '<td class="retention-future" aria-label="Not yet observed">—</td>';
            if (cell.pending) return '<td class="retention-future" aria-label="Attribution recovery pending">…</td>';
            if (cell.limited_history) return `<td class="retention-limited${cell.partial ? ' retention-partial' : ''}" aria-label="Limited history${cell.partial ? '; partial month' : ''}${!cell.attribution_complete ? '; incomplete attribution' : ''}">Limited history${cell.partial ? '*' : ''}${!cell.attribution_complete ? '†' : ''}</td>`;
            const value = cell.retention_pct;
            const level = value == null || value === 0 ? 0 : Math.min(5, Math.ceil(value / maxValue * 5));
            const title = `${cell.calendar_month}: ${value == null ? 'not available' : value.toFixed(1) + '%'} return rate; ${cell.trades} trades${cell.partial ? '; partial month' : ''}${!cell.attribution_complete ? '; incomplete attribution' : ''}`;
            return `<td class="retention-level-${level}${cell.partial ? ' retention-partial' : ''}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">${value == null ? '—' : value.toFixed(1) + '%'}${cell.partial ? '*' : ''}${!cell.attribution_complete ? '†' : ''}</td>`;
        }).join('')}</tr>`).join('')}</tbody></table>`;
        const summary = (data.summary || []).filter(row => [2, 3, 6].includes(row.month));
        document.getElementById('retention-summary').innerHTML = summary.map(row => `<div><strong>${row.limited_history ? 'Limited history' : row.retention_pct == null ? '—' : row.retention_pct.toFixed(1) + '%'}</strong><span>Month ${row.month} return rate</span></div>`).join('');
    }

    async function loadRetention() {
        const requestId = ++retentionRequestId;
        const status = document.getElementById('retention-status');
        status.textContent = 'Loading wallet cohorts…';
        retentionData = null;
        document.getElementById('retention-matrix').innerHTML = '';
        document.getElementById('retention-summary').innerHTML = '';
        document.getElementById('retention-coverage').textContent = '';
        document.getElementById('retention-chain-audit').innerHTML = '';
        document.getElementById('retention-methodology').textContent = '';
        try {
            const response = await fetch('/api/analytics/retention?' + new URLSearchParams({chain: document.body.dataset.traderChain || 'all'}));
            const data = await response.json();
            if (requestId !== retentionRequestId) return;
            if (!response.ok || !data.success) throw new Error(data.error || 'Request failed');
            retentionData = data;
            document.getElementById('retention-chain-audit').innerHTML = (data.audit?.by_chain || []).map(row => `<div><strong>${escapeHtml(row.chain_name)}</strong> ${formatNumber(row.attributed_trades, 0)} / ${formatNumber(row.total_trades, 0)} Global trades attributed · ${coveragePercent(row.coverage_pct)}${row.source_trade_count != null ? `<br>Current API records: ${formatNumber(row.source_attributed_trades, 0)} / ${formatNumber(row.source_trade_count, 0)} attributed` : ''}<br><small>${formatNumber(row.pending_trades, 0)} pending · ${formatNumber(row.unavailable_receipts, 0)} receipts unavailable · ${formatNumber(row.missing_hash_trades, 0)} missing hashes</small></div>`).join('');
            status.textContent = `${data.coverage_pct < 100 ? 'Provisional · ' : ''}${data.pending_trades ? formatNumber(data.pending_trades, 0) + ' trades awaiting recovery · ' : ''}${formatNumber(data.attributed_trades, 0)} / ${formatNumber(data.total_trades, 0)} trades attributed (${coveragePercent(data.coverage_pct)}) · Recorded through ${data.observed_through?.slice(0, 10) || '—'} · Summary excludes partial months`;
            document.getElementById('retention-methodology').textContent = data.methodology;
            document.getElementById('retention-coverage').textContent = `${data.missing_hash_trades} trades lack transaction hashes. Monthly attribution: ` + (data.monthly_coverage || []).map(row => `${row.month}: ${row.attributed_trades}/${row.total_trades}`).join(' · ');
            const audit = data.audit?.source_reconciliation;
            if (audit) document.getElementById('retention-coverage').textContent += ` Source audit across both chains: ${formatNumber(audit.source_unique_hashes || 0, 0)} unique API transaction hashes; ${formatNumber(audit.missing_from_database || 0, 0)} missing from the database; ${formatNumber(audit.stored_not_in_source || 0, 0)} older stored hashes absent from the current API response (preserved). Audit through ${new Date(audit.through_ts * 1000).toISOString().slice(0, 10)}.`;
            if (data.audit?.reconciled_legacy_rows) document.getElementById('retention-coverage').textContent += ` ${formatNumber(data.audit.reconciled_legacy_rows, 0)} legacy records were matched to verified current transactions and archived to prevent double-counting.`;
            renderRetention();
        } catch (error) {
            if (requestId !== retentionRequestId) return;
            requestedChain = null;
            status.textContent = `Wallet cohorts unavailable: ${error.message}`;
        }
    }


    const panel = document.getElementById('act-retention');
    let requestedChain = null;
    function loadIfExpanded() {
        const chain = document.body.dataset.traderChain || 'all';
        if (panel.open && chain !== requestedChain) {
            requestedChain = chain;
            loadRetention();
        }
    }
    panel.addEventListener('toggle', loadIfExpanded);
    document.addEventListener('traders:chain', loadIfExpanded);
    function openLinkedCohort() {
        if (location.hash === '#act-retention') panel.open = true;
    }
    window.addEventListener('hashchange', openLinkedCohort);
    openLinkedCohort();
    loadIfExpanded();
})();
