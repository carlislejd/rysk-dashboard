import unittest
from unittest.mock import Mock, patch

import requests

import deribit_seller_flow as tape


def option(trade_id, stamp, side="C", amount=1.0, direction="sell", **extra):
    return {"trade_id": trade_id, "timestamp": stamp, "instrument_name": "ETH-30NOV26-2000-" + side,
            "amount": amount, "direction": direction, **extra}


def page(trades, more=False):
    response = Mock()
    response.json.return_value = {"result": {"trades": trades, "has_more": more}}
    return response


class TestDeribitSellerFlow(unittest.TestCase):
    def setUp(self):
        self.sessions = self.enter_patch(patch.object(tape.requests, "Session"))
        self.http = self.sessions.return_value.__enter__.return_value
        self.clock = self.enter_patch(patch.object(tape.time, "time", return_value=200000))
        self.enter_patch(patch.dict(tape._cache, clear=True))

    def enter_patch(self, patcher):
        self.addCleanup(patcher.stop)
        return patcher.start()

    def test_counts_taker_sales_once_in_base_units_and_excludes_negotiated_or_package_legs(self):
        sold = option("1", 1000, amount=4.25, contracts=99)
        trades = [sold, sold, option("2", 1001, "P", 5.75), option("3", 1001, direction="buy")]
        for key in ("combo_id", "combo_trade_id", "block_rfq_id", "block_trade_id", "block_delayed", "block_trade_leg_count"):
            trades.append(option(key, 1001, **{key: 1}))
        trades.append(option("package", 1001, legs=[{"direction": "sell"}, {"direction": "buy"}]))
        self.http.get.return_value = page(trades)
        result = tape.deribit_seller_flow("ETH", 1, 3)
        self.assertEqual(result["status"], "ready")
        self.assertEqual((result["call_units"], result["put_units"], result["trade_count"]), (4.25, 5.75, 2))
        self.assertEqual((result["call_share_pct"], result["put_share_pct"]), (42.5, 57.5))
        self.assertEqual(self.http.get.call_args.kwargs["params"], {
            "currency": "ETH", "kind": "option", "include_old": "true", "start_timestamp": 1000,
            "end_timestamp": 2999, "sorting": "asc", "count": tape.PAGE_SIZE,
        })
        self.assertEqual(self.http.get.call_args.args[0], tape.HISTORY_URL)
        result["call_units"] = 999  # Callers cannot mutate the cached result.
        self.assertEqual(tape.deribit_seller_flow("ETH", 1, 3)["call_units"], 4.25)
        self.assertEqual(self.http.get.call_count, 1)

    def test_disjoint_inclusive_millisecond_pages_preserve_every_trade_at_a_boundary(self):
        rows = [option("a", 1000), option("b", 1999, "P"), option("c", 2000, "P"), option("d", 2000)]
        ranges = []

        def lookup(_url, params, timeout):
            lo, hi = params["start_timestamp"], params["end_timestamp"]
            ranges.append((lo, hi))
            matching = [t for t in rows if lo <= t["timestamp"] <= hi]
            return page(matching[:2], len(matching) > 2)

        self.http.get.side_effect = lookup
        with patch.object(tape, "PAGE_SIZE", 2):
            result = tape.deribit_seller_flow("ETH", 1, 3)
        self.assertEqual(sorted(ranges), [(1000, 1999), (1000, 2999), (2000, 2999)])
        self.assertEqual((result["call_units"], result["put_units"], result["trade_count"]), (2, 2, 4))

    def test_empty_complete_observation_has_zero_amounts_and_no_shares(self):
        self.http.get.return_value = page([option("a", 1500, direction="buy")])
        result = tape.deribit_seller_flow("ETH", 1, 2)
        self.assertEqual(result["status"], "ready")
        self.assertEqual((result["trade_count"], result["call_units"], result["put_units"]), (0, 0, 0))
        self.assertIsNone(result["put_share_pct"])

    def test_bad_or_conflicting_trade_makes_entire_sample_incomplete(self):
        for invalid in (option("x", 999), option("x", 1001, amount=float("nan")),
                        option("x", 1001, amount=True), option("x", 2000),
                        option("x", 1001, direction="unknown"), option("a", 1001, "P")):
            with self.subTest(invalid=invalid), patch.dict(tape._cache, clear=True):
                self.http.get.return_value = page([option("a", 1001), invalid])
                result = tape.deribit_seller_flow("ETH", 1, 2)
                self.assertEqual(result["status"], "incomplete")
                self.assertIsNone(result["call_units"])
                self.assertIsNone(result["trade_count"])

    def test_capped_or_failed_pages_never_return_a_partial_sample_and_can_retry(self):
        self.http.get.side_effect = [page([option("x", 1001)], True), page([option("y", 2600)])]
        with patch.object(tape, "MAX_REQUESTS", 2):
            result = tape.deribit_seller_flow("ETH", 1, 3)
        self.assertEqual((result["status"], result["reason"], result["call_units"]), ("incomplete", "coverage_limit", None))
        self.assertIsNone(tape.deribit_seller_flow("ETH", 1, 3)["trade_count"])
        self.assertEqual(self.http.get.call_count, 2)
        self.clock.return_value += 65
        self.http.get.side_effect = requests.Timeout()
        result = tape.deribit_seller_flow("ETH", 1, 3)
        self.assertEqual((result["status"], result["put_share_pct"]), ("unavailable", None))
        self.clock.return_value += 65
        self.http.get.side_effect = None
        self.http.get.return_value = page([])
        self.assertEqual(tape.deribit_seller_flow("ETH", 1, 3)["trade_count"], 0)

    def test_closed_day_waits_for_archive_indexing_and_cache_rolls_over(self):
        self.http.get.return_value = page([])
        self.clock.return_value = 86412
        self.assertEqual(tape.deribit_seller_flow("ETH", 0, 86400)["reason"], "archive_indexing")
        self.assertFalse(self.http.get.called)
        self.clock.return_value = 86600
        self.assertEqual(tape.deribit_seller_flow("ETH", 0, 86400)["status"], "ready")
        self.clock.return_value += 86400
        self.http.get.return_value = page([option("different", 86400001)])
        self.assertEqual(tape.deribit_seller_flow("ETH", 86400, 86401)["trade_count"], 1)
