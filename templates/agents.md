# Rysk Intelligence agent guide

Use public HTTP GET requests to read on-chain option activity on Ethereum and HyperEVM. You can run requests directly without an account, API key, signing operation or local installation.

## Start with the regime snapshot

```sh
curl -fsS --max-time 5 '{{ api_base }}/api/agent/regime'
```

Use this fast bootstrap for options and yield research. `success` means the snapshot was assembled. Check each section’s `status`, `error` and `source_clocks` separately. Times are Unix seconds UTC unless labeled otherwise. `generated_at` is not a market observation. A cold cache may return `pending`; retry after a few seconds. Treat degraded or stale observations as historical and nulls as unknown, never zero.

- **Open risk.** Check `freshness.synced_through` against `latest_trade_at`. `assets.rows` groups recorded, unexpired and unsettled trades by symbol and chain. `next_expiry_pct` is that group’s nearest expiry notional divided by its total open strike notional, in percent. Premium is gross USD, not profit. Use `/api/global/assets` for historical flow and `/api/global/expiries` for the calendar.
- **Yield.** [Rysk v12 Accumulator]({{ api_base }}/api/accumulator/overview?scope=accumulators) reports `active_cycle.weighted_net_apr` (Net APR %, after premium fees, excluding exercise P&L) and `net_premium_usdc` for matching cycle fills. Compare `operating_range.target_price`, `effective_entry` (target less net premium per unit), `zone` and modeled `pause_ceiling_price` in USD. Free USDC (`capital.idle_usdc`) is unsold collateral, not deposit capacity. Subtract active TVL and pending deposits from the verified deposit cap for headroom. Pending deposits are separate until the Friday 08:00 UTC roll. Check `stale`, `fetched_at` and `state.onchain_verified`.
- **Risk gates.** [Clearance]({{ api_base }}/api/strategy/clearance?assets=HYPE,BTC&strategy=cc&target_dte=14) adds a target-tenor check omitted from the snapshot. Use `csp` for puts. BTC thresholds are provisional. [Realized volatility]({{ api_base }}/api/global/volatility?asset=HYPE&days=30) uses completed UTC closes, daily log moves and annualized 3/7/30-day volatility (%). `ts` is in milliseconds. The close is not a live quote.
- **Yield by strike.** [OTM APR curve]({{ api_base }}/api/analytics/otm-apr?asset=HYPE&option_type=put&dte_min=7&dte_max=21) uses the prior available daily close, not execution-time spot. Compare sample sizes and skipped observations before citing historical gross APR (%). No endpoint offers an executable quote.

## Start with a trader question

```sh
curl --fail --silent --show-error --max-time 30 \
  '{{ api_base }}/api/traders?days=0&sort=notional&limit=10'
```

Use `leaderboard.rows[].wallet` to fetch `/api/traders/{wallet}?days=0` for a verified seller. Use `positioning.open` for recorded open exposure, `positioning.activity` for entry-window flow and the profile’s `positioning.benchmark` for the corresponding verified seller mix. Each lens includes `call_notional` and `put_notional`. Cite `positioning.source_through` for the latest recorded trade. The directory reports open-position attribution in `positioning.open_coverage` (verified versus recorded trade counts) and entry-window attribution in `coverage.coverage_pct`. Profile history is paginated. In the verified wallet profile, `trades[].side` describes the short seller and `trades[].source_side` preserves the feed’s execution-side label. Legacy alias history uses the original feed side.

Rank by `sort=notional`, `sort=premium` or `sort=trade_count`. The directory defaults to 365 days and 10 rows per page, with a maximum of 50. Use `q` to search the verified rankings by address or alias. Follow `leaderboard.has_next` to page through matching rows. Inspect `leaderboard.status` before interpreting an empty list. Alias-based clients can still use `/api/analytics/traders/{trader_id}` with an opaque ID.

To find which wallets drove a change in exposure, request `{{ api_base }}/api/traders/positioning-changes?days=7&symbol=WHYPE`. Choose 7 or 30 days and optionally a network. The daily series reconstructs the open book from recorded entry and expiry times using currently verified seller addresses. Newly written options add exposure and expiring options remove it. Compare absolute dollar changes and changes in share separately. For subsequent wallet pages, pass the first response’s `end_at` as `as_of` to keep both comparison dates fixed. Check `baseline_available`, `is_stale` and attribution counts at both dates before interpreting the change.

For daily option sales, request `{{ api_base }}/api/traders/seller-activity?asset=ETH`. The two sources use the same completed UTC day, from `start_at` inclusive to `end_at` exclusive. Rysk counts covered calls and cash-secured puts written by users, once per execution. Deribit counts outright option trades where the taker sold. It excludes combo legs and block trades. A Deribit seller can open a short or close a long, and a market maker can initiate a trade. Passive sellers, collateral and trader identity are outside this measure. Each venue’s call and put shares are weighted by underlying BTC or ETH sold. The network filter applies to Rysk. Quote totals only for a source with `status=ready`. A complete day with zero sales has undefined shares. [Deribit public trades](https://docs.deribit.com/api-reference/market-data/public-get_last_trades_by_currency_and_time)

For Rysk’s outstanding book, request `{{ api_base }}/api/traders/market-comparison?asset=ETH&view=rysk`. Under `rysk`, `call_units` measures the underlying quantity in recorded open covered calls and `put_units` the underlying quantity represented by cash-secured puts. Each share uses that date’s combined quantity. Compare `rysk` with `rysk.week_ago` on the same asset and network. Report share changes in percentage points only when `week_ago.baseline_available` is true and both shares are defined. Cite `rysk.evaluated_at` and `rysk.week_ago.at`. If `rysk.is_stale` is true, label the result as historical. A missing quantity or zero total leaves the share unknown.

On the market-comparison endpoint, omitting `view` also returns Deribit open interest. Each open contract counts once and has both a buyer and a seller. Check `deribit.status` before quoting it and cite `deribit.oi_as_of` for its eight-hour-delayed observation time. [Deribit book summary](https://docs.deribit.com/api-reference/market-data/public-get_book_summary_by_currency)

## Choose a request

| Topic | GET path | Parameters |
| --- | --- | --- |
{% for spec in requests -%}
| {{ spec.title }} | `{{ spec.path }}` | {% for param in spec.parameters %}`{{ param.name }}`{% if param.required %} (required){% endif %}{% if not loop.last %}, {% endif %}{% else %}—{% endfor %} |
{% endfor %}
Base URL is {{ api_base }}. Use the [OpenAPI schema]({{ api_base }}/openapi.json) for supported parameters and the [interactive request builder]({{ api_base }}/docs#connect-agent) for runnable examples.

## Read a result

- Strike notional is quantity multiplied by strike price. Traded notional sums recorded executions over the entry window. Open exposure covers unexpired, unsettled positions recorded at the observation time.
- Gross premium measures the amount paid for options. Net profit requires settlement, collateral marks and fees. Entry APR annualizes premium yield.
- Use `chain_id=1` for Ethereum and `chain_id=999` for HyperEVM on endpoints that accept the network filter. Omit the parameter to include both. Trader `days=0` selects all recorded entry history. Timestamps named `from_ts` and `to_ts` use UTC seconds with an inclusive start and exclusive end.
- Check [collection status]({{ api_base }}/api/status). Report the returned coverage and observation time alongside figures. Delayed collection and missing wallet attribution can limit the result. Keep nulls as unknown.
- Check the HTTP status and `success` field before interpreting data. Limited or unavailable rankings describe publication coverage. A failed request or missing observation cannot establish zero activity.

## Local CLI

From an installed checkout of [the dashboard](https://github.com/carlislejd/rysk-dashboard), run `poetry run rysk --help`. For example, `poetry run rysk positions open --address ADDRESS --json` returns structured positions for the public wallet you supply.
