// Rysk V8 Vaults & Accumulators view. Live on-chain & Rysk API telemetry.
(() => {
    let overviewData = null;
    let selectedVaultIdx = 0;
    let selectedMetric = 'tvl';
    let ledgerFilter = 'all';

    function fmtUsd(val, decimals = 0) {
        if (val == null || Number.isNaN(Number(val))) return '—';
        return '$' + Number(val).toLocaleString('en-US', {
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals,
        });
    }

    function fmtCompactUsd(val) {
        if (val == null || Number.isNaN(Number(val))) return '—';
        const n = Number(val);
        const abs = Math.abs(n);
        const sign = n < 0 ? '-' : '';
        if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
        if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}k`;
        return `${sign}$${abs.toFixed(2)}`;
    }

    function fmtPct(val, decimals = 1, signed = false) {
        if (val == null || Number.isNaN(Number(val))) return '—';
        const n = Number(val);
        const prefix = signed && n > 0 ? '+' : '';
        return `${prefix}${n.toFixed(decimals)}%`;
    }

    function fmtUtcDate(ts, withTime = false) {
        if (!ts) return '—';
        const d = new Date(ts * 1000);
        if (withTime) {
            return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
        }
        return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    }

    function esc(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function activeVault() {
        if (!overviewData || !overviewData.accumulators || !overviewData.accumulators.length) return null;
        return overviewData.accumulators[selectedVaultIdx] || overviewData.accumulators[0];
    }

    function renderVaultSelector() {
        const tabs = document.getElementById('vault-selector-tabs');
        const pills = document.getElementById('vault-meta-pills');
        const list = (overviewData && overviewData.accumulators) || [];
        if (!list.length) {
            tabs.textContent = overviewData ? 'No active accumulators' : 'Unavailable';
            pills.innerHTML = '';
            return;
        }
        tabs.innerHTML = list.map((v, idx) => `
            <button class="tab-button ${idx === selectedVaultIdx ? 'active' : ''}" type="button" data-vault-idx="${idx}" aria-pressed="${idx === selectedVaultIdx}">
                ${esc(v.name)} · $${esc(v.params.target_strike)}P
            </button>
        `).join('');
        tabs.querySelectorAll('button[data-vault-idx]').forEach(btn => {
            btn.addEventListener('click', () => {
                selectedVaultIdx = Number(btn.dataset.vaultIdx);
                renderSelectedVault();
            });
        });

        const v = activeVault();
        const blockPill = v.state.onchain_verified && v.state.block_number
            ? `<span class="vault-pill verified">On-chain verified · block <strong>${v.state.block_number.toLocaleString('en-US')}</strong></span>`
            : `<span class="vault-pill">API snapshot only</span>`;
        pills.innerHTML = `
            ${blockPill}
            <span class="vault-pill">${esc(v.chain_label)} · <strong>${v.params.period_days}d</strong> roll</span>
            <span class="vault-pill">Fee <strong>${fmtPct(v.params.performance_fee_pct, 0)}</strong> on premium</span>
        `;
    }

    function niceCeil(val) {
        if (val <= 0) return 10;
        const exp = Math.pow(10, Math.floor(Math.log10(val)));
        const frac = val / exp;
        const nice = frac <= 1 ? 1 : frac <= 1.2 ? 1.2 : frac <= 1.5 ? 1.5 : frac <= 2 ? 2 : frac <= 2.5 ? 2.5 : frac <= 3 ? 3 : frac <= 4 ? 4 : frac <= 5 ? 5 : frac <= 6 ? 6 : frac <= 8 ? 8 : 10;
        return nice * exp;
    }

    function fmtAxisUsd(val, decimals = 0) {
        if (val === 0) return '$0';
        const abs = Math.abs(val);
        if (abs >= 1e6) return `$${(val / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
        if (abs >= 1e3) return `$${(val / 1e3).toFixed(abs >= 1e4 ? 0 : 1).replace(/\.0$/, '')}k`;
        return fmtUsd(val, decimals);
    }

    function renderSeriesChart(v) {
        const chart = document.getElementById('vault-series-chart');
        const reading = document.getElementById('vault-series-reading');
        let pts = [];
        let label = '';
        let fmtAxis = x => fmtAxisUsd(x);

        if (selectedMetric === 'tvl') {
            pts = (v.series.tvl || []).map(p => ({ t: p.timestamp, y: p.tvl_usdc }));
            if (pts.length && overviewData && overviewData.fetched_at > pts[pts.length - 1].t) {
                pts.push({ t: overviewData.fetched_at, y: v.capital.active_tvl_usdc, carry: true });
            }
            label = 'Active TVL (USDC)';
            fmtAxis = x => fmtAxisUsd(x);
        } else if (selectedMetric === 'premium') {
            pts = (v.series.premium || []).map(p => ({ t: p.timestamp, y: p.cum_net_premium }));
            if (pts.length && overviewData && overviewData.fetched_at > pts[pts.length - 1].t) {
                pts.push({ t: overviewData.fetched_at, y: pts[pts.length - 1].y, carry: true });
            }
            label = 'Cumulative net option premium (USDC)';
            fmtAxis = x => fmtAxisUsd(x);
        } else {
            pts = (v.series.pps || []).map(p => ({ t: p.timestamp, y: p.usd_per_share }));
            if (v.state.implied_nav_per_share != null && pts.length) {
                pts.push({ t: overviewData.fetched_at, y: v.state.implied_nav_per_share });
            }
            label = 'USD per vault share';
            fmtAxis = x => fmtUsd(x, 2);
        }

        if (pts.length < 2) {
            chart.innerHTML = '<p class="pace-empty">Waiting for additional epoch observations to plot this curve.</p>';
            reading.textContent = 'More data points appear automatically as epochs and fills settle.';
            return;
        }

        const ys = pts.map(p => p.y);
        const minY = selectedMetric === 'pps' ? Math.floor(Math.min(...ys) * 10) / 10 : 0;
        const maxY = selectedMetric === 'pps'
            ? Math.ceil(Math.max(...ys) * 10) / 10
            : niceCeil(Math.max(...ys) * 1.04);
        const spanY = Math.max(1e-6, maxY - minY);
        const minT = pts[0].t;
        const maxT = Math.max(pts[pts.length - 1].t, minT + 1);
        const spanT = maxT - minT;
        const padLeft = 6;
        const padRight = 10;
        const plotW = 600 - padLeft - padRight;

        const coords = pts.map(p => {
            const x = padLeft + ((p.t - minT) / spanT) * plotW;
            const y = 124 - ((p.y - minY) / spanY) * 116;
            return `${x.toFixed(2)},${y.toFixed(2)}`;
        });
        const polyLine = coords.join(' ');
        const firstX = coords[0].split(',')[0];
        const lastX = coords[coords.length - 1].split(',')[0];
        const fillPoints = `${firstX},124 ${polyLine} ${lastX},124`;
        const dots = pts.map((p, i) => {
            const [x, y] = coords[i].split(',');
            return `<circle cx="${x}" cy="${y}" r="${p.carry ? '3.5' : '2.8'}" fill="var(--accent)"/>`;
        }).join('');
        const midT = Math.round((minT + maxT) / 2);

        chart.innerHTML = `
            <div class="pace-legend"><span>${esc(label)}</span></div>
            <div class="pace-plot" role="img" aria-label="${esc(label)} from ${fmtAxis(pts[0].y)} to ${fmtAxis(pts[pts.length - 1].y)}">
                <div class="pace-axis" aria-hidden="true">
                    <span>${esc(fmtAxis(maxY))}</span>
                    <span>${esc(fmtAxis((maxY + minY) / 2))}</span>
                    <span>${esc(fmtAxis(minY))}</span>
                </div>
                <svg viewBox="0 0 600 130" preserveAspectRatio="none" aria-hidden="true">
                    <path class="pace-rule" d="M0 8 H600 M0 66 H600 M0 124 H600"/>
                    <polygon class="pace-fill" points="${fillPoints}"/>
                    <polyline class="pace-current" points="${polyLine}"/>
                    ${dots}
                </svg>
            </div>
            <div class="pace-dates">
                <span>${fmtUtcDate(minT)}</span>
                <span>${fmtUtcDate(midT)}</span>
                <span>${fmtUtcDate(maxT)}</span>
            </div>
        `;

        if (selectedMetric === 'tvl') {
            reading.textContent = `${fmtUsd(v.capital.locked_usdc, 2)} backs open puts and ${fmtUsd(v.capital.idle_usdc, 2)} is idle. Active TVL excludes pending deposits.`;
        } else if (selectedMetric === 'premium') {
            reading.textContent = `Vault has collected ${fmtUsd(v.economics.cumulative_net_premium_usdc, 2)} net across ${v.economics.total_option_writes} recorded fills (${fmtUsd(v.economics.cumulative_gross_premium_usdc, 2)} gross before fees).`;
        } else {
            const epPps = v.state.usd_per_share != null ? fmtUsd(v.state.usd_per_share, 4) : '—';
            const navPps = v.state.implied_nav_per_share != null ? fmtUsd(v.state.implied_nav_per_share, 4) : '—';
            const gain = (v.state.usd_per_share && v.state.implied_nav_per_share)
                ? fmtPct(((v.state.implied_nav_per_share / v.state.usd_per_share) - 1) * 100, 2, true)
                : '—';
            reading.textContent = `Estimated NAV is ${navPps} per share, based on active TVL divided by shares outstanding. Last epoch price was ${epPps} (${gain} change).`;
        }
    }

    function renderLedger(v) {
        const body = document.getElementById('vault-ledger-body');
        const rows = (v.ledger || []).filter(ev => ledgerFilter === 'all' || ev.action === ledgerFilter);
        if (!rows.length) {
            body.innerHTML = '<tr><td colspan="7" class="empty-state">No events match this filter yet.</td></tr>';
            return;
        }
        const eventNames = {
            OPTION_OPENED: 'Put sold', EPOCH: 'Epoch roll', SETTLE: 'Settlement', INITIATE_WITHDRAW: 'Withdrawal',
        };
        const badgeClass = act => act === 'OPTION_OPENED' ? 'write' : act === 'EPOCH' ? 'epoch' : act === 'INITIATE_WITHDRAW' ? 'withdraw' : '';
        body.innerHTML = rows.map(ev => {
            let details = '';
            if (ev.action === 'OPTION_OPENED') {
                details = `Sold ${Number(ev.contracts).toLocaleString('en-US', { maximumFractionDigits: 1 })} ${esc(v.underlying)} $${ev.strike}P (${fmtCompactUsd(ev.notional)} notional)`;
            } else if (ev.action === 'EPOCH' || ev.action === 'SETTLE') {
                details = `Active TVL ${fmtUsd(ev.tvl_usdc, 2)}`;
            } else if (ev.action === 'INITIATE_WITHDRAW') {
                details = 'Queued for processing';
            } else {
                details = esc(ev.action);
            }
            const txCell = ev.tx_hash
                ? `<a href="${esc(v.explorer_tx_base + ev.tx_hash)}" target="_blank" rel="noopener noreferrer">${esc(ev.tx_hash.slice(0, 8))}… ↗</a>`
                : '—';
            return `
                <tr>
                    <td class="ledger-time">${fmtUtcDate(ev.timestamp, true)}</td>
                    <td class="ledger-epoch">Ep ${ev.epoch}</td>
                    <td class="ledger-event"><span class="event-badge ${badgeClass(ev.action)}">${esc(eventNames[ev.action] || ev.action)}</span></td>
                    <td class="ledger-details">${details}</td>
                    <td class="num ledger-premium">${ev.net_premium != null ? `<span>Net premium </span>${fmtUsd(ev.net_premium, 2)}` : '—'}</td>
                    <td class="num ledger-apr">${ev.apr != null ? `<span>APR </span>${fmtPct(ev.apr, 2)}` : '—'}</td>
                    <td class="ledger-tx">${txCell}</td>
                </tr>
            `;
        }).join('');
    }

    function renderSelectedVault() {
        renderVaultSelector();
        const v = activeVault();
        for (const section of document.querySelectorAll('#vault-hero, #vault-analytics, #vault-ledger')) {
            section.hidden = !v;
        }
        if (!v) return;

        const cap = v.capital;
        const cyc = v.active_cycle;
        const econ = v.economics;

        document.getElementById('vault-epoch-badge').textContent = `Epoch ${v.state.epoch}`;

        const hasCapacity = cap.deposit_cap_usdc > 0 && cap.pending_deposits_usdc != null;
        document.querySelector('.vault-cap-track').hidden = !hasCapacity;
        const committed = hasCapacity ? cap.active_tvl_usdc + cap.pending_deposits_usdc : null;
        const activePct = Math.min(100, cap.cap_active_pct || 0);
        const pendingPct = hasCapacity
            ? Math.min(100 - activePct, cap.pending_deposits_usdc / cap.deposit_cap_usdc * 100)
            : 0;
        document.getElementById('cap-seg-active').style.width = `${activePct}%`;
        document.getElementById('cap-seg-pending').style.width = `${pendingPct}%`;
        document.getElementById('vault-cap-label-left').textContent = hasCapacity
            ? `${fmtPct(cap.cap_committed_pct, 1)} committed` : 'Capacity unavailable';
        document.getElementById('vault-cap-label-right').textContent = `${fmtCompactUsd(cap.deposit_cap_usdc)} cap`;
        document.getElementById('cap-legend-active').textContent = fmtCompactUsd(cap.active_tvl_usdc);
        document.getElementById('cap-legend-pending').textContent = fmtCompactUsd(cap.pending_deposits_usdc);
        document.getElementById('cap-legend-remaining').textContent = hasCapacity
            ? fmtCompactUsd(Math.max(0, cap.deposit_cap_usdc - committed)) : '—';

        // Left metric switcher values
        document.getElementById('kpi-active-tvl').textContent = fmtCompactUsd(cap.active_tvl_usdc);
        document.getElementById('kpi-active-tvl-sub').textContent = `${fmtPct(cap.utilization_pct, 1)} locked · ${fmtUsd(cap.idle_usdc, 0)} idle`;
        document.getElementById('kpi-cum-premium').textContent = fmtCompactUsd(econ.cumulative_net_premium_usdc);
        document.getElementById('kpi-cum-premium-sub').textContent = `${econ.total_option_writes} writes · all cycles`;
        document.getElementById('kpi-nav-share').textContent = v.state.implied_nav_per_share != null ? fmtUsd(v.state.implied_nav_per_share, 2) : '—';
        document.getElementById('kpi-nav-share-sub').textContent = v.state.usd_per_share != null ? `Prior epoch ${fmtUsd(v.state.usd_per_share, 2)}` : 'USD / share';

        renderSeriesChart(v);

        // Right dark-green hero card
        const modeBadge = document.getElementById('cycle-mode-badge');
        modeBadge.textContent = { normal: 'Selling puts', paused: 'Paused / idle', exit: 'Assigned' }[v.state.vault_mode_tone] || v.state.vault_mode;
        modeBadge.className = `cycle-mode-badge is-${v.state.vault_mode_tone}`;

        const hasOpenPuts = cyc.open_contracts > 0;
        const cycleNotional = cyc.fills?.reduce((sum, fill) => sum + fill.notional, 0) ?? cyc.open_notional;
        document.getElementById('hero-cycle-yield').textContent = fmtPct(cyc.cycle_yield_pct, 2);
        document.getElementById('hero-cycle-sub').textContent = cyc.cycle_yield_pct != null
            ? `${fmtUsd(cyc.net_premium_usdc, 2)} net premium on ${fmtUsd(cycleNotional)} collateral`
            : hasOpenPuts ? 'Waiting for fill data' : 'No open puts this cycle';
        document.getElementById('hero-cycle-apr').textContent = cyc.weighted_net_apr != null
            ? `${fmtPct(cyc.weighted_net_apr)} net APR · ${fmtPct(cyc.weighted_gross_apr)} gross APR` : '';

        document.getElementById('hero-expiry').textContent = fmtUtcDate(cyc.expiry);
        document.getElementById('hero-expiry-sub').textContent = cyc.expiry
            ? `${fmtUtcDate(cyc.expiry, true).slice(11)} · ${cyc.dte_days > 0 ? Number(cyc.dte_days.toFixed(1)) + ' days left' : 'Awaiting settlement'}` : '';
        document.getElementById('hero-strike-spot').textContent = hasOpenPuts
            ? `${fmtUsd(cyc.strike, 2)} / ${fmtUsd(cyc.spot_price, 2)}` : '—';
        document.getElementById('hero-cushion-sub').textContent = !hasOpenPuts ? ''
            : cyc.otm_cushion_pct == null ? 'Reference price unavailable'
            : cyc.otm_cushion_pct === 0 ? 'Reference price equals the strike'
            : `Strike is ${fmtPct(Math.abs(cyc.otm_cushion_pct), 2)} ${cyc.in_the_money ? 'above' : 'below'} the reference price`;
        document.getElementById('hero-breakeven').textContent = fmtUsd(cyc.breakeven_price, 2);
        document.getElementById('hero-breakeven-sub').textContent = cyc.net_premium_per_unit != null
            ? `Strike less ${fmtUsd(cyc.net_premium_per_unit, 2)} net premium per ${v.underlying}` : '';
        document.getElementById('hero-open-book').textContent = hasOpenPuts
            ? `${cyc.open_contracts.toLocaleString('en-US')} ${v.underlying}` : '—';
        document.getElementById('hero-open-book-sub').textContent = hasOpenPuts
            ? `${fmtPct(cap.utilization_pct)} of active TVL locked` : '';

        document.getElementById('vault-app-link').href = v.app_url;
        document.getElementById('vault-explorer-link').href = v.explorer_url;

        // Open position & RFQ counterparties
        const posBox = document.getElementById('vault-open-position-box');
        posBox.textContent = v.positions?.length
            ? v.positions.map(p => `${p.contracts.toLocaleString('en-US')} ${v.underlying} puts at ${fmtUsd(p.strike, 2)} · ${fmtUtcDate(p.expiry)} expiry`).join(' / ')
            : 'No open positions.';

        const mmEl = document.getElementById('vault-mm-breakdown');
        if (v.counterparties && v.counterparties.length) {
            mmEl.innerHTML = v.counterparties.map(mm => `
                <div class="usage-row">
                    <div><span><code>${esc(mm.short_account)}</code></span><strong>${Number(mm.contracts).toLocaleString('en-US', { maximumFractionDigits: 1 })} ${esc(v.underlying)}</strong></div>
                    <div class="usage-track" aria-hidden="true"><span style="width:${Math.min(100, mm.share_pct)}%"></span></div>
                    <small>${fmtPct(mm.share_pct, 1)} of contracts · ${fmtCompactUsd(mm.notional)}</small>
                </div>
            `).join('');
        } else {
            mmEl.innerHTML = '<p class="usage-empty">No open counterparty allocations.</p>';
        }

        // Manual CSP benchmark
        const bm = v.manual_benchmark || {};
        const bmBox = document.getElementById('vault-benchmark-box');
        if (bm.available) {
            bmBox.innerHTML = `
                <strong>${fmtPct(bm.weighted_apr)} weighted APR</strong> · ${fmtPct(bm.median_apr)} median<br>
                ${bm.trade_count.toLocaleString('en-US')} ${esc(v.underlying)} puts over ${bm.window_days} days · ${fmtCompactUsd(bm.total_notional)} notional.
                Strikes and expiries vary.
            `;
        } else {
            bmBox.textContent = `No recent ${v.underlying} put sales available for comparison.`;
        }

        // Queue & Fee economics
        document.getElementById('econ-pending-in').textContent = cap.pending_deposits_usdc != null ? '+' + fmtUsd(cap.pending_deposits_usdc, 2) : '—';
        document.getElementById('econ-pending-out').textContent = cap.pending_withdrawals_usdc != null
            ? `-${fmtUsd(cap.pending_withdrawals_usdc, 2)} (${Number(cap.pending_withdrawals_shares).toFixed(1)} sh)`
            : '—';
        const netFlowEl = document.getElementById('econ-net-flow');
        if (cap.net_queued_flow_usdc != null) {
            netFlowEl.textContent = (cap.net_queued_flow_usdc >= 0 ? '+' : '-') + fmtUsd(Math.abs(cap.net_queued_flow_usdc), 2);
            netFlowEl.className = cap.net_queued_flow_usdc >= 0 ? 'pos' : 'neg';
        } else {
            netFlowEl.textContent = '—';
            netFlowEl.className = '';
        }
        document.getElementById('econ-cum-fees').textContent = fmtUsd(econ.cumulative_protocol_fees_usdc, 2);
        document.getElementById('econ-cycle-fees').textContent = cyc.fill_count ? fmtUsd(cyc.protocol_fee_usdc, 2) : '—';
        document.getElementById('econ-apr-floor').textContent = fmtPct(v.params.min_apr_floor, 0);

        renderLedger(v);
    }

    function renderStatusBar(error = false) {
        const bar = document.getElementById('vault-status-bar');
        const ts = overviewData ? fmtUtcDate(overviewData.fetched_at, true) : null;
        bar.className = `protocol-status${error || overviewData?.stale ? ' is-stale' : ''}`;
        bar.replaceChildren();
        const span = document.createElement('span');
        if (error) {
            span.textContent = ts ? `Refresh failed. Showing data from ${ts}.` : 'Vault data is unavailable.';
        } else {
            span.textContent = `${overviewData.stale ? 'Cached snapshot' : 'Updated'} ${ts}`;
        }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'text-action';
        btn.textContent = error ? 'Try again' : 'Refresh data';
        btn.addEventListener('click', () => loadVaults(true));
        bar.append(span, btn);
    }

    async function loadVaults(forceRefresh = false) {
        const bar = document.getElementById('vault-status-bar');
        bar.textContent = 'Loading vault data…';
        try {
            const resp = await fetch(`/api/vaults/overview?scope=accumulators${forceRefresh ? '&refresh=1' : ''}`, { cache: 'no-store' });
            const json = await resp.json();
            if (!resp.ok || !json.success) throw new Error(json.error || 'Failed to load vaults');
            const previousAddress = activeVault()?.address;
            overviewData = json;
            selectedVaultIdx = Math.max(0, json.accumulators.findIndex(v => v.address === previousAddress));
            renderStatusBar();
            renderSelectedVault();
        } catch (err) {
            renderStatusBar(true);
            if (!overviewData) renderSelectedVault();
        }
    }

    document.addEventListener('DOMContentLoaded', () => {
        document.querySelectorAll('#vault-series-kpis button[data-vault-metric]').forEach(btn => {
            btn.addEventListener('click', () => {
                selectedMetric = btn.dataset.vaultMetric;
                document.querySelectorAll('#vault-series-kpis button').forEach(b => {
                    b.setAttribute('aria-pressed', String(b === btn));
                });
                const v = activeVault();
                if (v) renderSeriesChart(v);
            });
        });

        document.querySelectorAll('#ledger-filter-tabs button[data-ledger-filter]').forEach(btn => {
            btn.addEventListener('click', () => {
                ledgerFilter = btn.dataset.ledgerFilter;
                document.querySelectorAll('#ledger-filter-tabs button').forEach(b => {
                    b.classList.toggle('active', b === btn);
                    b.setAttribute('aria-pressed', String(b === btn));
                });
                const v = activeVault();
                if (v) renderLedger(v);
            });
        });

        loadVaults(false);
    });
})();
