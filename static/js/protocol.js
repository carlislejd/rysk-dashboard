// Overview reads the same stored executions as Research. No wallet data here.
let protocolDays = 30;
let protocolRequest = 0;
let paceMetric = 'notional';
let protocolData = null;

function renderTradingPace(data) {
    const chart = document.getElementById('pace-chart');
    const reading = document.getElementById('pace-reading');
    const rows = data.daily_activity;
    const compare = data.window.comparison_available;
    const fmt = value => paceMetric === 'trades' ? formatNumber(value, 0) : compactCurrency(value, 1);
    const series = period => {
        const totals = [0];
        for (const row of rows) totals.push(totals[totals.length - 1] + row[period][paceMetric]);
        return totals;
    };
    const observedAt = Math.max(data.observation.last_trade_at || 0, data.observation.last_sync_at || 0);
    const observedDays = data.observation.is_stale
        ? Math.max(0, Math.min(rows.length, (observedAt + 1 - data.window.start_at) / 86400)) : rows.length;
    const current = series('current').slice(0, Math.ceil(observedDays) + 1);
    const date = epoch => new Date(epoch * 1000).toLocaleDateString('en-US', {month: 'short', day: 'numeric', timeZone: 'UTC'});
    const coverageEnd = 600 * observedDays / rows.length;
    const prior = compare ? series('previous') : [];
    const peak = Math.max(0, ...current, ...prior);
    if (peak === 0) {
        chart.innerHTML = '<p class="pace-empty">No recorded activity to plot in this window.</p>';
    } else {
        const points = (values, endDay = rows.length) => values.map((value, index) => `${(Math.min(index, endDay) * 600 / rows.length).toFixed(2)},${(125 - 119 * value / peak).toFixed(2)}`).join(' ');
        const metricName = {notional:'traded notional', premium:'gross premium', trades:'executions'}[paceMetric];
        chart.innerHTML = `<div class="pace-legend"><span>Selected ${protocolDays}d</span>${compare ? '<span class="pace-prior-label">Previous ' + protocolDays + 'd</span>' : ''}${observedDays < rows.length ? '<span class="pace-gap-label">Coverage ends ' + date(observedAt) + '</span>' : ''}</div>
            <div class="pace-plot" role="img" aria-label="Cumulative ${metricName}. Selected ${protocolDays} days: ${fmt(current.at(-1))}.${compare ? ' Previous ' + protocolDays + ' days: ' + fmt(prior.at(-1)) + '.' : ''}">
            <div class="pace-axis" aria-hidden="true"><span>${fmt(peak)}</span><span>${fmt(peak / 2)}</span><span>0</span></div>
            <svg viewBox="0 0 600 130" preserveAspectRatio="none" aria-hidden="true"><path class="pace-rule" d="M0 6 H600 M0 65.5 H600 M0 125 H600"/>
            ${observedDays < rows.length ? `<rect class="pace-gap" x="${coverageEnd}" y="5" width="${600 - coverageEnd}" height="120"/>` : ''}
            <polygon class="pace-fill" points="0,125 ${points(current, observedDays)} ${coverageEnd},125"/>
            ${compare ? '<polyline class="pace-prior" points="' + points(prior) + '"/>' : ''}
            <polyline class="pace-current" points="${points(current, observedDays)}"/></svg></div>
            <div class="pace-dates"><span>${date(data.window.start_at)}</span><span>${date(data.window.end_at)} · Day ${protocolDays}</span></div>`;
    }
    const m = data.metrics;
    if (!m.trades.value) {
        reading.textContent = protocolDays === 90 ? 'Choose a different network or explore the historical flow below.' : 'Choose a longer activity window to view earlier executions.';
        return;
    }
    const daily = paceMetric === 'trades';
    if (daily && data.observation.is_stale) {
        const activeDays = rows.filter(row => row.current.trades > 0).length;
        reading.textContent = `Executions were recorded on ${activeDays} ${activeDays === 1 ? 'day' : 'days'} in this window.`;
        return;
    }
    const value = (period) => daily ? (m.trades[period] / protocolDays).toFixed(1) : compactCurrency(m[paceMetric][period] / m.trades[period], 1);
    const subject = { trades:'Executions averaged', premium:'Gross premium averaged', notional:'Trade size averaged' }[paceMetric];
    reading.textContent = `${subject} ${value('value')} ${daily ? 'per day' : 'per execution'}${compare && m.trades.previous ? ', compared with ' + value('previous') + ' in the previous window' : ''}.`;
}

function protocolComparison(metric, days, stale) {
    if (stale) return 'Recorded activity · collection may be incomplete';
    if (metric.change_pct == null) return `No comparable prior ${days}d activity`;
    const change = Number(metric.change_pct);
    return `${change > 0 ? '+' : ''}${change.toFixed(1)}% vs previous ${days}d`;
}

function protocolPercent(value) {
    return value == null ? '—' : `${Number(value).toFixed(1)}%`;
}

function protocolBar(label, amount, percent, variant = '') {
    const width = Math.max(0, Math.min(100, Number(percent) || 0));
    return `<div class="usage-row"><div><span>${escapeAttr(label)}</span><strong>${escapeAttr(amount)}</strong></div><div class="usage-track" aria-hidden="true"><span class="${variant}" style="width:${width}%"></span></div><small>${protocolPercent(percent)} of notional</small></div>`;
}

function renderProtocolOverview(data) {
    protocolData = data;
    renderTradingPace(data);
    const metrics = data.metrics;
    const observation = data.observation;
    const status = document.getElementById('protocol-status');
    const stale = observation.is_stale;
    const observedDate = observation.last_trade_at ? new Date(observation.last_trade_at * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : null;
    status.className = `protocol-status${stale ? ' is-stale' : ''}`;
    status.replaceChildren();
    const text = document.createElement('span');
    text.textContent = observedDate
        ? `${stale ? 'Collection needs attention. ' : ''}Latest recorded trade: ${observedDate}. ${stale ? 'Recent totals may be incomplete.' : 'Windows use elapsed 24-hour days.'}`
        : 'No recorded activity for this network. Try another network or return after the next collection.';
    if (observedDate && !stale && !data.window.comparison_available) text.textContent += ' Prior-period coverage is incomplete.';
    status.appendChild(text);
    const retry = document.createElement('button');
    retry.type = 'button'; retry.className = 'text-action'; retry.textContent = 'Reload view';
    retry.addEventListener('click', () => loadGlobalDashboard());
    status.appendChild(retry);
    for (const [key, id] of [['notional', 'notional'], ['premium', 'premium'], ['trades', 'trades']]) {
        document.getElementById(`protocol-${id}`).textContent = key === 'trades' ? formatNumber(metrics[key].value, 0) : compactCurrency(metrics[key].value, 1);
        const comparison = document.getElementById(`protocol-${id}-comparison`);
        comparison.textContent = protocolComparison(metrics[key], protocolDays, stale);
        comparison.hidden = !data.window.comparison_available;
    }
    document.getElementById('protocol-yield').textContent = protocolPercent(metrics.premium_yield_pct.value);
    document.getElementById('protocol-yield-note').hidden = metrics.premium_yield_pct.value == null;
    document.querySelectorAll('[data-protocol-window]').forEach(el => { el.textContent = `${protocolDays}d`; });
    const mix = data.strategy_mix;
    document.getElementById('protocol-strategies').innerHTML = metrics.notional.value > 0
        ? protocolBar('Covered calls', compactCurrency(mix.call_notional), mix.call_share_pct) + protocolBar('Cash-secured puts', compactCurrency(mix.put_notional), mix.put_share_pct, 'put')
        : '<p class="usage-empty">No traded notional was recorded in this window.</p>';
    document.getElementById('protocol-assets').innerHTML = data.top_assets.length
        ? data.top_assets.slice(0, 3).map(asset => `<button class="usage-asset" type="button" data-usage-asset="${escapeAttr(asset.symbol)}" data-usage-chain="${Number(asset.chain_id)}"><span><strong>${escapeAttr(shortSymbol(asset.symbol))}</strong><small>${escapeAttr(chainLabel(asset))}</small></span><span><strong>${protocolPercent(asset.share_pct)}</strong><small>${compactCurrency(asset.notional)}</small></span></button>`).join('')
        : '<p class="usage-empty">Asset shares appear once this window contains recorded trades.</p>';
    document.getElementById('protocol-assets').querySelectorAll('[data-usage-asset]').forEach(button => button.addEventListener('click', () => showAssetDetail(button.dataset.usageAsset, { chainId: Number(button.dataset.usageChain) })));
    document.getElementById('protocol-chains').textContent = data.chain_mix.map(chain => `${chainLabel(chain)} ${protocolPercent(chain.share_pct)}`).join(' · ');
    const outcomes = data.outcomes;
    document.getElementById('protocol-outcomes').innerHTML = outcomes.expired_count
        ? `<div class="coverage-heading"><strong>${protocolPercent(outcomes.coverage_pct)}</strong><span>settlement coverage</span></div><div class="outcome-totals"><div><strong>${formatNumber(outcomes.returned_count, 0)}</strong><span>Returned</span></div><div><strong>${formatNumber(outcomes.assigned_count, 0)}</strong><span>Assigned</span></div><div><strong>${formatNumber(outcomes.pending_count, 0)}</strong><span>Unresolved</span></div></div><p class="metric-note">${formatNumber(outcomes.settled_count, 0)} of ${formatNumber(outcomes.expired_count, 0)} expired executions have a recorded outcome.</p>`
        : '<p class="usage-empty">No expired executions in this entry window. Settlement coverage appears after expiry.</p>';
}

async function loadProtocolOverview() {
    const version = ++protocolRequest;
    const cards = document.getElementById('protocol-kpis');
    if (!cards) return;
    cards.setAttribute('aria-busy', 'true');
    protocolData = null;
    document.getElementById('pace-chart').textContent = '';
    document.getElementById('pace-reading').textContent = 'Reading the selected window…';
    document.querySelectorAll('[data-protocol-window]').forEach(el => { el.textContent = `${protocolDays}d`; });
    const status = document.getElementById('protocol-status');
    status.textContent = 'Reading selected protocol activity…';
    ['notional', 'premium', 'trades', 'yield'].forEach(id => { document.getElementById(`protocol-${id}`).textContent = '—'; });
    ['notional', 'premium', 'trades'].forEach(id => {
        const el = document.getElementById(`protocol-${id}-comparison`);
        el.hidden = false;
        el.textContent = 'Loading selected window…';
    });
    document.getElementById('protocol-yield-note').hidden = true;
    ['strategies', 'assets', 'outcomes'].forEach(id => { document.getElementById(`protocol-${id}`).textContent = 'Reading selected window…'; });
    document.getElementById('protocol-chains').textContent = '';
    try {
        const response = await fetch(withChain(`/api/global/protocol-overview?days=${protocolDays}`));
        const data = await response.json();
        if (version !== protocolRequest) return;
        if (!response.ok || !data.success) throw new Error('Protocol overview unavailable');
        renderProtocolOverview(data);
    } catch (_) {
        if (version !== protocolRequest) return;
        document.getElementById('pace-reading').textContent = 'Trading pace unavailable.';
        status.className = 'protocol-status is-stale';
        status.innerHTML = '<span>Protocol activity is temporarily unavailable.</span><button type="button" class="text-action">Try again</button>';
        status.querySelector('button').addEventListener('click', loadProtocolOverview);
        ['notional', 'premium', 'trades'].forEach(id => { document.getElementById(`protocol-${id}-comparison`).textContent = 'Unavailable · retry above'; });
        ['strategies', 'assets', 'outcomes'].forEach(id => { document.getElementById(`protocol-${id}`).textContent = 'Activity unavailable. Retry above.'; });
    } finally {
        if (version === protocolRequest) cards.setAttribute('aria-busy', 'false');
    }
}

document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('protocol-kpis')?.addEventListener('click', event => {
        const button = event.target.closest('[data-pace-metric]');
        if (!button) return;
        paceMetric = button.dataset.paceMetric;
        document.querySelectorAll('[data-pace-metric]').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
        if (protocolData) renderTradingPace(protocolData);
    });
    document.getElementById('protocol-range-tabs')?.addEventListener('click', event => {
        const button = event.target.closest('[data-protocol-days]');
        if (!button) return;
        protocolDays = Number(button.dataset.protocolDays);
        document.querySelectorAll('[data-protocol-days]').forEach(item => {
            item.classList.toggle('active', item === button);
            item.setAttribute('aria-pressed', String(item === button));
        });
        loadProtocolOverview();
    });
});
