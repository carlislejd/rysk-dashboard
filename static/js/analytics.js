// Rysk protocol research desk

let analyticsDays = 365;
let analyticsChain = 'all';
let analyticsOverview = null;
let researchRequestId = 0;
let volatilityRequestId = 0;
let researchPanel = 'act-yield';
let strategyMixMode = 'notional';
let surfaceData = null;
let surfaceOptionType = 'call';
let surfaceRequestId = 0;
let volatilityData = {};
let volatilityWindow = 30;

const ANALYTICS_COLORS = {
    HYPE: '#67997e',
    BTC: '#b48c52',
    ETH: '#8898bd',
    SOL: '#a08bb3',
    PUMP: '#b87383',
    PURR: '#bfa261',
    XRP: '#6a9da8',
    ZEC: '#a4b27c',
    OTHER: '#6b7387',
};

function analyticsColor(asset, index = 0) {
    const fallback = ['#67997e', '#6a9da8', '#b48c52', '#a08bb3', '#ba7068', '#bfa261', '#8898bd'];
    return ANALYTICS_COLORS[asset] || fallback[index % fallback.length];
}

function chainUrl(path) {
    if (analyticsChain === 'all') return path;
    return `${path}${path.includes('?') ? '&' : '?'}chain_id=${encodeURIComponent(analyticsChain)}`;
}

function analyticsPlotLayout(overrides = {}) {
    const theme = getPlotlyTheme();
    const layout = {
        paper_bgcolor: 'transparent',
        plot_bgcolor: 'transparent',
        font: { family: 'DM Sans, sans-serif', color: theme.fontColor, size: 11 },
        margin: { l: 58, r: 24, t: 24, b: 48 },
        hoverlabel: {
            bgcolor: theme.annotationBg,
            bordercolor: 'rgba(128, 255, 190, 0.25)',
            font: { family: 'DM Sans, sans-serif', color: theme.fontColor, size: 12 },
        },
        xaxis: { showgrid: false, zeroline: false, fixedrange: true },
        yaxis: { gridcolor: theme.gridColor, zerolinecolor: theme.gridColor, fixedrange: true },
        legend: { orientation: 'h', y: -0.16, x: 0, font: { size: 10 } },
        ...overrides,
    };
    // The shared helper supplies the same baseline used by dashboard charts while
    // preserving Research's deliberate chart proportions and annotations.
    return window.RyskCharts?.layout ? window.RyskCharts.layout(layout) : layout;
}

const ANALYTICS_PLOT_CONFIG = { responsive: true, displayModeBar: false, scrollZoom: false };

function setText(id, value) {
    const element = document.getElementById(id);
    if (element) element.textContent = value;
}

function escapeAnalyticsHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#039;');
}

function windowLabel() {
    if (analyticsDays === 0) return 'all available history';
    if (analyticsDays === 365) return 'trailing year';
    return `trailing ${analyticsDays} days`;
}

function renderPremiumComparison(data) {
    const rows = ['call', 'put'].map(type => {
        const row = (data.by_option_type || []).find(item => item.option_type === type);
        const value = row?.notional > 0 && row.premium != null ? row.premium / row.notional * 10000 : null;
        return {type, row, value};
    });
    const max = Math.max(...rows.map(item => item.value || 0), 0);
    document.getElementById('research-comparison').innerHTML = rows.map(({type, row, value}) => {
        const title = type === 'call' ? 'Covered calls' : 'Cash-secured puts';
        const duration = row?.weighted_dte_days != null ? ` · ${formatNumber(row.weighted_dte_days, 1)} days to expiry on average` : '';
        const amount = value == null ? '—' : formatCurrency(value, 2);
        const detail = row ? `${formatNumber(row.trade_count, 0)} executions${duration}` : 'No recorded executions';
        return `<div class="benchmark-strategy ${type}"><div><h3>${title}</h3><strong>${amount}</strong></div>
            <div class="benchmark-track" aria-hidden="true"><i style="width:${max > 0 ? Math.max(0, value || 0) / max * 100 : 0}%"></i></div>
            <p>${detail}</p></div>`;
    }).join('');
}

function renderNotionalStream(data) {
    const loading = document.getElementById('notional-stream-loading');
    const points = data.notional_series || [];
    const assets = data.stream_assets || [];
    if (loading) loading.style.display = 'none';

    if (!points.length) {
        setText('stream-leader', '—');
        setText('notional-stream-loading', 'No executed flow in this window.');
        if (loading) loading.style.display = 'block';
        Plotly.purge('notional-stream-chart');
        return;
    }

    const dates = points.map(point => point.date);
    const traces = assets.map((asset, index) => ({
        x: dates,
        y: points.map(point => point.assets?.[asset] || 0),
        type: 'scatter',
        mode: 'lines',
        name: asset,
        stackgroup: 'notional',
        groupnorm: '',
        line: { color: analyticsColor(asset, index), width: 1.6 },
        fillcolor: `${analyticsColor(asset, index)}55`,
        hovertemplate: `<b>${asset}</b><br>%{x}<br>Notional %{y:$,.0f}<extra></extra>`,
    }));
    traces.push({
        x: dates,
        y: points.map(point => point.premium || 0),
        type: 'scatter',
        mode: 'lines',
        name: 'Premium',
        line: { color: getPlotlyTheme().priceLineColor, width: 1.5, dash: 'dot' },
        yaxis: 'y2',
        hovertemplate: '<b>Premium</b><br>%{x}<br>%{y:$,.0f}<extra></extra>',
    });

    Plotly.newPlot('notional-stream-chart', traces, analyticsPlotLayout({
        margin: { l: 64, r: 64, t: 20, b: 56 },
        xaxis: { showgrid: false, fixedrange: true },
        yaxis: { title: 'Executed notional', tickprefix: '$', gridcolor: getPlotlyTheme().gridColor, fixedrange: true },
        yaxis2: { title: 'Premium', tickprefix: '$', overlaying: 'y', side: 'right', showgrid: false, fixedrange: true },
        hovermode: 'x unified',
    }), ANALYTICS_PLOT_CONFIG);

    const leader = (data.by_asset || [])[0];
    setText('stream-leader', leader ? `${leader.asset} leads · ${compactCurrency(leader.notional)}` : '—');
}

function renderStrategyMix(data) {
    const points = data.strategy_mix_series || [];
    const loading = document.getElementById('strategy-mix-loading');
    const chart = document.getElementById('strategy-mix-chart');
    if (loading) loading.style.display = 'none';

    if (!points.length) {
        if (loading) {
            loading.textContent = 'No covered-call or cash-secured-put executions in this window.';
            loading.style.display = 'block';
        }
        if (chart) Plotly.purge(chart);
        setText('strategy-mix-summary', '—');
        return;
    }

    const isNotional = strategyMixMode === 'notional';
    const totalKey = isNotional ? 'total_notional' : 'total_count';
    const callKey = isNotional ? 'call_notional' : 'call_count';
    const putKey = isNotional ? 'put_notional' : 'put_count';
    const dates = points.map(point => point.date);
    const callShares = points.map(point => point[totalKey] > 0 ? point[callKey] / point[totalKey] * 100 : 0);
    const putShares = points.map(point => point[totalKey] > 0 ? point[putKey] / point[totalKey] * 100 : 0);
    const valueFormat = isNotional ? '$,.0f' : ',.0f';
    const valueLabel = isNotional ? 'strike notional' : 'executions';

    const traces = [
        {
            x: dates,
            y: callShares,
            customdata: points.map(point => [point[callKey], point[totalKey]]),
            type: 'scatter',
            mode: 'lines',
            stackgroup: 'strategy-share',
            name: 'Covered calls',
            line: { color: '#578278', width: 1.8 },
            fillcolor: 'rgba(87, 130, 120, 0.42)',
            hovertemplate: `<b>Covered calls</b><br>%{x}<br>%{y:.1f}% of ${valueLabel}<br>%{customdata[0]:${valueFormat}} of %{customdata[1]:${valueFormat}}<extra></extra>`,
        },
        {
            x: dates,
            y: putShares,
            customdata: points.map(point => [point[putKey], point[totalKey]]),
            type: 'scatter',
            mode: 'lines',
            stackgroup: 'strategy-share',
            name: 'Cash-secured puts',
            line: { color: '#cca276', width: 1.8 },
            fillcolor: 'rgba(204, 162, 118, 0.48)',
            hovertemplate: `<b>Cash-secured puts</b><br>%{x}<br>%{y:.1f}% of ${valueLabel}<br>%{customdata[0]:${valueFormat}} of %{customdata[1]:${valueFormat}}<extra></extra>`,
        },
    ];

    Plotly.newPlot('strategy-mix-chart', traces, analyticsPlotLayout({
        margin: { l: 58, r: 28, t: 20, b: 56 },
        xaxis: { showgrid: false, fixedrange: true },
        yaxis: { title: `${isNotional ? 'Notional' : 'Execution'} share`, ticksuffix: '%', range: [0, 100], gridcolor: getPlotlyTheme().gridColor, fixedrange: true },
        legend: { orientation: 'h', y: -0.16, x: 0 },
        hovermode: 'x unified',
        shapes: [{
            type: 'line', xref: 'paper', yref: 'y', x0: 0, x1: 1, y0: 50, y1: 50,
            line: { color: 'rgba(255,255,255,0.3)', width: 1, dash: 'dot' },
        }],
        annotations: [{
            xref: 'paper', yref: 'y', x: 1, y: 50, text: '50 / 50', showarrow: false,
            font: { size: 9, color: getPlotlyTheme().annotationColor }, xanchor: 'right', yanchor: 'bottom',
        }],
    }), ANALYTICS_PLOT_CONFIG);

    const totals = data.totals || {};
    const callTotal = Number(totals[isNotional ? 'call_notional' : 'call_count']) || 0;
    const putTotal = Number(totals[isNotional ? 'put_notional' : 'put_count']) || 0;
    const combined = callTotal + putTotal;
    const putShare = combined > 0 ? putTotal / combined * 100 : 0;
    setText(
        'strategy-mix-summary',
        combined > 0 ? `Cash-secured puts: ${formatPercentage(putShare, 1)}` : '—',
    );
}

function bubbleSizes(rows, min = 16, max = 54) {
    const values = rows.map(row => Math.sqrt(Math.max(Number(row.notional) || 0, 0)));
    const peak = Math.max(...values, 1);
    return values.map(value => min + (value / peak) * (max - min));
}

function tradeableResearchRows(data) {
    const available = new Set(data.tradeable_assets?.assets || []);
    return (data.by_asset || []).filter(row => available.has(row.asset));
}

function tradeableChartNote(data, chartId) {
    const chart = document.getElementById(chartId);
    const note = chart?.closest('section')?.querySelector('[data-tradeable-note]');
    if (!note) return;
    const source = data.tradeable_assets?.source;
    note.textContent = source === 'live_inventory'
        ? 'Showing assets currently listed in the options inventory.'
        : 'Showing the last known tradeable assets; live inventory is temporarily unavailable.';
}

function renderEfficiency(data) {
    tradeableChartNote(data, 'efficiency-chart');
    const rows = tradeableResearchRows(data).filter(row => row.weighted_apr != null && row.premium_yield_pct != null);
    Plotly.newPlot('efficiency-chart', [{
        x: rows.map(row => row.weighted_apr),
        y: rows.map(row => row.premium_yield_pct),
        text: rows.map(row => row.asset),
        customdata: rows.map(row => [row.notional, row.trade_count]),
        mode: 'markers+text',
        type: 'scatter',
        textposition: 'top center',
        textfont: { size: 10 },
        marker: {
            size: bubbleSizes(rows),
            color: rows.map((row, index) => analyticsColor(row.asset, index)),
            opacity: 0.76,
            line: { color: 'rgba(255,255,255,0.38)', width: 1 },
        },
        hovertemplate: '<b>%{text}</b><br>Annualized yield %{x:.1f}%<br>Premium yield %{y:.2f}%<br>Notional %{customdata[0]:$,.0f}<br>%{customdata[1]} trades<extra></extra>',
    }], analyticsPlotLayout({
        margin: { l: 58, r: 24, t: 26, b: 54 },
        xaxis: { title: 'Annualized premium yield', ticksuffix: '%', showgrid: false, fixedrange: true },
        yaxis: { title: 'Premium yield', ticksuffix: '%', gridcolor: getPlotlyTheme().gridColor, fixedrange: true },
        showlegend: false,
    }), ANALYTICS_PLOT_CONFIG);
}

function renderTenorSurface(data) {
    tradeableChartNote(data, 'tenor-chart');
    const allAssets = tradeableResearchRows(data).slice(0, 7).map(row => row.asset);
    const tenors = data.tenor_buckets || [];
    const lookup = new Map((data.tenor_surface || []).map(row => [`${row.asset}|${row.tenor}`, row]));
    const z = allAssets.map(asset => tenors.map(tenor => lookup.get(`${asset}|${tenor}`)?.weighted_apr ?? null));
    const text = allAssets.map(asset => tenors.map(tenor => {
        const item = lookup.get(`${asset}|${tenor}`);
        return item ? `${formatPercentage(item.weighted_apr, 1)}<br>${formatNumber(item.trade_count, 0)} trades` : 'No trades';
    }));

    Plotly.newPlot('tenor-chart', [{
        x: tenors,
        y: allAssets,
        z,
        text,
        type: 'heatmap',
        colorscale: [
            [0, '#0d3b32'],
            [0.35, '#007f63'],
            [0.7, '#00d88a'],
            [1, '#a4b27c'],
        ],
        hovertemplate: '<b>%{y} · %{x}</b><br>%{text}<extra></extra>',
        colorbar: { title: 'Annualized %', thickness: 10, len: 0.78, outlinewidth: 0 },
        hoverongaps: false,
    }], analyticsPlotLayout({
        margin: { l: 60, r: 72, t: 22, b: 48 },
        xaxis: { showgrid: false, side: 'bottom', fixedrange: true },
        yaxis: { showgrid: false, autorange: 'reversed', fixedrange: true },
        showlegend: false,
    }), ANALYTICS_PLOT_CONFIG);
}

function renderStrategyYield(data) {
    tradeableChartNote(data, 'strategy-yield-chart');
    const leadingAssets = tradeableResearchRows(data).slice(0, 8).map(row => row.asset);
    const rows = data.by_asset_option_type || [];
    const lookup = new Map(rows.map(row => [`${row.asset}|${row.option_type}`, row]));
    const traces = [
        { optionType: 'call', name: 'Covered calls', color: '#578278' },
        { optionType: 'put', name: 'Cash-secured puts', color: '#cca276' },
    ].map(strategy => ({
        x: leadingAssets,
        y: leadingAssets.map(asset => lookup.get(`${asset}|${strategy.optionType}`)?.premium_yield_pct ?? null),
        customdata: leadingAssets.map(asset => {
            const row = lookup.get(`${asset}|${strategy.optionType}`) || {};
            return [row.weighted_apr, row.weighted_dte_days, row.notional, row.trade_count];
        }),
        type: 'bar',
        name: strategy.name,
        marker: { color: strategy.color, opacity: 0.8 },
        hovertemplate: `<b>%{x} · ${strategy.name}</b><br>Premium yield %{y:.2f}%<br>Annualized %{customdata[0]:.1f}%<br>Avg trade duration %{customdata[1]:.1f}d<br>Notional %{customdata[2]:$,.0f}<br>%{customdata[3]} executions<extra></extra>`,
    }));
    Plotly.newPlot('strategy-yield-chart', traces, analyticsPlotLayout({
        margin: { l: 62, r: 28, t: 24, b: 56 },
        barmode: 'group',
        xaxis: { title: 'Underlying', showgrid: false, fixedrange: true },
        yaxis: { title: 'Premium yield', ticksuffix: '%', gridcolor: getPlotlyTheme().gridColor, rangemode: 'tozero', fixedrange: true },
        legend: { orientation: 'h', y: -0.16, x: 0 },
    }), ANALYTICS_PLOT_CONFIG);
}

function populateSurfaceAssets(data) {
    const select = document.getElementById('surface-asset');
    const current = select.value || 'HYPE';
    const assets = (data.assets || []).filter(asset => asset !== 'UNKNOWN');
    select.innerHTML = assets.map(asset => `<option value="${escapeAnalyticsHtml(asset)}">${escapeAnalyticsHtml(asset)}</option>`).join('');
    select.value = assets.includes(current) ? current : (assets.includes('HYPE') ? 'HYPE' : assets[0]);
}

function drawResearchChart(id, draw) {
    const chart = document.getElementById(id);
    if (window.Plotly) draw();
    else chart.textContent = 'The interactive chart could not load.';
}

function drawYieldChart() {
    const choice = document.getElementById('yield-chart-choice').value;
    const charts = {
        'strategy-yield-chart': ['Premium yield by asset', 'Premium as a share of traded strike notional, split by option type.', renderStrategyYield],
        'tenor-chart': ['Annualized yield by time to expiry', 'Compare annualized premium yield across entry durations for each underlying.', renderTenorSurface],
        'efficiency-chart': ['Annualized premium yield by asset', 'Compare gross premium yield at entry with its annualized equivalent. Larger circles represent more traded strike notional.', renderEfficiency],
    };
    for (const id of Object.keys(charts)) document.getElementById(id).hidden = id !== choice;
    const [title, description, draw] = charts[choice];
    setText('yield-chart-title', title);
    setText('yield-chart-description', description);
    if (!analyticsOverview) return;
    const chart = document.getElementById(choice);
    if (!tradeableResearchRows(analyticsOverview).length) {
        if (window.Plotly && chart.data) Plotly.purge(chart);
        chart.textContent = 'No executions for listed assets in this selection.';
        tradeableChartNote(analyticsOverview, choice);
        return;
    }
    drawResearchChart(choice, () => {
        if (!chart.data) chart.replaceChildren();
        draw(analyticsOverview);
    });
}

function getDteParams() {
    const value = document.getElementById('surface-dte').value;
    if (!value || value === 'all') return '';
    const [minimum, maximum] = value.split(',');
    let params = '';
    if (minimum !== '') params += `&dte_min=${encodeURIComponent(minimum)}`;
    if (maximum !== '') params += `&dte_max=${encodeURIComponent(maximum)}`;
    return params;
}

function renderSurfaceChart(data) {
    const buckets = data.buckets || [];
    const samples = data.samples || [];
    const loading = document.getElementById('surface-loading');
    loading.style.display = 'none';

    if (!buckets.length) {
        loading.textContent = 'No trades have both an APR and prior-close reference for these filters.';
        loading.style.display = 'block';
        Plotly.purge('otm-apr-chart');
        return;
    }

    const callColor = surfaceOptionType === 'call' ? '#578278' : '#cca276';
    const traces = [{
        x: samples.map(sample => sample.otm_pct),
        y: samples.map(sample => sample.apr),
        text: samples.map(sample => sample.symbol),
        customdata: samples.map(sample => [sample.strike, sample.spot_reference, sample.dte, sample.notional]),
        type: 'scattergl',
        mode: 'markers',
        name: 'Executions',
        marker: { size: 6, color: callColor, opacity: 0.18 },
        hovertemplate: '<b>%{text}</b><br>%{x:.2f}% OTM<br>Annualized yield %{y:.1f}%<br>Strike %{customdata[0]:$,.2f}<br>Prior close %{customdata[1]:$,.2f}<br>%{customdata[2]:.1f} days to expiry at entry<br>Notional %{customdata[3]:$,.0f}<extra></extra>',
    }, {
        x: buckets.map(bucket => bucket.midpoint),
        y: buckets.map(bucket => bucket.weighted_apr),
        text: buckets.map(bucket => bucket.label),
        customdata: buckets.map(bucket => [bucket.trade_count, bucket.median_apr, bucket.premium_yield_pct, bucket.weighted_dte_days]),
        type: 'scatter',
        mode: 'lines+markers',
        name: 'Weighted annualized yield',
        line: { color: '#67997e', width: 3, shape: 'spline' },
        marker: { size: 10, color: '#67997e', line: { color: '#06110d', width: 2 } },
        hovertemplate: '<b>%{text}</b><br>Weighted annualized yield %{y:.1f}%<br>Median %{customdata[1]:.1f}%<br>Premium yield %{customdata[2]:.2f}%<br>Avg trade duration %{customdata[3]:.1f}d<br>%{customdata[0]} trades<extra></extra>',
    }, {
        x: buckets.map(bucket => bucket.midpoint),
        y: buckets.map(bucket => bucket.median_apr),
        type: 'scatter',
        mode: 'lines',
        name: 'Median annualized yield',
        line: { color: '#bfa261', width: 1.7, dash: 'dot', shape: 'spline' },
        hovertemplate: 'Median annualized yield %{y:.1f}%<extra></extra>',
    }];

    Plotly.newPlot('otm-apr-chart', traces, analyticsPlotLayout({
        margin: { l: 62, r: 30, t: 30, b: 58 },
        xaxis: { title: 'Strike distance at entry (OTM)', ticksuffix: '%', zeroline: true, zerolinecolor: 'rgba(255,255,255,0.2)', showgrid: false, fixedrange: true },
        yaxis: { title: 'Annualized premium yield', ticksuffix: '%', gridcolor: getPlotlyTheme().gridColor, rangemode: 'tozero', fixedrange: true },
        legend: { orientation: 'h', y: -0.18, x: 0 },
        hovermode: 'closest',
        shapes: [],
    }), ANALYTICS_PLOT_CONFIG);
}

function targetOtm() {
    const spot = Number(document.getElementById('surface-spot').value);
    const strike = Number(document.getElementById('surface-strike').value);
    if (!(spot > 0) || !(strike > 0)) return null;
    return (surfaceOptionType === 'put' ? (1 - strike / spot) : (strike / spot - 1)) * 100;
}

function findSurfaceBucket(otm) {
    if (!surfaceData || otm == null) return null;
    return (surfaceData.buckets || []).find(bucket => otm >= bucket.lower && otm < bucket.upper) || null;
}

function updateSurfaceTarget() {
    const spot = Number(document.getElementById('surface-spot').value);
    const strike = Number(document.getElementById('surface-strike').value);
    const otm = targetOtm();
    const bucket = findSurfaceBucket(otm);

    const graph = document.getElementById('otm-apr-chart');
    if (graph?.data && window.Plotly) {
        Plotly.relayout(graph, {shapes: otm == null ? [] : [{
            type: 'line', x0: otm, x1: otm, y0: 0, y1: 1, yref: 'paper',
            line: {color: getPlotlyTheme().priceLineColor, width: 1, dash: 'dash'},
        }]});
    }
    if (otm == null) {
        document.getElementById('surface-result').classList.remove('has-result');
        document.getElementById('surface-formula').removeAttribute('title');
        setText('result-bucket', 'Waiting for a reference price and strike');
        for (const id of ['apr', 'median', 'yield', 'tenor', 'confidence']) setText('result-' + id, '—');
        setText('surface-formula', 'Enter a reference price and target strike.');
        setText('result-otm', '—');
        return;
    }

    const distance = formatPercentage(Math.abs(otm), 2);
    const direction = strike > spot ? 'above' : 'below';
    setText('surface-formula', strike === spot ? 'Strike equals the reference price.' : `Strike is ${distance} ${direction} the reference price.`);
    setText('result-otm', otm === 0 ? 'At the money' : `${distance} ${otm > 0 ? 'out of' : 'in'} the money`);
    setText('result-bucket', bucket ? `${bucket.label} historical trades` : (surfaceData ? 'No historical trades at this distance' : 'Historical observations unavailable'));
    setText('result-apr', bucket ? formatPercentage(bucket.weighted_apr, 1) : '—');
    setText('result-median', bucket ? formatPercentage(bucket.median_apr, 1) : '—');
    setText('result-yield', bucket ? formatPercentage(bucket.premium_yield_pct, 2) : '—');
    setText('result-tenor', bucket?.weighted_dte_days != null ? `${formatNumber(bucket.weighted_dte_days, 1)}d` : '—');
    setText('result-confidence', bucket ? `${formatNumber(bucket.trade_count, 0)} observed executions · ${compactCurrency(bucket.notional)}` : 'No directly comparable executions');

    const result = document.getElementById('surface-result');
    result.classList.toggle('has-result', Boolean(bucket));
    // Keep the entered values stable and explicit in the accessible formula.
    document.getElementById('surface-formula').title = `Spot ${spot}; strike ${strike}`;
}

async function loadSurface({ resetInputs = false } = {}) {
    const requestId = ++surfaceRequestId;
    surfaceData = null;
    if (resetInputs) {
        document.getElementById('surface-spot').value = '';
        document.getElementById('surface-strike').value = '';
    }
    if (window.Plotly) Plotly.purge('otm-apr-chart');
    updateSurfaceTarget();
    setText('surface-coverage', 'Loading reference prices…');
    const asset = document.getElementById('surface-asset').value;
    if (!asset) {
        setText('surface-loading', 'No assets in this selection.');
        document.getElementById('surface-loading').style.display = 'block';
        setText('surface-coverage', 'No observations');
        return;
    }
    const loading = document.getElementById('surface-loading');
    loading.textContent = 'Loading historical strike prices…';
    loading.style.display = 'block';
    const url = chainUrl(`/api/analytics/otm-apr?asset=${encodeURIComponent(asset)}&days=${analyticsDays}&option_type=${surfaceOptionType}${getDteParams()}`);

    try {
        const response = await fetch(url);
        const data = await response.json();
        if (!data.success) throw new Error(data.error || 'Premium surface failed');
        if (requestId !== surfaceRequestId) return;
        surfaceData = data;
        loading.style.display = 'none';
        drawResearchChart('otm-apr-chart', () => renderSurfaceChart(data));
        setText('surface-coverage', `${formatNumber(data.observed_trades || 0, 0)} trades · ${formatPercentage(data.price_coverage_pct, 0)} with reference prices`);

        const spotInput = document.getElementById('surface-spot');
        const strikeInput = document.getElementById('surface-strike');
        if (resetInputs || !Number(spotInput.value)) {
            const reference = Number(data.current_reference_price);
            if (reference > 0) {
                spotInput.value = reference.toFixed(reference >= 1000 ? 0 : 2);
                const target = reference * (surfaceOptionType === 'call' ? 1.05 : 0.95);
                strikeInput.value = target.toFixed(target >= 1000 ? 0 : 2);
            }
        }
        updateSurfaceTarget();
    } catch (error) {
        if (requestId !== surfaceRequestId) return;
        loading.textContent = `Historical surface unavailable: ${error.message}`;
        surfaceData = null;
        setText('surface-coverage', 'Price reference unavailable');
    }
}

function renderVolatility() {
    const assets = ['HYPE', 'BTC', 'ETH'];
    const key = `rv_${volatilityWindow}d`;
    const traces = assets.filter(asset => volatilityData[asset]).map((asset, index) => {
        const series = volatilityData[asset].series || [];
        return {
            x: series.map(point => point.date),
            y: series.map(point => point[key]),
            type: 'scatter',
            mode: 'lines',
            name: asset,
            line: { color: analyticsColor(asset, index), width: asset === 'HYPE' ? 2.8 : 2 },
            hovertemplate: `<b>${asset}</b><br>%{x}<br>${volatilityWindow}-day realized volatility %{y:.1f}%<extra></extra>`,
        };
    });
    drawResearchChart('volatility-chart', () => Plotly.newPlot('volatility-chart', traces, analyticsPlotLayout({
        margin: { l: 62, r: 28, t: 26, b: 56 },
        xaxis: { showgrid: false, fixedrange: true },
        yaxis: { title: `Annualized volatility (%)`, ticksuffix: '%', gridcolor: getPlotlyTheme().gridColor, rangemode: 'tozero', fixedrange: true },
        hovermode: 'x unified',
    }), ANALYTICS_PLOT_CONFIG));

    document.getElementById('volatility-snapshot').innerHTML = assets.map((asset, index) => {
        const latest = volatilityData[asset]?.latest || {};
        return `<div class="vol-snapshot-card" style="--asset-color:${analyticsColor(asset, index)}">
            <span>${asset}</span>
            <strong>${latest[key] != null ? formatPercentage(latest[key], 1) : '—'}</strong>
            <small>${latest.return_1d_pct != null ? `${latest.return_1d_pct >= 0 ? '+' : ''}${formatPercentage(latest.return_1d_pct, 2)} latest daily price change` : 'No current reading'}</small>
        </div>`;
    }).join('');
}

async function loadVolatility() {
    const requestId = ++volatilityRequestId;
    volatilityData = {};
    document.getElementById('volatility-snapshot').replaceChildren();
    if (window.Plotly) Plotly.purge('volatility-chart');
    const loading = document.getElementById('volatility-loading');
    loading.textContent = 'Loading price volatility…';
    loading.style.display = 'block';
    const results = await Promise.allSettled(['HYPE', 'BTC', 'ETH'].map(async asset => {
        const days = analyticsDays > 0 ? analyticsDays : 730;
        const response = await fetch(`/api/global/volatility?asset=${asset}&days=${days}`);
        const data = await response.json();
        if (!data.success) throw new Error(data.error || `${asset} volatility failed`);
        return [asset, data];
    }));
    if (requestId !== volatilityRequestId) return;
    results.forEach(result => {
        if (result.status === 'fulfilled') volatilityData[result.value[0]] = result.value[1];
    });
    const missing = ['HYPE', 'BTC', 'ETH'].filter(asset => !volatilityData[asset]);
    loading.style.display = missing.length ? 'block' : 'none';
    loading.textContent = missing.length ? `Price history unavailable for ${missing.join(', ')}.` : '';
    renderVolatility();
}

function setResearchScope() {
    const url = new URL(location.href);
    const nextDays = url.searchParams.get('days');
    const chainParam = url.searchParams.get('chain_id');
    const nextChain = ({'1': 'ethereum', '999': 'hyperevm'})[chainParam] || chainParam;
    const days = ['0', '30', '90', '365'].includes(nextDays) ? Number(nextDays) : 365;
    const chain = ['hyperevm', 'ethereum'].includes(nextChain) ? nextChain : 'all';
    if (days !== analyticsDays || chain !== analyticsChain) analyticsOverview = null;
    analyticsDays = days;
    analyticsChain = chain;
    const panels = Array.from(document.querySelectorAll('[data-research-panel]'));
    researchPanel = panels.some(panel => '#' + panel.id === url.hash) ? url.hash.slice(1) : 'act-yield';
    panels.forEach(panel => { panel.hidden = panel.id !== researchPanel; });
    document.querySelectorAll('.research-views a').forEach(link => {
        if (link.hash === '#' + researchPanel) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    });
    document.querySelectorAll('#analytics-range-tabs button, #analytics-chain-tabs button').forEach(button => {
        const active = button.dataset.days !== undefined ? Number(button.dataset.days) === days : button.dataset.chain === chain;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
    });
    document.getElementById('research-chain-group').hidden = researchPanel === 'act-volatility';
}

async function refreshAnalytics() {
    setResearchScope();
    const requestId = ++researchRequestId;
    ++surfaceRequestId;
    ++volatilityRequestId;
    const status = document.getElementById('analytics-data-status');
    status.classList.remove('error-text');
    if (researchPanel === 'act-volatility') {
        status.textContent = `Daily reference prices · ${analyticsDays ? windowLabel() : 'up to 730 days'}`;
        await loadVolatility();
        return;
    }
    const panel = document.getElementById(researchPanel);
    panel.setAttribute('aria-busy', 'true');
    try {
        if (!analyticsOverview) {
            status.textContent = 'Loading observations…';
            const response = await fetch(chainUrl(`/api/analytics/overview?days=${analyticsDays}`));
            const data = await response.json();
            if (requestId !== researchRequestId) return;
            if (!response.ok || !data.success) throw new Error('Recorded executions are temporarily unavailable.');
            analyticsOverview = data;
            populateSurfaceAssets(data);
        }
        const series = analyticsOverview.notional_series || [];
        const lastDate = series[series.length - 1]?.date;
        const observed = lastDate ? ` · latest ${lastDate} UTC` : '';
        status.textContent = `${formatNumber(analyticsOverview.totals.trade_count, 0)} executions · ${windowLabel()}${observed}`;
        panel.removeAttribute('aria-busy');
        if (researchPanel === 'act-yield') {
            renderPremiumComparison(analyticsOverview);
            drawYieldChart();
        } else if (researchPanel === 'act-flow') {
            drawResearchChart('notional-stream-chart', () => renderNotionalStream(analyticsOverview));
            drawResearchChart('strategy-mix-chart', () => renderStrategyMix(analyticsOverview));
        } else {
            await loadSurface({resetInputs: true});
        }
    } catch (error) {
        if (requestId !== researchRequestId) return;
        status.textContent = 'Research data unavailable. Reload to try again.';
        status.classList.add('error-text');
        panel.hidden = true;
    } finally {
        if (requestId === researchRequestId) panel.removeAttribute('aria-busy');
    }
}

document.addEventListener('DOMContentLoaded', () => {
    window.addEventListener('popstate', refreshAnalytics);
    window.addEventListener('hashchange', () => {
        if ('#' + researchPanel !== location.hash) refreshAnalytics();
    });
    document.querySelector('.research-views').addEventListener('click', event => {
        const link = event.target.closest('a');
        if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (location.hash !== link.hash) history.pushState(null, '', link.hash);
        refreshAnalytics();
    });
    document.querySelector('.research-toolbar').addEventListener('click', event => {
        const button = event.target.closest('[data-days], [data-chain]');
        if (!button) return;
        const url = new URL(location.href);
        if (button.dataset.days) url.searchParams.set('days', button.dataset.days);
        if (button.dataset.chain) url.searchParams.set('chain_id', button.dataset.chain);
        history.replaceState(null, '', url);
        refreshAnalytics();
    });
    document.getElementById('yield-chart-choice').addEventListener('change', drawYieldChart);
    refreshAnalytics();

    document.getElementById('strategy-mix-tabs').addEventListener('click', event => {
        const button = event.target.closest('[data-strategy-mix]');
        if (!button) return;
        strategyMixMode = button.dataset.strategyMix;
        document.querySelectorAll('#strategy-mix-tabs .tab-button').forEach(item => item.classList.toggle('active', item === button));
        if (analyticsOverview) drawResearchChart('strategy-mix-chart', () => renderStrategyMix(analyticsOverview));
    });

    document.getElementById('surface-type-tabs').addEventListener('click', event => {
        const button = event.target.closest('[data-option-type]');
        if (!button) return;
        surfaceOptionType = button.dataset.optionType;
        document.querySelectorAll('#surface-type-tabs .tab-button').forEach(item => item.classList.toggle('active', item === button));
        loadSurface({ resetInputs: true });
    });
    document.getElementById('surface-asset').addEventListener('change', () => loadSurface({ resetInputs: true }));
    document.getElementById('surface-dte').addEventListener('change', () => loadSurface());
    document.getElementById('surface-spot').addEventListener('input', updateSurfaceTarget);
    document.getElementById('surface-strike').addEventListener('input', updateSurfaceTarget);

    document.getElementById('vol-window-tabs').addEventListener('click', event => {
        const button = event.target.closest('[data-vol-window]');
        if (!button) return;
        volatilityWindow = Number(button.dataset.volWindow);
        document.querySelectorAll('#vol-window-tabs .tab-button').forEach(item => item.classList.toggle('active', item === button));
        renderVolatility();
    });
});
