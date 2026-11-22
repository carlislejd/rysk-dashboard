const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const nodes = new Map();
function node(id) {
    if (!nodes.has(id)) nodes.set(id, {
        textContent: '', hidden: false, dataset: {}, attributes: {},
        handlers: {}, classList: {toggle() {}},
        addEventListener(type, fn) { this.handlers[type] = fn; },
        setAttribute(key, value) { this.attributes[key] = value; },
        removeAttribute(key) { delete this.attributes[key]; },
        replaceChildren() {}, querySelectorAll() { return []; },
    });
    return nodes.get(id);
}
const location = new URL('https://example.com/traders?lens=change&asset=WHYPE');
const pending = [];
const context = vm.createContext({
    document: {getElementById: node, querySelectorAll: () => [], querySelector: () => null, addEventListener() {}},
    window: {addEventListener() {}}, location, URLSearchParams, AbortController, clearTimeout,
    Option: class {}, history: {replaceState(_data, _title, path) { location.href = new URL(path, location).href; }},
    fetch(url, {signal}) { return new Promise((resolve, reject) => pending.push({url, signal, resolve, reject})); },
});
for (const file of ['trader-addresses', 'traders']) {
    vm.runInContext(fs.readFileSync('static/js/' + file + '.js', 'utf8'), context);
}
const latest = () => pending.at(-1);
const wallet = '0x' + '3'.repeat(40);
const asset = {symbol: 'WHYPE', start_notional: 100, end_notional: 225, opened_notional: 150,
    expired_notional: 25, change_notional: 125, start_share_pct: 25, end_share_pct: 20};
const start = 1700000000, end = start + 7 * 86400;
const point = {attributed_trades: 3, total_trades: 5};
const data = {success: true, start_at: start, end_at: end, source_through: end, is_stale: true, baseline_available: true,
    selected_asset: 'WHYPE', assets: [asset], coverage: {start: point, end: point},
    series: [{at: start, notional: 100}, {at: end, notional: 225}],
    contributors: {page: 1, has_next: true, total: 6, rows: [{...asset, wallet, chain_ids: [999], profile_url: '/traders/' + wallet}]}};
function resolve(request, payload) {
    request.resolve({ok: true, json: async () => payload});
    return new Promise(next => setImmediate(next));
}
function pressDays(value) {
    node('move-period').handlers.click({target: {closest: () => ({dataset: {changeDays: value}})}});
}
async function run() {
    const first = latest();
    assert.match(first.url, /positioning-changes\?days=7/);
    assert.doesNotMatch(first.url, /as_of=/);
    await resolve(first, data);
    assert.equal(node('move-delta').textContent, '+$125');
    assert.match(node('move-share').textContent, /−5.0 pp/);
    assert.equal(node('move-flow').textContent, '$150 opened · $25 expired');
    assert.match(node('move-wallets').innerHTML, /hyperevmscan\.io\/address\/0x3{40}/);
    assert.match(node('move-status').textContent, /Historical comparison/);
    assert.match(node('move-coverage').textContent, /3 of 5/);
    node('move-next').handlers.click();
    const pageTwo = latest();
    assert.match(pageTwo.url, new RegExp('as_of=' + end));
    assert.equal(location.searchParams.get('change_as_of'), String(end));
    pressDays('30');
    assert.equal(pageTwo.signal.aborted, true);
    const partial = latest();
    assert.doesNotMatch(partial.url, /as_of=/);
    assert.equal(location.searchParams.has('change_as_of'), false);
    await resolve(partial, {...data, baseline_available: false});
    assert.equal(node('move-content').hidden, true);
    assert.match(node('move-status').textContent, /does not cover the starting snapshot/);
    await resolve(pageTwo, data);
    assert.equal(node('move-content').hidden, true);
    pressDays('7');
    const empty = {...data, assets: [{...asset, end_notional: 100, change_notional: 0, end_share_pct: 25}],
        contributors: {rows: [], total: 0, page: 1, has_next: false}};
    await resolve(latest(), empty);
    assert.equal(node('move-delta').textContent, '$0');
    assert.equal(node('move-content').hidden, false);
    assert.match(node('move-wallets').innerHTML, /No verified wallet changed/);
}
run().catch(error => { console.error(error); process.exitCode = 1; });
