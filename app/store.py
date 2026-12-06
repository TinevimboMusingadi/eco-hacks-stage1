"""SQLite store: clause index (with embeddings) + history of every check run."""
import json
import sqlite3
import threading
import time

import numpy as np

from . import config

_lock = threading.Lock()


def conn():
    c = sqlite3.connect(config.DB_PATH, check_same_thread=False)
    c.row_factory = sqlite3.Row
    return c


def init():
    with _lock, conn() as c:
        c.executescript(
            """
            CREATE TABLE IF NOT EXISTS clauses (
                id TEXT PRIMARY KEY, policy_num INT, policy_code TEXT, policy TEXT, heading TEXT,
                text TEXT, original TEXT, amendment TEXT, embed_text TEXT, embedding BLOB, dim INT,
                uploaded INT DEFAULT 0);
            CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
            CREATE TABLE IF NOT EXISTS runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, kind TEXT, input TEXT, model TEXT,
                summary TEXT, result TEXT, ms INT, cost REAL);
            """
        )
        cols = [r[1] for r in c.execute("PRAGMA table_info(clauses)")]
        if "uploaded" not in cols:  # databases built before uploads existed
            c.execute("ALTER TABLE clauses ADD COLUMN uploaded INT DEFAULT 0")


def save_index(clauses, vectors, meta):
    with _lock, conn() as c:
        c.execute("DELETE FROM clauses")
        for cl, v in zip(clauses, vectors):
            arr = np.asarray(v, dtype=np.float32)
            c.execute(
                "INSERT INTO clauses (id, policy_num, policy_code, policy, heading, text, original, amendment, "
                "embed_text, embedding, dim, uploaded) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                (cl["id"], cl["policy_num"], cl["policy_code"], cl["policy"], cl.get("heading", ""), cl["text"],
                 cl["original"], json.dumps(cl.get("amendment")), cl["embed_text"], arr.tobytes(), len(arr),
                 int(bool(cl.get("uploaded")))),
            )
        for k, v in meta.items():
            c.execute("INSERT OR REPLACE INTO meta VALUES (?,?)", (k, json.dumps(v)))


def embedding_cache():
    """embed_text → vector for every stored clause, built with the current embedding model (for quick re-index)."""
    try:
        with conn() as c:
            m = c.execute("SELECT v FROM meta WHERE k='embed_model'").fetchone()
            if not m or json.loads(m["v"]) != config.EMBED_MODEL:
                return {}
            rows = c.execute("SELECT embed_text, embedding FROM clauses").fetchall()
    except sqlite3.OperationalError:
        return {}
    return {r["embed_text"]: np.frombuffer(r["embedding"], dtype=np.float32) for r in rows}


def load_index():
    with conn() as c:
        rows = c.execute("SELECT * FROM clauses").fetchall()
        meta = {r["k"]: json.loads(r["v"]) for r in c.execute("SELECT * FROM meta")}
    clauses, vecs = [], []
    for r in rows:
        d = dict(r)
        vecs.append(np.frombuffer(d.pop("embedding"), dtype=np.float32))
        d["amendment"] = json.loads(d["amendment"]) if d["amendment"] else None
        d["uploaded"] = bool(d.get("uploaded"))
        clauses.append(d)
    return clauses, (np.vstack(vecs) if vecs else None), meta


def save_run(kind, inp, model, summary, result, ms, cost):
    with _lock, conn() as c:
        cur = c.execute(
            "INSERT INTO runs (ts, kind, input, model, summary, result, ms, cost) VALUES (?,?,?,?,?,?,?,?)",
            (time.time(), kind, inp, model, json.dumps(summary), json.dumps(result), ms, cost),
        )
        return cur.lastrowid


def list_runs(limit=50):
    with conn() as c:
        rows = c.execute(
            "SELECT id, ts, kind, substr(input,1,200) AS input, model, summary, ms, cost FROM runs ORDER BY id DESC LIMIT ?",
            (limit,),
        ).fetchall()
    return [{**dict(r), "summary": json.loads(r["summary"])} for r in rows]


def get_run(rid):
    with conn() as c:
        r = c.execute("SELECT * FROM runs WHERE id=?", (rid,)).fetchone()
    if not r:
        return None
    d = dict(r)
    d["summary"], d["result"] = json.loads(d["summary"]), json.loads(d["result"])
    return d
