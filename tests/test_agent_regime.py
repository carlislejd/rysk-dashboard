"""Public regime response: real read-only archive and deterministic upstream snapshots."""
import sqlite3
import time
from datetime import datetime, timezone, timedelta
from threading import Event
from unittest.mock import Mock

import pytest

import app
import db
import risk_gate_services



def test_open_assets():
    import agent_regime
    db = sqlite3.connect(':memory:')
    db.row_factory = sqlite3.Row
    db.execute('CREATE TABLE trades (symbol, chain_id, created_at, expiry, outcome, is_put, notional_f, premium_f)')
    db.executemany('INSERT INTO trades VALUES (?,?,?,?,?,?,?,?)', [
        ('WHYPE', 999, 50, 101, None, 1, 300, 3),
        ('WHYPE', 999, 50, 120, None, 0, 100, 4),
        ('WHYPE', 999, 50, 100, None, 1, 100, 1),
        ('WHYPE', 999, 50, 110, 'Assigned', 1, 200, 2),
        ('WHYPE', 999, 111, 120, None, 1, 400, 4),
        ('WHYPE', 1, 50, 130, None, 1, 0, 0),
        ('', 999, 50, 120, None, 1, 400, 4),
    ])
    rows = agent_regime.open_assets(db, 100)
    db.close()
    assert len(rows) == 2
    assert rows[0] == dict(symbol='WHYPE', chain_id=999, notional_usd=400, premium_usd=7,
                           put_notional_usd=300, call_notional_usd=100, next_expiry=101,
                           next_expiry_notional_usd=300, next_expiry_pct=75)
    assert rows[1]['chain_id'] == 1 and rows[1]['next_expiry_pct'] is None


@pytest.fixture
def sources(tmp_path, monkeypatch):
    import agent_regime as regime
    path = tmp_path / 'trades.db'
    monkeypatch.setattr(db, 'DB_PATH', str(path))
    conn = sqlite3.connect(path)
    db.init_db(conn)
    now = int(time.time())
    conn.execute("INSERT INTO sync_meta VALUES ('last_sync_ts', ?)", (str(now - 60),))
    conn.execute("""INSERT INTO trades (tx_hash,address,chain_id,created_at,expiry,is_buy,is_put,symbol,
                 quantity,strike,price,premium,quantity_f,strike_f,premium_f,notional_f)
                 VALUES ('abc','abc',999,?,?,0,1,'WHYPE','1','50','1','1',1,50,1,50)""", (now - 100, now + 200))
    conn.commit()
    conn.close()
    date = (datetime.now(timezone.utc) - timedelta(days=1)).date().isoformat()
    latest = dict(date=date, close=50, rv_3d=43, rv_7d=41, rv_30d=50, return_1d_pct=1,
                  return_3d_pct=2, abs_return_1d_pct=1, abs_return_3d_pct=2)
    vol = Mock(return_value={'latest': latest})
    monkeypatch.setattr(risk_gate_services, 'get_asset_volatility', vol)
    pool = dict(underlying='HYPE', chain_id=999, name='Pool', address='0x123',
                state=dict(vault_mode='Normal', onchain_verified=True, block_number=222, capital_verified=True),
                capital=dict(active_tvl_usdc=100, deposit_cap_usdc=150, pending_deposits_usdc=10, idle_usdc=30),
                active_cycle=dict(expiry=now + 200, weighted_net_apr=12, fill_count=1, net_premium_usdc=3),
                operating_range=dict(available=True, zone='normal', target_price=45, effective_entry=44,
                                     spot_price=50, pause_ceiling_price=55))
    overview = Mock(return_value=dict(fetched_at=now - 20, accumulators=[pool], stale=False))
    monkeypatch.setattr(regime, 'build_vaults_overview', overview)
    monkeypatch.setattr(regime, '_jobs', {})
    yield app.app.test_client(), overview, vol


def get_snapshot(client):
    response = client.get('/api/agent/regime')
    assert response.status_code == 200
    data = response.get_json()
    assert data['success'] and data['schema_version'] == '1.0' and data['caveats']
    for key in ('freshness', 'assets', 'clearance', 'accumulator'):
        assert {'status', 'error', 'checked_at'} <= data[key].keys()
        assert data['source_clocks'][key]['checked_at'] == data[key]['checked_at'] <= data['generated_at']
    return data


def test_regime_snapshot_and_cache(sources):
    client, overview, vol = sources
    data = get_snapshot(client)
    assert data['freshness']['status'] == 'ok'
    assert data['freshness']['recorded_trades'] == 1
    assert data['freshness']['latest_trade_at'] < data['freshness']['synced_through']
    assert data['assets']['rows'][0]['notional_usd'] == 50
    assert data['assets']['rows'][0]['next_expiry_pct'] == 100
    assert data['clearance']['status'] == 'ok'
    assert len(data['clearance']['entries']) == 4
    assert data['clearance']['entries'][0]['metrics']['rv_7d'] == 41
    assert data['source_clocks']['clearance']['as_of_dates']['HYPE'] == vol.return_value['latest']['date']
    assert data['accumulator']['status'] == 'ok'
    pool = data['accumulator']['pools'][0]
    assert pool['net_apr_pct'] == 12 and pool['free_usdc'] == 30 and pool['capacity_usdc'] == 40
    assert pool['operating_range']['zone'] == 'normal' and pool['cycle_net_premium_usdc'] == 3
    assert data['source_clocks']['accumulator']['fetched_at'] == overview.return_value['fetched_at']
    assert get_snapshot(client)['accumulator'] == data['accumulator']
    overview.assert_called_once_with(include_directory=False)
    assert vol.call_count == 2
    assert client.post('/api/agent/regime').status_code == 405


def test_remote_failures_do_not_hide_book_or_leak_messages(sources):
    client, overview, vol = sources
    overview.side_effect = RuntimeError('private RPC URL')
    vol.side_effect = TimeoutError('private candle URL')
    data = get_snapshot(client)
    assert data['assets']['status'] == 'ok'
    for name in ('accumulator', 'clearance'):
        assert data[name]['status'] == 'unavailable' and data[name]['error']
    assert data['accumulator']['pools'] is None
    assert data['clearance']['entries'] is None
    assert 'private' not in str(data)


def test_partial_rpc_and_missing_fills_are_unknown(sources):
    client, overview, vol = sources
    pool = overview.return_value['accumulators'][0]
    pool['state']['capital_verified'] = False
    pool['capital']['idle_usdc'] = 0
    pool['active_cycle'].update(fill_count=0, net_premium_usdc=0, weighted_net_apr=None)
    result = get_snapshot(client)['accumulator']
    assert result['status'] == 'degraded' and result['error']
    row = result['pools'][0]
    assert row['status'] == 'degraded' and row['error']
    assert row['capacity_usdc'] is row['free_usdc'] is row['cycle_net_premium_usdc'] is None


def test_stale_and_partial_sources(sources):
    client, overview, vol = sources
    overview.return_value.update(stale=True, warning='private RPC URL')
    good = vol.return_value
    vol.side_effect = lambda asset, **kwargs: good if asset == 'HYPE' else {'latest': None}
    data = get_snapshot(client)
    assert data['accumulator']['status'] == 'stale' and data['accumulator']['error']
    assert data['accumulator']['pools'][0]['net_apr_pct'] == 12
    assert 'private' not in str(data)
    assert data['clearance']['status'] == 'degraded'
    assert data['clearance']['by_asset']['BTC']['error']
    assert {e['asset'] for e in data['clearance']['entries']} == {'HYPE'}


def test_single_flight_cold_timeout_then_ready(sources, monkeypatch):
    import agent_regime as regime
    client, overview, _ = sources
    release = Event()
    def slow(**kwargs):
        release.wait(5)
        return overview.return_value
    overview.side_effect = slow
    monkeypatch.setattr(regime, 'WAIT_SECONDS', 0.05)
    start = time.monotonic()
    try:
        for _ in range(2):
            data = get_snapshot(client)
            assert data['accumulator']['status'] == 'pending' and data['accumulator']['error']
            assert data['accumulator']['pools'] is None
        assert time.monotonic() - start < 1
    finally:
        release.set()
    for job in regime._jobs.values():
        job.result(timeout=1)
    assert get_snapshot(client)['accumulator']['status'] == 'ok'
    assert overview.call_count == 1


def test_pool_benchmark_cannot_create_missing_archive(monkeypatch, tmp_path):
    from vault_services import query_manual_csp_benchmark
    path = tmp_path / 'absent.db'
    monkeypatch.setattr(db, 'DB_PATH', str(path))
    assert not query_manual_csp_benchmark('HYPE')['available']
    assert not path.exists()


def test_expired_results_really_refresh(sources, monkeypatch):
    import agent_regime as regime
    client, overview, vol = sources
    monkeypatch.setattr(regime, '_SUCCESS_TTL', 0)
    get_snapshot(client)
    overview.side_effect = RuntimeError('offline')
    assert get_snapshot(client)['accumulator']['status'] == 'unavailable'
    assert overview.call_count == 2 and vol.call_count == 4


def test_incomplete_snapshot_not_reported_as_no_pools(sources):
    client, overview, vol = sources
    overview.return_value = {}
    result = get_snapshot(client)['accumulator']
    assert result['status'] == 'unavailable' and result['active_pools'] is None


def test_missing_market_price_and_stale_candles(sources):
    client, overview, vol = sources
    overview.return_value['accumulators'][0]['operating_range']['spot_price'] = None
    vol.return_value['latest']['date'] = (datetime.now(timezone.utc) - timedelta(days=2)).date().isoformat()
    result = get_snapshot(client)
    assert result['accumulator']['status'] == 'degraded'
    assert result['clearance']['status'] == 'stale'
    assert result['clearance']['by_asset']['HYPE']['status'] == 'stale'


def test_slow_first_asset_does_not_hide_fast_sources(sources, monkeypatch):
    import agent_regime as regime
    client, overview, vol = sources
    release = Event()
    def slow(asset, **kwargs):
        if asset == 'HYPE':
            release.wait(3)
        return vol.return_value
    vol.side_effect = slow
    monkeypatch.setattr(regime, 'WAIT_SECONDS', 0.15)
    try:
        data = get_snapshot(client)
        assert data['clearance']['by_asset']['HYPE']['status'] == 'pending'
        assert data['clearance']['by_asset']['BTC']['status'] == 'ok'
        assert data['accumulator']['status'] == 'ok'
    finally:
        release.set()
        for job in regime._jobs.values():
            job.result(timeout=1)


def test_missing_db_does_not_create_it(sources, monkeypatch, tmp_path):
    path = tmp_path / 'never-created.db'
    monkeypatch.setattr(db, 'DB_PATH', str(path))
    data = get_snapshot(sources[0])
    assert data['freshness']['status'] == data['assets']['status'] == 'unavailable'
    assert data['assets']['rows'] is data['freshness']['recorded_trades'] is None
    assert data['accumulator']['status'] == 'ok'
    assert not path.exists() and str(path) not in str(data)
