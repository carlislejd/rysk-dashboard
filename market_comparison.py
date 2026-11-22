"""Seller executions and the recorded Rysk open book."""

import math
import threading
import time
from contextlib import closing

import requests
from flask import Blueprint, current_app, jsonify, request

from analytics_services import SECONDS_PER_DAY
from chain_metadata import parse_chain_filter, require_supported_network
from db import get_db
from deribit_seller_flow import deribit_seller_flow
from observability import collection_status
from protocol_services import FRESHNESS_SECONDS
from seller_activity import RYSK_SYMBOLS, rysk_seller_flow


market_comparison = Blueprint("market_comparison", __name__)
DERIBIT_URL = "https://www.deribit.com/api/v2/public/get_book_summary_by_currency"
CACHE_SECONDS = 300
MAX_STALE_SECONDS = 86400
OI_DELAY_SECONDS = 8 * 3600
WEEK_SECONDS = 7 * 86400
METHODOLOGY = {
    "rysk": "Shares of recorded open underlying quantity written as covered calls or cash-secured puts. "
            "Both Rysk snapshots use the same symbols, network filter and scheduled expiry rule.",
    "deribit": "Open interest in coin-settled options by contract type across available expiries. "
               "Each outstanding contract pairs one long with one short and counts once.",
    "deribit_writer_strategy_identifiable": False,
    "supports_directional_inference": False,
}
_snapshots = {}
_retry_after = {}
_locks = {asset: threading.Lock() for asset in RYSK_SYMBOLS}


def _mix(calls, puts):
    total = None if calls is None or puts is None else calls + puts
    return {
        "call_units": calls, "put_units": puts,
        "call_share_pct": 100 * calls / total if total else None,
        "put_share_pct": 100 * puts / total if total else None,
    }


def _deribit_snapshot(asset, data, fetched_at):
    rows = data.get("result") if isinstance(data, dict) else None
    if not isinstance(rows, list) or not rows:
        raise ValueError("Missing Deribit instruments")
    sides = {"C": 0.0, "P": 0.0}
    snapshot_times = []
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("Invalid Deribit instrument")
        parts = str(row.get("instrument_name", "")).split("-")
        if len(parts) != 4 or parts[0] != asset or parts[-1] not in sides:
            continue
        units = row.get("open_interest")
        if not isinstance(units, (float, int)) or not math.isfinite(units) or units < 0:
            raise ValueError("Incomplete Deribit open interest")
        sides[parts[-1]] += units
        stamp = row.get("creation_timestamp")
        if (not isinstance(stamp, (float, int)) or not math.isfinite(stamp)
                or not 0 < stamp <= (fetched_at + 60) * 1000):
            raise ValueError("Invalid Deribit observation time")
        snapshot_times.append(int(stamp / 1000))
    if not snapshot_times:
        raise ValueError("No matching Deribit options")
    return {
        **_mix(sides["C"], sides["P"]),
        "fetched_at": fetched_at, "book_timestamp": min(snapshot_times),
        "oi_as_of": min(snapshot_times) - OI_DELAY_SECONDS,
        "oi_delay_seconds": OI_DELAY_SECONDS, "instrument_count": len(snapshot_times),
    }


def deribit_mix(asset):
    # One request per currency per cache interval, shared across chain filters.
    with _locks[asset]:
        now = int(time.time())
        if now >= _retry_after.get(asset, 0):
            try:
                response = requests.get(DERIBIT_URL, params={"currency": asset, "kind": "option"}, timeout=(2, 4))
                response.raise_for_status()
                snapshot = _deribit_snapshot(asset, response.json(), now)
                if now - snapshot["book_timestamp"] > MAX_STALE_SECONDS:
                    raise ValueError("Deribit book is over a day old")
                _snapshots[asset] = snapshot
                _retry_after[asset] = now + CACHE_SECONDS
            except (requests.RequestException, ValueError):
                _retry_after[asset] = now + 60
        snapshot = _snapshots.get(asset)
        if not snapshot or now - snapshot["book_timestamp"] > MAX_STALE_SECONDS:
            return {"status": "unavailable"}
        status = "cached" if now - snapshot["book_timestamp"] > CACHE_SECONDS else "ready"
        return {**snapshot, "status": status}


def _written_at(conn, scope, args, at, now):
    """Reconstruct open writings at an instant from the current execution archive."""
    rows = conn.execute(
        f"""SELECT is_put, quantity_f, expiry, outcome FROM trades
              WHERE {scope} AND created_at <= ? AND expiry > ?""", [*args, at, at]
    )
    units = [0.0, 0.0]
    unknown = set()
    missing = ambiguous = 0
    for row in rows:
        side = row["is_put"]
        # Outcomes normally arrive after expiry. An early outcome rules out an
        # open position today but gives no close timestamp for a historical cut.
        if row["outcome"] is not None and row["expiry"] > now:
            if at < now:
                ambiguous += 1
                unknown.add(side)
            continue
        quantity = row["quantity_f"]
        if not isinstance(quantity, (float, int)) or not math.isfinite(quantity) or quantity <= 0:
            missing += 1
            unknown.add(side)
            continue
        units[side] += quantity
    return {**_mix(None if 0 in unknown else units[0], None if 1 in unknown else units[1]),
            "missing_quantity_count": missing, "ambiguous_close_count": ambiguous}


def rysk_mix(conn, asset, chain_id, now):
    symbols = RYSK_SYMBOLS[asset]
    scope = "symbol COLLATE NOCASE IN (?, ?, ?)"
    args = list(symbols)
    if chain_id is not None:
        scope += " AND chain_id = ?"
        args.append(chain_id)
    bounds = f"SELECT MIN(created_at), MAX(created_at) FROM trades WHERE {scope} AND created_at <= ?"
    first, latest = conn.execute(bounds, [*args, now]).fetchone()
    history = collection_status(conn, now)["history"]
    synced = history["synced_through"]
    through = min(synced, now) if synced is not None else latest
    threshold = history["stale_after_seconds"] if synced is not None else FRESHNESS_SECONDS
    stale = through is None or now - through > threshold or history["latest_sync_succeeded"] is False
    end = through if stale and through is not None else now
    if latest is not None and latest > end:
        # A partial sync can insert later rows without advancing its successful cursor.
        first, latest = conn.execute(bounds, [*args, end]).fetchone()
    start = end - WEEK_SECONDS
    baseline = first is not None and first <= start
    prior = (_written_at(conn, scope, args, start, now) if baseline else
             {**_mix(None, None), "missing_quantity_count": None, "ambiguous_close_count": None})
    return {
        **_written_at(conn, scope, args, end, now),
        "latest_execution": latest, "evaluated_at": end, "symbols": symbols,
        "history_from": first, "source_through": through, "is_stale": stale,
        "week_ago": {"at": start, "baseline_available": baseline, **prior},
    }


def _market_scope():
    asset = request.args.get("asset", "BTC").upper()
    if asset not in RYSK_SYMBOLS:
        raise ValueError("asset must be BTC or ETH")
    chain_id = parse_chain_filter(request.args.get("chain_id", request.args.get("chain")))
    require_supported_network(chain_id)
    return asset, chain_id


@market_comparison.get("/api/traders/seller-activity")
def seller_activity():
    try:
        asset, chain_id = _market_scope()
    except ValueError as exc:
        return jsonify(success=False, error=str(exc)), 400

    now = int(time.time())
    end = now - now % SECONDS_PER_DAY
    start = end - SECONDS_PER_DAY
    try:
        with closing(get_db()) as conn:
            conn.execute("BEGIN")
            rysk = rysk_seller_flow(conn, asset, chain_id, start, end, now=now)
    except Exception:
        current_app.logger.exception("Recorded seller executions unavailable")
        rysk = {"status": "unavailable", **_mix(None, None), "trade_count": None}
    return jsonify(success=True, asset=asset, unit=asset, chain_id=chain_id,
                   start_at=start, end_at=end, rysk=rysk, deribit=deribit_seller_flow(asset, start, end))


@market_comparison.get("/api/traders/market-comparison")
def compare_markets():
    try:
        asset, chain_id = _market_scope()
    except ValueError as exc:
        return jsonify(success=False, error=str(exc)), 400
    view = request.args.get("view", "all")
    if view not in {"all", "rysk"}:
        return jsonify(success=False, error="view must be all or rysk"), 400
    try:
        with closing(get_db()) as conn:
            # The collector may import a batch while the two cuts are being read.
            conn.execute("BEGIN")
            rysk = rysk_mix(conn, asset, chain_id, int(time.time()))
    except Exception:
        current_app.logger.exception("Rysk market comparison unavailable")
        return jsonify(success=False, error="Recorded market data unavailable"), 503
    result = dict(success=True, asset=asset, chain_id=chain_id, unit=asset, rysk=rysk,
                  methodology=METHODOLOGY)
    if view == "all":
        result["deribit"] = deribit_mix(asset)
    return jsonify(result)
