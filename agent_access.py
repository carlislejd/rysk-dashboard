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


REQUESTS = (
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


@agent_access.get("/agents.md")
def agent_guide():
    return Response(render_template("agents.md", requests=REQUESTS, api_base=public_base()),
                    mimetype="text/markdown")


@agent_access.get("/llms.txt")
def discovery():
    base = public_base()
    return Response(
        f"# Rysk Intelligence\n\n> Public, read-only analytics for on-chain option sellers, positions and executions.\n\n"
        f"## API access\n\n- [Agent guide]({base}/agents.md) — requests, coverage and units.\n"
        f"- [OpenAPI schema]({base}/openapi.json) — GET operations and parameters.\n"
        f"- [Collection status]({base}/api/status) — index freshness and last observed trade.\n",
        mimetype="text/plain",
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
    base = public_base()
    return jsonify({"openapi": "3.1.0", "info": {"title": "Rysk Intelligence", "version": "1.0",
                    "description": "Public read-only option analytics. All documented operations use GET and require no API key."},
                    "servers": [{"url": base}], "security": [], "externalDocs": {"url": f"{base}/agents.md"}, "paths": paths})
