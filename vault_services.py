"""Data fetching, on-chain reads, and transparent analytics for Rysk V8 Vaults & Accumulators."""

from __future__ import annotations

import logging
import math
import threading
import time
from contextlib import closing
from typing import Any, Dict, List, Optional, Tuple

import requests

from db import get_db
from hyperliquid_client import get_current_price

logger = logging.getLogger(__name__)

PREMIUM_API_BASE = "https://premium.rysk.finance"
HYPEREVM_RPC_URL = "https://rpc.hyperliquid.xyz/evm"
REQUEST_TIMEOUT = 10
RPC_TIMEOUT = 8
CACHE_TTL_SECONDS = 60
MAX_SNAPSHOT_PAGES = 20

# Precomputed 4-byte selectors for PhysicalLiquidityPool view functions (zero-arg calls)
POOL_SELECTORS = {
    "epoch": "0x900cf0cf",
    "depositMode": "0xb75de7ae",
    "isWhitelistEnabled": "0x184d69ab",
    "totalSupply": "0x18160ddd",
    "secondaryCollateralAllocated": "0xf95ce292",
    "getAvailableSecondary": "0xd3db113b",
    "pendingDepositsSecondary": "0xe4940944",
    "depositCapSecondary": "0xc6c3524b",
    "minSecondaryDeposit": "0x817c0389",
    "pendingWithdrawals": "0xbeca03d5",
    "accumulatedProtocolFeesSecondary": "0x0e013b15",
    "accumulatedCuratorFeesSecondary": "0x4be0499a",
}

DEPOSIT_MODE_LABELS = {
    0: "Both",
    1: "Primary Only",
    2: "USDC Only",
    3: "Closed / Exit",
}

EXPLORER_BY_CHAIN = {
    999: "https://hyperevmscan.io",
    1: "https://etherscan.io",
}

CHAIN_LABELS = {
    999: "HyperEVM",
    1: "Ethereum",
}

_cache_lock = threading.Lock()
_overview_cache: Dict[str, Any] = {"ts": 0.0, "payload": None}


def _safe_int(val: Any, default: int = 0) -> int:
    try:
        return int(val)
    except (TypeError, ValueError):
        return default


def _safe_float(val: Any, default: Optional[float] = None) -> Optional[float]:
    try:
        out = float(val)
        return out if math.isfinite(out) else default
    except (TypeError, ValueError):
        return default


def _http_get_json(url: str, timeout: int = REQUEST_TIMEOUT) -> Any:
    resp = requests.get(
        url,
        headers={"User-Agent": "RyskIntelligence/1.0"},
        timeout=timeout,
    )
    resp.raise_for_status()
    return resp.json()


def _rpc_eth_call(contract_address: str, selector: str, rpc_url: str = HYPEREVM_RPC_URL) -> Optional[int]:
    payload = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "eth_call",
        "params": [{"to": contract_address, "data": selector}, "latest"],
    }
    resp = requests.post(
        rpc_url,
        json=payload,
        headers={"Content-Type": "application/json", "User-Agent": "RyskIntelligence/1.0"},
        timeout=RPC_TIMEOUT,
    )
    resp.raise_for_status()
    data = resp.json()
    if "error" in data or not data.get("result") or data["result"] == "0x":
        return None
    return int(data["result"], 16)


def fetch_onchain_pool_state(address: str, chain_id: int) -> Dict[str, Any]:
    """Read live PhysicalLiquidityPool state via JSON-RPC batch call (HyperEVM)."""
    if chain_id != 999:
        return {"available": False, "source": "rpc_skipped_non_hyperevm"}

    batch = [
        {
            "jsonrpc": "2.0",
            "id": idx + 1,
            "method": "eth_call",
            "params": [{"to": address, "data": sel}, "latest"],
        }
        for idx, sel in enumerate(POOL_SELECTORS.values())
    ]
    batch.append({"jsonrpc": "2.0", "id": 999, "method": "eth_blockNumber", "params": []})

    try:
        resp = requests.post(
            HYPEREVM_RPC_URL,
            json=batch,
            headers={"Content-Type": "application/json", "User-Agent": "RyskIntelligence/1.0"},
            timeout=RPC_TIMEOUT,
        )
        resp.raise_for_status()
        results = resp.json()
        by_id = {item.get("id"): item.get("result") for item in results if isinstance(item, dict)}

        def decode_uint(idx: int) -> Optional[int]:
            raw = by_id.get(idx + 1)
            if not raw or raw == "0x":
                return None
            return int(raw, 16)

        keys = list(POOL_SELECTORS.keys())
        vals = {keys[i]: decode_uint(i) for i in range(len(keys))}
        block_hex = by_id.get(999)
        block_number = int(block_hex, 16) if block_hex and block_hex != "0x" else None

        if all(v is None for v in vals.values()):
            return {"available": False, "source": "rpc_empty"}

        mode_code = vals["depositMode"]
        return {
            "available": True,
            "block_number": block_number,
            "epoch": vals["epoch"],
            "deposit_mode_code": mode_code,
            "deposit_mode": DEPOSIT_MODE_LABELS.get(mode_code, f"Mode {mode_code}") if mode_code is not None else None,
            "whitelist_enabled": bool(vals["isWhitelistEnabled"]) if vals["isWhitelistEnabled"] is not None else None,
            "total_supply_shares": vals["totalSupply"] / 1e18 if vals["totalSupply"] is not None else None,
            "secondary_collateral_allocated": vals["secondaryCollateralAllocated"] / 1e6 if vals["secondaryCollateralAllocated"] is not None else None,
            "available_secondary": vals["getAvailableSecondary"] / 1e6 if vals["getAvailableSecondary"] is not None else None,
            "pending_deposits_secondary": vals["pendingDepositsSecondary"] / 1e6 if vals["pendingDepositsSecondary"] is not None else None,
            "deposit_cap_secondary": vals["depositCapSecondary"] / 1e6 if vals["depositCapSecondary"] is not None else None,
            "min_secondary_deposit": vals["minSecondaryDeposit"] / 1e6 if vals["minSecondaryDeposit"] is not None else None,
            "pending_withdrawals_shares": vals["pendingWithdrawals"] / 1e18 if vals["pendingWithdrawals"] is not None else None,
            "protocol_fees_secondary": vals["accumulatedProtocolFeesSecondary"] / 1e6 if vals["accumulatedProtocolFeesSecondary"] is not None else None,
            "curator_fees_secondary": vals["accumulatedCuratorFeesSecondary"] / 1e6 if vals["accumulatedCuratorFeesSecondary"] is not None else None,
        }
    except Exception as exc:
        logger.warning("On-chain HyperEVM read failed for %s: %s", address, exc)
        return {"available": False, "error": str(exc)}


def fetch_all_snapshots(chain_id: int, address: str) -> List[Dict[str, Any]]:
    """Paginate through /api/{chainId}/{address}/snapshots until exhausted."""
    rows: List[Dict[str, Any]] = []
    seen_keys = set()
    for page in range(1, MAX_SNAPSHOT_PAGES + 1):
        url = f"{PREMIUM_API_BASE}/api/{chain_id}/{address}/snapshots?page={page}"
        batch = _http_get_json(url)
        if not isinstance(batch, list) or not batch:
            break
        added = 0
        for item in batch:
            key = (item.get("block"), item.get("txHash"), item.get("action"), item.get("quantity"), item.get("premium"))
            if key not in seen_keys:
                seen_keys.add(key)
                rows.append(item)
                added += 1
        if len(batch) < 50 or added == 0:
            break
    rows.sort(key=lambda r: (_safe_int(r.get("timestamp")), _safe_int(r.get("block"))))
    return rows


def classify_pool(pool: Dict[str, Any], positions: List[Dict[str, Any]], snapshots: List[Dict[str, Any]]) -> str:
    """Transparently classify pools so unfunded shells or internal tests never inflate metrics."""
    name_lower = str(pool.get("name") or "").lower()
    if pool.get("accumulator"):
        return "accumulator"
    if "internal" in name_lower:
        return "internal_test"
    if positions:
        return "active_institutional"
    if snapshots:
        return "historical_institutional"
    return "unfunded_shell"


def infer_underlying_ticker(pool: Dict[str, Any], positions: List[Dict[str, Any]]) -> str:
    if positions:
        sym = str(positions[0].get("UnderlyingSymbol") or "")
        if sym:
            return sym[1:] if sym.startswith("W") and len(sym) > 3 else sym
    name = str(pool.get("name") or "").upper()
    for ticker in ("HYPE", "ETH", "BTC", "SOL", "COIN", "SPY"):
        if ticker in name:
            return ticker
    return "HYPE"


def query_manual_csp_benchmark(underlying: str, days: int = 30, now_ts: Optional[int] = None) -> Dict[str, Any]:
    """Compare Accumulator APR against manual cash-secured puts recorded in Rysk's local SQLite DB."""
    now = int(now_ts or time.time())
    cutoff = now - days * 86400
    symbols = [underlying.upper(), f"W{underlying.upper()}"]
    placeholders = ",".join("?" for _ in symbols)
    try:
        with closing(get_db()) as conn:
            rows = conn.execute(
                f"""
                SELECT notional_f, premium_f, apr_f, created_at, expiry, strike_f
                FROM trades
                WHERE is_put = 1
                  AND UPPER(symbol) IN ({placeholders})
                  AND created_at >= ?
                  AND notional_f > 0
                """,
                (*symbols, cutoff),
            ).fetchall()
    except Exception as exc:
        logger.warning("Manual CSP benchmark query failed: %s", exc)
        return {"available": False, "window_days": days, "trade_count": 0}

    if not rows:
        return {"available": False, "window_days": days, "trade_count": 0}

    aprs: List[float] = []
    weighted_num = 0.0
    weighted_den = 0.0
    total_notional = 0.0
    total_premium = 0.0
    dte_weighted = 0.0
    dte_den = 0.0

    for row in rows:
        notional = _safe_float(row["notional_f"], 0.0) or 0.0
        premium = _safe_float(row["premium_f"], 0.0) or 0.0
        apr = _safe_float(row["apr_f"])
        created = _safe_int(row["created_at"])
        expiry = _safe_int(row["expiry"])
        dte = max(0.0, (expiry - created) / 86400.0) if expiry > created else None

        total_notional += notional
        total_premium += premium
        if dte is not None and dte > 0:
            dte_weighted += dte * notional
            dte_den += notional
            if apr is None and notional > 0:
                apr = (premium / notional) * (365.0 / dte) * 100.0
        if apr is not None and 0 < apr < 5000:
            aprs.append(apr)
            weight = notional * (dte if dte and dte > 0 else 14.0)
            weighted_num += apr * weight
            weighted_den += weight

    aprs.sort()
    median_apr = None
    if aprs:
        mid = len(aprs) // 2
        median_apr = aprs[mid] if len(aprs) % 2 == 1 else (aprs[mid - 1] + aprs[mid]) / 2.0

    return {
        "available": bool(aprs),
        "underlying": underlying.upper(),
        "window_days": days,
        "trade_count": len(rows),
        "total_notional": round(total_notional, 2),
        "total_premium": round(total_premium, 2),
        "weighted_apr": round(weighted_num / weighted_den, 2) if weighted_den > 0 else None,
        "median_apr": round(median_apr, 2) if median_apr is not None else None,
        "avg_dte": round(dte_weighted / dte_den, 1) if dte_den > 0 else None,
    }


def analyze_accumulator_vault(
    pool: Dict[str, Any],
    balances: List[Dict[str, Any]],
    positions: List[Dict[str, Any]],
    snapshots: List[Dict[str, Any]],
    epoch_prices: List[Dict[str, Any]],
    onchain: Dict[str, Any],
    spot_price: Optional[float],
    manual_benchmark: Dict[str, Any],
    now_ts: Optional[int] = None,
) -> Dict[str, Any]:
    """Build complete, transparent analytics payload for an Accumulator vault."""
    now = int(now_ts or time.time())
    chain_id = _safe_int(pool.get("chainId"), 999)
    address = str(pool.get("address") or "")
    underlying = infer_underlying_ticker(pool, positions)
    target_strike = _safe_float(pool.get("strike"))
    period_days = _safe_int(pool.get("period"), 14)
    min_apr = _safe_float(pool.get("minApr"), 5.0)

    # Idle balances from /balances
    idle_usdc = 0.0
    idle_primary = 0.0
    for bal in balances or []:
        sym = str(bal.get("symbol") or "").upper()
        raw = _safe_int(bal.get("balance"))
        if "USD" in sym:
            idle_usdc = raw / 1e6
        else:
            idle_primary = raw / 1e18

    # Open option positions from /positions
    parsed_positions: List[Dict[str, Any]] = []
    open_notional = 0.0
    open_contracts = 0.0
    next_expiry = None
    active_strike = target_strike
    owner_totals: Dict[str, float] = {}

    for pos in positions or []:
        strike = _safe_int(pos.get("strike")) / 1e8
        qty = _safe_int(pos.get("balance")) / 1e8
        expiry = _safe_int(pos.get("expiry"))
        notional = strike * qty
        open_notional += notional
        open_contracts += qty
        if expiry and (next_expiry is None or expiry < next_expiry):
            next_expiry = expiry
        if strike > 0:
            active_strike = strike

        owners_parsed = []
        for owner in pos.get("owners") or []:
            acct = str(owner.get("account") or "")
            o_qty = _safe_int(owner.get("balance")) / 1e8
            if acct and o_qty > 0:
                owner_totals[acct] = owner_totals.get(acct, 0.0) + o_qty
                owners_parsed.append({
                    "account": acct,
                    "short_account": f"{acct[:6]}…{acct[-4:]}" if len(acct) > 12 else acct,
                    "contracts": round(o_qty, 4),
                    "notional": round(o_qty * strike, 2),
                    "share_pct": round((o_qty / qty) * 100.0, 2) if qty > 0 else 0.0,
                })
        owners_parsed.sort(key=lambda o: o["contracts"], reverse=True)

        parsed_positions.append({
            "symbol": pos.get("symbol") or "",
            "is_put": bool(pos.get("isPut")),
            "strike": round(strike, 4),
            "contracts": round(qty, 4),
            "notional": round(notional, 2),
            "expiry": expiry,
            "dte_days": round(max(0.0, (expiry - now) / 86400.0), 2) if expiry else None,
            "underlying_symbol": pos.get("UnderlyingSymbol") or underlying,
            "collateral_symbol": pos.get("CollateralSymbol") or "USDC",
            "owners": owners_parsed,
        })

    # Share price history from /epoch-prices
    epoch_prices_sorted = sorted(epoch_prices or [], key=lambda e: _safe_int(e.get("epoch")))
    latest_usd_per_share = _safe_float(epoch_prices_sorted[-1].get("usdPerShare")) if epoch_prices_sorted else None
    pps_series = [
        {
            "epoch": _safe_int(ep.get("epoch")),
            "timestamp": _safe_int(ep.get("blockTimestamp") or ep.get("executedAt") or ep.get("priceSetAt")),
            "usd_per_share": round(_safe_float(ep.get("usdPerShare"), 0.0) or 0.0, 6),
            "primary_usd_price": round(_safe_float(ep.get("primaryUsdPrice"), 0.0) or 0.0, 4),
        }
        for ep in epoch_prices_sorted
        if _safe_float(ep.get("usdPerShare")) is not None
    ]

    # Snapshots analysis: TVL series, option fills, cumulative premiums, current cycle fills
    tvl_series: List[Dict[str, Any]] = []
    premium_series: List[Dict[str, Any]] = []
    ledger_events: List[Dict[str, Any]] = []
    option_fills: List[Dict[str, Any]] = []

    cum_net_premium = 0.0
    cum_gross_premium = 0.0
    deposit_event_count = 0
    withdraw_init_count = 0
    latest_epoch_in_snaps = 0
    last_tvl_from_snaps = 0.0

    for snap in snapshots or []:
        action = str(snap.get("action") or "")
        ts = _safe_int(snap.get("timestamp"))
        ep = _safe_int(snap.get("epoch"))
        latest_epoch_in_snaps = max(latest_epoch_in_snaps, ep)
        tvl_usdc = _safe_int(snap.get("tvlSecondary")) / 1e6
        if tvl_usdc > 0:
            last_tvl_from_snaps = tvl_usdc

        if action == "DEPOSIT":
            deposit_event_count += 1
        elif action == "INITIATE_WITHDRAW":
            withdraw_init_count += 1

        if tvl_usdc > 0 and action in ("EPOCH", "OPTION_OPENED", "SETTLE"):
            if not tvl_series or abs(tvl_series[-1]["tvl_usdc"] - tvl_usdc) > 0.01 or ts - tvl_series[-1]["timestamp"] >= 3600:
                tvl_series.append({
                    "timestamp": ts,
                    "epoch": ep,
                    "action": action,
                    "tvl_usdc": round(tvl_usdc, 2),
                })

        if action == "OPTION_OPENED":
            net_prem = _safe_int(snap.get("premium")) / 1e6
            gross_prem = _safe_int(snap.get("totalPremium")) / 1e6
            qty = _safe_int(snap.get("quantity")) / 1e8
            strike = _safe_int(snap.get("strike")) / 1e8
            apr = _safe_float(snap.get("apr"), 0.0) or 0.0
            notional = qty * strike
            fee_usdc = max(0.0, gross_prem - net_prem)
            cum_net_premium += net_prem
            cum_gross_premium += gross_prem

            fill = {
                "timestamp": ts,
                "epoch": ep,
                "action": action,
                "strike": round(strike, 4),
                "contracts": round(qty, 4),
                "notional": round(notional, 2),
                "net_premium": round(net_prem, 2),
                "gross_premium": round(gross_prem, 2),
                "protocol_fee": round(fee_usdc, 2),
                "apr": round(apr, 2),
                "expiry": _safe_int(snap.get("expiry")),
                "tx_hash": snap.get("txHash") or "",
            }
            option_fills.append(fill)
            premium_series.append({
                "timestamp": ts,
                "epoch": ep,
                "cum_net_premium": round(cum_net_premium, 2),
                "cum_gross_premium": round(cum_gross_premium, 2),
                "fill_apr": round(apr, 2),
            })
            ledger_events.append(fill)
        elif action in ("EPOCH", "SETTLE", "INITIATE_WITHDRAW"):
            ledger_events.append({
                "timestamp": ts,
                "epoch": ep,
                "action": action,
                "tvl_usdc": round(tvl_usdc, 2),
                "tx_hash": snap.get("txHash") or "",
            })

    # Reconcile live capital numbers: prefer on-chain RPC when available, fallback to API
    locked_usdc = onchain.get("secondary_collateral_allocated") if onchain.get("available") and onchain.get("secondary_collateral_allocated") is not None else open_notional
    avail_usdc = onchain.get("available_secondary") if onchain.get("available") and onchain.get("available_secondary") is not None else idle_usdc
    active_tvl_usdc = locked_usdc + avail_usdc
    if active_tvl_usdc <= 0 and last_tvl_from_snaps > 0:
        active_tvl_usdc = last_tvl_from_snaps

    pending_deposits_usdc = onchain.get("pending_deposits_secondary") if onchain.get("available") else None
    deposit_cap_usdc = onchain.get("deposit_cap_secondary") if onchain.get("available") else None
    total_shares = onchain.get("total_supply_shares") if onchain.get("available") else None
    implied_nav_per_share = (
        round(active_tvl_usdc / total_shares, 4)
        if total_shares and total_shares > 0 and active_tvl_usdc > 0
        else latest_usd_per_share
    )
    pending_withdraw_shares = onchain.get("pending_withdrawals_shares") if onchain.get("available") else None
    nav_ref = implied_nav_per_share if implied_nav_per_share is not None else latest_usd_per_share
    pending_withdraw_usdc = (
        round(pending_withdraw_shares * nav_ref, 2)
        if pending_withdraw_shares is not None and nav_ref is not None
        else None
    )
    net_queued_flow_usdc = (
        round((pending_deposits_usdc or 0.0) - (pending_withdraw_usdc or 0.0), 2)
        if pending_deposits_usdc is not None and pending_withdraw_usdc is not None
        else None
    )

    cap_active_pct = round((active_tvl_usdc / deposit_cap_usdc) * 100.0, 2) if deposit_cap_usdc else None
    cap_committed_pct = (
        round(((active_tvl_usdc + (pending_deposits_usdc or 0.0)) / deposit_cap_usdc) * 100.0, 2)
        if deposit_cap_usdc
        else None
    )
    utilization_pct = round((locked_usdc / active_tvl_usdc) * 100.0, 2) if active_tvl_usdc > 0 else 0.0

    # Active cycle fills (most recent epoch that has OPTION_OPENED fills, matching active expiry if present)
    active_cycle_fills = [
        f for f in option_fills
        if (next_expiry and f.get("expiry") == next_expiry)
    ]
    if not active_cycle_fills and option_fills:
        latest_fill_epoch = max(f["epoch"] for f in option_fills)
        active_cycle_fills = [f for f in option_fills if f["epoch"] == latest_fill_epoch]

    cycle_notional = sum(f["notional"] for f in active_cycle_fills)
    cycle_contracts = sum(f["contracts"] for f in active_cycle_fills)
    cycle_net_premium = sum(f["net_premium"] for f in active_cycle_fills)
    cycle_gross_premium = sum(f["gross_premium"] for f in active_cycle_fills)
    cycle_fee = max(0.0, cycle_gross_premium - cycle_net_premium)
    cycle_weighted_net_apr = (
        round(sum(f["apr"] * f["notional"] for f in active_cycle_fills) / cycle_notional, 2)
        if cycle_notional > 0
        else None
    )
    fee_rate_pct = round((cycle_fee / cycle_gross_premium) * 100.0, 2) if cycle_gross_premium > 0 else 10.0
    cycle_weighted_gross_apr = (
        round(cycle_weighted_net_apr / (1.0 - fee_rate_pct / 100.0), 2)
        if cycle_weighted_net_apr is not None and fee_rate_pct < 100
        else None
    )
    cycle_yield_pct = round((cycle_net_premium / cycle_notional) * 100.0, 3) if cycle_notional > 0 else None
    net_premium_per_unit = round(cycle_net_premium / cycle_contracts, 4) if cycle_contracts > 0 else None
    breakeven_price = (
        round(active_strike - net_premium_per_unit, 4)
        if active_strike is not None and net_premium_per_unit is not None
        else None
    )

    # Distance to strike / moneyness vs live spot
    otm_cushion_pct = None
    in_the_money = None
    if spot_price and active_strike:
        otm_cushion_pct = round(((spot_price - active_strike) / spot_price) * 100.0, 2)
        in_the_money = spot_price < active_strike

    # Infer human-readable vault mode per Rysk Accumulator docs
    if idle_primary > 0.01:
        vault_mode = "Exit (Assigned)"
        vault_mode_tone = "exit"
    elif parsed_positions:
        vault_mode = "Normal (Put-Writing)"
        vault_mode_tone = "normal"
    else:
        vault_mode = "Paused / Idle"
        vault_mode_tone = "paused"

    protocol_fees_onchain = onchain.get("protocol_fees_secondary") if onchain.get("available") else None
    protocol_fees_total = (
        protocol_fees_onchain
        if protocol_fees_onchain is not None
        else round(cum_gross_premium - cum_net_premium, 2)
    )
    # Illustrative annualized protocol fee run-rate at current active cycle pace
    illustrative_annual_fee_runrate = (
        round(cycle_fee * (365.0 / max(1, period_days)), 2)
        if cycle_fee > 0
        else None
    )

    # Counterparty concentration summary
    mm_breakdown = []
    if open_contracts > 0:
        for acct, qty in sorted(owner_totals.items(), key=lambda x: x[1], reverse=True):
            mm_breakdown.append({
                "account": acct,
                "short_account": f"{acct[:6]}…{acct[-4:]}" if len(acct) > 12 else acct,
                "contracts": round(qty, 4),
                "notional": round(qty * (active_strike or 0.0), 2),
                "share_pct": round((qty / open_contracts) * 100.0, 2),
            })

    # Spread vs manual Rysk CSP benchmark
    benchmark_spread_pp = None
    if cycle_weighted_net_apr is not None and manual_benchmark.get("weighted_apr") is not None:
        benchmark_spread_pp = round(cycle_weighted_net_apr - manual_benchmark["weighted_apr"], 2)

    explorer = EXPLORER_BY_CHAIN.get(chain_id, "https://hyperevmscan.io")
    ledger_events_desc = list(reversed(ledger_events))[:40]

    return {
        "address": address,
        "chain_id": chain_id,
        "chain_label": CHAIN_LABELS.get(chain_id, f"Chain {chain_id}"),
        "name": pool.get("name") or "Accumulator Vault",
        "description": pool.get("description") or "",
        "underlying": underlying,
        "collateral": "USDC",
        "app_url": f"https://app.rysk.finance/accumulator/{chain_id}/{address}/",
        "explorer_url": f"{explorer}/address/{address}",
        "explorer_tx_base": f"{explorer}/tx/",
        "params": {
            "target_strike": active_strike,
            "period_days": period_days,
            "min_apr_floor": min_apr,
            "performance_fee_pct": fee_rate_pct,
            "first_expiry": _safe_int(pool.get("firstExpiry")),
            "min_deposit_usdc": onchain.get("min_secondary_deposit") if onchain.get("available") else None,
            "whitelist_enabled": onchain.get("whitelist_enabled") if onchain.get("available") else None,
            "deposit_mode": onchain.get("deposit_mode") if onchain.get("available") else None,
        },
        "state": {
            "vault_mode": vault_mode,
            "vault_mode_tone": vault_mode_tone,
            "epoch": onchain.get("epoch") if onchain.get("available") and onchain.get("epoch") is not None else latest_epoch_in_snaps,
            "block_number": onchain.get("block_number") if onchain.get("available") else None,
            "onchain_verified": bool(onchain.get("available")),
            "total_shares": round(total_shares, 4) if total_shares is not None else None,
            "usd_per_share": round(latest_usd_per_share, 4) if latest_usd_per_share is not None else None,
            "implied_nav_per_share": round(implied_nav_per_share, 4) if implied_nav_per_share is not None else None,
        },
        "capital": {
            "active_tvl_usdc": round(active_tvl_usdc, 2),
            "locked_usdc": round(locked_usdc, 2),
            "idle_usdc": round(avail_usdc, 2),
            "idle_primary": round(idle_primary, 4),
            "utilization_pct": utilization_pct,
            "pending_deposits_usdc": round(pending_deposits_usdc, 2) if pending_deposits_usdc is not None else None,
            "pending_withdrawals_shares": round(pending_withdraw_shares, 4) if pending_withdraw_shares is not None else None,
            "pending_withdrawals_usdc": pending_withdraw_usdc,
            "net_queued_flow_usdc": net_queued_flow_usdc,
            "deposit_cap_usdc": round(deposit_cap_usdc, 2) if deposit_cap_usdc is not None else None,
            "cap_active_pct": cap_active_pct,
            "cap_committed_pct": cap_committed_pct,
            "deposit_event_count": deposit_event_count,
            "withdraw_request_count": withdraw_init_count,
        },
        "active_cycle": {
            "expiry": next_expiry,
            "dte_days": round(max(0.0, (next_expiry - now) / 86400.0), 2) if next_expiry else None,
            "strike": active_strike,
            "spot_price": round(spot_price, 4) if spot_price is not None else None,
            "otm_cushion_pct": otm_cushion_pct,
            "in_the_money": in_the_money,
            "open_contracts": round(open_contracts, 4),
            "open_notional": round(open_notional, 2),
            "fill_count": len(active_cycle_fills),
            "net_premium_usdc": round(cycle_net_premium, 2),
            "gross_premium_usdc": round(cycle_gross_premium, 2),
            "protocol_fee_usdc": round(cycle_fee, 2),
            "weighted_net_apr": cycle_weighted_net_apr,
            "weighted_gross_apr": cycle_weighted_gross_apr,
            "cycle_yield_pct": cycle_yield_pct,
            "net_premium_per_unit": net_premium_per_unit,
            "breakeven_price": breakeven_price,
            "fills": active_cycle_fills,
        },
        "economics": {
            "cumulative_net_premium_usdc": round(cum_net_premium, 2),
            "cumulative_gross_premium_usdc": round(cum_gross_premium, 2),
            "cumulative_protocol_fees_usdc": round(protocol_fees_total, 2),
            "illustrative_annual_fee_runrate_usdc": illustrative_annual_fee_runrate,
            "total_option_writes": len(option_fills),
        },
        "counterparties": mm_breakdown,
        "manual_benchmark": {
            **manual_benchmark,
            "spread_vs_manual_pp": benchmark_spread_pp,
        },
        "positions": parsed_positions,
        "series": {
            "tvl": tvl_series,
            "premium": premium_series,
            "pps": pps_series,
        },
        "ledger": ledger_events_desc,
    }


def _summarize_other_pool(pool: Dict[str, Any]) -> Dict[str, Any]:
    """Fetch lightweight status summary for non-accumulator Rysk V8/Premium pools."""
    cid = _safe_int(pool.get("chainId"), 999)
    addr = str(pool.get("address") or "")
    positions: List[Dict[str, Any]] = []
    snapshots: List[Dict[str, Any]] = []
    balances: List[Dict[str, Any]] = []
    try:
        positions = _http_get_json(f"{PREMIUM_API_BASE}/api/{cid}/{addr}/positions", timeout=8) or []
    except Exception:
        pass
    try:
        snapshots = _http_get_json(f"{PREMIUM_API_BASE}/api/{cid}/{addr}/snapshots?page=1", timeout=8) or []
    except Exception:
        pass
    try:
        balances = _http_get_json(f"{PREMIUM_API_BASE}/api/{cid}/{addr}/balances", timeout=8) or []
    except Exception:
        pass

    status = classify_pool(pool, positions, snapshots)
    open_notional = sum(
        (_safe_int(p.get("strike")) / 1e8) * (_safe_int(p.get("balance")) / 1e8)
        for p in positions
    )
    last_snap = snapshots[-1] if snapshots else {}
    explorer = EXPLORER_BY_CHAIN.get(cid, "https://etherscan.io")
    return {
        "address": addr,
        "chain_id": cid,
        "chain_label": CHAIN_LABELS.get(cid, f"Chain {cid}"),
        "name": pool.get("name") or "Unnamed Pool",
        "type": pool.get("type") or "",
        "status": status,
        "open_positions": len(positions),
        "open_notional": round(open_notional, 2),
        "snapshot_count": len(snapshots),
        "last_activity_ts": _safe_int(last_snap.get("timestamp")) or None,
        "balance_assets": [b.get("symbol") for b in balances if b.get("symbol")],
        "explorer_url": f"{explorer}/address/{addr}",
    }


def build_vaults_overview(force_refresh: bool = False) -> Dict[str, Any]:
    """Build full Rysk V8 Vaults & Accumulators overview payload with 60s TTL cache."""
    now = time.time()
    with _cache_lock:
        if (
            not force_refresh
            and _overview_cache["payload"] is not None
            and (now - _overview_cache["ts"]) < CACHE_TTL_SECONDS
        ):
            return _overview_cache["payload"]

    try:
        pools = _http_get_json(f"{PREMIUM_API_BASE}/api/pools")
        if not isinstance(pools, list):
            raise ValueError("Unexpected /api/pools response shape")
    except Exception as exc:
        with _cache_lock:
            if _overview_cache["payload"] is not None:
                stale = dict(_overview_cache["payload"])
                stale["stale"] = True
                stale["warning"] = f"Showing cached snapshot; upstream refresh failed: {exc}"
                return stale
        raise

    accumulators: List[Dict[str, Any]] = []
    other_pools: List[Dict[str, Any]] = []

    for pool in pools:
        cid = _safe_int(pool.get("chainId"), 999)
        addr = str(pool.get("address") or "")
        if pool.get("accumulator"):
            balances = _http_get_json(f"{PREMIUM_API_BASE}/api/{cid}/{addr}/balances") or []
            positions = _http_get_json(f"{PREMIUM_API_BASE}/api/{cid}/{addr}/positions") or []
            snapshots = fetch_all_snapshots(cid, addr)
            try:
                epoch_prices = _http_get_json(f"{PREMIUM_API_BASE}/api/{cid}/{addr}/epoch-prices?page=1") or []
            except Exception:
                epoch_prices = []
            onchain = fetch_onchain_pool_state(addr, cid)
            underlying = infer_underlying_ticker(pool, positions)
            try:
                spot_price = get_current_price(underlying)
            except Exception:
                spot_price = None
            manual_benchmark = query_manual_csp_benchmark(underlying, days=30, now_ts=int(now))
            accumulators.append(
                analyze_accumulator_vault(
                    pool=pool,
                    balances=balances,
                    positions=positions,
                    snapshots=snapshots,
                    epoch_prices=epoch_prices,
                    onchain=onchain,
                    spot_price=spot_price,
                    manual_benchmark=manual_benchmark,
                    now_ts=int(now),
                )
            )
        else:
            other_pools.append(_summarize_other_pool(pool))

    # Sort other pools: active first, then historical, then unfunded, then internal
    status_order = {
        "active_institutional": 0,
        "historical_institutional": 1,
        "unfunded_shell": 2,
        "internal_test": 3,
    }
    other_pools.sort(key=lambda p: (status_order.get(p["status"], 9), -p["snapshot_count"], p["name"]))

    total_acc_tvl = sum(v["capital"]["active_tvl_usdc"] for v in accumulators)
    total_acc_pending = sum(v["capital"]["pending_deposits_usdc"] or 0.0 for v in accumulators)
    total_acc_fees = sum(v["economics"]["cumulative_protocol_fees_usdc"] for v in accumulators)
    total_acc_net_prem = sum(v["economics"]["cumulative_net_premium_usdc"] for v in accumulators)

    payload = {
        "fetched_at": int(now),
        "stale": False,
        "summary": {
            "accumulator_count": len(accumulators),
            "other_pool_count": len(other_pools),
            "total_pools_discovered": len(pools),
            "active_accumulator_tvl_usdc": round(total_acc_tvl, 2),
            "pending_accumulator_deposits_usdc": round(total_acc_pending, 2),
            "cumulative_net_premium_usdc": round(total_acc_net_prem, 2),
            "cumulative_protocol_fees_usdc": round(total_acc_fees, 2),
        },
        "accumulators": accumulators,
        "other_pools": other_pools,
        "methodology": {
            "sources": [
                "Rysk V8 / Premium Pool API (premium.rysk.finance/api/pools, balances, positions, snapshots, epoch-prices)",
                "HyperEVM JSON-RPC direct eth_call on PhysicalLiquidityPool proxy contract",
                "Hyperliquid live spot price for moneyness & assignment cushion",
                "Rysk Intelligence local SQLite execution archive for 30d manual CSP benchmark",
            ],
            "transparency_notes": [
                "Active TVL equals locked option collateral plus idle pool USDC. Pending next-Friday deposits are reported separately and excluded from Active TVL until processed at the epoch boundary.",
                "APR figures reflect realized net option premium annualized on locked strike notional (simple APR, not compounded or guaranteed for future cycles). Gross APR includes the 10% protocol fee on premium.",
                "Non-accumulator shells and internal Rysk test pools are disclosed in a separate directory and excluded from Accumulator headline totals.",
            ],
        },
    }

    with _cache_lock:
        _overview_cache["ts"] = now
        _overview_cache["payload"] = payload

    return payload
