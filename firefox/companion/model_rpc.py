"""The inference-only protocol used by both the local GPU and paired desktops."""
import http.client
import json
import re
import sys
from pathlib import Path

CHAT = "richardyoung/qwen3-4b-instruct-2507-abliterated"
EMBED = "nomic-embed-text"
LIMIT = 768 * 1024


def emit(packet):
    print(json.dumps(packet, separators=(",", ":"), allow_nan=False), flush=True)


def completion(packet, action):
    duration = packet.get("load_duration")
    def count(key):
        value = packet.get(key)
        return value if type(value) is int and 0 <= value < 2**31 else None
    return {"done": True, "loadSeconds": duration / 1e9 if isinstance(duration, (int, float)) else None,
            "inputTokens": count("prompt_eval_count"), "outputTokens": 0 if action == "embed" else count("eval_count")}


def models(port, timeout=3):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    try:
        conn.request("GET", "/api/tags")
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError("The model service is unavailable.")
        return [m["name"] for m in json.load(response)["models"] if isinstance(m.get("name"), str)]
    finally:
        conn.close()


def local_port():
    marker = Path.home() / ".local/share/myvoice-gpu/port"
    if marker.is_file() and marker.read_text().strip() == "11436":
        return 11436
    return 11434


def infer(port, request, send=emit, *, cloud=False):
    action = request["action"]
    if action == "models":
        names = models(port)
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
        try:
            conn.request("GET", "/api/ps")
            resident = json.load(conn.getresponse()).get("models", [])
        finally:
            conn.close()
        send({"done": True, "models": names,
              "warm": any(m.get("name", "").removesuffix(":latest") == CHAT and m.get("size_vram", 0) > 0 for m in resident),
              "vramBytes": sum(m.get("size_vram", 0) for m in resident)})
        return
    if action == "embed":
        inputs = request.get("input")
        if isinstance(inputs, str):
            inputs = [inputs]
        if not isinstance(inputs, list) or not 1 <= len(inputs) <= 32 or not all(isinstance(t, str) and len(t) <= 65536 for t in inputs):
            raise ValueError("Invalid reference passages.")
        body = {"model": EMBED, "input": inputs, "truncate": False, "keep_alive": -1 if cloud else "1m"}
        path = "/api/embed"
    elif action == "chat":
        model = request.get("model") or CHAT
        if not isinstance(model, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/:\-]{0,180}", model) or model.endswith((":cloud", "-cloud")):
            raise ValueError("Choose an installed Ollama model.")
        messages = request.get("messages")
        if not isinstance(messages, list) or not 1 <= len(messages) <= 50:
            raise ValueError("Invalid conversation.")
        clean = []
        for m in messages:
            if m.get("role") not in ("system", "user", "assistant") or not isinstance(m.get("content"), str):
                raise ValueError("Invalid message.")
            clean.append({"role": m["role"], "content": m["content"]})
        body = {"model": model, "messages": clean, "stream": True, "think": False,
                "keep_alive": -1 if cloud and model.removesuffix(":latest") == CHAT else "1m",
                "options": {"temperature": min(1.5, max(0, float(request.get("temperature", 0.65)))),
                            "num_ctx": 16384, "num_predict": min(1024, max(1, int(request.get("maxTokens", 550))))}}
        path = "/api/chat"
    else:
        raise ValueError("Unknown model operation.")
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=240)
    try:
        conn.request("POST", path, json.dumps(body), {"Content-Type": "application/json"})
        response = conn.getresponse()
        if response.status != 200:
            detail = response.read(4096)
            try:
                message = json.loads(detail)["error"]
            except (ValueError, KeyError):
                message = f"The AI returned HTTP {response.status}."
            raise ValueError(message)
        if action == "embed":
            result = json.load(response)
            vectors = result["embeddings"]
            if len(vectors) != len(inputs):
                raise ValueError("The AI returned an incomplete reference index.")
            for vector in vectors:
                send({"vector": vector})
            send(completion(result, action))
            return
        for line in response:
            packet = json.loads(line)
            if packet.get("error"):
                raise ValueError(packet["error"])
            piece = packet.get("message", {}).get("content")
            if piece:
                send({"text": piece})
            if packet.get("done") is True:
                send(completion(packet, action))
                return
        raise ValueError("The AI stopped before completing the draft.")
    finally:
        conn.close()


if __name__ == "__main__":
    try:
        if len(sys.argv) > 1:
            match = re.fullmatch(r"--peer=([a-f0-9]{64})", sys.argv[1])
            if not match or not (Path(__file__).resolve().parent / "peers" / match[1]).is_file():
                raise ValueError("This desktop’s GPU pairing has been removed.")
        raw = sys.stdin.buffer.readline(LIMIT + 1)
        if len(raw) > LIMIT:
            raise ValueError("The AI request is too large.")
        infer(11436, json.loads(raw), cloud=True)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, http.client.HTTPException) as error:
        emit({"error": str(error)[:500]})
