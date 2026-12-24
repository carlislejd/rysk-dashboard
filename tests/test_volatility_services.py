import unittest
from unittest.mock import Mock, patch

from volatility_services import compute_rolling_volatility, fetch_asset_daily_candles


class TestCompletedDailyCandles(unittest.TestCase):
    def test_open_daily_candle_is_excluded_from_clearance_inputs(self):
        day_ms = 86400000
        midnight_ms = 1704240000000  # 2024-01-03 00:00 UTC
        closed = {"t": midnight_ms - day_ms, "T": midnight_ms - 1, "c": "110"}
        partial = {"t": midnight_ms, "T": midnight_ms + day_ms - 1, "c": "109"}
        response = Mock()
        response.json.return_value = [closed, partial]
        with patch("volatility_services.time.time", return_value=midnight_ms / 1000 + 60), \
             patch("volatility_services.requests.post", return_value=response) as post:
            candles = fetch_asset_daily_candles("HYPE", days=3)
        self.assertEqual(candles, [closed])
        self.assertEqual(post.call_args.kwargs["json"]["req"]["endTime"], midnight_ms - 1)



class TestVolatilityServices(unittest.TestCase):
    def test_compute_rolling_volatility_from_daily_candles(self):
        candles = [
            {"t": 1704067200000, "c": "100"},
            {"t": 1704153600000, "c": "105"},
            {"t": 1704240000000, "c": "102"},
            {"t": 1704326400000, "c": "110"},
            {"t": 1704412800000, "c": "108"},
        ]

        series = compute_rolling_volatility(candles, windows=(3,))

        self.assertEqual(len(series), 5)
        self.assertEqual(series[0]["date"], "2024-01-01")
        self.assertIsNone(series[0]["rv_3d"])
        self.assertIsNotNone(series[-1]["rv_3d"])
        self.assertGreater(series[-1]["rv_3d"], 0)
        self.assertIsNotNone(series[-1]["return_1d_pct"])
        self.assertIsNotNone(series[-1]["return_3d_pct"])
        self.assertGreater(series[-1]["abs_return_1d_pct"], 0)


if __name__ == "__main__":
    unittest.main()
