"""Compact public regime snapshot for agent consumers."""

from __future__ import annotations

import math
import sqlite3
import time
from concurrent.futures import Future, ThreadPoolExecutor, wait
from contextlib import closing
from datetime import datetime, timedelta, timezone
from threading import Lock
from typing import Any, Dict, List, Optional

import db
import risk_gate_services
from observability import _read_only_database, collection_status
from vault_services import build_vaults_overview

WAIT_SECONDS = 0.8
_SUCCESS_TTL = 30.0
_ERROR_TTL = 5.0
_COINS = ("HYPE", "BTC")
# Worker threads start lazily on first submit, never during Gunicorn preload.
_EXECUTOR = ThreadPoolExecutor(max_workers=3, thread_name_prefix="agent-regime")
_job_lock = Lock()
_jobs: Dict[str, Future] = {}


def _section(status="ok", error=None, **values) -> Dict[str, Any]:
    return dict(status=status, error=error, checked_at=int(time.time()), **values)


def _clean_number(value: Any, digits: Optional[int] = 2) -> Optional[float]:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(parsed):
        return None
    if digits is None:
        return parsed
    return round(parsed, digits)


def _clean_int(value: Any) -> Optional[int]:
    try:
        parsed = int(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return parsed


def _clean_text(value: Any) -> Optional[str]:
    if value is None:
        return None
    text = str(value).strip()
    return text or None

def open_assets(conn: sqlite3.Connection, now: int) -> List[Dict[str, Any]]:
    rows = conn.execute(
        """
        WITH open_assets AS (
            SELECT
                symbol,
                chain_id,
                notional_f AS notional_f,
                premium_f AS premium_f,
                CASE WHEN is_put = 1 THEN notional_f ELSE 0 END AS put_notional_f,
                CASE WHEN is_put = 1 THEN 0 ELSE notional_f END AS call_notional_f,
                expiry,
                MIN(expiry) OVER (PARTITION BY symbol, chain_id) AS next_expiry
            FROM trades
            WHERE created_at <= ?
              AND expiry > ?
              AND outcome IS NULL
              AND TRIM(COALESCE(symbol, '')) <> ''
        )
        SELECT
            symbol,
            chain_id,
            CASE WHEN COUNT(notional_f) = COUNT(*) THEN SUM(notional_f) END AS notional_usd,
            CASE WHEN COUNT(premium_f) = COUNT(*) THEN SUM(premium_f) END AS premium_usd,
            SUM(put_notional_f) AS put_notional_usd,
            SUM(call_notional_f) AS call_notional_usd,
            MIN(next_expiry) AS next_expiry,
            SUM(CASE WHEN expiry = next_expiry THEN notional_f ELSE 0 END) AS next_expiry_notional_usd
        FROM open_assets
        GROUP BY symbol, chain_id
        ORDER BY SUM(notional_f) DESC, chain_id ASC, symbol ASC
        """,
        (now, now),
    ).fetchall()
    compact: List[Dict[str, Any]] = []
    for row in rows:
        notional = _clean_number(row["notional_usd"], None)
        next_notional = _clean_number(row["next_expiry_notional_usd"], None) if notional is not None else None
        pct = None
        if notional not in (None, 0) and next_notional is not None:
            pct = _clean_number((next_notional / notional) * 100.0, 2)
        compact.append({
            "symbol": _clean_text(row["symbol"]),
            "chain_id": _clean_int(row["chain_id"]),
            "notional_usd": _clean_number(notional),
            "premium_usd": _clean_number(row["premium_usd"]),
            "put_notional_usd": _clean_number(row["put_notional_usd"]) if notional is not None else None,
            "call_notional_usd": _clean_number(row["call_notional_usd"]) if notional is not None else None,
            "next_expiry": _clean_int(row["next_expiry"]),
            "next_expiry_notional_usd": _clean_number(next_notional),
            "next_expiry_pct": pct,
        })
    return compact


def _archive():
    fresh = _section("unavailable", "Collector unavailable", synced_through=None,
                     latest_trade_at=None, recorded_trades=None)
    assets = _section("unavailable", "Open book unavailable", rows=None)
    try:
        with closing(_read_only_database(db.DB_PATH)) as conn:
            conn.execute("BEGIN")
            now = int(time.time())
            info = collection_status(conn, now=now)
            issue = None if info["status"] == "ok" else "Collector stale, incomplete or unknown"
            fresh = _section(info["status"], issue, **info["history"])
            rows = open_assets(conn, now)
            if any(r["notional_usd"] is None or r["premium_usd"] is None for r in rows):
                issue = "Incomplete open book values"
            assets = _section("degraded" if issue else "ok", issue, rows=rows)
    except (sqlite3.Error, OSError, ValueError):
        # Preserve known freshness if the open-book query alone failed.
        pass
    return fresh, assets


def _sanitize_metrics(metrics: Any) -> Dict[str, Optional[float]]:
    metrics = metrics if isinstance(metrics, dict) else {}
    return {
        "close": _clean_number(metrics.get("close"), 4),
        "return_1d_pct": _clean_number(metrics.get("return_1d_pct"), 2),
        "abs_return_1d_pct": _clean_number(metrics.get("abs_return_1d_pct"), 2),
        "return_3d_pct": _clean_number(metrics.get("return_3d_pct"), 2),
        "abs_return_3d_pct": _clean_number(metrics.get("abs_return_3d_pct"), 2),
        "rv_3d": _clean_number(metrics.get("rv_3d"), 2),
        "rv_7d": _clean_number(metrics.get("rv_7d"), 2),
        "rv_30d": _clean_number(metrics.get("rv_30d"), 2),
    }


def _build_clearance_asset(asset):
    board = risk_gate_services.build_clearance_board(assets=[asset])
    entries = [dict(asset=asset, strategy=e["strategy"], overall=e["overall"],
                    as_of_date=e["as_of_date"], metrics=_sanitize_metrics(e["metrics"]))
               for e in board["entries"]]
    date = entries[0]["as_of_date"]
    if not date or any(None in e["metrics"].values() for e in entries):
        return _section("unavailable", "Incomplete candle metrics", as_of_date=date)
    yesterday = (datetime.now(timezone.utc) - timedelta(days=1)).date().isoformat()
    if date != yesterday:
        return _section("stale", "Latest completed UTC candle missing", as_of_date=date, entries=entries)
    return _section(as_of_date=date, entries=entries)


def _compact_operating_range(raw: Any) -> Dict[str, Any]:
    raw = raw if isinstance(raw, dict) else {}
    return {
        "zone": _clean_text(raw.get("zone")),
        "target_price": _clean_number(raw.get("target_price"), 4),
        "effective_entry": _clean_number(raw.get("effective_entry"), 4),
        "spot_price": _clean_number(raw.get("spot_price"), 4),
        "pause_ceiling_price": _clean_number(raw.get("pause_ceiling_price"), 4),
    }


def _compact_pool(pool: Any) -> Dict[str, Any]:
    pool = pool if isinstance(pool, dict) else {}
    state = pool.get("state") if isinstance(pool.get("state"), dict) else {}
    capital = pool.get("capital") if isinstance(pool.get("capital"), dict) else {}
    cycle = pool.get("active_cycle") if isinstance(pool.get("active_cycle"), dict) else {}
    capital_verified = state.get("onchain_verified") and state.get("capital_verified")
    fill_count = _clean_int(cycle.get("fill_count")) or 0

    deposit_cap = _clean_number(capital.get("deposit_cap_usdc"))
    active_tvl = _clean_number(capital.get("active_tvl_usdc"))
    pending = _clean_number(capital.get("pending_deposits_usdc"))
    free_usdc = _clean_number(capital.get("idle_usdc"))
    capacity = None
    if deposit_cap and deposit_cap > 0 and active_tvl is not None and pending is not None:
        capacity = _clean_number(max(0, deposit_cap - active_tvl - pending))
    net_apr = _clean_number(cycle.get("weighted_net_apr"))
    cycle_net_premium = _clean_number(cycle.get("net_premium_usdc"))
    if fill_count <= 0:
        cycle_net_premium = None

    corridor = _compact_operating_range(pool.get("operating_range"))
    problems = []
    if not capital_verified:
        deposit_cap = free_usdc = capacity = None
    if free_usdc is None or capacity is None:
        problems.append("RPC capital or capacity unverified")
    if fill_count <= 0:
        net_apr = None
    if net_apr is None or cycle_net_premium is None:
        problems.append("Missing cycle yield or fills")
    if None in corridor.values() or corridor["zone"] == "unknown":
        problems.append("Incomplete operating range")
    if not state.get("vault_mode"):
        problems.append("Missing vault mode")
    return {
        "status": "degraded" if problems else "ok",
        "error": "; ".join(problems) or None,
        "chain_id": _clean_int(pool.get("chain_id")),
        "address": _clean_text(pool.get("address")),
        "underlying": _clean_text(pool.get("underlying")),
        "state": _clean_text(state.get("vault_mode")),
        "block_number": _clean_int(state.get("block_number")),
        "deposit_cap_usdc": deposit_cap,
        "capacity_usdc": capacity,
        "free_usdc": free_usdc,
        "net_apr_pct": net_apr,
        "cycle_net_premium_usdc": cycle_net_premium,
        "expiry": _clean_int(cycle.get("expiry")),
        "operating_range": corridor,
    }


def _build_accumulator():
    overview = build_vaults_overview(include_directory=False)
    if not isinstance(overview.get("accumulators"), list):
        raise ValueError("Missing pool list")
    pools = [_compact_pool(pool) for pool in overview["accumulators"]]
    fetched_at = _clean_int(overview.get("fetched_at"))
    status, error = "ok", None
    if overview.get("stale"):
        status, error = "stale", "Cached pools; upstream refresh failed"
    elif fetched_at is None or any(pool["error"] for pool in pools):
        status, error = "degraded", "Incomplete pool observations; inspect pool errors"
    active = sum(p["state"] == "Normal" for p in pools) if all(p["state"] for p in pools) else None
    return _section(status, error, fetched_at=fetched_at, pools=pools, active_pools=active)


def _refresh(key):
    try:
        result = _build_accumulator() if key == "accumulator" else _build_clearance_asset(key)
    except Exception:
        result = _section("unavailable", "Upstream data unavailable")
    ttl = _SUCCESS_TTL if result["status"] == "ok" else _ERROR_TTL
    return time.monotonic() + ttl, result


def _refresh_jobs():
    # Each future doubles as the TTL cache. Expiry starts at completion, even
    # if the caller already timed out. Never replace a running job.
    with _job_lock:
        for key in (*_COINS, "accumulator"):
            job = _jobs.get(key)
            if job is None or (job.done() and job.result()[0] <= time.monotonic()):
                _jobs[key] = _EXECUTOR.submit(_refresh, key)
        return _jobs.copy()


def build_regime():
    deadline = time.monotonic() + WAIT_SECONDS
    jobs = _refresh_jobs()
    fresh, assets = _archive()
    wait(jobs.values(), timeout=max(0, deadline - time.monotonic()))
    sections: Dict[str, Dict[str, Any]] = {
        key: job.result()[1] if job.done() else _section("pending", "Refresh in progress")
        for key, job in jobs.items()
    }
    accumulator = {"pools": None, "active_pools": None, "fetched_at": None, "roll_utc": "Friday 08:00",
                   **sections.pop("accumulator")}
    entries = [entry for part in sections.values() for entry in part.get("entries", [])]
    statuses = {part["status"] for part in sections.values()}
    status = next(iter(statuses)) if len(statuses) == 1 else "degraded"
    by_asset = {coin: {k: v for k, v in part.items() if k != "entries"} for coin, part in sections.items()}
    clearance = _section(status, None if status == "ok" else "Check individual candle sources",
                         entries=entries or None, by_asset=by_asset)
    clocks = {
        "freshness": {k: fresh[k] for k in ("checked_at", "synced_through", "latest_trade_at")},
        "assets": {"checked_at": assets["checked_at"], "synced_through": fresh["synced_through"]},
        "clearance": {"checked_at": clearance["checked_at"],
                      "as_of_dates": {coin: part.get("as_of_date") for coin, part in sections.items()}},
        "accumulator": {k: accumulator[k] for k in ("checked_at", "fetched_at")},
    }
    return dict(success=True, schema_version="1.0", generated_at=int(time.time()),
                freshness=fresh, assets=assets, clearance=clearance, accumulator=accumulator,
                source_clocks=clocks, caveats=[
                    "Recorded open strike notional and gross premium in USD; not a quote or profit.",
                    "Completed UTC candles; annualized RV and log moves in %. No DTE gate; BTC thresholds provisional.",
                    "Normal pools count as active. Net APR excludes exercise P&L; pause ceilings are estimates.",
                    "Check each status and clock. Null is unknown; retry pending sections after a few seconds.",
                ])
