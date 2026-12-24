"""Unit and route tests for Rysk V8 Vaults & Accumulators analytics."""

import unittest
from unittest.mock import patch

from app import app
from vault_services import analyze_accumulator_vault, classify_pool


class TestVaultClassification(unittest.TestCase):
    def test_classifies_accumulator_historical_shell_and_internal(self):
        self.assertEqual(classify_pool({"name": "Accumulator Hype Vault", "accumulator": True}, [], []), "accumulator")
        self.assertEqual(classify_pool({"name": "Rysk Internal Put", "accumulator": False}, [{"id": 1}], [{"id": 1}]), "internal_test")
        self.assertEqual(classify_pool({"name": "Hyperion HiHYPE/USDC PUT", "accumulator": False}, [{"id": 1}], []), "active_institutional")
        self.assertEqual(classify_pool({"name": "Hyperion HiHYPE/USDH PUT", "accumulator": False}, [], [{"id": 1}]), "historical_institutional")
        self.assertEqual(classify_pool({"name": "KPK WETH/USDC", "accumulator": False}, [], []), "unfunded_shell")


class TestAccumulatorAnalytics(unittest.TestCase):
    def _sample_inputs(self):
        pool = {
            "address": "0xade51f1c5de15010adacccf2d19ad0d0bb610204",
            "chainId": 999,
            "name": "Accumulator Hype Vault",
            "accumulator": True,
            "strike": "55",
            "period": 14,
            "minApr": "5",
            "firstExpiry": 1797580800,
        }
        balances = [
            {"symbol": "USDC", "balance": "291570000"},
            {"symbol": "WHYPE", "balance": "0"},
        ]
        positions = [{
            "symbol": "oWHYPEUSDC/USDC-18DEC26-55P",
            "isPut": True,
            "strike": "5500000000",
            "balance": "503300000000",
            "expiry": 1797580800,
            "UnderlyingSymbol": "WHYPE",
            "CollateralSymbol": "USDC",
            "owners": [
                {"account": "0xa33dbae3539817bbafdca5158ec61b4786e851f8", "balance": "489500000000"},
                {"account": "0x66799bc69d7a7daaf50b6aa03cd5c6a2df1a9454", "balance": "13800000000"},
            ],
        }]
        snapshots = [
            {"epoch": 2, "action": "EPOCH", "timestamp": 1796370000, "tvlSecondary": "269250620000", "txHash": "0xep2"},
            {
                "epoch": 3,
                "action": "OPTION_OPENED",
                "timestamp": 1796371200,
                "tvlSecondary": "276872140000",
                "quantity": "489500000000",
                "strike": "5500000000",
                "premium": "7621520000",
                "totalPremium": "8468350000",
                "apr": 75.37,
                "expiry": 1797580800,
                "txHash": "0xfill1",
            },
            {
                "epoch": 3,
                "action": "OPTION_OPENED",
                "timestamp": 1796371300,
                "tvlSecondary": "277106570000",
                "quantity": "13800000000",
                "strike": "5500000000",
                "premium": "234430000",
                "totalPremium": "260470000",
                "apr": 82.35,
                "expiry": 1797580800,
                "txHash": "0xfill2",
            },
        ]
        epoch_prices = [
            {"epoch": 1, "blockTimestamp": 1795766400, "usdPerShare": "64.1825", "primaryUsdPrice": "55.0"},
            {"epoch": 2, "blockTimestamp": 1796370000, "usdPerShare": "64.18445", "primaryUsdPrice": "58.2"},
        ]
        onchain = {
            "available": True,
            "block_number": 53130000,
            "epoch": 3,
            "deposit_mode": "USDC Only",
            "whitelist_enabled": False,
            "total_supply_shares": 4194.9511,
            "secondary_collateral_allocated": 276815.0,
            "available_secondary": 291.57,
            "pending_deposits_secondary": 41488.66,
            "deposit_cap_secondary": 500000.0,
            "min_secondary_deposit": 100.0,
            "pending_withdrawals_shares": 177.813,
            "protocol_fees_secondary": 873.22,
            "curator_fees_secondary": 0.0,
        }
        manual_benchmark = {
            "available": True,
            "underlying": "HYPE",
            "window_days": 30,
            "trade_count": 18,
            "total_notional": 420000.0,
            "total_premium": 11500.0,
            "weighted_apr": 68.2,
            "median_apr": 64.5,
            "avg_dte": 13.5,
        }
        return pool, balances, positions, snapshots, epoch_prices, onchain, manual_benchmark

    def test_reconciles_capital_apr_breakeven_and_fees(self):
        pool, balances, positions, snapshots, epoch_prices, onchain, benchmark = self._sample_inputs()
        res = analyze_accumulator_vault(
            pool=pool,
            balances=balances,
            positions=positions,
            snapshots=snapshots,
            epoch_prices=epoch_prices,
            onchain=onchain,
            spot_price=59.0,
            manual_benchmark=benchmark,
            now_ts=1796457600,
        )
        self.assertAlmostEqual(res["capital"]["active_tvl_usdc"], 277106.57, places=2)
        self.assertAlmostEqual(res["capital"]["cap_active_pct"], 55.42, places=2)
        self.assertAlmostEqual(res["capital"]["cap_committed_pct"], 63.72, places=2)
        self.assertAlmostEqual(res["state"]["implied_nav_per_share"], 66.0572, places=3)
        self.assertAlmostEqual(res["active_cycle"]["weighted_net_apr"], 75.56, places=2)
        self.assertAlmostEqual(res["active_cycle"]["net_premium_usdc"], 7855.95, places=2)
        self.assertAlmostEqual(res["active_cycle"]["protocol_fee_usdc"], 872.87, places=2)
        self.assertAlmostEqual(res["active_cycle"]["breakeven_price"], 53.4391, places=3)
        self.assertAlmostEqual(res["active_cycle"]["otm_cushion_pct"], 6.78, places=2)
        self.assertFalse(res["active_cycle"]["in_the_money"])
        self.assertEqual(res["state"]["vault_mode"], "Normal")
        self.assertAlmostEqual(res["manual_benchmark"]["spread_vs_manual_pp"], 7.36, places=2)
        self.assertEqual(len(res["counterparties"]), 2)
        self.assertAlmostEqual(res["counterparties"][0]["share_pct"], 97.26, places=2)

        op = res["operating_range"]
        self.assertTrue(op["available"])
        self.assertEqual(op["target_price"], 55.0)
        self.assertAlmostEqual(op["effective_entry"], 53.4391, places=3)
        self.assertEqual(op["zone"], "normal")
        self.assertEqual(op["iv_source"], "active_fill_iv")
        self.assertIsNotNone(op["pause_ceiling_price"])
        self.assertGreater(op["pause_ceiling_price"], 65.0)
        self.assertGreater(len(op["apr_curve"]), 10)

    def test_operating_range_zones_and_realized_vol_fallback(self):
        from vault_services import compute_operating_range

        candles = [(1796000000 + i * 14400, 56.0 + ((-1) ** i) * 0.45) for i in range(24)]
        exit_rng = compute_operating_range(
            target_price=55.0,
            effective_entry=53.44,
            spot_price=52.0,
            period_days=14,
            min_apr_floor=5.0,
            fee_rate_pct=10.0,
            active_cycle_fills=[],
            next_expiry=None,
            spot_candles=candles,
        )
        self.assertTrue(exit_rng["available"])
        self.assertEqual(exit_rng["zone"], "exit")
        self.assertEqual(exit_rng["iv_source"], "realized_30d_vol")
        self.assertGreater(exit_rng["pause_ceiling_price"], 55.0)

        paused_rng = compute_operating_range(
            target_price=55.0,
            effective_entry=None,
            spot_price=140.0,
            period_days=14,
            min_apr_floor=5.0,
            fee_rate_pct=10.0,
            active_cycle_fills=[],
            next_expiry=None,
            spot_candles=candles,
        )
        self.assertEqual(paused_rng["zone"], "paused")

    def test_prior_fills_never_supply_yield_for_idle_or_unmatched_cycle(self):
        pool, balances, positions, snapshots, prices, _, benchmark = self._sample_inputs()
        positions[0]["expiry"] += 14 * 86400
        for book in ([], positions):
            with self.subTest(open_positions=len(book)):
                vault = analyze_accumulator_vault(
                    pool, balances, book, snapshots, prices, {"available": False},
                    59.0, benchmark, now_ts=1797600000,
                )
                self.assertIsNone(vault["active_cycle"]["cycle_yield_pct"])
                self.assertIsNone(vault["active_cycle"]["weighted_net_apr"])
                self.assertIsNone(vault["active_cycle"]["breakeven_price"])
                self.assertEqual(vault["economics"]["total_option_writes"], 2)

    def test_graceful_fallback_without_onchain_or_spot(self):
        pool, balances, positions, snapshots, epoch_prices, _, benchmark = self._sample_inputs()
        res = analyze_accumulator_vault(
            pool=pool,
            balances=balances,
            positions=positions,
            snapshots=snapshots,
            epoch_prices=epoch_prices,
            onchain={"available": False},
            spot_price=None,
            manual_benchmark={"available": False, "window_days": 30, "trade_count": 0},
            now_ts=1796457600,
        )
        self.assertFalse(res["state"]["onchain_verified"])
        self.assertFalse(res["state"]["capital_verified"])
        self.assertAlmostEqual(res["capital"]["active_tvl_usdc"], 277106.57, places=2)
        self.assertIsNone(res["active_cycle"]["otm_cushion_pct"])
        self.assertIsNone(res["capital"]["pending_deposits_usdc"])


class TestVaultRoutes(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()

    def test_accumulator_page_renders_and_legacy_vaults_redirects(self):
        legacy = self.client.get("/vaults")
        self.assertEqual(legacy.status_code, 302)
        self.assertTrue(legacy.headers["Location"].endswith("/accumulator"))

        resp = self.client.get("/accumulator")
        self.assertEqual(resp.status_code, 200)
        body = resp.get_data(as_text=True)
        self.assertIn("Rysk <em>Accumulator</em>", body)
        self.assertIn("Net APR", body)
        self.assertIn('id="accumulator-range"', body)
        self.assertIn('id="range-bound-chart"', body)
        self.assertIn('id="cap-legend-remaining"', body)
        self.assertIn('id="vault-ledger"', body)
        self.assertIn('href="#vault-analytics"', body)
        for removed in ("simulator", "payoff", "transparency", "vault-directory", "all v8 pools", "vault-mm-breakdown", "market makers"):
            self.assertNotIn(removed, body.lower())

    @patch("vault_services._overview_cache", {})
    @patch("vault_services._http_get_json", return_value=[{"name": "Other pool"}])
    @patch("vault_services._summarize_other_pool")
    def test_page_skips_directory_and_caches_scopes_separately(self, summarize, get_json):
        summarize.return_value = {"name": "Other pool", "status": "unfunded_shell", "snapshot_count": 0}
        endpoint = "/api/accumulator/overview"
        page = endpoint + "?scope=accumulators"
        result = self.client.get(page).get_json()
        self.assertTrue(result["success"])
        self.assertNotIn("other_pools", result)
        summarize.assert_not_called()
        self.assertEqual(self.client.get(endpoint).get_json()["other_pools"], [summarize.return_value])
        self.assertEqual(self.client.get(page).get_json(), result)
        self.assertEqual(get_json.call_count, 2)
        self.client.get(page + "&refresh=1")
        self.assertEqual(get_json.call_count, 3)
        summarize.assert_called_once()

    @patch("vaults.build_vaults_overview")
    def test_api_vaults_overview_returns_payload(self, mock_build):
        mock_build.return_value = {
            "fetched_at": 1796457600,
            "stale": False,
            "summary": {"accumulator_count": 1, "other_pool_count": 13},
            "accumulators": [],
            "other_pools": [],
            "methodology": {"sources": [], "transparency_notes": []},
        }
        for path in ("/api/accumulator/overview", "/api/vaults/overview"):
            resp = self.client.get(path)
            self.assertEqual(resp.status_code, 200)
            data = resp.get_json()
            self.assertTrue(data["success"])
            self.assertEqual(data["summary"]["accumulator_count"], 1)


if __name__ == "__main__":
    unittest.main()
