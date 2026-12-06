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
                text TEXT, original TEXT, amendment TEXT, embed_text TEXT, embedding BLOB, dim INT);
            CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
            CREATE TABLE IF NOT EXISTS runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, kind TEXT, input TEXT, model TEXT,
                summary TEXT, result TEXT, ms INT, cost REAL);
            """
        )


def save_index(clauses, vectors, meta):
    with _lock, conn() as c:
        c.execute("DELETE FROM clauses")
        for cl, v in zip(clauses, vectors):
            arr = np.asarray(v, dtype=np.float32)
            c.execute(
                "INSERT INTO clauses VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (cl["id"], cl["policy_num"], cl["policy_code"], cl["policy"], cl.get("heading", ""), cl["text"],
                 cl["original"], json.dumps(cl.get("amendment")), cl["embed_text"], arr.tobytes(), len(arr)),
            )
        for k, v in meta.items():
            c.execute("INSERT OR REPLACE INTO meta VALUES (?,?)", (k, json.dumps(v)))


def load_index():
    with conn() as c:
        rows = c.execute("SELECT * FROM clauses").fetchall()
        meta = {r["k"]: json.loads(r["v"]) for r in c.execute("SELECT * FROM meta")}
    clauses, vecs = [], []
    for r in rows:
        d = dict(r)
        vecs.append(np.frombuffer(d.pop("embedding"), dtype=np.float32))
        d["amendment"] = json.loads(d["amendment"]) if d["amendment"] else None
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
