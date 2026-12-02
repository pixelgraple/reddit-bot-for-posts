#!/usr/bin/python3
import fcntl
import http.client
import json
import os
import struct
import subprocess
import sys
import tempfile

import cloud
import model_rpc
import public_pool
from cloud import HERE, STATE, atomic, read

CONFIG = STATE / "connection.json"
JOB = STATE / "job.json"
CLOUD_SETUP_VERSION = 4


def config():
    return read(CONFIG, {"mode": "local"})


def ready(names):
    return all(model in names or model + ":latest" in names for model in (model_rpc.CHAT, model_rpc.EMBED))


def progress(message, state="running"):
    atomic(JOB, {"state": state, "message": message})


def job_state():
    value = read(JOB, {"state": "idle", "message": ""})
    if value["state"] == "running":
        with (STATE / "job.lock").open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                pass
            else:
                return {"state": "error", "message": "Setup was interrupted. Choose Connect or Install to resume."}
    return value


def snapshot():
    conf = config()
    remote = conf.get("cloud", {})
    ep = remote.get("endpoint")
    return {"mode": conf["mode"], "address": cloud.address(ep) if ep else "", "owner": bool(remote.get("manager")),
            "gpu": remote.get("gpu", ""), "devices": [{"name": v["name"], "id": k} for k, v in remote.get("devices", {}).items()],
            "poolOwner": public_pool.OWNER_FILE.is_file(), "job": job_state()}


def check(provider, conf):
    try:
        resident = {}
        if provider == "local":
            names = model_rpc.models(model_rpc.local_port(), 2)
        else:
            if not conf.get("cloud"):
                return {"ready": False, "online": False, "detail": "No rental connected"}
            status = cloud.remote_status(conf["cloud"]["endpoint"])
            names = status["models"]
            resident = {"warm": status.get("warm", False), "vramBytes": status.get("vramBytes", 0)}
        return {"ready": ready(names), "online": True, "models": names,
                "detail": "Ready" if ready(names) else "Model installation needed", **resident}
    except (OSError, ValueError, subprocess.TimeoutExpired, http.client.HTTPException) as error:
        detail = "Local setup needed" if provider == "local" else str(error) if isinstance(error, ValueError) else "Cloud GPU is offline"
        return {"ready": False, "online": False, "detail": detail}


def install(cmd, note):
    gpu = ""
    problem = ""
    with subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          text=True, encoding="utf-8", errors="replace") as proc:
        for line in proc.stdout:
            line = line.strip()
            if line.startswith("STEP "):
                step = line[5:]
                note(step)
                if step.startswith("Found "):
                    gpu = step[6:]
            elif line and not line.startswith(("Welcome to vast", "Have fun!", "AI agents:")):
                problem = line[-350:]
        if proc.wait():
            raise ValueError(problem or "Installation stopped. Run setup again to resume the download.")
    return gpu


def connect(conf, ep):
    key = cloud.device_key()
    saved = conf.get("cloud", {})
    same = saved.get("endpoint") == ep
    progress("Checking the rental over SSH")
    try:
        names = cloud.remote_models(ep)
    except (ValueError, subprocess.TimeoutExpired):
        names = []
    if ready(names):
        if same and saved.get("manager") and saved.get("setupVersion") != CLOUD_SETUP_VERSION:
            progress("Updating paired desktop access")
            cloud.remote_config(ep, saved["manager"], key, full=True)
            install(cloud.ssh(ep, saved["manager"]) + ['exec bash "$HOME/.local/share/myvoice-gpu/install-engine.sh" cloud'], progress)
            for device in saved.get("devices", {}).values():
                cloud.remote_config(ep, saved["manager"], device["key"])
            saved["setupVersion"] = CLOUD_SETUP_VERSION
        return saved if same else {"endpoint": ep}
    candidates = list(cloud.managers())
    if same and saved.get("manager"):
        candidates.insert(0, saved["manager"])
    last = b""
    for login in candidates:
        result = cloud.run_ssh(ep, login, "printf MYVOICE_OWNER")
        if result.returncode == 0 and result.stdout == b"MYVOICE_OWNER":
            break
        last = result.stderr
        if b"HOST IDENTIFICATION HAS CHANGED" in last:
            raise ValueError(cloud.ssh_reason(last))
    else:
        raise ValueError(cloud.ssh_reason(last))
    progress("Installing the private GPU connection")
    cloud.remote_config(ep, login, key, full=True)
    gpu = install(cloud.ssh(ep, login) + ['exec bash "$HOME/.local/share/myvoice-gpu/install-engine.sh" cloud'], progress)
    if not ready(cloud.remote_models(ep)):
        raise ValueError("The models are installed, but this desktop could not use them. Reconnect to retry.")
    devices = saved.get("devices", {}) if saved.get("manager") else {}
    for device in devices.values():
        cloud.remote_config(ep, login, device["key"])
    return {"endpoint": ep, "manager": login, "gpu": gpu, "devices": devices, "setupVersion": CLOUD_SETUP_VERSION}


def work(data):
    conf = config()
    op = data["op"]
    if op == "connect":
        conf["cloud"] = connect(conf, cloud.endpoint(data["command"]))
        conf["mode"] = "cloud"
        result = "Cloud GPU connected"
    elif op == "poolAdd":
        result = public_pool.add(conf, data, connect, progress)
    elif op == "poolRemove":
        result = public_pool.remove(conf, data.get("id"))
    elif op == "installLocal":
        install(["/bin/bash", str(HERE / "install-engine.sh"), "local"], progress)
        if not check("local", conf)["ready"]:
            raise ValueError("Local models are still missing. Choose Install again to resume.")
        conf["mode"] = "local"
        result = "Local GPU ready"
    elif op == "select":
        mode = data.get("mode")
        if mode not in ("local", "cloud"):
            raise ValueError("Choose a GPU.")
        status = check(mode, conf)
        if not status["ready"]:
            raise ValueError(status["detail"])
        conf["mode"] = mode
        result = "Cloud GPU selected" if mode == "cloud" else "Local GPU selected"
    elif op in ("pair", "unpair"):
        remote = conf.get("cloud", {})
        if not remote.get("manager"):
            raise ValueError("Only the rental owner can pair a desktop.")
        devices = remote.setdefault("devices", {})
        if op == "pair":
            key = cloud.pubkey(data.get("key", ""))
            if key == cloud.device_key():
                raise ValueError("Paste the other desktop’s device key.")
            ident = cloud.fingerprint(key)
            cloud.remote_config(remote["endpoint"], remote["manager"], key)
            devices[ident] = {"key": key, "name": str(data.get("name", "")).strip()[:60] or ("Desktop " + ident[-8:])}
            result = "Desktop paired. Send it the connection command shown below."
        else:
            ident = data.get("id", "")
            if ident not in devices:
                raise ValueError("This desktop is no longer paired.")
            cloud.remote_config(remote["endpoint"], remote["manager"], devices[ident]["key"], remove=True)
            del devices[ident]
            result = "Pairing removed. New SSH connections from that desktop will be refused."
    else:
        raise ValueError("Unknown setup action.")
    atomic(CONFIG, conf)
    progress(result, "done")


def start(data):
    if data["op"] in ("connect", "poolAdd"):
        cloud.endpoint(data.get("command", ""))
    lock = (STATE / "job.lock").open("a")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        lock.close()
        raise ValueError("Another setup is already running. Its progress is shown here.") from None
    try:
        progress("Connecting…" if data["op"] == "connect" else "Checking setup…")
        process = subprocess.Popen([sys.executable, str(HERE / "host.py"), "--worker", str(lock.fileno())],
                                   stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                   pass_fds=(lock.fileno(),), start_new_session=True)
        process.stdin.write(json.dumps(data).encode())
        process.stdin.close()
    finally:
        lock.close()
    return snapshot()


def send(data):
    raw = json.dumps(data, separators=(",", ":"), allow_nan=False).encode()
    sys.stdout.buffer.write(struct.pack("=I", len(raw)) + raw)
    sys.stdout.buffer.flush()


def inference(request):
    conf = config()
    if conf["mode"] == "local":
        model_rpc.infer(model_rpc.local_port(), request, send)
        return
    with tempfile.TemporaryFile() as errors:
        proc = subprocess.Popen(cloud.ssh(conf["cloud"]["endpoint"]) + [cloud.INFERENCE], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=errors)
        try:
            proc.stdin.write(json.dumps(request).encode() + b"\n")
            proc.stdin.close()
            for raw in proc.stdout:
                packet = json.loads(raw)
                send(packet)
                if packet.get("done") or packet.get("error"):
                    return
            errors.seek(0)
            raise ValueError(cloud.ssh_reason(errors.read(4096)))
        finally:
            if proc.poll() is None:
                proc.terminate()
            proc.wait()


def handle(request):
    op = request.get("op")
    if op == "infer":
        inference(request["request"])
    elif op == "view":
        send(snapshot())
    elif op == "probe":
        conf = config()
        send({"local": check("local", conf), "cloud": check("cloud", conf)})
    elif op == "deviceKey":
        send({"key": cloud.device_key() + " myvoice-device"})
    elif op == "poolAdmin":
        send({"workers": public_pool.api("GET", "")["workers"]})
    elif op == "poolUsage":
        before = request.get("before")
        if before is not None and (type(before) is not int or not 0 < before < 2**63):
            raise ValueError("Invalid operation log page.")
        suffix = "&before=" + str(before) if before is not None else ""
        send(public_pool.api("GET", "/usage?limit=24" + suffix))
    elif op in ("connect", "select", "installLocal", "pair", "unpair", "poolAdd", "poolRemove"):
        send(start(request))
    else:
        raise ValueError("Unknown desktop action.")


if __name__ == "__main__":
    os.umask(0o077)
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    if sys.argv[1:2] == ["--worker"]:
        try:
            work(json.load(sys.stdin))
        except Exception as error:
            progress(str(error)[:550], "error")
    else:
        try:
            prefix = sys.stdin.buffer.read(4)
            if len(prefix) == 4:
                size, = struct.unpack("=I", prefix)
                if size > model_rpc.LIMIT:
                    raise ValueError("The request is too large.")
                handle(json.loads(sys.stdin.buffer.read(size)))
        except Exception as error:
            send({"error": str(error)[:550]})
