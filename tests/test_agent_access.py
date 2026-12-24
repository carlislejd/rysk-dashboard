import os
import re
import unittest
from unittest.mock import patch

import app


class TestAgentAccess(unittest.TestCase):
    def setUp(self):
        self.client = app.app.test_client()

    def test_published_operations_are_public_get_routes(self):
        schema = self.client.get('/openapi.json').get_json()
        self.assertEqual(schema['security'], [])
        self.assertGreaterEqual(len(schema['paths']), 10)
        ids = []
        router = app.app.url_map.bind('localhost')
        for path, methods in schema['paths'].items():
            with self.subTest(path=path):
                self.assertEqual(set(methods), {'get'})
                self.assertNotIn('/admin/', path)
                operation = methods['get']
                ids.append(operation['operationId'])
                path_params = [p for p in operation['parameters'] if p['in'] == 'path']
                self.assertEqual({p['name'] for p in path_params}, set(re.findall(r'{(\w+)}', path)))
                for param in path_params:
                    self.assertTrue(param['required'])
                concrete_path = path.replace('{wallet}', '0x' + 'a' * 40).replace('{trader_id}', 'f' * 64)
                self.assertTrue(router.match(concrete_path, method='GET'))
        self.assertEqual(len(ids), len(set(ids)))
        self.assertIn('/api/traders/{wallet}', schema['paths'])
        changes = schema['paths']['/api/traders/positioning-changes']['get']
        params = {p['name']: p for p in changes['parameters']}
        self.assertEqual(changes['operationId'], 'positioning_changes')
        self.assertEqual(params['days']['schema']['enum'], [7, 30])
        self.assertEqual(params['limit']['schema']['maximum'], 50)

    def test_discovery_and_guide_advertise_configured_origin(self):
        with patch.dict(os.environ, {'PUBLIC_BASE_URL': 'https://rysk.example/'}):
            index = self.client.get('/llms.txt')
            guide = self.client.get('/agents.md')
            schema = self.client.get('/openapi.json').get_json()
        self.assertEqual(index.mimetype, 'text/plain')
        self.assertEqual(guide.mimetype, 'text/markdown')
        self.assertIn('https://rysk.example/agents.md', index.get_data(as_text=True))
        self.assertIn('https://rysk.example/api/traders?days=0', guide.get_data(as_text=True))
        self.assertEqual(schema['servers'], [{'url': 'https://rysk.example'}])

    def test_intelligence_catalog(self):
        schema = self.client.get('/openapi.json').get_json()
        self.assertEqual(schema['openapi'], '3.1.0')
        guide = self.client.get('/agents.md').get_data(as_text=True)
        index = self.client.get('/llms.txt').get_data(as_text=True)
        docs = self.client.get('/docs').get_data(as_text=True)
        expected = {
            'agent/regime': '', 'accumulator/overview': 'scope refresh',
            'strategy/clearance': 'assets strategy target_dte days',
            'analytics/otm-apr': 'asset days option_type dte_min dte_max chain_id',
            'global/volatility': 'asset days', 'global/assets': 'chain_id',
            'global/asset/{symbol}': 'symbol expiry chain_id', 'global/expiries': 'chain_id',
            'global/put-call-ratio': 'days symbol chain_id', 'global/assignment-trend': 'chain_id',
            'global/next-expiry-positions': 'limit chain_id', 'global/market-pulse': 'chain_id',
        }
        for suffix, params in expected.items():
            path = '/api/' + suffix
            operation = schema['paths'][path]['get']
            self.assertEqual({p['name'] for p in operation['parameters']}, set(params.split()))
            self.assertIn(path, guide)
            self.assertIn(path, docs)
        def param(suffix, name):
            return next(p for p in schema['paths']['/api/' + suffix]['get']['parameters'] if p['name'] == name)
        self.assertEqual(param('global/asset/{symbol}', 'symbol')['in'], 'path')
        self.assertEqual(param('strategy/clearance', 'days')['schema']['default'], 180)
        self.assertEqual(param('global/put-call-ratio', 'days')['schema']['default'], 90)
        self.assertEqual(param('global/next-expiry-positions', 'limit')['schema']['default'], 5)
        self.assertEqual(set(param('analytics/otm-apr', 'option_type')['schema']['enum']), {'all', 'put', 'call'})
        for text in (index, guide):
            self.assertLess(text.index('/api/agent/regime'), text.index('/api/strategy/clearance'))
            for path in ('accumulator/overview?scope=accumulators', 'analytics/otm-apr', 'global/volatility',
                         'traders/seller-activity', 'traders/market-comparison', 'traders/positioning-changes'):
                self.assertIn('/api/' + path, text)
            self.assertNotIn('/api/admin', text)
        regime = schema['paths']['/api/agent/regime']['get']['responses']['200']['content']['application/json']['schema']
        for field in ('generated_at', 'schema_version', 'freshness', 'assets', 'clearance', 'accumulator', 'source_clocks', 'caveats'):
            self.assertIn(field, regime['required'])
            self.assertIn(field, regime['properties'])

    def test_docs_only_prefill_an_explicit_demo_wallet(self):
        default_wallet, demo_wallet = '0x' + 'ab' * 20, '0x' + 'cd' * 20
        with patch.object(app, 'ACCOUNT_ADDRESS', default_wallet), patch.dict(os.environ, {'DOCS_SAMPLE_ADDRESS': demo_wallet}):
            html = self.client.get('/docs').get_data(as_text=True)
        self.assertIn(demo_wallet, html)
        self.assertNotIn(default_wallet, html)
        for path in ('/agents.md', '/llms.txt', '/openapi.json'):
            self.assertIn(path, html)


if __name__ == '__main__':
    unittest.main()
