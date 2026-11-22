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
