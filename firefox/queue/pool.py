"""One FIFO dispatch slot per verified GPU. Only registrations persist across restarts."""
import asyncio
from collections import deque
from contextlib import suppress
from dataclasses import dataclass, field
import hashlib
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import secrets
import socket
import statistics
import tempfile
import time

WRITER = "richardyoung/qwen3-4b-instruct-2507-abliterated"
EMBED = "nomic-embed-text"
NOW = time.monotonic
MAX_QUEUED = 40
MAX_WAIT = 900


class Fault(Exception):
    def __init__(self, status, message):
        self.status = status
        super().__init__(message)


def atomic(path, contents):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as f:
        f.write(contents)
    os.replace(f.name, path)


def clean_request(body):
    if not isinstance(body, dict):
        raise Fault(400, "Invalid drafting request.")
    action = body.get("action")
    if action == "chat":
        if body.get("model") not in (None, "", WRITER, WRITER + ":latest"):
            raise Fault(400, "The public queue runs the standard My Voice writing model. Select that model in Writing style.")
        messages = body.get("messages")
        if not isinstance(messages, list) or not 1 <= len(messages) <= 50:
            raise Fault(400, "Invalid draft messages.")
        clean = []
        for msg in messages:
            if not isinstance(msg, dict) or msg.get("role") not in ("user", "assistant", "system") or not isinstance(msg.get("content"), str):
                raise Fault(400, "Invalid draft message.")
            clean.append({"role": msg["role"], "content": msg["content"]})
        if sum(len(m["content"]) for m in clean) > 100_000:
            raise Fault(413, "This draft exceeds the public context limit.")
        try:
            tokens = int(body.get("maxTokens", 550))
            temp = float(body.get("temperature", 0.65))
        except (TypeError, ValueError, OverflowError):
            raise Fault(400, "Invalid writing settings.") from None
        if not 1 <= tokens <= 1024 or not math.isfinite(temp) or not 0 <= temp <= 1.5:
            raise Fault(400, "Invalid writing settings.")
        return {"action": action, "model": WRITER, "messages": clean, "temperature": temp, "maxTokens": tokens}
    if action == "embed":
        values = body.get("input")
        values = [values] if isinstance(values, str) else values
        if not isinstance(values, list) or not 1 <= len(values) <= 16 or not all(isinstance(x, str) for x in values):
            raise Fault(400, "Invalid reference passages.")
        if sum(map(len, values)) > 100_000:
            raise Fault(413, "The reference batch is too large.")
        return {"action": action, "input": values}
    raise Fault(400, "The public queue supports drafting and reference indexing.")


@dataclass
class Job:
    id: str
    client: str
    network: str
    nonce: str
    payload: dict
    action: str
    state: str = "queued"
    queued: float = field(default_factory=NOW)
    seen: float = field(default_factory=NOW)
    started: float = 0
    ended: float = 0
    first: float | None = None
    load: float | None = None
    error: str = ""
    packets: list = field(default_factory=list)
    change: asyncio.Event = field(default_factory=asyncio.Event)
    cancel: bool = False

    def notify(self):
        self.change.set()
        self.change = asyncio.Event()


@dataclass
class Worker:
    id: str
    config: dict
    online: bool = False
    warm: bool = False
    vram: int = 0
    seen: float = 0
    checked: float = 0
    active: str = ""
    probing: bool = False
    draining: bool = False

    def usable(self):
        return self.online and not self.draining and (bool(self.active) or NOW() - self.seen < 45)


class Pool:
    def __init__(self, directory):
        self.dir = Path(directory)
        self.file = self.dir / "workers.json"
        configs = json.loads(self.file.read_text()) if self.file.exists() else {}
        self.workers = {k: Worker(k, v) for k, v in configs.items()}
        self.jobs = {}
        self.present = {}
        self.submissions = {}
        self.samples = {kind: deque(maxlen=80) for kind in ("chat", "embed")}
        self.last = None
        self.tasks = set()
        self.admin_lock = asyncio.Lock()

    def save(self):
        atomic(self.file, json.dumps({k: w.config for k, w in self.workers.items() if not w.draining}))

    def task(self, awaitable):
        task = asyncio.create_task(awaitable)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)
        return task

    async def register(self, data):
        if not isinstance(data, dict):
            raise Fault(400, "Invalid worker details.")
        host, user, port = data.get("host", ""), data.get("user", ""), data.get("port")
        label = data.get("name", "")
        if not isinstance(label, str) or not 1 <= len(label.strip()) <= 64 or any(ord(c) < 32 for c in label):
            raise Fault(400, "Give the GPU a display name of up to 64 characters.")
        if not isinstance(user, str) or not re.fullmatch(r"[a-z_][a-z0-9_-]{0,31}", user) or type(port) is not int or not 1 <= port <= 65535:
            raise Fault(400, "Invalid worker SSH destination.")
        try:
            ip = ipaddress.ip_address(host)
        except ValueError:
            if not isinstance(host, str) or not re.fullmatch(r"(?:[a-z0-9][a-z0-9-]*\.)+vast\.ai", host):
                raise Fault(400, "Use a public rental IP or Vast SSH hostname.") from None
            info = await asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)
            addresses = [ipaddress.ip_address(item[4][0]) for item in info]
            if not addresses or any(not a.is_global or a.is_multicast for a in addresses):
                raise Fault(400, "The rental must resolve to a public address.")
            ip = next((a for a in addresses if a.version == 4), addresses[0])
        if not ip.is_global or ip.is_multicast:
            raise Fault(400, "Use a public rental address.")
        key = data.get("hostKey", "")
        if not isinstance(key, str) or not re.fullmatch(r"ssh-ed25519 [A-Za-z0-9+/]{68}", key):
            raise Fault(400, "A pinned Ed25519 SSH host key is required.")
        ident = hashlib.sha256(f"{ip}:{port}".encode()).hexdigest()[:18]
        cfg = {"ip": str(ip), "port": port, "user": user, "name": label.strip(), "hostKey": key}
        async with self.admin_lock:
            old = self.workers.get(ident)
            if old and old.config["hostKey"] != key:
                raise Fault(409, "Remove the old registration before replacing its SSH host key.")
            if not old and len(self.workers) >= 32:
                raise Fault(409, "The pool already has 32 registered GPUs.")
            worker = Worker(ident, cfg)
            pin = self.dir / ("host-" + ident)
            atomic(pin, "myvoice-worker " + key + "\n")
            try:
                await self.probe(worker)
                if not worker.online:
                    raise Fault(422, "The queue could not verify both models over the restricted connection.")
            except Exception:
                if not old:
                    pin.unlink(missing_ok=True)
                raise
            if old:
                old.config = cfg
                old.online, old.warm, old.vram, old.seen = True, worker.warm, worker.vram, worker.seen
                old.draining = False
            else:
                self.workers[ident] = worker
            self.save()
            return ident

    def remove(self, ident):
        worker = self.workers.get(ident)
        if not worker:
            raise Fault(404, "Unknown GPU.")
        worker.draining = True
        self.save()
        self.reap_workers()

    def reap_workers(self):
        for ident, worker in list(self.workers.items()):
            if worker.draining and not worker.active and not worker.probing:
                self.workers.pop(ident)
                (self.dir / ("host-" + ident)).unlink(missing_ok=True)

    async def rpc(self, worker, payload, receive):
        cfg = worker.config
        socket_id = hashlib.sha256(f"{worker.id} {cfg['user']} {cfg['hostKey']}".encode()).hexdigest()[:24]
        proc = await asyncio.create_subprocess_exec(
            "/usr/bin/ssh", "-F", "/dev/null", "-T", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes",
            "-o", "ClearAllForwardings=yes", "-o", "StrictHostKeyChecking=yes", "-o", "HostKeyAlias=myvoice-worker",
            "-o", "HostKeyAlgorithms=ssh-ed25519", "-o", "UserKnownHostsFile=" + str(self.dir / ("host-" + worker.id)),
            "-o", "GlobalKnownHostsFile=/dev/null", "-o", "ConnectTimeout=7", "-o", "ServerAliveInterval=10",
            "-o", "ServerAliveCountMax=2", "-o", "ControlMaster=auto", "-o", "ControlPersist=45",
            "-o", "ControlPath=" + str(self.dir / ("sock-" + socket_id)),
            "-i", str(self.dir / "inference_key"), "-p", str(cfg["port"]), cfg["user"] + "@" + cfg["ip"], "myvoice-inference",
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
        try:
            proc.stdin.write(json.dumps(payload).encode() + b"\n")
            await proc.stdin.drain()
            proc.stdin.close()
            while line := await proc.stdout.readline():
                packet = json.loads(line)
                if packet.get("error"):
                    raise RuntimeError("The GPU could not complete this request.")
                receive(packet)
                if packet.get("done"):
                    return
            raise RuntimeError("The GPU disconnected before completing this request.")
        finally:
            if proc.returncode is None:
                with suppress(ProcessLookupError):
                    proc.terminate()
            with suppress(asyncio.TimeoutError):
                await asyncio.wait_for(proc.wait(), 3)
            if proc.returncode is None:
                with suppress(ProcessLookupError):
                    proc.kill()
                await proc.wait()

    async def probe(self, worker):
        worker.probing, worker.checked = True, NOW()
        try:
            results = []
            await asyncio.wait_for(self.rpc(worker, {"action": "models"}, results.append), 14)
            data = results[-1]
            models = {m.removesuffix(":latest") for m in data.get("models", [])}
            worker.online = WRITER in models and EMBED in models
            worker.warm, worker.vram, worker.seen = bool(data.get("warm")), int(data.get("vramBytes", 0)), NOW()
        except (OSError, ValueError, IndexError, RuntimeError, asyncio.TimeoutError):
            worker.online, worker.warm, worker.vram = False, False, 0
        finally:
            worker.probing = False

    def waiting(self):
        return [j for j in self.jobs.values() if j.state == "queued"]

    def active(self):
        return [j for j in self.jobs.values() if j.state == "running"]

    def average(self, action):
        values = self.samples[action]
        return round(statistics.median(x["runSeconds"] for x in values), 2) if values else None

    def eta(self, before):
        slots = []
        for w in self.workers.values():
            if not w.usable():
                continue
            j = self.jobs.get(w.active)
            if not j:
                slots.append(0.0)
            else:
                typical = self.average(j.action)
                slots.append(max(1, typical - (NOW() - j.started)) if typical is not None else math.inf)
        if not slots:
            return None
        for j in before:
            i = slots.index(min(slots))
            typical = self.average(j.action)
            slots[i] += typical if typical is not None else math.inf
        value = min(slots)
        return math.ceil(value) if math.isfinite(value) else None

    def stats(self):
        waiting = self.waiting()
        workers = [w for w in self.workers.values() if not w.draining]
        online = [w for w in workers if w.usable()]
        active = self.active()
        clients = {c for c, seen in self.present.items() if NOW() - seen < 75} | {j.client for j in waiting + active}
        return {"onlineUsers": len(clients), "waitingUsers": len({j.client for j in waiting}),
                "waiting": len(waiting), "running": len(active), "capacity": len(online), "registered": len(workers),
                "nextWaitSeconds": self.eta(waiting), "typicalDraftSeconds": self.average("chat"),
                "lastDraft": self.last, "workers": [{"name": w.config["name"], "online": w.usable(),
                "warm": w.warm and w.usable(), "busy": bool(w.active), "vramBytes": w.vram if w.usable() else 0} for w in workers]}

    def submit(self, body, client, network):
        if not isinstance(body, dict) or not isinstance(body.get("requestId"), str) or not re.fullmatch(r"[a-f0-9-]{32,40}", body["requestId"]):
            raise Fault(400, "A request ID is required.")
        nonce = body["requestId"]
        for old in self.jobs.values():
            if old.client == client and old.nonce == nonce:
                return old
        payload = clean_request(body.get("request"))
        if not any(w.usable() for w in self.workers.values()):
            raise Fault(503, "The public GPUs are offline. Try again when a slot is online.")
        pending = self.waiting() + self.active()
        if len(pending) >= MAX_QUEUED or len(self.jobs) >= 160:
            raise Fault(429, "The public queue is full. Try again shortly.")
        if any(j.client == client for j in pending):
            raise Fault(429, "This browser already has a job in the public queue.")
        times = self.submissions.setdefault(network, deque())
        while times and NOW() - times[0] > 60:
            times.popleft()
        if sum(j.network == network for j in pending) >= 4 or len(times) >= 24:
            raise Fault(429, "This connection has reached its public queue limit. Try again shortly.")
        times.append(NOW())
        job = Job(secrets.token_urlsafe(20), client, network, nonce, payload, payload["action"])
        self.jobs[job.id] = job
        return job

    def ticket(self, job, cursor):
        before = self.waiting()
        position = before.index(job) + 1 if job.state == "queued" else 0
        return {"id": job.id, "state": job.state, "position": position,
                "waitSeconds": round((job.started or job.ended or NOW()) - job.queued, 2),
                "etaSeconds": self.eta(before[:position-1]) if position else 0, "error": job.error,
                "cursor": len(job.packets), "packets": job.packets[cursor:]}

    def stop(self, job, message):
        job.cancel, job.error = True, message
        if job.state == "queued":
            job.state, job.ended, job.payload = "failed", NOW(), {}
        job.notify()

    async def execute(self, worker, job):
        def receive(p):
            if job.cancel:
                raise RuntimeError("Request cancelled.")
            if isinstance(p.get("text"), str):
                if job.first is None:
                    job.first = NOW() - job.started
                job.packets.append({"text": p["text"]})
            elif isinstance(p.get("vector"), list):
                job.packets.append({"vector": p["vector"]})
            if p.get("done") and isinstance(p.get("loadSeconds"), (float, int)):
                job.load = round(p["loadSeconds"], 4)
            job.notify()
        try:
            await asyncio.wait_for(self.rpc(worker, job.payload, receive), 245)
            job.state = "done"
            metrics = {"waitSeconds": round(job.started - job.queued, 2), "runSeconds": round(NOW() - job.started, 2),
                       "firstTextSeconds": None if job.first is None else round(job.first, 2), "modelLoadSeconds": job.load}
            self.samples[job.action].append(metrics)
            if job.action == "chat":
                self.last = metrics
            worker.seen = NOW()
        except (asyncio.TimeoutError, OSError, ValueError, RuntimeError):
            job.state = "failed"
            job.error = job.error or "The GPU interrupted this request. Start a new draft to try again."
            worker.checked = 0
        finally:
            job.ended, job.payload, worker.active = NOW(), {}, ""
            job.notify()

    async def run(self):
        while True:
            now = NOW()
            self.reap_workers()
            for job in list(self.jobs.values()):
                if job.state == "queued" and (now-job.seen > 45 or now-job.queued > MAX_WAIT):
                    self.stop(job, "This queue ticket expired.")
                elif job.ended and now-job.ended > 35:
                    self.jobs.pop(job.id, None)
            self.present = {k: v for k, v in self.present.items() if now-v < 75}
            self.submissions = {k: v for k, v in self.submissions.items() if v and now-v[-1] < 60}
            waiting = deque(self.waiting())
            for worker in list(self.workers.values()):
                if worker.draining or worker.active or worker.probing:
                    continue
                if waiting and worker.usable():
                    job = waiting.popleft()
                    worker.active, job.state, job.started = job.id, "running", NOW()
                    job.notify()
                    self.task(self.execute(worker, job))
                elif now-worker.checked > (12 if worker.online else 8):
                    worker.probing = True
                    self.task(self.probe(worker))
            await asyncio.sleep(0.12)
