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

function view() {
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
    node('market-comparison').querySelector = node;
    node('market-comparison').querySelectorAll = () => buttons;
    const doc = Object.assign(element(), {getElementById: node, createElement: element, body: element()});
    const location = new URL('https://example.com/traders?market_asset=ETH');
    const history = {replaceState(_state, _title, url) { location.href = url.href; }};
    const requests = [];
    vm.runInNewContext(readFileSync('static/js/market-comparison.js', 'utf8'), {
        document: doc, window: {location, history}, URLSearchParams, URL,
        fetch(url) { return new Promise(resolve => requests.push({url, resolve})); },
    });
    function allText(el) { return [el.textContent, ...el.children.map(allText)].join(' '); }
    return {node, doc, buttons, requests, read: id => allText(node(id))};
}
const now = 1795370000;
const current = {call_units: 2, put_units: 6, call_share_pct: 25, put_share_pct: 75, evaluated_at: now,
    latest_execution: now - 3600, week_ago: {baseline_available: true, call_units: 3, put_units: 1,
        call_share_pct: 75, put_share_pct: 25, at: now - 7 * 86400}};
const book = {status: 'ready', call_units: 1000, put_units: 500, oi_as_of: now - 28800};
async function finish(request, rysk, deribit) {
    request.resolve({ok: true, json: async () => ({success: true, rysk, deribit})});
    await new Promise(resolve => setImmediate(resolve));
}

test('Rysk is compared with its own earlier mix and exchange interest stays independent', async () => {
    const ui = view();
    await finish(ui.requests[0], current, book);
    assert.match(ui.read('compare-rysk'), /Covered calls.*25.0%.*2 ETH underlying/);
    assert.match(ui.read('compare-rysk'), /Cash-secured puts.*75.0%.*6 ETH underlying/);
    assert.match(ui.read('compare-rysk'), /rose 50.0 percentage points from 25.0%/);
    assert.match(ui.read('compare-deribit'), /Call open interest.*1,000 ETH.*Put open interest.*500 ETH/);
    assert.doesNotMatch(ui.read('compare-deribit'), /%/);
    assert.match(ui.read('compare-deribit'), /As of .*UTC.*8-hour delay/);
    assert.match(ui.read('compare-rysk-time'), /All networks.*Snapshot .*UTC/);

    ui.buttons[0].handlers.click();
    ui.doc.body.dataset.traderChain = 'ethereum';
    ui.doc.handlers['traders:chain']();
    const stale = ui.requests[1];
    assert.match(ui.requests[2].url, /asset=BTC&chain=ethereum/);
    await finish(ui.requests[2], {...current, is_stale: true}, {status: 'unavailable'});
    await finish(stale, current, book);
    assert.match(ui.read('compare-rysk'), /6 BTC underlying/);
    assert.match(ui.read('compare-rysk-time'), /Ethereum.*Historical snapshot/);
    assert.match(ui.read('compare-deribit'), /unavailable/);
    assert.equal(ui.node('compare-retry').hidden, false);

    ui.node('compare-retry').handlers.click();
    await finish(ui.requests.at(-1), current, {...book, status: 'cached', put_units: 0});
    assert.match(ui.read('compare-deribit'), /Put open interest.*0 BTC.*Cached observation/);
    assert.equal(ui.node('compare-retry').hidden, true);
});

test('empty, incomplete and uncovered snapshots never show a fabricated delta', async () => {
    const ui = view();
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
