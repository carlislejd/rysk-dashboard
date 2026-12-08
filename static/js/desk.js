// Shared workspace interactions. No analytics are synthesized by this layer.
(() => {
    const icons = {
        overview: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
        wallet: '<path d="M4 6h15v14H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h13v2M19 10h3v6h-7v-6z"/><path d="M18 13h.01"/>',
        research: '<path d="M3 20V4m0 16h18M6 15l5-5 4 3 6-8"/><path d="M17 5h4v4"/>',
        code: '<path d="m8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18"/>',
        traders: '<circle cx="9" cy="7" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2m1-16a3 3 0 0 1 0 6m2 4a5 5 0 0 1 3 5"/>',
        vaults: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="12" cy="12" r="3"/><path d="M12 9v-1m0 8v-1m3-3h1m-8 0H7"/>',
        search: '<circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6"/>',
    };
    function paintIcons(root = document) {
        root.querySelectorAll('[data-icon]').forEach(el => {
            el.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[el.dataset.icon] || icons.overview}</svg>`;
        });
    }
    const definitions = {
        'Notional': 'Strike price × option quantity. Traded notional totals executions during the selected window; turnover can reuse the same capital. Open notional includes recorded, unexpired positions without a settled outcome. These describe trading and exposure at strike, not the current market value of collateral or protocol TVL.',
        'Premium': 'The amount paid for the option. Premium alone is not net profit: assignment, changes in collateral value, fees, and other costs can affect the outcome.',
        'APR': 'The premium yield expressed as a simple annualized rate. It is not a forecast or a compounded return. Research uses notional-and-duration weighting; tables labeled Avg APR may use a simple trade average.',
        'DTE / tenor': 'Days to expiry (DTE) is time remaining until settlement. Entry tenor is the duration from execution to expiry. Historical entry DTE describes the original trade, not its remaining life today.',
        'IV / realized volatility': 'Implied volatility (IV) is estimated from an option price. Realized volatility measures past price changes. Both are annualized; they describe different things and depend on the observation window.',
        'OTM / moneyness': 'Out of the money describes a call strike above the reference price or a put strike below it. Research uses the prior daily close as a historical reference. It is not an executable quote.',
        'Assigned / returned': 'Assigned calls sell the underlying at strike; assigned puts buy it at strike. Returned positions keep the premium and release collateral. Neither label alone measures total investment profit.',
        'Wallet retention / cohorts': 'Group option-seller wallets by their first observed sale month. A later cell counts wallets trading in that calendar month divided by the original cohort size. This measures repeat activity, not whether option collateral was returned at expiry. Missing attribution makes results provisional.',
        'CC / CSP': 'CC means covered call: sell a call against an underlying asset. CSP means cash-secured put: sell a put backed by cash collateral. Compare their exposure as well as their premium.',
        'Accumulator': 'Earn yield in USDC while waiting to buy an asset at your target price. Options expire every other Friday at 08:00 UTC. Below the target price at expiry, locked USDC buys the asset and the vault enters Exit mode. Below the 5% APR floor, it pauses in USDC.',
        'Net APR': 'Annualized option premium yield after Rysk\'s 10% fee on premium, measured on locked target collateral. The 5% APR floor is the minimum yield to trade, not a target. Excludes any gain or loss if options are exercised.',
        'Effective entry': 'Target price minus net option premium earned per unit in the current cycle. If options are exercised at expiry, this is your net acquisition price for the underlying.',
        'Operating range': 'The spot price corridor where the Accumulator writes options: above the target price (conversion into the asset at expiry) and below the implied 5% APR pause ceiling (where a 14-day option yields under 5% net APR and the vault pauses in USDC).',
    };
    const destinations = [
        ['Overview', '/', 'Trading pace, current exposure and latest executions', 'overview'],
        ['Portfolio', '/account', 'Wallet positions, exposure, premium, and settlement history', 'wallet'],
        ['Traders', '/traders', 'Verified seller positioning, rankings and participation', 'traders'],
        ['Accumulator', '/accumulator', 'Annualized net APR, operating range, target price and weekly cycle', 'vaults'],
        ['Accumulator operating range', '/accumulator#accumulator-range', '30-day spot path between the target conversion floor and 5% APR pause ceiling', 'vaults'],
        ['Accumulator event ledger', '/accumulator#vault-ledger', 'Option sales, Friday settlements, withdrawals and epoch rolls', 'vaults'],
        ['Trader leaderboard', '/traders#leaderboard', 'Rank verified sellers by notional, premium or executions', 'traders'],
        ['Position changes', '/traders?lens=change&change_days=7#positioning', 'Track 7-day or 30-day exposure changes and inspect the wallets behind each asset', 'traders'],
        ['Option seller activity', '/traders#market-comparison', 'See what Rysk users wrote and which option sales traders initiated on Deribit', 'traders'],
        ['Connect your agent', '/docs#connect-agent', 'Get an agent prompt, request code and a live API check', 'code'],
        ['Research', '/analytics', 'Executed flow, pricing benchmarks, and volatility', 'research'],
        ['API reference', '/docs', 'Endpoints, CLI, and JSON previews', 'code'],
        ['Asset explorer', '/#act-explore', 'Inspect an underlying, its strikes, and expiries', 'overview'],
        ['Activity & expiries', '/#act-activity', 'Recent executions and upcoming settlement exposure', 'overview'],
        ['Wallet retention', '/traders#act-retention', 'Monthly cohorts, returning wallets, and repeat trading frequency', 'research'],
        ['Strike lab', '/analytics#act-surface', 'Compare historical yields by strike distance', 'research'],
        ['Volatility', '/analytics#act-volatility', 'Compare historical price volatility', 'research'],
        ['Premium benchmarks', '/analytics#act-yield', 'Gross premium per $10,000 written, by strategy, asset and tenor', 'research'],
    ];
    function initCommand() {
        const dialog = document.createElement('dialog');
        dialog.className = 'command-dialog';
        dialog.setAttribute('aria-label', 'Quick find: pages and metric definitions');
        dialog.innerHTML = '<div class="command-head"><span data-icon="search"></span><input type="search" aria-label="Search pages and metrics" placeholder="Find a page, an insight, a metric…" autocomplete="off"><button class="command-close" type="button" aria-label="Close quick find">Esc</button></div><div class="command-results"></div><div class="command-foot">Pages &amp; metric guide <span style="float:right">Tab to explore · Enter to open</span></div>';
        document.body.appendChild(dialog);
        const input = dialog.querySelector('input');
        const results = dialog.querySelector('.command-results');
        let returnFocus;
        function render() {
            const query = input.value.trim().toLowerCase();
            results.replaceChildren();
            const matches = destinations.filter(row => row.slice(0, 3).join(' ').toLowerCase().includes(query));
            if (matches.length) {
                const label = document.createElement('div'); label.className = 'command-category'; label.textContent = 'Go to'; results.appendChild(label);
            }
            matches.forEach(([name, href, description, icon]) => {
                const link = document.createElement('a'); link.className = 'command-result'; link.href = href;
                link.innerHTML = `<span data-icon="${icon}"></span><div><strong>${name}</strong><small>${description}</small></div><span aria-hidden="true">↗</span>`;
                link.addEventListener('click', () => dialog.close());
                results.appendChild(link);
            });
            const terms = Object.entries(definitions).filter(([term, text]) => `${term} ${text}`.toLowerCase().includes(query));
            if (terms.length) {
                const label = document.createElement('div'); label.className = 'command-category'; label.textContent = 'Metric guide'; results.appendChild(label);
                terms.forEach(([name, text]) => {
                    const item = document.createElement('article'); item.className = 'metric-definition';
                    const heading = document.createElement('h3'); heading.textContent = name;
                    const p = document.createElement('p'); p.textContent = text;
                    item.append(heading, p); results.appendChild(item);
                });
            }
            if (!matches.length && !terms.length) {
                const p = document.createElement('p'); p.className = 'empty-state'; p.textContent = 'No matches. Try “premium”, “volatility”, or “portfolio”.'; results.appendChild(p);
            }
            paintIcons(results);
        }
        function open(query = '') {
            if (dialog.open) return;
            returnFocus = document.activeElement; input.value = query; render(); dialog.showModal(); input.focus();
        }
        document.querySelectorAll('.command-trigger').forEach(button => button.addEventListener('click', () => open()));
        document.querySelectorAll('[data-glossary]').forEach(button => button.addEventListener('click', () => open(button.dataset.glossary)));
        input.addEventListener('input', render);
        input.addEventListener('keydown', e => {
            if (e.key === 'ArrowDown') { e.preventDefault(); results.querySelector('a')?.focus(); }
            if (e.key === 'Enter' && results.querySelector('a')) { e.preventDefault(); results.querySelector('a').click(); }
        });
        dialog.querySelector('.command-close').addEventListener('click', () => dialog.close());
        dialog.addEventListener('click', e => { if (e.target === dialog) { const r = dialog.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close(); } });
        dialog.addEventListener('close', () => returnFocus?.focus());
        document.addEventListener('keydown', e => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); dialog.open ? dialog.close() : open(); } });
        render(); paintIcons(dialog);
    }
    // Keep large data tables scrollable within their card, rather than the page.
    function enhanceContent() {
        document.querySelectorAll('.data-table').forEach(table => {
            if (table.closest('.table-scroll, .modal-table-wrapper')) return;
            const wrapper = document.createElement('div'); wrapper.className = 'table-scroll'; wrapper.tabIndex = 0;
            wrapper.setAttribute('role', 'region'); wrapper.setAttribute('aria-label', `${table.closest('section')?.querySelector('h2')?.textContent || 'Data'} table; scroll horizontally for more columns`);
            table.before(wrapper); wrapper.appendChild(table);
        });
        document.querySelectorAll('.tabs .tab-button').forEach(button => button.setAttribute('aria-pressed', String(button.classList.contains('active'))));
        document.querySelectorAll('th[data-sort-key]').forEach(header => {
            header.tabIndex = 0; header.setAttribute('aria-sort', header.classList.contains('sorted-asc') ? 'ascending' : header.classList.contains('sorted-desc') ? 'descending' : 'none');
            if (!header.dataset.keyboardReady) { header.dataset.keyboardReady = 'true'; header.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); header.click(); } }); }
        });
    }
    function initSectionNavigation() {
        const links = [...document.querySelectorAll('.page-jump-list a, .act-nav a[data-act], .td-local-nav a')];
        const sections = [...new Set(links.map(link => document.getElementById(link.hash.slice(1))).filter(Boolean))];
        if (!sections.length) return;
        let current = '', scheduled = false;
        function update() {
            scheduled = false;
            const line = Math.max(150, window.innerHeight * .22);
            const visible = sections.filter(section => section.getClientRects().length);
            if (!visible.length) return;
            let active = visible[0];
            for (const section of visible) {
                if (section.getBoundingClientRect().top <= line) active = section;
            }
            if (window.scrollY > 0 && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2) {
                active = visible[visible.length - 1];
            }
            if (current === active.id) return;
            current = active.id;
            for (const link of links) {
                const selected = link.hash === '#' + current;
                if (selected) link.setAttribute('aria-current', 'location');
                else link.removeAttribute('aria-current');
                if (link.dataset.act) link.classList.toggle('active', selected);
            }
        }
        function schedule() {
            if (!scheduled) {
                scheduled = true;
                requestAnimationFrame(update);
            }
        }
        window.addEventListener('scroll', schedule, {passive: true});
        window.addEventListener('resize', schedule);
        if (typeof ResizeObserver !== 'undefined') new ResizeObserver(schedule).observe(document.querySelector('main'));
        update();
    }
    function initExport() {
        document.querySelectorAll('[data-export-table]').forEach(button => button.addEventListener('click', () => {
            const table = document.getElementById(button.dataset.exportTable);
            if (!table?.tBodies[0]?.rows.length) return;
            const rows = Array.from(table.rows).map(row => Array.from(row.cells).map(cell => {
                let text = cell.innerText.trim().replace(/\s+/g, ' ');
                if (/^[=+@-]/.test(text)) text = `'${text}`;
                return `"${text.replace(/"/g, '""')}"`;
            }).join(','));
            const url = URL.createObjectURL(new Blob(['\ufeff' + rows.join('\r\n')], {type: 'text/csv;charset=utf-8'}));
            const a = document.createElement('a'); a.href = url; a.download = `rysk-${table.id}-${new Date().toISOString().slice(0,10)}.csv`; a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        }));
    }
    // Contain keyboard focus in existing modal panels, including dynamically added ones.
    let modalFocus = null, previousFocus = null;
    function trackModal() {
        const candidates = Array.from(document.querySelectorAll('.account-entry-modal, .sidepanel.is-open, .modal-overlay'));
        const current = candidates.filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden').pop() || null;
        if (current === modalFocus) return;
        if (current) {
            if (!modalFocus) previousFocus = document.activeElement;
            current.setAttribute('role', 'dialog'); current.setAttribute('aria-modal', 'true');
            if (!current.contains(document.activeElement)) current.querySelector('button, input, textarea, select, a[href]')?.focus({preventScroll:true});
        } else if (modalFocus && previousFocus?.isConnected) previousFocus.focus({preventScroll:true});
        modalFocus = current;
    }
    document.addEventListener('keydown', e => {
        if (!modalFocus || document.querySelector('.command-dialog[open]') || e.key !== 'Tab') return;
        const items = Array.from(modalFocus.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),textarea,select,[tabindex="0"]')).filter(el => el.getClientRects().length);
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && (document.activeElement === first || !modalFocus.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && (document.activeElement === last || !modalFocus.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
    });
    document.addEventListener('DOMContentLoaded', () => {
        paintIcons(); initCommand(); initExport(); initSectionNavigation(); enhanceContent(); trackModal();
        document.querySelectorAll('.carousel-arrow').forEach(button => button.setAttribute('aria-label', button.classList.contains('left') ? 'Scroll to earlier items' : 'Scroll to later items'));
        let scheduled = false;
        new MutationObserver(() => {
            if (scheduled) return; scheduled = true;
            requestAnimationFrame(() => { scheduled = false; enhanceContent(); trackModal(); });
        }).observe(document.querySelector('.app-shell'), {childList: true, subtree: true});
        // Style changes control the legacy wallet entry and sidepanels.
        document.querySelectorAll('.account-entry-modal,.modal-overlay,.sidepanel').forEach(el => new MutationObserver(trackModal).observe(el, {attributes:true,attributeFilter:['style','class']}));
        document.addEventListener('click', () => requestAnimationFrame(enhanceContent));
    });
})();
