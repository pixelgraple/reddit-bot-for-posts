#!/usr/bin/env python3
import asyncio
from contextlib import suppress
import hashlib
import hmac
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3

from aiohttp import web
from pool import Fault, NOW, Pool
from web_admin import WebAdmin

ROOT = Path(__file__).resolve().parent


def client_address(req):
    # Only the local Nginx proxy may supply X-Real-IP. Its route overwrites
    # that header after applying its trusted CDN real-IP configuration.
    try:
        peer = ipaddress.ip_address(req.remote or "")
        value = req.headers.get("X-Real-IP", "") if peer.is_loopback else str(peer)
        ip = ipaddress.ip_address(value)
        if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
            ip = ip.ipv4_mapped
        return str(ip) if ip.is_global and not ip.is_multicast else None
    except ValueError:
        return None


def application(directory):
    pool = Pool(directory)
    admin_token = (pool.dir / "owner-token").read_text().strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{40,128}", admin_token):
        raise RuntimeError("Set a strong URL-safe queue owner token before starting the service.")
    salt = secrets.token_bytes(32)

    @web.middleware
    async def errors(req, handler):
        try:
            response = await handler(req)
        except Fault as exc:
            response = web.json_response({"error": str(exc)}, status=exc.status)
        except (json.JSONDecodeError, UnicodeError):
            response = web.json_response({"error": "Invalid JSON."}, status=400)
        except sqlite3.OperationalError:
            response = web.json_response({"error":"The usage log is temporarily unavailable. Please retry."}, status=503)
        response.headers.update({"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
                                 "Referrer-Policy": "no-referrer"})
        if req.path == "/v1/status" or req.path == "/v1/jobs" or req.path.startswith("/v1/jobs/"):
            origin = req.headers.get("Origin", "")
            if re.fullmatch(r"moz-extension://[a-fA-F0-9-]{36}", origin):
                response.headers.update({"Access-Control-Allow-Origin": origin, "Vary": "Origin",
                                         "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
                                         "Access-Control-Allow-Headers": "Authorization, Content-Type",
                                         "Access-Control-Max-Age": "600"})
        return response

    app = web.Application(client_max_size=384 * 1024, middlewares=[errors])

    def client(req, required=True):
        raw = req.headers.get("Authorization", "")
        if not re.fullmatch(r"Bearer mv1\.[a-f0-9]{64}", raw):
            if required:
                raise Fault(401, "An anonymous My Voice session is required.")
            return None
        return hmac.new(pool.usage.key, raw.encode(), hashlib.sha256).hexdigest()

    def network(ip):
        return hmac.new(salt, (ip or "unknown").encode(), hashlib.sha256).hexdigest()

    def owner(req):
        supplied = req.headers.get("Authorization", "")
        if not hmac.compare_digest(supplied.encode(), ("Bearer " + admin_token).encode()):
            raise Fault(403, "Queue owner access is required.")

    async def status(req):
        ident = client(req, required=False)
        if ident and (ident in pool.present or len(pool.present) < 4096) and not pool.usage.restricted(ident):
            pool.present[ident] = NOW()
            ip = client_address(req)
            if ip:
                pool.present_ips[ident] = ip
            else:
                pool.present_ips.pop(ident, None)
        return web.json_response(pool.stats())

    subscribers = 0
    frame_key, frame = None, None

    def dashboard_frame():
        nonlocal frame_key, frame
        key = (int(NOW()), pool.usage.revision)
        if key != frame_key:
            frame = json.dumps({"queue": pool.stats()}, separators=(",", ":"), allow_nan=False)
            frame_key = key
        return frame

    async def snapshot(req):
        return web.Response(text=dashboard_frame(), content_type="application/json")

    async def stream(req):
        nonlocal subscribers
        if subscribers >= 128:
            raise Fault(503, "The live stream is busy. Refresh the dashboard snapshot.")
        subscribers += 1
        response = web.StreamResponse(headers={"Content-Type":"text/event-stream", "Cache-Control":"no-store",
                                      "X-Accel-Buffering":"no", "X-Content-Type-Options":"nosniff"})
        try:
            await response.prepare(req)
            previous, last_sent = None, 0
            while req.transport is not None and not req.transport.is_closing():
                frame = dashboard_frame()
                if frame != previous:
                    await asyncio.wait_for(response.write(("event: snapshot\ndata: "+frame+"\n\n").encode()), 5)
                    previous, last_sent = frame, NOW()
                elif NOW()-last_sent >= 12:
                    await asyncio.wait_for(response.write(b"event: pulse\ndata: 1\n\n"), 5)
                    last_sent = NOW()
                await asyncio.sleep(1)
        except (ConnectionError, asyncio.TimeoutError):
            pass
        finally:
            subscribers -= 1
        return response

    async def owner_usage(req):
        owner(req)
        try:
            before = int(req.query.get("before", str(2**63-1)))
            limit = int(req.query.get("limit","30"))
        except ValueError:
            raise Fault(400, "Invalid operation log page.") from None
        if not 1 <= before <= 2**63-1 or not 1 <= limit <= 100:
            raise Fault(400, "Invalid operation log page.")
        rows = pool.usage.owner_rows(before, limit+1)
        return web.json_response({"operations":rows[:limit], "nextBefore":rows[limit-1]["id"] if len(rows)>limit else None})

    async def submit(req):
        ip = client_address(req)
        job = pool.submit(await req.json(), client(req), network(ip))
        if ip and job.client in pool.present:
            pool.present_ips[job.client] = ip
        pool.remember_ip(job.client, ip)
        return web.json_response(pool.ticket(job, 0), status=202)

    def private_job(req):
        ident = client(req)
        job = pool.jobs.get(req.match_info["id"])
        if not job or job.client != ident:
            raise Fault(404, "This queue ticket expired or belongs to another session.")
        pool.check_access(ident, job.reddit)
        job.seen = NOW()
        return job

    async def events(req):
        job = private_job(req)
        try:
            cursor = int(req.query.get("after", "0"))
        except ValueError:
            raise Fault(400, "Invalid event cursor.") from None
        if not 0 <= cursor <= len(job.packets):
            raise Fault(400, "Invalid event cursor.")
        if cursor == len(job.packets) and job.state in ("queued", "running"):
            with suppress(asyncio.TimeoutError):
                await asyncio.wait_for(job.change.wait(), 2.5)
        if job.state == "running" and len(job.packets) > cursor:
            await asyncio.sleep(.055)
        pool.check_access(job.client, job.reddit)
        return web.json_response(pool.ticket(job, cursor))

    async def cancel(req):
        job = private_job(req)
        if job.state in ("queued", "running"):
            pool.stop(job, "The client cancelled the request.")
        return web.json_response({"ok": True})

    async def admin(req):
        owner(req)
        return web.json_response({"publicKey": (pool.dir / "inference_key.pub").read_text().strip(),
                                  "workers": [{"id": w.id, "name": w.config["name"], "online": w.usable()}
                                              for w in pool.workers.values() if not w.draining]})

    async def register(req):
        owner(req)
        ident = await pool.register(await req.json())
        return web.json_response({"id": ident}, status=201)

    async def remove(req):
        owner(req)
        async with pool.admin_lock:
            pool.remove(req.match_info["id"])
        return web.json_response({"ok": True})

    async def dashboard(req):
        pages = {"usage-admin": "admin.html", "terms": "terms.html"}
        name = req.match_info.get("asset") or pages.get(req.match_info.route.name, "index.html")
        return web.FileResponse(ROOT / name, headers={"Content-Security-Policy":
            "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
            "base-uri 'none'; frame-ancestors 'none'; form-action 'self'"})

    async def page_redirect(req):
        return web.Response(status=308, headers={"Location": req.path.rsplit("/", 1)[-1] + "/"})

    async def preflight(req):
        return web.Response(status=204)

    app.router.add_get("/", dashboard)
    app.router.add_get(r"/{asset:dashboard\.js|dashboard\.css}", dashboard)
    app.router.add_get("/terms", page_redirect)
    app.router.add_get("/terms/", dashboard, name="terms")
    app.router.add_get("/admin", page_redirect)
    app.router.add_get("/admin/", dashboard, name="usage-admin")
    app.router.add_get(r"/admin/{asset:admin\.js|history\.js|moderation\.js}", dashboard)
    WebAdmin(pool, owner).mount(app)
    app.router.add_get("/v1/status", status)
    app.router.add_get("/v1/dashboard", snapshot)
    app.router.add_get("/v1/dashboard/stream", stream)
    app.router.add_post("/v1/jobs", submit)
    app.router.add_get("/v1/jobs/{id}", events)
    app.router.add_delete("/v1/jobs/{id}", cancel)
    for path in ("/v1/status", "/v1/jobs", "/v1/jobs/{id}"):
        app.router.add_route("OPTIONS", path, preflight)
    app.router.add_get("/v1/owner", admin)
    app.router.add_get("/v1/owner/usage", owner_usage)
    app.router.add_post("/v1/owner/workers", register)
    app.router.add_delete("/v1/owner/workers/{id}", remove)

    async def lifecycle(_):
        loop = asyncio.create_task(pool.run())
        yield
        loop.cancel()
        await asyncio.gather(loop, return_exceptions=True)
        children = list(pool.tasks)
        for task in children:
            task.cancel()
        await asyncio.gather(*children, return_exceptions=True)
        pool.usage.close()

    app.cleanup_ctx.append(lifecycle)
    return app


if __name__ == "__main__":
    os.umask(0o077)
    web.run_app(application(os.environ.get("MYVOICE_QUEUE_STATE", "/var/lib/myvoice-queue")),
                host="127.0.0.1", port=int(os.environ.get("MYVOICE_QUEUE_PORT", "18176")), access_log=None,
                shutdown_timeout=3)
