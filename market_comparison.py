"""Compare the call/put mix using underlying coin units on each venue."""

import math
import threading
import time
from contextlib import closing

import requests
from flask import Blueprint, current_app, jsonify, request

from chain_metadata import parse_chain_filter, require_supported_network
from db import get_db


market_comparison = Blueprint("market_comparison", __name__)
DERIBIT_URL = "https://www.deribit.com/api/v2/public/get_book_summary_by_currency"
# Coin-equivalent wrappers only. A liquid-staking token needs an exchange rate.
RYSK_SYMBOLS = {"BTC": ("BTC", "UBTC", "WBTC"), "ETH": ("ETH", "UETH", "WETH")}
CACHE_SECONDS = 300
MAX_STALE_SECONDS = 86400
OI_DELAY_SECONDS = 8 * 3600
_snapshots = {}
_retry_after = {}
_locks = {asset: threading.Lock() for asset in RYSK_SYMBOLS}


def _mix(calls, puts):
    total = calls + puts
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


def rysk_mix(conn, asset, chain_id, now):
    symbols = RYSK_SYMBOLS[asset]
    where = "symbol COLLATE NOCASE IN (?, ?, ?) AND created_at <= ?"
    args = [*symbols, now]
    if chain_id is not None:
        where += " AND chain_id = ?"
        args.append(chain_id)
    rows = conn.execute(
        f"""SELECT is_put, MAX(created_at) AS last_trade,
                   SUM(CASE WHEN expiry > ? AND outcome IS NULL THEN quantity_f ELSE 0 END) AS units
              FROM trades WHERE {where} GROUP BY is_put""", [now, *args]
    ).fetchall()
    sides = {row["is_put"]: row["units"] or 0.0 for row in rows}
    return {
        **_mix(sides.get(0, 0.0), sides.get(1, 0.0)),
        "latest_execution": max((row["last_trade"] for row in rows), default=None),
        "evaluated_at": now, "symbols": symbols,
    }


@market_comparison.get("/api/traders/market-comparison")
def compare_markets():
    asset = request.args.get("asset", "BTC").upper()
    if asset not in RYSK_SYMBOLS:
        return jsonify(success=False, error="asset must be BTC or ETH"), 400
    try:
        chain_id = parse_chain_filter(request.args.get("chain_id", request.args.get("chain")))
        require_supported_network(chain_id)
    except ValueError as exc:
        return jsonify(success=False, error=str(exc)), 400
    try:
        with closing(get_db()) as conn:
            rysk = rysk_mix(conn, asset, chain_id, int(time.time()))
    except Exception:
        current_app.logger.exception("Rysk market comparison unavailable")
        return jsonify(success=False, error="Recorded market data unavailable"), 503
    return jsonify(success=True, asset=asset, chain_id=chain_id, unit=asset,
                   rysk=rysk, deribit=deribit_mix(asset))
