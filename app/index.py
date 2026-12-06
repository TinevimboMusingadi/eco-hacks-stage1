"""Hybrid retrieval over policy clauses: bge-m3 dense vectors + BM25, fused with RRF, then reranked."""
import math
import re
import threading
import time
from collections import Counter

import numpy as np

from . import config, corpus, llm, store

STOP = set("""a an the of to in on for by and or is are be been was were at as with from that this it its
must may can not no any all per each their they them will shall which who whom than then there these those
student students university policy section clause""".split())


def tokenize(s):
    s = s.lower().replace("’", "'")
    toks = re.findall(r"\d+(?:\.\d+)?%?|[a-z]+(?:-[a-z]+)?", s)
    return [t for t in toks if t not in STOP]


class BM25:
    def __init__(self, docs, k1=1.4, b=0.75):
        self.docs = [tokenize(d) for d in docs]
        self.k1, self.b = k1, b
        self.avg = sum(map(len, self.docs)) / max(1, len(self.docs))
        df = Counter(t for d in self.docs for t in set(d))
        n = len(self.docs)
        self.idf = {t: math.log(1 + (n - f + 0.5) / (f + 0.5)) for t, f in df.items()}
        self.tf = [Counter(d) for d in self.docs]

    def scores(self, query):
        q = tokenize(query)
        out = np.zeros(len(self.docs))
        for i, tf in enumerate(self.tf):
            dl = len(self.docs[i])
            s = 0.0
            for t in q:
                if t in tf:
                    f = tf[t]
                    s += self.idf[t] * f * (self.k1 + 1) / (f + self.k1 * (1 - self.b + self.b * dl / self.avg))
            out[i] = s
        return out


class Index:
    def __init__(self):
        self.clauses, self.vecs, self.meta, self.bm25 = [], None, {}, None
        self.by_id = {}
        self.amendments = []
        self.policies = []

    @property
    def ready(self):
        return self.vecs is not None and len(self.clauses) > 0

    def build(self, full=False):
        """Parse → apply amendments → embed → persist to SQLite.

        Quick (default): vectors already stored for the same text and embedding model are reused, so only new or
        changed clauses are sent to the embeddings API. full=True re-embeds everything."""
        with _build_lock:
            t0 = time.time()
            cp = corpus.load_corpus()
            clauses = cp["clauses"]
            for c in clauses:
                c["embed_text"] = corpus.embed_text(c)
            store.init()
            cache = {} if full else store.embedding_cache()
            todo = [c["embed_text"] for c in clauses if c["embed_text"] not in cache]
            info = {"model": config.EMBED_MODEL, "ms": 0, "cost": 0.0}
            if todo:
                vecs, info = llm.embed(todo)
                cache.update({t: np.asarray(v, dtype=np.float32) for t, v in zip(todo, vecs)})
            vectors = [cache[c["embed_text"]] for c in clauses]
            meta = {"built_at": time.time(), "as_of": cp["as_of"], "embed_model": info["model"],
                    "dim": len(vectors[0]), "n_clauses": len(clauses), "n_amendments": len(cp["amendments"]),
                    "n_policies": len(cp["policies"]),
                    "n_uploaded_docs": sum(1 for p in cp["policies"] if p.get("uploaded")),
                    "mode": "full" if full else "quick", "n_embedded": len(todo),
                    "n_reused": len(clauses) - len(todo),
                    "embed_ms": info["ms"], "embed_cost": info["cost"], "build_ms": int((time.time() - t0) * 1000)}
            store.save_index(clauses, vectors, meta)
            self.load()
            return meta

    def load(self):
        """Read the index from SQLite, then swap it in all at once so searches running meanwhile stay consistent."""
        store.init()
        clauses, vecs, meta = store.load_index()
        if vecs is None or not clauses:
            return False
        vecs = vecs / np.clip(np.linalg.norm(vecs, axis=1, keepdims=True), 1e-9, None)
        cp = corpus.load_corpus()
        policies = [
            {k: p[k] for k in ("num", "code", "title", "meta")}
            | {"n_clauses": len(p["clauses"]), "uploaded": bool(p.get("uploaded")), "file": p.get("file"),
               "n_amendments": p.get("n_amendments", 0)}
            for p in cp["policies"]]
        state = {"clauses": clauses, "vecs": vecs, "meta": meta, "by_id": {c["id"]: c for c in clauses},
                 "bm25": BM25([c["embed_text"] for c in clauses]), "amendments": cp["amendments"],
                 "policies": policies}
        self.__dict__.update(state)
        return True

    # ---------- retrieval ----------
    def search_many(self, queries, k=6, rerank=True, pool=14, forced=None):
        """Retrieve for several queries at once (one embedding call). Returns per-query hits + trace info."""
        forced = forced or [[] for _ in queries]
        try:
            qv, einfo = llm.embed(queries)
            qv = np.asarray(qv, dtype=np.float32)
            qv = qv / np.clip(np.linalg.norm(qv, axis=1, keepdims=True), 1e-9, None)
            dense_all = qv @ self.vecs.T
        except Exception as e:  # embeddings down → keyword (BM25) retrieval only
            einfo = {"model": config.EMBED_MODEL, "ms": 0, "cost": 0.0, "error": str(e)[:300]}
            dense_all = np.zeros((len(queries), len(self.clauses)), dtype=np.float32)
        results, rinfos = [], []
        for qi, q in enumerate(queries):
            dense = dense_all[qi]
            sparse = self.bm25.scores(q)
            d_rank = np.argsort(-dense)
            s_rank = np.argsort(-sparse)
            rrf = np.zeros(len(self.clauses))
            for r, i in enumerate(d_rank[:40]):
                rrf[i] += 1 / (60 + r)
            for r, i in enumerate(s_rank[:40]):
                if sparse[i] > 0:
                    rrf[i] += 1 / (60 + r)
            cand = list(np.argsort(-rrf)[:pool])
            for fid in forced[qi]:
                if fid in self.by_id:
                    idx = self.clauses.index(self.by_id[fid])
                    if idx not in cand:
                        cand.append(idx)
            hits = [{
                "id": self.clauses[i]["id"], "policy": self.clauses[i]["policy"], "text": self.clauses[i]["text"],
                "dense": round(float(dense[i]), 4), "bm25": round(float(sparse[i]), 3), "rrf": round(float(rrf[i]), 5),
                "dense_rank": int(np.where(d_rank == i)[0][0]) + 1, "bm25_rank": int(np.where(s_rank == i)[0][0]) + 1,
                "forced": self.clauses[i]["id"] in forced[qi],
            } for i in cand]
            results.append(hits)
        # rerank in parallel
        if rerank:
            from concurrent.futures import ThreadPoolExecutor

            def _rr(args):
                q, hits = args
                try:
                    sc, info = llm.rerank(q, [self.by_id[h["id"]]["embed_text"] for h in hits])
                except Exception as e:  # reranker down → fall back to RRF order
                    return hits, {"error": str(e), "ms": 0, "cost": 0}
                for h, s in zip(hits, sc):
                    h["rerank"] = round(float(s), 4)
                return hits, info

            with ThreadPoolExecutor(8) as ex:
                out = list(ex.map(_rr, zip(queries, results)))
            results = [o[0] for o in out]
            rinfos = [o[1] for o in out]
        final = []
        for hits in results:
            key = (lambda h: h.get("rerank", -1)) if rerank else (lambda h: h["rrf"])
            hits.sort(key=key, reverse=True)
            top = hits[:k] + [h for h in hits[k:] if h["forced"]]
            final.append({"top": top, "pool": hits})
        return final, {"embed": einfo, "rerank": rinfos}


_build_lock = threading.Lock()
INDEX = Index()
