"""Start Ollama on the rental and restore its resident models after a restart."""
import http.client
import json
import os
from pathlib import Path
import signal
import subprocess
import threading

WRITER = "richardyoung/qwen3-4b-instruct-2507-abliterated"
REFERENCE = "nomic-embed-text"


def api(path, payload=None):
    conn = http.client.HTTPConnection("127.0.0.1", 11436, timeout=220)
    try:
        data = None if payload is None else json.dumps(payload)
        conn.request("GET" if data is None else "POST", "/api/" + path, data, {"Content-Type": "application/json"})
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError(f"{path} returned HTTP {response.status}")
        return json.load(response)
    finally:
        conn.close()


def watch(stop):
    result = subprocess.run(["nvidia-smi", "--query-gpu=memory.total", "--format=csv,noheader,nounits"], capture_output=True, text=True)
    preload_reference = any(n.strip().isdigit() and int(n) >= 8000 for n in result.stdout.splitlines())
    while not stop.is_set():
        delay = 25
        try:
            installed = {m["name"].removesuffix(":latest") for m in api("tags")["models"]}
            resident = {m["name"].removesuffix(":latest") for m in api("ps")["models"]}
            if WRITER in installed and WRITER not in resident:
                api("generate", {"model": WRITER, "stream": False, "keep_alive": -1, "options": {"num_ctx": 16384}})
            if preload_reference and WRITER in installed and REFERENCE in installed and REFERENCE not in resident:
                api("embed", {"model": REFERENCE, "input": "warmup", "keep_alive": -1})
            if WRITER not in installed:
                delay = 5
        except (ValueError, OSError, http.client.HTTPException):
            delay = 4
        stop.wait(delay)


if __name__ == "__main__":
    stop = threading.Event()
    env = {**os.environ, "OLLAMA_KEEP_ALIVE": "-1", "OLLAMA_MAX_LOADED_MODELS": "2"}
    engine = Path.home() / ".local/share/myvoice-gpu/runtime/bin/ollama"
    proc = subprocess.Popen([str(engine), "serve"], env=env)
    def terminate(*_):
        stop.set()
        proc.terminate()
    signal.signal(signal.SIGTERM, terminate)
    signal.signal(signal.SIGINT, terminate)
    threading.Thread(target=watch, args=(stop,), daemon=True).start()
    try:
        raise SystemExit(proc.wait())
    finally:
        stop.set()
