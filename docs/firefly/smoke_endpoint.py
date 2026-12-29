"""HTTP-only health/smoke check for a hosted Firefly Lavocode endpoint.

No model weights, PyTorch, or GPU required. Reads the same environment variables
as Lavocode (LAVOCODE_FIREFLY_URL, LAVOCODE_FIREFLY_MODEL,
LAVOCODE_FIREFLY_API_KEY, LAVOCODE_FIREFLY_TIMEOUT_MS) and never prints tokens.

Usage (in Colab/Kaggle or any shell with network access):
    LAVOCODE_FIREFLY_URL=https://your-endpoint/v1 python3 docs/firefly/smoke_endpoint.py
"""

import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request


def normalize_base(raw):
    parsed = urllib.parse.urlparse(raw.strip())
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise SystemExit("LAVOCODE_FIREFLY_URL must be an http(s) OpenAI-compatible /v1 URL")
    if parsed.username or parsed.password:
        raise SystemExit("Remove credentials from LAVOCODE_FIREFLY_URL; use LAVOCODE_FIREFLY_API_KEY instead")
    path = parsed.path.rstrip("/")
    if path.endswith("/chat/completions"):
        path = path[: -len("/chat/completions")]
    if not path or path == "/chat/completions":
        path = "/v1"
    elif not path.endswith("/v1"):
        path = path + "/v1"
    return urllib.parse.urlunparse((parsed.scheme, parsed.netloc, path, "", "", ""))


def request_json_or_text(url, headers, data=None, timeout=30):
    request = urllib.request.Request(url, data=data, headers=headers, method="POST" if data else "GET")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as error:
        body = error.read().decode("utf-8", errors="replace")
        return error.code, body


def main():
    raw = os.environ.get("LAVOCODE_FIREFLY_URL", "").strip()
    if not raw:
        raise SystemExit("Set LAVOCODE_FIREFLY_URL first (see docs/firefly.md)")
    base = normalize_base(raw)
    model = os.environ.get("LAVOCODE_FIREFLY_MODEL", "firefly").strip() or "firefly"
    api_key = os.environ.get("LAVOCODE_FIREFLY_API_KEY", "").strip()
    try:
        timeout = max(1, int(os.environ.get("LAVOCODE_FIREFLY_TIMEOUT_MS", "30000")) / 1000)
    except ValueError:
        timeout = 30
    headers = {"content-type": "application/json"}
    if api_key:
        headers["authorization"] = "Bearer " + api_key

    print("Checking:", base)
    print("Model:", model, "| auth:", "configured" if api_key else "none")
    status, body = request_json_or_text(base + "/models", headers, timeout=timeout)
    if status == 404:
        print("GET /models: 404 (tolerated; some Colab tunnels only expose /chat/completions)")
    elif status >= 400:
        print(f"FAIL: GET /models returned HTTP {status}")
        if status in (401, 403):
            print("Hint: set LAVOCODE_FIREFLY_API_KEY for this endpoint.")
        return 1
    else:
        print("GET /models: OK")

    prompt = "Reply in Bangla and English, then give a one-line Python function that adds two numbers."
    payload = json.dumps({
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "stream": True,
        "temperature": 0.2,
    }).encode("utf-8")
    started = time.monotonic()
    status, body = request_json_or_text(base + "/chat/completions", headers, data=payload, timeout=timeout)
    elapsed = time.monotonic() - started
    if status >= 400:
        print(f"FAIL: POST /chat/completions returned HTTP {status}")
        print("Response excerpt:", body[:240].replace("\n", " "))
        return 1

    chunks = []
    for line in body.splitlines():
        line = line.strip()
        if not line.startswith("data:"):
            continue
        data = line[len("data:"):].strip()
        if data == "[DONE]":
            break
        try:
            event = json.loads(data)
        except json.JSONDecodeError:
            continue
        for choice in event.get("choices", []):
            delta = choice.get("delta", {}) or {}
            text = delta.get("content")
            if isinstance(text, str):
                chunks.append(text)
    text = "".join(chunks)
    if not text:
        print("FAIL: endpoint returned HTTP 200 but no streamed text deltas")
        return 1
    print(f"PASS: streamed {len(text)} characters in {elapsed:.2f}s")
    print("Response excerpt:", " ".join(text.split())[:240])
    return 0


if __name__ == "__main__":
    sys.exit(main())
