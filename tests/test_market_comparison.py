import sqlite3
import unittest
from unittest.mock import patch

from flask import Flask

import market_comparison as market


class TestMarketComparison(unittest.TestCase):
    def trade_db(self, trades):
        conn = sqlite3.connect(":memory:")
        self.addCleanup(conn.close)
        conn.row_factory = sqlite3.Row
        conn.execute("CREATE TABLE trades (symbol, is_put, quantity_f, expiry, outcome, created_at, chain_id)")
        conn.execute("CREATE TABLE sync_meta (key, value)")
        conn.executemany("INSERT INTO trades VALUES (?,?,?,?,?,?,?)", trades)
        conn.commit()
        return conn

    def test_comparison_uses_matching_coin_units_and_only_open_rows(self):
        conn = self.trade_db([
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

    def test_week_ago_reconstructs_the_same_writer_book_at_both_cutoffs(self):
        now = 2000000
        old = now - market.WEEK_SECONDS
        conn = self.trade_db([
            ("UETH", 0, 2, now + 10, None, old, 999),
            ("WETH", 1, 8, now - 10, "Assigned", old - 20, 999),
            ("UETH", 1, 2, now + 10, None, old + 1, 999),
            ("UETH", 0, 100, old, "Returned", old - 99, 999),
            ("wstETH", 0, 30, now + 10, None, old - 20, 999),
            ("ETH", 0, 20, now + 10, None, old - 20, 1),
        ])
        conn.execute("INSERT INTO sync_meta VALUES ('last_sync_ts', ?)", (str(now),))
        result = market.rysk_mix(conn, "ETH", 999, now)
        self.assertEqual(result["call_share_pct"], 50)
        self.assertEqual(result["week_ago"], {
            "at": old, "baseline_available": True, "call_units": 2, "put_units": 8,
            "call_share_pct": 20, "put_share_pct": 80, "missing_quantity_count": 0,
            "ambiguous_close_count": 0,
        })
        self.assertEqual(result["history_from"], old - 99)
        self.assertFalse(result["is_stale"])
        self.assertEqual(market.rysk_mix(conn, "ETH", None, now)["week_ago"]["call_units"], 22)

    def test_distinguishes_no_baseline_from_observed_empty_and_missing_sizes(self):
        now = 2000000
        old = now - market.WEEK_SECONDS
        conn = self.trade_db([("BTC", 0, 1, now + 10, None, now - 1, 999)])
        result = market.rysk_mix(conn, "BTC", 999, now)
        self.assertFalse(result["week_ago"]["baseline_available"])
        self.assertIsNone(result["week_ago"]["call_units"])
        conn.execute("INSERT INTO trades VALUES ('BTC', 0, 1, ?, 'Returned', ?, 999)", (old, old - 99))
        result = market.rysk_mix(conn, "BTC", 999, now)
        self.assertTrue(result["week_ago"]["baseline_available"])
        self.assertEqual(result["week_ago"]["call_units"], 0)
        self.assertIsNone(result["week_ago"]["call_share_pct"])
        conn.execute("INSERT INTO trades VALUES ('BTC', 1, 0, ?, NULL, ?, 999)", (now + 99, old))
        result = market.rysk_mix(conn, "BTC", 999, now)
        for snapshot in (result, result["week_ago"]):
            self.assertEqual(snapshot["missing_quantity_count"], 1)
            self.assertIsNone(snapshot["put_units"])
            self.assertIsNone(snapshot["call_share_pct"])
            self.assertIsNone(snapshot["put_share_pct"])

    def test_early_outcome_with_unknown_close_does_not_become_a_known_prior_share(self):
        now = 2000000
        old = now - market.WEEK_SECONDS
        conn = self.trade_db([
            ("BTC", 1, 2, now + 10, "Returned", old, 999),
            ("BTC", 0, 1, now + 10, None, old, 999),
        ])
        conn.execute("INSERT INTO sync_meta VALUES ('last_sync_ts', ?)", (str(now),))
        result = market.rysk_mix(conn, "BTC", 999, now)
        self.assertEqual(result["call_share_pct"], 100)
        self.assertEqual(result["week_ago"]["ambiguous_close_count"], 1)
        self.assertIsNone(result["week_ago"]["put_units"])
        self.assertIsNone(result["week_ago"]["call_share_pct"])

    def test_stale_archive_keeps_both_snapshots_at_observed_times(self):
        now = 2000000
        synced = now - 86400
        old = synced - market.WEEK_SECONDS
        conn = self.trade_db([
            ("BTC", 1, 4, synced + 5000, "Assigned", old, 1),
            ("BTC", 0, 1, synced + 5000, None, synced - 1, 1),
            ("BTC", 0, 200, now + 5000, None, synced + 7000, 1),
        ])
        conn.execute("INSERT INTO sync_meta VALUES ('last_sync_ts', ?)", (str(synced),))
        result = market.rysk_mix(conn, "BTC", 1, now)
        self.assertTrue(result["is_stale"])
        self.assertEqual(result["evaluated_at"], synced)
        self.assertEqual(result["source_through"], synced)
        self.assertEqual(result["latest_execution"], synced - 1)
        self.assertEqual(result["call_share_pct"], 20)
        self.assertEqual(result["week_ago"]["at"], old)
        self.assertEqual(result["week_ago"]["put_share_pct"], 100)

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
            self.assertEqual(market.deribit_mix("BTC")["oi_as_of"], 1000 - market.OI_DELAY_SECONDS)
            self.assertEqual(get.call_count, 1)
            clock.return_value += 400
            get.side_effect = market.requests.Timeout()
            self.assertEqual(market.deribit_mix("BTC")["status"], "cached")
            self.assertEqual(market.deribit_mix("BTC")["put_share_pct"], 25)
            self.assertEqual(get.call_count, 2)
            clock.return_value += 86400
            self.assertEqual(market.deribit_mix("BTC"), {"status": "unavailable"})

    def test_public_response_keeps_writer_comparison_when_exchange_is_unavailable(self):
        app = Flask(__name__)
        app.register_blueprint(market.market_comparison)
        now = 2000000
        conn = self.trade_db([
            ("UETH", 0, 3, now + 4, None, now - market.WEEK_SECONDS, 999),
            ("UETH", 1, 7, now + 4, None, now, 999),
        ])
        with patch.object(market, "get_db", return_value=conn), patch.object(market.time, "time", return_value=now), \
                patch.object(market, "deribit_mix", return_value={"status": "unavailable"}):
            response = app.test_client().get("/api/traders/market-comparison?asset=eth&chain=999")
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertTrue(payload["success"])
        self.assertEqual((payload["unit"], payload["chain_id"]), ("ETH", 999))
        self.assertEqual(payload["rysk"]["call_share_pct"], 30)
        self.assertEqual(payload["rysk"]["week_ago"]["call_share_pct"], 100)
        self.assertEqual(payload["deribit"]["status"], "unavailable")
        self.assertFalse(payload["methodology"]["deribit_writer_strategy_identifiable"])
        self.assertFalse(payload["methodology"]["supports_directional_inference"])

    def test_missing_interest_is_not_a_zero_position(self):
        missing = {"instrument_name": "BTC-20DEC26-90000-P", "open_interest": None, "creation_timestamp": 1000000}
        with self.assertRaises(ValueError):
            market._deribit_snapshot("BTC", {"result": [missing]}, 1000)

    def test_seller_activity_matches_the_previous_utc_day_for_both_sources(self):
        app = Flask(__name__)
        app.register_blueprint(market.market_comparison)
        client = app.test_client()
        start, end = 1795219200, 1795305600
        conn = self.trade_db([
            ("UETH", 1, 3, end + 1, None, start, 999),
            ("WETH", 0, 2, end + 1, None, end - 1, 1),
            ("UETH", 0, 9, end + 1, None, end, 999),
        ])
        conn.execute("ALTER TABLE trades ADD COLUMN is_buy DEFAULT 1")
        conn.execute("INSERT INTO sync_meta VALUES ('last_sync_ts', ?)", (str(end),))
        conn.commit()
        with patch.object(market, "get_db", return_value=conn), patch.object(market.time, "time", return_value=end + 123), \
                patch.object(market, "deribit_seller_flow", return_value={"status": "unavailable"}) as exchange:
            self.assertEqual(client.get("/api/traders/seller-activity?asset=SOL").status_code, 400)
            self.assertEqual(client.get("/api/traders/seller-activity?chain=invalid").status_code, 400)
            data = client.get("/api/traders/seller-activity?asset=eth&chain_id=hyperevm").get_json()
        exchange.assert_called_once_with("ETH", start, end)
        self.assertEqual((data["start_at"], data["end_at"], data["chain_id"]), (start, end, 999))
        self.assertEqual((data["rysk"]["status"], data["rysk"]["put_units"], data["rysk"]["call_units"]), ("ready", 3, 0))
        self.assertEqual(data["deribit"]["status"], "unavailable")

    def test_rysk_only_open_book_does_not_fetch_exchange_interest(self):
        app = Flask(__name__)
        app.register_blueprint(market.market_comparison)
        with patch.object(market, "get_db", return_value=self.trade_db([])), patch.object(market, "deribit_mix") as exchange:
            response = app.test_client().get("/api/traders/market-comparison?asset=BTC&view=rysk")
        exchange.assert_not_called()
        self.assertEqual(response.status_code, 200)
        self.assertIn("week_ago", response.json["rysk"])
        self.assertNotIn("deribit", response.json)
