"""Public read-only request catalog for the agent guide, workbench and OpenAPI tools."""

import os
from urllib.parse import urlsplit

from flask import Blueprint, Response, jsonify, render_template, request

agent_access = Blueprint("agent_access", __name__)


def parameter(name, title, schema, *, required=False, location="query", example=None):
    spec = {"name": name, "in": location, "description": title,
            "required": required, "schema": schema}
    if example is not None:
        spec["example"] = example
    return spec


CHAIN = parameter("chain_id", "Network", {"type": "integer", "enum": [1, 999]})
DAYS = parameter("days", "Activity window in days (0 for all history)",
                 {"type": "integer", "minimum": 0, "maximum": 36500}, example=0)
ADDRESS = parameter("address", "Public wallet address", {"type": "string", "pattern": "^0x[0-9a-fA-F]{40}$"}, required=True)
WALLET = {**ADDRESS, "in": "path", "name": "wallet", "description": "Verified seller address"}
TRADER_ID = parameter("trader_id", "Trader ID from the leaderboard",
                      {"type": "string", "pattern": "^[0-9a-f]{64}$"}, location="path", required=True)
SYMBOL = parameter("symbol", "Asset symbol", {"type": "string"})
STRATEGY = parameter("strategy", "Strategy", {"type": "string", "enum": ["cc", "csp"]})
COMPARISON_ASSET = parameter("asset", "Underlying", {"type": "string", "enum": ["BTC", "ETH"]}, example="BTC")
RYSK_NETWORK = {**CHAIN, "description": "Network for Rysk executions. Deribit data is exchange-wide."}
DATE = parameter("expiry_date", "Expiry date (UTC)", {"type": "string", "format": "date"})
PAGE = parameter("page", "Page", {"type": "integer", "minimum": 1, "maximum": 1000000})


def page_limit(maximum):
    return parameter("limit", "Rows per page", {"type": "integer", "minimum": 1, "maximum": maximum}, example=10)

DATE_RANGE = (
    parameter("from_ts", "Start UTC timestamp (inclusive)", {"type": "integer", "minimum": 0, "maximum": 253402300799}),
    parameter("to_ts", "End UTC timestamp (exclusive)", {"type": "integer", "minimum": 0, "maximum": 253402300799}),
)
SORT = parameter("sort", "Rank by", {"type": "string", "enum": ["notional", "premium", "trade_count"]}, example="notional")


def operation(key, group, title, path, question, params=()):
    return {"id": key, "group": group, "title": title, "path": path,
            "question": question, "parameters": params}


COIN = parameter("asset", "Hyperliquid underlying, e.g. HYPE or BTC", {"type": "string", "default": "HYPE"}, example="HYPE")
CANDLE_DAYS = parameter("days", "Daily observations requested (days)", {"type": "integer", "default": 365, "minimum": 1})


REQUESTS = (
    operation("regime", "Options and yield", "Agent regime snapshot", "/api/agent/regime",
              "Start here. Check freshness, section status, error and source_clocks before comparing open strike notional and gross premium (USD), next expiry shares (%), completed-day risk gates and Accumulator yield. Missing observations are not zero."),
    operation("accumulator", "Options and yield", "v12 Accumulator pools", "/api/accumulator/overview",
              "Compare current cycle weighted Net APR (%) after fees, target, effective entry and modeled operating range (USD), capacity, free USDC and cycle net premium (USDC). Check stale, fetched_at, state.onchain_verified and state.capital_verified before the Friday 08:00 UTC roll. APR excludes exercise P&L.",
              (parameter("scope", "Use accumulators to skip the other pool directory; omit for all pools", {"type": "string", "enum": ["accumulators"]}, example="accumulators"),
               parameter("refresh", "Bypass the overview cache (true, 1 or yes); normally omit", {"type": "boolean", "default": False}))),
    operation("clearance", "Options and yield", "Pre-trade clearance", "/api/strategy/clearance",
              "Check covered-call and cash-secured-put gates at the completed UTC close. Cite as_of_date, annualized realized volatility and log moves (%). No DTE gate unless requested. BTC thresholds are provisional; other unconfigured assets use HYPE thresholds.",
              (parameter("assets", "Comma-separated Hyperliquid tickers", {"type": "string", "default": "HYPE,BTC"}, example="HYPE,BTC"),
               parameter("strategy", "Strategy (omit for both)", {"type": "string", "enum": ["cc", "csp", "covered_call", "cash_secured_put", "call", "put"]}),
               parameter("target_dte", "Target days to expiry", {"type": "number"}, example=14),
               {**CANDLE_DAYS, "schema": {**CANDLE_DAYS["schema"], "default": 180}})),
    operation("otm_apr", "Options and yield", "OTM strike APR curve", "/api/analytics/otm-apr",
              "Compare annualized gross premium (%) by strike distance (%) from the prior available daily close, not a live quote. Check sample counts and skipped prices or tenors. Reference history is capped at 1,095 days.",
              (COIN, parameter("days", "Entry window in days (0 for all history)", {"type": "integer", "minimum": 0, "default": 365}),
               parameter("option_type", "Option type", {"type": "string", "enum": ["call", "put", "all"], "default": "call"}),
               parameter("dte_min", "Minimum entry DTE in days, inclusive", {"type": "number"}),
               parameter("dte_max", "Maximum entry DTE in days, inclusive", {"type": "number"}), CHAIN)),
    operation("volatility", "Options and yield", "Realized volatility", "/api/global/volatility",
              "Compare 3/7/30-day realized volatility (annualized %, √365) from completed UTC daily log returns. Candle ts is Unix milliseconds. Check latest.date and point_count; close is not live spot.", (COIN, CANDLE_DAYS)),
    operation("assets", "Protocol activity", "Asset breakdown", "/api/global/assets",
              "Compare recorded strike volume and gross premium (USD) by symbol and chain. Separate all-time put/call totals from 24-hour and seven-day flows and open counts.", (CHAIN,)),
    operation("asset", "Protocol activity", "Strikes by asset", "/api/global/asset/{symbol}",
              "Compare recorded strikes, notional and premium (USD). Expiry filters the strikes, not the expiry list. The separate current price may be unavailable.",
              (parameter("symbol", "Exact symbol from /api/global/assets", {"type": "string"}, required=True, location="path", example="WHYPE"),
               parameter("expiry", "Expiry (UTC Unix seconds)", {"type": "integer"}), CHAIN)),
    operation("expiries", "Protocol activity", "Expiry calendar", "/api/global/expiries",
              "Compare past and upcoming expiry timestamps (UTC seconds) by chain, notional and gross premium (USD), yield (%) and entry tenor (days). Unsettled outcomes may be missing.", (CHAIN,)),
    operation("put_call_ratio", "Protocol activity", "Weekly put/call ratio", "/api/global/put-call-ratio",
              "Compare weekly put/call strike-notional ratios and put shares (%), not contract counts. No call notional means an undefined ratio; edge weeks may be partial.",
              (parameter("days", "Trailing entry window (days)", {"type": "integer", "minimum": 1, "default": 90}), SYMBOL, CHAIN)),
    operation("assignment_trend", "Protocol activity", "Assignment by expiry", "/api/global/assignment-trend",
              "Report assignments as a percentage of assigned plus returned executions by expiry (UTC seconds) and chain. Unresolved trades are outside that denominator.", (CHAIN,)),
    operation("next_expiry_positions", "Protocol activity", "Next expiry concentrations", "/api/global/next-expiry-positions",
              "Rank symbol, chain and strike groups by recorded strike notional (USD) at the nearest future expiry (UTC seconds). Top groups are not the complete book.",
              (parameter("limit", "Number of strike groups", {"type": "integer", "minimum": 1, "default": 5}), CHAIN)),
    operation("market_pulse", "Protocol activity", "Market pulse", "/api/global/market-pulse",
              "Contrast the 24-hour leader by traded notional (USD) with seven-day strikes by execution count and average tenor (days). Recorded activity is not a quote.", (CHAIN,)),
    operation("traders", "Trader intelligence", "Trader leaderboard", "/api/traders",
              "Rank the leading Rysk traders for the selected metric. Describe the recorded covered-call and cash-secured-put mix and report attribution coverage.",
              (DAYS, CHAIN, SORT, page_limit(50), PAGE,
               parameter("q", "Wallet or alias search", {"type": "string", "maxLength": 80}))),
    operation("positioning_changes", "Trader intelligence", "Changes in seller positioning", "/api/traders/positioning-changes",
              "Compare verified open strike notional at the start and end of the window. For the selected asset, explain how openings and expiries contributed to the change and identify the largest wallet increases and decreases. State the observation dates and attribution coverage.",
              (parameter("days", "Comparison window", {"type": "integer", "enum": [7, 30]}, example=7),
               CHAIN, parameter("symbol", "Asset symbol", {"type": "string", "maxLength": 80}), page_limit(50), PAGE,
               parameter("as_of", "Comparison cutoff (UTC Unix seconds)", {"type": "integer", "minimum": 0, "maximum": 253402300799}))),
    operation("trader", "Trader intelligence", "Verified seller profile", "/api/traders/{wallet}",
              "Compare this seller’s open option exposure with their historical activity and the verified seller benchmark. Summarize the largest asset concentrations and gross premium.",
              (WALLET, DAYS, CHAIN, SYMBOL, page_limit(100), PAGE, *DATE_RANGE)),
    operation("alias", "Trader intelligence", "Profile by legacy trader ID", "/api/analytics/traders/{trader_id}",
              "Summarize this trader’s recorded activity, largest positions and settlement outcomes across the selected window.",
              (TRADER_ID, DAYS, CHAIN, SYMBOL, page_limit(100), PAGE, *DATE_RANGE)),
    operation("seller_activity", "Trader intelligence", "Daily option sales", "/api/traders/seller-activity",
              "For the completed UTC day, compare what Rysk users wrote with outright option trades initiated by sellers on Deribit. "
              "Give the date, network, units of calls and puts sold, and each venue’s percentage split. Check each source’s status separately. "
              "Deribit reports taker direction. Sellers can open shorts or close longs, market makers can take liquidity, and passive sellers are outside this measure.",
              (COMPARISON_ASSET, RYSK_NETWORK)),
    operation("comparison", "Trader intelligence", "Rysk open seller book", "/api/traders/market-comparison",
              "How has Rysk’s mix of covered calls and cash-secured puts changed since a week ago? "
              "Use the same asset and network at both dates. Report open option quantities in BTC or ETH and changes in share in percentage points. "
              "Report a change only when rysk.week_ago.baseline_available is true and both dates have defined shares. "
              "Use Deribit only for context on outstanding calls and puts. Every open contract has a buyer and a seller. "
              "The public book cannot identify covered writers or establish directional sentiment. Give the observation time for each figure.",
              (COMPARISON_ASSET, RYSK_NETWORK,
               parameter("view", "Data to return", {"type": "string", "enum": ["rysk", "all"]}, example="rysk"))),
    operation("protocol", "Protocol activity", "Protocol overview", "/api/global/protocol-overview",
              "Summarize traded notional, gross premium and the largest assets. Report the window and whether a prior-period comparison is available.",
              (parameter("days", "Activity window in days", {"type": "integer", "enum": [7, 30, 90]}, example=30), CHAIN)),
    operation("timeline", "Protocol activity", "Execution timeline", "/api/global/execution-timeline",
              "Describe activity over the returned UTC buckets and distinguish unobserved periods from quiet trading.",
              (parameter("window", "Time window", {"type": "string", "enum": ["24h", "7d"]}, example="24h"), CHAIN)),
    operation("executions", "Protocol activity", "Recent trades", "/api/global/trades",
              "Summarize the executions on this page by asset, strike and premium. Include the applied filters.",
              (SYMBOL, CHAIN, page_limit(200), parameter("page", "Page", {"type": "integer", "minimum": 1}),
               parameter("strike", "Strike price", {"type": "number", "minimum": 0}),
               *DATE_RANGE)),
    operation("status", "Protocol activity", "Data freshness", "/api/status",
              "Report collector freshness, the last observed trade and the indexed-through timestamp when known."),
    operation("portfolio", "Wallet portfolio", "Open positions", "/api/cli/positions/open",
              "Summarize the open option positions for this public wallet by underlying, strategy and expiry.",
              (ADDRESS, SYMBOL, STRATEGY)),
    operation("expiry", "Wallet portfolio", "Positions by expiry", "/api/cli/positions/expiring",
              "Show the notional and premium scheduled to expire on the selected UTC date.",
              (ADDRESS, {**DATE, "required": True}, SYMBOL, STRATEGY, CHAIN)),
    operation("strikes", "Wallet portfolio", "Strike distribution", "/api/cli/positions/strikes",
              "Describe open strikes and concentrations for this wallet.", (ADDRESS, SYMBOL)),
    operation("history", "Wallet portfolio", "Settlement summary", "/api/cli/history/summary",
              "Summarize this wallet’s recorded settlement history.", (ADDRESS,)),
    operation("expired", "Wallet portfolio", "Expired positions", "/api/cli/history/expired",
              "Summarize the recorded expired positions and their outcomes.", (ADDRESS, SYMBOL,
              parameter("outcome", "Outcome", {"type": "string", "enum": ["assigned", "returned"]}))),
    operation("prices", "Wallet portfolio", "Expiry prices", "/api/cli/history/expiry-prices",
              "Group realized expiry prices and settlement counts by symbol and date.", (ADDRESS, SYMBOL, DATE, CHAIN)),
    operation("deepDive", "Wallet portfolio", "Historical premium and yield", "/api/cli/history/deep-dive",
              "Review which expired positions contributed the most gross premium and entry APR.", (ADDRESS, SYMBOL)),
    operation("validate", "Wallet portfolio", "Validate wallet address", "/api/cli/account/validate",
              "Check whether this address has a valid wallet format.", (ADDRESS,)),
)


def public_base():
    configured = os.getenv("PUBLIC_BASE_URL", "").rstrip("/")
    try:
        parts = urlsplit(configured)
        if (parts.scheme in ("https", "http") and parts.hostname and not parts.username
                and not parts.password and not parts.path and not parts.query and not parts.fragment):
            return configured
    except ValueError:
        pass
    return request.host_url.rstrip("/")


def render_agent_docs(sample_address=""):
    return render_template("docs.html", requests=REQUESTS, api_base=public_base(), sample_address=sample_address)


@agent_access.get("/api/agent/regime")
def agent_regime():
    from agent_regime import build_regime
    response = jsonify(build_regime())
    response.headers["Cache-Control"] = "no-store"
    return response


@agent_access.get("/agents.md")
def agent_guide():
    return Response(render_template("agents.md", requests=REQUESTS, api_base=public_base()),
                    mimetype="text/markdown")


@agent_access.get("/llms.txt")
def discovery():
    base = public_base()
    return Response(
        f"# Rysk Intelligence\n\n> Public, read-only analytics for on-chain option sellers, positions and executions.\n\n"
        f"## Start here\n\n- [Agent regime]({base}/api/agent/regime) — fast bootstrap. Check section status, error and source_clocks.\n"
        f"- [v12 Accumulator]({base}/api/accumulator/overview?scope=accumulators) — Net APR, range, capacity and Friday roll.\n"
        f"- [Clearance gates]({base}/api/strategy/clearance) — completed-day risk checks.\n"
        f"- [Historical OTM APR]({base}/api/analytics/otm-apr) — executed yield by strike distance.\n"
        f"- [Realized volatility]({base}/api/global/volatility) — annualized percent.\n"
        f"- [Seller activity]({base}/api/traders/seller-activity) — completed-day flow.\n"
        f"- [Seller positioning changes]({base}/api/traders/positioning-changes) — verified sellers.\n"
        f"- [Open seller book]({base}/api/traders/market-comparison?view=rysk) — exposure, not flow.\n\n"
        f"## API access\n\n- [Agent guide]({base}/agents.md) — requests, coverage and units.\n"
        f"- [OpenAPI schema]({base}/openapi.json) — GET operations and parameters.\n"
        f"- [Collection status]({base}/api/status) — index freshness and last observed trade.\n",
        mimetype="text/plain",
    )


def _regime_schema():
    timestamp = {"type": ["integer", "null"], "description": "Unix seconds UTC, null when unknown"}
    amount = {"type": ["number", "null"]}
    text = {"type": ["string", "null"]}

    def record(**fields):
        return {"type": "object", "properties": fields, "required": list(fields)}

    def section(**fields):
        return record(status={"type": "string", "enum": ["ok", "degraded", "stale", "pending", "unavailable"]},
                      error=text, checked_at=timestamp, **fields)

    def rows(**fields):
        return {"type": ["array", "null"], "items": record(**fields)}

    asset_rows = rows(symbol={"type": "string"}, chain_id={"type": ["integer", "null"]},
                      notional_usd=amount, premium_usd=amount, put_notional_usd=amount,
                      call_notional_usd=amount, next_expiry=timestamp, next_expiry_notional_usd=amount,
                      next_expiry_pct={**amount, "description": "Share of group open notional (%), null for zero total"})
    entries = rows(asset={"type": "string"}, strategy={"type": "string"}, overall=text,
                   as_of_date={**text, "format": "date"}, metrics={"type": "object", "description":
                       "Completed UTC close, log returns (%) and annualized realized volatility (%)"})
    pools = rows(underlying=text, chain_id={"type": ["integer", "null"]}, address=text, state=text,
                 status={"type": "string"}, error=text, block_number={"type": ["integer", "null"]},
                 deposit_cap_usdc=amount, capacity_usdc=amount, free_usdc=amount,
                 net_apr_pct=amount, cycle_net_premium_usdc=amount, expiry=timestamp,
                 operating_range=record(target_price=amount, effective_entry=amount, spot_price=amount,
                                        pause_ceiling_price=amount, zone=text))
    return record(
        success={"type": "boolean"}, schema_version={"type": "string", "const": "1.0"},
        generated_at={"type": "integer", "description": "Assembly time (UTC Unix seconds)"},
        freshness=section(synced_through=timestamp, latest_trade_at=timestamp,
                          recorded_trades={"type": ["integer", "null"]}),
        assets=section(rows=asset_rows), clearance=section(entries=entries, by_asset={"type": "object"}),
        accumulator=section(pools=pools, fetched_at=timestamp, roll_utc=text,
                            active_pools={"type": ["integer", "null"]}),
        source_clocks=record(
            freshness=record(checked_at=timestamp, synced_through=timestamp, latest_trade_at=timestamp),
            assets=record(checked_at=timestamp, synced_through=timestamp),
            clearance=record(checked_at=timestamp, as_of_dates=record(HYPE=text, BTC=text)),
            accumulator=record(checked_at=timestamp, fetched_at=timestamp),
        ),
        caveats={"type": "array", "items": {"type": "string"}},
    )


@agent_access.get("/openapi.json")
def openapi():
    responses = {
        "200": {"description": "Recorded observations for the requested scope. Inspect coverage and status fields.",
                "content": {"application/json": {"schema": {"type": "object", "properties": {"success": {"type": "boolean"}},
                                                            "additionalProperties": True}}}},
        "default": {"description": "Request or data source error.",
                    "content": {"application/json": {"schema": {"type": "object", "properties": {
                        "success": {"type": "boolean"}, "error": {"type": "string"}}}}}},
    }
    paths = {
        spec["path"]: {"get": {"operationId": spec["id"], "summary": spec["title"],
                               "description": spec["question"], "tags": [spec["group"]],
                               "parameters": spec["parameters"], "responses": responses}}
        for spec in REQUESTS
    }
    paths["/api/agent/regime"]["get"]["responses"] = {
        **responses,
        "200": {"description": "Snapshot assembled. Inspect individual statuses even on HTTP 200.",
                "content": {"application/json": {"schema": _regime_schema()}}},
    }
    base = public_base()
    return jsonify({"openapi": "3.1.0", "info": {"title": "Rysk Intelligence", "version": "1.0",
                    "description": "Public read-only option analytics. All documented operations use GET and require no API key."},
                    "servers": [{"url": base}], "security": [], "externalDocs": {"url": f"{base}/agents.md"}, "paths": paths})
