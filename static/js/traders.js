// The URL describes the view, including the ranking and the selected underlying.
(() => {
    const el = (id) => document.getElementById(id);
    const text = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[char]);
    const num = (value) => typeof value === 'number' && Number.isFinite(value);
    const pct = (value) => num(value) ? value.toLocaleString('en-US', {maximumFractionDigits: 1}) + '%' : '—';
    const coveragePercent = (value) => value > 99.9 && value < 100 ? '>99.9%' : pct(value);
    const count = (value) => num(value) ? value.toLocaleString('en-US') : '—';
    const usd = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 2});
    const exact = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD', maximumFractionDigits: 2});
    const money = (value) => num(value) ? usd.format(value) : '—';
    const amount = (value) => num(value) ? '<span title="' + exact.format(value) + '">' + money(value) + '</span>' : '—';
    const bound = (value) => Math.min(100, Math.max(0, value));
    const share = (part, total) => num(part) && num(total) && total > 0 ? bound(100 * part / total) : null;
    const keys = {notional: 'traded notional', premium: 'premium', trade_count: 'executions'};
    const windows = {0: 'all history', 30: '30 days', 90: '90 days', 365: '1 year'};
    const networks = {all: 'all networks', hyperevm: 'HyperEVM', ethereum: 'Ethereum'};
    const choice = (value, allowed, fallback) => allowed.includes(value) ? value : fallback;
    const params = new URLSearchParams(location.search);
    const network = {'999': 'hyperevm', '1': 'ethereum'}[params.get('chain_id')] || params.get('chain_id');
    const state = {
        days: choice(params.get('days'), Object.keys(windows), '365'),
        chain: choice(network, Object.keys(networks), 'all'),
        sort: choice(params.get('sort'), Object.keys(keys), 'notional'),
        lens: choice(params.get('lens'), ['activity', 'open'], 'activity'),
        asset: (params.get('asset') || '').slice(0, 80),
        q: (params.get('q') || '').slice(0, 80),
        page: Math.min(1000000, Math.max(1, Number.parseInt(params.get('page'), 10) || 1)),
        segment: choice(params.get('group'), ['activity', 'apr'], 'activity'),
    };
    let dataset, request, timer, expandedAssets = false;

    const dateUTC = (value) => {
        if (value == null) return '';
        const date = new Date(typeof value === 'number' ? value * 1000 : value);
        return Number.isFinite(date.getTime()) ? date.toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC'}) : '';
    };
    function scopeParams() {
        const scope = new URLSearchParams({days: state.days});
        if (state.chain !== 'all') scope.set('chain_id', state.chain);
        return scope;
    }
    function syncView() {
        const query = scopeParams();
        const market = new URLSearchParams(location.search).get('market_asset');
        if (market === 'ETH') query.set('market_asset', 'ETH');
        if (state.sort !== 'notional') query.set('sort', state.sort);
        if (state.lens !== 'activity') query.set('lens', state.lens);
        if (state.asset) query.set('asset', state.asset);
        if (state.q) query.set('q', state.q);
        if (state.page > 1) query.set('page', state.page);
        if (state.segment !== 'activity') query.set('group', state.segment);
        history.replaceState(null, '', location.pathname + '?' + query + location.hash);
        const agent = scopeParams();
        agent.set('task', 'traders');
        agent.set('sort', state.sort);
        agent.set('lens', state.lens);
        if (state.asset) agent.set('asset', state.asset);
        if (state.page > 1) agent.set('page', state.page);
        if (state.q.trim()) agent.set('q', state.q.trim());
        el('directory-agent-link').href = '/docs?' + agent + '#connect-agent';
        for (const name of ['days', 'lens', 'segment']) {
            document.querySelectorAll('[data-' + name + ']').forEach((button) => {
                if (!button.closest('#td-window,#td-lens,#td-segments')) return;
                const active = button.dataset[name] === state[name];
                button.classList.toggle('active', active);
                button.setAttribute('aria-pressed', String(active));
            });
        }
        el('td-search').value = state.q;
        el('td-chain').value = state.chain;
        el('td-sort').value = state.sort;
    }
    function notifyChain() {
        document.body.dataset.traderChain = state.chain;
        document.dispatchEvent(new CustomEvent('traders:chain', {detail: {chain: state.chain}}));
    }
    function splitBars(call, put) {
        const calls = share(call, call + put);
        if (!num(calls)) return '';
        return '<i class="td-bar-call" style="width:' + calls + '%"></i><i class="td-bar-put" style="width:' + (100 - calls) + '%"></i>';
    }
    function mixMarkup(group) {
        const calls = share(group.call_notional, group.notional);
        const puts = share(group.put_notional, group.notional);
        if (calls == null || puts == null) return '<p class="td-placeholder">No verified notional in this selection.</p>';
        const legend = [
            ['call', 'Covered calls', group.call_notional, calls],
            ['put', 'Cash-secured puts', group.put_notional, puts],
        ].map(([key, label, value, portion]) =>
            '<div><dt><i class="td-key ' + key + '" aria-hidden="true"></i>' + label + '</dt>' +
            '<dd><strong>' + amount(value) + '</strong><small>' + pct(portion) + '</small></dd></div>').join('');
        return '<div class="td-donut" aria-hidden="true" style="--call-share:' + calls + '%"><div class="td-donut-label"><strong>' +
            money(group.notional) + '</strong><small>notional</small></div></div><dl class="td-mix-legend">' + legend + '</dl>';
    }
    function renderPosition() {
        if (!dataset) return;
        const scope = dataset.positioning?.[state.lens];
        const assets = scope?.assets || [];
        const selected = assets.find((asset) => asset.symbol === state.asset);
        if (state.asset && !selected) {
            state.asset = '';
            syncView();
        }
        el('td-asset-label').textContent = selected?.symbol || 'All assets';
        el('td-mix').innerHTML = scope ? mixMarkup(selected || scope) : '<p class="td-placeholder">Positioning unavailable.</p>';
        const asOf = dateUTC(dataset.positioning?.as_of);
        el('td-lens-note').textContent = state.lens === 'activity'
            ? 'Verified strike notional written over ' + windows[state.days] + ' · ' + networks[state.chain]
            : 'Recorded, unexpired and unsettled as of ' + (asOf || 'the latest snapshot') + ' · all entry dates';
        const max = Math.max(0, ...assets.map((asset) => asset.notional));
        const visible = expandedAssets ? assets : assets.slice(0, 4);
        el('td-assets').innerHTML = visible.length ? visible.map((asset) => {
            const size = share(asset.notional, max) || 0;
            const label = asset.symbol + ', ' + money(asset.notional) + ', calls ' + pct(share(asset.call_notional, asset.notional)) + ', puts ' + pct(share(asset.put_notional, asset.notional));
            return '<button type="button" class="td-asset-row" data-asset="' + text(asset.symbol) + '" title="' + text(label) + '" aria-label="' + text(label) + '" aria-pressed="' + (asset.symbol === state.asset) + '">' +
                '<strong>' + text(asset.symbol) + '</strong><span class="td-asset-track" aria-hidden="true"><span class="td-asset-bar" style="width:' + size + '%">' +
                splitBars(asset.call_notional, asset.put_notional) + '</span></span><span>' + money(asset.notional) + '</span></button>';
        }).join('') : '<p class="td-placeholder">No assets in this selection.</p>';
        const more = el('td-more-assets');
        more.hidden = assets.length <= 4;
        more.setAttribute('aria-expanded', String(expandedAssets));
        more.textContent = expandedAssets ? 'Show fewer assets' : 'Show all ' + count(assets.length) + ' assets';
    }
    function renderSummary() {
        const totals = dataset.totals || {}, cov = dataset.coverage || {};
        const items = [amount(totals.notional), amount(totals.premium), count(totals.trade_count), amount(dataset.positioning?.open?.notional)];
        el('td-totals').querySelectorAll('dd').forEach((dd, i) => dd.innerHTML = items[i]);
        const last = dateUTC(dataset.positioning?.source_through);
        el('td-observed').textContent = last ? 'Latest recorded execution · ' + last + ' UTC' : 'No indexed trades on this network';
        if (cov.total_trades) el('td-observed').textContent += ' · ' + coveragePercent(cov.coverage_pct) + ' attributed in window';
        const from = dateUTC(cov.observed_from), through = dateUTC(cov.observed_through);
        const shareLabel = cov.total_trades ? ' (' + coveragePercent(cov.coverage_pct) + ')' : '';
        el('td-coverage').textContent = count(cov.attributed_trades) + ' of ' + count(cov.total_trades) + ' recorded executions have a verified seller' + shareLabel + (from && through ? ', from ' + from + ' through ' + through + ' UTC.' : '.');
        renderPosition();
        renderParticipation();
    }
    function shareTable(header, rows) {
        return '<table class="td-share-table"><thead><tr>' + header.map((label) => '<th scope="col">' + text(label) + '</th>').join('') +
            '</tr></thead><tbody>' + rows.map(([label, ...values]) => '<tr><th scope="row">' + text(label) + '</th>' +
                values.map((value) => '<td>' + text(value) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
    }
    function renderParticipation() {
        if (!dataset) return;
        const segments = dataset[state.segment + '_segments'] || [];
        el('td-segment-table').innerHTML = shareTable(['Group', 'Sellers', 'Notional', 'Premium'], segments.map((s) =>
            [s.label, s.status === 'limited_history' ? 'Limited' : pct(s.participant_share_pct), pct(s.notional_share_pct), pct(s.premium_share_pct)]));
        const groups = dataset.concentration?.rows || [];
        el('td-concentration').innerHTML = groups.length
            ? shareTable(['Group', 'Notional share', 'Premium share'], groups.map((r) => ['Top ' + r.percentile + '%', pct(r.notional_share_pct), pct(r.premium_share_pct)]))
            : '<p class="td-placeholder">Concentration appears once this selection has 100 verified sellers.</p>';
    }
    function profileLink(row) {
        // Only the known first-party routes may become profile links.
        if (!/^0x[0-9a-f]{40}$/i.test(row.wallet) || row.profile_url !== '/traders/' + row.wallet) return text(row.alias || 'Trader');
        const label = row.wallet.slice(0, 6) + '…' + row.wallet.slice(-5);
        const params = scopeParams();
        params.set('sort', state.sort);
        if (state.q) params.set('q', state.q);
        if (state.page > 1) params.set('rank_page', state.page);
        if (state.lens !== 'activity') params.set('lens', state.lens);
        if (state.asset) params.set('board_asset', state.asset);
        if (state.segment !== 'activity') params.set('group', state.segment);
        if (new URLSearchParams(location.search).get('market_asset') === 'ETH') params.set('market_asset', 'ETH');
        const seed = Number.parseInt(row.wallet.slice(2, 6), 16) || 0;
        const inks = ['#699487', '#a38360', '#7c8d9d', '#7e8b64', '#918099'];
        return '<a title="' + text(row.wallet) + '" aria-label="Trader ' + text(row.wallet) + '" href="' + text(row.profile_url + '?' + params) + '"><i class="td-avatar" aria-hidden="true" style="--angle:' + (seed % 180) +
            'deg;--avatar-ink:' + inks[seed % inks.length] + '"></i>' + text(label) + '</a>' + (row.alias ? '<small class="td-row-alias">' + text(row.alias) + '</small>' : '');
    }
    function boardMessage(message) {
        el('td-ranks').innerHTML = '<tr><td colspan="8" class="td-table-message">' + text(message) + '</td></tr>';
    }
    function renderBoard() {
        const board = dataset.leaderboard || {}, rows = board.rows || [];
        // Keep the ranked measure beside the wallet even on a narrow display.
        const columns = {notional: 'Traded notional', premium: 'Premium', mix: 'Calls / puts',
            trade_count: 'Executions', weighted_apr: 'Entry APR', open_notional: 'Open notional'};
        const order = [state.sort, ...Object.keys(columns).filter((key) => key !== state.sort)];
        el('td-columns').innerHTML = '<th scope="col">Rank</th><th scope="col">Trader</th>' + order.map((key) =>
            '<th scope="col"' + (key === state.sort ? ' aria-sort="descending"' : '') + '>' + columns[key] + '</th>').join('');
        if (rows.length) {
            el('td-ranks').innerHTML = rows.map((r) => {
                const calls = share(r.call_notional, r.notional), puts = share(r.put_notional, r.notional);
                const mix = '<span class="td-mini-mix" aria-hidden="true">' + splitBars(r.call_notional, r.put_notional) + '</span>' +
                    '<span class="td-mini-text" aria-label="Calls ' + pct(calls) + ', puts ' + pct(puts) + '">' + pct(calls) + ' / ' + pct(puts) + '</span>';
                const cells = {notional: amount(r.notional), premium: amount(r.premium), mix, trade_count: count(r.trade_count),
                    weighted_apr: pct(r.weighted_apr), open_notional: amount(r.open_notional)};
                return '<tr><td><span class="td-rank">' + text(r.rank) + '</span></td><td>' + profileLink(r) + '</td>' +
                    order.map((key) => '<td' + (key === state.sort ? ' class="td-sorted"' : '') + '>' + cells[key] + '</td>').join('') + '</tr>';
            }).join('');
        } else if (board.status === 'limited_history') {
            boardMessage('No verified sellers in this selection. Try a longer window or another network.');
        } else if (board.status === 'unavailable') {
            boardMessage('Trader rankings are unavailable for this selection.');
        } else {
            boardMessage(state.q ? 'No ranked trader matches your search.' : 'No ranked traders on this page.');
        }
        const address = state.q.trim().toLowerCase();
        if (!rows.length && /^0x[0-9a-f]{40}$/.test(address)) {
            const link = document.createElement('a');
            link.href = '/traders/' + address + '?' + scopeParams();
            link.textContent = 'Look up this address';
            el('td-ranks').querySelector('td').append(' ', link);
        }
        el('td-rank-status').textContent = 'Page ' + state.page + ' · Ranked by ' + keys[state.sort] + ' · ' + windows[state.days];
        el('td-prev').disabled = state.page <= 1;
        el('td-next').disabled = !board.has_next;
    }
    function resetSummary() {
        dataset = null;
        el('td-observed').textContent = '';
        el('td-coverage').textContent = '';
        el('td-asset-label').textContent = 'All assets';
        el('td-mix').innerHTML = '<p class="td-placeholder">Reading verified executions…</p>';
        el('td-assets').innerHTML = '<p class="td-placeholder">Loading assets…</p>';
        el('td-more-assets').hidden = true;
        el('td-concentration').textContent = '';
        el('td-segment-table').textContent = '';
        el('td-totals').querySelectorAll('dd').forEach((dd) => dd.textContent = '—');
    }
    async function load(clearScope = false) {
        clearTimeout(timer);
        request?.abort();
        const current = new AbortController();
        request = current;
        if (clearScope) resetSummary();
        el('td-error').hidden = true;
        boardMessage('Loading verified traders…');
        el('td-rank-status').textContent = 'Loading rankings…';
        el('td-prev').disabled = el('td-next').disabled = true;
        const params = scopeParams();
        params.set('sort', state.sort);
        params.set('page', state.page);
        params.set('limit', 10);
        if (state.q) params.set('q', state.q.trim());
        try {
            const response = await fetch('/api/analytics/traders?' + params, {signal: current.signal});
            if (!response.ok) throw new Error('Unavailable');
            const data = await response.json();
            if (current.signal.aborted) return;
            if (!data.success) throw new Error('Unavailable');
            dataset = data;
            renderSummary();
            renderBoard();
        } catch (error) {
            if (current.signal.aborted) return;
            el('td-error').hidden = false;
            el('td-rank-status').textContent = 'Unable to load rankings.';
            boardMessage('Rankings unavailable.');
            if (!dataset) {
                el('td-mix').innerHTML = '<p class="td-placeholder">Positioning unavailable.</p>';
                el('td-assets').innerHTML = '<p class="td-placeholder">Assets unavailable.</p>';
            }
        }
    }
    function changeScope() {
        state.page = 1;
        state.asset = '';
        expandedAssets = false;
        syncView();
        load(true);
    }
    el('td-window').addEventListener('click', (event) => {
        const days = event.target.closest('[data-days]')?.dataset.days;
        if (days && days !== state.days) { state.days = days; changeScope(); }
    });
    el('td-chain').addEventListener('change', (event) => {
        state.chain = event.target.value;
        changeScope();
        notifyChain();
    });
    el('td-lens').addEventListener('click', (event) => {
        const lens = event.target.closest('[data-lens]')?.dataset.lens;
        if (!lens || state.lens === lens) return;
        state.lens = lens;
        state.asset = '';
        expandedAssets = false;
        syncView();
        renderPosition();
    });
    el('td-assets').addEventListener('click', (event) => {
        const asset = event.target.closest('[data-asset]')?.dataset.asset;
        if (!asset) return;
        state.asset = asset === state.asset ? '' : asset;
        syncView();
        renderPosition();
        [...el('td-assets').querySelectorAll('button')].find((b) => b.dataset.asset === asset)?.focus({preventScroll: true});
    });
    el('td-more-assets').addEventListener('click', () => { expandedAssets = !expandedAssets; renderPosition(); });
    el('td-segments').addEventListener('click', (event) => {
        const segment = event.target.closest('[data-segment]')?.dataset.segment;
        if (segment) { state.segment = segment; syncView(); renderParticipation(); }
    });
    el('td-sort').addEventListener('change', (event) => { state.sort = event.target.value; state.page = 1; syncView(); load(); });
    el('td-search').addEventListener('input', (event) => {
        state.q = event.target.value;
        state.page = 1;
        request?.abort();
        syncView();
        boardMessage('Searching ranked traders…');
        el('td-rank-status').textContent = 'Searching…';
        el('td-prev').disabled = el('td-next').disabled = true;
        clearTimeout(timer);
        timer = setTimeout(load, 300);
    });
    function changePage(delta) { state.page += delta; syncView(); load(); }
    el('td-prev').addEventListener('click', () => changePage(-1));
    el('td-next').addEventListener('click', () => changePage(1));
    el('td-retry').addEventListener('click', () => load(!dataset));
    document.addEventListener('DOMContentLoaded', notifyChain);
    syncView();
    load(true);
})();
