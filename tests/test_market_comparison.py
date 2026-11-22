import sqlite3
import unittest
from unittest.mock import patch

import market_comparison as market


class TestMarketComparison(unittest.TestCase):
    def test_comparison_uses_matching_coin_units_and_only_open_rows(self):
        conn = sqlite3.connect(":memory:")
        self.addCleanup(conn.close)
        conn.row_factory = sqlite3.Row
        conn.execute("CREATE TABLE trades (symbol, is_put, quantity_f, expiry, outcome, created_at, chain_id)")
        conn.executemany("INSERT INTO trades VALUES (?,?,?,?,?,?,?)", [
            ("UETH", 0, 2, 101, None, 90, 999),
            ("ETH", 1, 6, 120, None, 80, 999),
            ("WETH", 1, 10, 150, None, 65, 1),
            ("wstETH", 1, 12, 150, None, 94, 999),
            ("ETH", 0, 6, 100, None, 97, 999),
            ("UETH", 0, 7, 150, "Returned", 95, 999),
            ("ETH", 0, 6, 120, None, 101, 999),
        ])
        result = market.rysk_mix(conn, "ETH", 999, 100)
        self.assertEqual((result["call_share_pct"], result["put_units"], result["latest_execution"]), (25, 6, 97))
        self.assertEqual(market.rysk_mix(conn, "ETH", None, 100)["put_units"], 16)
        self.assertIsNone(market.rysk_mix(conn, "BTC", 1, 100)["call_share_pct"])

    def test_exchange_feed_shares_successes_and_backs_off_after_failure(self):
        book = {"result": [
            {"instrument_name": "BTC-20DEC26-90000-C", "open_interest": 3, "creation_timestamp": 1000000},
            {"instrument_name": "BTC-20DEC26-90000-P", "open_interest": 1, "creation_timestamp": 1000000},
        ]}
        with patch.dict(market._snapshots, clear=True), patch.dict(market._retry_after, clear=True), \
                patch.object(market.requests, "get") as get, patch.object(market.time, "time") as clock:
            get.return_value.json.return_value = book
            clock.return_value = 1001
            self.assertEqual(market.deribit_mix("BTC")["call_share_pct"], 75)
            self.assertEqual(market.deribit_mix("BTC")["book_timestamp"], 1000)
            self.assertEqual(get.call_count, 1)
            clock.return_value += 400
            get.side_effect = market.requests.Timeout()
            self.assertEqual(market.deribit_mix("BTC")["status"], "cached")
            self.assertEqual(market.deribit_mix("BTC")["put_share_pct"], 25)
            self.assertEqual(get.call_count, 2)
            clock.return_value += 86400
            self.assertEqual(market.deribit_mix("BTC"), {"status": "unavailable"})

    def test_missing_interest_is_not_a_zero_position(self):
        missing = {"instrument_name": "BTC-20DEC26-90000-P", "open_interest": None, "creation_timestamp": 1000000}
        with self.assertRaises(ValueError):
            market._deribit_snapshot("BTC", {"result": [missing]}, 1000)
