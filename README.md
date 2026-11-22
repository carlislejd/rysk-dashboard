# Rysk Options Dashboard

Web dashboard and agent-friendly CLI for managing Rysk option positions.

## Features

- **Open Positions**: Track current positions with strategy tagging (CC/CSP)
- **Historical Performance**: View expired outcomes and deep-dive analytics
- **Protocol Analytics**: Explore notional streams, yield-normalized historical OTM cohorts, volatility regimes, and call/put premium efficiency
- **CLI**: Query account, open positions, strike distributions, and history in table or JSON mode

## Workspace experience

- **Overview** brings recorded flow, a market brief, upcoming expiries, and latest trades together. The latest observed trade date is shown explicitly; the page does not imply historical data is live.
- **Portfolio** accepts up to ten public wallet addresses, preserving combined and per-wallet analysis without a wallet signature.
- **Traders** ranks verified option sellers and opens their public wallet profiles. Compare calls and puts across recorded open exposure or executions in a selected window.
- **Connect your agent** at /docs#connect-agent builds a read-only request for the selected view. Copy the prompt, Python or cURL example, or run the request in the browser. The request catalog is available at /openapi.json and the agent guide at /agents.md.
- **Research** retains the historical premium surface, strategy mix, volatility, and yield analytics.
- Use **Quick find** or **⌘K / Ctrl+K** to jump between workflows and search plain-language metric definitions.
- Search the asset explorer by symbol or chain, open an asset's Strike Lens, or export the latest trade table as CSV.
- Light and dark themes share responsive layouts. Wide tables scroll within their sections; asset cards and sortable columns support keyboard activation.

Shared navigation lives in `templates/partials/`. The workspace design is in `static/css/desk.css`, layered over the existing component styles, and shared interactions are in `static/js/desk.js`.

## Protocol overview and portfolio refresh

The overview starts with **Open position notional**, calculated independently
from recorded unexpired options without a settled outcome as quantity multiplied
by strike. The network filter selects Ethereum, HyperEVM, or their combined
total. The headline measures current option exposure independently of the
selected activity window. Traded notional measures turnover; the same capital
can be traded repeatedly within an activity window. Neither figure measures
the current market value of collateral held in protocol contracts.

The activity cards show recorded strike notional, gross premiums paid upfront,
executions, and premium/notional over 7, 30, or 90 days. They compare the previous
window of equal length only when collection is fresh and sufficient earlier
history exists. Strategy shares use notional; asset rankings keep each chain
separate. Settlement coverage refers to **expired executions entered within the
selected window**, with unresolved results shown explicitly. All intervals use
UTC, with an inclusive start and exclusive end. These are stored observations,
not proof of complete protocol activity, TVL, or investment returns.

`GET /api/global/protocol-overview?days=30&chain_id=999` serves these metrics.
The chain filter is optional; only 7, 30, and 90 are valid `days` values.
Recent collection failures or an overdue sync suppress growth comparisons.
When no sync watermark exists, the last trade is a conservative freshness
fallback, not proof that collection completed.

Portfolio separates recorded premiums from a settled **option payoff estimate**
(premium minus intrinsic settlement value, with direction respected). Open and
unresolved positions are excluded from that estimate; missing required inputs
make it unavailable. Fees, collateral acquisition cost and changes in collateral
value are excluded. The history explorer filters all loaded expiry positions by
asset, strategy, outcome and expiry date, and exports the matching rows as CSV.
Wallet changes cancel stale requests; upstream outages produce an unavailable
state instead of a successful empty account. Clearing saved wallets removes
addresses from this browser only.

## Cloudflare visitor analytics and service health

The Flask app remains hosted on Render. Cloudflare Web Analytics supports
[manual installation on an externally hosted site](https://developers.cloudflare.com/web-analytics/get-started/):

1. Add the Rysk production hostname as its **own** site in Cloudflare Web
   Analytics and choose manual installation. Do not reuse Papertrade Club's token.
2. Set `CF_WEB_ANALYTICS_TOKEN` to that site's public 32-character beacon token
   in Render, and `PUBLIC_BASE_URL` to the exact production HTTPS origin (for
   example, `https://rysk.watch`). Restart/redeploy the service to read the values.
3. Keep Cloudflare automatic JavaScript injection disabled. The app installs one
   beacon itself; HTML also sends `Cache-Control: no-transform`.
4. Visit the production overview or Research page without query parameters and
   check visits, pageviews and performance in Cloudflare Web Analytics. Browser
   privacy settings and blockers may prevent recording.

Both variables are optional; without valid configuration, analytics stays off.
The beacon runs only on `/` and `/analytics` at the configured production origin.
Portfolio, trader histories, API docs, previews, query-bearing URLs and sensitive
referrers are excluded. DNT and Global Privacy Control are respected. No custom
wallet events, account IDs, balances, or P&L are sent. Because wallet pages are
excluded, Cloudflare metrics intentionally do not measure all dashboard usage.
See [Cloudflare's beacon data documentation](https://developers.cloudflare.com/speed/observatory/rum-beacon/).

- `GET /healthz`: local SQLite readiness only; HTTP 503 when unavailable. Used by
  Render's health check. Stale ingestion does not trigger restart loops.
- `GET /api/status`: aggregate collector freshness, last observed trade, persisted
  sync watermark and last audit success. Never calls RPC/upstream APIs or exposes
  wallet addresses, tokens or filesystem paths. It can be `degraded` while the
  app remains healthy. These operational metrics are distinct from visitor
  analytics and are not automatically exported to Cloudflare.

## Setup

1. Install Poetry (if needed):
```bash
pip3 install poetry
```

2. Install project dependencies:
```bash
poetry install
```

3. (Optional) Configure environment variables:
```bash
# Optional default wallet (UI/CLI can also take addresses at runtime)
export ACCOUNT_ADDRESS="0xYourAddress"

# Optional RPC override (default is Hyperliquid EVM RPC)
export RPC_URL="https://rpc.hyperliquid.xyz/evm"

# Optional Ethereum mainnet settlement lookup overrides
# (defaults shown below)
export ETHEREUM_RPC_URL="https://eth-mainnet.g.alchemy.com/public"
export RYSK_ETHEREUM_EXPIRY_ORACLE="0xc11a4767d83fb2ab643cfc30288a7ee9690009a7"

# Optional Rysk API override (defaults to v12)
export RYSK_API_BASE="https://v12.rysk.finance/api"
```

You do **not** need a `.env` file. The app reads normal environment variables via `os.getenv`, so shell exports are enough.

4. Run the Flask web server:
```bash
poetry run python app.py
```

5. Open the dashboard and enter a wallet address when prompted:
```
http://localhost:5001
```

The protocol research desk is available at `http://localhost:5001/analytics`.

## CLI Usage

Run commands via:

```bash
poetry run rysk --help
```

Core commands:

```bash
# Validate wallet format
poetry run rysk account validate --address 0x...

# Open positions (agent-friendly JSON)
poetry run rysk positions open --address 0x... --json

# Strike distribution with dominant strategy and spot
poetry run rysk positions strikes --address 0x... --symbol UBTC --json

# Notional/premium freeing up on an expiry date
poetry run rysk positions expiring --address 0x... --expiry-date 2026-03-13 --json

# History summary
poetry run rysk history summary --address 0x... --json

# Expired positions filtered by outcome
poetry run rysk history expired --address 0x... --outcome assigned --json

# Deep-dive analytics (top premium / APR slices)
poetry run rysk history deep-dive --address 0x... --symbol WHYPE --json

# Assignment-avoidance rule backtest
poetry run rysk history assignment-backtest --address 0x... --min-premium-retained 80 --json

# Assignment backtest with HYPE realized-volatility veto rules
poetry run rysk history assignment-backtest --address 0x... --include-hype-vol --min-premium-retained 80 --json

# Pre-trade clearance gates for CC/CSP entries
poetry run rysk market clearance --assets HYPE,BTC --target-dte 21 --json

# Single action check for an agent: "is today good for a HYPE covered call?"
poetry run rysk market check --asset HYPE --strategy cc --target-dte 21 --json

# Realized expiry prices grouped by asset + expiry date
poetry run rysk history expiry-prices --address 0x... --json
```

Agent-friendly schema for `history expiry-prices --json`:

- `group_count`: number of `(symbol, expiry_date)` groups
- `positions_considered`: total expired rows after filters
- `groups[]` entries include:
  - `symbol`
  - `expiry` (unix timestamp)
  - `expiry_date`
  - `positions_total`
  - `positions_with_price`
  - `expiry_price`
  - `assigned_count`
  - `returned_count`

CLI reliability options:

- `--retries <n>` retries upstream calls before failing
- `--retry-delay <seconds>` delay between retries
- Exit codes:
  - `0` success
  - `2` validation error
  - `3` runtime error

## Project Structure

- `app.py` - Flask web server
- `analytics_services.py` - Protocol flow, tenor, outcome, and OTM/APR research datasets
- `dashboard_services.py` - Shared service layer for API routes + CLI parity
- `rysk_cli.py` - Agent-oriented CLI entrypoint
- `rpc_client.py` - Hyperliquid RPC client for balances
- `positions_api.py` - Positions/history API client (when endpoints available)
- `templates/dashboard.html` - Frontend HTML
- `static/css/style.css` - Styling
- `static/js/dashboard.js` - Frontend JavaScript
- `tests/` - CLI and API-parity unit tests

## Token Addresses

Token addresses are pre-configured in `rpc_client.py`:
- BTC, ETH, HYPE (whype + khype), SOL, PUMP, PURR

## External Data Sources

- Rysk positions/history APIs (v12)
- Hyperliquid APIs/RPC for spot and oracle-derived analytics
- Hyperliquid daily candles for realized-volatility indices (`/api/global/hype-volatility`, `/api/global/volatility`)
- Strategy clearance gates (`/api/strategy/clearance`) for CC/CSP pre-trade checks

## Outcome Automation

To keep expiry outcomes fresh without restarts:

- Use the protected admin endpoint:
  - `POST /api/admin/backfill-outcomes`
  - Header: `X-Admin-Token: <ADMIN_BACKFILL_TOKEN>`
- Configure `ADMIN_BACKFILL_TOKEN` in environment.
- Schedule two weekly runs on expiry day (example in `render.yaml`):
  - `30 09 * * 5` (first pass)
  - `00 14 * * 5` (second pass for late oracle finalization)

Safety behavior:

- Backfill only updates unresolved rows (`outcome IS NULL`, or provisional `Unknown` with missing `expiry_price_f`).
- It does **not** overwrite finalized `Assigned`/`Returned` rows.

## Wallet retention cohorts

Traders → **Wallet retention** shows monthly option-seller cohorts as return
percentages, without participant counts. Month 1 is the first
**observed attributed** sale, not a proven first-ever trade. Cohorts use all
stored history, across all entry dates on the selected network.
The same wallet address is counted once across chains in the All view; chain
views measure first observed activity on that chain. Wallets are not people.
The API is `GET /api/analytics/retention?chain_id=999` (omit the filter for all).

Public Global transaction tables and responses omit seller addresses. Owner
proofs remain in the local database for internal analysis and auditing. The
retention response includes a sanitized per-chain trade audit against that
same Global trades table, without participant totals or owner addresses.

### Public trader directory

Open `/traders` to rank verified short-option owners by executed strike
notional, gross premium or execution count. Search by address. A profile at
`/traders/<wallet>` links the recorded trades to their on-chain receipts and
compares its call/put mix with all verified sellers on the selected network.
Activity uses the selected entry window. Open exposure includes all recorded
unexpired, unsettled positions, across entry dates.

`GET /api/traders?days=365&chain_id=999&sort=premium` serves the directory.
Use `q`, `page` and `limit` for search and pagination. `days=0` includes all
stored history. Omit `chain_id` for both networks. `GET /api/traders/<wallet>`
serves verified history, position mix and peer comparisons. The ranking
addresses come from verified short-owner proofs. Trade contract addresses
and transaction senders serve different roles.

**Option seller activity** uses `GET /api/traders/seller-activity?asset=BTC`.
For the previous complete UTC day it compares new options written by Rysk users
and seller-initiated outright trades in Deribit's coin-settled options. It accepts
BTC or ETH and an optional Rysk network. Each venue's split uses the underlying
coin quantity sold. Deribit's public taker direction identifies an initiating
seller who could be opening a short or closing a long. It gives no account
classification or collateral details. Passive sales, combo legs and block trades
are outside this measure. Each source reports its own status. Incomplete sources
return null totals, while an observed empty day has zero volume and undefined
shares. [Deribit public trades](https://docs.deribit.com/api-reference/market-data/public-get_last_trades_by_currency_and_time)

The **Rysk open book** tab uses `GET /api/traders/market-comparison?asset=BTC&view=rysk`.
It also accepts ETH and an optional Rysk `chain_id`. Compare `rysk` with
`rysk.week_ago` to see how the mix of open covered calls and cash-secured
puts changed for the same asset and network. Both dates use underlying option
quantity, including coin-equivalent wrappers. For puts this measures the BTC
or ETH the seller could buy at strike. Each strategy’s share uses the combined
quantity for that date. A percentage-point change requires a recorded baseline
and defined shares at both dates. Check `rysk.is_stale` and `rysk.evaluated_at`
for the observation time.

Omitting `view` on the market-comparison endpoint also returns outstanding coin-settled BTC
or ETH options across expiries. Each contract counts once and has both a long
and a short. Its open interest gives no breakdown by seller collateral or
hedges, so it cannot establish covered-writing activity or directional sentiment.
The Rysk network filter applies only to Rysk. Deribit reports open interest
with an eight-hour delay. `deribit.oi_as_of` gives the effective time and
`deribit.status` identifies cached or unavailable data. Each process refreshes
the shared exchange snapshot every five minutes on request and can serve a
cached book for up to a day during interruptions.
[Deribit book summary](https://docs.deribit.com/api-reference/market-data/public-get_book_summary_by_currency)

The existing `/api/analytics/participants`, `/trader/<opaque-id>` and
`/api/analytics/traders/<opaque-id>` routes retain their alias-based responses.
Keep `PARTICIPANT_ALIAS_SECRET` stable for those links. Verified-address profiles
and the public wallet directory work independently of that secret.

### Interactive visual summaries

Global and Portfolio pair their detailed tables with exposure, execution,
expiry and outcome charts. Selections are local to the related section and
have keyboard-accessible controls and a Clear action. Open exposure is strike
notional for unexpired rows without an outcome, not TVL or marked portfolio
value. Portfolio premium charts retain the existing trade-date/expiry-date
basis and do not represent complete investment P&L.

`GET /api/global/execution-timeline?window=24h` accepts `24h` or `7d` and an
optional `chain_id`. `/api/global/market-pulse` includes open-exposure
breakdowns computed at the same timestamp as its headline totals.
`/api/global/trades` supports `symbol`, `expiry`, `strike`, `open_only=true`,
`from_ts`, and `to_ts`, in addition to chain and pagination parameters.
Time bounds are UTC Unix seconds, inclusive at `from_ts` and exclusive at
`to_ts`; malformed or reversed bounds return HTTP 400.

The anonymous trader history endpoint also accepts `symbol`, `from_ts` and
`to_ts`. Its visual aggregates cover the full selected chain/window rather
than just the current page, keeping the chart context while local selections
filter the detailed history. Timeline buckets are UTC days for 30/90-day
windows, Monday-based weeks for one year, and calendar months for all history.
These views reuse existing stored data and the daily Render refresh.

Premium Efficiency, Annualized Yield by Trade Duration, and Yield by Strategy
show only assets present in current options inventory. Listing checks are
cached for five minutes; an outage uses the last successful listing or the
documented initial listing snapshot, with a visible stale-listing notice.
Historical protocol totals and stored trades are preserved.

A segment or retention cohort needs 20 distinct traders to report a
percentage. Pooled retention summaries use their eligible denominator.
Concentration requires 100 traders and rounds each leading group up to a
whole trader. Premium and notional are ranked independently. The directory
and cohorts reuse the daily Render refresh and persisted owner proofs.

Run the incremental daily pipeline:

```bash
poetry run python scripts/refresh_cohorts.py
```

This syncs new transactions on **both HyperEVM and Ethereum**, then recovers new
owners. A database-specific lock prevents overlapping refresh jobs. Successful
attributions and receipts persist in `trade_wallets`; source hash observations
persist in `trade_source_observations`. Only new trades and unavailable receipts
from the last seven days are attempted during normal incremental runs. Older
gaps are preserved and reported rather than repeatedly fetching months of data.
`render.yaml` defines a daily Render cron at 16:00 UTC (9am PDT / 8am PST).
It calls the protected `/api/admin/cohort-refresh` endpoint, which launches the
job on the web service that owns `/data/rysk_trades.db`. Cron cannot mount that
service's disk directly. The cron polls authenticated job status and fails if
the refresh fails or does not complete. The shared admin token and service URL
are referenced from the web service, not copied into source control. There is
no local Codex schedule. Apply the Blueprint to activate the Render cron;
local SQLite data is not automatically uploaded by a code deployment.

To seed Render from a completed local recovery, export a consistent snapshot,
transfer it to the service's disk, and merge it using the deployed import tool:

```bash
python scripts/cohort_cache.py export data/cohort-seed.sqlite.gz
# After transferring the snapshot to Render, run in its shell:
RYSK_DB_PATH=/data/rysk_trades.db python scripts/cohort_cache.py import /data/cohort-seed.sqlite.gz
# Or upload directly using the existing admin token and service URL in your environment:
python scripts/cohort_cache.py upload data/cohort-seed.sqlite.gz
```

Imports preserve existing deployment trades and settlement results, validate
wallet proofs against the destination trades, and can be safely repeated.
The authenticated upload endpoint accepts compressed snapshots up to 64 MiB
and caps the expanded snapshot at 256 MiB. It does not require new SSH access.
Snapshots are local data artifacts, excluded from version control. Successful
receipt caches retain block identity and raw mint/deposit logs needed to
reproduce attribution; unrelated transfer logs and bloom filters are omitted.

Manual recovery and reconciliation:

```bash
# HyperEVM (RPC_URL override supported)
poetry run python scripts/backfill_wallets.py --chain 999
# Ethereum (ETHEREUM_RPC_URL override supported)
poetry run python scripts/backfill_wallets.py --chain 1
# Explicit historical retry of cached gaps/rejections
poetry run python scripts/backfill_wallets.py --chain 999 --retry
# Full source audit: fetch history and reconcile every returned transaction hash
poetry run python scripts/sync.py --from-date 2025-07-01
```

The public HyperEVM RPC accepts up to 20 requests per batch. dRPC free endpoints
accept at most 3; use `--batch-size 3` with those endpoints. Worker concurrency
and aggregate request rate are bounded, with shared backoff on RPC failures.
A sync failure stops the cursor at the last successful window, and cursor writes
are monotonic. Replayed hashed and hashless rows do not inflate the stored count.
Dense API windows are split, and persisted hashes are checked before advancing.
An older row absent from the current upstream response is reported. After owner
recovery, an exact, unique match across all source fields can be reconciled with
a verified current transaction. The original row is preserved in
`reconciled_trade_records`, settlement results are carried forward, and only the
canonical transaction remains in Global totals. Ambiguous matches, conflicting
settlement results, and independently verified transactions are never merged.
No wallet signature, private key, or on-chain transaction is required.

Attribution uses the indexed `AccountOwner` in Gamma's
[`ShortOtokenMinted` event](https://github.com/opynfinance/GammaProtocol/blob/master/contracts/core/Controller.sol),
requires a successful matching receipt, an allowlisted chain-specific
router/controller, one mint with matching option quantity, and a matching
collateral deposit for the same owner and vault. Transaction senders and asset
addresses are never used as trader identities. Unsupported deployments,
ambiguous receipts, and collateral mismatches remain unattributed; receipt
proof is cached for review. This measures seller-wallet activity, not maker
retention. Deployment allowlists are in `wallet_attribution.py`.

Coverage is visible by chain and month. Missing hashes, unavailable receipts,
and rejected attributions can shift cohort membership or undercount returns;
results with gaps are provisional. Unprocessed months show a pending marker,
future months stay blank, and the final observed month is conservatively marked
partial (there is no verified ingestion-completeness watermark). Weighted
summaries pool original eligible cohort sizes and exclude partial/pending cells.
Thin cohorts display Limited history instead of percentages or denominators.
The earliest history can include established wallets whose previous activity
predates this dataset.
