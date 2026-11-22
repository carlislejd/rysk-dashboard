// Public wallet profiles and existing alias-based history share a scoped execution tape.
const TRADER_PAGE_SIZE = 50;
const MAX_UNIX_TS = 253402300799;
const traderId = decodeURIComponent(
  window.location.pathname.split("/").pop() || "",
);
const publicTrader = /^0x[0-9a-f]{40}$/i.test(traderId);
const traderParams = new URLSearchParams(window.location.search);
let traderDays = Number(traderParams.get("days") ?? 0),
  traderChain = traderParams.get("chain_id") || "all",
  traderPage = Number(traderParams.get("page") ?? 1);
let traderSymbol = traderParams.get("symbol") || "",
  traderFrom = traderParams.get("from_ts") || "",
  traderTo = traderParams.get("to_ts") || "",
  traderRequestId = 0,
  traderVisuals = null,
  traderMetric = "notional",
  profileLens = traderParams.get("lens") === "open" ? "open" : "activity",
  profilePosition = null;
const escapeTraderHtml = (value) =>
  String(value ?? "").replace(
    /[&<>'"]/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        "'": "&#039;",
        '"': "&quot;",
      })[c],
  );
const safeDate = (timestamp) => {
  if (timestamp === "" || timestamp === null || timestamp === undefined) return null;
  const numeric = Number(timestamp);
  if (!Number.isInteger(numeric) || numeric < 0 || numeric > MAX_UNIX_TS)
    return null;
  const date = new Date(numeric * 1000);
  return Number.isFinite(date.getTime()) ? date : null;
};
const traderDate = (timestamp, withTime = false) => {
  const date = safeDate(timestamp);
  return date
    ? date.toLocaleDateString(
        "en-US",
        withTime
          ? {
              month: "short",
              day: "numeric",
              year: "numeric",
              hour: "2-digit",
              minute: "2-digit",
              timeZone: "UTC",
            }
          : { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" },
      )
    : "—";
};
const traderWindowLabel = () =>
  traderDays === 0
    ? "all recorded history"
    : traderDays === 365
      ? "trailing year"
      : `trailing ${traderDays} days`;
const dateToTs = (value) => {
  if (!value) return "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ts = Math.floor(new Date(`${value}T00:00:00Z`).getTime() / 1000);
  return Number.isInteger(ts) && ts >= 0 && ts <= MAX_UNIX_TS ? ts : null;
};
const tsToDate = (value) => {
  const date = safeDate(value);
  try {
    return date ? date.toISOString().slice(0, 10) : "";
  } catch (_) {
    return "";
  }
};
const normaliseTimestamp = (value) => {
  if (!/^\d+$/.test(String(value || ""))) return "";
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric <= MAX_UNIX_TS
    ? String(numeric)
    : "";
};
function traderApiUrl() {
  const p = new URLSearchParams({
    days: traderDays,
    page: traderPage,
    limit: TRADER_PAGE_SIZE,
  });
  if (traderChain !== "all") p.set("chain_id", traderChain);
  if (traderSymbol) p.set("symbol", traderSymbol);
  if (traderFrom) p.set("from_ts", traderFrom);
  if (traderTo) p.set("to_ts", traderTo);
  const api = publicTrader ? "/api/traders/" : "/api/analytics/traders/";
  return api + encodeURIComponent(traderId) + "?" + p;
}
function syncTraderUrl() {
  const p = new URLSearchParams({ days: traderDays });
  if (traderChain !== "all") p.set("chain_id", traderChain);
  if (traderSymbol) p.set("symbol", traderSymbol);
  if (traderFrom) p.set("from_ts", traderFrom);
  if (traderTo) p.set("to_ts", traderTo);
  if (traderPage > 1) p.set("page", traderPage);
  p.set("lens", profileLens);
  const board = new URLSearchParams({days: traderDays});
  if (traderChain !== "all") board.set("chain_id", traderChain);
  const agent = new URLSearchParams(p);
  agent.set("limit", TRADER_PAGE_SIZE);
  agent.set("task", "trader");
  agent.set(publicTrader ? "wallet" : "trader_id", traderId);
  agent.set("lens", profileLens);
  if (traderSymbol) agent.set("asset", traderSymbol);
  const agentUrl = "/docs?" + agent + "#connect-agent";
  document.querySelectorAll("#profile-agent-link, .sidebar-agent").forEach(link => { link.href = agentUrl; });
  board.set("lens", profileLens);
  for (const key of ["sort", "q", "rank_page", "board_asset", "group", "market_asset", "market_view"]) {
    if (!traderParams.get(key)) continue;
    const boardKey = {rank_page: "page", board_asset: "asset"}[key] || key;
    board.set(boardKey, traderParams.get(key));
    p.set(key, traderParams.get(key));
  }
  const fromChanges = traderParams.get("board_lens") === "change";
  if (fromChanges) {
    const originalDays = traderParams.get("board_days") || traderParams.get("days") || "30";
    const originalChain = traderParams.get("board_chain") || traderParams.get("chain_id") || "all";
    const boardDays = ["0", "30", "90", "365"].includes(originalDays) ? originalDays : "30";
    const boardChain = ["1", "999", "ethereum", "hyperevm"].includes(originalChain) ? originalChain : "all";
    board.set("days", boardDays);
    if (boardChain === "all") board.delete("chain_id");
    else board.set("chain_id", boardChain);
    p.set("board_days", boardDays);
    p.set("board_chain", boardChain);
    board.set("lens", "change");
    p.set("board_lens", "change");
    const lookback = traderParams.get("change_days") === "30" ? "30" : "7";
    board.set("change_days", lookback);
    p.set("change_days", lookback);
    const page = traderParams.get("change_page");
    if (/^[1-9]\d{0,5}$/.test(page || "")) {
      board.set("change_page", page);
      p.set("change_page", page);
      const cutoff = normaliseTimestamp(traderParams.get("change_as_of"));
      if (cutoff) {
        board.set("change_as_of", cutoff);
        p.set("change_as_of", cutoff);
      }
    }
  }
  const back = document.getElementById("trader-back");
  back.href = "/traders?" + board + (fromChanges ? "#positioning" : "#leaderboard");
  back.textContent = fromChanges ? "Position changes" : "Trader leaderboard";
  window.history.replaceState({}, "", window.location.pathname + "?" + p + window.location.hash);
}
function setTraderFilters() {
  for (const [id, key, selected] of [
    ["trader-range-tabs", "days", String(traderDays)],
    ["trader-chain-tabs", "chain", traderChain],
  ]) {
    document.getElementById(id).querySelectorAll("button").forEach(button => {
      const active = button.dataset[key] === selected;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }
  document.getElementById("trader-symbol-filter").value = traderSymbol;
  document.getElementById("trader-from-filter").value = tsToDate(traderFrom);
  document.getElementById("trader-to-filter").value = tsToDate(traderTo);
  const active = Boolean(traderSymbol || traderFrom || traderTo);
  document.getElementById("trader-clear-filters").hidden = !active;
  document.getElementById("trader-selection-chips").innerHTML = active
    ? [
        traderSymbol &&
          `<button class="selection-chip" type="button" data-clear="symbol">${escapeTraderHtml(traderSymbol)} ×</button>`,
        traderFrom &&
          `<button class="selection-chip" type="button" data-clear="from">From ${traderDate(traderFrom)} ×</button>`,
        traderTo &&
          `<button class="selection-chip" type="button" data-clear="to">Before ${traderDate(traderTo)} ×</button>`,
      ]
        .filter(Boolean)
        .join("")
    : "";
}
function renderTraderTotals(data) {
  const t = data.totals || {};
  const identity = data.identity || {};
  if (publicTrader) {
    const addressBar = document.getElementById("trader-address");
    const verified = identity.wallet?.toLowerCase() === traderId.toLowerCase();
    addressBar.hidden = !verified;
    if (verified) {
      const [primary, alternate] = walletExplorers(identity.wallet, identity.chain_ids, traderChain);
      const link = document.getElementById("profile-wallet");
      link.textContent = identity.wallet;
      if (primary) {
        link.href = primary.href;
        link.title = "Open address on " + primary.name;
      } else {
        link.removeAttribute("href");
        link.removeAttribute("title");
      }
      document.getElementById("profile-wallet-label").textContent = primary
        ? "Verified seller · " + primary.name : "Verified seller";
      const altLink = document.getElementById("profile-alt-explorer");
      altLink.hidden = !alternate;
      if (alternate) {
        altLink.href = alternate.href;
        altLink.textContent = "Also on " + alternate.name;
      }
    }
    document.title = traderId + " · Rysk Traders";
  } else {
    document.getElementById("trader-title").textContent = identity.alias || "Trader profile";
    document.title = document.getElementById("trader-title").textContent + " · Rysk Traders";
  }
  document.getElementById("trader-history-count").textContent =
    formatNumber(t.trade_count || 0, 0) + (t.trade_count === 1 ? " execution" : " executions")
    + " · " + compactCurrency(t.premium, 1) + " gross premium";
  document.getElementById("trader-notional").textContent = formatCurrency(
    t.notional,
    0,
  );
  document.getElementById("trader-premium").textContent = formatCurrency(
    t.premium,
  );
  document.getElementById("trader-apr").textContent = formatPercentage(
    t.weighted_apr,
    1,
  );
  document.getElementById("trader-trades").textContent = formatNumber(
    t.trade_count || 0,
    0,
  );
}
function renderTraderTrades(data) {
  const body = document.getElementById("trader-trades-body"),
    trades = data.trades || [];
  body.innerHTML = !trades.length
    ? '<tr><td colspan="11" class="trader-empty">No recorded executions match these filters.</td></tr>'
    : trades
        .map((t) => {
          const outcome =
            t.outcome === "Assigned"
              ? '<span class="trader-outcome trader-assigned">Assigned</span>'
              : t.outcome === "Returned"
                ? '<span class="trader-outcome trader-returned">Returned</span>'
                : t.outcome
                  ? escapeTraderHtml(t.outcome)
                  : "—";
          const chain =
            t.chain_name ||
            (Number(t.chain_id) === 1
              ? "Ethereum"
              : Number(t.chain_id) === 999
                ? "HyperEVM"
                : "Unknown");
          const explorer = traderExplorers.find(item => item.id === t.chain_id);
          const date = traderDate(t.created_at, true);
          const receipt = publicTrader && explorer && /^0x[0-9a-f]{64}$/i.test(t.tx_hash || "")
            ? '<a href="' + explorer.origin + '/tx/' + t.tx_hash + '" target="_blank" rel="noopener noreferrer" title="View transaction on ' + escapeTraderHtml(chain) + '">' + date + '</a>'
            : date;
          return `<tr><td>${receipt}</td><td><span class="chain-badge ${escapeTraderHtml(t.chain_slug || "")}">${escapeTraderHtml(chain)}</span></td><td>${escapeTraderHtml(t.symbol || "—")}</td><td>${escapeTraderHtml(t.type || "—")}</td><td>${formatStrike(t.strike)}</td><td>${formatNumber(t.quantity, 4)}</td><td>${formatCurrency(t.premium)}</td><td>${formatCurrency(t.notional, 0)}</td><td>${formatPercentage(t.apr, 1)}</td><td>${traderDate(t.expiry)}</td><td>${outcome}</td></tr>`;
        })
        .join("");
  const p = data.pagination || {},
    page = Number(p.page) || 1,
    pages = Math.max(1, Number(p.pages) || 1);
  document.getElementById("trader-pagination").innerHTML =
    `<button class="pager-btn" type="button" data-trader-page="${page - 1}" ${page <= 1 ? "disabled" : ""}>Prev</button><span class="pager-info">Page ${page} of ${pages}</span><button class="pager-btn" type="button" data-trader-page="${page + 1}" ${page >= pages ? "disabled" : ""}>Next</button>`;
}
function renderTraderVisuals(visuals) {
  traderVisuals = visuals || {timeline: [], assets: []};
  const select = document.getElementById("trader-symbol-filter");
  select.innerHTML = '<option value="">All assets</option>' + traderVisuals.assets.map(asset =>
    '<option value="' + escapeTraderHtml(asset.symbol) + '">' + escapeTraderHtml(asset.symbol) + '</option>'
  ).join("");
  select.value = traderSymbol;
  const metric = traderMetric === "premium" ? "gross premium" : "traded notional";
  const intervals = {day: "Daily", week: "Weekly", month: "Monthly"};
  document.getElementById("profile-time-title").textContent = (intervals[traderVisuals.bucket] || "Recorded") + " " + metric;
  document.getElementById("profile-assets-title").textContent = "Share of " + metric;
  renderProfileTimeline(traderVisuals.timeline);
  renderProfileAssets(traderVisuals.assets);
}
function renderProfileTimeline(timeline) {
  const chart = document.getElementById("trader-timeline-chart");
  const peak = Math.max(0, ...timeline.map(point => point[traderMetric]));
  if (!peak) {
    chart.textContent = timeline.length ? "No recorded amount for this measure." : "No executions in this window.";
    return;
  }
  const selected = timeline.findIndex(point => String(point.start) === traderFrom && String(point.end) === traderTo);
  const peakIndex = timeline.findIndex(point => point[traderMetric] === peak);
  const focusIndex = selected < 0 ? peakIndex : selected;
  const pointLabel = point => traderDate(point.start) + " · " + formatCurrency(point[traderMetric], 0);
  const bars = timeline.map((point, i) => {
    const label = pointLabel(point);
    const height = Math.max(0, Math.min(100, point[traderMetric] / peak * 100));
    return '<button type="button" tabindex="' + (i === focusIndex ? 0 : -1) + '" data-bucket-start="' + point.start +
      '" data-bucket-end="' + point.end + '" aria-pressed="' + (i === selected) + '" title="' + label +
      '" aria-label="Inspect period starting ' + label + '"><i style="height:' + height + '%"></i></button>';
  }).join("");
  const first = traderDate(timeline[0].start);
  const last = timeline.length > 1 ? traderDate(timeline[timeline.length - 1].start) : "";
  chart.innerHTML = '<div class="profile-chart-plot"><div class="profile-chart-scale" aria-hidden="true"><span>' +
    compactCurrency(peak, 1) + '</span><span>' + compactCurrency(peak / 2, 1) + '</span><span>$0</span></div>' +
    '<div class="profile-time-bars" role="group" aria-label="Activity by UTC period. Use the arrow keys to inspect periods.">' + bars +
    '</div></div><div class="profile-time-axis"><span>' + first + '</span><span>' + last + '</span></div>' +
    '<p class="profile-chart-readout">' + (selected < 0 ? "Peak period" : "Selected period") +
    ' · ' + pointLabel(timeline[focusIndex]) + '</p>';
}
function renderProfileAssets(assets) {
  const chart = document.getElementById("trader-assets-chart");
  const ordered = [...assets].filter(asset => asset[traderMetric] > 0).sort((a, b) => b[traderMetric] - a[traderMetric]);
  const total = ordered.reduce((sum, asset) => sum + asset[traderMetric], 0);
  if (!total) {
    chart.textContent = "No asset share available for this measure.";
    return;
  }
  // Keep the selected asset visible when a date/asset link targets a smaller position.
  const featured = ordered.slice(0, 5);
  const selection = ordered.find(asset => asset.symbol === traderSymbol);
  if (selection && !featured.includes(selection)) featured[featured.length - 1] = selection;
  const row = (symbol, value, selectable) => {
    const share = 100 * value / total;
    const tag = selectable ? "button" : "div";
    const attr = selectable ? ' type="button" data-chart-asset="' + escapeTraderHtml(symbol) +
      '" aria-pressed="' + (symbol === traderSymbol) + '"' : '';
    return '<' + tag + attr + ' class="profile-asset-row"><span>' + escapeTraderHtml(symbol) +
      '</span><i aria-hidden="true"><b style="width:' + share + '%"></b></i><strong>' +
      formatPercentage(share, 1) + '</strong></' + tag + '>';
  };
  const other = ordered.filter(asset => !featured.includes(asset));
  const remainder = other.reduce((sum, asset) => sum + asset[traderMetric], 0);
  chart.innerHTML = featured.map(asset => row(asset.symbol, asset[traderMetric], true)).join("") +
    (other.length ? row("Other (" + other.length + ")", remainder, false) : "");
}
function callShare(mix) {
  if (!mix || !Number.isFinite(mix.call_notional) || !Number.isFinite(mix.notional) || mix.notional <= 0) return null;
  return Math.max(0, Math.min(100, 100 * mix.call_notional / mix.notional));
}
function mixHeadline(group, peers, open) {
  const trader = callShare(group), market = callShare(peers);
  if (trader == null) {
    if (group?.trade_count > 0) return "No measured strike notional.";
    return open ? "No recorded open positions." : "No verified sales in this window.";
  }
  if (market == null) return "Calls account for " + formatPercentage(trader, 1) + " of this seller’s notional.";
  const gap = trader - market;
  if (Math.abs(gap) < 0.1) return "The call share is within 0.1 points of the benchmark.";
  return (gap > 0 ? "Call" : "Put") + " share is " + Math.abs(gap).toFixed(1) + " points above the benchmark.";
}
function renderProfilePosition() {
  document.querySelectorAll("[data-profile-lens]").forEach(button => {
    const active = button.dataset.profileLens === profileLens;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  if (!profilePosition) return;
  const open = profileLens === "open";
  const basis = open ? "Unexpired, unsettled options across all entry dates." : "Executed strike notional over " + traderWindowLabel() + ".";
  const observed = safeDate(profilePosition.source_through) ? " Latest recorded protocol execution " + traderDate(profilePosition.source_through) + " UTC." : "";
  document.getElementById("profile-mix-basis").textContent = basis + " The benchmark includes all verified sellers on the selected network." + observed;
  const group = profilePosition[profileLens];
  const peers = profilePosition.benchmark?.[profileLens];
  document.getElementById("profile-mix-insight").textContent = mixHeadline(group, peers, open);
  const largest = group?.assets?.[0];
  document.getElementById("profile-open-assets").textContent = largest?.notional > 0 && group.notional > 0
    ? largest.symbol + " accounts for " + formatPercentage(100 * largest.notional / group.notional, 1) +
      " of this seller’s " + (open ? "open" : "executed") + " notional."
    : "";
  const row = (label, mix) => {
    const call = callShare(mix);
    const summary = call == null ? "No measured share" : formatPercentage(call, 1) + " calls";
    return '<div class="td-profile-row"><span>' + label +
      (mix ? '<span class="td-profile-notional">' + compactCurrency(mix.notional, 1) + '</span>' : '') + '</span>' +
      '<span class="td-compare-bar" aria-hidden="true">' + (call == null ? '' :
        '<i class="td-bar-call" style="width:' + call + '%"></i><i class="td-bar-put" style="width:' + (100 - call) + '%"></i>') +
      '</span><span>' + summary + '</span></div>';
  };
  const legend = '<p class="td-profile-legend"><span><i class="td-key call"></i> Calls</span><span><i class="td-key put"></i> Puts</span></p>';
  document.getElementById("profile-mix-rows").innerHTML = legend + row("This seller", group) + row("All sellers", peers);
}
function clearTraderDisplay(message) {
  ["trader-notional", "trader-premium", "trader-apr", "trader-trades"].forEach(
    (id) => (document.getElementById(id).textContent = "—"),
  );
  document.getElementById("trader-trades-body").innerHTML =
    `<tr><td colspan="11" class="trader-empty">${escapeTraderHtml(message)}</td></tr>`;
  document.getElementById("trader-pagination").innerHTML = "";
  traderVisuals = null;
  profilePosition = null;
  document.getElementById("profile-mix-rows").textContent = message;
  document.getElementById("profile-open-assets").textContent = "";
  const addressBar = document.getElementById("trader-address");
  if (addressBar) addressBar.hidden = true;
  for (const id of ["trader-timeline-chart", "trader-assets-chart", "profile-mix-insight"]) {
    document.getElementById(id).textContent = message;
  }
  document.getElementById("trader-history-count").textContent = "";
}
async function loadTraderHistory() {
  const id = ++traderRequestId,
    status = document.getElementById("trader-status"),
    loading = document.getElementById("trader-trades-loading"),
    content = document.getElementById("trader-trades-content");
  status.textContent = "Loading recorded history…";
  loading.textContent = "Loading recorded executions…";
  loading.hidden = false;
  content.hidden = true;
  try {
    const response = await fetch(traderApiUrl()),
      data = await response.json();
    if (id !== traderRequestId) return;
    if (!response.ok || !data.success)
      throw new Error(data.error || "Request failed");
    profilePosition = data.positioning;
    renderProfilePosition();
    renderTraderTotals(data);
    renderTraderTrades(data);
    renderTraderVisuals(data.visuals);
    status.textContent = `${traderWindowLabel()} · ${traderChain === "all" ? "all chains" : traderChain === "ethereum" ? "Ethereum" : "HyperEVM"}`;
    loading.hidden = true;
    content.hidden = false;
  } catch (error) {
    if (id !== traderRequestId) return;
    const message = error.message === "Trader not found"
      ? "No verified seller record was found for this trader."
      : "This trader record is unavailable.";
    status.textContent = message;
    clearTraderDisplay(message);
    loading.textContent = message;
    loading.hidden = false;
    content.hidden = true;
  }
}
function resetTraderLocalFilters() {
  traderSymbol = "";
  traderFrom = "";
  traderTo = "";
  traderPage = 1;
  setTraderFilters();
  syncTraderUrl();
  loadTraderHistory();
}
document.addEventListener("DOMContentLoaded", () => {
  document.getElementById("profile-lenses").addEventListener("click", (event) => {
    const lens = event.target.closest("[data-profile-lens]")?.dataset.profileLens;
    if (!lens) return;
    profileLens = lens;
    syncTraderUrl();
    renderProfilePosition();
  });
  const copy = document.getElementById("td-copy-wallet");
  if (copy) copy.addEventListener("click", async () => {
    const copyStatus = document.getElementById("td-copy-status");
    try {
      await navigator.clipboard.writeText(traderId);
      copy.textContent = "Copied";
      copyStatus.textContent = "Wallet address copied.";
    } catch (_) {
      const range = document.createRange();
      range.selectNodeContents(document.getElementById("profile-wallet"));
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      copyStatus.textContent = "Address selected. Use your device’s copy command.";
    }
  });
  for (const id of ["trader-timeline-chart", "trader-assets-chart"]) {
    document.getElementById(id).addEventListener("click", (event) => {
      const button = event.target.closest("[data-bucket-start], [data-chart-asset]");
      if (!button) return;
      if (button.dataset.chartAsset) {
        const symbol = button.dataset.chartAsset;
        traderSymbol = traderSymbol === symbol ? "" : symbol;
      } else {
        const repeat = traderFrom === button.dataset.bucketStart && traderTo === button.dataset.bucketEnd;
        traderFrom = repeat ? "" : button.dataset.bucketStart;
        traderTo = repeat ? "" : button.dataset.bucketEnd;
      }
      const details = document.getElementById("trader-executions");
      details.open = true;
      details.querySelector("summary").focus();
      traderPage = 1;
      syncTraderUrl();
      setTraderFilters();
      loadTraderHistory();
    });
  }
  const timeline = document.getElementById("trader-timeline-chart");
  function inspectBucket(event) {
    const button = event.target.closest("[data-bucket-start]");
    if (!button) return;
    timeline.querySelector(".profile-chart-readout").textContent = "Period · " + button.title;
  }
  timeline.addEventListener("focusin", inspectBucket);
  timeline.addEventListener("pointerover", inspectBucket);
  timeline.addEventListener("keydown", event => {
    const button = event.target.closest("[data-bucket-start]");
    if (!button || !["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
    const group = button.parentElement;
    const next = {ArrowRight: button.nextElementSibling, ArrowLeft: button.previousElementSibling,
      Home: group.firstElementChild, End: group.lastElementChild}[event.key];
    event.preventDefault();
    if (next) {
      button.tabIndex = -1;
      next.tabIndex = 0;
      next.focus();
    }
  });
  const details = document.getElementById("trader-executions");
  function openLinkedExecutions() {
    if (location.hash === "#trader-executions") details.open = true;
  }
  if (traderSymbol || traderFrom || traderTo || traderPage > 1) details.open = true;
  openLinkedExecutions();
  window.addEventListener("hashchange", openLinkedExecutions);
  if (![0, 30, 90, 365].includes(traderDays)) traderDays = 0;
  if (traderChain === "1") traderChain = "ethereum";
  if (traderChain === "999") traderChain = "hyperevm";
  if (!["all", "ethereum", "hyperevm"].includes(traderChain))
    traderChain = "all";
  if (!Number.isInteger(traderPage) || traderPage < 1) traderPage = 1;
  traderFrom = normaliseTimestamp(traderFrom);
  traderTo = normaliseTimestamp(traderTo);
  if (traderFrom && traderTo && Number(traderFrom) >= Number(traderTo)) {
    traderFrom = "";
    traderTo = "";
  }
  setTraderFilters();
  syncTraderUrl();
  loadTraderHistory();
  document
    .getElementById("trader-range-tabs")
    .addEventListener("click", (e) => {
      const b = e.target.closest("[data-days]");
      if (!b) return;
      traderDays = Number(b.dataset.days);
      resetTraderLocalFilters();
    });
  document
    .getElementById("trader-chain-tabs")
    .addEventListener("click", (e) => {
      const b = e.target.closest("[data-chain]");
      if (!b) return;
      traderChain = b.dataset.chain;
      resetTraderLocalFilters();
    });
  document
    .getElementById("trader-metric-tabs")
    .addEventListener("click", (e) => {
      const b = e.target.closest("[data-trader-metric]");
      if (!b) return;
      traderMetric = b.dataset.traderMetric;
      document
        .querySelectorAll("#trader-metric-tabs [data-trader-metric]")
        .forEach(item => {
          item.classList.toggle("active", item === b);
          item.setAttribute("aria-pressed", String(item === b));
        });
      renderTraderVisuals(traderVisuals);
    });
  document
    .getElementById("trader-symbol-filter")
    .addEventListener("change", (e) => {
      traderSymbol = e.target.value;
      traderPage = 1;
      setTraderFilters();
      syncTraderUrl();
      loadTraderHistory();
    });
  document.getElementById("trader-date-apply").addEventListener("click", () => {
    const fromInput = document.getElementById("trader-from-filter");
    const toInput = document.getElementById("trader-to-filter");
    const from = dateToTs(fromInput.value);
    const to = dateToTs(toInput.value);
    const invalid =
      (fromInput.value && from === null) ||
      (toInput.value && to === null) ||
      (from && to && from >= to);
    fromInput.setAttribute(
      "aria-invalid",
      String(Boolean(invalid && fromInput.value)),
    );
    toInput.setAttribute(
      "aria-invalid",
      String(Boolean(invalid && toInput.value)),
    );
    if (invalid) {
      document.getElementById("trader-status").textContent =
        "Use valid UTC dates with From before To.";
      return;
    }
    traderFrom = String(from || "");
    traderTo = String(to || "");
    traderPage = 1;
    setTraderFilters();
    syncTraderUrl();
    loadTraderHistory();
  });
  document
    .getElementById("trader-clear-filters")
    .addEventListener("click", resetTraderLocalFilters);
  document
    .getElementById("trader-selection-chips")
    .addEventListener("click", (e) => {
      const key = e.target.closest("[data-clear]")?.dataset.clear;
      if (!key) return;
      if (key === "symbol") traderSymbol = "";
      else if (key === "from") traderFrom = "";
      else traderTo = "";
      traderPage = 1;
      setTraderFilters();
      syncTraderUrl();
      loadTraderHistory();
    });
  document
    .getElementById("trader-pagination")
    .addEventListener("click", (e) => {
      const b = e.target.closest("[data-trader-page]");
      if (!b || b.disabled) return;
      traderPage = Number(b.dataset.traderPage);
      syncTraderUrl();
      loadTraderHistory();
    });
});
