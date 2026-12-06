"""Thin CAIMEX client: chat, embeddings, rerank. Every call returns usage + latency for the trace."""
import json
import re
import time

import httpx

from . import config

_client = httpx.Client(timeout=120)


def _headers():
    return {"Authorization": f"Bearer {config.CAIMEX_API_KEY}", "Content-Type": "application/json"}


def _post(path, payload, retries=3):
    last = None
    for attempt in range(retries):
        try:
            r = _client.post(f"{config.CAIMEX_BASE_URL}{path}", headers=_headers(), json=payload)
            if r.status_code >= 500 or r.status_code == 429:
                last = RuntimeError(f"{r.status_code}: {r.text[:300]}")
                time.sleep(0.8 * (attempt + 1))
                continue
            if r.status_code >= 400:
                raise RuntimeError(f"CAIMEX {path} {r.status_code}: {r.text[:500]}")
            d = r.json()
            if isinstance(d, dict):
                d["_caimex"] = {k: v for k, v in r.headers.items() if k.lower().startswith("x-caimex")}
            return d
        except httpx.HTTPError as e:
            last = e
            time.sleep(0.8 * (attempt + 1))
    raise RuntimeError(f"CAIMEX {path} failed: {last}")


FALLBACKS = ["deepseek-v4-flash", "glm-5.3-flash"]


def _fallbacks(model):
    return [m for m in FALLBACKS if m != model]


def real_cost(d, model, usage):
    """Prefer CAIMEX's own x-caimex-cost-usd header; fall back to the price table."""
    try:
        return float((d.get("_caimex") or {}).get("x-caimex-cost-usd"))
    except (TypeError, ValueError):
        return cost(model, usage)


def cost(model, usage):
    pin, pout = config.PRICING.get(model, (0.5, 1.0))
    return (usage.get("prompt_tokens", 0) * pin + usage.get("completion_tokens", 0) * pout) / 1e6


def embed(texts, model=None):
    model = model or config.EMBED_MODEL
    t0 = time.time()
    out = []
    usage = {"prompt_tokens": 0, "completion_tokens": 0}
    for i in range(0, len(texts), 64):
        d = _post("/embeddings", {"model": model, "input": texts[i : i + 64]})
        out += [x["embedding"] for x in sorted(d["data"], key=lambda x: x["index"])]
        u = d.get("usage") or {}
        usage["prompt_tokens"] += u.get("prompt_tokens", 0)
    return out, {"model": model, "ms": int((time.time() - t0) * 1000), "usage": usage, "cost": cost(model, usage)}


def rerank(query, documents, model=None):
    model = model or config.RERANK_MODEL
    t0 = time.time()
    d = _post("/rerank", {"model": model, "query": query, "documents": documents})
    scores = [0.0] * len(documents)
    for r in d.get("results", []):
        scores[r["index"]] = r["relevance_score"]
    usage = d.get("usage") or {}
    return scores, {"model": model, "ms": int((time.time() - t0) * 1000), "usage": usage, "cost": cost(model, usage)}


def chat(messages, model=None, temperature=0.0, max_tokens=4000):
    model = model or config.CHAT_MODEL
    t0 = time.time()
    d = _chat_post(
        {"model": model, "messages": messages, "temperature": temperature, "max_tokens": max_tokens,
         "fallback_models": _fallbacks(model)},
    )
    msg = d["choices"][0]["message"]
    usage = d.get("usage") or {}
    return msg.get("content") or "", {
        "model": d.get("model", model),
        "ms": int((time.time() - t0) * 1000),
        "usage": {k: usage.get(k, 0) for k in ("prompt_tokens", "completion_tokens", "total_tokens")},
        "cost": real_cost(d, model, usage), "route": (d.get("_caimex") or {}).get("x-caimex-route"),
        "reasoning": (msg.get("reasoning_content") or msg.get("reasoning") or "")[:4000],
    }


def chat_tools(messages, tools, model=None, temperature=0.0, max_tokens=6000):
    """One tool-calling turn. Returns (content, info) where info['message'] is the raw assistant message."""
    model = model or config.CHAT_MODEL
    t0 = time.time()
    d = _chat_post({"model": model, "messages": messages, "tools": tools, "tool_choice": "auto",
                    "temperature": temperature, "max_tokens": max_tokens,
                    "fallback_models": _fallbacks(model)})
    msg = d["choices"][0]["message"]
    usage = d.get("usage") or {}
    return msg.get("content") or "", {
        "model": d.get("model", model), "ms": int((time.time() - t0) * 1000), "message": msg,
        "usage": {k: usage.get(k, 0) for k in ("prompt_tokens", "completion_tokens", "total_tokens")},
        "cost": real_cost(d, model, usage), "route": (d.get("_caimex") or {}).get("x-caimex-route"),
        "reasoning": (msg.get("reasoning_content") or msg.get("reasoning") or ""),
    }


def _gemini(payload):
    """Last-resort chat call to Gemini's OpenAI-compatible endpoint (only when GEMINI_FALLBACK is on)."""
    body = {k: v for k, v in payload.items() if k != "fallback_models"}
    body["model"] = config.GEMINI_MODEL
    r = _client.post(f"{config.GEMINI_BASE_URL}/chat/completions",
                     headers={"Authorization": f"Bearer {config.GEMINI_API_KEY}", "Content-Type": "application/json"},
                     json=body)
    if r.status_code >= 400:
        raise RuntimeError(f"Gemini fallback {r.status_code}: {r.text[:300]}")
    d = r.json()
    d["_caimex"] = {"x-caimex-route": "gemini-fallback"}
    d["model"] = f"gemini:{config.GEMINI_MODEL}"
    return d


def _chat_post(payload):
    """CAIMEX chat completion; if it fails and the Gemini fallback is enabled, route the call to Gemini."""
    try:
        return _post("/chat/completions", payload)
    except RuntimeError as e:
        if not (config.GEMINI_FALLBACK and config.GEMINI_API_KEY):
            raise
        print(f"[llm] CAIMEX chat failed ({str(e)[:120]}); falling back to Gemini", flush=True)
        return _gemini(payload)


def parse_json(text):
    """Pull the first JSON object/array out of a model reply."""
    text = text.strip()
    m = re.search(r"```(?:json)?\s*(.*?)```", text, re.S)
    if m:
        text = m.group(1).strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    for open_c, close_c in (("{", "}"), ("[", "]")):
        s, e = text.find(open_c), text.rfind(close_c)
        if s != -1 and e > s:
            try:
                return json.loads(text[s : e + 1])
            except json.JSONDecodeError:
                continue
    raise ValueError(f"Model did not return JSON: {text[:300]}")
