import asyncio
import hashlib
import hmac
from html.parser import HTMLParser
from pathlib import Path
import secrets
import tempfile
import unittest
import uuid
from unittest.mock import patch

from aiohttp.test_utils import TestClient, TestServer
from pool import NOW, Pool, Worker
from server import application
from web_admin import COOKIE, ORIGIN


class Rules(HTMLParser):
    def __init__(self):
        super().__init__()
        self.numbers = []
        self.number = None

    def handle_starttag(self, tag, attrs):
        if tag == "ol":
            self.number = int(dict(attrs).get("start", "1"))
        elif tag == "li" and self.number is not None:
            self.numbers.append(self.number)
            self.number += 1

    def handle_endtag(self, tag):
        if tag == "ol":
            self.number = None


class ModerationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        self.owner = secrets.token_urlsafe(48)
        (self.directory / "owner-token").write_text(self.owner)
        self.browser = {"Authorization": "Bearer mv1." + "a"*64}
        self.other = {"Authorization": "Bearer mv1." + "b"*64}
        await self.start_broker()

    async def start_broker(self):
        self.pool = Pool(self.directory)
        self.pool.workers["test"] = Worker("test", {"name":"Fixture GPU"}, online=True, seen=NOW(), checked=NOW())
        self.entered = asyncio.Event()
        self.cancelled = asyncio.Event()

        async def hold(worker, request, receive):
            self.entered.set()
            try:
                await asyncio.Event().wait()
            finally:
                self.cancelled.set()

        self.pool.rpc = hold
        with patch("server.Pool", return_value=self.pool):
            self.client = TestClient(TestServer(application(self.directory)))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        response = await self.client.post("/v1/owner/web-login", headers={"Authorization":"Bearer "+self.owner})
        offer = await response.json()
        login = await self.client.post("/admin/login", headers={"Origin":ORIGIN}, json={"code":offer["code"]})
        self.auth = {"Cookie":COOKIE+"="+login.cookies[COOKIE].value, "Origin":ORIGIN}

    async def submit(self, browser, reddit=None, kind="chat", nonce=None):
        req = {"action":"embed", "input":["fixture"]} if kind == "embed" else {
            "action":"chat", "messages":[{"role":"user", "content":"fixture"}]}
        return await self.client.post("/v1/jobs", headers=browser, json={"requestId":nonce or str(uuid.uuid4()),
                                      "request":req, "redditUsername":reddit})

    async def ban(self, kind, target, reason="spam"):
        response = await self.client.post("/admin/api/bans", headers=self.auth,
                                          json={"kind":kind, "target":target, "reason":reason})
        self.assertEqual(response.status, 200, await response.text())

    async def bans(self):
        return await (await self.client.get("/admin/api/bans", headers=self.auth)).json()

    async def revoke(self, ban_id):
        response = await self.client.post("/admin/api/bans/revoke", headers=self.auth, json={"id":ban_id})
        self.assertEqual(response.status, 200)
        return (await response.json())["removed"]

    async def test_terms_and_private_moderation(self):
        terms = await self.client.get("/terms")
        self.assertEqual(terms.status, 200)
        rules = Rules()
        rules.feed(await terms.text())
        self.assertEqual(rules.numbers, list(range(1,16)))
        self.assertIn('href="terms/"', await (await self.client.get("/")).text())
        self.assertEqual((await self.client.get("/admin/api/bans")).status, 401)
        for path in ("/admin/api/bans", "/admin/api/bans/revoke"):
            for headers, expected in (({},401), (self.browser,401), ({"Cookie":self.auth["Cookie"]},403),
                                      ({**self.auth,"Origin":"https://example.org"},403)):
                self.assertEqual((await self.client.post(path, headers=headers, json={})).status, expected)
            self.assertEqual((await self.client.post(path, headers=self.auth, data="{}")).status,403)
        for kind, target, reason in (("browser","a"*12,"spam"), ("reddit","reddit.com/user/x","spam"),
                                     ("reddit","good","tone"), ("other","good","spam")):
            result = await self.client.post("/admin/api/bans", headers=self.auth,
                                           json={"kind":kind,"target":target,"reason":reason})
            self.assertEqual(result.status,400)
        self.assertEqual((await self.bans())["total"], 0)

    async def test_running_ticket_retry_and_opt_in_across_browsers(self):
        nonce = str(uuid.uuid4())
        original = await self.submit(self.browser,"RiverNotes",nonce=nonce)
        self.assertEqual(original.status,202)
        ticket = "/v1/jobs/" + (await original.json())["id"]
        await asyncio.wait_for(self.entered.wait(), 2)
        pending = asyncio.create_task(self.client.get(ticket, headers=self.browser))
        await asyncio.sleep(.06)
        await self.ban("reddit"," /u/RIVERNOTES ")
        await asyncio.wait_for(self.cancelled.wait(), 2)
        response = await asyncio.wait_for(pending, 2)
        self.assertEqual(response.status,403)
        self.assertNotIn("rivernotes", (await response.text()).lower())
        self.assertEqual((await self.submit(self.browser,nonce=nonce)).status,403)
        self.assertEqual((await self.client.delete(ticket, headers=self.browser)).status,403)
        for browser in (self.browser, self.other):
            for action in ("embed","chat"):
                self.assertEqual((await self.submit(browser,"riverNotes",action)).status,403)
        self.assertEqual(self.pool.usage.owner_rows(2**63-1,10)[0]["state"],"cancelled")
        report = await (await self.client.get("/admin/api/people",headers=self.auth)).json()
        person = report["people"][0]
        self.assertIsNone(person["browserLabel"])
        self.assertEqual(person["banTarget"],"rivernotes")
        self.assertEqual(person["banId"],(await self.bans())["bans"][0]["id"])
        self.assertEqual((await self.submit(self.browser)).status,202)
        self.assertEqual((await self.submit(self.other,"SomeoneElse","embed")).status,202)
        public = (await (await self.client.get("/v1/dashboard")).text()).lower()
        self.assertNotIn("rivernotes",public)
        self.assertNotIn("ban",public)
        self.assertTrue(await self.revoke(person["banId"]))

    async def test_browser_stops_queued_requests_and_survives_restart(self):
        self.assertEqual((await self.submit(self.other,"OtherUser")).status,202)
        await asyncio.wait_for(self.entered.wait(),2)
        queued = await self.submit(self.browser,kind="embed")
        ticket = "/v1/jobs/" + (await queued.json())["id"]
        full = hmac.new(self.pool.usage.key,self.browser["Authorization"].encode(),hashlib.sha256).hexdigest()
        people = (await (await self.client.get("/admin/api/people",headers=self.auth)).json())["people"]
        self.assertTrue(any(p["banTarget"] == full and p["browserLabel"] == full[:12] for p in people))
        await self.ban("browser",full,"queue-abuse")
        await self.ban("browser",full,"spam")
        bans = await self.bans()
        self.assertEqual(bans["total"],1)
        record = bans["bans"][0]
        self.assertEqual((record["label"],record["reason"]),(full[:12],"queue-abuse"))
        self.assertEqual((await self.client.get(ticket,headers=self.browser)).status,403)
        status = await (await self.client.get("/v1/status",headers=self.browser)).json()
        self.assertEqual((status["waiting"],status["onlineUsers"],status["running"]),(0,1,1))
        self.assertFalse(self.cancelled.is_set())
        self.assertEqual(self.pool.usage.owner_rows(2**63-1,1)[0]["state"],"cancelled")
        await self.client.close()
        await self.start_broker()
        self.assertEqual((await self.bans())["bans"],[record])
        self.assertEqual((await self.submit(self.browser,"FreshName","chat")).status,403)
        self.assertEqual((await self.submit(self.browser,kind="embed")).status,403)
        before = len(self.pool.usage.owner_rows(2**63-1,10))
        self.assertEqual(before,2)
        self.assertTrue(await self.revoke(record["id"]))
        await self.ban("browser",full)
        self.assertFalse(await self.revoke(record["id"]))
        self.assertEqual((await self.submit(self.browser)).status,403)
        self.assertTrue(await self.revoke((await self.bans())["bans"][0]["id"]))
        self.assertEqual((await self.submit(self.browser,"FreshName","embed")).status,202)
        self.assertEqual((await self.bans())["total"],0)

    async def test_independent_bans_and_active_list_pagination(self):
        full = hmac.new(self.pool.usage.key,self.browser["Authorization"].encode(),hashlib.sha256).hexdigest()
        await self.ban("browser",full)
        await self.ban("reddit","u/RiverNotes")
        for index in range(24):
            await self.ban("reddit",f"Fixture{index}")
        latest = await self.bans()
        self.assertEqual((latest["total"],latest["pages"],len(latest["bans"])),(26,2,25))
        oldest = await (await self.client.get("/admin/api/bans?page=2",headers=self.auth)).json()
        self.assertTrue(await self.revoke(oldest["bans"][0]["id"]))
        self.assertEqual((await self.submit(self.browser,"RiverNotes")).status,403)
        self.assertEqual((await self.submit(self.browser,"AnotherName")).status,202)
