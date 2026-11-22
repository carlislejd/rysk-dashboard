"""Participant analytics for anonymous research and the verified public trader directory."""

from __future__ import annotations

from collections import OrderedDict, defaultdict
from datetime import datetime, timezone
import hashlib
import hmac
from itertools import islice
import json
import math
import os
from threading import Lock
import time
from typing import Any, Dict, List, Optional

from analytics_services import SECONDS_PER_DAY, _add_row, _finish_aggregate, _new_aggregate
from trader_positioning import PositionMix, VALID_OWNER, get_positioning


MIN_SEGMENT_POPULATION = 20
MIN_CONCENTRATION_POPULATION = 100

APR_SEGMENTS = (
    ("under_10", "Under 10%", None, 10.0),
    ("10_to_25", "10–25%", 10.0, 25.0),
    ("25_to_50", "25–50%", 25.0, 50.0),
    ("50_to_100", "50–100%", 50.0, 100.0),
    ("100_plus", "100%+", 100.0, None),
    ("unclassified", "Unclassified APR", None, None),
)


def _alias(wallet: str, secret: str) -> str:
    return public_trader_identity(wallet, secret)["alias"]


def public_trader_identity(wallet: str, secret: str) -> Dict[str, str]:
    """Return a stable opaque identity without exposing the wallet itself."""
    if not secret:
        raise ValueError("A trader alias secret is required")
    trader_id = hmac.new(
        secret.encode("utf-8"), str(wallet).lower().encode("utf-8"), hashlib.sha256
    ).hexdigest()
    return {"trader_id": trader_id, "alias": f"Trader {trader_id[:8].upper()}"}


def _month(timestamp: int) -> tuple:
    date = datetime.fromtimestamp(int(timestamp), timezone.utc)
    return date.year, date.month


def _share(value: float, total: float) -> Optional[float]:
    return value / total * 100.0 if total else None


def _safe_refresh_metadata(conn) -> Optional[Any]:
    """Return the refresh timestamp when present without requiring metadata."""
    try:
        row = conn.execute(
            "SELECT value FROM sync_meta WHERE key='last_cohort_refresh_json'"
        ).fetchone()
    except Exception:  # Lightweight test databases need not contain sync_meta.
        return None
    if not row:
        return None
    try:
        payload = json.loads(row[0])
    except (TypeError, ValueError):
        return None
    if not isinstance(payload, dict):
        return None
    for key in ("finished_at", "completed_at", "started_at", "refreshed_at"):
        value = payload.get(key)
        if isinstance(value, (int, float)) and math.isfinite(value):
            return value
        if isinstance(value, str):
            # Keep a conventional ISO-8601 timestamp, not arbitrary metadata.
            try:
                datetime.fromisoformat(value.replace("Z", "+00:00"))
            except ValueError:
                continue
            return value
    return None


def _finite_or(value: Any, fallback: Optional[float] = 0.0) -> Optional[float]:
    """Keep malformed numeric source values from producing NaN JSON."""
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        return fallback
    return numeric if math.isfinite(numeric) else fallback


def _safe_trade_row(row: Dict[str, Any]) -> Dict[str, Any]:
    safe = dict(row)
    safe["notional_f"] = _finite_or(row.get("notional_f"), 0.0)
    safe["premium_f"] = _finite_or(row.get("premium_f"), 0.0)
    safe["apr_f"] = _finite_or(row.get("apr_f"), None)
    safe["created_at"] = _finite_or(row.get("created_at"), 0.0)
    safe["expiry"] = _finite_or(row.get("expiry"), None)
    return safe


def _segment_row(
    key: str,
    label: str,
    members: List[Dict[str, Any]],
    participant_total: int,
    totals: Dict[str, Any],
) -> Dict[str, Any]:
    if len(members) < MIN_SEGMENT_POPULATION:
        return {
            "key": key,
            "label": label,
            "status": "limited_history",
            "participant_share_pct": None,
            "notional_share_pct": None,
            "premium_share_pct": None,
        }
    notional = sum(member["metrics"]["notional"] for member in members)
    premium = sum(member["metrics"]["premium"] for member in members)
    return {
        "key": key,
        "label": label,
        "status": "ready",
        "participant_share_pct": _share(len(members), participant_total),
        "notional_share_pct": _share(notional, totals["notional"]),
        "premium_share_pct": _share(premium, totals["premium"]),
    }


def _leaderboard(
    members: List[Dict[str, Any]], metric: str, total: float, identities_available: bool,
    max_rows: Optional[int] = 10, minimum: int = MIN_SEGMENT_POPULATION,
) -> Dict[str, Any]:
    if not identities_available:
        return {"status": "unavailable", "rows": []}
    if len(members) < minimum:
        return {"status": "limited_history", "rows": []}
    ordered = sorted(
        members,
        key=lambda member: (-member["metrics"][metric], member["sort_key"]),
    )[:max_rows]
    return {
        "status": "ready",
        "rows": [
            {
                "rank": rank,
                "trader_id": member["trader_id"],
                "alias": member["alias"],
                "notional": member["metrics"]["notional"],
                "premium": member["metrics"]["premium"],
                "share_pct": _share(member["metrics"][metric], total),
                "weighted_apr": member["metrics"]["weighted_apr"],
                **member.get("rank_details", {}),
            }
            for rank, member in enumerate(ordered, start=1)
        ],
    }


def _concentration(members: List[Dict[str, Any]], totals: Dict[str, Any]) -> Dict[str, Any]:
    if len(members) < MIN_CONCENTRATION_POPULATION:
        return {"status": "limited_history", "rows": []}
    rows = []
    for percentile in (1, 5, 10):
        amount = math.ceil(percentile / 100.0 * len(members))
        notional = sum(
            item["metrics"]["notional"]
            for item in sorted(members, key=lambda item: -item["metrics"]["notional"])[:amount]
        )
        premium = sum(
            item["metrics"]["premium"]
            for item in sorted(members, key=lambda item: -item["metrics"]["premium"])[:amount]
        )
        rows.append({
            "percentile": percentile,
            "notional_share_pct": _share(notional, totals["notional"]),
            "premium_share_pct": _share(premium, totals["premium"]),
        })
    return {"status": "ready", "rows": rows}


def _participant_snapshot(
    conn, days: int = 365, chain_id: Optional[int] = None, alias_secret: Optional[str] = None,
    *, directory=False,
):
    """Build trader analytics from verified short-owner attribution.

    The original participant endpoint omits wallets. Directory requests
    publish validated EVM owners. ``days=0`` reads all stored history.
    """
    days = int(days or 0)
    now = int(time.time())
    parts: List[str] = []
    params: List[Any] = []
    if directory:
        parts.append("t.created_at <= ?")
        params.append(now)
    if days > 0:
        parts.append("t.created_at >= ?")
        params.append(now - days * SECONDS_PER_DAY)
    if chain_id is not None:
        parts.append("t.chain_id = ?")
        params.append(chain_id)
    where = "WHERE " + " AND ".join(parts) if parts else ""
    cursor = conn.execute(
        f"""
        SELECT t.created_at,t.expiry,t.notional_f,t.premium_f,t.apr_f,t.is_put,t.outcome,
               {"t.symbol,t.chain_id," if directory else ""}
               CASE WHEN w.status='verified_short_owner'
                     {"AND " + VALID_OWNER if directory else ""}
                    THEN w.wallet END AS wallet
        FROM trades t LEFT JOIN trade_wallets w
          ON t.chain_id=w.chain_id AND t.tx_hash=w.tx_hash
        {where}
        """,
        params,
    )
    activity = PositionMix()
    totals_aggregate = _new_aggregate()
    total_trades = 0
    observed_from = observed_through = None
    by_wallet: Dict[str, Dict[str, Any]] = {}
    for record in cursor:
        row = _safe_trade_row(dict(record))
        created = row["created_at"]
        observed_from = created if observed_from is None else min(created, observed_from)
        observed_through = created if observed_through is None else max(created, observed_through)
        total_trades += 1
        if not row["wallet"]:
            continue
        if directory:
            activity.add(row)
        _add_row(totals_aggregate, row)
        wallet = str(row["wallet"]).lower()
        if wallet not in by_wallet:
            by_wallet[wallet] = {"aggregate": _new_aggregate(), "months": set(), "last_trade_at": 0}
            if directory:
                by_wallet[wallet]["chain_ids"] = set()
        member = by_wallet[wallet]
        if directory and row["chain_id"] is not None:
            member["chain_ids"].add(row["chain_id"])
        _add_row(member["aggregate"], row)
        member["months"].add(_month(row["created_at"]))
        member["last_trade_at"] = max(member["last_trade_at"], row["created_at"])

    positioning, open_amounts = None, {}
    if directory:
        positioning, open_amounts = get_positioning(conn, activity, now, chain_id)
    members = []
    for wallet, member in by_wallet.items():
        metrics = _finish_aggregate(member["aggregate"])
        identity = public_trader_identity(wallet, alias_secret) if alias_secret else None
        entry = {
            "alias": identity["alias"] if identity else None,
            "trader_id": identity["trader_id"] if identity else None,
            "sort_key": wallet if directory else (identity or {}).get("trader_id"),
            "metrics": metrics,
            "months": member["months"],
        }
        if directory:
            entry["rank_details"] = {
                "wallet": wallet,
                "chain_ids": sorted(member["chain_ids"]),
                "trade_count": metrics["trade_count"],
                "call_notional": metrics["call_notional"],
                "put_notional": metrics["put_notional"],
                "open_notional": open_amounts.get(wallet, 0.0),
                "last_trade_at": int(member["last_trade_at"]),
                "profile_url": "/traders/" + wallet,
            }
        members.append(entry)
    totals = _finish_aggregate(totals_aggregate)

    apr_members: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    activity_members: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for member in members:
        apr = member["metrics"]["weighted_apr"]
        if apr is None or not math.isfinite(apr):
            apr_key = "unclassified"
        elif apr < 10:
            apr_key = "under_10"
        elif apr < 25:
            apr_key = "10_to_25"
        elif apr < 50:
            apr_key = "25_to_50"
        elif apr < 100:
            apr_key = "50_to_100"
        else:
            apr_key = "100_plus"
        apr_members[apr_key].append(member)

        if member["metrics"]["trade_count"] == 1:
            activity_key = "one_trade"
        elif len(member["months"]) == 1:
            activity_key = "repeat_one_month"
        else:
            activity_key = "multiple_months"
        activity_members[activity_key].append(member)

    identities_available = directory or bool(alias_secret)
    minimum = 0 if directory else MIN_SEGMENT_POPULATION
    notional_board = _leaderboard(members, "notional", totals["notional"], identities_available,
                                  max_rows=None if directory else 10, minimum=minimum)
    result = {
        "leaderboards": {
            "notional": {**notional_board, "rows": notional_board["rows"][:10]},
            "premium": _leaderboard(members, "premium", totals["premium"], identities_available, minimum=minimum),
        },
        "apr_segments": [
            _segment_row(key, label, apr_members[key], len(members), totals)
            for key, label, _lower, _upper in APR_SEGMENTS
        ],
        "activity_segments": [
            _segment_row("one_trade", "One trade", activity_members["one_trade"], len(members), totals),
            _segment_row("repeat_one_month", "Repeat in one UTC month", activity_members["repeat_one_month"], len(members), totals),
            _segment_row("multiple_months", "Multiple UTC months", activity_members["multiple_months"], len(members), totals),
        ],
        "concentration": _concentration(members, totals),
        "coverage": {
            "total_trades": total_trades,
            "attributed_trades": totals["trade_count"],
            "coverage_pct": _share(totals["trade_count"], total_trades) or 0.0,
            "observed_from": datetime.fromtimestamp(observed_from, timezone.utc).isoformat() if observed_from is not None else None,
            "observed_through": datetime.fromtimestamp(observed_through, timezone.utc).isoformat() if observed_through is not None else None,
            "last_refreshed": _safe_refresh_metadata(conn),
        },
        "filters": {"days": days, "chain_id": chain_id},
        "methodology": {
            "weighted_apr": "Premium yield at entry, annualized from premium and strike-notional-days over 365 days; it is not realized profit.",
            "privacy": "Wallet addresses and participant totals are withheld. Small populations are shown as Limited history.",
            "coverage": "Percentages use verified attributed trading activity in the selected window and chain filter.",
            "concentration": "Concentration ranks notional and premium independently; percentile group sizes are rounded up to a whole trader.",
        },
    }
    if directory:
        result["totals"] = {key: totals[key] for key in (
            "trade_count", "notional", "premium", "weighted_apr", "call_notional", "put_notional",
        )}
        result["positioning"] = positioning
        result["methodology"].update({
            "privacy": "Addresses are published only for receipt-verified short owners. Small cohort shares remain suppressed.",
            "positioning": "Open strike notional includes verified, unexpired trades with no recorded outcome on the selected chain, across all entry dates.",
            "rankings": "Rankings cover all verified owners with entries in the selected window. Shares use the full verified window, including when searching.",
        })
    return result, notional_board["rows"]


# Cache the public snapshot, never a query or profile response. Each worker
# retains at most six chain/window snapshots for up to 30 seconds.
_directory_cache = OrderedDict()
_cache_lock = Lock()
_CACHE_TTL = 30


def _directory_snapshot(conn, days, chain_id, alias_secret):
    db_path = next((row[2] for row in conn.execute("PRAGMA database_list") if row[1] == "main"), "")
    if not db_path:  # In-memory databases have no stable identity across connections.
        return _participant_snapshot(conn, days, chain_id, alias_secret, directory=True)
    stat = os.stat(db_path)
    key = (db_path, stat.st_dev, stat.st_ino, days, chain_id, alias_secret)
    with _cache_lock:
        cached = _directory_cache.get(key)
        if cached is not None and time.monotonic() < cached[0]:
            _directory_cache.move_to_end(key)
            return cached[1]
        snapshot = _participant_snapshot(conn, days, chain_id, alias_secret, directory=True)
        _directory_cache[key] = (time.monotonic() + _CACHE_TTL, snapshot)
        _directory_cache.move_to_end(key)
        if len(_directory_cache) > 6:
            _directory_cache.popitem(last=False)
        return snapshot


def get_participant_analytics(
    conn, days: int = 365, chain_id: Optional[int] = None, alias_secret: Optional[str] = None,
    *, ranking: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    if ranking is None:
        summary, _ = _participant_snapshot(conn, days, chain_id, alias_secret)
        return summary

    summary, rows = _directory_snapshot(conn, days, chain_id, alias_secret)
    metric = ranking["sort"]
    if metric != "notional":
        rows = sorted(rows, key=lambda row: (-row[metric], row["wallet"]))
    query = ranking["q"].casefold()
    matches = (
        (rank, row) for rank, row in enumerate(rows, 1)
        if query in row["wallet"] or query in (row["alias"] or "").casefold()
        or query in (row["trader_id"] or "")
    )
    limit = ranking["limit"]
    start = (ranking["page"] - 1) * limit
    selected = list(islice(matches, start, start + limit + 1))
    page = [
        {**row, "rank": rank, "share_pct": _share(row[metric], summary["totals"][metric])}
        for rank, row in selected[:limit]
    ]
    board = {**ranking, "status": "ready", "has_next": len(selected) > limit, "rows": page}
    return {**summary, "leaderboard": board}
