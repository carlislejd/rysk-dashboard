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
    const timePeriods = {0: 'all recorded history', 30: 'the past 30 days', 90: 'the past 90 days', 365: 'the past year'};
    const networks = {all: 'all networks', hyperevm: 'HyperEVM', ethereum: 'Ethereum'};
    const choice = (value, allowed, fallback) => allowed.includes(value) ? value : fallback;
    const params = new URLSearchParams(location.search);
    const network = {'999': 'hyperevm', '1': 'ethereum'}[params.get('chain_id')] || params.get('chain_id');
    const state = {
        days: choice(params.get('days'), Object.keys(windows), '30'),
        chain: choice(network, Object.keys(networks), 'all'),
        sort: choice(params.get('sort'), Object.keys(keys), 'notional'),
        lens: choice(params.get('lens'), ['activity', 'open', 'change'], params.has('days') ? 'activity' : 'open'),
        changeDays: choice(params.get('change_days'), ['7', '30'], '7'),
        changePage: Math.min(1000000, Math.max(1, Number.parseInt(params.get('change_page'), 10) || 1)),
        changeAsOf: /^[1-9]\d{0,10}$/.test(params.get('change_as_of') || '') ? Number(params.get('change_as_of')) : null,
        asset: (params.get('asset') || '').slice(0, 80),
        q: (params.get('q') || '').slice(0, 80),
        page: Math.min(1000000, Math.max(1, Number.parseInt(params.get('page'), 10) || 1)),
        segment: choice(params.get('group'), ['activity', 'apr'], 'activity'),
    };
    let dataset, request, timer, movementRequest;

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
    function keepSellerActivityView(query) {
        const current = new URLSearchParams(location.search);
        if (current.get('market_asset') === 'ETH') query.set('market_asset', 'ETH');
        if (current.get('market_view') === 'book') query.set('market_view', 'book');
    }
    function syncView() {
        const query = scopeParams();
        keepSellerActivityView(query);
        if (state.sort !== 'notional') query.set('sort', state.sort);
        query.set('lens', state.lens);
        if (state.lens === 'change') {
            query.set('change_days', state.changeDays);
            if (state.changePage > 1) {
                query.set('change_page', state.changePage);
                if (state.changeAsOf) query.set('change_as_of', state.changeAsOf);
            }
        }
        if (state.asset) query.set('asset', state.asset);
        if (state.q) query.set('q', state.q);
        if (state.page > 1) query.set('page', state.page);
        if (state.segment !== 'activity') query.set('group', state.segment);
        history.replaceState(null, '', location.pathname + '?' + query + location.hash);
        const agent = scopeParams();
        if (state.lens === 'change') {
            agent.set('task', 'positioning_changes');
            agent.set('days', state.changeDays);
            if (state.asset) agent.set('symbol', state.asset);
            if (state.changePage > 1) {
                agent.set('page', state.changePage);
                if (state.changeAsOf) agent.set('as_of', state.changeAsOf);
            }
            agent.set('limit', '5');
        } else {
            agent.set('task', 'traders');
            agent.set('sort', state.sort);
            agent.set('lens', state.lens);
            if (state.asset) agent.set('asset', state.asset);
            if (state.page > 1) agent.set('page', state.page);
            if (state.q.trim()) agent.set('q', state.q.trim());
        }
        const agentUrl = '/docs?' + agent + '#connect-agent';
        el('directory-agent-link').href = agentUrl;
        const sidebarAgent = document.querySelector('.sidebar-agent');
        if (sidebarAgent) sidebarAgent.href = agentUrl;
        for (const name of ['days', 'lens', 'segment']) {
            document.querySelectorAll('[data-' + name + ']').forEach((button) => {
                if (!button.closest('#td-window,#td-lens,#td-segments')) return;
                const active = button.dataset[name] === state[name];
                button.classList.toggle('active', active);
                button.setAttribute('aria-pressed', String(active));
            });
        }
        el('td-search').value = state.q;
        el('td-window-label').textContent = state.lens === 'change' ? 'Leaderboard window' : 'Activity window';
        el('td-chain').value = state.chain;
        el('td-sort').value = state.sort;
        el('td-snapshot').hidden = state.lens === 'change';
        el('td-movement').hidden = state.lens !== 'change';
        el('move-period').querySelectorAll('button').forEach(button => {
            const selected = button.dataset.changeDays === state.changeDays;
            button.classList.toggle('active', selected);
            button.setAttribute('aria-pressed', String(selected));
        });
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
    function exposureColumns(scope) {
        // Keep the overview legible on a phone. Every smaller asset stays in the denominator.
        const assets = scope.assets.filter(asset => asset.notional > 0);
        const visible = assets.filter((asset, i) => i < 4 && (i === 0 || asset.notional >= scope.notional * .10));
        const remainder = assets.slice(visible.length);
        if (remainder.length === 1) return [...visible, remainder[0]];
        if (!remainder.length) return visible;
        const other = {symbol: 'Other', notional: 0, call_notional: 0, put_notional: 0, grouped: remainder};
        for (const asset of remainder) {
            other.notional += asset.notional;
            other.call_notional += asset.call_notional;
            other.put_notional += asset.put_notional;
        }
        return [...visible, other];
    }

    function columnMarkup(column, total) {
        const weight = share(column.notional, total);
        const calls = share(column.call_notional, column.notional);
        if (weight == null || calls == null) return '';
        const selected = state.asset && (column.symbol === state.asset || column.grouped?.some(asset => asset.symbol === state.asset));
        const name = column.grouped ? 'Other' : column.symbol;
        const description = (column.grouped ? column.grouped.length + ' other assets' : name) + ' · ' + pct(weight) + ' of notional · ' + money(column.notional) +
            ' · ' + pct(calls) + ' calls, ' + pct(share(column.put_notional, column.notional)) + ' puts';
        const tag = column.grouped ? 'div' : 'button';
        const attributes = column.grouped ? 'role="img"' :
            'type="button" data-asset="' + text(column.symbol) + '" aria-pressed="' + !!selected + '"';
        return '<' + tag + ' ' + attributes + ' class="td-column' + (weight < 8 ? ' td-narrow' : '') +
            (selected ? ' is-selected' : '') + '" style="--portion:' + weight + ';--call-height:' + calls + '%" ' +
            'title="' + text(description) + '" aria-label="' + text(description) + '">' +
            '<span class="td-column-plot"></span><span class="td-column-name">' + text(name) + '</span>' +
            '<span class="td-column-share">' + pct(weight) + '</span></' + tag + '>';
    }

    function clearPosition(message) {
        el('td-book-label').textContent = state.lens === 'open' ? 'Open strike notional' : 'Traded strike notional';
        el('td-book-value').textContent = '—';
        el('td-book-value').removeAttribute('title');
        el('td-readout').textContent = message;
        el('td-comparison-note').textContent = '';
        el('td-inspect-change').hidden = true;
        el('td-chart-legend').textContent = '';
        el('td-assets').replaceChildren();
        el('td-focus-asset').replaceChildren(new Option('All assets', ''));
        el('td-focus-asset').disabled = true;
        el('td-lens-note').textContent = '';
    }

    function renderPosition() {
        if (!dataset || state.lens === 'change') return;
        const open = state.lens === 'open';
        const position = dataset.positioning || {};
        const scope = position[state.lens];
        if (!scope) { clearPosition('Positioning unavailable.'); return; }
        const assets = scope.assets || [];
        const selected = assets.find(asset => asset.symbol === state.asset);
        if (state.asset && !selected) {
            state.asset = '';
            syncView();
        }
        const focused = selected || scope;
        const symbol = selected?.symbol;
        const book = open ? 'Open strike notional' : 'Traded strike notional';
        el('td-book-label').textContent = symbol ? symbol + ' · ' + book : book;
        el('td-book-value').textContent = money(focused.notional);
        el('td-book-value').title = exact.format(focused.notional);
        const select = el('td-focus-asset');
        select.replaceChildren(new Option('All assets', ''), ...assets.map(asset => new Option(asset.symbol, asset.symbol)));
        select.value = state.asset;
        select.disabled = !assets.length;
        const calls = share(focused.call_notional, focused.notional);
        const puts = share(focused.put_notional, focused.notional);
        const legend = el('td-chart-legend');
        legend.innerHTML = calls == null ? '' : '<strong>' + text(symbol || 'All assets') + '</strong>' +
            '<span><i class="td-key call"></i>Calls ' + pct(calls) + '</span><span><i class="td-key put"></i>Puts ' + pct(puts) + '</span>';

        const asset = selected || assets[0];
        const inspect = el('td-inspect-change');
        inspect.hidden = !asset;
        if (asset) {
            inspect.dataset.asset = asset.symbol;
            inspect.textContent = 'Explore ' + asset.symbol + ' position changes →';
        }
        const activeShare = asset && share(asset.notional, scope.notional);
        const other = position[open ? 'activity' : 'open'];
        const otherAsset = other?.assets.find(row => row.symbol === asset?.symbol);
        const compareShare = share(otherAsset?.notional || 0, other?.notional);
        const windowLabel = timePeriods[state.days];
        if (activeShare != null) {
            const context = open ? 'the open book' : 'traded notional over ' + windowLabel;
            el('td-readout').textContent = asset.symbol + ' accounts for ' + pct(activeShare) + ' of ' + context + '.';
            const basis = open ? ' of traded notional over ' + windowLabel : ' of the open book';
            el('td-comparison-note').textContent = compareShare == null ? '' : 'The same asset represents ' + pct(compareShare) + basis + '.';
        } else {
            el('td-readout').textContent = open ? 'No verified open notional on this network.' : 'No verified traded notional in this window.';
            el('td-comparison-note').textContent = '';
        }
        const chart = el('td-assets');
        chart.innerHTML = scope.notional > 0 ? exposureColumns(scope).map(column => columnMarkup(column, scope.notional)).join('') : '';
        if (!chart.childElementCount) {
            let action = '';
            if (other?.notional > 0) {
                action = '<button type="button" class="td-text-button" data-other-lens>' +
                    (open ? 'View executed activity' : 'View open exposure') + '</button>';
            } else if (position.source_through && state.days !== '0') {
                action = '<button type="button" class="td-text-button" data-all-history>View all recorded activity</button>';
            }
            chart.innerHTML = '<div class="td-empty-mosaic"><p>No exposure to plot.</p>' + action + '</div>';
        }
        const coverage = open ? position.open_coverage : dataset.coverage;
        const basis = open ? 'open positions across all entry dates' : 'executions over ' + windowLabel;
        const attribution = coverage ? count(coverage.attributed_trades) + ' of ' + count(coverage.total_trades) +
            ' recorded ' + basis + ' have a verified seller.' : 'Only verified seller activity is included.';
        const when = open ? 'Evaluated ' + dateUTC(position.as_of) + ' UTC.' : '';
        el('td-lens-note').textContent = [attribution, when].filter(Boolean).join(' ');
    }

    function renderRankContext() {
        const totals = dataset.totals || {};
        const period = (state.days === '0' ? 'Across ' : 'Over ') + timePeriods[state.days];
        el('td-window-summary').textContent = period + ', verified sellers wrote ' + money(totals.notional) +
            ' in strike notional across ' + count(totals.trade_count) + ' executions and received ' + money(totals.premium) + ' in gross premium.';
        const insight = el('td-rank-insight');
        const rows = dataset.concentration?.rows || [];
        const metric = state.sort === 'premium' ? 'premium_share_pct' : 'notional_share_pct';
        const first = rows.find(row => row.percentile === 1)?.[metric];
        const ten = rows.find(row => row.percentile === 10)?.[metric];
        insight.hidden = !(num(first) && num(ten) && ten >= first);
        if (insight.hidden) { insight.replaceChildren(); return; }
        const label = state.sort === 'premium' ? 'gross premium' : 'traded notional';
        const bands = [['Top 1%', first], ['Next 9%', ten - first], ['Remaining sellers', 100 - ten]];
        insight.innerHTML = '<p>The top 10% of sellers account for <strong>' + pct(ten) + '</strong> of ' + label + '.</p>' +
            '<div class="td-conc-graphic"><div class="td-conc-bars" aria-hidden="true">' +
            bands.map(([, value]) => '<i style="width:' + bound(value) + '%"></i>').join('') + '</div><div class="td-conc-key">' +
            bands.map(([name, value]) => '<span><i></i>' + name + ' ' + pct(value) + '</span>').join('') + '</div></div>';
    }

    function renderSummary() {
        const cov = dataset.coverage || {};
        const last = dateUTC(dataset.positioning?.source_through);
        el('td-observed').textContent = last ? 'Latest recorded execution · ' + last + ' UTC' : 'No indexed trades on this network';
        const from = dateUTC(cov.observed_from), through = dateUTC(cov.observed_through);
        const shareLabel = cov.total_trades ? ' (' + coveragePercent(cov.coverage_pct) + ')' : '';
        el('td-coverage').textContent = count(cov.attributed_trades) + ' of ' + count(cov.total_trades) + ' recorded executions have a verified seller' + shareLabel + (from && through ? ', from ' + from + ' through ' + through + ' UTC.' : '.');
        renderPosition();
        renderRankContext();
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
    function profileLink(row, contributor = false) {
        // Only the known first-party routes may become profile links.
        if (!/^0x[0-9a-f]{40}$/i.test(row.wallet) || row.profile_url !== '/traders/' + row.wallet) return text(row.alias || 'Trader');
        const [explorer] = walletExplorers(row.wallet, row.chain_ids, state.chain);
        const params = scopeParams();
        params.set('sort', state.sort);
        if (state.q) params.set('q', state.q);
        if (state.page > 1) params.set('rank_page', state.page);
        params.set('lens', state.lens === 'change' ? 'open' : state.lens);
        if (state.lens === 'change') {
            params.set('board_lens', 'change');
            params.set('change_days', state.changeDays);
            if (state.changePage > 1) {
                params.set('change_page', state.changePage);
                if (state.changeAsOf) params.set('change_as_of', state.changeAsOf);
            }
            if (contributor && state.asset) params.set('symbol', state.asset);
        }
        if (state.asset) params.set('board_asset', state.asset);
        if (state.segment !== 'activity') params.set('group', state.segment);
        keepSellerActivityView(params);
        const address = explorer
            ? '<a class="td-wallet-value" href="' + text(explorer.href) + '" target="_blank" rel="noopener noreferrer" title="Open address on ' +
              explorer.name + '" aria-label="' + text(row.wallet) + ' on ' + explorer.name + '">' + text(row.wallet) + '</a>'
            : '<span class="td-wallet-value">' + text(row.wallet) + '</span>';
        return '<div class="td-wallet-identity">' + address +
            '<div class="td-wallet-actions"><a href="' + text(row.profile_url + '?' + params) + '" aria-label="View trader profile for ' +
            text(row.wallet) + '">View profile</a>' + (explorer ? '<span>' + explorer.name + '</span>' : '') + '</div></div>';
    }
    const changeMoney = value => num(value) && value !== 0 ? (value > 0 ? '+' : '−') + money(Math.abs(value)) : money(value);
    function renderTrend(series, symbol) {
        const points = series.filter(point => num(point.at) && num(point.notional));
        if (points.length < 2) {
            el('move-trend').textContent = 'Too few observations to plot.';
            return;
        }
        const values = points.map(point => point.notional);
        const high = Math.max(...values), low = Math.min(...values);
        const first = points[0], last = points[points.length - 1];
        const x = point => 4 + 472 * (point.at - first.at) / (last.at - first.at || 1);
        const y = point => high === low ? 51 : 94 - 86 * (point.notional - low) / (high - low);
        const line = points.map(point => x(point).toFixed(2) + ',' + y(point).toFixed(2)).join(' ');
        const aria = symbol + ' daily open strike notional ranged from ' + exact.format(low) + ' to ' + exact.format(high) + '.';
        el('move-trend').innerHTML = '<div class="td-trend-plot" role="img" aria-label="' + text(aria) + '">' +
            '<div class="td-trend-scale" aria-hidden="true">' + (high === low ? '<span class="td-trend-flat">' + money(high) + '</span>' :
                '<span>' + money(high) + '</span><span>' + money(low) + '</span>') + '</div>' +
            '<svg viewBox="0 0 480 102" preserveAspectRatio="none" aria-hidden="true">' +
            '<path class="td-trend-rule" d="M0 8H480 M0 51H480 M0 94H480"/>' +
            '<polygon class="td-trend-area" points="4,101 ' + line + ' 476,101"/><polyline class="td-trend-line" points="' + line + '"/></svg></div>' +
            '<div class="td-trend-dates"><span>' + dateUTC(first.at) + '</span><span>' + dateUTC(last.at) + '</span></div>';
    }

    function renderDrivers(data, symbol) {
        const contributors = data.contributors;
        el('move-drivers-title').textContent = 'Wallets behind the ' + symbol + ' move';
        const rows = contributors.rows;
        el('move-wallets').innerHTML = rows.length ?
            '<table class="td-driver-table"><thead><tr><th scope="col">Verified wallet</th><th scope="col">Opened</th><th scope="col">Expired</th><th scope="col">Net change</th></tr></thead><tbody>' +
            rows.map(row => '<tr><td>' + profileLink(row, true) + '<small class="td-driver-mobileflow">Opened ' +
                money(row.opened_notional) + ' · Expired ' + money(row.expired_notional) + '</small></td><td>' + amount(row.opened_notional) + '</td><td>' +
                amount(row.expired_notional) + '</td><td><strong title="' + text(exact.format(row.start_notional) + ' → ' + exact.format(row.end_notional)) + '">' +
                changeMoney(row.change_notional) + '</strong><small>' + money(row.start_notional) + ' → ' + money(row.end_notional) + '</small></td></tr>').join('') +
            '</tbody></table>' : '<p class="td-placeholder">' +
                (contributors.total ? 'No wallets on this page.' : 'No verified wallet changed its net exposure between these snapshots.') + '</p>';
        const pagination = el('move-pagination');
        pagination.hidden = contributors.page <= 1 && !contributors.has_next;
        el('move-page-status').textContent = 'Page ' + count(contributors.page) + ' · ' + count(contributors.total) + ' wallets with a net change';
        el('move-prev').disabled = contributors.page <= 1;
        el('move-next').disabled = !contributors.has_next;
    }

    function renderMovement(data) {
        const select = el('move-asset');
        const options = data.assets.map(row => new Option(row.symbol, row.symbol));
        const active = data.assets.find(row => row.symbol === data.selected_asset);
        if (!active) options.unshift(new Option(data.assets.length ? 'Choose an asset' : 'No assets', ''));
        select.replaceChildren(...options);
        select.value = active?.symbol || '';
        select.disabled = !data.assets.length;
        if (active) state.asset = active.symbol;
        state.changeAsOf = data.end_at;
        syncView();
        const period = dateUTC(data.start_at) + ' – ' + dateUTC(data.end_at) + ' UTC';
        const status = el('move-status');
        const coverage = data.coverage;
        const coverageAt = point => point ? count(point.attributed_trades) + ' of ' + count(point.total_trades) : 'unavailable';
        const coverageStart = data.baseline_available ? 'Start ' + coverageAt(coverage.start) + '. ' : '';
        el('move-coverage').textContent = 'Seller verification across all recorded open positions on ' + networks[state.chain] +
            '. ' + coverageStart + 'End ' + coverageAt(coverage.end) +
            '. Snapshots attribute each entry to its currently verified original seller through scheduled expiry. Strike notional is quantity × strike price and stays fixed as spot moves.';
        const messages = [period];
        if (data.is_stale) messages.push(data.source_through == null ? 'No recorded observations for this network.' :
            'Historical comparison. Data observed through ' + dateUTC(data.source_through) + ' UTC.');
        if (!data.baseline_available) messages.push('Recorded history does not cover the starting snapshot.');
        else if (!active) messages.push(data.assets.length ? 'Choose an available asset to compare its exposure.' : 'No verified open exposure was observed in this period.');
        status.textContent = messages.join(' ');
        el('move-content').hidden = !active || !data.baseline_available;
        if (el('move-content').hidden) return;
        el('move-metric-label').textContent = active.symbol + ' change in open notional';
        el('move-delta').textContent = changeMoney(active.change_notional);
        el('move-delta').title = exact.format(active.change_notional);
        el('move-values').textContent = money(active.start_notional) + ' at start → ' + money(active.end_notional) + ' at end';
        el('move-flow').textContent = money(active.opened_notional) + ' opened · ' + money(active.expired_notional) + ' expired';
        const start = active.start_share_pct, end = active.end_share_pct;
        const shift = end - start;
        el('move-share').textContent = num(start) && start === end ? 'Share of the verified book held at ' + pct(start) + '.' :
            num(start) && num(end) ? 'Share of the verified book moved from ' + pct(start) + ' to ' + pct(end) +
            ' (' + (Math.abs(shift) < .05 ? 'under 0.1 pp change' : (shift > 0 ? '+' : '−') + Math.abs(shift).toFixed(1) + ' pp') + ').' :
            'Share comparison needs open notional at both dates.';
        renderTrend(data.series, active.symbol);
        const movers = data.assets.filter(row => num(row.change_notional) && row.change_notional !== 0).slice(0, 4);
        el('move-movers').innerHTML = movers.length ? '<span>Largest moves</span>' + movers.map(row =>
            '<button class="td-mover-button" type="button" data-mover="' + text(row.symbol) + '" aria-pressed="' + (row.symbol === active.symbol) + '">' +
            text(row.symbol) + ' <b>' + changeMoney(row.change_notional) + '</b></button>').join('') : '';
        renderDrivers(data, active.symbol);
    }

    async function loadMovement({resetAssets = false} = {}) {
        movementRequest?.abort();
        const current = new AbortController();
        movementRequest = current;
        const movement = el('td-movement');
        movement.setAttribute('aria-busy', 'true');
        if (resetAssets) {
            el('move-asset').replaceChildren(new Option('Loading…', ''));
            el('move-asset').disabled = true;
        }
        el('move-status').textContent = 'Reading the ' + state.changeDays + '-day comparison…';
        el('move-retry').hidden = true;
        el('move-coverage').textContent = '';
        const query = new URLSearchParams({days: state.changeDays, page: state.changePage, limit: '5'});
        if (state.changeAsOf) query.set('as_of', state.changeAsOf);
        if (state.chain !== 'all') query.set('chain_id', state.chain);
        if (state.asset) query.set('symbol', state.asset);
        try {
            const result = await fetch('/api/traders/positioning-changes?' + query, {signal: current.signal});
            if (!result.ok) throw new Error('Unavailable');
            const data = await result.json();
            if (current.signal.aborted) return;
            if (!data.success) throw new Error('Unavailable');
            renderMovement(data);
        } catch (error) {
            if (current.signal.aborted) return;
            el('move-content').hidden = true;
            el('move-status').textContent = 'The positioning comparison could not load.';
            el('move-retry').hidden = false;
        } finally {
            if (!current.signal.aborted) movement.removeAttribute('aria-busy');
        }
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
            '<th scope="col" data-metric="' + key + '"' + (key === state.sort ? ' aria-sort="descending"' : '') + '>' + columns[key] + '</th>').join('');
        if (rows.length) {
            el('td-ranks').innerHTML = rows.map((r) => {
                const calls = share(r.call_notional, r.notional), puts = share(r.put_notional, r.notional);
                const mix = '<span class="td-mini-mix" aria-hidden="true">' + splitBars(r.call_notional, r.put_notional) + '</span>' +
                    '<span class="td-mini-text" aria-label="Calls ' + pct(calls) + ', puts ' + pct(puts) + '">' + pct(calls) + ' / ' + pct(puts) + '</span>';
                const cells = {notional: amount(r.notional), premium: amount(r.premium), mix, trade_count: count(r.trade_count),
                    weighted_apr: pct(r.weighted_apr), open_notional: amount(r.open_notional)};
                return '<tr><td><span class="td-rank">' + text(r.rank) + '</span></td><td>' + profileLink(r) + '</td>' +
                    order.map((key) => '<td data-metric="' + key + '"' + (key === state.sort ? ' class="td-sorted"' : '') + '>' + cells[key] + '</td>').join('') + '</tr>';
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
        clearPosition('Reading verified exposure…');
        el('td-window-summary').textContent = 'Loading verified seller activity…';
        el('td-rank-insight').hidden = true;
        el('td-concentration').textContent = '';
        el('td-segment-table').textContent = '';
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
                clearPosition('Positioning unavailable.');
                el('td-window-summary').textContent = 'Verified activity is unavailable.';
            }
        }
    }
    function changeScope(resetAsset = true) {
        state.page = 1;
        if (resetAsset) {
            state.asset = '';
            state.changePage = 1;
            state.changeAsOf = null;
        }
        syncView();
        load(true);
    }
    el('td-window').addEventListener('click', (event) => {
        const days = event.target.closest('[data-days]')?.dataset.days;
        if (days && days !== state.days) { state.days = days; changeScope(state.lens !== 'change'); }
    });
    el('td-chain').addEventListener('change', (event) => {
        state.chain = event.target.value;
        changeScope();
        if (state.lens === 'change') loadMovement({resetAssets: true});
        notifyChain();
    });
    function setLens(lens, asset = '') {
        movementRequest?.abort();
        state.lens = lens;
        state.asset = asset;
        state.changePage = 1;
        state.changeAsOf = null;
        syncView();
        if (lens === 'change') loadMovement({resetAssets: true});
        else renderPosition();
        if (dataset) renderBoard();
    }
    el('td-lens').addEventListener('click', (event) => {
        const lens = event.target.closest('[data-lens]')?.dataset.lens;
        if (lens && state.lens !== lens) setLens(lens, lens === 'change' ? state.asset : '');
    });
    el('td-inspect-change').addEventListener('click', event => {
        setLens('change', event.currentTarget.dataset.asset);
        el('td-lens').querySelector('[data-lens="change"]').focus({preventScroll: true});
    });
    function selectMovementAsset(asset) {
        if (!asset || state.asset === asset) return;
        state.asset = asset;
        state.changePage = 1;
        state.changeAsOf = null;
        syncView();
        loadMovement();
    }
    el('move-asset').addEventListener('change', event => selectMovementAsset(event.target.value));
    el('move-movers').addEventListener('click', event => {
        const button = event.target.closest('[data-mover]');
        if (button) {
            selectMovementAsset(button.dataset.mover);
            el('move-asset').focus({preventScroll: true});
        }
    });
    el('move-period').addEventListener('click', event => {
        const days = event.target.closest('[data-change-days]')?.dataset.changeDays;
        if (!days || state.changeDays === days) return;
        state.changeDays = days;
        state.changePage = 1;
        state.changeAsOf = null;
        syncView();
        loadMovement();
    });
    function changeWalletPage(offset) {
        state.changePage = Math.max(1, state.changePage + offset);
        syncView();
        loadMovement();
    }
    el('move-prev').addEventListener('click', () => changeWalletPage(-1));
    el('move-next').addEventListener('click', () => changeWalletPage(1));
    el('move-retry').addEventListener('click', () => loadMovement());
    el('td-assets').addEventListener('click', (event) => {
        if (event.target.closest('[data-all-history]')) {
            state.lens = 'activity';
            state.days = '0';
            changeScope();
            el('td-window').querySelector('[data-days="0"]').focus({preventScroll: true});
            return;
        }
        if (event.target.closest('[data-other-lens]')) {
            el('td-lens').querySelector('[data-lens="' + (state.lens === 'open' ? 'activity' : 'open') + '"]').click();
            el('td-lens').querySelector('[aria-pressed="true"]').focus({preventScroll: true});
            return;
        }
        const asset = event.target.closest('[data-asset]')?.dataset.asset;
        if (!asset) return;
        state.asset = asset === state.asset ? '' : asset;
        syncView();
        renderPosition();
        [...el('td-assets').querySelectorAll('[data-asset]')].find(button => button.dataset.asset === asset)?.focus({preventScroll: true});
    });
    el('td-focus-asset').addEventListener('change', (event) => {
        state.asset = event.target.value;
        syncView();
        renderPosition();
    });
    el('td-extra-metrics').addEventListener('click', (event) => {
        const compact = el('td-board-table').classList.toggle('td-compact-columns');
        event.currentTarget.setAttribute('aria-expanded', String(!compact));
        event.currentTarget.textContent = compact ? 'Show all metrics' : 'Show fewer metrics';
    });
    function openLinkedBreakdown() {
        if (location.hash === '#participation') el('participation').open = true;
    }
    window.addEventListener('hashchange', openLinkedBreakdown);
    openLinkedBreakdown();
    if (params.has('group')) el('participation').open = true;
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
    if (state.lens === 'change') loadMovement({resetAssets: true});
})();
