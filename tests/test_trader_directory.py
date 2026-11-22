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

    def test_positioning_changes_reconstruct_and_reconcile_wallets(self):
        a, b, c = address(101), address(102), address(103)

        def leg(i, owner, entry_day, expiry_day, amount, **kwargs):
            self.trade(i, owner, symbol="WHYPE", created=NOW + entry_day * DAY,
                       expiry=NOW + expiry_day * DAY, notional=amount, **kwargs)

        leg(1, a, -40, 10, 100)                        # Carried through both endpoints
        leg(2, a, -8, -3, 100, outcome="Assigned")     # Since settled, open at start
        leg(3, a, -4, 5, 60)
        leg(4, b, -7, 0, 200, chain=999, outcome="Unknown")
        leg(5, b.upper().replace("0X", "0x"), 0, 3, 300)
        leg(6, c, -6, -1, 90, outcome="Returned")      # Opens and expires inside window
        self.trade(7, c, symbol="ETH", notional=10)
        leg(8, c, -1, 5, 1000, verified=False)
        leg(9, address(0), -40, 10, 1000)
        leg(10, "0x" + "g" * 40, -1, 3, 1000)
        leg(11, c, 1, 4, 1000)
        leg(12, c, -1, 5, 1000, outcome="Returned")    # Same exclusions as the open book
        leg(13, a, -10, -7, 1000)                      # Expiry exactly at opening cutoff
        path = "/api/traders/positioning-changes"
        result = self.client.get(path + "?limit=1").get_json()
        self.assertTrue(result["success"])
        self.assertTrue(result["baseline_available"])
        self.assertFalse(result["is_stale"])
        self.assertEqual(result["selected_asset"], "WHYPE")
        self.assertEqual((result["start_at"], result["end_at"]), (NOW - 7 * DAY, NOW))
        whype, eth = result["assets"]
        self.assertEqual((whype["start_notional"], whype["end_notional"], whype["change_notional"]), (400, 460, 60))
        self.assertEqual((whype["opened_notional"], whype["expired_notional"]), (450, 390))
        self.assertEqual(whype["start_share_pct"], 100)
        self.assertAlmostEqual(whype["end_share_pct"], 460 / 470 * 100)
        self.assertEqual(eth["start_share_pct"], 0)
        self.assertEqual(result["coverage"]["start"], {"total_trades": 4, "attributed_trades": 3})
        self.assertEqual(result["coverage"]["end"], {"total_trades": 7, "attributed_trades": 4})
        directory = self.client.get("/api/traders").get_json()["positioning"]
        self.assertEqual(result["coverage"]["end"], directory["open_coverage"])
        self.assertEqual(sum(asset["end_notional"] for asset in result["assets"]), directory["open"]["notional"])
        self.assertEqual([p["notional"] for p in result["series"]], [400, 490, 490, 550, 450, 450, 360, 460])
        self.assertEqual(result["series"][-1]["at"], NOW)
        drivers = result["contributors"]
        self.assertEqual(drivers["total"], 2)           # Intra-window round trip is net flat
        self.assertTrue(drivers["has_next"])
        self.assertEqual(len(drivers["rows"]), 1)
        first = drivers["rows"][0]
        self.assertEqual((first["wallet"], first["chain_ids"], first["change_notional"]), (b, [1, 999], 100))
        self.assertEqual(first["profile_url"], "/traders/" + b)
        second_page = self.client.get(path + "?limit=1&page=2&symbol=WHYPE").get_json()["contributors"]
        second = second_page["rows"][0]
        self.assertFalse(second_page["has_next"])
        self.assertEqual(second["wallet"], a)
        self.assertEqual(first["change_notional"] + second["change_notional"], whype["change_notional"])
        eth_only = self.client.get(path + "?chain_id=Ethereum&symbol=WHYPE").get_json()
        self.assertEqual(eth_only["assets"][0]["start_notional"], 200)
        self.assertEqual(eth_only["contributors"]["rows"][0]["change_notional"], 300)
        self.assertEqual(eth_only["contributors"]["rows"][0]["chain_ids"], [1])
        month = self.client.get(path + "?days=30").get_json()
        self.assertEqual(len(month["series"]), 31)
        self.assertEqual(month["series"][0]["notional"], 100)
        self.assertEqual(month["assets"][0]["change_notional"], 360)
        other = self.client.get(path + "?symbol=ETH").get_json()
        self.assertEqual(other["contributors"]["rows"][0]["wallet"], c)
        self.assertEqual(other["series"][-1]["notional"], 10)
        missing = self.client.get(path + "?symbol=absent").get_json()
        self.assertIsNone(missing["selected_asset"])
        self.assertEqual((missing["series"], missing["contributors"]["rows"]), ([], []))

    def test_positioning_changes_missing_baseline_and_stale_source(self):
        path = "/api/traders/positioning-changes"
        for qs in ("days=6", "days=8", "days=31", "days=foo", "limit=0", "limit=51", "page=-1",
                   "chain_id=123", "symbol=" + "A" * 81):
            with self.subTest(qs=qs):
                self.assertEqual(self.client.get(path + "?" + qs).status_code, 400)
        empty = self.client.get(path).get_json()
        self.assertFalse(empty["baseline_available"])
        self.assertEqual(empty["assets"], [])
        self.trade(1, address(1), created=NOW - DAY, notional=80)
        partial = self.client.get(path).get_json()
        self.assertFalse(partial["baseline_available"])
        self.assertEqual(partial["assets"][0]["end_notional"], 80)
        for key in ("start_notional", "change_notional", "start_share_pct", "opened_notional", "expired_notional"):
            self.assertIsNone(partial["assets"][0][key])
        self.assertEqual(partial["series"], [])
        self.assertEqual(partial["contributors"]["total"], 0)

        self.trade(2, address(2), created=NOW - 50 * DAY, expiry=NOW - 8 * DAY,
                   chain=999, notional=100, outcome="Returned")
        self.trade(3, address(2), created=NOW - 11 * DAY, expiry=NOW - 9 * DAY,
                   chain=999, notional=200, outcome="Assigned")
        self.conn.execute("INSERT INTO sync_meta VALUES('last_sync_ts', ?)", (str(NOW - 10 * DAY),))
        self.conn.commit()
        archived = self.client.get(path + "?chain_id=999").get_json()
        self.assertTrue(archived["is_stale"])
        self.assertTrue(archived["baseline_available"])
        self.assertEqual(archived["source_through"], NOW - 10 * DAY)
        self.assertEqual(archived["end_at"], archived["source_through"])
        self.assertEqual(archived["series"][-1]["notional"], 300)
        self.assertEqual(archived["assets"][0]["change_notional"], 200)

    def test_positioning_pages_pin_both_cutoffs_across_expiries_and_new_entries(self):
        path = "/api/traders/positioning-changes"
        self.trade(1, address(1), created=NOW - 40 * DAY, expiry=NOW, notional=50)
        self.trade(2, address(2), notional=100)
        self.trade(3, address(3), expiry=NOW + 1, notional=80)
        first = self.client.get(path + "?limit=1").get_json()
        self.assertEqual(first["contributors"]["rows"][0]["wallet"], address(2))
        self.trade(4, address(4), created=NOW + 1, notional=500)
        self.conn.execute("UPDATE trades SET outcome='Returned' WHERE tx_hash=?", (f"0x{3:064x}",))
        self.conn.commit()
        with patch("positioning_changes.time.time", return_value=NOW + 2):
            live = self.client.get(path + "?limit=1").get_json()
            self.assertEqual(live["contributors"]["rows"][0]["wallet"], address(4))
            pinned = self.client.get(path, query_string={
                "page": 2, "limit": 1, "symbol": "ETH", "as_of": first["end_at"],
            }).get_json()
            self.assertEqual(pinned["contributors"]["rows"][0]["wallet"], address(3))
            self.assertEqual(pinned["series"], first["series"])
            self.assertEqual(pinned["assets"], first["assets"])
            self.assertEqual(pinned["coverage"], first["coverage"])
            for value in (NOW + 3, -1, "bad", ""):
                with self.subTest(as_of=value):
                    self.assertEqual(self.client.get(path, query_string={"as_of": value}).status_code, 400)
