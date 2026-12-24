(() => {
    const catalog = JSON.parse(document.getElementById('agent-catalog').textContent);
    const byId = new Map(catalog.requests.map(spec => [spec.id, spec]));
    const el = id => document.getElementById(id);
    const chooser = el('agent-operation');
    const form = el('docs-endpoints');
    const fields = el('agent-fields');
    const snippet = el('agent-snippet');
    const copy = el('agent-copy');
    const test = el('agent-test');
    const output = el('agent-output');
    const status = el('agent-response-status');
    const jsonLink = el('agent-open');
    const expand = el('agent-expand');
    const query = new URLSearchParams(location.search);
    const base = location.origin;
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
    const methods = {
        prompt: ['Paste into your agent', loopback ? 'This preview uses localhost. Run the prompt in an agent on this computer.' : 'Use an agent that can fetch URLs or run HTTP requests.', 'Copy prompt'],
        curl: ['Run in your terminal', 'This command uses cURL and returns the API’s JSON response.', 'Copy command'],
        python: ['Run with Python 3', 'This example uses the Python standard library.', 'Copy Python'],
    };
    const labels = {
        '1': 'Ethereum', '999': 'HyperEVM', '0': 'All recorded history', notional: 'Traded notional',
        premium: 'Gross premium', open_notional: 'Open notional', trade_count: 'Executions',
        cc: 'Covered calls', csp: 'Cash-secured puts', assigned: 'Assigned', returned: 'Returned',
    };
    const optionalNames = {chain_id: 'All networks', strategy: 'Both strategies', outcome: 'All outcomes'};
    const stored = new Map();
    let mode = 'prompt';
    let activeRequest;
    const legacyProfile = query.get('task') === 'trader' && !query.has('wallet') && query.has('trader_id');
    let selected = byId.get(legacyProfile ? 'alias' : query.get('task')) || byId.get('regime');
    let url = null;
    let responseText = '';

    function option(value, label) {
        return new Option(label, String(value));
    }

    function makeField(param, initial) {
        const schema = param.schema;
        const label = document.createElement('label');
        label.className = 'agent-field';
        label.textContent = param.name === 'days' && selected.id !== 'positioning_changes'
            ? 'Activity window' : param.description;
        let input;
        if (schema.enum || schema.type === 'boolean' || (param.name === 'days' && schema.maximum != null)) {
            input = document.createElement('select');
            if (optionalNames[param.name]) input.add(option('', optionalNames[param.name]));
            const choices = schema.enum || (schema.type === 'boolean' ? [false, true] : [0, 7, 30, 90, 365]);
            if (!schema.enum && initial && /^\d+$/.test(initial) && Number(initial) <= schema.maximum
                    && !choices.includes(Number(initial))) choices.push(Number(initial));
            choices.forEach(value => {
                const name = param.name === 'days' ? (Number(value) ? value + ' days' : labels['0']) : labels[value];
                input.add(option(value, name || String(value)));
            });
            if (Array.from(input.options).some(item => item.value === initial)) input.value = initial;
        } else {
            input = document.createElement('input');
            input.type = schema.format === 'date' ? 'date' : ['integer', 'number'].includes(schema.type) ? 'number' : 'text';
            input.value = initial;
            input.autocomplete = 'off';
            input.spellcheck = false;
            if (input.type === 'number') input.step = schema.type === 'integer' ? '1' : 'any';
            if (schema.minimum != null) input.min = schema.minimum;
            if (schema.maximum != null) input.max = schema.maximum;
            if (schema.pattern) input.pattern = schema.pattern;
            if (schema.maxLength != null) input.maxLength = schema.maxLength;
            if (['address', 'wallet'].includes(param.name)) input.placeholder = '0x…';
            if (param.name === 'symbol' && !param.required) input.placeholder = selected.id === 'positioning_changes' ? 'Largest mover' : 'All assets';
            if (param.name === 'trader_id') input.placeholder = '64-character trader ID';
        }
        if (param.required || ['symbol', 'from_ts', 'to_ts', 'q'].includes(param.name)) label.classList.add('wide');
        input.name = param.name;
        input.required = param.required;
        label.append(input);
        return label;
    }

    function renderFields(initialQuery) {
        const fragment = document.createDocumentFragment();
        const more = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = 'More filters';
        more.append(summary);
        selected.parameters.forEach(param => {
            const defaultValue = param.example ?? param.schema.default ?? (param.name === 'address' ? catalog.sampleAddress : '');
            const supplied = initialQuery?.get(param.name) ?? stored.get(selected.id + ':' + param.name);
            const raw = String(supplied ?? defaultValue);
            const chainIds = {ethereum: '1', hyperevm: '999', all: ''};
            const value = param.name === 'chain_id' && Object.hasOwn(chainIds, raw) ? chainIds[raw] : raw;
            const field = makeField(param, value);
            const secondary = ['page', 'from_ts', 'to_ts', 'as_of', 'strike', 'q'].includes(param.name);
            (secondary ? more : fragment).append(field);
            if (secondary && supplied) more.open = true;
        });
        if (more.children.length > 1) fragment.append(more);
        fields.replaceChildren(fragment);
        update();
    }

    function getRequest() {
        let path = selected.path;
        const params = new URLSearchParams();
        for (const param of selected.parameters) {
            const input = form.elements.namedItem(param.name);
            const value = input.value.trim();
            if (!input.validity.valid || (param.required && !value)) {
                input.setAttribute('aria-invalid', 'true');
                const message = ['address', 'wallet'].includes(param.name) ? 'Enter a public wallet address with 0x and 40 hex characters.' :
                    param.name === 'trader_id' ? 'Enter the full trader ID from a leaderboard response.' :
                    'Enter a valid value for ' + param.description.toLowerCase() + '.';
                return {error: message};
            }
            if (!value) continue;
            if (param.in === 'path') path = path.replace('{' + param.name + '}', encodeURIComponent(value));
            else params.set(param.name, value);
        }
        if (params.has('from_ts') && params.has('to_ts') && Number(params.get('from_ts')) >= Number(params.get('to_ts'))) {
            return {error: 'Choose an end time after the start time.'};
        }
        return {url: new URL(path + (params.size ? '?' + params : ''), base)};
    }

    function showSnippet() {
        const [title, hint, action] = methods[mode];
        el('agent-method-heading').textContent = title;
        el('agent-method-hint').textContent = hint;
        copy.textContent = action;
        el('agent-copy-status').textContent = '';
        document.querySelectorAll('[data-mode]').forEach(button => {
            button.setAttribute('aria-pressed', String(mode === button.dataset.mode));
        });
        if (!url) {
            snippet.textContent = 'Complete the request fields to generate your ' + (mode === 'prompt' ? 'prompt.' : 'code.');
            return;
        }
        if (mode === 'curl') {
            snippet.textContent = "curl --fail --silent --show-error --max-time 30 \\\n  '" + url.href + "'";
        } else if (mode === 'python') {
            snippet.textContent = 'import json\nfrom urllib.request import urlopen\n\nurl = ' + JSON.stringify(url.href) +
                '\nwith urlopen(url, timeout=30) as response:\n    data = json.load(response)\nprint(json.dumps(data, indent=2))';
        } else {
            let context = '';
            if (['traders', 'trader', 'alias'].includes(selected.id)) {
                const lens = query.get('lens');
                const asset = query.get('asset') || '';
                if (['activity', 'open'].includes(lens)) context += ' Focus on positioning.' + lens + '.';
                if (/^[A-Za-z0-9_.-]{1,24}$/.test(asset)) {
                    context += ' Highlight the ' + asset + ' asset breakdown where reported.';
                }
            }
            snippet.textContent = 'Read ' + base + '/agents.md, then fetch this JSON:\n' + url.href + '\n\n' +
                selected.question + context + ' Cite the data URL and identify any missing or stale observations.';
        }
    }

    function displayResponse(expanded) {
        const limit = 24000;
        const shortened = !expanded && responseText.length > limit;
        output.textContent = shortened ? responseText.slice(0, limit) + '\n… Preview shortened.' : responseText;
        output.classList.toggle('expanded', expanded);
        output.hidden = !responseText;
        expand.hidden = !responseText || (!expanded && !shortened && output.scrollHeight <= output.clientHeight);
        expand.setAttribute('aria-expanded', String(expanded));
        expand.textContent = expanded ? 'Collapse preview' : 'Expand preview';
    }

    function update() {
        activeRequest?.abort();
        activeRequest = null;
        fields.querySelectorAll('[aria-invalid]').forEach(input => input.removeAttribute('aria-invalid'));
        const next = getRequest();
        url = next.url || null;
        const error = next.error || '';
        el('agent-validation').textContent = error;
        copy.disabled = !url;
        test.disabled = !url;
        test.textContent = 'Test request';
        el('agent-path').textContent = url ? url.pathname + url.search : selected.path;
        jsonLink.hidden = !url;
        if (url) jsonLink.href = url.href;
        else jsonLink.removeAttribute('href');
        responseText = '';
        displayResponse(false);
        status.textContent = error || 'Test the request to see its HTTP status and JSON response.';
        delete status.dataset.error;
        showSnippet();
    }

    async function testRequest() {
        if (!url) return;
        const controller = new AbortController();
        activeRequest?.abort();
        activeRequest = controller;
        const timeout = setTimeout(() => controller.abort(), 30000);
        test.disabled = true;
        test.textContent = 'Testing…';
        responseText = '';
        displayResponse(false);
        status.textContent = 'Requesting JSON…';
        delete status.dataset.error;
        el('docs-output').scrollIntoView({block: 'nearest'});
        try {
            const response = await fetch(url, {headers: {Accept: 'application/json'}, signal: controller.signal});
            const raw = await response.text();
            if (activeRequest !== controller) return;
            let data;
            try { data = JSON.parse(raw); } catch (_) { /* handled below */ }
            const valid = response.ok && data?.success === true;
            const message = valid ? 'JSON received.' : data?.error || 'The endpoint did not return a successful JSON response.';
            status.dataset.error = String(!valid);
            status.textContent = 'HTTP ' + response.status + ' · ' + message;
            responseText = data == null ? raw : JSON.stringify(data, null, 2);
            displayResponse(false);
        } catch (_) {
            if (activeRequest !== controller) return;
            status.dataset.error = 'true';
            status.textContent = controller.signal.aborted ? 'Request timed out. Try again or open the JSON URL.' :
                'The request could not reach the API. Try again or open the JSON URL.';
        } finally {
            clearTimeout(timeout);
            if (activeRequest === controller) {
                test.disabled = false;
                test.textContent = 'Test again';
                activeRequest = null;
            }
        }
    }

    chooser.value = selected.id;
    chooser.addEventListener('change', () => {
        for (const [name, value] of new FormData(form)) {
            if (name !== 'task') stored.set(selected.id + ':' + name, value);
        }
        selected = byId.get(chooser.value);
        renderFields();
    });
    fields.addEventListener('input', update);
    form.addEventListener('submit', event => { event.preventDefault(); if (url) testRequest(); });
    document.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', () => {
        mode = button.dataset.mode;
        showSnippet();
    }));
    copy.addEventListener('click', async () => {
        if (!url) return;
        const content = snippet.textContent;
        try {
            await navigator.clipboard.writeText(content);
            if (snippet.textContent === content) el('agent-copy-status').textContent = 'Copied.';
        } catch (_) {
            const range = document.createRange();
            range.selectNodeContents(snippet);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            snippet.focus();
            el('agent-copy-status').textContent = 'Text selected. Use your copy shortcut.';
        }
    });
    expand.addEventListener('click', () => displayResponse(expand.getAttribute('aria-expanded') !== 'true'));
    test.addEventListener('click', testRequest);
    renderFields(query);
})();
