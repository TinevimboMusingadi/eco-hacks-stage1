"""FastAPI server: the checker API + the static UI."""
import base64
import json
import re
import threading

import numpy as np
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import time

from . import agent, checker, config, corpus, evaluate, store
from .index import INDEX

app = FastAPI(title="Hallucination Hunt")
_eval_state = {"running": False, "result": None, "error": None}


@app.on_event("startup")
def startup():
    if not INDEX.load():
        INDEX.build()


class CheckReq(BaseModel):
    text: str
    model: str | None = None
    rerank: bool = True
    k: int = 6


class SearchReq(BaseModel):
    query: str
    rerank: bool = True
    k: int = 8


@app.get("/api/status")
def status():
    return {"ready": INDEX.ready, "meta": INDEX.meta, "chat_model": config.CHAT_MODEL, "models": config.CHAT_MODELS,
            "embed_model": config.EMBED_MODEL, "rerank_model": config.RERANK_MODEL,
            "policies": INDEX.policies, "n_clauses": len(INDEX.clauses), "key_set": bool(config.CAIMEX_API_KEY),
            "gemini_fallback": bool(config.GEMINI_FALLBACK and config.GEMINI_API_KEY),
            "gemini_model": config.GEMINI_MODEL}


@app.post("/api/check")
def check(req: CheckReq):
    if not req.text.strip():
        raise HTTPException(400, "Paste an answer or a sentence to check.")
    try:
        res = checker.check(req.text, model=req.model, rerank=req.rerank, k=req.k)
    except Exception as e:
        raise HTTPException(502, f"Checker failed: {e}")
    res["run_id"] = store.save_run("check", req.text, res["summary"].get("model"), res["summary"], res,
                                   res["summary"].get("ms", 0), res["summary"].get("cost", 0))
    return res


class AgentReq(BaseModel):
    text: str
    model: str | None = None
    allow_questions: bool = True


class AnswerReq(BaseModel):
    answer: str = ""


@app.post("/api/agent/start")
def agent_start(req: AgentReq):
    """Start an Agent-mode run in the background; stream it from /api/agent/{id}/events."""
    if not req.text.strip():
        raise HTTPException(400, "Paste an answer or a sentence to check.")
    run = agent.AgentRun(req.text, model=req.model, allow_questions=req.allow_questions)
    agent.RUNS[run.id] = run

    def go():
        res = run.run()
        if res:
            store.save_run("agent", req.text, run.model, res["summary"], res, res["summary"]["ms"], res["summary"]["cost"])

    threading.Thread(target=go, daemon=True).start()
    return {"run_id": run.id}


@app.get("/api/agent/{rid}/events")
def agent_events(rid: str, since: int = 0):
    """Server-sent events: every tool call, tool result, question and the final result, as they happen."""
    run = agent.RUNS.get(rid)
    if not run:
        raise HTTPException(404)

    def gen():
        i = since
        while True:
            with run.cond:
                while i >= len(run.events) and not run.done:
                    run.cond.wait(15)
                    if i >= len(run.events) and not run.done:
                        break
                batch = run.events[i:]
            if not batch:
                if run.done:
                    return
                yield ": keep-alive\n\n"
                continue
            for ev in batch:
                i += 1
                yield f"data: {json.dumps(ev)}\n\n"
                if ev["type"] == "done":
                    return

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


@app.post("/api/agent/{rid}/answer")
def agent_answer(rid: str, req: AnswerReq):
    run = agent.RUNS.get(rid)
    if not run:
        raise HTTPException(404)
    run.answer(req.answer)
    return {"ok": True}


@app.post("/api/search")
def search(req: SearchReq):
    hits, info = INDEX.search_many([req.query], k=req.k, rerank=req.rerank)
    return {"hits": hits[0]["top"], "pool": hits[0]["pool"],
            "info": {"embed_ms": info["embed"]["ms"], "rerank_ms": (info["rerank"][0].get("ms") if info["rerank"] else None)}}


@app.get("/api/clauses")
def clauses():
    return {"clauses": [{k: c[k] for k in ("id", "policy_num", "policy_code", "policy", "heading", "text", "original",
                                              "amendment", "embed_text")} for c in INDEX.clauses],
            "amendments": INDEX.amendments, "policies": INDEX.policies, "meta": INDEX.meta}


@app.get("/api/projection")
def projection():
    """2-D PCA of the clause embeddings for the index map."""
    X = INDEX.vecs - INDEX.vecs.mean(axis=0)
    _, s, vt = np.linalg.svd(X, full_matrices=False)
    P = X @ vt[:2].T
    var = (s[:2] ** 2 / (s ** 2).sum()).tolist()
    return {"points": [{"id": c["id"], "policy_num": c["policy_num"], "policy": c["policy"], "x": float(p[0]),
                        "y": float(p[1]), "amended": bool(c.get("amendment"))} for c, p in zip(INDEX.clauses, P)],
            "explained_variance": var, "components": vt[:2].tolist()}


@app.post("/api/reindex")
def reindex(full: bool = False):
    """Quick (default): only new/changed clauses are embedded. full=true re-embeds everything."""
    return INDEX.build(full=full)


# ---------- documents: add more policies or amendments from the UI ----------
MAX_UPLOAD = 8 * 1024 * 1024
ALLOWED = (".md", ".txt", ".markdown", ".pdf")


class UploadReq(BaseModel):
    filename: str
    content_b64: str


def _doc_view(p):
    return {k: p.get(k) for k in ("num", "code", "title", "n_clauses", "n_amendments", "uploaded", "file")}


@app.get("/api/documents")
def documents():
    return {"documents": [_doc_view(p) for p in INDEX.policies],
            "amendments": [{k: a.get(k) for k in ("id", "clause", "effective_text", "old", "new", "in_force", "source")}
                           for a in INDEX.amendments],
            "meta": INDEX.meta}


@app.post("/api/documents")
def upload_document(req: UploadReq):
    """Add a document (.md/.txt/.pdf). It becomes policy number 15, 16, …; any amendment entries in it
    ("…clause 2.4. With effect from 1 March 2026, the words “X” are replaced by “Y”.") update existing clauses.
    The index is then rebuilt quickly: only the new or changed clauses are embedded."""
    name = req.filename.strip().replace("\\", "/").split("/")[-1]
    if not name.lower().endswith(ALLOWED):
        raise HTTPException(400, "Upload a .md, .txt or .pdf file.")
    try:
        data = base64.b64decode(req.content_b64, validate=False)
    except Exception:
        raise HTTPException(400, "Could not read the file.")
    if len(data) > MAX_UPLOAD:
        raise HTTPException(413, "File is larger than 8 MB.")
    try:
        text = corpus.extract_text(name, data).replace("\r\n", "\n")
    except Exception as e:
        raise HTTPException(400, f"Could not extract text: {e}")
    if len(text.strip()) < 20:
        raise HTTPException(400, "No readable text found (a scanned PDF needs OCR first).")
    config.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    nums = [p["num"] for p in INDEX.policies] + [int(f.name.split("_")[0]) for f in corpus.uploaded_files()]
    num = max(nums + [14]) + 1
    if num == 99:  # 99 is the Amendments Register
        num = 100
    title = corpus.guess_title(text, name)
    code = corpus._code_for(title, {p["code"] for p in INDEX.policies})
    slug = re.sub(r"[^A-Za-z0-9]+", "-", name.rsplit(".", 1)[0]).strip("-")[:40] or "document"
    path = config.UPLOAD_DIR / f"{num}_{code}_{slug}.md"
    path.write_text(text, encoding="utf-8")
    before = {a["id"] for a in INDEX.amendments}
    try:
        meta = INDEX.build()
    except Exception as e:
        path.unlink(missing_ok=True)
        raise HTTPException(502, f"Indexing failed, document not added: {e}")
    doc = next((p for p in INDEX.policies if p.get("file") == path.name), None)
    new_amends = [a for a in INDEX.amendments if a["id"] not in before]
    if (not doc or not doc["n_clauses"]) and not new_amends:
        path.unlink(missing_ok=True)
        INDEX.build()
        raise HTTPException(400, "No clauses or amendments could be read from this file.")
    return {"document": _doc_view(doc) if doc else {"num": num, "code": code, "title": title, "n_clauses": 0,
                                                     "n_amendments": len(new_amends), "uploaded": True,
                                                     "file": path.name},
            "amendments": [{k: a.get(k) for k in ("id", "clause", "effective_text", "old", "new", "in_force")}
                           for a in new_amends],
            "unmatched": [a["id"] for a in new_amends if a["clause"] not in INDEX.by_id],
            "clauses": [{"id": c["id"], "heading": c.get("heading"), "text": c["text"]}
                        for c in INDEX.clauses if doc and c["policy_num"] == doc["num"]][:200],
            "meta": meta}


@app.delete("/api/documents/{num}")
def delete_document(num: int):
    files = [f for f in corpus.uploaded_files() if int(f.name.split("_")[0]) == num]
    if not files:
        raise HTTPException(404, "Only uploaded documents can be removed.")
    for f in files:
        f.unlink()
    return {"removed": num, "meta": INDEX.build()}


@app.get("/api/history")
def history():
    return store.list_runs()


@app.get("/api/history/{rid}")
def history_item(rid: int):
    r = store.get_run(rid)
    if not r:
        raise HTTPException(404)
    return r


@app.get("/api/practice")
def practice():
    items, labels = evaluate.load_practice()
    return [{"item_id": it["item_id"], "question": it["question"], "answer": it["answer"],
             "labels": [labels[c["claim_id"]] for c in it["claims"]]} for it in items]


@app.post("/api/eval")
def eval_start(model: str | None = None, mode: str = "ask"):
    if _eval_state["running"]:
        return {"running": True}
    _eval_state.update(running=True, result=None, error=None)

    def go():
        try:
            r = evaluate.run(model=model, mode=mode)
            _eval_state["result"] = r
            store.save_run("eval", f"practice set ({r['n']} claims, {mode} mode)", r["model"],
                           {k: v for k, v in r.items() if k != "rows"}, r, int(r["seconds"] * 1000), r["cost"])
        except Exception as e:
            _eval_state["error"] = str(e)
        finally:
            _eval_state["running"] = False

    threading.Thread(target=go, daemon=True).start()
    return {"running": True}


@app.get("/api/eval")
def eval_status():
    return _eval_state


app.mount("/static", StaticFiles(directory=config.STATIC_DIR), name="static")


@app.api_route("/", methods=["GET", "HEAD"])
def root():
    return FileResponse(config.STATIC_DIR / "index.html")
