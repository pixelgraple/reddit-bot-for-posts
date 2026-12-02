import asyncio
import hashlib
import hmac
from pathlib import Path
import secrets
import sqlite3
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import uuid

from aiohttp.test_utils import TestClient, TestServer
from pool import NOW, Pool, Worker
from server import application, client_address
from usage import IP_RETENTION_SECONDS, UsageLog
from web_admin import COOKIE, ORIGIN


class AddressAndWaitTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.log = UsageLog(Path(self.temp.name))
        self.addCleanup(self.log.close)

    def test_proxy_address_only_from_local_peer(self):
        def req(peer, **headers):
            return SimpleNamespace(remote=peer, headers=headers)
        self.assertEqual(client_address(req('127.0.0.1', **{'X-Real-IP': '8.8.8.8'})), '8.8.8.8')
        self.assertEqual(client_address(req('::1', **{'X-Real-IP': '::ffff:8.8.8.8'})), '8.8.8.8')
        self.assertEqual(client_address(req('1.1.1.1', **{'X-Real-IP': '8.8.8.8'})), '1.1.1.1')
        self.assertIsNone(client_address(req('127.0.0.1', **{'X-Real-IP': '8.8.8.8, 1.1.1.1'})))
        self.assertIsNone(client_address(req('127.0.0.1', **{'CF-Connecting-IP': '8.8.8.8'})))
        self.assertIsNone(client_address(req('127.0.0.1')))

    def test_wait_uses_only_started_operations_and_ignores_person_search(self):
        now = int(time.time())
        def add(client, age, started, wait, state='done', reddit=None):
            self.log.db.execute("""INSERT INTO operations(client,nonce,reddit,kind,model,state,queued,started,wait_seconds)
                                VALUES(?,?,?,'chat','fixture',?,?,?,?)""",
                                (client, str(uuid.uuid4()), reddit, state, now-age,
                                 now-age+1 if started else None, wait))
        add('a'*64, 60, True, 2)
        add('b'*64, 200, True, 8, 'cancelled', 'NamedUser')
        add('a'*64, 48*3600, True, 20)
        add('a'*64, 10, False, 100, 'cancelled')
        add('a'*64, 10, True, None, 'running')
        add('a'*64, 10, True, -1)
        all_time = self.log.people('all', '', 1, 25, now)
        self.assertEqual(all_time['queueWait'], {'averageSeconds': 10.0, 'count': 3})
        one_day = self.log.people('24h', 'browser aaaa', 1, 25, now)
        self.assertEqual(one_day['queueWait'], {'averageSeconds': 5.0, 'count': 2})
        self.assertEqual(len(one_day['people']), 1)

    def test_ip_retention_and_anonymous_row(self):
        now = int(time.time())
        browser, old = 'a'*64, 'b'*64
        for client, reddit in ((browser, None), (browser, 'NamedUser'), (old, None)):
            self.log.db.execute("""INSERT INTO operations(client,nonce,reddit,kind,model,state,queued)
                                VALUES(?,?,?,'chat','fixture','done',?)""",
                                (client, str(uuid.uuid4()), reddit, now))
        with patch('usage.time.time', return_value=now-IP_RETENTION_SECONDS-1):
            self.log.remember_ip(old, '1.1.1.1')
        with patch('usage.time.time', return_value=now):
            self.log.remember_ip(browser, '8.8.8.8')
        people = self.log.people('all', '', 1, 25, now)['people']
        anonymous = next(row for row in people if row['browserLabel'] == browser[:12])
        named = next(row for row in people if row['redditUsername'] == 'NamedUser')
        expired = next(row for row in people if row['browserLabel'] == old[:12])
        self.assertEqual(anonymous['ipAddress'], '8.8.8.8')
        self.assertIsNone(named['ipAddress'])
        self.assertIsNone(expired['ipAddress'])
        self.assertEqual(set(self.log.addresses([browser, old], now)), {browser})
        with patch('usage.time.time', return_value=now):
            self.log.purge_ips()
        self.assertEqual(self.log.db.execute('SELECT COUNT(*) FROM browser_ips').fetchone()[0], 1)


class OnlineAdminTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.owner = secrets.token_urlsafe(48)
        (self.root / 'owner-token').write_text(self.owner)
        self.pool = Pool(self.root)
        with patch('server.Pool', return_value=self.pool):
            self.client = TestClient(TestServer(application(self.root)))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)

    async def admin(self):
        offer = await (await self.client.post('/v1/owner/web-login', headers={'Authorization': 'Bearer '+self.owner})).json()
        login = await self.client.post('/admin/login', json={'code': offer['code']}, headers={'Origin': ORIGIN})
        return {'Cookie': COOKIE+'='+login.cookies[COOKIE].value}

    async def test_live_browsers_are_private_and_count_shared_ips(self):
        self.assertEqual((await self.client.get('/admin/api/online')).status, 401)
        for letter in ('a', 'b'):
            headers = {'Authorization': 'Bearer mv1.' + letter*64, 'X-Real-IP': '8.8.8.8'}
            self.assertEqual((await self.client.get('/v1/status', headers=headers)).status, 200)
        public = await (await self.client.get('/v1/dashboard')).text()
        self.assertNotIn('8.8.8.8', public)
        auth = await self.admin()
        response = await self.client.get('/admin/api/online', headers=auth)
        self.assertEqual(response.headers['Cache-Control'], 'no-store')
        data = await response.json()
        self.assertEqual((data['total'], data['distinctIps'], data['unknownIps']), (2, 1, 0))
        self.assertEqual({row['ipAddress'] for row in data['browsers']}, {'8.8.8.8'})
        expected = {hmac.new(self.pool.usage.key, ('Bearer mv1.'+letter*64).encode(), hashlib.sha256).hexdigest()[:12]
                    for letter in ('a', 'b')}
        self.assertEqual({row['browserLabel'] for row in data['browsers']}, expected)

    async def test_checkin_ip_stays_in_memory(self):
        with patch.object(self.pool.usage, 'remember_ip', side_effect=sqlite3.OperationalError('locked')) as write:
            response = await self.client.get('/v1/status', headers={'Authorization':'Bearer mv1.'+'c'*64, 'X-Real-IP':'8.8.8.8'})
        self.assertEqual(response.status, 200)
        write.assert_not_called()
        auth = await self.admin()
        data = await (await self.client.get('/admin/api/online', headers=auth)).json()
        self.assertEqual((data['total'], data['unknownIps']), (1, 0))
        self.assertEqual(data['browsers'][0]['ipAddress'], '8.8.8.8')
        self.assertEqual(self.pool.usage.db.execute('SELECT COUNT(*) FROM browser_ips').fetchone()[0], 0)

    async def test_request_records_ip_and_failed_ip_write_does_not_break_queue(self):
        self.pool.workers['slot'] = Worker('slot', {'name':'Fixture'}, online=True, seen=NOW(), checked=NOW())
        async def hold(worker, request, receive):
            await asyncio.Event().wait()
        self.pool.rpc = hold
        async def submit(letter):
            return await self.client.post('/v1/jobs', headers={'Authorization':'Bearer mv1.'+letter*64, 'X-Real-IP':'8.8.8.8'},
                json={'requestId': str(uuid.uuid4()), 'request': {'action':'chat', 'messages':[{'role':'user', 'content':'fixture'}]}})
        self.assertEqual((await submit('a')).status, 202)
        self.assertEqual(self.pool.usage.db.execute('SELECT ip FROM browser_ips').fetchone()[0], '8.8.8.8')
        with patch.object(self.pool.usage, 'remember_ip', side_effect=sqlite3.OperationalError('locked')):
            self.assertEqual((await submit('b')).status, 202)


if __name__ == '__main__':
    unittest.main()
