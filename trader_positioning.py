"""Strike-notional positioning for verified short-owner executions."""

from collections import defaultdict
from math import isfinite

from analytics_services import SECONDS_PER_DAY


VERIFIED_TRADES = """
    FROM trades t
    JOIN trade_wallets w ON w.chain_id=t.chain_id AND w.tx_hash=t.tx_hash
    WHERE w.status='verified_short_owner' AND w.wallet IS NOT NULL AND w.wallet != ''
"""

# Only valid EVM owners recovered from a matching trade can appear on the
# address-based surface. In particular, never substitute t.address.
VALID_OWNER = """length(CAST(w.wallet AS BLOB))=42 AND substr(lower(w.wallet),1,2)='0x'
                 AND substr(lower(w.wallet),3) NOT GLOB '*[^0-9a-f]*'
                 AND lower(w.wallet)!='0x0000000000000000000000000000000000000000'"""


def _empty_mix():
    return {"trade_count": 0, "notional": 0.0, "call_notional": 0.0, "put_notional": 0.0}


def _notional(row):
    try:
        value = float(row["notional_f"])
    except (ValueError, TypeError):
        return 0.0
    return value if isfinite(value) else 0.0


class PositionMix:
    """Fold trades into an option-type and asset breakdown without keeping individual rows."""

    def __init__(self, rows=()):
        self.assets = defaultdict(_empty_mix)
        self.total = _empty_mix()
        for row in rows:
            self.add(row)

    def add(self, row):
        notional = _notional(row)
        asset = self.assets[row["symbol"] or "Unknown"]
        for amounts in (self.total, asset):
            amounts["notional"] += notional
            amounts["put_notional" if row["is_put"] else "call_notional"] += notional
            amounts["trade_count"] += 1

    def summary(self):
        ordered = sorted(self.assets.items(), key=lambda pair: (-pair[1]["notional"], pair[0]))
        return {**self.total, "assets": [{"symbol": symbol, **amounts} for symbol, amounts in ordered]}


def get_positioning(conn, activity, as_of, chain_id=None, *, wallet=None, days=0, public_wallets=True):
    """Open inventory ignores the activity window. Both lenses use the same chain."""
    chain_sql = " AND t.chain_id=?" if chain_id is not None else ""
    chain_params = [chain_id] if chain_id is not None else []
    source = conn.execute(
        "SELECT MAX(t.created_at) FROM trades t WHERE t.created_at <= ?" + chain_sql,
        [as_of, *chain_params],
    ).fetchone()[0]
    verified = VERIFIED_TRADES + (" AND " + VALID_OWNER if public_wallets else "")
    open_scope = " AND t.created_at <= ? AND t.expiry > ? AND t.outcome IS NULL" + chain_sql
    open_params = [as_of, as_of, *chain_params]
    open_rows = conn.execute(
        "SELECT lower(w.wallet) AS owner,t.symbol,t.notional_f,t.is_put " + verified
        + open_scope, open_params,
    )
    open_market = PositionMix()
    focal_open = PositionMix()
    open_amounts = defaultdict(float)
    for row in open_rows:
        open_market.add(row)
        if wallet is None:
            open_amounts[row["owner"]] += _notional(row)
        elif row["owner"] == wallet:
            focal_open.add(row)
    result = {
        "as_of": as_of,
        "source_through": source,
        "open": (open_market if wallet is None else focal_open).summary(),
        "activity": activity.summary(),
    }

    if wallet is None:
        recorded = conn.execute(
            "SELECT COUNT(*) FROM trades t WHERE 1=1" + open_scope, open_params
        ).fetchone()[0]
        result["open_coverage"] = {
            "attributed_trades": open_market.total["trade_count"],
            "total_trades": recorded,
        }

    if wallet is not None:
        # Include the focal trader in the protocol benchmark. Keeping all
        # filtering here lets the history table paginate independently.
        window = " AND t.created_at >= ?" if days else ""
        window_params = [as_of - days * SECONDS_PER_DAY] if days else []
        benchmark = conn.execute(
            f"""WITH entries AS (
                SELECT t.is_put, CASE WHEN t.notional_f BETWEEN -1.7976931348623157e308 AND 1.7976931348623157e308
                                      THEN t.notional_f ELSE 0 END AS amount
                {verified} AND t.created_at <= ? {chain_sql} {window}
            ) SELECT COUNT(*) AS trade_count, COALESCE(SUM(amount),0) AS notional,
                     COALESCE(SUM(CASE WHEN is_put=0 THEN amount END),0) AS call_notional,
                     COALESCE(SUM(CASE WHEN is_put=1 THEN amount END),0) AS put_notional
              FROM entries""",
            [as_of, *chain_params, *window_params],
        ).fetchone()
        result["benchmark"] = {
            "open": open_market.total,
            "activity": dict(benchmark),
        }
    return result, open_amounts
