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
            tabs.innerHTML = '<button class="tab-button active" type="button">No active accumulators</button>';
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
                <span>${fmtUtcDate(maxT)} · Now</span>
            </div>
        `;

        if (selectedMetric === 'tvl') {
            reading.textContent = `Active TVL is ${fmtUsd(v.capital.active_tvl_usdc, 2)} (${fmtPct(v.capital.utilization_pct, 1)} locked backing open puts). Pending deposits of ${fmtUsd(v.capital.pending_deposits_usdc, 2)} enter on the next Friday epoch.`;
        } else if (selectedMetric === 'premium') {
            reading.textContent = `Vault has collected ${fmtUsd(v.economics.cumulative_net_premium_usdc, 2)} net across ${v.economics.total_option_writes} recorded fills (${fmtUsd(v.economics.cumulative_gross_premium_usdc, 2)} gross before the 10% Rysk fee).`;
        } else {
            const epPps = v.state.usd_per_share != null ? fmtUsd(v.state.usd_per_share, 4) : '—';
            const navPps = v.state.implied_nav_per_share != null ? fmtUsd(v.state.implied_nav_per_share, 4) : '—';
            const gain = (v.state.usd_per_share && v.state.implied_nav_per_share)
                ? fmtPct(((v.state.implied_nav_per_share / v.state.usd_per_share) - 1) * 100, 2, true)
                : '—';
            reading.textContent = `Last settled epoch share price: ${epPps}. Implied live NAV/share (Active TVL / total shares): ${navPps} (${gain} accrued premium since last epoch boundary).`;
        }
    }

    function renderSimulator(v) {
        const c = v.active_cycle;
        const strike = c.strike || 55;
        const spot = c.spot_price || strike * 1.07;
        const premPerUnit = c.net_premium_per_unit || 0;
        const periodDays = v.params.period_days || 14;

        document.querySelectorAll('[data-sim-ticker]').forEach(el => { el.textContent = v.underlying; });

        const slider = document.getElementById('sim-price-slider');
        const depositInput = document.getElementById('sim-deposit');
        const presetsEl = document.getElementById('sim-presets');

        const minSlider = Math.max(5, Math.floor(strike * 0.55));
        const maxSlider = Math.ceil(Math.max(spot, strike) * 1.45);
        slider.min = minSlider;
        slider.max = maxSlider;
        slider.value = Math.round(spot * 2) / 2;

        const presetPrices = [
            Math.round(strike * 0.8),
            Math.round(strike * 0.9),
            Math.round(strike),
            Math.round(spot),
            Math.round(spot * 1.15),
        ].filter((val, idx, arr) => arr.indexOf(val) === idx);

        presetsEl.innerHTML = presetPrices.map(px => `
            <button type="button" class="sim-preset-btn" data-sim-px="${px}">$${px}${px === Math.round(strike) ? ' (Strike)' : ''}</button>
        `).join('');

        function update() {
            const dep = Math.max(100, Number(depositInput.value) || 10000);
            const expPx = Number(slider.value) || spot;
            document.getElementById('sim-price-display').textContent = fmtUsd(expPx, 2);

            const contracts = strike > 0 ? dep / strike : 0;
            const netPrem = contracts * premPerUnit;
            const assigned = expPx < strike;

            let endUsd = dep + netPrem;
            if (assigned) {
                endUsd = contracts * expPx + netPrem;
            }
            const retPct = ((endUsd / dep) - 1) * 100;
            const spotUnits = spot > 0 ? dep / spot : 0;
            const spotEndUsd = spotUnits * expPx;
            const vsSpotDiff = endUsd - spotEndUsd;

            const badge = document.getElementById('sim-outcome-badge');
            badge.className = `sim-outcome-badge${assigned ? ' assigned' : ''}`;
            badge.textContent = assigned
                ? `Assigned below $${strike} · Vault flips to Exit mode`
                : `Expires OTM (≥ $${strike}) · Keeps USDC + rolls`;

            document.getElementById('sim-end-usd').textContent = fmtUsd(endUsd, 2);
            document.getElementById('sim-return-pct').textContent = fmtPct(retPct, 2, true);
            document.getElementById('sim-premium-usd').textContent = '+' + fmtUsd(netPrem, 2);
            document.getElementById('sim-vs-spot').textContent = (vsSpotDiff >= 0 ? '+' : '-') + fmtUsd(Math.abs(vsSpotDiff), 2);

            const be = c.breakeven_price ? fmtUsd(c.breakeven_price, 2) : '—';
            const ann = ((netPrem / dep) * (365 / periodDays) * 100).toFixed(1);
            document.getElementById('sim-outcome-note').textContent = assigned
                ? `You acquire ~${contracts.toFixed(2)} ${v.underlying} at an effective cost basis of ${be} (after ${fmtUsd(netPrem, 2)} net premium). Vault stops selling puts so you can withdraw ${v.underlying} + remaining USDC immediately.`
                : `Put expires worthless. You retain your ${fmtUsd(dep, 0)} USDC plus ${fmtUsd(netPrem, 2)} net premium (${ann}% simple APR on this ${periodDays}d cycle) and auto-roll into the next cycle.`;

            presetsEl.querySelectorAll('.sim-preset-btn').forEach(b => {
                b.classList.toggle('active', Math.abs(Number(b.dataset.simPx) - expPx) < 0.26);
            });
        }

        depositInput.oninput = update;
        slider.oninput = update;
        presetsEl.querySelectorAll('.sim-preset-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                slider.value = btn.dataset.simPx;
                update();
            });
        });
        update();
    }

    function renderLedger(v) {
        const body = document.getElementById('vault-ledger-body');
        const rows = (v.ledger || []).filter(ev => ledgerFilter === 'all' || ev.action === ledgerFilter);
        if (!rows.length) {
            body.innerHTML = '<tr><td colspan="7" class="empty-state">No events match this filter yet.</td></tr>';
            return;
        }
        const badgeClass = act => act === 'OPTION_OPENED' ? 'write' : act === 'EPOCH' ? 'epoch' : act === 'INITIATE_WITHDRAW' ? 'withdraw' : '';
        body.innerHTML = rows.map(ev => {
            let details = '';
            if (ev.action === 'OPTION_OPENED') {
                details = `Sold ${Number(ev.contracts).toLocaleString('en-US', { maximumFractionDigits: 1 })} ${esc(v.underlying)} $${ev.strike}P (${fmtCompactUsd(ev.notional)} notional)`;
            } else if (ev.action === 'EPOCH') {
                details = `Epoch roll · Active TVL ${fmtUsd(ev.tvl_usdc, 2)}`;
            } else if (ev.action === 'SETTLE') {
                details = `Option settlement processed · TVL ${fmtUsd(ev.tvl_usdc, 2)}`;
            } else if (ev.action === 'INITIATE_WITHDRAW') {
                details = `LP queued withdrawal for next Friday epoch`;
            } else {
                details = esc(ev.action);
            }
            const txCell = ev.tx_hash
                ? `<a href="${esc(v.explorer_tx_base + ev.tx_hash)}" target="_blank" rel="noopener noreferrer">${esc(ev.tx_hash.slice(0, 8))}… ↗</a>`
                : '—';
            return `
                <tr>
                    <td>${fmtUtcDate(ev.timestamp, true)}</td>
                    <td>Ep ${ev.epoch}</td>
                    <td><span class="event-badge ${badgeClass(ev.action)}">${esc(ev.action)}</span></td>
                    <td>${details}</td>
                    <td class="num">${ev.net_premium ? fmtUsd(ev.net_premium, 2) : '—'}</td>
                    <td class="num">${ev.apr ? fmtPct(ev.apr, 2) : '—'}</td>
                    <td>${txCell}</td>
                </tr>
            `;
        }).join('');
    }

    function renderSelectedVault() {
        renderVaultSelector();
        const v = activeVault();
        if (!v) return;

        const cap = v.capital;
        const cyc = v.active_cycle;
        const econ = v.economics;

        document.getElementById('vault-contract-meta').textContent = `${v.address.slice(0, 8)}…${v.address.slice(-6)} · ${v.chain_label} PhysicalLiquidityPool`;
        document.getElementById('vault-epoch-badge').textContent = `Epoch ${v.state.epoch}`;

        // Capacity bar
        const activePct = cap.cap_active_pct != null ? Math.min(100, cap.cap_active_pct) : 0;
        const pendingPct = (cap.deposit_cap_usdc && cap.pending_deposits_usdc)
            ? Math.min(100 - activePct, (cap.pending_deposits_usdc / cap.deposit_cap_usdc) * 100)
            : 0;
        document.getElementById('cap-seg-active').style.width = `${activePct.toFixed(1)}%`;
        document.getElementById('cap-seg-pending').style.width = `${pendingPct.toFixed(1)}%`;
        document.getElementById('vault-cap-label-left').textContent = `Committed: ${fmtCompactUsd(cap.active_tvl_usdc + (cap.pending_deposits_usdc || 0))} (${fmtPct(cap.cap_committed_pct, 1)} of cap)`;
        document.getElementById('vault-cap-label-right').textContent = `Cap: ${cap.deposit_cap_usdc ? fmtCompactUsd(cap.deposit_cap_usdc) : 'Uncapped'}`;
        document.getElementById('cap-legend-active').textContent = fmtCompactUsd(cap.active_tvl_usdc);
        document.getElementById('cap-legend-pending').textContent = fmtCompactUsd(cap.pending_deposits_usdc);
        document.getElementById('cap-legend-withdraw').textContent = cap.pending_withdrawals_usdc != null ? fmtCompactUsd(cap.pending_withdrawals_usdc) : '—';

        // Left metric switcher values
        document.getElementById('kpi-active-tvl').textContent = fmtCompactUsd(cap.active_tvl_usdc);
        document.getElementById('kpi-active-tvl-sub').textContent = `${fmtPct(cap.utilization_pct, 1)} locked · ${fmtUsd(cap.idle_usdc, 0)} idle`;
        document.getElementById('kpi-cum-premium').textContent = fmtCompactUsd(econ.cumulative_net_premium_usdc);
        document.getElementById('kpi-cum-premium-sub').textContent = `All epochs · ${econ.total_option_writes} writes · ${fmtCompactUsd(econ.cumulative_protocol_fees_usdc)} fees`;
        document.getElementById('kpi-nav-share').textContent = v.state.implied_nav_per_share != null ? fmtUsd(v.state.implied_nav_per_share, 2) : '—';
        document.getElementById('kpi-nav-share-sub').textContent = v.state.usd_per_share != null ? `Epoch price ${fmtUsd(v.state.usd_per_share, 2)}` : 'USD / share';

        renderSeriesChart(v);

        // Right dark-green hero card
        const modeBadge = document.getElementById('cycle-mode-badge');
        modeBadge.textContent = v.state.vault_mode;
        modeBadge.className = `cycle-mode-badge${v.state.vault_mode_tone === 'exit' ? ' is-exit' : v.state.vault_mode_tone === 'paused' ? ' is-paused' : ''}`;

        document.getElementById('hero-cycle-apr').textContent = cyc.weighted_net_apr != null ? fmtPct(cyc.weighted_net_apr, 1) : '—';
        document.getElementById('hero-cycle-sub').textContent = cyc.cycle_yield_pct != null
            ? `${fmtPct(cyc.cycle_yield_pct, 2)} net cycle yield (${fmtUsd(cyc.net_premium_usdc, 0)} across ${cyc.fill_count} fills)`
            : 'No active option written this cycle';
        document.getElementById('hero-cycle-gross').textContent = cyc.weighted_gross_apr != null
            ? `Gross APR: ${fmtPct(cyc.weighted_gross_apr, 1)} · Protocol fee: ${fmtUsd(cyc.protocol_fee_usdc, 2)} (${fmtPct(v.params.performance_fee_pct, 0)})`
            : '';

        document.getElementById('hero-strike-spot').textContent = cyc.strike != null
            ? `$${cyc.strike}P vs ${cyc.spot_price != null ? fmtUsd(cyc.spot_price, 2) : '—'}`
            : '—';
        document.getElementById('hero-cushion-sub').textContent = cyc.otm_cushion_pct != null
            ? (cyc.in_the_money
                ? `${Math.abs(cyc.otm_cushion_pct).toFixed(2)}% ITM (below assignment strike)`
                : `+${cyc.otm_cushion_pct.toFixed(2)}% OTM cushion to assignment`)
            : 'Spot price unavailable';

        document.getElementById('hero-breakeven').textContent = cyc.breakeven_price != null ? fmtUsd(cyc.breakeven_price, 2) : '—';
        const beDisc = (cyc.breakeven_price && cyc.spot_price)
            ? `${(((cyc.breakeven_price / cyc.spot_price) - 1) * 100).toFixed(1)}% vs live spot`
            : '';
        document.getElementById('hero-expiry-sub').textContent = cyc.expiry
            ? `Expires ${fmtUtcDate(cyc.expiry, true)} (${cyc.dte_days}d DTE)${beDisc ? ' · ' + beDisc : ''}`
            : 'No open expiry';

        document.getElementById('hero-open-book').textContent = cyc.open_contracts
            ? `${Number(cyc.open_contracts).toLocaleString('en-US', { maximumFractionDigits: 0 })} ${v.underlying}`
            : '0 contracts';
        document.getElementById('hero-open-book-sub').textContent = cyc.open_notional
            ? `${fmtUsd(cyc.open_notional, 0)} USDC collateral locked · Epoch ${v.state.epoch} (${cyc.fill_count} fills)`
            : 'Collateral currently unallocated';

        document.getElementById('vault-app-link').href = v.app_url;
        document.getElementById('vault-explorer-link').href = v.explorer_url;

        // Open position & RFQ counterparties
        const posBox = document.getElementById('vault-open-position-box');
        if (v.positions && v.positions.length) {
            const p = v.positions[0];
            posBox.innerHTML = `
                <strong>${esc(p.symbol)}</strong>
                ${Number(p.contracts).toLocaleString('en-US', { maximumFractionDigits: 1 })} ${esc(v.underlying)} puts · ${fmtUsd(p.notional, 0)} USDC collateral locked · expires ${fmtUtcDate(p.expiry, true)}
            `;
        } else {
            posBox.innerHTML = '<strong>No open short option</strong>Vault collateral is currently idle in USDC.';
        }

        const mmEl = document.getElementById('vault-mm-breakdown');
        if (v.counterparties && v.counterparties.length) {
            mmEl.innerHTML = v.counterparties.map(mm => `
                <div class="usage-row">
                    <div><span><code>${esc(mm.short_account)}</code></span><strong>${Number(mm.contracts).toLocaleString('en-US', { maximumFractionDigits: 1 })} ${esc(v.underlying)}</strong></div>
                    <div class="usage-track" aria-hidden="true"><span style="width:${Math.min(100, mm.share_pct)}%"></span></div>
                    <small>${fmtPct(mm.share_pct, 1)} of cycle · ${fmtCompactUsd(mm.notional)}</small>
                </div>
            `).join('');
        } else {
            mmEl.innerHTML = '<p class="usage-empty">No open counterparty allocations.</p>';
        }

        // Manual CSP benchmark
        const bm = v.manual_benchmark || {};
        const bmBox = document.getElementById('vault-benchmark-box');
        if (bm.available) {
            const spreadTxt = bm.spread_vs_manual_pp != null
                ? ` (${bm.spread_vs_manual_pp >= 0 ? '+' : ''}${bm.spread_vs_manual_pp.toFixed(1)}pp vs manual weighted APR)`
                : '';
            bmBox.innerHTML = `
                <strong>Manual ${esc(v.underlying)} CSPs (${bm.window_days}d):</strong> ${fmtPct(bm.weighted_apr, 1)} weighted / ${fmtPct(bm.median_apr, 1)} median across ${bm.trade_count} trades (${fmtCompactUsd(bm.total_notional)} notional, avg ${bm.avg_dte}d tenor).<br>
                Accumulator cycle net APR: <strong>${fmtPct(cyc.weighted_net_apr, 1)}</strong>${spreadTxt}.
            `;
        } else {
            bmBox.innerHTML = `<strong>Manual ${esc(v.underlying)} CSP benchmark:</strong> Waiting for 30d ${esc(v.underlying)} put records in the local trade sync database. Comparison populates automatically when synced.`;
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
        document.getElementById('econ-fee-runrate').textContent = econ.illustrative_annual_fee_runrate_usdc != null
            ? fmtCompactUsd(econ.illustrative_annual_fee_runrate_usdc) + '/yr*'
            : '—';
        document.getElementById('econ-apr-floor').textContent = `${fmtPct(v.params.min_apr_floor, 0)} (auto-pauses below)`;

        renderSimulator(v);
        renderLedger(v);
    }

    function renderDirectory() {
        const pools = (overviewData && overviewData.other_pools) || [];
        document.getElementById('directory-summary-count').textContent = `${pools.length} non-accumulator pools disclosed`;
        const statusLabels = {
            active_institutional: 'Active Institutional',
            historical_institutional: 'Historical',
            unfunded_shell: 'Unfunded / Shell',
            internal_test: 'Internal Test',
        };
        const body = document.getElementById('vault-directory-body');
        if (!pools.length) {
            body.innerHTML = '<tr><td colspan="7" class="empty-state">No additional pools found.</td></tr>';
            return;
        }
        body.innerHTML = pools.map(p => `
            <tr>
                <td><strong>${esc(p.name)}</strong></td>
                <td>${esc(p.chain_label)}</td>
                <td>${esc(p.type || '—')}</td>
                <td><span class="status-pill ${esc(p.status)}">${esc(statusLabels[p.status] || p.status)}</span></td>
                <td class="num">${p.open_positions}</td>
                <td class="num">${p.snapshot_count}</td>
                <td><a href="${esc(p.explorer_url)}" target="_blank" rel="noopener noreferrer">${esc(p.address.slice(0, 8))}… ↗</a></td>
            </tr>
        `).join('');
    }

    function renderMethodology() {
        const list = document.getElementById('vault-methodology-list');
        const notes = (overviewData && overviewData.methodology && overviewData.methodology.transparency_notes) || [];
        list.innerHTML = notes.map(n => `<li>${esc(n)}</li>`).join('')
            + '<li>*Illustrative annual fee pace extrapolates the current single cycle fee over 365 days; actual protocol revenue varies with TVL, IV, and whether the vault enters Paused or Exit mode.</li>';
    }

    function renderStatusBar() {
        const bar = document.getElementById('vault-status-bar');
        const s = overviewData.summary;
        const ts = fmtUtcDate(overviewData.fetched_at, true);
        bar.className = `protocol-status${overviewData.stale ? ' is-stale' : ''}`;
        bar.replaceChildren();
        const span = document.createElement('span');
        span.textContent = `${overviewData.stale ? 'Showing cached snapshot. ' : ''}Observed ${ts} · ${s.accumulator_count} live Accumulator (${fmtCompactUsd(s.active_accumulator_tvl_usdc)} active TVL + ${fmtCompactUsd(s.pending_accumulator_deposits_usdc)} pending) · ${s.other_pool_count} other V8 pools disclosed separately.`;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'text-action';
        btn.textContent = 'Refresh live data';
        btn.addEventListener('click', () => loadVaults(true));
        bar.append(span, btn);
    }

    async function loadVaults(forceRefresh = false) {
        const bar = document.getElementById('vault-status-bar');
        bar.textContent = 'Querying live HyperEVM state and Rysk V8 pool API…';
        try {
            const resp = await fetch(`/api/vaults/overview${forceRefresh ? '?refresh=1' : ''}`, { cache: 'no-store' });
            const json = await resp.json();
            if (!resp.ok || !json.success) throw new Error(json.error || 'Failed to load vaults');
            overviewData = json;
            renderStatusBar();
            renderSelectedVault();
            renderDirectory();
            renderMethodology();
        } catch (err) {
            bar.className = 'protocol-status is-stale';
            bar.textContent = `Vault telemetry unavailable: ${err.message}`;
        }
    }

    document.addEventListener('DOMContentLoaded', () => {
        if (typeof initTheme === 'function') initTheme();
        const themeBtn = document.getElementById('theme-toggle');
        if (themeBtn && typeof toggleTheme === 'function') {
            themeBtn.addEventListener('click', toggleTheme);
        }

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
