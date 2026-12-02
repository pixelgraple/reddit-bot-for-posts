"""Read-only browser sessions, authorized from the existing queue owner's desktop."""
import asyncio
import base64
import hashlib
import re
import secrets
import time

from aiohttp import web
from pool import Fault
from usage import WINDOWS

COOKIE = "__Secure-myvoice_usage"
COOKIE_PATH = "/myvoice/admin/"
ORIGIN = "https://beastai.net"
CODE_SECONDS = 120
SESSION_SECONDS = 8 * 3600


class WebAdmin:
    def __init__(self, pool, check_owner):
        self.pool = pool
        self.check_owner = check_owner
        self.codes = {}
        self.sessions = {}
        self.report_lock = asyncio.Lock()

    @staticmethod
    def token_key(raw):
        return hashlib.sha256(raw.encode("ascii")).digest()

    def issue(self, store, value, lifetime, limit):
        now = time.monotonic()
        for key, expiry in tuple(store.items()):
            if expiry <= now:
                del store[key]
        if len(store) >= limit:
            del store[next(iter(store))]
        store[self.token_key(value)] = now + lifetime

    @staticmethod
    def same_origin(req):
        if req.headers.get("Origin") != ORIGIN or req.content_type != "application/json":
            raise Fault(403, "Use the sign-in page on beastai.net.")

    def require_session(self, req):
        raw = req.cookies.get(COOKIE, "")
        if re.fullmatch(r"[a-zA-Z0-9_-]{43}", raw):
            key = self.token_key(raw)
            if self.sessions.get(key, 0) > time.monotonic():
                return key
            self.sessions.pop(key, None)
        raise Fault(401, "Sign in from your My Voice owner desktop.")

    async def new_code(self, req):
        self.check_owner(req)
        code = base64.b32encode(secrets.token_bytes(15)).decode("ascii")
        self.issue(self.codes, code, CODE_SECONDS, 32)
        return web.json_response({"code": code, "expiresIn": CODE_SECONDS})

    async def login(self, req):
        self.same_origin(req)
        body = await req.json()
        value = body.get("code") if isinstance(body, dict) else None
        code = value.strip().upper().replace("-", "") if isinstance(value, str) and len(value) <= 64 else ""
        if not re.fullmatch(r"[A-Z2-7]{24}", code) or self.codes.pop(self.token_key(code), 0) <= time.monotonic():
            raise Fault(403, "That code has expired or was already used. Open My Voice Admin to get a new one.")
        old = req.cookies.get(COOKIE, "")
        if re.fullmatch(r"[a-zA-Z0-9_-]{43}", old):
            self.sessions.pop(self.token_key(old), None)
        session = secrets.token_urlsafe(32)
        self.issue(self.sessions, session, SESSION_SECONDS, 64)
        result = web.json_response({"ok": True})
        result.set_cookie(COOKIE, session, max_age=SESSION_SECONDS, path=COOKIE_PATH, secure=True,
                          httponly=True, samesite="Strict")
        return result

    async def logout(self, req):
        self.same_origin(req)
        self.sessions.pop(self.require_session(req))
        result = web.json_response({"ok": True})
        result.set_cookie(COOKIE, "", max_age=0, path=COOKIE_PATH, secure=True, httponly=True, samesite="Strict")
        return result

    async def people(self, req):
        self.require_session(req)
        period = req.query.get("range", "all")
        query = ""
        if req.method == "POST":
            self.same_origin(req)
            body = await req.json()
            query = body.get("q") if isinstance(body, dict) else None
        try:
            page = int(req.query.get("page", "1"))
        except ValueError:
            raise Fault(400, "Invalid report page.") from None
        if period not in ("all", *WINDOWS) or not isinstance(query, str) or len(query) > 80 or not 1 <= page <= 2**31:
            raise Fault(400, "Invalid report filter.")
        async with self.report_lock:
            data = await asyncio.to_thread(self.pool.usage.people, period, query, page, 25, time.time())
        return web.json_response(data)

    async def history(self, req):
        self.require_session(req)
        period = req.query.get("range", "24h")
        if period not in WINDOWS:
            raise Fault(400, "Choose 24h, 7d or 30d.")
        async with self.report_lock:
            data = await asyncio.to_thread(self.pool.usage.report, period, time.time())
        return web.json_response(data)

    def mount(self, app):
        app.router.add_post("/v1/owner/web-login", self.new_code)
        app.router.add_post("/admin/login", self.login)
        app.router.add_post("/admin/logout", self.logout)
        app.router.add_get("/admin/api/people", self.people)
        app.router.add_post("/admin/api/people", self.people)
        app.router.add_get("/admin/api/history", self.history)
