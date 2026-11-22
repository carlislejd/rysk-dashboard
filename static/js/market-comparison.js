(() => {
    const byId = (id) => document.getElementById(id);
    const panel = byId('market-comparison');
    const layout = panel.querySelector('.compare-layout');
    const retry = byId('compare-retry');
    const buttons = panel.querySelectorAll('[data-compare-asset]');
    const networks = {all: 'All networks', ethereum: 'Ethereum', hyperevm: 'HyperEVM'};
    const quantity = new Intl.NumberFormat('en-US', {maximumFractionDigits: 3});
    let asset = new URLSearchParams(window.location.search).get('market_asset') === 'ETH' ? 'ETH' : 'BTC';
    let visible = false;
    let lastSelection;
    let requestId = 0;

    function timestamp(value) {
        if (!Number.isFinite(value) || value <= 0) return '';
        return new Date(value * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    }

    function units(value) {
        const formatted = value > 0 && value < 0.001 ? '<0.001' : quantity.format(value);
        return formatted + ' ' + asset;
    }

    function block(tag, text, className) {
        const node = document.createElement(tag);
        if (text) node.textContent = text;
        if (className) node.className = className;
        return node;
    }

    function hasMix(snapshot) {
        return Number.isFinite(snapshot?.call_share_pct) && Number.isFinite(snapshot?.put_share_pct);
    }

    function partial(snapshot) {
        return snapshot.missing_quantity_count > 0 || snapshot.ambiguous_close_count > 0;
    }

    function strategy(label, share, amount, explanation, className) {
        const item = block('div', '', className);
        const value = block('dd');
        value.append(block('strong', share.toFixed(1) + '%'), block('span', units(amount) + ' underlying'),
                     block('p', explanation, 'compare-strategy-meaning'));
        item.append(block('dt', label), value);
        return item;
    }

    function track(label, snapshot) {
        const row = block('div', '', 'compare-track-row');
        const bar = block('span', '', 'compare-track');
        bar.setAttribute('aria-hidden', 'true');
        const calls = block('i');
        calls.style.width = snapshot.call_share_pct + '%';
        bar.append(calls);
        row.append(block('span', label), bar);
        return row;
    }

    function previousMix(current, prior) {
        if (!prior?.baseline_available) return 'Recorded history does not cover the snapshot seven days earlier.';
        if (partial(prior)) return 'The earlier book has incomplete records, so its strategy split is unavailable.';
        if (!hasMix(prior)) return 'There was no recorded open ' + asset + ' quantity seven days earlier.';
        const then = prior.put_share_pct.toFixed(1) + '%';
        if (!hasMix(current)) return 'Cash-secured puts accounted for ' + then + ' of the open book seven days earlier.';
        const change = current.put_share_pct - prior.put_share_pct;
        if (Math.abs(change) < 0.05) return 'Cash-secured puts held near ' + then + ' of open ' + asset + ' quantity.';
        const direction = change > 0 ? 'rose' : 'fell';
        const magnitude = Math.abs(change).toFixed(1);
        const measure = magnitude === '1.0' ? ' percentage point' : ' percentage points';
        return 'The cash-secured put share ' + direction + ' ' + magnitude + measure + ' from ' + then + ' seven days earlier.';
    }

    function renderRysk(current, chain) {
        const content = byId('compare-rysk');
        content.replaceChildren();
        if (hasMix(current)) {
            const strategies = block('dl', '', 'compare-strategies');
            strategies.append(strategy('Covered calls', current.call_share_pct, current.call_units,
                'Sellers hold the asset and agree to sell at the strike if assigned.', 'compare-call'));
            strategies.append(strategy('Cash-secured puts', current.put_share_pct, current.put_units,
                'Sellers reserve cash to buy the asset at the strike if assigned.', 'compare-put'));
            content.append(strategies);
        } else {
            const msg = partial(current) ? 'Some open positions have incomplete records. The current strategy split is unavailable.'
                : 'No recorded open ' + asset + ' options in this book.';
            content.append(block('p', msg, 'compare-note'));
        }
        const prior = current.week_ago;
        if (hasMix(current)) {
            const trend = block('div', '', 'compare-trend');
            trend.append(track('Latest snapshot', current));
            if (prior?.baseline_available && hasMix(prior)) {
                trend.append(track(current.is_stale ? '7 days earlier' : '7 days ago', prior));
            }
            content.append(trend);
        }
        content.append(block('p', previousMix(current, prior), 'compare-readout'));

        const coverage = [networks[chain] || 'Selected network'];
        const snapshot = timestamp(current.evaluated_at);
        if (snapshot) coverage.push((current.is_stale ? 'Historical snapshot ' : 'Snapshot ') + snapshot);
        const activity = timestamp(current.latest_execution);
        if (activity) coverage.push('Latest execution ' + activity);
        byId('compare-rysk-time').textContent = coverage.join(' · ');
    }

    function interest(label, amount) {
        const row = block('div');
        row.append(block('dt', label), block('dd', units(amount)));
        return row;
    }

    function renderDeribit(exchange) {
        const content = byId('compare-deribit');
        if (exchange?.status === 'unavailable' || !Number.isFinite(exchange?.call_units) || !Number.isFinite(exchange?.put_units)) {
            content.replaceChildren(block('p', 'Deribit open interest is currently unavailable.', 'compare-note'));
            return false;
        }
        const rows = block('dl', '', 'compare-interest');
        rows.append(interest('Call open interest', exchange.call_units), interest('Put open interest', exchange.put_units));
        const asOf = timestamp(exchange.oi_as_of ?? exchange.book_timestamp - exchange.oi_delay_seconds);
        const timing = [exchange.status === 'cached' ? 'Cached observation' : '', asOf && 'As of ' + asOf, '8-hour delay'].filter(Boolean).join(' · ');
        content.replaceChildren(rows, block('p', timing, 'compare-observation'));
        return true;
    }

    async function load() {
        const chain = document.body.dataset.traderChain || 'all';
        const selection = asset + ':' + chain;
        if (!visible || lastSelection === selection) return;
        lastSelection = selection;
        const id = ++requestId;
        layout.setAttribute('aria-busy', 'true');
        retry.hidden = true;
        byId('compare-rysk').replaceChildren(block('p', 'Reading the ' + asset + ' seller book…', 'compare-note'));
        byId('compare-rysk-time').textContent = '';
        byId('compare-deribit').replaceChildren(block('p', 'Reading ' + asset + ' open interest…', 'compare-note'));
        try {
            const response = await fetch('/api/traders/market-comparison?' + new URLSearchParams({asset, chain}));
            const result = await response.json();
            if (id !== requestId) return;
            if (!response.ok || !result.success) throw new Error();
            renderRysk(result.rysk, chain);
            retry.hidden = renderDeribit(result.deribit);
        } catch {
            if (id !== requestId) return;
            byId('compare-rysk').replaceChildren(block('p', 'The Rysk seller book could not load.', 'compare-note'));
            byId('compare-rysk-time').textContent = '';
            renderDeribit(null);
            retry.hidden = false;
        } finally {
            if (id === requestId) layout.setAttribute('aria-busy', 'false');
        }
    }

    function showSelectedAsset() {
        buttons.forEach(button => {
            const active = button.dataset.compareAsset === asset;
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
        });
    }
    showSelectedAsset();
    buttons.forEach(button => {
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
    retry.addEventListener('click', () => { lastSelection = null; load(); });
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
