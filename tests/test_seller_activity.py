import json
import sqlite3
import unittest

from seller_activity import rysk_seller_flow


class TestRyskSellerFlow(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.addCleanup(self.conn.close)
        self.conn.row_factory = sqlite3.Row
        self.conn.executescript("""
            CREATE TABLE trades (created_at INTEGER, chain_id INTEGER, symbol TEXT, is_buy INTEGER,
                                 is_put INTEGER, quantity_f REAL, expiry INTEGER, outcome TEXT);
            CREATE TABLE sync_meta (key TEXT PRIMARY KEY, value TEXT);
            INSERT INTO sync_meta VALUES ('last_sync_ts', '200');
        """)

    def trade(self, at, symbol="UETH", chain=999, is_buy=1, is_put=0, qty=2, outcome=None):
        self.conn.execute("INSERT INTO trades VALUES (?,?,?,?,?,?,?,?)",
                          (at, chain, symbol, is_buy, is_put, qty, at + 1, outcome))

    def flow(self, chain=None):
        return rysk_seller_flow(self.conn, "ETH", chain, 100, 200, now=300)

    def test_counts_the_user_writing_each_rfq_once_at_execution(self):
        self.trade(99, qty=200)
        self.trade(100, qty=2, outcome="Assigned")
        self.trade(199, symbol="weth", chain=1, is_put=1, qty=6, outcome="Returned")
        self.trade(200, qty=350)
        self.trade(104, symbol="wstETH", qty=225)
        self.trade(106, symbol="WBTC", qty=75)
        all_networks = self.flow()
        self.assertEqual(all_networks["status"], "ready")
        self.assertEqual((all_networks["call_units"], all_networks["put_units"]), (2, 6))
        self.assertEqual((all_networks["call_trades"], all_networks["put_trades"], all_networks["trade_count"]), (1, 1, 2))
        self.assertEqual((all_networks["call_share_pct"], all_networks["put_share_pct"]), (25, 75))
        self.assertEqual(self.flow(999)["put_share_pct"], 0)
        self.assertEqual(self.flow(1)["put_share_pct"], 100)

    def test_audited_empty_window_has_zero_volume_and_undefined_mix(self):
        self.trade(205, symbol="BTC")
        audit = {"from_ts": 80, "through_ts": 200, "complete": True}
        self.conn.execute("INSERT INTO sync_meta VALUES ('full_trade_audit_json',?)", (json.dumps(audit),))
        result = self.flow(1)
        self.assertEqual((result["status"], result["trade_count"], result["call_units"], result["put_units"]),
                         ("ready", 0, 0, 0))
        self.assertIsNone(result["call_share_pct"])
        self.assertIsNone(result["put_share_pct"])

    def test_quiet_asset_needs_archive_coverage_at_both_ends(self):
        self.trade(205)
        result = self.flow()
        self.assertEqual(result["status"], "incomplete")
        self.assertIsNone(result["trade_count"])
        self.trade(95, symbol="HYPE", chain=999)
        self.assertEqual(self.flow(1)["status"], "ready")
        self.conn.execute("UPDATE sync_meta SET value='170' WHERE key='last_sync_ts'")
        # A newer trade by itself cannot establish full collector coverage.
        self.assertEqual(self.flow()["status"], "incomplete")
        self.assertIsNone(self.flow()["put_units"])
        self.conn.execute("DELETE FROM sync_meta")
        self.assertEqual(self.flow()["status"], "unavailable")

    def test_failed_later_collection_does_not_invalidate_a_completed_window(self):
        self.trade(99)
        self.conn.execute("UPDATE sync_meta SET value='199' WHERE key='last_sync_ts'")
        self.conn.execute("INSERT INTO sync_meta VALUES ('last_trade_audit_json',?)",
                          (json.dumps({"from_ts": 200, "through_ts": 220, "complete": False}),))
        self.assertEqual(self.flow()["status"], "ready")

    def test_unknown_sides_missing_amounts_and_invalid_option_types_withhold_totals(self):
        self.trade(100, qty=1)
        self.trade(105, qty=0)
        self.trade(106, is_buy=0)
        self.trade(107, is_put=3)
        self.trade(108, qty=float("inf"))
        self.trade(109, qty=None)
        result = self.flow()
        self.assertEqual(result["status"], "incomplete")
        self.assertEqual(result["unclassified_count"], 5)
        self.assertIsNone(result["put_share_pct"])
        self.assertIsNone(result["call_units"])
        self.assertIsNone(result["trade_count"])

    def test_malformed_or_unfinished_audit_does_not_verify_empty_day(self):
        for audit in ["not json", '{"from_ts":1,"through_ts":300,"complete":false}',
                      '{"from_ts":1,"through_ts":"200","complete":true}', "null"]:
            with self.subTest(audit=audit):
                self.conn.execute("INSERT OR REPLACE INTO sync_meta VALUES ('full_trade_audit_json',?)", (audit,))
                self.assertEqual(self.flow()["status"], "incomplete")
