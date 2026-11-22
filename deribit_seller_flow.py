"""Single-leg option sales by the taker on Deribit's historical public tape."""

import math
import threading
import time

import requests


HISTORY_URL = "https://history.deribit.com/api/v2/public/get_last_trades_by_currency_and_time"
PAGE_SIZE = 10000  # The dedicated historical host supports larger pages than the live API.
INITIAL_SLICE_MS = 6 * 3600 * 1000
MAX_REQUESTS = 32
TIME_BUDGET = 20
INDEX_GRACE_SECONDS = 60
_locks = {asset: threading.Lock() for asset in ("BTC", "ETH")}
_cache = {}
_PACKAGE_FIELDS = ("block_trade_id", "block_rfq_id", "block_delayed", "block_trade_leg_count",
                   "combo_id", "combo_trade_id")


class IncompleteTape(ValueError):
    """The exchange returned data, but a complete total cannot be established."""


def _sale(trade, asset):
    # Combo legs can appear even with kind=option. A leg's direction does not
    # establish an outright sale. Negotiated block/RFQ trades are also excluded.
    if trade.get("legs") or any(trade.get(key) is not None for key in _PACKAGE_FIELDS):
        return None
    parts = str(trade.get("instrument_name", "")).split("-")
    if len(parts) != 4 or parts[0] != asset or parts[-1] not in ("C", "P"):
        raise IncompleteTape("unexpected_instrument")
    direction = trade.get("direction")
    if direction == "buy":
        return None
    amount = trade.get("amount")
    if direction != "sell" or type(amount) not in (int, float) or not math.isfinite(amount) or amount <= 0:
        raise IncompleteTape("invalid_trade")
    return parts[-1], amount


def _read_window(session, asset, start_at, end_at):
    start, end = start_at * 1000, end_at * 1000  # Exclusive upper boundary.
    pending = [(lo, min(lo + INITIAL_SLICE_MS, end)) for lo in range(start, end, INITIAL_SLICE_MS)]
    deadline = time.monotonic() + TIME_BUDGET
    requests_made = 0
    seen = {}
    calls, puts = [], []
    while pending:
        remaining = deadline - time.monotonic()
        if requests_made >= MAX_REQUESTS or remaining <= 0:
            raise IncompleteTape("coverage_limit")
        lo, hi = pending.pop()
        requests_made += 1
        response = session.get(HISTORY_URL, params={
            "currency": asset, "kind": "option", "include_old": "true",
            "start_timestamp": lo, "end_timestamp": hi - 1, "sorting": "asc", "count": PAGE_SIZE,
        }, timeout=(min(2.5, remaining), min(5, remaining)))
        response.raise_for_status()
        body = response.json()
        result = body.get("result") if isinstance(body, dict) else None
        if not isinstance(result, dict):
            raise IncompleteTape("invalid_page")
        trades, more = result.get("trades"), result.get("has_more")
        if not isinstance(trades, list) or type(more) is not bool or len(trades) > PAGE_SIZE:
            raise IncompleteTape("invalid_page")
        if more:
            # Sorting is by trade ID. Advancing past a row's timestamp could
            # skip other IDs at that millisecond or a later ID with an earlier time.
            if hi - lo <= 1:
                raise IncompleteTape("coverage_limit")
            mid = (lo + hi) // 2
            pending.extend(((lo, mid), (mid, hi)))
            continue
        for trade in trades:
            if not isinstance(trade, dict):
                raise IncompleteTape("invalid_trade")
            stamp, trade_id = trade.get("timestamp"), trade.get("trade_id")
            if type(stamp) is not int or not lo <= stamp < hi or not isinstance(trade_id, str) or not trade_id:
                raise IncompleteTape("invalid_trade")
            sale = _sale(trade, asset)
            fingerprint = (stamp, sale)
            if trade_id in seen:
                if seen[trade_id] != fingerprint:
                    raise IncompleteTape("conflicting_trade")
                continue
            seen[trade_id] = fingerprint
            if sale is not None:
                side, amount = sale
                (calls if side == "C" else puts).append(amount)
    return math.fsum(calls), math.fsum(puts), len(calls) + len(puts)


def deribit_seller_flow(asset, start_at, end_at):
    """Return complete base-coin volumes for [start_at, end_at), in UTC seconds."""
    if asset not in _locks or not 0 < end_at - start_at <= 86400:
        raise ValueError("Expected a BTC or ETH window of up to one day")
    with _locks[asset]:
        now = int(time.time())
        window = (start_at, end_at)
        cached = _cache.get(asset)
        if cached and cached[0] == window and (cached[1]["status"] == "ready" or now < cached[2]):
            return dict(cached[1])
        result = {"status": "incomplete", "observed_at": now, "call_units": None, "put_units": None,
                  "call_share_pct": None, "put_share_pct": None, "trade_count": None}
        retry_at = now + 60
        if now < end_at + INDEX_GRACE_SECONDS:
            result["reason"] = "archive_indexing"
            retry_at = end_at + INDEX_GRACE_SECONDS
        else:
            try:
                with requests.Session() as session:
                    calls, puts, count = _read_window(session, asset, start_at, end_at)
                total = calls + puts
                result.update(status="ready", call_units=calls, put_units=puts, trade_count=count,
                              call_share_pct=100 * calls / total if total else None,
                              put_share_pct=100 * puts / total if total else None)
            except IncompleteTape as exc:
                result["reason"] = str(exc)
            except (requests.RequestException, ValueError):
                result.update(status="unavailable", reason="archive_unavailable")
        _cache[asset] = (window, result, retry_at)
        return dict(result)
