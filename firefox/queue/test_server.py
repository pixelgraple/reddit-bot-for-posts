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
        (Path(state.name) / "owner-token").write_text(secrets.token_urlsafe(48))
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
