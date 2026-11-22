# Rysk Intelligence agent guide

Use public HTTP GET requests to read on-chain option activity on Ethereum and HyperEVM. You can run requests directly without an account, API key, signing operation or local installation.

## Start with a trader question

```sh
curl --fail --silent --show-error --max-time 30 \
  '{{ api_base }}/api/traders?days=0&sort=notional&limit=10'
```

Use `leaderboard.rows[].wallet` to fetch `/api/traders/{wallet}?days=0` for a verified seller. Use `positioning.open` for recorded open exposure, `positioning.activity` for entry-window flow and the profile’s `positioning.benchmark` for the corresponding verified seller mix. Each lens includes `call_notional` and `put_notional`. Cite `positioning.source_through` for the latest recorded trade. The directory reports open-position attribution in `positioning.open_coverage` (verified versus recorded trade counts) and entry-window attribution in `coverage.coverage_pct`. Profile history is paginated. In the verified wallet profile, `trades[].side` describes the short seller and `trades[].source_side` preserves the feed’s execution-side label. Legacy alias history uses the original feed side.

Rank by `sort=notional`, `sort=premium` or `sort=trade_count`. The directory defaults to 365 days and 10 rows per page, with a maximum of 50. Use `q` to search the verified rankings by address or alias. Follow `leaderboard.has_next` to page through matching rows. Inspect `leaderboard.status` before interpreting an empty list. Alias-based clients can still use `/api/analytics/traders/{trader_id}` with an opaque ID.

To find which wallets drove a change in exposure, request `{{ api_base }}/api/traders/positioning-changes?days=7&symbol=WHYPE`. Choose 7 or 30 days and optionally a network. The daily series reconstructs the open book from recorded entry and expiry times using currently verified seller addresses. Newly written options add exposure and expiring options remove it. Compare absolute dollar changes and changes in share separately. For subsequent wallet pages, pass the first response’s `end_at` as `as_of` to keep both comparison dates fixed. Check `baseline_available`, `is_stale` and attribution counts at both dates before interpreting the change.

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
- Covered calls and cash-secured puts describe the seller’s strategies. The market-comparison endpoint compares Rysk’s recorded open option quantities and Deribit’s option open interest in units of BTC or ETH. The chain filter applies to Rysk. Read `deribit.status`, timestamps and `oi_delay_seconds` when supplied. Put/call open interest describes contract composition and includes both a buyer and a seller for every contract.
- Use `chain_id=1` for Ethereum and `chain_id=999` for HyperEVM on endpoints that accept the network filter. Omit the parameter to include both. Trader `days=0` selects all recorded entry history. Timestamps named `from_ts` and `to_ts` use UTC seconds with an inclusive start and exclusive end.
- Check [collection status]({{ api_base }}/api/status). Report the returned coverage and observation time alongside figures. Delayed collection and missing wallet attribution can limit the result. Keep nulls as unknown.
- Check the HTTP status and `success` field before interpreting data. Limited or unavailable rankings describe publication coverage. A failed request or missing observation cannot establish zero activity.

## Local CLI

From an installed checkout of [the dashboard](https://github.com/carlislejd/rysk-dashboard), run `poetry run rysk --help`. For example, `poetry run rysk positions open --address ADDRESS --json` returns structured positions for the public wallet you supply.
