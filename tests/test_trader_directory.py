import os
import tempfile
import unittest
from unittest.mock import patch

import app
import participant_services
from db import get_db, init_db
from participant_services import public_trader_identity


NOW = 1_800_000_000
DAY = 86400


def address(index):
    return f"0x{index:040x}"


class TestTraderDirectory(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = os.path.join(directory.name, "trades.db")
        self.conn = get_db(self.path)
        self.addCleanup(self.conn.close)
        init_db(self.conn)
        for target, options in (
            ("app.get_db", {"side_effect": lambda: get_db(self.path)}),
            ("participant_services.time.time", {"return_value": NOW}),
            ("app.PARTICIPANT_ALIAS_SECRET", {"new": ""}),
        ):
            mock = patch(target, **options)
            mock.start()
            self.addCleanup(mock.stop)
        self.client = app.app.test_client()

    def trade(self, index, owner, *, chain=1, created=NOW - DAY, expiry=NOW + DAY,
              symbol="ETH", notional=100, premium=5, put=False, outcome=None, verified=True):
        tx_hash = f"0x{index:064x}"
        self.conn.execute("""
            INSERT INTO trades (tx_hash,address,chain_id,created_at,expiry,symbol,is_buy,is_put,
                                quantity,strike,price,premium,quantity_f,strike_f,premium_f,notional_f,outcome)
            VALUES (?, 'asset-contract', ?, ?, ?, ?, 0, ?, '1','1','1','1',1,1,?,?,?)
        """, (tx_hash, chain, created, expiry, symbol, int(put), premium, notional, outcome))
        self.conn.execute(
            "INSERT INTO trade_wallets VALUES (?,?,?,?,NULL,?)",
            (chain, tx_hash, owner, "verified_short_owner" if verified else "receipt_unavailable", NOW),
        )
        self.conn.commit()

    def test_rank_search_paging_and_both_entry_points_without_alias_secret(self):
        for index in range(1, 24):
            self.trade(index, address(index), notional=index, premium=30 - index)
        self.trade(40, address(1), notional=1, premium=10)
        self.trade(41, address(90), notional=9999, verified=False)
        self.trade(42, "0x" + "g" * 40, notional=9999)
        self.trade(43, address(0), notional=9999)
        for prefix in ("/api/traders", "/api/analytics/traders"):
            data = self.client.get(prefix + "?days=0&limit=1").get_json()
            self.assertTrue(data["success"])
            self.assertEqual(data["coverage"]["total_trades"], 27)
            self.assertEqual(data["coverage"]["attributed_trades"], 24)
            self.assertEqual(data["totals"]["trade_count"], data["positioning"]["open"]["trade_count"])
            top = data["leaderboard"]["rows"][0]
            self.assertEqual(top["wallet"], address(23))
            self.assertEqual(top["chain_ids"], [1])
            self.assertEqual(top["profile_url"], "/traders/" + address(23))
            self.assertIsNone(top["alias"])
            self.assertTrue(data["leaderboard"]["has_next"])
            self.assertEqual(top["open_notional"], 23)
            self.assertEqual(data["leaderboards"]["premium"]["rows"][0]["wallet"], address(1))
        data = self.client.get("/api/traders?sort=trade_count&limit=1").get_json()
        self.assertEqual(data["leaderboard"]["rows"][0]["trade_count"], 2)
        data = self.client.get("/api/traders?limit=10&page=2").get_json()
        self.assertEqual(data["leaderboard"]["rows"][0]["rank"], 11)
        self.assertTrue(data["leaderboard"]["has_next"])
        last = self.client.get("/api/traders?limit=10&page=3").get_json()["leaderboard"]
        self.assertEqual(len(last["rows"]), 3)
        self.assertFalse(last["has_next"])
        result = self.client.get("/api/traders?q=" + address(20).upper()).get_json()["leaderboard"]
        self.assertEqual([(row["rank"], row["wallet"]) for row in result["rows"]], [(4, address(20))])
        with patch.object(app, "PARTICIPANT_ALIAS_SECRET", "key"):
            alias = public_trader_identity(address(20), "key")["alias"]
            result = self.client.get("/api/traders", query_string={"q": alias}).get_json()
            self.assertEqual(result["leaderboard"]["rows"][0]["wallet"], address(20))

    def test_profile_and_board_open_lens_reconcile_despite_window_chain_and_table_filters(self):
        owner = address(0xabc)
        self.trade(1, owner, notional=50, put=True)
        self.trade(2, owner, created=NOW - 50 * DAY, symbol="SOL", notional=1000)
        self.trade(3, owner, expiry=NOW, notional=20)
        self.trade(4, owner, outcome="Returned", notional=25)
        self.trade(5, owner, chain=999, notional=500)
        self.trade(6, address(2), notional=100, put=True)
        self.trade(7, owner, notional=6000, verified=False)
        self.trade(8, owner, created=NOW + DAY, expiry=NOW + 2 * DAY, notional=4000)
        self.conn.execute("UPDATE trades SET is_buy=1 WHERE tx_hash=?", (f"0x{1:064x}",))
        self.conn.commit()
        query = "?chain_id=1&days=30"
        data = self.client.get("/api/traders" + query).get_json()
        self.assertEqual(data["leaderboard"]["status"], "ready")
        self.assertEqual(len(data["leaderboard"]["rows"]), 2)
        self.assertEqual(data["activity_segments"][0]["status"], "limited_history")
        # Includes older still-open entries and unverified executions on this chain.
        self.assertEqual(data["positioning"]["open_coverage"], {"total_trades": 4, "attributed_trades": 3})
        public = self.client.get("/api/traders/" + owner + query + "&symbol=SOL&limit=1").get_json()
        self.assertEqual(public["identity"]["wallet"], owner)
        self.assertEqual(public["identity"]["chain_ids"], [1, 999])
        self.assertEqual(data["leaderboard"]["rows"][0]["chain_ids"], [1])
        self.assertEqual(public["pagination"]["total"], 0)
        position = public["positioning"]
        self.assertEqual(position["open"]["notional"], 1050)
        self.assertEqual(position["open"]["put_notional"], 50)
        self.assertEqual(position["activity"]["notional"], 95)
        self.assertEqual([row["symbol"] for row in position["open"]["assets"]], ["SOL", "ETH"])
        for lens in ("activity", "open"):
            self.assertEqual(position["benchmark"][lens]["notional"], data["positioning"][lens]["notional"])
        full = self.client.get("/api/traders/" + owner + query).get_json()
        self.assertEqual(full["pagination"]["total"], 3)
        self.assertTrue(all(len(row["tx_hash"]) == 66 for row in full["trades"]))
        source_buy = next(row for row in full["trades"] if row["source_side"] == "Buy")
        self.assertEqual(source_buy["side"], "Sell")

        with patch.object(app, "PARTICIPANT_ALIAS_SECRET", "key"):
            token = public_trader_identity(owner, "key")["trader_id"]
            legacy = self.client.get("/api/analytics/traders/" + token)
            self.assertNotIn(owner, legacy.get_data(as_text=True))
            self.assertNotIn("tx_hash", legacy.get_json()["trades"][0])

    def test_snapshot_reused_across_pages_and_expires_within_thirty_seconds(self):
        self.trade(1, address(1))
        with patch("participant_services._participant_snapshot", wraps=participant_services._participant_snapshot) as build:
            with patch("participant_services.time.monotonic", return_value=100):
                first = self.client.get("/api/traders").get_json()
                self.trade(2, address(2))
                page = self.client.get("/api/traders?sort=premium&page=2&limit=1").get_json()
                self.assertEqual(page["leaderboard"]["rows"], [])
                self.assertEqual(first["positioning"]["as_of"], page["positioning"]["as_of"])
                self.assertEqual(build.call_count, 1)
            with patch("participant_services.time.monotonic", return_value=131):
                page = self.client.get("/api/traders?limit=1&page=2").get_json()
                self.assertEqual(page["leaderboard"]["rows"][0]["wallet"], address(2))
                self.assertEqual(build.call_count, 2)

    def test_validation_and_orphan_or_unverified_profiles(self):
        self.trade(1, address(10), verified=False)
        self.conn.execute("INSERT INTO trade_wallets VALUES(1,'orphan',?,'verified_short_owner',NULL,0)",
                          (address(20),))
        self.conn.commit()
        for query in ("sort=pnl", "limit=0", "page=-1", "days=-1", "chain_id=2", "q=" + "x" * 81):
            self.assertEqual(self.client.get("/api/traders?" + query).status_code, 400)
        for owner in (address(10), address(20), address(0), "wrong-format"):
            self.assertEqual(self.client.get("/api/traders/" + owner).status_code, 404)
        self.assertEqual(self.client.get("/api/traders/" + address(10) + "?limit=101").status_code, 400)
        self.assertEqual(self.client.get("/api/traders/" + address(10) + "?chain_id=2").status_code, 400)
