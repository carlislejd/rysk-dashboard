const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const c = vm.createContext({Date, URLSearchParams, window:{location:{pathname:'/trader/'+'a'.repeat(64),search:''}},document:{addEventListener(){}}});
vm.runInContext(fs.readFileSync('static/js/trader.js','utf8'),c);
vm.runInContext(fs.readFileSync('static/js/trader-addresses.js','utf8'),c);
assert.equal(vm.runInContext("tsToDate('')",c),'');
assert.equal(vm.runInContext("tsToDate('garbage')",c),'');
assert.equal(vm.runInContext("tsToDate('99999999999999999999')",c),'');
assert.equal(vm.runInContext("tsToDate('0')",c),'1970-01-01');
assert.equal(vm.runInContext("tsToDate(dateToTs('2024-02-29'))",c),'2024-02-29');
assert.equal(vm.runInContext("normaliseTimestamp('-1')",c),'');
assert.equal(vm.runInContext("normaliseTimestamp('253402300800')",c),'');
assert.match(vm.runInContext("traderDate(1709251200)",c),/Mar 1, 2024/);
const address = '0x' + 'a'.repeat(40);
c.address = address;
const explorer = (ids, network) => Array.from(
    vm.runInContext(`walletExplorers(address, ${JSON.stringify(ids)}, ${JSON.stringify(network)}).map(e => e.href)`, c)
);
assert.deepEqual(explorer([1], 'all'), ['https://etherscan.io/address/' + address]);
assert.deepEqual(explorer([999], 'ethereum'), ['https://hyperevmscan.io/address/' + address]);
assert.deepEqual(explorer([1, 999], 'all'), ['https://hyperevmscan.io/address/' + address, 'https://etherscan.io/address/' + address]);
assert.equal(explorer([999, 1], 'ethereum')[0], 'https://etherscan.io/address/' + address);
assert.deepEqual(explorer([], 'all'), []);
assert.equal(vm.runInContext("walletExplorers('bad-address',[999],'all').length", c), 0);
assert.equal(vm.runInContext("mixHeadline({call_notional:5, notional:20},{call_notional:50, notional:100},false)",c),
             'Put share is 25.0 points above the benchmark.');
assert.equal(vm.runInContext("mixHeadline({notional:0, trade_count:0},{notional:10},true)",c), 'No recorded open positions.');

// A contributor can change profile filters and still return to the same comparison.
const back = {};
const location = {
    pathname: '/traders/' + address, hash: '',
    search: '?days=90&chain_id=999&board_lens=change&change_days=30&change_page=2&change_as_of=1790000000&board_asset=WHYPE',
};
let profileUrl;
const linked = vm.createContext({
    URLSearchParams, window: {location, history: {replaceState(_state, _title, url) { profileUrl = url; }}},
    document: {addEventListener() {}, querySelectorAll: () => [], getElementById: () => back},
});
vm.runInContext(fs.readFileSync('static/js/trader.js','utf8'), linked);
vm.runInContext('traderDays = 365; traderChain = "ethereum"; syncTraderUrl()', linked);
const boardUrl = new URL(back.href, 'https://rysk.example');
assert.equal(boardUrl.hash, '#positioning');
for (const [name, value] of Object.entries({days:'90',chain_id:'999',asset:'WHYPE',lens:'change',change_days:'30',change_page:'2',change_as_of:'1790000000'}))
    assert.equal(boardUrl.searchParams.get(name), value);
assert.equal(back.textContent, 'Position changes');
assert.equal(new URL(profileUrl, 'https://rysk.example').searchParams.get('board_chain'), '999');
console.log('trader date controls, verified explorer routing and comparable shares: ok');
