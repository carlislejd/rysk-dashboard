/* Bounded interaction checks for the portfolio chart-linked table state. */
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const source = fs.readFileSync('static/js/dashboard.js', 'utf8');

const nodes = new Map();
function node(id) {
    if (!nodes.has(id)) nodes.set(id, {
        id, innerHTML: '', style: {}, hidden: false, classList: { add() {}, remove() {}, toggle() {} },
        querySelectorAll() { return []; }, querySelector() { return null; }, addEventListener() {},
    });
    return nodes.get(id);
}

const context = {
    console, setTimeout() {}, clearTimeout() {}, URLSearchParams,
    document: {
        getElementById: node, querySelectorAll() { return []; }, querySelector() { return null; },
        addEventListener() {}, body: { classList: { add() {}, remove() {} } },
    },
    window: {}, localStorage: { getItem() { return null; }, setItem() {} },
    fetch() { throw new Error('network is not used by this unit test'); },
    Plotly: { newPlot() { return Promise.resolve(); }, Plots: { resize() {} }, purge() {} },
    setupSortableTable() {}, formatDateLabel: value => String(value), formatNumber: value => String(value),
    formatStrike: value => String(value), formatCurrency: value => `$${value}`, formatPercentage: value => `${value}%`,
    strategyBadge: () => '', sideBadge: () => '', statusBadge: () => '', getPlotlyTheme: () => ({ fontColor: '', gridColor: '' }),
};
vm.createContext(context);
vm.runInContext(source, context, { filename: 'dashboard.js' });

vm.runInContext(`
    openPositionsData = [
      {symbol:'ETH', type:'Call', days_to_expiry:0, notional:10},
      {symbol:'ETH', type:'Put', days_to_expiry:3, notional:20},
      {symbol:'BTC', type:'Call', days_to_expiry:3.01, notional:30},
      {symbol:'BTC', type:'Put', days_to_expiry:7, notional:40},
      {symbol:'SOL', type:'Call', days_to_expiry:7.01, notional:50},
      {symbol:'SOL', type:'Put', days_to_expiry:14, notional:60},
      {symbol:'HYPE', type:'Call', days_to_expiry:14.01, notional:70}
    ];
    portfolioDteSelection = '0-3'; portfolioExposureSelection = null; renderOpenPositionsPage(1);
`, context);
assert.match(node('open-positions-container').innerHTML, /ETH/);
assert.doesNotMatch(node('open-positions-container').innerHTML, /BTC/);

vm.runInContext(`portfolioDteSelection = '3-7'; portfolioExposureSelection = {symbol:'BTC', type:'put'}; renderOpenPositionsPage(1);`, context);
assert.match(node('open-positions-container').innerHTML, /BTC/);
assert.doesNotMatch(node('open-positions-container').innerHTML, /SOL/);

vm.runInContext(`portfolioDteSelection = '7-14'; portfolioExposureSelection = null; renderOpenPositionsPage(1);`, context);
assert.match(node('open-positions-container').innerHTML, /SOL/);
assert.doesNotMatch(node('open-positions-container').innerHTML, /HYPE/);

vm.runInContext(`portfolioDteSelection = '14+'; renderOpenPositionsPage(1);`, context);
assert.match(node('open-positions-container').innerHTML, /HYPE/);

// The single outcome control owns Clear and no legacy card handler is invoked.
assert.match(source, /history-outcome-clear/);
assert.doesNotMatch(source, /setupOutcomeFilters\(expiredPositions, summary\);/);

// The clear path used by the selection chip removes both composed dimensions.
vm.runInContext(`portfolioDteSelection = ''; portfolioExposureSelection = null; renderOpenPositionsPage(2);`, context);
assert.match(node('open-positions-container').innerHTML, /SOL/);
assert.match(node('open-positions-container').innerHTML, /HYPE/);

console.log('portfolio visual filters: ok');

const exposure = vm.runInContext(`summarizeOpenExposure([
    {symbol: 'ETH', notional: 100, days_to_expiry: 0},
    {symbol: 'BTC', notional: 200, days_to_expiry: 7},
    {symbol: 'ETH', notional: 900, days_to_expiry: null},
    {symbol: 'ETH', notional: 300, days_to_expiry: 8},
    {symbol: 'BTC', notional: null, days_to_expiry: 4}
])`, context);
assert.equal(exposure.due, 300);
assert.equal(exposure.dated, 600);
assert.equal(exposure.total, 1500);
assert.equal(exposure.omitted, 2);
assert.equal(exposure.largest[0], 'ETH');
assert.equal(vm.runInContext('expiryBucket({days_to_expiry: null})', context), null);
vm.runInContext(`positionsAssetSummary = [
    {symbol:'KHYPE', chain_id:1, current_price:60},
    {symbol:'KHYPE', chain_id:999, current_price:70},
]`, context);
assert.equal(vm.runInContext("positionMoneyness({symbol:'kHYPE', chain_id:999, type:'Call', strike:65})", context), 'In the money');
assert.equal(vm.runInContext("positionMoneyness({symbol:'kHYPE', chain_id:1, type:'Call', strike:65})", context), 'Out of the money');
assert.equal(vm.runInContext("positionMoneyness({symbol:'kHYPE', type:'Call', strike:65})", context), '—');
