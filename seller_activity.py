"""Recorded user option sales in a completed, half-open UTC execution window."""

import json
import math
import time

from observability import collection_status


# Coin-equivalent wrappers only. Liquid-staking tokens require an exchange rate.
RYSK_SYMBOLS = {"BTC": ("BTC", "UBTC", "WBTC"), "ETH": ("ETH", "UETH", "WETH")}


def _archive_covers_start(conn, start):
    # The history collector queries all networks and symbols together. A quiet
    # asset or network can therefore have complete coverage and zero executions.
    first = conn.execute("SELECT MIN(created_at) FROM trades").fetchone()[0]
    if first is not None and first <= start:
        return True
    # A successful source audit can cover a quiet day preceding the first trade.
    for row in conn.execute("""SELECT value FROM sync_meta
            WHERE key IN ('full_trade_audit_json', 'last_trade_audit_json')"""):
        try:
            audit = json.loads(row[0])
        except (TypeError, ValueError):
            continue
        if (isinstance(audit, dict) and audit.get("complete") is True
                and isinstance(audit.get("from_ts"), int) and isinstance(audit.get("through_ts"), int)
                and audit["from_ts"] <= start <= audit["through_ts"]):
            return True
    return False


def rysk_seller_flow(conn, asset, chain_id, start_at, end_at, *, now=None):
    """Measure underlying quantity at execution; expiry/settlement do not remove a sale."""
    now = int(time.time()) if now is None else int(now)
    if not 0 <= start_at < end_at <= now:
        raise ValueError("Seller flow requires a completed execution window")
    symbols = RYSK_SYMBOLS[asset]
    through = collection_status(conn, now)["history"]["synced_through"]
    result = {
        "source_through": through, "call_units": None, "put_units": None,
        "call_share_pct": None, "put_share_pct": None,
        "call_trades": None, "put_trades": None, "trade_count": None,
    }
    if through is None:
        return {**result, "status": "unavailable", "reason": "The Rysk history collection time is unknown."}
    # The source cursor includes its endpoint. A failed later collection does
    # not invalidate a completed earlier day.
    if through < end_at - 1 or not _archive_covers_start(conn, start_at):
        return {**result, "status": "incomplete", "reason": "The Rysk archive does not cover the full window."}

    where = "created_at >= ? AND created_at < ? AND symbol COLLATE NOCASE IN (?, ?, ?)"
    args = [start_at, end_at, *symbols]
    if chain_id is not None:
        where += " AND chain_id = ?"
        args.append(chain_id)
    quantities = ([], [])
    unclassified = 0
    for row in conn.execute(f"SELECT is_buy,is_put,quantity_f FROM trades WHERE {where}", args):
        direction, option, size = row
        # The v12 history feed marks user writes isBuy=true. Its direction is
        # corroborated by the short-mint receipts. The importer also normalizes
        # an absent direction to 0, so an unfamiliar flag cannot establish a side.
        if (direction != 1 or option not in (0, 1) or not isinstance(size, (float, int))
                or not math.isfinite(size) or size <= 0):
            unclassified += 1
        else:
            quantities[option].append(size)
    if unclassified:
        return {**result, "status": "incomplete", "unclassified_count": unclassified,
                "reason": "Some Rysk executions have an unconfirmed side, option type or quantity."}
    calls, puts = quantities
    call_units, put_units = math.fsum(calls), math.fsum(puts)
    total = call_units + put_units
    return {
        "source_through": through, "status": "ready", "call_units": call_units, "put_units": put_units,
        "call_trades": len(calls), "put_trades": len(puts), "trade_count": len(calls) + len(puts),
        "call_share_pct": 100 * (call_units / total) if total else None,
        "put_share_pct": 100 * (put_units / total) if total else None,
    }
