(() => {
    const byId = (id) => document.getElementById(id);
    const panel = byId('market-comparison');
    const layout = panel.querySelector('.compare-layout');
    const retry = byId('compare-retry');
    const buttons = panel.querySelectorAll('[data-compare-asset]');
    const views = panel.querySelectorAll('[data-compare-view]');
    const networks = {all: 'All networks', ethereum: 'Ethereum', hyperevm: 'HyperEVM'};
    const quantity = new Intl.NumberFormat('en-US', {maximumFractionDigits: 3});
    const query = new URLSearchParams(window.location.search);
    let asset = query.get('market_asset') === 'ETH' ? 'ETH' : 'BTC';
    let view = query.get('market_view') === 'book' ? 'book' : 'sales';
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

    function strategy(label, share, amount, className, explanation) {
        const item = block('div', '', className);
        const value = block('dd');
        value.append(block('strong', share.toFixed(1) + '%'), block('span', units(amount)));
        if (explanation) value.append(block('p', explanation, 'compare-strategy-meaning'));
        item.append(block('dt', label), value);
        return item;
    }

    function mixBar(snapshot) {
        const bar = block('span', '', 'compare-track');
        bar.setAttribute('aria-hidden', 'true');
        const calls = block('i');
        calls.style.width = snapshot.call_share_pct + '%';
        bar.append(calls);
        return bar;
    }

    function track(label, snapshot) {
        const row = block('div', '', 'compare-track-row');
        row.append(block('span', label), mixBar(snapshot));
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
            strategies.append(strategy('Covered calls', current.call_share_pct, current.call_units, 'compare-call',
                'Sellers hold the asset and agree to sell at the strike if assigned.'));
            strategies.append(strategy('Cash-secured puts', current.put_share_pct, current.put_units, 'compare-put',
                'Sellers reserve cash to buy the asset at the strike if assigned.'));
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

    function renderSales(venue, source) {
        const isRysk = venue === 'rysk';
        const content = byId('compare-' + venue + '-sales');
        if (source?.status !== 'ready') {
            let message = source?.status === 'incomplete'
                ? (isRysk ? 'Rysk records are incomplete for this day.' : 'Deribit’s trade history is incomplete for this day.')
                : (isRysk ? 'Rysk seller executions are unavailable.' : 'Deribit seller executions are unavailable.');
            if (isRysk && source?.reason) message = source.reason;
            if (!isRysk && source?.reason === 'archive_indexing') message = 'Deribit is still indexing this UTC day.';
            content.replaceChildren(block('p', message, 'compare-note'));
            return;
        }
        if (source.trade_count === 0) {
            const message = isRysk ? 'No recorded ' + asset + ' writes in this window.'
                : 'No qualifying seller-initiated ' + asset + ' trades in this window.';
            content.replaceChildren(block('p', message, 'compare-note'));
            return;
        }
        const mix = block('dl', '', 'compare-flow-mix');
        mix.append(strategy(isRysk ? 'Covered calls' : 'Calls sold', source.call_share_pct, source.call_units, 'compare-call'),
                   strategy(isRysk ? 'Cash-secured puts' : 'Puts sold', source.put_share_pct, source.put_units, 'compare-put'));
        const quantitySold = units(source.call_units + source.put_units);
        const count = source.trade_count.toLocaleString('en-US');
        const description = quantitySold + ' across ' + count + (source.trade_count === 1 ? ' sale' : ' sales');
        content.replaceChildren(mix, mixBar(source), block('p', description, 'compare-observation'));
    }

    function periodLabel(start, end) {
        if (!Number.isFinite(start) || end - start !== 86400 || start % 86400 !== 0) return '';
        const day = new Date(start * 1000).toLocaleDateString('en-US', {
            month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
        });
        return day + ' · full UTC day';
    }

    async function load() {
        const chain = document.body.dataset.traderChain || 'all';
        const selection = [view, asset, chain].join(':');
        if (!visible || lastSelection === selection) return;
        lastSelection = selection;
        const id = ++requestId;
        layout.setAttribute('aria-busy', 'true');
        retry.hidden = true;
        byId('compare-window').textContent = view === 'book' ? '7-day comparison' : 'Previous UTC day';
        byId('compare-network').textContent = networks[chain] || 'Selected network';
        const params = new URLSearchParams({asset, chain});
        let endpoint;
        if (view === 'book') {
            endpoint = 'market-comparison';
            params.set('view', 'rysk');
            byId('compare-rysk').replaceChildren(block('p', 'Reading the ' + asset + ' seller book…', 'compare-note'));
            byId('compare-rysk-time').textContent = '';
        } else {
            endpoint = 'seller-activity';
            byId('compare-rysk-sales').replaceChildren(block('p', 'Reading Rysk executions…', 'compare-note'));
            byId('compare-deribit-sales').replaceChildren(block('p', 'Reading Deribit executions…', 'compare-note'));
        }
        try {
            const response = await fetch('/api/traders/' + endpoint + '?' + params);
            const result = await response.json();
            if (id !== requestId) return;
            if (!response.ok || !result.success) throw new Error();
            if (view === 'book') {
                renderRysk(result.rysk, chain);
            } else {
                byId('compare-window').textContent = periodLabel(result.start_at, result.end_at);
                renderSales('rysk', result.rysk);
                renderSales('deribit', result.deribit);
                retry.hidden = result.rysk?.status === 'ready' && result.deribit?.status === 'ready';
            }
        } catch {
            if (id !== requestId) return;
            if (view === 'book') {
                byId('compare-rysk').replaceChildren(block('p', 'The Rysk seller book could not load.', 'compare-note'));
                byId('compare-rysk-time').textContent = '';
            } else {
                renderSales('rysk', null);
                renderSales('deribit', null);
            }
            retry.hidden = false;
        } finally {
            if (id === requestId) layout.setAttribute('aria-busy', 'false');
        }
    }

    function syncControls() {
        for (const button of [...buttons, ...views]) {
            const active = button.dataset.compareAsset === asset || button.dataset.compareView === view;
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
        }
        byId('compare-executions').hidden = view !== 'sales';
        byId('compare-open-book').hidden = view !== 'book';
    }
    syncControls();
    for (const button of [...buttons, ...views]) {
        button.addEventListener('click', () => {
            if (button.dataset.compareAsset) asset = button.dataset.compareAsset;
            if (button.dataset.compareView) view = button.dataset.compareView;
            syncControls();
            const url = new URL(window.location.href);
            if (asset === 'ETH') url.searchParams.set('market_asset', asset);
            else url.searchParams.delete('market_asset');
            if (view === 'book') url.searchParams.set('market_view', view);
            else url.searchParams.delete('market_view');
            window.history.replaceState(null, '', url);
            load();
        });
    }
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
