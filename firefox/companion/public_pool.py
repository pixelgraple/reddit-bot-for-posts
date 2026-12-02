"""Owner-only operations. The browser receives display information, never a management credential."""
import http.client
import json
import re
import subprocess
from pathlib import Path

import cloud

OWNER_FILE = cloud.STATE / "queue-owner"


def api(method, path, payload=None):
    if not OWNER_FILE.is_file():
        raise ValueError("This desktop is not a public queue operator.")
    token = OWNER_FILE.read_text().strip()
    conn = http.client.HTTPSConnection("beastai.net", timeout=32)
    try:
        conn.request(method, "/myvoice/v1/owner" + path, None if payload is None else json.dumps(payload),
                     {"Authorization": "Bearer " + token, "Content-Type": "application/json"})
        response = conn.getresponse()
        try:
            data = json.loads(response.read(64000))
        except ValueError:
            raise ValueError("The public queue did not return a valid response.") from None
        if response.status >= 300:
            raise ValueError(data.get("error") or "The public queue rejected the change.")
        return data
    finally:
        conn.close()


def host_key(ep, manager):
    lookup = ep["host"] if ep["port"] == 22 else f'[{ep["host"]}]:{ep["port"]}'
    found = subprocess.run(["ssh-keygen", "-F", lookup, "-f", str(Path.home() / ".ssh/known_hosts")],
                           capture_output=True, text=True)
    for line in found.stdout.splitlines():
        parts = line.split()
        if len(parts) >= 3 and parts[1] == "ssh-ed25519":
            return cloud.pubkey(" ".join(parts[1:3]))
    # This goes through the owner's verified connection to the rental.
    result = cloud.run_ssh(ep, manager, "cat /etc/ssh/ssh_host_ed25519_key.pub")
    if result.returncode:
        raise ValueError("Could not read the rental’s SSH host public key.")
    return cloud.pubkey(result.stdout.decode())


def add(conf, data, connect, progress):
    registry = api("GET", "")
    ep = cloud.endpoint(data.get("command", ""))
    prior = conf.get("cloud", {})
    known = next((w for w in conf.get("publicWorkers", {}).values() if w["endpoint"] == ep), {})
    managed = connect({"cloud": prior if prior.get("endpoint") == ep else known}, ep)
    manager = managed.get("manager")
    if not manager:
        # The device may already be paired for inference on an otherwise managed GPU.
        for login in cloud.managers():
            check = cloud.run_ssh(ep, login, "printf MYVOICE_OWNER")
            if check.returncode == 0 and check.stdout == b"MYVOICE_OWNER":
                manager = login
                managed["manager"] = login
                break
    if not manager:
        raise ValueError("Adding public capacity requires the owner’s SSH access to this rental.")
    progress("Authorizing the queue’s inference key")
    broker_key = cloud.pubkey(registry["publicKey"])
    cloud.remote_config(ep, manager, broker_key, full=True)
    name = data.get("name", "").strip() or managed.get("gpu") or "Shared GPU"
    progress("Checking the GPU from the public queue")
    result = api("POST", "/workers", {**ep, "name": name, "hostKey": host_key(ep, manager)})
    conf.setdefault("publicWorkers", {})[result["id"]] = {**managed, "brokerKey": broker_key}
    if ep == prior.get("endpoint"):
        conf["cloud"] = managed
    return "GPU added to the public queue."


def remove(conf, ident):
    if not isinstance(ident, str) or not re.fullmatch("[0-9a-f]{18}", ident):
        raise ValueError("Invalid public GPU ID.")
    api("DELETE", "/workers/" + ident)
    saved = conf.setdefault("publicWorkers", {}).pop(ident, None)
    if saved:
        try:
            cloud.remote_config(saved["endpoint"], saved["manager"], saved["brokerKey"], remove=True)
        except (OSError, ValueError, subprocess.TimeoutExpired):
            return "Removed from the queue. The offline rental could not remove its inference key."
    return "Removed from the public queue. The rental stays running."
