(() => {
    const panel = document.getElementById('market-comparison');
    const venues = panel.querySelector('.compare-venues');
    let asset = new URLSearchParams(window.location.search).get('market_asset') === 'ETH' ? 'ETH' : 'BTC';
    let visible = false;
    let lastSelection;
    let requestId = 0;

    function timestamp(value) {
        return new Date(value * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    }

    function block(tag, text, className) {
        const node = document.createElement(tag);
        if (text) node.textContent = text;
        if (className) node.className = className;
        return node;
    }

    function renderVenue(key, values, observation) {
        const row = panel.querySelector('[data-venue="' + key + '"]');
        const heading = row.querySelector('h3');
        row.replaceChildren(heading);
        if (values?.call_share_pct != null) {
            const labels = block('div', '', 'compare-percentages');
            labels.append(block('span', values.call_share_pct.toFixed(1) + '% calls'),
                          block('span', values.put_share_pct.toFixed(1) + '% puts'));
            const bar = block('div', '', 'compare-bar');
            bar.setAttribute('aria-hidden', 'true');
            const calls = block('i');
            calls.style.width = values.call_share_pct + '%';
            bar.append(calls);
            row.append(labels, bar);
            const units = (values.call_units + values.put_units).toLocaleString(undefined, {maximumFractionDigits: 3});
            row.append(block('small', units + ' ' + asset + ' total · ' + observation));
        } else {
            row.append(block('p', observation));
        }
    }

    async function load() {
        const chain = document.body.dataset.traderChain || 'all';
        const selection = asset + ':' + chain;
        if (!visible || lastSelection === selection) return;
        lastSelection = selection;
        const id = ++requestId;
        venues.setAttribute('aria-busy', 'true');
        renderVenue('rysk', null, 'Reading ' + asset + ' options…');
        renderVenue('deribit', null, 'Reading ' + asset + ' open interest…');
        try {
            const response = await fetch('/api/traders/market-comparison?' + new URLSearchParams({asset, chain}));
            const result = await response.json();
            if (id !== requestId) return;
            if (!response.ok || !result.success) throw new Error();
            const rysk = result.rysk;
            const activity = rysk.latest_execution ? 'Latest execution ' + timestamp(rysk.latest_execution) : 'No recorded executions';
            renderVenue('rysk', rysk, rysk.call_share_pct == null ? 'No recorded open quantity. ' + activity : activity);
            const exchange = result.deribit;
            if (exchange.status === 'unavailable') {
                renderVenue('deribit', null, 'Deribit data is currently unavailable.');
            } else {
                const asOf = timestamp(exchange.book_timestamp - exchange.oi_delay_seconds);
                const cached = exchange.status === 'cached' ? 'Cached · ' : '';
                const noInterest = exchange.call_share_pct == null ? 'No reported open interest. ' : '';
                renderVenue('deribit', exchange, noInterest + cached + 'OI as of ' + asOf + ' (8h delay)');
            }
        } catch {
            if (id !== requestId) return;
            renderVenue('rysk', null, 'Recorded comparison unavailable.');
            renderVenue('deribit', null, 'Exchange comparison unavailable.');
            lastSelection = null;
        } finally {
            if (id === requestId) venues.setAttribute('aria-busy', 'false');
        }
    }
    const assetButtons = panel.querySelectorAll('[data-compare-asset]');
    function showSelectedAsset() {
        assetButtons.forEach(item => {
            const active = item.dataset.compareAsset === asset;
            item.classList.toggle('active', active);
            item.setAttribute('aria-pressed', String(active));
        });
    }
    showSelectedAsset();
    assetButtons.forEach(button => {
        button.addEventListener('click', () => {
            asset = button.dataset.compareAsset;
            showSelectedAsset();
            const url = new URL(window.location.href);
            if (asset === 'ETH') url.searchParams.set('market_asset', asset);
            else url.searchParams.delete('market_asset');
            window.history.replaceState(null, '', url);
            load();
        });
    });
    document.addEventListener('traders:chain', load);
    if ('IntersectionObserver' in window) {
        const observer = new IntersectionObserver(entries => {
            if (entries.some(entry => entry.isIntersecting)) {
                visible = true;
                observer.disconnect();
                load();
            }
        }, {rootMargin: '250px'});
        observer.observe(panel);
    } else {
        visible = true;
        load();
    }
})();
