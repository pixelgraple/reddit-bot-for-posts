import secrets
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from aiohttp.test_utils import TestClient, TestServer
from server import application
from web_admin import COOKIE, COOKIE_PATH, ORIGIN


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
        summary = await (await self.client.get("/v1/dashboard?range=24h")).json()
        self.assertEqual(set(summary), {"queue"})
        self.assertEqual(summary["queue"]["onlineUsers"], 0)
        stream = await self.client.get("/v1/dashboard/stream?range=7d")
        self.assertEqual(stream.content_type,"text/event-stream")
        self.assertEqual(await stream.content.readline(),b"event: snapshot\n")
        self.assertIn(b'data: {"queue":', await stream.content.readline())
        stream.close()
        denied = await self.client.get("/v1/owner/usage",headers={"Authorization":"Bearer mv1."+"0"*64})
        self.assertEqual(denied.status,403)
        auth = {"Authorization":"Bearer "+self.owner}
        res = await self.client.get("/v1/owner/usage",headers=auth)
        self.assertEqual(await res.json(),{"operations":[],"nextBefore":None})
        self.assertEqual((await self.client.get("/v1/owner/usage?before=-1",headers=auth)).status,400)

    async def code(self):
        response = await self.client.post("/v1/owner/web-login", headers={"Authorization": "Bearer " + self.owner})
        self.assertEqual(response.status, 200)
        return (await response.json())["code"]

    async def sign_in(self, code, origin=ORIGIN):
        return await self.client.post("/admin/login", json={"code": code}, headers={"Origin": origin})

    async def test_web_session_cannot_manage_workers_and_expires_on_logout(self):
        for path in ("/admin/api/people","/admin/api/history"):
            self.assertEqual((await self.client.get(path)).status, 401)
        self.assertEqual((await self.client.post("/v1/owner/web-login")).status, 403)
        code = await self.code()
        self.assertEqual((await self.sign_in(code, "https://example.org")).status, 403)
        result = await self.sign_in(code)
        self.assertEqual(result.status, 200)
        cookie = result.cookies[COOKIE]
        self.assertTrue(cookie["secure"] and cookie["httponly"])
        self.assertEqual((cookie["samesite"], cookie["path"]), ("Strict", COOKIE_PATH))
        self.assertEqual(result.headers["Cache-Control"], "no-store")
        self.assertEqual((await self.sign_in(code)).status, 403)
        auth = {"Cookie": COOKIE+"="+cookie.value, "Origin": ORIGIN}
        people = await (await self.client.get("/admin/api/people", headers=auth)).json()
        self.assertEqual(people["people"], [])
        for period, bins in (("24h",24),("7d",28),("30d",30)):
            history = await (await self.client.get("/admin/api/history?range="+period, headers=auth)).json()
            self.assertEqual(len(history["series"]), bins)
        self.assertEqual((await self.client.get("/admin/api/people?page=0", headers=auth)).status, 400)
        self.assertEqual((await self.client.post("/admin/api/people", headers=auth, json={"q":[]})).status, 400)
        self.assertEqual((await self.client.get("/v1/owner", headers=auth)).status, 403)
        self.assertEqual((await self.client.post("/v1/owner/web-login", headers=auth)).status, 403)
        self.assertEqual((await self.client.post("/admin/logout", headers=auth, json={})).status, 200)
        self.assertEqual((await self.client.get("/admin/api/people", headers=auth)).status, 401)

    async def test_expiry_of_code_and_browser_session(self):
        with patch("web_admin.CODE_SECONDS", -1):
            expired = await self.code()
        self.assertEqual((await self.sign_in(expired)).status, 403)
        code = await self.code()
        with patch("web_admin.SESSION_SECONDS", -1):
            result = await self.sign_in(code)
        auth = {"Cookie": COOKIE+"="+result.cookies[COOKIE].value}
        self.assertEqual((await self.client.get("/admin/api/people", headers=auth)).status, 401)
