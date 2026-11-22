"""Reconstruct the recorded short-owner book at entry/expiry boundaries."""

from collections import defaultdict
from math import fsum
import time
from typing import NamedTuple

from analytics_services import SECONDS_PER_DAY
from observability import collection_status
from protocol_services import FRESHNESS_SECONDS
from trader_positioning import VALID_OWNER, _notional


class Leg(NamedTuple):
    wallet: str
    chain_id: int
    entry: int
    expiry: int
    notional: float


def _amounts(legs, start, end):
    before = fsum(leg.notional for leg in legs if leg.entry <= start < leg.expiry)
    after = fsum(leg.notional for leg in legs if leg.entry <= end < leg.expiry)
    # Exclude carried legs and intra-window round trips from the net calculation.
    # This also preserves small moves when the two book totals are large.
    changes = (leg.notional if leg.entry > start else -leg.notional
               for leg in legs if (leg.entry <= start < leg.expiry) != (leg.entry <= end < leg.expiry))
    return {
        "start_notional": before,
        "end_notional": after,
        "change_notional": fsum(changes),
        "opened_notional": fsum(leg.notional for leg in legs if start < leg.entry <= end),
        "expired_notional": fsum(leg.notional for leg in legs if start < leg.expiry <= end),
    }


def _contributors(legs, start, end, page, limit):
    by_wallet = defaultdict(list)
    for leg in legs:
        by_wallet[leg.wallet].append(leg)
    rows = []
    for wallet, owned in by_wallet.items():
        amounts = _amounts(owned, start, end)
        if amounts["change_notional"] != 0:
            rows.append({**amounts, "wallet": wallet, "profile_url": "/traders/" + wallet,
                         "chain_ids": sorted({leg.chain_id for leg in owned})})
    rows.sort(key=lambda row: (-abs(row["change_notional"]), row["wallet"]))
    offset = (page - 1) * limit
    return {"rows": rows[offset:offset + limit], "page": page, "limit": limit,
            "total": len(rows), "has_next": offset + limit < len(rows)}


def get_positioning_changes(conn, days=7, chain_id=None, symbol=None, page=1, limit=10, *, as_of=None, now=None):
    """Use current verified ownership for every snapshot, including expired legs.

    The history collector assigns outcomes after expiry. Reconstruct scheduled
    exposure using entry <= snapshot < expiry, irrespective of the later
    outcome. A still-unexpired record already marked with an outcome has no
    reliable close timestamp and is excluded, matching the directory today.
    """
    if days not in (7, 30):
        raise ValueError("days must be 7 or 30")
    now = int(time.time()) if now is None else int(now)
    if as_of is not None and not 0 <= as_of <= now:
        raise ValueError("as_of must be a nonnegative Unix timestamp in the past or present")
    chain_sql = " AND t.chain_id = ?" if chain_id is not None else ""
    chain_params = [chain_id] if chain_id is not None else []
    first, latest = conn.execute(
        "SELECT MIN(t.created_at), MAX(t.created_at) FROM trades t WHERE t.created_at <= ?" + chain_sql,
        [now, *chain_params],
    ).fetchone()
    history = collection_status(conn, now)["history"]
    synced = history["synced_through"]
    source_through = min(now, synced) if synced is not None else latest
    threshold = history["stale_after_seconds"] if synced is not None else FRESHNESS_SECONDS
    stale = (source_through is None or now - source_through > threshold
             or history["latest_sync_succeeded"] is False)
    end = source_through if stale and source_through is not None else now
    if as_of is not None:
        end = min(end, as_of)
    start = end - days * SECONDS_PER_DAY
    baseline = first is not None and first <= start

    coverage = {side: {"total_trades": 0, "attributed_trades": 0} for side in ("start", "end")}
    by_asset = defaultdict(list)
    rows = conn.execute(f"""
        SELECT t.created_at,t.expiry,t.notional_f,t.symbol,t.chain_id,lower(w.wallet) AS owner
        FROM trades t LEFT JOIN trade_wallets w ON t.tx_hash=w.tx_hash AND t.chain_id=w.chain_id
            AND w.status='verified_short_owner' AND {VALID_OWNER}
        WHERE t.created_at <= ? AND t.expiry > ? AND t.expiry > t.created_at
            AND (t.expiry <= ? OR t.outcome IS NULL) {chain_sql}
    """, [end, start, now, *chain_params])
    for row in rows:
        entry, expiry, wallet = row["created_at"], row["expiry"], row["owner"]
        for side, instant in (("start", start), ("end", end)):
            if entry <= instant < expiry:
                coverage[side]["total_trades"] += 1
                coverage[side]["attributed_trades"] += int(wallet is not None)
        if wallet is not None:
            by_asset[row["symbol"] or "Unknown"].append(Leg(wallet, row["chain_id"], entry, expiry, _notional(row)))

    assets = [{"symbol": asset, **_amounts(legs, start, end)} for asset, legs in by_asset.items()]
    before = fsum(asset["start_notional"] for asset in assets)
    after = fsum(asset["end_notional"] for asset in assets)
    for asset in assets:
        asset["start_share_pct"] = 100 * asset["start_notional"] / before if before and baseline else None
        asset["end_share_pct"] = 100 * asset["end_notional"] / after if after else None
        if not baseline:
            for key in ("start_notional", "change_notional", "opened_notional", "expired_notional"):
                asset[key] = None
    assets.sort(key=lambda row: (-abs(row["change_notional"] or 0), -row["end_notional"], row["symbol"]))
    selected = symbol if symbol in by_asset else None
    if symbol is None and assets:
        selected = assets[0]["symbol"]
    legs = by_asset[selected] if selected and baseline else []
    series = [{"at": at, "notional": fsum(leg.notional for leg in legs if leg.entry <= at < leg.expiry)}
              for at in range(start, end + 1, SECONDS_PER_DAY)] if legs else []
    return {
        "days": days, "chain_id": chain_id, "start_at": start, "end_at": end,
        "source_through": source_through, "is_stale": stale, "baseline_available": baseline,
        "assets": assets, "selected_asset": selected, "series": series,
        "contributors": _contributors(legs, start, end, page, limit), "coverage": coverage,
        "methodology": "Recorded strike notional from execution through scheduled expiry, attributed to the "
                       "receipt-verified original seller using the current attribution data. Both snapshots "
                       "include earlier entries still open at the cutoff. Later transfers are not tracked.",
    }
