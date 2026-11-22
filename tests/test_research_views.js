const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const nodes = new Map();
const node = id => {
    if (!nodes.has(id)) nodes.set(id, {
        id, textContent: '', value: '', classList: { remove() {} }, removeAttribute() {},
    });
    return nodes.get(id);
};
const context = vm.createContext({
    document: { getElementById: node, addEventListener() {} },
    window: {}, formatCurrency: value => '$' + value.toFixed(2), formatNumber: String,
});
vm.runInContext(fs.readFileSync('static/js/analytics.js', 'utf8'), context);
const render = rows => {
    context.renderPremiumComparison({by_option_type: rows});
    return node('research-comparison').innerHTML;
};
const output = render([
    {option_type: 'call', notional: 10000, premium: 50, weighted_dte_days: 8, trade_count: 10},
    {option_type: 'put', notional: 20000, premium: 200, weighted_dte_days: 13, trade_count: 15},
]);
assert.match(output, /\$50\.00/);
assert.match(output, /width:50%/);
assert.match(output, /\$100\.00/);
assert.match(output, /width:100%/);
assert.match(output, /13 days to expiry/);
const sparse = render([{option_type: 'call', notional: 10000, premium: 0, trade_count: 1}]);
assert.match(sparse, /\$0\.00/);
assert.match(sparse, /No recorded executions/);
assert.doesNotMatch(render([{option_type: 'call', notional: 0, premium: 5, trade_count: 1}]), /Infinity|NaN|\$0\.00/);
node('result-apr').textContent = '93%';
context.updateSurfaceTarget();
assert.equal(node('result-apr').textContent, '—');
