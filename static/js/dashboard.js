// Dashboard JavaScript
// Shared utilities (formatNumber, formatCurrency, badges, sorting, etc.) are in utils.js

function setupSortableOpenPositionsTable() {
    setupSortableTable('current-open-positions-table');
}

function setupSortablePositionsDetailTable() {
    setupSortableTable('positions-detail-asset-table');
}

function renderOpenPositionsPage(page) {
    if (page !== undefined) openPositionsPage = page;
    const container = document.getElementById('open-positions-container');
    if (!container) return;

    const disclosure = document.getElementById('portfolio-open-records');
    if (disclosure && (portfolioDteSelection || portfolioExposureSelection)) disclosure.open = true;
    const filteredPositions = openPositionsData.filter(position => {
        const dteMatch = !portfolioDteSelection || portfolioDteSelection === expiryBucket(position);
        const exposureMatch = !portfolioExposureSelection || ((position.symbol || '').toUpperCase() === portfolioExposureSelection.symbol && (position.type || '').toLowerCase() === portfolioExposureSelection.type);
        return dteMatch && exposureMatch;
    });
    if (filteredPositions.length === 0) {
        container.innerHTML = `<p class="empty-state">${openPositionsData.length ? 'No open positions match this selection. Clear the exposure filters to see your full book.' : 'No open option positions right now. Your expired positions remain in History below.'}</p>`;
        return;
    }

    const total = filteredPositions.length;
    const totalPages = Math.ceil(total / OPEN_POSITIONS_PER_PAGE);
    openPositionsPage = Math.max(1, Math.min(openPositionsPage, totalPages));
    const start = (openPositionsPage - 1) * OPEN_POSITIONS_PER_PAGE;
    const pageData = filteredPositions.slice(start, start + OPEN_POSITIONS_PER_PAGE);

    let html = `
        <table id="current-open-positions-table" class="data-table">
            <thead>
                <tr>
                    <th data-sort-key="symbol">Symbol</th>
                    <th data-sort-key="strategy">Strategy</th>
                    <th data-sort-key="side">Side</th>
                    <th data-sort-key="type">Type</th>
                    <th data-sort-key="created">Created</th>
                    <th data-sort-key="expiry">Expiry</th>
                    <th data-sort-key="quantity">Quantity</th>
                    <th data-sort-key="strike">Strike</th>
                    <th data-sort-key="premium">Premium</th>
                    <th data-sort-key="apr">APR</th>
                    <th>At reference price</th>
                    <th data-sort-key="status">Status</th>
                </tr>
            </thead>
            <tbody>
    `;

    for (const pos of pageData) {
        html += `
            <tr>
                <td data-sort-key="symbol" data-sort-value="${pos.symbol || ''}">${pos.symbol || '—'}</td>
                <td data-sort-key="strategy" data-sort-value="${pos.strategy || ''}">${strategyBadge(pos)}</td>
                <td data-sort-key="side" data-sort-value="${pos.side || ''}">${sideBadge(pos.side)}</td>
                <td data-sort-key="type" data-sort-value="${pos.type || ''}">${pos.type || '—'}</td>
                <td data-sort-key="created" data-sort-value="${pos.created_at || ''}">${formatDateLabel(pos.created_at)}</td>
                <td data-sort-key="expiry" data-sort-value="${pos.expiry_date || ''}">${formatDateLabel(pos.expiry_date)}</td>
                <td data-sort-key="quantity" data-sort-value="${pos.quantity ?? ''}">${formatNumber(pos.quantity, 4)}</td>
                <td data-sort-key="strike" data-sort-value="${pos.strike ?? ''}">${formatStrike(pos.strike)}</td>
                <td data-sort-key="premium" data-sort-value="${pos.premium ?? ''}">${formatCurrency(pos.premium || 0)}</td>
                <td data-sort-key="apr" data-sort-value="${pos.apr ?? ''}">${formatPercentage(pos.apr)}</td>
                <td>${positionMoneyness(pos)}</td>
                <td data-sort-key="status" data-sort-value="${pos.status || ''}">${statusBadge(pos.status)}</td>
            </tr>
        `;
    }

    html += '</tbody></table>';

    if (totalPages > 1) {
        html += `
            <div class="pager">
                <button class="pager-btn" onclick="renderOpenPositionsPage(${openPositionsPage - 1})" ${openPositionsPage <= 1 ? 'disabled' : ''}>Prev</button>
                <span class="pager-info">Page ${openPositionsPage} of ${totalPages} (${total} positions)</span>
                <button class="pager-btn" onclick="renderOpenPositionsPage(${openPositionsPage + 1})" ${openPositionsPage >= totalPages ? 'disabled' : ''}>Next</button>
            </div>
        `;
    }

    container.innerHTML = html;
    setupSortableOpenPositionsTable();
}

let defaultAccount = '';
let currentAccount = '';
let walletAddresses = [];
let selectedWallet = 'all';
let accountInputEl = null;
let accountStatusEl = null;
let accountDisplayEl = null;
let splashScreenEl = null;
let mainContentEl = null;
let splashAccountInputEl = null;
let splashLaunchEl = null;
let splashTypingEl = null;
let splashErrorEl = null;
let splashTypingTimer = null;
let mainLoadingEl = null;
let accountChangeEl = null;
let accountFilterEl = null;
let accountRequest = null;
let renderedAccount = '';
let accountCheckedAt = null;
let accountEntryPreviousFocus = null;

function currentAccountRequest(request) {
    return !request || (request === accountRequest && request.address === currentAccount && !request.controller.signal.aborted);
}

function parseWalletAddresses(value) {
    const seen = new Set();
    return String(value || '')
        .split(/[\s,]+/)
        .map(address => address.trim())
        .filter(address => {
            const key = address.toLowerCase();
            if (!address || seen.has(key)) return false;
            seen.add(key);
            return true;
        });
}

function syncCurrentAccount() {
    currentAccount = selectedWallet === 'all'
        ? walletAddresses.join(',')
        : (walletAddresses.find(address => address.toLowerCase() === selectedWallet.toLowerCase()) || walletAddresses.join(','));
}

function saveWalletAddresses() {
    try {
        localStorage.setItem('dashboardAccounts', JSON.stringify(walletAddresses));
        localStorage.setItem('dashboardAccount', walletAddresses[0] || '');
    } catch (_) {
        // Ignore storage errors.
    }
}

function updateAccountFilter() {
    if (!accountFilterEl) return;
    const previous = selectedWallet;
    accountFilterEl.innerHTML = '';
    if (walletAddresses.length > 1) {
        const allOption = document.createElement('option');
        allOption.value = 'all';
        allOption.textContent = `All wallets (${walletAddresses.length})`;
        accountFilterEl.appendChild(allOption);
    }
    walletAddresses.forEach(address => {
        const option = document.createElement('option');
        option.value = address.toLowerCase();
        option.textContent = address;
        accountFilterEl.appendChild(option);
    });
    accountFilterEl.style.display = walletAddresses.length > 1 ? '' : 'none';
    selectedWallet = walletAddresses.length > 1 && previous === 'all'
        ? 'all'
        : (walletAddresses.some(address => address.toLowerCase() === previous.toLowerCase()) ? previous : (walletAddresses.length > 1 ? 'all' : (walletAddresses[0] || '')));
    accountFilterEl.value = selectedWallet === 'all' ? 'all' : selectedWallet.toLowerCase();
}

function buildUrl(path, params = {}) {
    const searchParams = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') {
            searchParams.set(key, value);
        }
    });
    const query = searchParams.toString();
    return query ? `${path}?${query}` : path;
}

function fetchWithAccount(path, params = {}, request = null) {
    const finalParams = { ...params };
    const address = request ? request.address : currentAccount;
    if (address) {
        finalParams.address = address;
    }
    return fetch(buildUrl(path, finalParams), request ? { signal: request.controller.signal } : undefined);
}

function renderAccountIdentity(address, chainIds = []) {
    const combined = walletAddresses.length > 1 && selectedWallet === 'all';
    if (accountDisplayEl) {
        accountDisplayEl.textContent = combined ? `${walletAddresses.length} wallets combined` : (address || 'Not set');
        if (!combined && /^0x[0-9a-f]{40}$/i.test(address)) {
            const link = document.createElement('a');
            const ethereumOnly = chainIds.includes(1) && !chainIds.includes(999);
            const explorer = ethereumOnly ? 'Etherscan' : 'HyperEVMScan';
            link.href = (ethereumOnly ? 'https://etherscan.io/address/' : 'https://hyperevmscan.io/address/') + address;
            link.textContent = address;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.setAttribute('aria-label', `View ${address} on ${explorer} (opens in a new tab)`);
            link.title = 'View on ' + explorer;
            accountDisplayEl.replaceChildren(link);
        }
    }
}

function updateAccountUI(address) {
    renderAccountIdentity(address);
    const accountBar = document.querySelector('.account-bar');
    if (accountBar) {
        accountBar.classList.toggle('needs-wallet', !address);
    }
    if (accountInputEl && document.activeElement !== accountInputEl) {
        accountInputEl.value = walletAddresses.join(', ');
    }
    updateAccountFilter();
}

function setAccountStatus(message = '', isError = false) {
    if (!accountStatusEl) return;
    accountStatusEl.textContent = message || '';
    accountStatusEl.style.color = isError ? '#ba7068' : '#6b7387';
}

let positionsAssetSummary = [];
let openPositionsData = [];
let openPositionsPage = 1;
const OPEN_POSITIONS_PER_PAGE = 5;

// Simple positions data cache for health/PnL rendering
const _positions_cache = new Map();
let selectedAssetSymbol = null;
let selectedAssetExpiry = '';
let portfolioDteSelection = '';
let portfolioExposureSelection = null;
let portfolioSelectionAccount = '';
let historyDataCache = null;
let historyDataTimestamp = null;
let historyModalInitialized = false;

function getTokenClass(token) {
    return token.toLowerCase();
}

// Load positions
async function loadPositions(request = null) {
    const loading = document.getElementById('positions-loading');
    const content = document.getElementById('positions-content');
    const error = document.getElementById('positions-error');
    const notConfigured = document.getElementById('positions-not-configured');
    const previousAsset = selectedAssetSymbol;
    if (portfolioSelectionAccount !== currentAccount) {
        portfolioSelectionAccount = currentAccount;
        portfolioDteSelection = '';
        portfolioExposureSelection = null;
    }

    loading.style.display = 'block';
    if (error) error.style.display = 'none';

    try {
        const response = await fetchWithAccount('/api/positions', {}, request);
        const data = await response.json();
        if (!currentAccountRequest(request)) return false;

        loading.style.display = 'none';

        if (!response.ok || !data.success) {
            error.textContent = data.error || 'Failed to load positions';
            error.style.display = 'block';
            return false;
        }

        notConfigured.style.display = 'none';
        error.style.display = 'none';
        if (Array.isArray(data.accounts) && data.accounts.length && walletAddresses.length === 0) {
            walletAddresses = data.accounts;
            syncCurrentAccount();
            saveWalletAddresses();
            updateAccountUI(currentAccount);
        }
        const positions = data.positions || {};
        const openPositions = positions.open_positions || [];
        const assetSummary = positions.asset_summary || [];
        const summary = positions.summary || {};

        let html = '';

        const openTotalCount = summary.open_count || openPositions.length;
        const openTitleCount = openPositions.length === openTotalCount
            ? openPositions.length
            : `${openPositions.length} of ${openTotalCount}`;

        html += `
            <div id="positions-detail" class="positions-detail" style="display:none;" aria-label="Account position detail panel">
                <div class="positions-detail-header">
                    <div>
                        <div class="sidepanel-eyebrow">Account Asset</div>
                        <h3 id="positions-detail-title">Asset Detail</h3>
                    </div>
                    <button id="positions-detail-close" class="detail-close">Close</button>
                </div>
                <div class="positions-detail-body">
                <div id="positions-detail-filters" class="positions-detail-filters"></div>
                <div id="positions-detail-summary" class="positions-detail-summary"></div>
                <div id="positions-heatmap" class="positions-heatmap"></div>
                <div id="positions-detail-table" class="positions-detail-table"></div>
                </div>
            </div>
        `;

        if (openPositions.length) {
            html += `<details id="portfolio-open-records" class="analysis-records"><summary>Inspect open positions <span>${openTitleCount}</span></summary>`;
            if (assetSummary.length) {
                html += '<p class="records-label">Inspect an asset</p><div class="portfolio-assets">';
                for (const asset of assetSummary) {
                    const symbol = historyText(asset.symbol);
                    html += `<button class="asset-card" type="button" data-asset="${historyText(assetSummaryKey(asset))}">${symbol} ${historyText(asset.chain_name || '')} <span>${formatNumber(asset.count, 0)}</span></button>`;
                }
                html += '</div>';
            }
            html += '<div id="open-positions-container" class="records-table"></div></details>';
        }

        content.innerHTML = html;
        content.style.display = 'block';

        positionsAssetSummary = assetSummary;
        openPositionsData = openPositions;
        openPositionsPage = 1;
        renderOpenPositionsPage();
        setupAssetSummaryHandlers();

        // Cache for portfolio health rendering
        _positions_cache.set(currentAccount.toLowerCase(), {
            open_positions: openPositions,
            summary: summary,
            asset_summary: assetSummary,
        });

        if (previousAsset && assetSummary.some(a => assetSummaryKey(a) === previousAsset)) {
            showAssetPositions(previousAsset);
        } else {
            selectedAssetSymbol = null;
            selectedAssetExpiry = '';
            const detail = document.getElementById('positions-detail');
            if (detail) {
                detail.classList.remove('is-open');
                detail.style.display = 'none';
            }
            document.body.classList.remove('sidepanel-open');
        }
        return true;
    } catch (err) {
        if (!currentAccountRequest(request)) return false;
        loading.style.display = 'none';
        error.textContent = 'Error loading positions: ' + err.message;
        error.style.display = 'block';
        return false;
    }
}

// Load history
async function loadHistory(request = null) {
    const loading = document.getElementById('history-loading');
    const content = document.getElementById('history-content');
    const error = document.getElementById('history-error');
    const notConfigured = document.getElementById('history-not-configured');
    const detailButton = document.getElementById('history-detail-button');
    if (!historyDataCache) loading.style.display = 'block';
    error.style.display = 'none';

    if (detailButton && !historyDataCache) {
        detailButton.disabled = true;
        detailButton.textContent = '🔍 Deep Dive (Loading...)';
    }
    try {
        const response = await fetchWithAccount('/api/history', {}, request);
        const data = await response.json();
        if (!currentAccountRequest(request)) return false;

        loading.style.display = 'none';

        if (!response.ok || !data.success) {
            error.textContent = data.error || 'Failed to load history';
            error.style.display = 'block';
            return false;
        }

        notConfigured.style.display = 'none';
        error.style.display = 'none';

        if (Array.isArray(data.accounts) && data.accounts.length && walletAddresses.length === 0) {
            walletAddresses = data.accounts;
            syncCurrentAccount();
            saveWalletAddresses();
            updateAccountUI(currentAccount);
        }

        const history = data.history || {};
        const expiredPositions = history.expired_positions || [];
        historyDataCache = history;
        historyDataTimestamp = new Date();

        // Deep dive is now rendered inline — no button needed
        if (detailButton) {
            detailButton.style.display = 'none';
        }

        let html = '';

        html += `<div class="chart-card" style="margin: 0 0 12px; width:100%;"><h3 class="subsection-title">Settlement mix by asset <span class="heading-detail">share of recorded strike notional · all loaded history</span></h3><div id="history-outcome-chart" class="chart-container rysk-chart" style="height:240px"></div><label>Asset outcome <select id="history-outcome-select"><option value="">All historical outcomes</option></select></label><button id="history-outcome-clear" class="rysk-chart-control" type="button" hidden>Clear selection</button><div id="history-outcome-selection" class="selection-chips" aria-live="polite"></div></div>`;
        html += `
            <div id="history-apr-chart" class="chart-card" style="display:none; margin-top: 0; margin-bottom: 10px; width:100%;">
                <h3 class="subsection-title" id="history-apr-chart-title">APR Scatter</h3>
                <div id="history-apr-chart-plot" style="height:320px; width:100%;"></div>
            </div>
            <div id="expired-section" class="records-table"></div>
        `;

        content.innerHTML = html;
        content.style.display = 'block';
        renderHistoryOutcomeComposition(expiredPositions);
        setupHistoryExplorer(expiredPositions);
        // Outcome filtering is owned by the composition chart/select so the
        // table and APR scatter always share one selection source.
        renderDeepDiveInline(history);
        return true;
    } catch (err) {
        if (!currentAccountRequest(request)) return false;
        loading.style.display = 'none';
        error.textContent = 'Error loading history: ' + err.message;
        error.style.display = 'block';
        if (detailButton) {
            detailButton.disabled = true;
            detailButton.textContent = '🔍 Deep Dive (Error)';
        }
        return false;
    }
}

const defaultHistoryFilters = () => ({ asset: '', outcome: '', type: '', days: 0, sort: 'recent' });
let historyFilters = defaultHistoryFilters();
let historyPage = 1;

function historyText(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

function historyOutcome(position) {
    const outcome = String(position.outcome || '').toLowerCase();
    return ['assigned', 'returned'].includes(outcome) ? outcome : 'pending';
}

function historyExpiryTime(position) {
    const seconds = Number(position.expiry);
    if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
    const date = Date.parse(position.expiry_date || '');
    return Number.isFinite(date) ? date : null;
}

function filterWalletHistory(positions, filters = historyFilters, now = Date.now()) {
    const days = Number(filters.days) || 0;
    const rows = positions.filter(position => {
        const expiry = historyExpiryTime(position);
        return (!filters.asset || String(position.symbol || '').toUpperCase() === filters.asset)
            && (!filters.outcome || historyOutcome(position) === filters.outcome)
            && (!filters.type || String(position.type || '').toLowerCase() === filters.type)
            && (!days || (expiry !== null && expiry >= now - days * 86400000 && expiry <= now));
    });
    const number = value => value !== null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : -Infinity;
    return rows.sort((a, b) => {
        if (filters.sort === 'premium' || filters.sort === 'apr') {
            const order = number(b[filters.sort]) - number(a[filters.sort]);
            if (order && !Number.isNaN(order)) return order;
        }
        const left = historyExpiryTime(a), right = historyExpiryTime(b);
        if (left === null) return right === null ? 0 : 1;
        if (right === null) return -1;
        return filters.sort === 'oldest' ? left - right : right - left;
    });
}

function historyFiltersActive() {
    return Boolean(historyFilters.asset || historyFilters.outcome || historyFilters.type || historyFilters.days || historyFilters.sort !== 'recent');
}

function renderWalletHistory() {
    const positions = historyDataCache?.expired_positions || [];
    const filtered = filterWalletHistory(positions);
    const filters = { asset: 'asset', outcome: 'outcome', type: 'type', days: 'days', sort: 'sort' };
    Object.entries(filters).forEach(([id, key]) => {
        const control = document.getElementById(`history-filter-${id}`);
        if (control) control.value = String(historyFilters[key]);
    });
    const summary = document.getElementById('history-filter-summary');
    if (summary) summary.textContent = `${filtered.length.toLocaleString()} of ${positions.length.toLocaleString()} loaded expired positions${historyDataTimestamp ? ` · checked ${historyDataTimestamp.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}`;
    const clear = document.getElementById('history-filters-clear');
    if (clear) clear.hidden = !historyFiltersActive();
    const exportButton = document.getElementById('history-export');
    if (exportButton) exportButton.disabled = !filtered.length;
    renderExpiredSection(filtered, { ...(historyDataCache?.summary || {}), expired_count: positions.length }, null, historyPage);
    renderAprChart(filtered, null);
}

function setupHistoryExplorer(positions) {
    const toolbar = document.getElementById('portfolio-history-toolbar');
    if (toolbar) toolbar.hidden = false;
    const asset = document.getElementById('history-filter-asset');
    const assets = [...new Set(positions.map(position => String(position.symbol || '').toUpperCase()).filter(Boolean))].sort();
    if (asset) asset.innerHTML = `<option value="">All assets</option>${assets.map(symbol => `<option value="${historyText(symbol)}">${historyText(symbol)}</option>`).join('')}`;
    ['asset', 'outcome', 'type', 'days', 'sort'].forEach(key => {
        const control = document.getElementById(`history-filter-${key}`);
        if (control) control.onchange = () => {
            historyFilters[key] = key === 'days' ? Number(control.value) : control.value;
            historyPage = 1;
            renderHistoryOutcomeComposition(positions);
            renderWalletHistory();
        };
    });
    const clear = document.getElementById('history-filters-clear');
    if (clear) clear.onclick = () => {
        historyFilters = defaultHistoryFilters(); historyPage = 1;
        renderHistoryOutcomeComposition(positions); renderWalletHistory();
    };
    const exportButton = document.getElementById('history-export');
    if (exportButton) exportButton.onclick = exportWalletHistory;
    renderWalletHistory();
}

function walletHistoryCsv(positions) {
    // Keep addresses and transaction identifiers out of a routine export.
    const columns = ['Trade date (UTC)', 'Expiry date (UTC)', 'Asset', 'Chain', 'Strategy', 'Side', 'Type', 'Quantity', 'Strike (USD)', 'Premium (USD)', 'Entry APR (%)', 'Outcome', 'Expiry price (USD)'];
    const quote = value => {
        let text = String(value ?? '');
        // Spreadsheet formulas are untrusted even when they come from an API.
        if (typeof value === 'string' && /^[\s]*[=+\-@]/.test(text)) text = "'" + text;
        return `"${text.replace(/"/g, '""')}"`;
    };
    const rows = positions.map(position => [position.created_at_iso || position.created_at, position.expiry_date, position.symbol, position.chain_name || position.chain_id, position.strategy, position.side, position.type, position.quantity, position.strike, position.premium, position.apr, position.outcome || 'Pending / unknown', position.expiry_price]);
    return [columns, ...rows].map(row => row.map(quote).join(',')).join('\r\n');
}

function exportWalletHistory() {
    const positions = filterWalletHistory(historyDataCache?.expired_positions || []);
    if (!positions.length) return;
    const url = URL.createObjectURL(new Blob(['\ufeff' + walletHistoryCsv(positions)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `rysk-option-history-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderHistoryOutcomeComposition(expiredPositions) {
    const api = window.RyskCharts;
    if (!api) return;
    const byAsset = {};
    expiredPositions.forEach(position => {
        const symbol = (position.symbol || 'Unknown').toUpperCase();
        const outcome = String(position.outcome || 'Pending/unknown').toLowerCase();
        const key = outcome === 'returned' ? 'returned' : outcome === 'assigned' ? 'assigned' : 'pending';
        const entry = byAsset[symbol] || (byAsset[symbol] = { returned: 0, assigned: 0, pending: 0 });
        entry[key] += Number(position.notional || 0);
    });
    const assets = Object.keys(byAsset).sort();
    if (!assets.length) { api.empty('history-outcome-chart', 'No historical outcomes yet.'); return; }
    const select = document.getElementById('history-outcome-select');
    select.innerHTML = `<option value="">All historical outcomes</option>${assets.flatMap(symbol => ['returned', 'assigned', 'pending'].map(outcome => `<option value="${symbol}|${outcome}">${symbol} · ${outcome === 'pending' ? 'Pending / unknown' : outcome}</option>`)).join('')}`;
    select.value = historyFilters.asset && historyFilters.outcome ? `${historyFilters.asset}|${historyFilters.outcome}` : '';
    const percent = key => assets.map(symbol => { const total = Object.values(byAsset[symbol]).reduce((a, b) => a + b, 0); return total ? byAsset[symbol][key] / total * 100 : 0; });
    const drawHistoryComposition = () => api.render('history-outcome-chart', [
        { type: 'bar', name: 'Returned', x: assets, y: percent('returned'), customdata: assets, marker: { color: assets.map(symbol => select.value === `${symbol}|returned` ? '$highlight' : '$forest') }, hovertemplate: '%{x}<br>Returned: %{y:.1f}%<extra></extra>' },
        { type: 'bar', name: 'Assigned', x: assets, y: percent('assigned'), customdata: assets, marker: { color: assets.map(symbol => select.value === `${symbol}|assigned` ? '$highlight' : '$put') }, hovertemplate: '%{x}<br>Assigned: %{y:.1f}%<extra></extra>' },
        { type: 'bar', name: 'Pending / unknown', x: assets, y: percent('pending'), customdata: assets, marker: { color: assets.map(symbol => select.value === `${symbol}|pending` ? '$highlight' : '$muted') }, hovertemplate: '%{x}<br>Pending / unknown: %{y:.1f}%<extra></extra>' },
    ], { barmode: 'stack', margin: { l: 48, r: 12, t: 8, b: 42 }, height: 240, yaxis: { title: 'Historical notional (%)', range: [0, 100], ticksuffix: '%' }, legend: { orientation: 'h' } });
    drawHistoryComposition();
    const apply = value => {
        drawHistoryComposition();
        const [symbol, outcome] = value ? value.split('|') : ['', ''];
        const selected = document.getElementById('history-outcome-selection');
        historyFilters.asset = symbol; historyFilters.outcome = outcome; historyPage = 1;
        if (selected) selected.innerHTML = value ? `<span class="selection-chip">${historyText(symbol)} · ${historyText(outcome)} </span>` : '';
        document.getElementById('history-outcome-clear').hidden = !value;
        renderWalletHistory();
    };
    select.onchange = () => apply(select.value);
    document.getElementById('history-outcome-clear').onclick = () => { select.value = ''; apply(''); };
    document.getElementById('history-outcome-clear').hidden = !select.value;
    const selectionLabel = document.getElementById('history-outcome-selection');
    if (selectionLabel) selectionLabel.textContent = select.value ? `${historyFilters.asset} · ${historyFilters.outcome}` : '';
    api.bindClick('history-outcome-chart', event => { const symbol = event?.points?.[0]?.customdata, outcome = event?.points?.[0]?.data?.name?.toLowerCase().replace(' / unknown', '') || ''; if (!symbol) return; const value = `${symbol}|${outcome === 'pending' ? 'pending' : outcome}`; select.value = select.value === value ? '' : value; apply(select.value); });
}

function buildExpiredSection(expiredPositions, summary, filterSymbol = null, page = 1, pageSize = 5) {
    const totalCount = summary.expired_count || expiredPositions.length;
    const symbolUpper = filterSymbol ? String(filterSymbol).toUpperCase() : null;
    const filtered = symbolUpper
        ? expiredPositions.filter(pos => (pos.symbol || '').toUpperCase() === symbolUpper)
        : expiredPositions;

    const filteredCount = filtered.length;
    const titleCount = filteredCount === totalCount
        ? filteredCount
        : `${filteredCount} of ${totalCount}${symbolUpper ? ` · ${symbolUpper}` : ''}`;

    if (filteredCount === 0) {
        return `<h3 class="subsection-title">Expired Option Positions (${titleCount})</h3><div class="empty-state portfolio-history-empty"><strong>${historyFiltersActive() ? 'No positions match this selection.' : 'Your history is just getting started.'}</strong><p>${historyFiltersActive() ? 'Clear the filters or choose another expiry window to explore more history.' : 'Expired positions and settlement outcomes appear here. Open positions are shown above.'}</p></div>`;
    }

    const totalPages = Math.max(1, Math.ceil(filteredCount / pageSize));
    const currentPage = Math.min(Math.max(page, 1), totalPages);
    const startIdx = (currentPage - 1) * pageSize;
    const endIdx = Math.min(startIdx + pageSize, filteredCount);
    const pageData = filtered.slice(startIdx, endIdx);

    let html = `<h3 class="subsection-title">Expired Option Positions (${titleCount})</h3>`;

    if (totalPages > 1) {
        html += `
            <div class="pager">
                <button class="pager-btn" data-page="${currentPage - 1}" ${currentPage === 1 ? 'disabled' : ''}>Prev</button>
                <span class="pager-info">Page ${currentPage} / ${totalPages}</span>
                <button class="pager-btn" data-page="${currentPage + 1}" ${currentPage === totalPages ? 'disabled' : ''}>Next</button>
            </div>
        `;
    }

    html += `
        <div class="table-scroll"><table class="data-table">
            <thead>
                <tr>
                    <th>Date</th>
                    <th>Symbol</th>
                    <th>Strategy</th>
                    <th>Type</th>
                    <th>Side</th>
                    <th>Quantity</th>
                    <th>Strike</th>
                    <th>Premium</th>
                    <th>Outcome</th>
                    <th>APR</th>
                    <th>Expiry</th>
                </tr>
            </thead>
            <tbody>
    `;

    for (const position of pageData) {
        let outcomeHtml = formatPositionOutcome(position);
        if (position.expiry_price !== null && position.expiry_price !== undefined) {
            const expiryDecimals = position.expiry_price >= 1000 ? 0 : position.expiry_price >= 1 ? 2 : 6;
            outcomeHtml += `<div class="table-subtext">Expiry ${formatCurrency(position.expiry_price, expiryDecimals)}</div>`;
        }

        html += `
            <tr>
                <td>${formatDateLabel(position.created_at)}</td>
                <td>${position.symbol || '—'}</td>
                <td>${strategyBadge(position)}</td>
                <td>${position.type || '—'}</td>
                <td>${sideBadge(position.side)}</td>
                <td>${formatNumber(position.quantity, 4)}</td>
                <td>${formatStrike(position.strike)}</td>
                <td>${formatCurrency(position.premium || 0)}</td>
                <td>${outcomeHtml}</td>
                <td>${formatPercentage(position.apr)}</td>
                <td>${formatDateLabel(position.expiry_date)} ${statusBadge(position.status)}</td>
            </tr>
        `;
    }

    html += '</tbody></table></div>';

    if (totalPages > 1) {
        html += `
            <div class="pager bottom">
                <button class="pager-btn" data-page="${currentPage - 1}" ${currentPage === 1 ? 'disabled' : ''}>Prev</button>
                <span class="pager-info">Page ${currentPage} / ${totalPages}</span>
                <button class="pager-btn" data-page="${currentPage + 1}" ${currentPage === totalPages ? 'disabled' : ''}>Next</button>
            </div>
        `;
    }

    return html;
}

function renderExpiredSection(expiredPositions, summary, filterSymbol = null, page = 1) {
    const container = document.getElementById('expired-section');
    if (!container) return;
    historyPage = Math.min(Math.max(page, 1), Math.max(1, Math.ceil(expiredPositions.length / 5)));
    container.innerHTML = buildExpiredSection(expiredPositions, summary, filterSymbol, page);

    // Attach pager handlers
    container.querySelectorAll('.pager-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const targetPage = Number(btn.getAttribute('data-page'));
            if (!Number.isFinite(targetPage)) return;
            renderExpiredSection(expiredPositions, summary, filterSymbol, targetPage);
        });
    });
}

function renderAprChart(expiredPositions, filterSymbol = null) {
    const container = document.getElementById('history-apr-chart');
    const plot = document.getElementById('history-apr-chart-plot');
    const titleEl = document.getElementById('history-apr-chart-title');
    if (!container || !plot || !titleEl || typeof Plotly === 'undefined') return;

    const symbolUpper = filterSymbol ? String(filterSymbol).toUpperCase() : null;
    const filtered = symbolUpper
        ? expiredPositions.filter(pos => (pos.symbol || '').toUpperCase() === symbolUpper)
        : expiredPositions;

    if (!filtered.length) {
        container.style.display = 'none';
        return;
    }

    container.style.display = 'block';
    plot.style.width = '100%';
    titleEl.textContent = `APR Scatter${symbolUpper ? ` — ${symbolUpper}` : ''}`;

    const points = [];
    let maxNotional = 0;
    filtered.forEach(pos => {
        if (pos.apr === null || pos.apr === undefined) return;
        const apr = Number(pos.apr);
        const date = pos.created_at || pos.created_at_iso || '';
        const notional = Number(pos.notional || ((pos.quantity || 0) * (pos.strike || 0)));
        maxNotional = Math.max(maxNotional, notional);
        points.push({
            x: date,
            y: apr,
            notional,
            symbol: pos.symbol || '—',
            strike: pos.strike,
            qty: pos.quantity,
            premium: pos.premium,
            outcome: pos.outcome || '—',
            expiry: pos.expiry_date || '',
        });
    });

    // Keep date axis stable and full-range on first render.
    points.sort((a, b) => {
        const ta = Date.parse(a.x) || 0;
        const tb = Date.parse(b.x) || 0;
        return ta - tb;
    });

    if (!points.length) {
        container.style.display = 'none';
        return;
    }

    const sizes = points.map(p => {
        if (maxNotional <= 0) return 8;
        const ratio = p.notional / maxNotional;
        return Math.max(8, Math.min(28, 6 + ratio * 22));
    });
    const opacities = points.map(p => {
        if (maxNotional <= 0) return 0.6;
        const ratio = p.notional / maxNotional;
        return Math.max(0.5, Math.min(0.9, 0.5 + ratio * 0.4));
    });

    const hover = points.map(p => {
        return [
            `Symbol: ${p.symbol}`,
            `Date: ${p.x}`,
            `APR: ${formatPercentage(p.y)}`,
            `Notional: ${formatCurrency(p.notional || 0)}`,
            `Strike: ${formatStrike(p.strike || 0)}`,
            `Qty: ${formatNumber(p.qty, 4)}`,
            `Premium: ${formatCurrency(p.premium || 0)}`,
            `Outcome: ${p.outcome}`,
            `Expiry: ${p.expiry}`
        ].join('<br>');
    });

    const trace = {
        type: 'scatter',
        mode: 'markers',
        x: points.map(p => p.x),
        y: points.map(p => p.y),
        marker: {
            color: '#67997e',
            size: sizes,
            opacity: opacities
        },
        text: hover,
        hovertemplate: '%{text}<extra></extra>',
        name: 'APR'
    };

    const avgApr = points.reduce((sum, p) => sum + p.y, 0) / points.length;

    const theme = getPlotlyTheme();
    const layout = {
        autosize: true,
        plot_bgcolor: 'rgba(0,0,0,0)',
        paper_bgcolor: 'rgba(0,0,0,0)',
        font: { color: theme.fontColor, family: 'DM Sans, sans-serif' },
        margin: { l: 60, r: 20, t: 30, b: 60 },
        xaxis: {
            title: 'Date',
            color: '#5e6878',
            gridcolor: theme.gridColor,
            type: 'date'
        },
        yaxis: {
            title: 'APR (%)',
            color: '#5e6878',
            gridcolor: theme.gridColor
        },
        showlegend: true,
        legend: {
            bgcolor: 'rgba(0,0,0,0)',
            bordercolor: theme.gridColor,
            borderwidth: 1,
            font: { color: theme.fontColor }
        }
    };

    Plotly.newPlot(plot, [trace, {
        type: 'scatter',
        mode: 'lines',
        x: [points[0].x, points[points.length - 1].x],
        y: [avgApr, avgApr],
        line: { color: '#b48c52', dash: 'dash' },
        name: `Avg APR ${formatPercentage(avgApr)}`
    }], layout, { displayModeBar: false, responsive: true }).then(() => {
        Plotly.Plots.resize(plot);
    });
}

function initHistoryModal() {
    if (historyModalInitialized) return;
    const modal = document.getElementById('history-modal');
    const openButton = document.getElementById('history-detail-button');
    const closeButton = document.getElementById('history-modal-close');
    const updatedLabel = document.getElementById('history-modal-updated');

    if (!modal || !openButton || !closeButton) {
        return;
    }

    historyModalInitialized = true;

    const closeModal = () => {
        modal.style.display = 'none';
    };

    openButton.addEventListener('click', () => {
        if (!historyDataCache) return;
        renderHistoryModalContent(historyDataCache);
        if (updatedLabel && historyDataTimestamp) {
            updatedLabel.textContent = `Updated ${historyDataTimestamp.toLocaleString()}`;
        }
        modal.style.display = 'flex';
    });

    closeButton.addEventListener('click', closeModal);

    modal.addEventListener('click', (event) => {
        if (event.target === modal) {
            closeModal();
        }
    });

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && modal.style.display === 'flex') {
            closeModal();
        }
    });
}

function renderHistoryModalContent(history) {
    const body = document.getElementById('history-modal-body');
    if (!body) return;

    const summary = history.summary || {};
    const expiredPositions = history.expired_positions || [];
    const assetOutcomes = summary.asset_outcomes || [];
    const totalPositions = summary.expired_count || expiredPositions.length || 0;
    const assignedCount = summary.assigned_count || 0;
    const returnedCount = summary.returned_count || 0;
    const unknownCount = summary.unknown_count != null
        ? Number(summary.unknown_count)
        : Math.max(totalPositions - (assignedCount + returnedCount), 0);
    const assignmentRate = totalPositions ? (assignedCount / totalPositions) * 100 : 0;
    const returnRate = totalPositions ? (returnedCount / totalPositions) * 100 : 0;
    const avgPremiumPerPosition = totalPositions ? (summary.net_premium || 0) / totalPositions : 0;

    const aprValues = expiredPositions
        .map(p => (p.apr !== null && p.apr !== undefined) ? Number(p.apr) : null)
        .filter(v => v !== null && !Number.isNaN(v));
    const avgApr = aprValues.length ? aprValues.reduce((acc, val) => acc + val, 0) / aprValues.length : null;
    const maxApr = aprValues.length ? Math.max(...aprValues) : null;
    const minApr = aprValues.length ? Math.min(...aprValues) : null;

    const premiumValues = expiredPositions.map(p => Number(p.premium || 0));
    const maxPremium = premiumValues.length ? Math.max(...premiumValues) : 0;
    const totalPremium = summary.net_premium != null
        ? Number(summary.net_premium)
        : premiumValues.reduce((acc, val) => acc + val, 0);

    const assignedNotional = summary.assigned_notional_total || 0;
    const avgAssignmentNotional = assignedCount ? assignedNotional / assignedCount : 0;

    const expiryMap = new Map();
    const outcomeCounts = { Assigned: 0, Returned: 0, Unknown: 0 };

    expiredPositions.forEach((position) => {
        const expiryKey = position.expiry_date || 'Unknown';
        const outcome = (position.outcome || 'Unknown');
        const entry = expiryMap.get(expiryKey) || {
            expiry: expiryKey,
            total: 0,
            assigned: 0,
            returned: 0,
            premiumTotal: 0,
            quantityTotal: 0,
            notionalTotal: 0,
            aprSum: 0,
            aprCount: 0,
            strikeSum: 0,
            strikeCount: 0,
            expiryPriceSum: 0,
            expiryPriceCount: 0
        };

        entry.total += 1;
        entry.premiumTotal += Number(position.premium || 0);
        entry.quantityTotal += Number(position.quantity || 0);
        entry.notionalTotal += Number(position.notional || (position.quantity || 0) * (position.strike || 0));

        if (outcome === 'Assigned') {
            entry.assigned += 1;
        } else if (outcome === 'Returned') {
            entry.returned += 1;
        }

        outcomeCounts[outcome] = (outcomeCounts[outcome] || 0) + 1;

        if (position.apr !== null && position.apr !== undefined) {
            entry.aprSum += Number(position.apr);
            entry.aprCount += 1;
        }

        if (position.strike !== null && position.strike !== undefined) {
            entry.strikeSum += Number(position.strike);
            entry.strikeCount += 1;
        }

        if (position.expiry_price !== null && position.expiry_price !== undefined) {
            entry.expiryPriceSum += Number(position.expiry_price);
            entry.expiryPriceCount += 1;
        }

        expiryMap.set(expiryKey, entry);
    });

    const expirySummary = Array.from(expiryMap.values()).sort((a, b) => {
        const aTime = Date.parse(a.expiry) || 0;
        const bTime = Date.parse(b.expiry) || 0;
        return bTime - aTime;
    });

    const topPremiumPositions = [...expiredPositions]
        .sort((a, b) => (Number(b.premium || 0) - Number(a.premium || 0)))
        .slice(0, 5);

    const topAprPositions = [...expiredPositions]
        .filter(p => p.apr !== null && p.apr !== undefined)
        .sort((a, b) => Number(b.apr) - Number(a.apr))
        .slice(0, 5);

    let html = '';

    html += '<div class="modal-section">';
    html += '<h3>Performance Overview</h3>';
    html += '<div class="summary-grid modal-grid">';
    html += `<div class="summary-card"><span class="summary-label">Expired Positions</span><span class="summary-value">${formatNumber(totalPositions, 0)}</span><span class="summary-subtext">Total tracked legs</span></div>`;
    html += `<div class="summary-card"><span class="summary-label">Assignment Rate</span><span class="summary-value">${formatPercentage(assignmentRate, 2)}</span><span class="summary-subtext">${formatNumber(assignedCount, 0)} assigned legs</span></div>`;
    html += `<div class="summary-card"><span class="summary-label">Return Rate</span><span class="summary-value">${formatPercentage(returnRate, 2)}</span><span class="summary-subtext">${formatNumber(returnedCount, 0)} returned legs</span></div>`;
    html += `<div class="summary-card"><span class="summary-label">Premium Collected</span><span class="summary-value">${formatCurrency(totalPremium)}</span><span class="summary-subtext">Avg ${formatCurrency(avgPremiumPerPosition)}</span></div>`;
    html += `<div class="summary-card"><span class="summary-label">Avg APR</span><span class="summary-value">${avgApr !== null ? formatPercentage(avgApr) : '—'}</span><span class="summary-subtext">Low ${minApr !== null ? formatPercentage(minApr) : '—'} · High ${maxApr !== null ? formatPercentage(maxApr) : '—'}</span></div>`;
    html += `<div class="summary-card"><span class="summary-label">Largest Premium</span><span class="summary-value">${formatCurrency(maxPremium)}</span><span class="summary-subtext">Across ${formatNumber(topPremiumPositions.length, 0)} top trades</span></div>`;
    html += `<div class="summary-card"><span class="summary-label">Assigned Notional</span><span class="summary-value">${formatCurrency(assignedNotional)}</span><span class="summary-subtext">Avg ${formatCurrency(avgAssignmentNotional || 0)}</span></div>`;
    html += '</div>';
    html += '</div>';

    if (assetOutcomes.length > 0) {
        html += '<div class="modal-section">';
        html += '<h3>By Asset</h3>';
        html += '<div class="modal-table-wrapper">';
        html += '<table class="data-table">';
        html += '<thead><tr><th>Asset</th><th>Expired</th><th>Assigned</th><th>Returned</th><th>Assignment Rate</th><th>Premium</th><th>Total Notional</th><th>Assigned Notional</th><th>Assigned %</th><th>Avg Assign Strike</th><th>Avg Expiry Px (Assigned)</th><th>Avg Expiry Px (Returned)</th></tr></thead>';
        html += '<tbody>';
        for (const outcome of assetOutcomes) {
            const assetTotal = outcome.total_positions || 0;
            const assetAssigned = outcome.assigned_count || 0;
            const assetReturned = outcome.returned_count || 0;
            const assetAssignmentRate = assetTotal ? (assetAssigned / assetTotal) * 100 : 0;
            const avgAssignStrike = outcome.avg_assignment_price || 0;
            const avgAssignExpiry = outcome.avg_assigned_expiry || null;
            const avgReturnedExpiry = outcome.avg_returned_expiry || null;
            const premiumTotal = outcome.premium_total || 0;
            const totalNotional = outcome.total_notional || 0;
            const assignedNotional = outcome.assigned_notional || 0;
            const assignedPct = totalNotional ? (assignedNotional / totalNotional) * 100 : 0;

            const assignStrikeDecimals = avgAssignStrike > 1000 ? 0 : avgAssignStrike > 1 ? 2 : 6;
            const assignExpiryDecimals = avgAssignExpiry && avgAssignExpiry > 1000 ? 0 : avgAssignExpiry && avgAssignExpiry > 1 ? 2 : 6;
            const returnedExpiryDecimals = avgReturnedExpiry && avgReturnedExpiry > 1000 ? 0 : avgReturnedExpiry && avgReturnedExpiry > 1 ? 2 : 6;

            html += '<tr>';
            html += `<td><span class="token-badge ${getTokenClass(outcome.symbol)}">${outcome.symbol}</span></td>`;
            html += `<td>${formatNumber(assetTotal, 0)}</td>`;
            html += `<td>${formatNumber(assetAssigned, 0)}</td>`;
            html += `<td>${formatNumber(assetReturned, 0)}</td>`;
            html += `<td>${formatPercentage(assetAssignmentRate)}</td>`;
            html += `<td>${formatCurrency(premiumTotal)}</td>`;
            html += `<td>${formatCurrency(totalNotional)}</td>`;
            html += `<td>${formatCurrency(assignedNotional)}</td>`;
            html += `<td>${formatPercentage(assignedPct)}</td>`;
            html += `<td>${avgAssignStrike ? formatCurrency(avgAssignStrike, assignStrikeDecimals) : '—'}</td>`;
            html += `<td>${avgAssignExpiry ? formatCurrency(avgAssignExpiry, assignExpiryDecimals) : '—'}</td>`;
            html += `<td>${avgReturnedExpiry ? formatCurrency(avgReturnedExpiry, returnedExpiryDecimals) : '—'}</td>`;
            html += '</tr>';
        }
        html += '</tbody></table>';
        html += '</div>';
        html += '</div>';
    }

    if (expirySummary.length > 0) {
        html += '<div class="modal-section">';
        html += '<h3>By Expiry</h3>';
        html += '<div class="modal-table-wrapper">';
        html += '<table class="data-table">';
        html += '<thead><tr><th>Expiry</th><th>Positions</th><th>Assigned</th><th>Returned</th><th>Assignment Rate</th><th>Premium</th><th>Avg APR</th><th>Avg Strike</th><th>Avg Settlement</th></tr></thead>';
        html += '<tbody>';
        for (const entry of expirySummary) {
            const assignmentRate = entry.total ? (entry.assigned / entry.total) * 100 : 0;
            const avgAprEntry = entry.aprCount ? entry.aprSum / entry.aprCount : null;
            const avgStrikeEntry = entry.strikeCount ? entry.strikeSum / entry.strikeCount : null;
            const avgSettlementEntry = entry.expiryPriceCount ? entry.expiryPriceSum / entry.expiryPriceCount : null;

            const strikeDecimals = avgStrikeEntry && avgStrikeEntry > 1000 ? 0 : avgStrikeEntry && avgStrikeEntry > 1 ? 2 : 6;
            const settlementDecimals = avgSettlementEntry && avgSettlementEntry > 1000 ? 0 : avgSettlementEntry && avgSettlementEntry > 1 ? 2 : 6;

            html += '<tr>';
            html += `<td>${entry.expiry}</td>`;
            html += `<td>${formatNumber(entry.total, 0)}</td>`;
            html += `<td>${formatNumber(entry.assigned, 0)}</td>`;
            html += `<td>${formatNumber(entry.returned, 0)}</td>`;
            html += `<td>${formatPercentage(assignmentRate)}</td>`;
            html += `<td>${formatCurrency(entry.premiumTotal)}</td>`;
            html += `<td>${avgAprEntry !== null ? formatPercentage(avgAprEntry) : '—'}</td>`;
            html += `<td>${avgStrikeEntry ? formatCurrency(avgStrikeEntry, strikeDecimals) : '—'}</td>`;
            html += `<td>${avgSettlementEntry ? formatCurrency(avgSettlementEntry, settlementDecimals) : '—'}</td>`;
            html += '</tr>';
        }
        html += '</tbody></table>';
        html += '</div>';
        html += '</div>';
    }

    if (topPremiumPositions.length > 0) {
        html += '<div class="modal-section">';
        html += '<h3>Top Premium Harvests</h3>';
        html += '<div class="modal-table-wrapper">';
        html += '<table class="data-table">';
        html += '<thead><tr><th>Date</th><th>Symbol</th><th>Strategy</th><th>Outcome</th><th>Quantity</th><th>Strike</th><th>Premium</th><th>APR</th><th>Expiry</th></tr></thead>';
        html += '<tbody>';
        for (const position of topPremiumPositions) {
            const strikeDecimals = position.strike > 1000 ? 0 : position.strike > 1 ? 2 : 6;
            html += '<tr>';
            html += `<td>${formatDateLabel(position.created_at)}</td>`;
            html += `<td>${position.symbol || '—'}</td>`;
            html += `<td>${strategyBadge(position)}</td>`;
            html += `<td>${formatPositionOutcome(position)}</td>`;
            html += `<td>${formatNumber(position.quantity, 4)}</td>`;
            html += `<td>${formatCurrency(position.strike || 0, strikeDecimals)}</td>`;
            html += `<td>${formatCurrency(position.premium || 0)}</td>`;
            html += `<td>${formatPercentage(position.apr)}</td>`;
            html += `<td>${formatDateLabel(position.expiry_date)}</td>`;
            html += '</tr>';
        }
        html += '</tbody></table>';
        html += '</div>';
        html += '</div>';
    }

    if (topAprPositions.length > 0) {
        html += '<div class="modal-section">';
        html += '<h3>Highest APR Captured</h3>';
        html += '<div class="modal-table-wrapper">';
        html += '<table class="data-table">';
        html += '<thead><tr><th>Date</th><th>Symbol</th><th>Strategy</th><th>Outcome</th><th>Quantity</th><th>Strike</th><th>Premium</th><th>APR</th><th>Expiry</th></tr></thead>';
        html += '<tbody>';
        for (const position of topAprPositions) {
            const strikeDecimals = position.strike > 1000 ? 0 : position.strike > 1 ? 2 : 6;
            html += '<tr>';
            html += `<td>${formatDateLabel(position.created_at)}</td>`;
            html += `<td>${position.symbol || '—'}</td>`;
            html += `<td>${strategyBadge(position)}</td>`;
            html += `<td>${formatPositionOutcome(position)}</td>`;
            html += `<td>${formatNumber(position.quantity, 4)}</td>`;
            html += `<td>${formatCurrency(position.strike || 0, strikeDecimals)}</td>`;
            html += `<td>${formatCurrency(position.premium || 0)}</td>`;
            html += `<td>${formatPercentage(position.apr)}</td>`;
            html += `<td>${formatDateLabel(position.expiry_date)}</td>`;
            html += '</tr>';
        }
        html += '</tbody></table>';
        html += '</div>';
        html += '</div>';
    }

    if (summary.expired_count && expiredPositions.length && summary.expired_count > expiredPositions.length) {
        html += '<div class="modal-section">';
        html += `<p class="modal-subtext">Showing ${formatNumber(expiredPositions.length, 0)} of ${formatNumber(summary.expired_count, 0)} expired legs (API limit). Adjust <code>RYSK_HISTORY_LIMIT</code> for deeper pulls.</p>`;
        html += '</div>';
    }

    body.innerHTML = html;
}

function renderDeepDiveInline(history) {
    const parent = document.getElementById('history-content');
    if (!parent) return;

    // Remove existing inline deep dive if re-rendering
    const existing = document.getElementById('deep-dive-inline');
    if (existing) existing.remove();

    const expiredPositions = history.expired_positions || [];
    if (!expiredPositions.length) return;
    const div = document.createElement('details');
    div.id = 'deep-dive-inline';
    div.className = 'analysis-records';
    let html = '<summary>Settlement totals by expiry <span>All loaded history</span></summary>';
    const expiryMap = new Map();
    expiredPositions.forEach((position) => {
        const expiryKey = position.expiry_date || 'Unknown';
        const outcome = (position.outcome || 'Unknown');
        const entry = expiryMap.get(expiryKey) || {
            expiry: expiryKey, total: 0, assigned: 0, returned: 0,
            premiumTotal: 0, aprSum: 0, aprCount: 0
        };
        entry.total += 1;
        entry.premiumTotal += Number(position.premium || 0);
        if (outcome === 'Assigned') entry.assigned += 1;
        else if (outcome === 'Returned') entry.returned += 1;
        if (position.apr !== null && position.apr !== undefined) {
            entry.aprSum += Number(position.apr);
            entry.aprCount += 1;
        }
        expiryMap.set(expiryKey, entry);
    });

    const expirySummary = Array.from(expiryMap.values()).sort((a, b) => {
        return (Date.parse(b.expiry) || 0) - (Date.parse(a.expiry) || 0);
    });

    if (expirySummary.length > 0) {
        html += '<div style="overflow-x: auto;">';
        html += '<table class="data-table">';
        html += '<thead><tr><th>Expiry</th><th>Positions</th><th>Assigned</th><th>Returned</th><th>Assigned / settled</th><th>Premium</th><th>Avg APR</th></tr></thead>';
        html += '<tbody>';
        for (const entry of expirySummary) {
            const settled = entry.assigned + entry.returned;
            const rate = settled ? formatPercentage(entry.assigned / settled * 100) : '—';
            const avgAprEntry = entry.aprCount ? entry.aprSum / entry.aprCount : null;
            html += '<tr>';
            html += `<td>${historyText(entry.expiry)}</td>`;
            html += `<td>${formatNumber(entry.total, 0)}</td>`;
            html += `<td>${formatNumber(entry.assigned, 0)}</td>`;
            html += `<td>${formatNumber(entry.returned, 0)}</td>`;
            html += `<td>${rate}</td>`;
            html += `<td>${formatCurrency(entry.premiumTotal)}</td>`;
            html += `<td>${avgAprEntry !== null ? formatPercentage(avgAprEntry) : '—'}</td>`;
            html += '</tr>';
        }
        html += '</tbody></table></div>';
    }

    div.innerHTML = html;
    parent.appendChild(div);
}

// ── Portfolio Health ──

function expiryBucket(position) {
    if (position.days_to_expiry == null || position.days_to_expiry === '') return null;
    const days = Number(position.days_to_expiry);
    if (!Number.isFinite(days) || days < 0) return null;
    if (days <= 3) return '0-3';
    if (days <= 7) return '3-7';
    if (days <= 14) return '7-14';
    return '14+';
}

function summarizeOpenExposure(positions) {
    let dated = 0, due = 0, omitted = 0;
    const byAsset = new Map();
    for (const position of positions) {
        const amount = Number(position.notional);
        const bucket = expiryBucket(position);
        if (!(amount > 0 && Number.isFinite(amount))) { omitted++; continue; }
        const symbol = String(position.symbol || 'Unknown asset').toUpperCase();
        byAsset.set(symbol, (byAsset.get(symbol) || 0) + amount);
        if (!bucket) { omitted++; continue; }
        dated += amount;
        if (bucket === '0-3' || bucket === '3-7') due += amount;
    }
    const total = [...byAsset.values()].reduce((sum, value) => sum + value, 0);
    const largest = [...byAsset].sort((a, b) => b[1] - a[1])[0];
    return {dated, due, omitted, total, largest};
}

function renderPortfolioHealth(positionsData) {
    const content = document.getElementById('health-content');
    const empty = document.getElementById('health-empty');
    const positions = positionsData?.open_positions || [];
    content.style.display = positions.length ? 'block' : 'none';
    empty.hidden = positions.length > 0;
    if (!positions.length) return;

    const {dated, due, omitted, total, largest} = summarizeOpenExposure(positions);
    const totalCount = positionsData.summary?.open_count || positions.length;
    const partial = positions.length < totalCount;
    const scope = partial ? 'dated notional in the loaded positions' : 'dated open notional';
    document.getElementById('health-headline').textContent = dated
        ? `${formatPercentage(due / dated * 100, 1)} of ${scope} expires within seven days.`
        : 'Expiry exposure is unavailable for these positions.';
    const context = [];
    if (partial) context.push(`The charts cover ${positions.length} of ${totalCount} open positions, with the earliest expiries loaded first.`);
    if (dated) context.push(`${formatCurrency(due, 0)} of ${formatCurrency(dated, 0)} with a known expiry.`);
    if (largest) context.push(`${largest[0]} accounts for ${formatPercentage(largest[1] / total * 100, 1)} of the loaded open notional.`);
    if (omitted) context.push(`${omitted} position${omitted === 1 ? ' is' : 's are'} missing expiry or usable notional.`);
    document.getElementById('health-context').textContent = context.join(' ');
    renderPortfolioExposureCharts(positions);
}

function assetSummaryKey(record) {
    return String(record.symbol || 'UNKNOWN').toUpperCase() + '|' + (record.chain_id ?? '');
}

function positionMoneyness(position) {
    const key = assetSummaryKey(position);
    const price = Number(positionsAssetSummary.find(asset => assetSummaryKey(asset) === key)?.current_price);
    const strike = Number(position.strike);
    const type = String(position.type || '').toLowerCase();
    if (!(price > 0 && strike > 0) || !['call', 'put'].includes(type)) return '—';
    if (price === strike) return 'At the money';
    return (type === 'put' ? price < strike : price > strike) ? 'In the money' : 'Out of the money';
}

function renderPortfolioExposureCharts(openPositions) {
    const api = window.RyskCharts;
    if (!api) return;
    const bins = [
        { key: '0-3', label: '0–3 days' }, { key: '3-7', label: '>3–7 days' },
        { key: '7-14', label: '>7–14 days' }, { key: '14+', label: '>14 days' },
    ];
    const amount = (key, type) => openPositions.filter(p => expiryBucket(p) === key && (p.type || '').toLowerCase() === type).reduce((sum, p) => sum + Number(p.notional || 0), 0);
    api.render('portfolio-dte-chart', [
        { type: 'bar', name: 'Calls', x: bins.map(b => b.label), y: bins.map(b => amount(b.key, 'call')), customdata: bins.map(b => b.key), marker: { color: bins.map(b => portfolioDteSelection === b.key ? '$highlight' : '$call') }, hovertemplate: '%{x}<br>Calls: $%{y:,.0f}<extra></extra>' },
        { type: 'bar', name: 'Puts', x: bins.map(b => b.label), y: bins.map(b => amount(b.key, 'put')), customdata: bins.map(b => b.key), marker: { color: bins.map(b => portfolioDteSelection === b.key ? '$highlight' : '$put') }, hovertemplate: '%{x}<br>Puts: $%{y:,.0f}<extra></extra>' },
    ], { barmode: 'stack', margin: { l: 52, r: 12, t: 8, b: 42 }, yaxis: { title: 'Notional ($)', tickprefix: '$' }, legend: { orientation: 'h' } });
    const assets = [...new Set(openPositions.map(p => (p.symbol || 'Unknown').toUpperCase()))].sort();
    const dteSelect = document.getElementById('portfolio-dte-select');
    const exposureSelect = document.getElementById('portfolio-exposure-select');
    if (dteSelect) { dteSelect.value = portfolioDteSelection; dteSelect.onchange = () => { portfolioDteSelection = dteSelect.value; openPositionsPage = 1; renderOpenPositionsPage(); renderPortfolioExposureCharts(openPositions); }; }
    if (exposureSelect) { exposureSelect.innerHTML = `<option value="">All exposure</option>${assets.flatMap(symbol => ['call', 'put'].map(type => `<option value="${symbol}|${type}">${symbol} ${type}</option>`)).join('')}`; exposureSelect.value = portfolioExposureSelection ? `${portfolioExposureSelection.symbol}|${portfolioExposureSelection.type}` : ''; exposureSelect.onchange = () => { const [symbol, type] = exposureSelect.value.split('|'); portfolioExposureSelection = symbol ? { symbol, type } : null; openPositionsPage = 1; renderOpenPositionsPage(); renderPortfolioExposureCharts(openPositions); }; }
    const assetAmount = (symbol, type) => openPositions.filter(p => (p.symbol || 'Unknown').toUpperCase() === symbol && (p.type || '').toLowerCase() === type).reduce((sum, p) => sum + Number(p.notional || 0), 0);
    api.render('portfolio-asset-chart', [
        { type: 'bar', orientation: 'h', name: 'Calls', y: assets, x: assets.map(symbol => assetAmount(symbol, 'call')), customdata: assets.map(symbol => ({ symbol, type: 'call' })), marker: { color: assets.map(symbol => portfolioExposureSelection?.symbol === symbol && portfolioExposureSelection?.type === 'call' ? '$highlight' : '$call') }, hovertemplate: '%{y}<br>Calls: $%{x:,.0f}<extra></extra>' },
        { type: 'bar', orientation: 'h', name: 'Puts', y: assets, x: assets.map(symbol => assetAmount(symbol, 'put')), customdata: assets.map(symbol => ({ symbol, type: 'put' })), marker: { color: assets.map(symbol => portfolioExposureSelection?.symbol === symbol && portfolioExposureSelection?.type === 'put' ? '$highlight' : '$put') }, hovertemplate: '%{y}<br>Puts: $%{x:,.0f}<extra></extra>' },
    ], { barmode: 'stack', margin: { l: 52, r: 12, t: 8, b: 36 }, xaxis: { title: 'Notional ($)', tickprefix: '$' }, legend: { orientation: 'h' } });
    api.bindClick('portfolio-dte-chart', event => { const key = event?.points?.[0]?.customdata; if (!key) return; portfolioDteSelection = portfolioDteSelection === key ? '' : key; openPositionsPage = 1; renderOpenPositionsPage(); renderPortfolioExposureCharts(openPositions); });
    api.bindClick('portfolio-asset-chart', event => { const hit = event?.points?.[0]?.customdata; if (!hit) return; portfolioExposureSelection = portfolioExposureSelection?.symbol === hit.symbol && portfolioExposureSelection?.type === hit.type ? null : hit; openPositionsPage = 1; renderOpenPositionsPage(); renderPortfolioExposureCharts(openPositions); });
    updatePortfolioSelectionChips();
}

function updatePortfolioSelectionChips() {
    const chips = document.getElementById('portfolio-selection-chips'), clear = document.getElementById('portfolio-clear-selection');
    if (!chips || !clear) return;
    const labels = [];
    if (portfolioDteSelection) labels.push(`Expiry ${portfolioDteSelection === '14+' ? '>14 days' : portfolioDteSelection + ' days'}`);
    if (portfolioExposureSelection) labels.push(`${portfolioExposureSelection.symbol} ${portfolioExposureSelection.type}`);
    chips.innerHTML = labels.map(label => `<span class="selection-chip">${label}</span>`).join('');
    clear.hidden = labels.length === 0;
    clear.onclick = () => { portfolioDteSelection = ''; portfolioExposureSelection = null; openPositionsPage = 1; renderOpenPositionsPage(); renderPortfolioExposureCharts(openPositionsData); };
}

// ── Premium PnL (Account) ──

// PnL state
let _pnlView = 'total';       // 'total' | 'monthly'
let _pnlBasis = 'accrual';    // 'accrual' | 'cash'
let _pnlSelectedMonth = null;  // 'YYYY-MM' or null (= latest)
let _pnlHistoryCache = null;
let _pnlOpenPositionsCache = [];

function _initPnlControls() {
    // View toggle (Total / Monthly)
    document.querySelectorAll('#pnl-view-tabs .tab-button').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('#pnl-view-tabs .tab-button').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            _pnlView = btn.dataset.pnlView;
            _pnlSelectedMonth = null; // reset month on view change
            _renderPnlFromCache();
        });
    });

    // Basis toggle (Accrual / Cash)
    document.querySelectorAll('#pnl-basis-tabs .tab-button').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('#pnl-basis-tabs .tab-button').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            _pnlBasis = btn.dataset.pnlBasis;
            _pnlSelectedMonth = null; // reset month on basis change
            _renderPnlFromCache();
        });
    });
}

/** Get the date key for a position depending on the accounting basis */
function _pnlDateKey(position) {
    if (_pnlBasis === 'cash') {
        // Cash basis: use the trade/created date
        const iso = position.created_at_iso;
        return iso ? iso.slice(0, 10) : 'Unknown';
    }
    // Accrual basis: use the expiry date
    return position.expiry_date || 'Unknown';
}

/** Extract YYYY-MM from a date string */
function _toMonth(dateStr) {
    if (!dateStr || dateStr === 'Unknown') return 'Unknown';
    return dateStr.slice(0, 7); // 'YYYY-MM'
}

/** Format YYYY-MM as 'Mar 2026' */
function _formatMonth(ym) {
    if (!ym || ym === 'Unknown') return 'Unknown';
    const [y, m] = ym.split('-');
    const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    return `${monthNames[parseInt(m, 10) - 1]} ${y}`;
}

function _renderPnlFromCache() {
    if (_pnlHistoryCache) renderAccountPnl(_pnlHistoryCache, _pnlOpenPositionsCache);
}

function settledOptionPayoff(positions) {
    let premium = 0, intrinsic = 0, settledCount = 0, missingCount = 0;
    const numeric = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
    for (const position of positions) {
        const outcome = historyOutcome(position);
        if (outcome === 'pending') continue;
        settledCount++;
        const side = String(position.side || '').toLowerCase();
        const type = String(position.type || '').toLowerCase();
        if (!numeric(position.premium) || !['buy', 'sell'].includes(side)) { missingCount++; continue; }
        let payoff = 0;
        if (outcome === 'assigned') {
            if (!['call', 'put'].includes(type) || ![position.expiry_price, position.strike, position.quantity].every(numeric)
                || Number(position.expiry_price) < 0 || Number(position.strike) < 0) { missingCount++; continue; }
            payoff = Math.max(0, type === 'put' ? Number(position.strike) - Number(position.expiry_price) : Number(position.expiry_price) - Number(position.strike)) * Math.abs(Number(position.quantity));
        }
        const sign = side === 'sell' ? 1 : -1;
        premium += sign * Math.abs(Number(position.premium));
        intrinsic += sign * payoff;
    }
    return { value: settledCount && !missingCount ? premium - intrinsic : null, premium, intrinsic, settledCount, missingCount };
}

function renderAccountPnl(historyData, openPositions) {
    _pnlHistoryCache = historyData;
    _pnlOpenPositionsCache = openPositions || [];

    const pnlContent = document.getElementById('pnl-content');
    const pnlGrid = document.getElementById('pnl-grid');
    const monthTabsContainer = document.getElementById('pnl-month-tabs');
    const basisHint = document.getElementById('pnl-basis-hint');
    if (!pnlContent || !pnlGrid) return;

    const expired = historyData?.expired_positions || [];

    // Include open-position premium as recorded activity on either date basis.
    // The separate option payoff estimate excludes open positions.
    const activePositionsTagged = (_pnlOpenPositionsCache || []).map(p => ({
        ...p,
        outcome: 'active',  // mark so we can distinguish from settled
    }));

    const allPositions = [...expired, ...activePositionsTagged];

    if (!allPositions.length) {
        pnlContent.style.display = 'none';
        const empty = document.getElementById('pnl-empty');
        if (empty) empty.hidden = false;
        return;
    }
    const empty = document.getElementById('pnl-empty');
    if (empty) empty.hidden = true;
    const pnlStatus = document.getElementById('pnl-data-status');
    if (pnlStatus) { pnlStatus.hidden = true; pnlStatus.textContent = ''; }

    // Update basis hint
    if (basisHint) {
        basisHint.textContent = _pnlBasis === 'accrual'
            ? 'Premium attributed to option expiry month'
            : 'Premium attributed to trade execution date';
    }

    // --- Determine available months based on current basis ---
    const allMonths = new Set();
    for (const p of allPositions) {
        const dateKey = _pnlDateKey(p);
        const m = _toMonth(dateKey);
        if (m !== 'Unknown') allMonths.add(m);
    }
    const sortedMonths = [...allMonths].sort();

    // --- Show/hide month tabs ---
    if (_pnlView === 'monthly' && monthTabsContainer) {
        if (!_pnlSelectedMonth && sortedMonths.length) {
            _pnlSelectedMonth = sortedMonths[sortedMonths.length - 1]; // default to latest
        }
        monthTabsContainer.style.display = 'flex';
        monthTabsContainer.innerHTML = sortedMonths.map(m =>
            `<button class="tab-button ${m === _pnlSelectedMonth ? 'active' : ''}" data-pnl-month="${m}">${_formatMonth(m)}</button>`
        ).join('');

        // Bind month tab clicks
        monthTabsContainer.querySelectorAll('.tab-button').forEach(btn => {
            btn.addEventListener('click', () => {
                _pnlSelectedMonth = btn.dataset.pnlMonth;
                _renderPnlFromCache();
            });
        });

        // Scroll selected month into view
        const activeTab = monthTabsContainer.querySelector('.tab-button.active');
        if (activeTab) activeTab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    } else if (monthTabsContainer) {
        monthTabsContainer.style.display = 'none';
    }

    // --- Filter positions for current view ---
    let filtered = allPositions;
    if (_pnlView === 'monthly' && _pnlSelectedMonth) {
        filtered = allPositions.filter(p => {
            const dateKey = _pnlDateKey(p);
            return _toMonth(dateKey) === _pnlSelectedMonth;
        });
    }

    // --- Compute stats from filtered positions ---
    const otmPositions = filtered.filter(p => (p.outcome || '').toLowerCase() === 'returned');
    const itmPositions = filtered.filter(p => (p.outcome || '').toLowerCase() === 'assigned');
    const activePositions = filtered.filter(p => (p.outcome || '').toLowerCase() === 'active');
    // Expired but settlement data not yet available (outcome Unknown).
    // Premium is received upfront — it must still count toward totals.
    const pendingPositions = filtered.filter(p => {
        const o = (p.outcome || '').toLowerCase();
        return o !== 'returned' && o !== 'assigned' && o !== 'active';
    });
    const otmPremium = otmPositions.reduce((s, p) => s + (p.premium || 0), 0);
    const itmPremium = itmPositions.reduce((s, p) => s + (p.premium || 0), 0);
    const activePremium = activePositions.reduce((s, p) => s + (p.premium || 0), 0);
    const pendingPremium = pendingPositions.reduce((s, p) => s + (p.premium || 0), 0);
    const totalPremium = otmPremium + itmPremium + activePremium + pendingPremium;
    // Return rate only counts settled positions
    const settledCount = otmPositions.length + itmPositions.length;
    const returnRate = settledCount > 0 ? (otmPositions.length / settledCount * 100) : 0;

    // A settled option payoff is separate from collateral returns and open risk.
    // Incomplete settlement inputs cannot silently turn into zero intrinsic.
    const payoff = settledOptionPayoff(filtered);
    const endingPnl = payoff.value;

    const activeLabel = activePositions.length > 0
        ? ` · ${activePositions.length} active`
        : '';

    const pendingLabel = pendingPositions.length > 0
        ? ` · ${pendingPositions.length} settling`
        : '';

    const endingPnlColor = endingPnl === null ? 'var(--text-muted)' : endingPnl >= 0 ? 'var(--accent)' : 'var(--color-error)';
    const assignmentNote = payoff.missingCount
        ? `${payoff.missingCount} settled positions missing payoff inputs`
        : payoff.settledCount ? `${payoff.settledCount} settled positions · open / pending excluded` : 'No settled positions';

    pnlGrid.innerHTML = `
        <div class="summary-card">
            <div class="summary-label">Recorded premium</div>
            <div class="summary-value" title="${formatCurrency(totalPremium)}">${formatTileCurrency(totalPremium, 2)}</div>
            <div class="summary-subtext">Gross amounts · ${filtered.length} positions${activeLabel}${pendingLabel}</div>
        </div>
        <div class="summary-card">
            <div class="summary-label">Returned at expiry</div>
            <div class="summary-value">${settledCount > 0 ? formatPercentage(returnRate) : '—'}</div>
            <div class="summary-subtext">${settledCount > 0 ? `${otmPositions.length} of ${settledCount} settled` : 'No settled positions'}</div>
        </div>
        <div class="summary-card">
            <div class="summary-label">Option payoff estimate</div>
            <div class="summary-value" title="${endingPnl === null ? 'Unavailable' : formatCurrency(endingPnl)}" style="color: ${endingPnlColor};">${endingPnl === null ? '—' : formatTileCurrency(endingPnl, 2)}</div>
            <div class="summary-subtext">${assignmentNote}</div>
        </div>
    `;

    const breakdown = document.getElementById('pnl-breakdown');
    if (breakdown) {
        const categories = [
            ['Returned', otmPositions.length, otmPremium], ['Assigned', itmPositions.length, itmPremium],
            ['Awaiting settlement', pendingPositions.length, pendingPremium], ['Still open', activePositions.length, activePremium],
        ];
        breakdown.innerHTML = categories.filter(([, count]) => count > 0).map(([name, count, premium]) =>
            `<div><dt>${name}</dt><dd>${formatCurrency(premium)} <small>· ${count} position${count === 1 ? '' : 's'}</small></dd></div>`
        ).join('');
    }

    // --- Build chart ---
    // Sort filtered positions by the relevant date key
    const sortedFiltered = [...filtered].sort((a, b) => {
        const da = _pnlDateKey(a);
        const db = _pnlDateKey(b);
        return da.localeCompare(db);
    });

    // Group by date
    const byDate = {};
    for (const p of sortedFiltered) {
        const date = _pnlDateKey(p);
        if (date === 'Unknown') continue;
        if (!byDate[date]) byDate[date] = { premium: 0, returned_premium: 0, count: 0 };
        byDate[date].premium += p.premium || 0;
        byDate[date].count += 1;
        if ((p.outcome || '').toLowerCase() === 'returned') {
            byDate[date].returned_premium += p.premium || 0;
        }
    }

    const dates = Object.keys(byDate).sort();
    pnlContent.style.display = 'block';

    const chartEl = document.getElementById('pnl-chart-account');
    if (dates.length >= 1 && typeof Plotly !== 'undefined') {
        let cumTotal = 0;
        let cumReturned = 0;
        const cumTotalArr = [];
        const cumReturnedArr = [];
        const dailyPrem = [];

        for (const d of dates) {
            cumTotal += byDate[d].premium;
            cumReturned += byDate[d].returned_premium;
            cumTotalArr.push(cumTotal);
            cumReturnedArr.push(cumReturned);
            dailyPrem.push(byDate[d].premium);
        }

        const dateLabel = _pnlBasis === 'cash' ? 'Trade Date' : 'Expiry Date';
        const theme = getPlotlyTheme();
        const cumulativeMode = dates.length === 1 ? 'lines+markers' : 'lines';
        Plotly.newPlot('pnl-chart-account', [
            { x: dates, y: dailyPrem, type: 'bar', name: `${dateLabel} Premium`, marker: { color: 'rgba(103, 153, 126, 0.30)' }, yaxis: 'y2' },
            { x: dates, y: cumTotalArr, type: 'scatter', mode: cumulativeMode, name: 'Cumulative Total', line: { color: '#67997e', width: 2.5 }, marker: { size: 8 } },
            { x: dates, y: cumReturnedArr, type: 'scatter', mode: cumulativeMode, name: 'Expired OTM Premium', line: { color: '#b48c52', width: 2, dash: 'dot' }, marker: { size: 8 } },
        ], {
            paper_bgcolor: 'transparent', plot_bgcolor: 'transparent',
            font: { family: 'DM Sans, sans-serif', color: theme.fontColor, size: 12 },
            margin: { l: 60, r: 60, t: 20, b: 60 },
            xaxis: { showgrid: false, tickfont: { size: 10 }, tickangle: -45 },
            yaxis: { title: 'Cumulative ($)', gridcolor: theme.gridColor, tickfont: { size: 11 }, tickprefix: '$' },
            yaxis2: { title: `Per ${dateLabel} ($)`, overlaying: 'y', side: 'right', gridcolor: 'transparent', tickfont: { size: 11 }, tickprefix: '$' },
            legend: { orientation: 'h', y: -0.12, font: { size: 11 } },
            bargap: 0.15,
        }, { responsive: true, displayModeBar: false }).then(() => {
            const chart = document.getElementById('pnl-chart-account');
            chart?.removeAllListeners?.('plotly_click');
            chart?.on?.('plotly_click', event => {
                const date = event?.points?.[0]?.x;
                const month = typeof date === 'string' ? date.slice(0, 7) : '';
                if (!month || month === 'Unknown') return;
                _pnlView = 'monthly'; _pnlSelectedMonth = month;
                document.querySelectorAll('#pnl-view-tabs .tab-button').forEach(button => button.classList.toggle('active', button.dataset.pnlView === 'monthly'));
                _renderPnlFromCache();
            });
        });
    } else if (chartEl) {
        if (typeof Plotly !== 'undefined' && chartEl.classList.contains('js-plotly-plot')) {
            Plotly.purge(chartEl);
        } else {
            chartEl.innerHTML = '';
        }
    }
}

function clearPortfolioView() {
    historyDataCache = null; historyDataTimestamp = null; accountCheckedAt = null;
    historyFilters = defaultHistoryFilters(); historyPage = 1;
    _pnlHistoryCache = null; _pnlOpenPositionsCache = []; _pnlSelectedMonth = null;
    positionsAssetSummary = []; openPositionsData = []; selectedAssetSymbol = null; selectedAssetExpiry = '';
    portfolioDteSelection = ''; portfolioExposureSelection = null;
    ['positions-content', 'history-content', 'health-content', 'pnl-content'].forEach(id => {
        const element = document.getElementById(id);
        if (element) element.style.display = 'none';
    });
    ['positions-error', 'history-error'].forEach(id => {
        const element = document.getElementById(id);
        if (element) element.style.display = 'none';
    });
    const toolbar = document.getElementById('portfolio-history-toolbar');
    if (toolbar) toolbar.hidden = true;
    const summary = document.getElementById('history-filter-summary');
    if (summary) summary.textContent = '';
    const exportButton = document.getElementById('history-export');
    if (exportButton) exportButton.disabled = true;
    const empty = document.getElementById('pnl-empty');
    if (empty) empty.hidden = true;
    const healthEmpty = document.getElementById('health-empty');
    if (healthEmpty) healthEmpty.hidden = true;
    const pnlStatus = document.getElementById('pnl-data-status');
    if (pnlStatus) { pnlStatus.hidden = true; pnlStatus.textContent = ''; }
    document.body.classList.remove('sidepanel-open');
    ['hero-net-pnl', 'hero-open-notional', 'hero-open-premium', 'hero-portfolio-apr', 'hero-account-next-expiry'].forEach(id => _setAccountHero(id, '—', 'Awaiting wallet data'));
}

async function loadAllData() {
    if (!currentAccount) {
        setAccountStatus('Enter a wallet address');
        return;
    }
    accountRequest?.controller.abort();
    const request = { address: currentAccount, controller: new AbortController() };
    accountRequest = request;
    if (renderedAccount !== currentAccount) {
        clearPortfolioView();
        // A previous account's cache is not evidence that this request succeeded.
        _positions_cache.delete(currentAccount.toLowerCase());
        renderedAccount = currentAccount;
    }
    const refreshButton = document.getElementById('account-refresh');
    if (refreshButton) refreshButton.disabled = true;
    setAccountStatus('Checking positions and history…');
    const timeout = setTimeout(() => {
        if (!currentAccountRequest(request)) return;
        request.controller.abort();
        setAccountStatus('Refresh timed out. Try again.', true);
        if (refreshButton) refreshButton.disabled = false;
        ['positions-loading', 'history-loading'].forEach(id => { const element = document.getElementById(id); if (element) element.style.display = 'none'; });
    }, 30000);
    let results;
    try {
        results = await Promise.all([loadPositions(request), loadHistory(request)]);
    } finally {
        clearTimeout(timeout);
    }
    if (!currentAccountRequest(request)) return;

    // Render new sections after all data is loaded
    const posData = _positions_cache.get(currentAccount.toLowerCase());
    if (posData) renderPortfolioHealth(posData);
    // A leg can move from open positions into history at expiry. Never combine
    // a refreshed half with an older half: that can omit or double-count it.
    const complete = results.every(Boolean);
    if (complete) {
        const records = [...(posData?.asset_summary || []), ...(historyDataCache?.expired_positions || [])];
        renderAccountIdentity(currentAccount, [...new Set(records.map(row => Number(row.chain_id)))]);
    }
    if (complete && historyDataCache && posData) renderAccountPnl(historyDataCache, posData.open_positions || []);
    populateAccountHero(results[0] ? posData : null, results[1] ? historyDataCache : null);
    const pnlStatus = document.getElementById('pnl-data-status');
    if (pnlStatus) {
        pnlStatus.hidden = complete;
        pnlStatus.textContent = _pnlHistoryCache
            ? 'Showing the last complete premium snapshot. Positions and history could not both refresh.'
            : 'Premium totals are unavailable until positions and history both load. Use Refresh to try again.';
    }

    // Resize any Plotly charts after render (handles cases where container just became visible)
    setTimeout(() => {
        document.querySelectorAll('.js-plotly-plot').forEach(el => {
            Plotly.Plots.resize(el);
        });
    });

    if (refreshButton) refreshButton.disabled = false;
    if (results.every(Boolean)) {
        accountCheckedAt = new Date();
        setAccountStatus(`Checked ${accountCheckedAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
    } else {
        const previous = accountCheckedAt ? ` Last complete check ${accountCheckedAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : '';
        setAccountStatus(`Some data could not refresh.${previous}`, true);
    }
}

// ── Hero KPI population (account) ──

function _setAccountHero(id, value, sub, valueClass, exactValue = '') {
    const el = document.getElementById(id);
    if (el) {
        el.textContent = value;
        el.classList.remove('pos', 'neg');
        if (valueClass) el.classList.add(valueClass);
        el.title = exactValue;
    }
    if (sub !== undefined) {
        const subEl = document.getElementById(id + '-sub');
        if (subEl) subEl.innerHTML = sub || '&nbsp;';
    }
}

function populateAccountHero(positionsData, historyData) {
    const summary = positionsData?.summary || {};
    const openPositions = positionsData?.open_positions || [];
    const expired = historyData?.expired_positions || [];

    // Premium is an activity measure, not total portfolio profit.
    const rows = [...expired, ...openPositions];
    const hasPremium = positionsData && historyData && rows.every(position => position.premium != null && Number.isFinite(Number(position.premium)));
    const totalPremium = rows.reduce((sum, position) => sum + Number(position.premium || 0), 0);
    _setAccountHero('hero-net-pnl', hasPremium ? formatTileCurrency(totalPremium) : '—', hasPremium ? 'Gross premium · loaded open + expired positions' : 'Waiting for positions and history', '', hasPremium ? formatCurrency(totalPremium) : '');

    if (!positionsData) {
        ['hero-open-notional', 'hero-open-premium', 'hero-portfolio-apr', 'hero-account-next-expiry'].forEach(id => _setAccountHero(id, '—', 'Positions unavailable'));
        return;
    }

    // Open Notional
    _setAccountHero('hero-open-notional',
        formatTileCurrency(summary.open_notional_total || 0),
        `${formatNumber(summary.open_count || openPositions.length || 0, 0)} open positions`,
        '',
        formatCurrency(summary.open_notional_total || 0));

    // Open Premium
    _setAccountHero('hero-open-premium',
        formatTileCurrency(summary.open_premium_total || 0),
        'Net premium on open legs',
        '',
        formatCurrency(summary.open_premium_total || 0));

    // Portfolio APR
    const apr = summary.open_weighted_apr;
    _setAccountHero('hero-portfolio-apr',
        apr != null ? formatPercentage(apr) : '—',
        'Notional-weighted across open legs');

    // Next expiry — soonest expiring open position
    const dtes = openPositions
        .map(p => p.days_to_expiry)
        .filter(d => d != null && Number.isFinite(Number(d)) && Number(d) >= 0);
    if (dtes.length) {
        const minDte = Math.min(...dtes);
        const days = Math.round(minDte);
        const dayLabel = days === 0 ? 'today' : days === 1 ? '1 day' : `${days} days`;
        const expiringSoon = openPositions.filter(p => ['0-3', '3-7'].includes(expiryBucket(p))).length;
        const sub = expiringSoon > 0
            ? `${expiringSoon} expiring within 7d`
            : `Soonest open leg`;
        _setAccountHero('hero-account-next-expiry', dayLabel, sub);
    } else {
        _setAccountHero('hero-account-next-expiry', '—', openPositions.length ? 'Expiry dates unavailable' : 'No open legs');
    }
}

// ── Scroll-spy for sticky act-nav (account) ──

function initActNavScrollSpy() {
    const navLinks = document.querySelectorAll('.act-nav a[data-act]');
    if (!navLinks.length) return;
    const targets = Array.from(navLinks)
        .map(a => document.getElementById(a.dataset.act))
        .filter(Boolean);
    if (!targets.length) return;

    const setActive = (id) => {
        navLinks.forEach(a => a.classList.toggle('active', a.dataset.act === id));
    };

    const observer = new IntersectionObserver((entries) => {
        const visible = entries
            .filter(e => e.isIntersecting)
            .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length) setActive(visible[0].target.id);
    }, { rootMargin: '-80px 0px -60% 0px', threshold: 0 });

    targets.forEach(t => observer.observe(t));

    navLinks.forEach(a => {
        a.addEventListener('click', (e) => {
            const target = document.getElementById(a.dataset.act);
            if (!target) return;
            e.preventDefault();
            target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            history.replaceState(null, '', '#' + a.dataset.act);
        });
    });
}

function refreshAllData() {
    loadAllData();
}

function stopSplashTyping(finalText = '') {
    if (splashTypingTimer) {
        clearInterval(splashTypingTimer);
        splashTypingTimer = null;
    }
    if (splashTypingEl && finalText) {
        splashTypingEl.textContent = finalText;
    }
}

function startSplashTyping(messages = []) {
    if (!splashTypingEl) return;
    stopSplashTyping();
    if (!messages.length) {
        splashTypingEl.textContent = '';
        return;
    }
    let msgIdx = 0;
    let charIdx = 0;
    const typeDelay = 55; // ms per character
    const holdDelay = 1200; // pause after full line

    const typeNext = () => {
        const msg = messages[msgIdx];
        if (charIdx <= msg.length) {
            splashTypingEl.textContent = msg.slice(0, charIdx);
            charIdx += 1;
            splashTypingTimer = setTimeout(typeNext, typeDelay);
        } else {
            splashTypingTimer = setTimeout(() => {
                msgIdx = (msgIdx + 1) % messages.length;
                charIdx = 0;
                typeNext();
            }, holdDelay);
        }
    };

    typeNext();
}

function showMainContent() {
    if (splashScreenEl) {
        splashScreenEl.style.display = 'none';
    }
    if (mainContentEl) {
        mainContentEl.style.display = 'block';
    }
}

function showAccountEntry() {
    if (!splashScreenEl) return;
    accountEntryPreviousFocus = document.activeElement;
    splashScreenEl.style.display = 'flex';
    const workspace = document.querySelector('.app-shell');
    if (workspace) workspace.inert = true;
    document.body.classList.add('account-entry-open');
    const cancel = document.getElementById('account-entry-cancel');
    const forget = document.getElementById('account-forget');
    if (cancel) cancel.hidden = !currentAccount;
    if (forget) forget.hidden = !readSavedWallets().length;
    if (splashErrorEl) splashErrorEl.style.display = 'none';
    if (splashTypingEl) {
        splashTypingEl.textContent = currentAccount
            ? 'Edit the list to replace, add, or remove wallets. Combined history is the default.'
            : 'Add up to 10 wallets. Combined history is the default.';
    }
    if (splashAccountInputEl) {
        splashAccountInputEl.value = walletAddresses.join('\n') || splashAccountInputEl.value || '';
        setTimeout(() => splashAccountInputEl.focus(), 0);
    }
}

function hideAccountEntry() {
    stopSplashTyping();
    if (splashScreenEl) {
        splashScreenEl.style.display = 'none';
    }
    const workspace = document.querySelector('.app-shell');
    if (workspace) workspace.inert = false;
    document.body.classList.remove('account-entry-open');
    accountEntryPreviousFocus?.focus?.();
}

function forgetWallets() {
    accountRequest?.controller.abort();
    accountRequest = null;
    walletAddresses = []; selectedWallet = 'all'; currentAccount = ''; renderedAccount = '';
    defaultAccount = '';
    clearLinkedWallet();
    try { localStorage.removeItem('dashboardAccounts'); localStorage.removeItem('dashboardAccount'); } catch (_) {}
    _positions_cache.clear();
    clearPortfolioView();
    if (splashAccountInputEl) splashAccountInputEl.value = '';
    if (accountInputEl) accountInputEl.value = '';
    updateAccountUI('');
    setAccountStatus('Saved wallets removed from this browser.');
    setMainLoading(false);
    showAccountEntry();
    if (splashTypingEl) splashTypingEl.textContent = 'Saved wallets removed. Add a public address to start again.';
}

function readSavedWallets() {
    try {
        let values;
        try { values = JSON.parse(localStorage.getItem('dashboardAccounts') || '[]'); } catch (_) { values = []; }
        const addresses = Array.isArray(values) ? values.filter(value => typeof value === 'string') : [];
        const source = addresses.length ? addresses.join(',') : localStorage.getItem('dashboardAccount') || '';
        return parseWalletAddresses(source).filter(address => /^0x[0-9a-fA-F]{40}$/.test(address)).slice(0, 10);
    } catch (_) { return []; }
}

function setMainLoading(isLoading, message = 'Loading account data...') {
    if (mainLoadingEl) {
        mainLoadingEl.style.display = isLoading ? 'flex' : 'none';
    }
    if (splashTypingEl && isLoading) {
        splashTypingEl.textContent = message;
    }
    const mainText = document.getElementById('account-loading-text');
    if (mainText) {
        mainText.textContent = message;
    }
}

function clearLinkedWallet() {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('address')) return;
    url.searchParams.delete('address');
    window.history.replaceState(null, '', url);
}

async function launchDashboard(addressInput, { fromSplash = false, remember = true } = {}) {
    let addresses = parseWalletAddresses(addressInput);
    if (!addresses.length && defaultAccount) {
        addresses = parseWalletAddresses(defaultAccount);
    }
    if (!addresses.length) {
        if (fromSplash && splashErrorEl) {
            splashErrorEl.textContent = 'Enter a wallet address';
            splashErrorEl.style.display = 'block';
        } else {
            setAccountStatus('Enter a wallet address', true);
        }
        return;
    }
    if (addresses.length > 10) {
        const message = 'A maximum of 10 wallet addresses is supported';
        if (fromSplash && splashErrorEl) {
            splashErrorEl.textContent = message;
            splashErrorEl.style.display = 'block';
        } else {
            setAccountStatus(message, true);
        }
        return;
    }
    if (addresses.some(address => !/^0x[0-9a-fA-F]{40}$/.test(address))) {
        if (fromSplash && splashErrorEl) {
            splashErrorEl.textContent = 'Invalid wallet address format';
            splashErrorEl.style.display = 'block';
        } else {
            setAccountStatus('Invalid wallet address format', true);
        }
        return;
    }

    walletAddresses = addresses;
    selectedWallet = walletAddresses.length > 1 ? 'all' : walletAddresses[0];
    syncCurrentAccount();
    updateAccountUI(currentAccount);
    if (remember) {
        saveWalletAddresses();
        clearLinkedWallet();
    }

    // loadAllData clears all wallet-scoped data together when the address changes.
    const detailButton = document.getElementById('history-detail-button');
    if (detailButton) {
        detailButton.disabled = true;
        detailButton.textContent = '🔍 Deep Dive (Loading...)';
    }
    const historyModal = document.getElementById('history-modal');
    if (historyModal) {
        historyModal.style.display = 'none';
    }
    const positionsDetail = document.getElementById('positions-detail');
    if (positionsDetail) {
        positionsDetail.classList.remove('is-open');
        positionsDetail.style.display = 'none';
    }
    if (fromSplash) {
        if (splashErrorEl) splashErrorEl.style.display = 'none';
        if (splashLaunchEl) {
            splashLaunchEl.disabled = true;
            splashLaunchEl.textContent = 'Loading...';
        }
        hideAccountEntry();
    }
    setMainLoading(true, 'Loading account data...');

    const load = loadAllData();
    const launchedRequest = accountRequest;
    try {
        await load;
        if (accountRequest !== launchedRequest) return;
        if (fromSplash) {
            setTimeout(() => {
                document.querySelectorAll('.js-plotly-plot').forEach(el => {
                    Plotly.Plots.resize(el);
                });
            }, 100);
        }
    } catch (err) {
        if (accountRequest !== launchedRequest) return;
        const message = 'Failed to load data: ' + err.message;
        if (fromSplash) {
            stopSplashTyping();
        }
        if (fromSplash && splashErrorEl) {
            showAccountEntry();
            splashErrorEl.textContent = message;
            splashErrorEl.style.display = 'block';
        } else {
            setAccountStatus(message, true);
        }
    } finally {
        if (accountRequest === launchedRequest) setMainLoading(false);
        if (fromSplash && splashLaunchEl) {
            splashLaunchEl.disabled = false;
            splashLaunchEl.textContent = 'Save & load';
        }
    }
}

function applyAccountChange(addressInput) {
    let normalized = (addressInput || '').trim();
    if (!normalized && defaultAccount) {
        normalized = defaultAccount;
    }
    if (normalized && !/^0x[0-9a-fA-F]{40}$/.test(normalized)) {
        setAccountStatus('Invalid wallet address format', true);
        return;
    }
    if (!normalized) {
        setAccountStatus('Enter a wallet address', true);
        return;
    }
    currentAccount = normalized;
    if (accountInputEl) {
        accountInputEl.value = normalized;
    }
    updateAccountUI(currentAccount);
    try {
        localStorage.setItem('dashboardAccount', currentAccount || '');
    } catch (_) {
        // Ignore storage errors
    }
    historyDataCache = null;
    historyDataTimestamp = null;
    const detailButton = document.getElementById('history-detail-button');
    if (detailButton) {
        detailButton.disabled = true;
        detailButton.textContent = '🔍 Deep Dive (Loading...)';
    }
    const historyModal = document.getElementById('history-modal');
    if (historyModal) {
        historyModal.style.display = 'none';
    }
    const positionsDetail = document.getElementById('positions-detail');
    if (positionsDetail) {
        positionsDetail.classList.remove('is-open');
        positionsDetail.style.display = 'none';
    }
    positionsAssetSummary = [];
    openPositionsData = [];
    selectedAssetSymbol = null;
    selectedAssetExpiry = '';
    setAccountStatus('Loading...');
    refreshAllData();
}

function setupAssetSummaryHandlers() {
    const detailClose = document.getElementById('positions-detail-close');
    if (detailClose) {
        detailClose.addEventListener('click', closePositionsDetailPanel);
    }

    document.querySelectorAll('.asset-card').forEach(card => {
        card.addEventListener('click', () => {
            const asset = card.dataset.asset;
            if (!asset) return;
            showAssetPositions(asset);
        });
    });
}

function showAssetPositions(asset) {
    if (!asset) return;
    const previousAsset = selectedAssetSymbol;
    selectedAssetSymbol = asset;
    if (previousAsset !== asset) {
        selectedAssetExpiry = '';
    }
    document.querySelectorAll('.asset-card').forEach(card => {
        card.classList.toggle('selected', card.dataset.asset === asset);
    });
    const detail = document.getElementById('positions-detail');
    if (!detail) return;

    const summary = positionsAssetSummary.find(a => assetSummaryKey(a) === asset);
    const assetPositions = openPositionsData.filter(pos => assetSummaryKey(pos) === asset);
    const expiryOptions = Array.from(new Set(
        assetPositions
            .map(pos => pos.expiry_date)
            .filter(Boolean)
    )).sort((a, b) => {
        const aTs = Date.parse(a);
        const bTs = Date.parse(b);
        if (Number.isNaN(aTs) || Number.isNaN(bTs)) {
            return String(a).localeCompare(String(b));
        }
        return aTs - bTs;
    });
    const effectiveExpiry = selectedAssetExpiry && expiryOptions.includes(selectedAssetExpiry) ? selectedAssetExpiry : '';
    selectedAssetExpiry = effectiveExpiry;
    let positions = effectiveExpiry
        ? assetPositions.filter(pos => pos.expiry_date === effectiveExpiry)
        : assetPositions;
    if (effectiveExpiry && positions.length === 0 && assetPositions.length > 0) {
        selectedAssetExpiry = '';
        positions = assetPositions;
    }

    document.getElementById('positions-detail-title').textContent = `${summary?.symbol || 'Asset'} open positions · ${summary?.chain_name || 'all available records'}`;
    renderAssetDetailFilters(asset, expiryOptions, effectiveExpiry);

    const summaryContainer = document.getElementById('positions-detail-summary');
    if (summaryContainer) {
        if (summary) {
            const filteredNotional = positions.reduce((acc, pos) => acc + (Number(pos.notional) || 0), 0);
            const filteredQuantity = positions.reduce((acc, pos) => acc + (Number(pos.quantity) || 0), 0);
            const filteredPremium = positions.reduce((acc, pos) => acc + (Number(pos.premium) || 0), 0);
            const aprValues = positions
                .map(pos => pos.apr)
                .filter(apr => apr !== null && apr !== undefined)
                .map(apr => Number(apr));
            const avgApr = aprValues.length
                ? aprValues.reduce((acc, apr) => acc + apr, 0) / aprValues.length
                : null;
            summaryContainer.innerHTML = `
                <div class="summary-grid detail-grid">
                    <div class="summary-card">
                        <span class="summary-label">Positions</span>
                        <span class="summary-value">${formatNumber(positions.length || 0, 0)}</span>
                    </div>
                    <div class="summary-card">
                        <span class="summary-label">Quantity</span>
                        <span class="summary-value">${formatNumber(filteredQuantity, 4)}</span>
                    </div>
                    <div class="summary-card">
                        <span class="summary-label">Notional</span>
                        <span class="summary-value">${formatCurrency(filteredNotional || 0)}</span>
                    </div>
                    <div class="summary-card">
                        <span class="summary-label">Premium</span>
                        <span class="summary-value">${formatCurrency(filteredPremium || 0)}</span>
                    </div>
                    <div class="summary-card">
                        <span class="summary-label">Avg APR</span>
                        <span class="summary-value">${avgApr !== null ? formatPercentage(avgApr) : '—'}</span>
                    </div>
                </div>
            `;
        } else {
            summaryContainer.innerHTML = '<p class="empty-state">No summary available for this asset.</p>';
        }
    }

    renderPositionsHeatmap(buildHeatmapSummary(positions, summary?.current_price));
    renderPositionsDetailTable(positions);

    // Inline drawer — expands in place under the asset cards, no overlay
    const firstOpen = detail.style.display === 'none';
    detail.style.display = 'block';
    detail.classList.add('is-open');
    requestAnimationFrame(() => {
        detail.querySelectorAll('.js-plotly-plot').forEach(el => {
            Plotly.Plots.resize(el);
        });
        if (firstOpen) {
            detail.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    });
}

function closePositionsDetailPanel() {
    const detail = document.getElementById('positions-detail');
    if (detail) {
        detail.classList.remove('is-open');
        detail.style.display = 'none';
    }
    document.body.classList.remove('sidepanel-open');
    selectedAssetSymbol = null;
    selectedAssetExpiry = '';
    document.querySelectorAll('.asset-card').forEach(card => card.classList.remove('selected'));
}

function renderAssetDetailFilters(asset, expiryOptions, selectedExpiry) {
    const filters = document.getElementById('positions-detail-filters');
    if (!filters) return;

    const tabs = [
        { value: '', label: 'All', selected: !selectedExpiry },
        ...expiryOptions.map(expiry => {
            const isActive = Date.parse(expiry) > Date.now();
            return {
                value: expiry,
                label: expiry + (isActive ? ' *' : ''),
                selected: selectedExpiry === expiry
            };
        })
    ];

    const tabsHtml = tabs.map(t => `
        <button class="tab-button${t.selected ? ' active' : ''}" data-expiry="${t.value}">${t.label}</button>
    `).join('');

    filters.innerHTML = `<div class="tabs tab-carousel">${tabsHtml}</div>`;

    filters.querySelectorAll('.tab-button').forEach(button => {
        button.addEventListener('click', () => {
            selectedAssetExpiry = button.dataset.expiry || '';
            showAssetPositions(asset);
        });
    });
}

function buildHeatmapSummary(positions, currentPrice = null) {
    const strikeMap = new Map();
    for (const pos of positions || []) {
        const strike = Number(pos.strike) || 0;
        if (!strike) continue;
        const key = String(strike);
        if (!strikeMap.has(key)) {
            strikeMap.set(key, {
                strike,
                count: 0,
                quantity_total: 0,
                premium_total: 0,
                notional_total: 0,
                apr_sum: 0,
                apr_count: 0,
                put_notional: 0,
                call_notional: 0,
                put_count: 0,
                call_count: 0,
            });
        }
        const entry = strikeMap.get(key);
        const notional = Number(pos.notional) || 0;
        entry.count += 1;
        entry.quantity_total += Number(pos.quantity) || 0;
        entry.premium_total += Number(pos.premium) || 0;
        entry.notional_total += notional;
        if (pos.apr !== null && pos.apr !== undefined) {
            entry.apr_sum += Number(pos.apr);
            entry.apr_count += 1;
        }
        const posType = String(pos.type || '').toLowerCase();
        if (posType === 'put') {
            entry.put_notional += notional;
            entry.put_count += 1;
        } else {
            entry.call_notional += notional;
            entry.call_count += 1;
        }
    }

    const strikes = Array.from(strikeMap.values()).map(entry => ({
        strike: entry.strike,
        count: entry.count,
        quantity_total: entry.quantity_total,
        premium_total: entry.premium_total,
        notional_total: entry.notional_total,
        avg_apr: entry.apr_count ? entry.apr_sum / entry.apr_count : null,
        put_notional: entry.put_notional,
        call_notional: entry.call_notional,
        put_count: entry.put_count,
        call_count: entry.call_count,
    })).sort((a, b) => (a.strike || 0) - (b.strike || 0));

    return { strikes, current_price: currentPrice };
}

function renderPositionsHeatmap(summary) {
    const heatmapDiv = document.getElementById('positions-heatmap');
    if (!heatmapDiv) return;

    const strikes = summary?.strikes || [];
    const currentPrice = summary?.current_price;
    if (!strikes.length) {
        heatmapDiv.innerHTML = '<p class="empty-state">No strike distribution yet.</p>';
        return;
    }

    const sorted = [...strikes].sort((a, b) => (a.strike || 0) - (b.strike || 0));
    const strikeValues = sorted.map(s => s.strike);
    const minStrike = strikeValues[0];
    const maxStrike = strikeValues[strikeValues.length - 1];

    // Account positions are sparse more often than the global distribution.
    // Keep each bar visually anchored to its strike instead of letting it span
    // most of the distance to the next strike (and cover the price marker).
    const barWidth = getStrikeBarWidth(strikeValues, 0.4);

    const shapes = [];
    const annotations = [];
    const theme = getPlotlyTheme();

    // Only show ITM zones for a specific active expiry, not "All Expiries"
    const isActiveExpiry = selectedAssetExpiry && Date.parse(selectedAssetExpiry) > Date.now();
    const cp = Number(currentPrice);
    const hasPrice = currentPrice !== null && currentPrice !== undefined && Number.isFinite(cp);

    if (hasPrice && isActiveExpiry) {
        const xPad = barWidth;
        const xMin = minStrike - xPad;
        const xMax = maxStrike + xPad;

        // Count ITM: calls ITM when strike < price, puts ITM when strike > price
        let callsItm = 0, callsItmNotional = 0, putsItm = 0, putsItmNotional = 0;
        for (const s of sorted) {
            if (s.strike < cp) { callsItm += s.call_notional > 0 ? 1 : 0; callsItmNotional += s.call_notional; }
            if (s.strike > cp) { putsItm += s.put_notional > 0 ? 1 : 0; putsItmNotional += s.put_notional; }
        }

        // ITM Calls zone (left of price)
        shapes.push({
            type: 'rect', x0: xMin, x1: cp, y0: 0, y1: 1, yref: 'paper',
            fillcolor: 'rgba(106, 157, 168, 0.05)', line: { width: 0 }, layer: 'below'
        });
        // ITM Puts zone (right of price)
        shapes.push({
            type: 'rect', x0: cp, x1: xMax, y0: 0, y1: 1, yref: 'paper',
            fillcolor: 'rgba(186, 112, 104, 0.05)', line: { width: 0 }, layer: 'below'
        });

        const callZoneMid = (xMin + cp) / 2;
        const putZoneMid = (cp + xMax) / 2;

        if (callsItm > 0 || callsItmNotional > 0) {
            annotations.push({
                x: callZoneMid, y: 1.0, yref: 'paper', yanchor: 'bottom',
                text: `<b>${compactCurrency(callsItmNotional)} call exposure</b><br>${callsItm} target level${callsItm !== 1 ? 's' : ''} at risk`,
                showarrow: false,
                font: { size: 10, color: 'rgba(106, 157, 168, 0.85)', family: 'DM Sans, sans-serif' },
                bgcolor: 'rgba(6,7,9,0.75)', borderpad: 4,
            });
        }
        if (putsItm > 0 || putsItmNotional > 0) {
            annotations.push({
                x: putZoneMid, y: 1.0, yref: 'paper', yanchor: 'bottom',
                text: `<b>${compactCurrency(putsItmNotional)} put exposure</b><br>${putsItm} target level${putsItm !== 1 ? 's' : ''} at risk`,
                showarrow: false,
                font: { size: 10, color: 'rgba(186, 112, 104, 0.85)', family: 'DM Sans, sans-serif' },
                bgcolor: 'rgba(6,7,9,0.75)', borderpad: 4,
            });
        }
    }

    // Current price divider line (always show when price available)
    if (hasPrice) {
        shapes.push({
            type: 'line', x0: cp, x1: cp, y0: 0, y1: 1, yref: 'paper',
            line: {
                color: isActiveExpiry ? theme.priceLineColor : theme.priceLineMutedColor,
                width: 1.5,
                dash: 'dot'
            }
        });
        annotations.push({
            x: cp, y: 0, yref: 'paper', yanchor: 'top', yshift: 6,
            text: `<b>Price ${formatStrike(cp)}</b>`,
            showarrow: false,
            font: { size: 10, color: isActiveExpiry ? '#f4f4f5' : '#6b7387', family: 'DM Sans, sans-serif' },
            bgcolor: 'rgba(6,7,9,0.85)', borderpad: 3,
        });
    }

    const data = [
        {
            type: 'bar', name: 'Put', x: strikeValues,
            y: sorted.map(s => s.put_notional),
            marker: { color: 'rgba(186, 112, 104, 0.7)' },
            width: barWidth,
        },
        {
            type: 'bar', name: 'Call', x: strikeValues,
            y: sorted.map(s => s.call_notional),
            marker: { color: 'rgba(106, 157, 168, 0.7)' },
            width: barWidth,
        },
    ];

    const layout = {
        barmode: 'stack',
        plot_bgcolor: 'transparent', paper_bgcolor: 'transparent',
        font: { family: 'DM Sans, sans-serif', size: 12, color: '#6b7387' },
        margin: { l: 60, r: 20, t: 40, b: 60 },
        xaxis: {
            title: 'Strike', showgrid: false, tickfont: { size: 10 },
            tickprefix: '$', tickangle: -45,
        },
        yaxis: {
            title: 'Notional ($)', gridcolor: 'rgba(170,255,210,0.07)', tickprefix: '$',
        },
        legend: { orientation: 'h', y: -0.12, font: { size: 11 } },
        hoverlabel: {
            bgcolor: '#0c0e13',
            font: { color: '#f2fff7', family: 'DM Sans, sans-serif' },
            bordercolor: 'rgba(170,255,210,0.07)'
        },
        shapes, annotations,
    };

    if (typeof Plotly !== 'undefined') {
        Plotly.newPlot(heatmapDiv, data, layout, { displayModeBar: false, responsive: true }).then(() => {
            Plotly.Plots.resize(heatmapDiv);
        });
    }
}

function renderPositionsDetailTable(positions) {
    const container = document.getElementById('positions-detail-table');
    if (!container) return;

    if (!positions.length) {
        container.innerHTML = '<p class="empty-state">No open positions for this asset.</p>';
        return;
    }

    let html = `
        <table id="positions-detail-asset-table" class="data-table">
            <thead>
                <tr>
                    <th data-sort-key="created">Date</th>
                    <th data-sort-key="strategy">Strategy</th>
                    <th data-sort-key="side">Side</th>
                    <th data-sort-key="type">Type</th>
                    <th data-sort-key="quantity">Quantity</th>
                    <th data-sort-key="strike">Strike</th>
                    <th data-sort-key="premium">Premium</th>
                    <th data-sort-key="apr">APR</th>
                    <th data-sort-key="expiry">Expiry</th>
                </tr>
            </thead>
            <tbody>
    `;

    for (const pos of positions) {
        html += `
            <tr>
                <td data-sort-key="created" data-sort-value="${pos.created_at || ''}">${formatDateLabel(pos.created_at)}</td>
                <td data-sort-key="strategy" data-sort-value="${pos.strategy || ''}">${strategyBadge(pos)}</td>
                <td data-sort-key="side" data-sort-value="${pos.side || ''}">${sideBadge(pos.side)}</td>
                <td data-sort-key="type" data-sort-value="${pos.type || ''}">${pos.type || '—'}</td>
                <td data-sort-key="quantity" data-sort-value="${pos.quantity ?? ''}">${formatNumber(pos.quantity, 4)}</td>
                <td data-sort-key="strike" data-sort-value="${pos.strike ?? ''}">${formatStrike(pos.strike)}</td>
                <td data-sort-key="premium" data-sort-value="${pos.premium ?? ''}">${formatCurrency(pos.premium || 0)}</td>
                <td data-sort-key="apr" data-sort-value="${pos.apr ?? ''}">${formatPercentage(pos.apr)}</td>
                <td data-sort-key="expiry" data-sort-value="${pos.expiry_date || ''}">${formatDateLabel(pos.expiry_date)}</td>
            </tr>
        `;
    }

    html += '</tbody></table>';
    container.innerHTML = html;
    setupSortablePositionsDetailTable();
}

// Collapsible sections functionality
function initCollapsibleSections() {
    const headers = document.querySelectorAll('.collapsible-header');

    headers.forEach(header => {
        const section = header.getAttribute('data-section');
        const content = document.querySelector(`.collapsible-content[data-section="${section}"]`);

        if (!content) return;

        // Restore state from localStorage (default to expanded)
        const savedState = localStorage.getItem(`section-${section}-expanded`);
        const isExpanded = savedState === null ? true : savedState === 'true';

        if (isExpanded) {
            header.classList.add('expanded');
            content.classList.remove('collapsed');
        } else {
            header.classList.remove('expanded');
            content.classList.add('collapsed');
        }

        // Click handler
        header.addEventListener('click', () => {
            const wasExpanded = header.classList.contains('expanded');

            if (wasExpanded) {
                // Collapse
                header.classList.remove('expanded');
                content.classList.add('collapsed');
                localStorage.setItem(`section-${section}-expanded`, 'false');
            } else {
                // Expand
                header.classList.add('expanded');
                content.classList.remove('collapsed');
                localStorage.setItem(`section-${section}-expanded`, 'true');
                // Resize any Plotly charts inside the newly expanded section
                setTimeout(() => {
                    content.querySelectorAll('.js-plotly-plot').forEach(el => {
                        Plotly.Plots.resize(el);
                    });
                }, 350); // wait for CSS max-height transition to finish
            }
        });
    });
}

// Initialize dashboard
document.addEventListener('DOMContentLoaded', () => {
    defaultAccount = document.body.dataset.defaultAccount || '';
    accountInputEl = document.getElementById('account-input');
    accountStatusEl = document.getElementById('account-status');
    accountDisplayEl = document.getElementById('current-wallet-display');
    splashScreenEl = document.getElementById('account-entry-modal');
    mainContentEl = document.getElementById('main-content');
    splashAccountInputEl = document.getElementById('splash-account-input');
    splashLaunchEl = document.getElementById('splash-launch');
    splashTypingEl = document.getElementById('splash-typing');
    splashErrorEl = document.getElementById('splash-error');
    mainLoadingEl = document.getElementById('account-main-loading');
    accountChangeEl = document.getElementById('account-change');
    accountFilterEl = document.getElementById('account-filter');
    const applyButton = document.getElementById('account-apply');

    const savedAccounts = readSavedWallets();
    const addressParam = new URLSearchParams(window.location.search).get('address');
    const linkedWallet = /^0x[0-9a-fA-F]{40}$/.test(addressParam || '') ? addressParam : '';
    const initialAccount = linkedWallet || savedAccounts.join(',');
    currentAccount = '';
    if (splashAccountInputEl) {
        splashAccountInputEl.value = initialAccount;
    }
    updateAccountUI(currentAccount);

    if (applyButton) {
        applyButton.addEventListener('click', () => {
            launchDashboard(accountInputEl ? accountInputEl.value : '', { fromSplash: false });
        });
    }

    if (accountInputEl) {
        accountInputEl.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
                event.preventDefault();
                launchDashboard(accountInputEl.value, { fromSplash: false });
            }
        });
    }

    if (splashLaunchEl) {
        splashLaunchEl.addEventListener('click', () => {
            launchDashboard(splashAccountInputEl ? splashAccountInputEl.value : '', { fromSplash: true });
        });
    }
    if (splashAccountInputEl) {
        splashAccountInputEl.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                launchDashboard(splashAccountInputEl.value, { fromSplash: true });
            }
        });
    }
    if (accountChangeEl) {
        accountChangeEl.addEventListener('click', showAccountEntry);
    }
    document.getElementById('account-entry-cancel')?.addEventListener('click', hideAccountEntry);
    document.getElementById('account-forget')?.addEventListener('click', forgetWallets);
    document.getElementById('account-refresh')?.addEventListener('click', refreshAllData);
    if (accountFilterEl) {
        accountFilterEl.addEventListener('change', () => {
            selectedWallet = accountFilterEl.value;
            syncCurrentAccount();
            updateAccountUI(currentAccount);
            refreshAllData();
        });
    }
    if (splashScreenEl) {
        splashScreenEl.addEventListener('click', event => {
            if (event.target === splashScreenEl && walletAddresses.length) hideAccountEntry();
        });
    }

    initCollapsibleSections();
    initHistoryModal();
    _initPnlControls();
    initActNavScrollSpy();

    const sidepanelBackdrop = document.getElementById('sidepanel-backdrop');
    if (sidepanelBackdrop) {
        sidepanelBackdrop.addEventListener('click', closePositionsDetailPanel);
    }
    document.addEventListener('keydown', (event) => {
        if (splashScreenEl?.style.display === 'flex') {
            if (event.key === 'Escape' && currentAccount) { event.preventDefault(); hideAccountEntry(); }
            if (event.key === 'Tab') {
                const controls = Array.from(splashScreenEl.querySelectorAll('button:not(:disabled), textarea, a[href]')).filter(element => !element.hidden && element.getClientRects().length);
                const first = controls[0], last = controls[controls.length - 1];
                if (event.shiftKey && (document.activeElement === first || !splashScreenEl.contains(document.activeElement))) { event.preventDefault(); last?.focus(); }
                else if (!event.shiftKey && (document.activeElement === last || !splashScreenEl.contains(document.activeElement))) { event.preventDefault(); first?.focus(); }
            }
            return;
        }
        if (event.key !== 'Escape') return;
        const detail = document.getElementById('positions-detail');
        if (detail && detail.classList.contains('is-open')) {
            closePositionsDetailPanel();
        }
    });

    if (initialAccount) {
        launchDashboard(initialAccount, { fromSplash: true, remember: !linkedWallet });
    } else {
        setAccountStatus('Enter a wallet address');
        showAccountEntry();
    }

    // Auto-refresh every 3 minutes
    setInterval(() => {
        if (!document.hidden && currentAccount && mainContentEl && mainContentEl.style.display !== 'none' && splashScreenEl?.style.display !== 'flex') {
            refreshAllData();
        }
    }, 180000);
});
