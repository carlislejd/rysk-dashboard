const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

function element() {
    return {
        children: [], textContent: '', style: {}, dataset: {}, attributes: {}, handlers: {},
        classList: {toggle() {}},
        append(...items) { this.children.push(...items); },
        replaceChildren(...items) { this.children = items; this.textContent = ''; },
        addEventListener(type, handler) { this.handlers[type] = handler; },
        setAttribute(key, value) { this.attributes[key] = value; },
    };
}

function view(search = '?market_asset=ETH') {
    const nodes = new Map();
    const node = id => {
        if (!nodes.has(id)) nodes.set(id, element());
        return nodes.get(id);
    };
    const buttons = ['BTC', 'ETH'].map(asset => {
        const button = element();
        button.dataset.compareAsset = asset;
        return button;
    });
    const views = ['sales', 'book'].map(value => {
        const button = element();
        button.dataset.compareView = value;
        return button;
    });
    node('market-comparison').querySelector = node;
    node('market-comparison').querySelectorAll = selector => selector === '[data-compare-view]' ? views : buttons;
    const doc = Object.assign(element(), {getElementById: node, createElement: element, body: element()});
    const location = new URL('https://example.com/traders' + search);
    const history = {replaceState(_state, _title, url) { location.href = url.href; }};
    const requests = [];
    vm.runInNewContext(readFileSync('static/js/market-comparison.js', 'utf8'), {
        document: doc, window: {location, history}, URLSearchParams, URL,
        fetch(url) { return new Promise(resolve => requests.push({url, resolve})); },
    });
    function allText(el) { return [el.textContent, ...el.children.map(allText)].join(' '); }
    return {node, doc, buttons, views, location, requests, read: id => allText(node(id))};
}
const now = 1795370000;
const current = {call_units: 2, put_units: 6, call_share_pct: 25, put_share_pct: 75, evaluated_at: now,
    latest_execution: now - 3600, week_ago: {baseline_available: true, call_units: 3, put_units: 1,
        call_share_pct: 75, put_share_pct: 25, at: now - 7 * 86400}};
const start = Date.UTC(2026, 10, 21) / 1000;
const written = {status: 'ready', call_units: 2, put_units: 6, call_share_pct: 25, put_share_pct: 75, trade_count: 3};
const sales = {status: 'ready', call_units: 70, put_units: 30, call_share_pct: 70, put_share_pct: 30, trade_count: 9};
async function finish(request, rysk, deribit) {
    request.resolve({ok: true, json: async () => ({success: true, start_at: start, end_at: start + 86400, rysk, deribit})});
    await new Promise(resolve => setImmediate(resolve));
}

test('seller executions load by default and quantities use the requested asset and UTC window', async () => {
    const ui = view();
    assert.match(ui.requests[0].url, /seller-activity\?asset=ETH&chain=all$/);
    await finish(ui.requests[0], written, sales);
    assert.match(ui.read('compare-window'), /Nov 21, 2026.*UTC day/);
    assert.match(ui.read('compare-rysk-sales'), /Covered calls.*25.0%.*2 ETH.*Cash-secured puts.*75.0%.*6 ETH.*8 ETH across 3 sales/);
    assert.match(ui.read('compare-deribit-sales'), /Calls sold.*70.0%.*70 ETH.*Puts sold.*30.0%.*30 ETH.*100 ETH across 9 sales/);
    assert.equal(ui.node('compare-open-book').hidden, true);
    assert.equal(ui.views[0].attributes['aria-pressed'], 'true');
    assert.equal(ui.node('compare-retry').hidden, true);
    assert.match(ui.read('compare-network'), /All networks/);

    ui.buttons[0].handlers.click();
    ui.doc.body.dataset.traderChain = 'ethereum';
    ui.doc.handlers['traders:chain']();
    assert.match(ui.requests[2].url, /asset=BTC&chain=ethereum/);
    const empty = {...sales, trade_count: 0, call_units: 0, put_units: 0, call_share_pct: null, put_share_pct: null};
    await finish(ui.requests[2], empty, {...sales, status: 'incomplete'});
    await finish(ui.requests[1], written, sales);
    assert.match(ui.read('compare-rysk-sales'), /No recorded BTC writes/);
    assert.match(ui.read('compare-deribit-sales'), /incomplete/);
    assert.doesNotMatch(ui.read('compare-deribit-sales'), /%|ETH|across/);
    assert.match(ui.read('compare-network'), /Ethereum/);
    assert.equal(ui.node('compare-retry').hidden, false);

    ui.node('compare-retry').handlers.click();
    await finish(ui.requests.at(-1), {status: 'unavailable'}, empty);
    assert.match(ui.read('compare-deribit-sales'), /No qualifying seller-initiated BTC trades/);
    assert.match(ui.read('compare-rysk-sales'), /unavailable/);
    ui.node('compare-retry').handlers.click();
    await finish(ui.requests.at(-1), written, sales);
    assert.match(ui.read('compare-deribit-sales'), /70 BTC/);
    assert.equal(ui.node('compare-retry').hidden, true);
});

test('the open book loads separately with its own URL, labels and seven-day benchmark', async () => {
    const ui = view();
    ui.views[1].handlers.click();
    assert.match(ui.requests[1].url, /market-comparison\?asset=ETH&chain=all&view=rysk$/);
    assert.equal(ui.location.searchParams.get('market_view'), 'book');
    assert.equal(ui.node('compare-executions').hidden, true);
    assert.equal(ui.views[1].attributes['aria-pressed'], 'true');
    await finish(ui.requests[1], current);
    await finish(ui.requests[0], written, sales);
    assert.match(ui.read('compare-rysk'), /Covered calls.*25.0%.*2 ETH/);
    assert.match(ui.read('compare-rysk'), /Cash-secured puts.*75.0%.*6 ETH/);
    assert.match(ui.read('compare-rysk'), /rose 50.0 percentage points from 25.0%/);
    assert.match(ui.read('compare-rysk-time'), /All networks.*Snapshot .*UTC/);
    ui.views[0].handlers.click();
    assert.equal(ui.location.searchParams.has('market_view'), false);
    assert.equal(ui.node('compare-open-book').hidden, true);
    assert.match(ui.requests[2].url, /seller-activity/);
});

test('empty, incomplete and uncovered snapshots never show a fabricated delta', async () => {
    const ui = view('?market_asset=ETH&market_view=book');
    const empty = {call_units: 0, put_units: 0, call_share_pct: null, put_share_pct: null};
    const scopes = [
        [{...current, ...empty}, /No recorded open ETH.*25.0% of the open book seven days earlier/],
        [{...current, ...empty, missing_quantity_count: 1}, /incomplete records/],
        [{...current, week_ago: {baseline_available: false}}, /history does not cover/],
        [{...current, week_ago: {baseline_available: true, ...empty}}, /no recorded open ETH quantity seven days earlier/],
        [{...current, week_ago: {baseline_available: true, ...empty, ambiguous_close_count: 1}}, /earlier book has incomplete records/],
    ];
    for (let i = 0; i < scopes.length; i++) {
        if (i) ui.node('compare-retry').handlers.click();
        await finish(ui.requests.at(-1), scopes[i][0], {status: 'unavailable'});
        assert.match(ui.read('compare-rysk'), scopes[i][1]);
        assert.doesNotMatch(ui.read('compare-rysk'), /percentage points|NaN/);
    }
});
