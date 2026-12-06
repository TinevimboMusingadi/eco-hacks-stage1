"""FastAPI server: the checker API + the static UI."""
import json
import threading

import numpy as np
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import checker, config, evaluate, store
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
            "policies": INDEX.policies, "n_clauses": len(INDEX.clauses), "key_set": bool(config.CAIMEX_API_KEY)}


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
def reindex():
    return INDEX.build()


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
def eval_start(model: str | None = None):
    if _eval_state["running"]:
        return {"running": True}
    _eval_state.update(running=True, result=None, error=None)

    def go():
        try:
            r = evaluate.run(model=model)
            _eval_state["result"] = r
            store.save_run("eval", f"practice set ({r['n']} claims)", r["model"],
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


@app.get("/")
def root():
    return FileResponse(config.STATIC_DIR / "index.html")
