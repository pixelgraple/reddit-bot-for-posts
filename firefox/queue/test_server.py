import secrets
import tempfile
import unittest
from pathlib import Path

from aiohttp.test_utils import TestClient, TestServer
from server import application


class BrowserAccessTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        state = tempfile.TemporaryDirectory()
        self.addCleanup(state.cleanup)
        self.owner = secrets.token_urlsafe(48)
        (Path(state.name) / "owner-token").write_text(self.owner)
        self.client = TestClient(TestServer(application(state.name)))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.origin = "moz-extension://00000000-0000-4000-8000-000000000001"

    async def test_firefox_can_read_status_and_send_ticket_authorization(self):
        status = await self.client.get("/v1/status", headers={"Origin": self.origin})
        self.assertEqual(status.status, 200)
        self.assertEqual(status.headers["Access-Control-Allow-Origin"], self.origin)
        self.assertEqual((await status.json())["capacity"], 0)
        for path in ("/v1/status", "/v1/jobs", "/v1/jobs/example"):
            preflight = await self.client.options(path, headers={"Origin": self.origin,
                "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type"})
            self.assertEqual(preflight.status, 204)
            self.assertIn("Authorization", preflight.headers["Access-Control-Allow-Headers"])
            self.assertNotIn("Access-Control-Allow-Credentials", preflight.headers)

    async def test_owner_routes_and_foreign_websites_have_no_browser_grant(self):
        refused = await self.client.get("/v1/owner", headers={"Origin":self.origin})
        self.assertEqual(refused.status, 403)
        self.assertNotIn("Access-Control-Allow-Origin", refused.headers)
        public = await self.client.get("/v1/status",headers={"Origin":"https://example.org"})
        self.assertNotIn("Access-Control-Allow-Origin", public.headers)

    async def test_dashboard_stream_snapshot_and_private_usage(self):
        for period,bins in (("24h",24),("7d",28),("30d",30)):
            res = await self.client.get("/v1/dashboard?range="+period)
            summary = await res.json()
            self.assertEqual(len(summary["usage"]["series"]),bins)
            self.assertEqual(summary["usage"]["totals"]["operations"],0)
        bad = await self.client.get("/v1/dashboard?range=bogus")
        self.assertEqual(bad.status,400)
        stream = await self.client.get("/v1/dashboard/stream?range=7d")
        self.assertEqual(stream.content_type,"text/event-stream")
        self.assertEqual(await stream.content.readline(),b"event: snapshot\n")
        self.assertIn(b'"period":"7d"',await stream.content.readline())
        stream.close()
        denied = await self.client.get("/v1/owner/usage",headers={"Authorization":"Bearer mv1."+"0"*64})
        self.assertEqual(denied.status,403)
        auth = {"Authorization":"Bearer "+self.owner}
        res = await self.client.get("/v1/owner/usage",headers=auth)
        self.assertEqual(await res.json(),{"operations":[],"nextBefore":None})
        self.assertEqual((await self.client.get("/v1/owner/usage?before=-1",headers=auth)).status,400)
