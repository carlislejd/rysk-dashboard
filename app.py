"""
Flask application for Rysk Options Dashboard.
"""

from flask import Flask, render_template, jsonify, request
from agent_access import agent_access, render_agent_docs
from market_comparison import market_comparison
from vaults import vaults_bp
import os
import math
import re
from cohort_services import (
    get_retention_cohorts, get_retention_audit,
    public_retention_cohorts, public_retention_audit,
)
from participant_services import get_participant_analytics
from trader_services import get_trader_history
from positioning_changes import get_positioning_changes
from tradeable_assets import get_tradeable_assets
from analytics_services import get_analytics_overview, get_otm_apr_surface
from chain_metadata import parse_chain_filter, require_supported_network
from dashboard_services import (
    build_assignment_backtest,
    build_history_expiry_prices,
    build_history_deep_dive,
    build_positions_expiring,
    filter_expired_positions,
    filter_open_positions,
    get_history_payload,
    get_history_payload_for_accounts,
    get_positions_payload,
    get_positions_payload_for_accounts,
    validate_account_address,
)
from db import get_db, init_db
from observability import register_observability
from protocol_services import get_protocol_overview
from positions_api import WalletDataUnavailable
from global_services import (
    get_global_summary,
    get_global_trades,
    get_global_volume,
    get_global_execution_timeline,
    get_asset_summary,
    get_asset_detail,
    get_outcome_summary,
    get_expiry_overview,
    enrich_trades_with_iv,
    get_put_call_ratio_over_time,
    get_assignment_rate_trend,
    get_market_pulse,
    get_premium_over_time,
    get_next_expiry_top_positions,
)
from inventory_services import fetch_inventory
from hyperliquid_client import get_current_price
from risk_gate_services import build_clearance_board
from scripts.backfill_outcomes import backfill_outcomes
from volatility_services import get_asset_volatility, get_hype_volatility

app = Flask(__name__)
app.register_blueprint(agent_access)
app.register_blueprint(market_comparison)
app.register_blueprint(vaults_bp)

# Configuration
ACCOUNT_ADDRESS = os.getenv("ACCOUNT_ADDRESS", "")
ADMIN_BACKFILL_TOKEN = os.getenv("ADMIN_BACKFILL_TOKEN", "")
PARTICIPANT_ALIAS_SECRET = os.getenv("PARTICIPANT_ALIAS_SECRET", "")

# Initialize database on startup
with app.app_context():
    init_db()

register_observability(app)


@app.route('/api/global/protocol-overview')
def api_protocol_overview():
    """Recorded usage and settlement coverage across comparable entry windows."""
    try:
        days = int(request.args.get('days', '30'))
        if days not in (7, 30, 90):
            raise ValueError('days must be 7, 30, or 90')
        chain_id = resolve_chain_filter()
        conn = get_db()
        try:
            payload = get_protocol_overview(conn, days=days, chain_id=chain_id)
        finally:
            conn.close()
        response = jsonify(success=True, **payload)
        response.headers['Cache-Control'] = 'no-store'
        return response
    except ValueError as exc:
        return jsonify(success=False, error=str(exc)), 400
    except Exception:
        app.logger.exception('Protocol overview unavailable')
        return jsonify(success=False, error='Protocol overview unavailable'), 503


def resolve_account_address():
    """Return the requested account address or fall back to the default."""
    address = request.args.get("address", "").strip()
    if address:
        return validate_account_address(address)
    if ACCOUNT_ADDRESS:
        return validate_account_address(ACCOUNT_ADDRESS)
    raise ValueError("Wallet address required")


def resolve_account_addresses():
    """Return one or more unique dashboard wallet addresses."""
    raw_values = request.args.getlist("address")
    raw = ",".join(raw_values).strip()
    if not raw and ACCOUNT_ADDRESS:
        raw = ACCOUNT_ADDRESS
    candidates = [part.strip() for part in raw.replace("\n", ",").split(",") if part.strip()]
    if not candidates:
        raise ValueError("Wallet address required")
    if len(candidates) > 10:
        raise ValueError("A maximum of 10 wallet addresses is supported")
    addresses = []
    seen = set()
    for candidate in candidates:
        validated = validate_account_address(candidate)
        if validated.lower() not in seen:
            addresses.append(validated)
            seen.add(validated.lower())
    return addresses


def resolve_chain_filter():
    """Return the requested chain id, or None for all chains."""
    value = request.args.get("chain_id", None)
    if value is None:
        value = request.args.get("chain", None)
    return parse_chain_filter(value)


def resolve_trade_date_filters():
    """Optional UTC epoch bounds; upper bounds are exclusive."""
    values = {}
    for key in ('from_ts', 'to_ts'):
        raw = request.args.get(key)
        if raw is None:
            values[key] = None
            continue
        try:
            value = int(raw)
        except (TypeError, ValueError):
            raise ValueError(f'{key} must be an integer')
        if not 0 <= value <= 253402300799:
            raise ValueError(f'{key} is outside the supported date range')
        values[key] = value
    if (values['from_ts'] is not None and values['to_ts'] is not None
            and values['from_ts'] >= values['to_ts']):
        raise ValueError('from_ts must be before to_ts')
    return values


@app.route('/')
def index():
    """Global dashboard — aggregate protocol activity"""
    return render_template('global.html')

@app.route('/account')
def account():
    """Per-wallet dashboard"""
    return render_template('dashboard.html', account_address=ACCOUNT_ADDRESS)


@app.route('/analytics')
def analytics():
    """Protocol research desk."""
    return render_template('analytics.html')


@app.route('/traders')
def traders():
    """Ranked trading activity and recorded seller positioning."""
    return render_template('traders.html')


@app.route('/traders/<wallet>')
def trader_wallet_page(wallet):
    if not re.fullmatch(r'0x[0-9a-fA-F]{40}', wallet):
        return 'Trader not found', 404
    return render_template('trader.html', wallet=wallet.lower())


@app.route('/trader/<trader_id>')
def trader_history_page(trader_id):
    """Historical trader activity without placing the owner address in the UI."""
    if not re.fullmatch(r'[0-9a-f]{64}', trader_id):
        return 'Trader not found', 404
    return render_template('trader.html', trader_id=trader_id)


@app.route('/docs')
def docs():
    """Documentation for CLI and hosted endpoints."""
    return render_agent_docs(sample_address=os.getenv('DOCS_SAMPLE_ADDRESS', ''))


@app.route('/api/positions')
def api_positions():
    """API endpoint for current positions."""
    try:
        account_addresses = resolve_account_addresses()
        payload = (get_positions_payload(account_addresses[0]) if len(account_addresses) == 1
                   else get_positions_payload_for_accounts(account_addresses))
        payload["accounts"] = account_addresses
        return jsonify({"success": True, **payload})
    except ValueError as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 400
    except WalletDataUnavailable as e:
        return jsonify(success=False, error=str(e)), 503
    except Exception as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 500


@app.route('/api/cli/account/validate')
def api_cli_account_validate():
    """CLI-shaped endpoint for address validation."""
    try:
        account_address = resolve_account_address()
        return jsonify({
            "success": True,
            "ok": True,
            "address": account_address,
        })
    except ValueError as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 400
    except Exception as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 500


@app.route('/api/cli/positions/open')
def api_cli_positions_open():
    """CLI-shaped endpoint for open positions."""
    try:
        account_address = resolve_account_address()
        symbol = request.args.get("symbol", "").strip() or None
        strategy = request.args.get("strategy", "").strip() or None

        payload = get_positions_payload(account_address)
        open_positions = payload["positions"].get("open_positions") or []
        filtered = filter_open_positions(open_positions, symbol=symbol, strategy=strategy)
        return jsonify({
            "success": True,
            "account": account_address,
            "count": len(filtered),
            "filters": {"symbol": symbol, "strategy": strategy},
            "open_positions": filtered,
        })
    except ValueError as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 400
    except Exception as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 500


@app.route('/api/cli/positions/strikes')
def api_cli_positions_strikes():
    """CLI-shaped endpoint for strikes by asset."""
    try:
        account_address = resolve_account_address()
        symbol = request.args.get("symbol", "").strip() or None

        payload = get_positions_payload(account_address)
        asset_summary = payload["positions"].get("asset_summary") or []
        if symbol:
            wanted = symbol.upper()
            asset_summary = [a for a in asset_summary if (a.get("symbol") or "").upper() == wanted]

        result_assets = []
        for asset in asset_summary:
            result_assets.append(
                {
                    "symbol": asset.get("symbol"),
                    "current_price": asset.get("current_price"),
                    "strikes": asset.get("strikes") or [],
                }
            )

        return jsonify({
            "success": True,
            "account": account_address,
            "assets": result_assets,
        })
    except ValueError as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 400
    except Exception as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 500


@app.route('/api/history')
def api_history():
    """API endpoint for historical performance."""
    try:
        account_addresses = resolve_account_addresses()
        payload = (get_history_payload(account_addresses[0]) if len(account_addresses) == 1
                   else get_history_payload_for_accounts(account_addresses))
        payload["accounts"] = account_addresses
        return jsonify({"success": True, **payload})
    except ValueError as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 400
    except WalletDataUnavailable as e:
        return jsonify(success=False, error=str(e)), 503
    except Exception as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 500

@app.route('/api/cli/positions/expiring')
def api_cli_positions_expiring():
    """CLI-shaped endpoint for expiring open position notional."""
    try:
        account_address = resolve_account_address()
        expiry_date = request.args.get("expiry_date", "").strip()
        if not expiry_date:
            raise ValueError("expiry_date query param is required (YYYY-MM-DD)")
        symbol = request.args.get("symbol", "").strip() or None
        strategy = request.args.get("strategy", "").strip() or None
        chain_id = resolve_chain_filter()

        payload = get_positions_payload(account_address)
        open_positions = payload["positions"].get("open_positions") or []
        result = build_positions_expiring(
            open_positions,
            expiry_date=expiry_date,
            symbol=symbol,
            strategy=strategy,
            chain_id=chain_id,
        )
        return jsonify({
            "success": True,
            "account": account_address,
            **result,
        })
    except ValueError as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 400
    except Exception as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 500


@app.route('/api/cli/history/expiry-prices')
def api_cli_history_expiry_prices():
    """CLI-shaped endpoint for realized expiry prices."""
    try:
        account_address = resolve_account_address()
        symbol = request.args.get("symbol", "").strip() or None
        expiry_date = request.args.get("expiry_date", "").strip() or None
        chain_id = resolve_chain_filter()

        payload = get_history_payload(account_address)
        expired_positions = payload["history"].get("expired_positions") or []
        result = build_history_expiry_prices(
            expired_positions,
            symbol=symbol,
            expiry_date=expiry_date,
            chain_id=chain_id,
        )
        return jsonify({
            "success": True,
            "account": account_address,
            **result,
        })
    except ValueError as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 400
    except Exception as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 500


@app.route('/api/cli/history/summary')
def api_cli_history_summary():
    """CLI-shaped endpoint for history summary."""
    try:
        account_address = resolve_account_address()
        payload = get_history_payload(account_address)
        summary = dict(payload["history"].get("summary") or {})
        summary.pop("unknown_count", None)
        return jsonify({
            "success": True,
            "account": account_address,
            "summary": summary,
        })
    except ValueError as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 400
    except Exception as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 500


@app.route('/api/cli/history/expired')
def api_cli_history_expired():
    """CLI-shaped endpoint for filtered expired positions."""
    try:
        account_address = resolve_account_address()
        symbol = request.args.get("symbol", "").strip() or None
        outcome = request.args.get("outcome", "").strip() or None

        payload = get_history_payload(account_address)
        expired_positions = payload["history"].get("expired_positions") or []
        filtered = filter_expired_positions(expired_positions, symbol=symbol, outcome=outcome)
        return jsonify({
            "success": True,
            "account": account_address,
            "count": len(filtered),
            "filters": {"symbol": symbol, "outcome": outcome},
            "expired_positions": filtered,
        })
    except ValueError as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 400
    except Exception as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 500


@app.route('/api/cli/history/deep-dive')
def api_cli_history_deep_dive():
    """CLI-shaped endpoint for deep-dive history analytics."""
    try:
        account_address = resolve_account_address()
        symbol = request.args.get("symbol", "").strip() or None

        payload = get_history_payload(account_address)
        deep_dive = build_history_deep_dive(payload["history"], symbol=symbol)
        return jsonify({
            "success": True,
            "account": account_address,
            "symbol": symbol,
            "deep_dive": deep_dive,
        })
    except ValueError as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 400
    except Exception as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 500


@app.route('/api/cli/history/assignment-backtest')
def api_cli_history_assignment_backtest():
    """CLI-shaped endpoint for assignment-avoidance backtesting."""
    try:
        account_address = resolve_account_address()
        symbol = request.args.get("symbol", "").strip() or None
        strategy = request.args.get("strategy", "").strip() or None
        min_premium_retained = request.args.get("min_premium_retained", 70.0, type=float)
        include_hype_vol = request.args.get("include_hype_vol", "").lower() in ("1", "true", "yes")
        hype_vol_days = request.args.get("hype_vol_days", 730, type=int)

        payload = get_history_payload(account_address)
        volatility_points = None
        if include_hype_vol:
            volatility_points = get_hype_volatility(days=hype_vol_days).get("series") or []
        backtest = build_assignment_backtest(
            payload["history"],
            symbol=symbol,
            strategy=strategy,
            min_premium_retained_pct=min_premium_retained,
            volatility_points=volatility_points,
        )
        return jsonify({
            "success": True,
            "account": account_address,
            "symbol": symbol,
            "strategy": strategy,
            "assignment_backtest": backtest,
        })
    except ValueError as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 400
    except Exception as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 500


@app.route('/api/global/hype-volatility')
def api_global_hype_volatility():
    """HYPE realized volatility index from daily Hyperliquid candles."""
    try:
        days = request.args.get("days", 365, type=int)
        data = get_hype_volatility(days=days)
        return jsonify({"success": True, **data})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/global/volatility')
def api_global_volatility():
    """Realized volatility index for a Hyperliquid asset."""
    try:
        asset = request.args.get("asset", "HYPE").strip().upper() or "HYPE"
        days = request.args.get("days", 365, type=int)
        data = get_asset_volatility(asset=asset, days=days)
        return jsonify({"success": True, **data})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/analytics/retention')
def api_analytics_retention():
    """Full-history wallet cohorts from verified on-chain option sale owners."""
    try:
        chain_id = resolve_chain_filter()
        conn = get_db()
        try:
            # Cohorts and audit totals must describe the same snapshot while
            # an incremental recovery is committing new wallet proofs.
            conn.execute('BEGIN')
            data = public_retention_cohorts(get_retention_cohorts(conn, chain_id=chain_id))
            data['audit'] = public_retention_audit(get_retention_audit(conn))
        finally:
            conn.close()
        return jsonify({"success": True, **data})
    except ValueError as exc:
        return jsonify({"success": False, "error": str(exc)}), 400
    except Exception:
        app.logger.exception('Retention analytics failed')
        return jsonify({"success": False, "error": 'Retention analytics unavailable'}), 500


def _integer_arg(key, default, minimum, maximum):
    try:
        value = int(request.args.get(key, default))
    except (TypeError, ValueError):
        raise ValueError(f'{key} must be an integer')
    if not minimum <= value <= maximum:
        raise ValueError(f'{key} must be between {minimum} and {maximum}')
    return value


@app.route('/api/traders')
@app.route('/api/analytics/traders')
def api_trader_directory():
    return _participant_response(directory=True)


@app.route('/api/traders/positioning-changes')
def api_positioning_changes():
    try:
        days = _integer_arg('days', 7, 7, 30)
        as_of = _integer_arg('as_of', None, 0, 253402300799) if 'as_of' in request.args else None
        chain_id = require_supported_network(resolve_chain_filter())
        symbol = request.args.get('symbol', '').strip() or None
        if symbol and len(symbol) > 80:
            raise ValueError('symbol must be at most 80 characters')
        page = _integer_arg('page', 1, 1, 1000000)
        limit = _integer_arg('limit', 10, 1, 50)
    except ValueError as exc:
        return jsonify(success=False, error=str(exc)), 400
    conn = get_db()
    try:
        conn.execute('BEGIN')
        data = get_positioning_changes(conn, days, chain_id, symbol, page, limit, as_of=as_of)
        return jsonify(success=True, **data)
    except ValueError as exc:
        return jsonify(success=False, error=str(exc)), 400
    except Exception:
        app.logger.exception('Positioning changes unavailable')
        return jsonify(success=False, error='Positioning changes unavailable'), 500
    finally:
        conn.close()


@app.route('/api/analytics/participants')
def api_analytics_participants():
    return _participant_response(directory=False)


def _participant_response(directory):
    """Verified-seller analytics and the searchable trader leaderboard."""
    try:
        options = {}
        if directory:
            sort = request.args.get('sort', 'notional')
            if sort not in ('notional', 'premium', 'trade_count'):
                raise ValueError('sort must be notional, premium, or trade_count')
            query = request.args.get('q', '').strip()
            if len(query) > 80:
                raise ValueError('q must be at most 80 characters')
            options['ranking'] = {
                'sort': sort, 'q': query,
                'page': _integer_arg('page', 1, 1, 1000000),
                'limit': _integer_arg('limit', 10, 1, 50),
            }
        days = _integer_arg('days', 365, 0, 36500)
        chain_id = resolve_chain_filter()
        if directory:
            require_supported_network(chain_id)
        conn = get_db()
        try:
            conn.execute('BEGIN')
            data = get_participant_analytics(
                conn, days=days, chain_id=chain_id,
                alias_secret=PARTICIPANT_ALIAS_SECRET, **options,
            )
        finally:
            conn.close()
        return jsonify({'success': True, **data})
    except ValueError as exc:
        return jsonify({'success': False, 'error': str(exc)}), 400
    except Exception:
        app.logger.exception('Participant analytics failed')
        return jsonify({'success': False, 'error': 'Participant analytics unavailable'}), 500


@app.route('/api/analytics/overview')
def api_analytics_overview():
    """Time-series, tenor, and execution-yield research datasets."""
    try:
        days = request.args.get("days", 365, type=int)
        chain_id = resolve_chain_filter()
        conn = get_db()
        try:
            data = get_analytics_overview(conn, days=days, chain_id=chain_id)
        finally:
            conn.close()
        data['tradeable_assets'] = get_tradeable_assets()
        return jsonify({"success": True, **data})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/analytics/traders/<trader_id>')
def api_trader_history(trader_id):
    """Resolve an opaque public identity entirely on the server."""
    if not re.fullmatch(r'[0-9a-f]{64}', trader_id):
        return jsonify({'success': False, 'error': 'Trader not found'}), 404
    if not PARTICIPANT_ALIAS_SECRET:
        return jsonify({'success': False, 'error': 'Trader history unavailable'}), 503
    return _trader_history_response(trader_id)


@app.route('/api/traders/<wallet>')
def api_public_trader(wallet):
    try:
        wallet = validate_account_address(wallet).lower()
    except ValueError:
        return jsonify({'success': False, 'error': 'Trader not found'}), 404
    return _trader_history_response(wallet, by_wallet=True)


def _trader_history_response(trader_id, by_wallet=False):
    try:
        values = {}
        for key, default, minimum, maximum in (
            ('days', 0, 0, 36500), ('page', 1, 1, 1000000), ('limit', 50, 1, 100),
        ):
            values[key] = _integer_arg(key, default, minimum, maximum)
        values.update(resolve_trade_date_filters())
        values['symbol'] = request.args.get('symbol', '').strip() or None
        chain_id = resolve_chain_filter()
        if by_wallet:
            require_supported_network(chain_id)
            values['by_wallet'] = True
    except ValueError as exc:
        return jsonify({'success': False, 'error': str(exc)}), 400
    conn = get_db()
    try:
        conn.execute('BEGIN')
        data = get_trader_history(conn, trader_id, PARTICIPANT_ALIAS_SECRET,
                                  chain_id=chain_id, **values)
        return jsonify({'success': True, **data})
    except ValueError:
        return jsonify({'success': False, 'error': 'Trader not found'}), 404
    except Exception:
        app.logger.exception('Trader history failed')
        return jsonify({'success': False, 'error': 'Trader history unavailable'}), 500
    finally:
        conn.close()


@app.route('/api/analytics/otm-apr')
def api_analytics_otm_apr():
    """Historical APR by strike distance from the prior daily close."""
    try:
        asset = request.args.get("asset", "HYPE").strip().upper() or "HYPE"
        days = request.args.get("days", 365, type=int)
        option_type = request.args.get("option_type", "call").strip().lower() or "call"
        dte_min = request.args.get("dte_min", None, type=float)
        dte_max = request.args.get("dte_max", None, type=float)
        chain_id = resolve_chain_filter()
        conn = get_db()
        try:
            data = get_otm_apr_surface(
                conn,
                asset=asset,
                days=days,
                option_type=option_type,
                dte_min=dte_min,
                dte_max=dte_max,
                chain_id=chain_id,
            )
        finally:
            conn.close()
        return jsonify({"success": True, **data})
    except ValueError as e:
        return jsonify({"success": False, "error": str(e)}), 400
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/strategy/clearance')
def api_strategy_clearance():
    """Pre-trade clearance board for CC/CSP entries."""
    try:
        assets_raw = request.args.get("assets", "HYPE,BTC")
        assets = [a.strip().upper() for a in assets_raw.split(",") if a.strip()]
        strategy = request.args.get("strategy", "").strip().lower() or None
        strategies = [strategy] if strategy else None
        target_dte = request.args.get("target_dte", None, type=float)
        days = request.args.get("days", 180, type=int)
        data = build_clearance_board(
            assets=assets or ["HYPE", "BTC"],
            strategies=strategies,
            target_dte=target_dte,
            days=days,
        )
        return jsonify({"success": True, **data})
    except ValueError as e:
        return jsonify({"success": False, "error": str(e)}), 400
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500

@app.route('/api/global/summary')
def api_global_summary():
    """Aggregate protocol stats"""
    try:
        days = request.args.get("days", 0, type=int)
        chain_id = resolve_chain_filter()
        conn = get_db()
        try:
            data = get_global_summary(conn, days=days, chain_id=chain_id)
        finally:
            conn.close()
        return jsonify({"success": True, **data})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500

@app.route('/api/global/trades')
def api_global_trades():
    """Paginated global trades feed"""
    try:
        page = int(request.args.get("page", 1))
        limit = int(request.args.get("limit", 50))
        symbol = request.args.get("symbol", "").strip() or None
        expiry = request.args.get("expiry", None, type=int)
        dates = resolve_trade_date_filters()
        strike_raw = request.args.get('strike')
        strike = float(strike_raw) if strike_raw is not None else None
        if strike is not None and (not math.isfinite(strike) or strike < 0):
            raise ValueError('strike must be a finite nonnegative number')
        notional_bounds = {}
        for key in ('min_notional', 'max_notional'):
            raw = request.args.get(key, '').strip()
            value = float(raw) if raw else None
            if value is not None and (not math.isfinite(value) or value < 0):
                raise ValueError(f'{key} must be a finite nonnegative number')
            notional_bounds[key] = value
        minimum, maximum = notional_bounds.values()
        if minimum is not None and maximum is not None and minimum > maximum:
            raise ValueError('min_notional must be less than or equal to max_notional')
        if page < 1 or not 1 <= limit <= 200:
            raise ValueError('page must be positive and limit must be between 1 and 200')
        chain_id = resolve_chain_filter()
        iv = request.args.get("iv", "").lower() in ("1", "true")
        open_only = request.args.get('open_only', '').lower() in ('1', 'true')
        conn = get_db()
        try:
            data = get_global_trades(conn, page=page, limit=limit, symbol=symbol, expiry=expiry,
                                     chain_id=chain_id, alias_secret=PARTICIPANT_ALIAS_SECRET,
                                     strike=strike, open_only=open_only, **notional_bounds, **dates)
        finally:
            conn.close()
        if iv:
            enrich_trades_with_iv(data["trades"])
        return jsonify({"success": True, **data})
    except ValueError as e:
        return jsonify({"success": False, "error": str(e)}), 400
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/global/execution-timeline')
def api_global_execution_timeline():
    """Coverage-aware execution buckets for the recent activity section."""
    try:
        window = request.args.get('window', '24h')
        if window not in ('24h', '7d'):
            raise ValueError('window must be 24h or 7d')
        chain_id = resolve_chain_filter()
        conn = get_db()
        try:
            data = get_global_execution_timeline(conn, window=window, chain_id=chain_id)
        finally:
            conn.close()
        return jsonify({'success': True, **data})
    except ValueError as exc:
        return jsonify({'success': False, 'error': str(exc)}), 400
    except Exception:
        app.logger.exception('Execution timeline failed')
        return jsonify({'success': False, 'error': 'Execution timeline unavailable'}), 500

@app.route('/api/global/volume')
def api_global_volume():
    """Time-bucketed volume data for charts"""
    try:
        interval = request.args.get("interval", "day")
        symbol = request.args.get("symbol", "").strip() or None
        days = request.args.get("days", 30, type=int)
        expiry = request.args.get("expiry", None, type=int)
        chain_id = resolve_chain_filter()
        conn = get_db()
        try:
            data = get_global_volume(conn, interval=interval, symbol=symbol, days=days, expiry=expiry, chain_id=chain_id)
        finally:
            conn.close()
        return jsonify({"success": True, **data})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500

@app.route('/api/global/assets')
def api_global_assets():
    """Per-asset breakdown"""
    try:
        chain_id = resolve_chain_filter()
        conn = get_db()
        try:
            data = get_asset_summary(conn, chain_id=chain_id)
        finally:
            conn.close()
        return jsonify({"success": True, **data})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500

@app.route('/api/global/asset/<symbol>')
def api_global_asset_detail(symbol):
    """Detailed data for a single asset: strikes, expiries, current price"""
    try:
        expiry = request.args.get("expiry", None, type=int)
        chain_id = resolve_chain_filter()
        conn = get_db()
        try:
            data = get_asset_detail(conn, symbol, expiry=expiry, chain_id=chain_id)
        finally:
            conn.close()
        # Fetch live price for the asset
        short = symbol.split('-')[0] if '-' in symbol else symbol
        current_price = get_current_price(short)
        data["current_price"] = current_price
        return jsonify({"success": True, **data})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500

@app.route('/api/global/inventory')
def api_global_inventory():
    """Live options inventory from Rysk"""
    try:
        data = fetch_inventory()
        return jsonify({"success": True, **data})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500

@app.route('/api/global/outcomes')
def api_global_outcomes():
    """Outcome analysis for expired trades"""
    try:
        chain_id = resolve_chain_filter()
        conn = get_db()
        try:
            data = get_outcome_summary(conn, chain_id=chain_id)
        finally:
            conn.close()
        return jsonify({"success": True, **data})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500

@app.route('/api/global/expiries')
def api_global_expiries():
    """Rich per-expiry overview stats"""
    try:
        chain_id = resolve_chain_filter()
        conn = get_db()
        try:
            data = get_expiry_overview(conn, chain_id=chain_id)
        finally:
            conn.close()
        return jsonify({"success": True, **data})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500

@app.route('/api/global/put-call-ratio')
def api_global_put_call_ratio():
    """Put/Call ratio over time for trend analysis"""
    try:
        days = request.args.get("days", 90, type=int)
        symbol = request.args.get("symbol", "").strip() or None
        chain_id = resolve_chain_filter()
        conn = get_db()
        try:
            data = get_put_call_ratio_over_time(conn, days=days, symbol=symbol, chain_id=chain_id)
        finally:
            conn.close()
        return jsonify({"success": True, **data})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500

@app.route('/api/global/assignment-trend')
def api_global_assignment_trend():
    """Assignment rate trend by expiry date"""
    try:
        chain_id = resolve_chain_filter()
        conn = get_db()
        try:
            data = get_assignment_rate_trend(conn, chain_id=chain_id)
        finally:
            conn.close()
        return jsonify({"success": True, **data})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500

@app.route('/api/global/next-expiry-positions')
def api_global_next_expiry_positions():
    """Top positions by notional for the next upcoming expiry"""
    try:
        limit = request.args.get("limit", 5, type=int)
        chain_id = resolve_chain_filter()
        conn = get_db()
        try:
            data = get_next_expiry_top_positions(conn, limit=limit, chain_id=chain_id)
        finally:
            conn.close()
        return jsonify({"success": True, **data})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500

@app.route('/api/global/market-pulse')
def api_global_market_pulse():
    """Market pulse: what's hot right now"""
    try:
        chain_id = resolve_chain_filter()
        conn = get_db()
        try:
            data = get_market_pulse(conn, chain_id=chain_id)
        finally:
            conn.close()
        return jsonify({"success": True, **data})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500

@app.route('/api/global/premium-over-time')
def api_global_premium_over_time():
    """Cumulative premium collected over time (for global PnL view)"""
    try:
        days = request.args.get("days", 365, type=int)
        symbol = request.args.get("symbol", "").strip() or None
        chain_id = resolve_chain_filter()
        conn = get_db()
        try:
            data = get_premium_over_time(conn, days=days, symbol=symbol, chain_id=chain_id)
        finally:
            conn.close()
        return jsonify({"success": True, **data})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/admin/cohort-refresh', methods=['POST', 'GET'])
def api_admin_cohort_refresh():
    """Render cron triggers asynchronous work on the service's persistent disk."""
    import hmac
    from cohort_jobs import start_refresh_job, refresh_status
    if not ADMIN_BACKFILL_TOKEN:
        return jsonify({'success': False, 'error': 'Admin token is not configured'}), 503
    provided = (request.headers.get('X-Admin-Token') or '').strip()
    if not hmac.compare_digest(provided.encode(), ADMIN_BACKFILL_TOKEN.encode()):
        return jsonify({'success': False, 'error': 'Unauthorized'}), 401
    try:
        if request.method == 'GET':
            return jsonify({'success': True, 'job': refresh_status()})
        return jsonify({'success': True, 'job': start_refresh_job()}), 202
    except Exception as exc:
        return jsonify({'success': False, 'error': str(exc)}), 500


@app.route('/api/admin/cohort-cache', methods=['POST'])
def api_admin_cohort_cache():
    """Merge a local recovery snapshot without replacing the production DB."""
    import hmac
    import tempfile
    from pathlib import Path
    from scripts.cohort_cache import import_cache
    if not ADMIN_BACKFILL_TOKEN:
        return jsonify({'success': False, 'error': 'Admin token is not configured'}), 503
    if not hmac.compare_digest((request.headers.get('X-Admin-Token') or '').encode(), ADMIN_BACKFILL_TOKEN.encode()):
        return jsonify({'success': False, 'error': 'Unauthorized'}), 401
    request.max_content_length = 64 * 1024 * 1024
    uploaded = request.files.get('snapshot')
    if uploaded is None:
        return jsonify({'success': False, 'error': 'A snapshot file is required'}), 400
    try:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'snapshot.sqlite.gz'
            uploaded.save(path)
            result = import_cache(path)
        return jsonify({'success': True, **result})
    except (ValueError, OSError) as exc:
        return jsonify({'success': False, 'error': str(exc)}), 400


@app.route('/api/admin/backfill-outcomes', methods=['POST'])
def api_admin_backfill_outcomes():
    """Protected admin endpoint to run outcome backfill on-demand."""
    try:
        if not ADMIN_BACKFILL_TOKEN:
            return jsonify({
                "success": False,
                "error": "ADMIN_BACKFILL_TOKEN is not configured"
            }), 503

        provided = (request.headers.get("X-Admin-Token") or "").strip()
        if not provided:
            auth = (request.headers.get("Authorization") or "").strip()
            if auth.lower().startswith("bearer "):
                provided = auth[7:].strip()

        if provided != ADMIN_BACKFILL_TOKEN:
            return jsonify({"success": False, "error": "Unauthorized"}), 401

        result = backfill_outcomes() or {}
        return jsonify({"success": True, **result})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500

def _start_sync_thread():
    """Run trade sync in a background thread every 10 minutes."""
    import threading
    import time as _time
    from scripts.sync import sync as run_sync

    interval = int(os.getenv("RYSK_SYNC_INTERVAL", "600"))  # 10 min default

    def _loop():
        while True:
            _time.sleep(interval)
            try:
                run_sync()
            except Exception as exc:
                print(f"Background sync error: {exc}")

    t = threading.Thread(target=_loop, daemon=True)
    t.start()
    print(f"Background sync thread started (every {interval}s)")


# Start background sync in production (gunicorn), skip in dev reloader
if not os.getenv("WERKZEUG_RUN_MAIN") and os.getenv("RYSK_SYNC_ENABLED", "").lower() in ("1", "true", "yes"):
    _start_sync_thread()

if __name__ == '__main__':
    port = int(os.getenv("PORT", "5001"))
    app.run(debug=True, host='0.0.0.0', port=port)
