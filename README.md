# Hallucination Hunt: Mopane University policy claim checker

Paste any AI-written answer (or one sentence). The checker splits it into claims and marks each one **TRUE** or
**FALSE**, giving the clause that proves it. All AI runs through **CAIMEX**.

```
answer ──► split (rules, free) ──► embed claims (bge-m3, 1 call)
                                   ├─ dense cosine over 194 clause vectors
                                   ├─ BM25 keyword scores
                                   └─ RRF fusion ─► rerank (bge-reranker-v2-m3) ─► top-6 clauses / claim
       ──► verify (1 LLM call for all claims, JSON) ──► guards ──► TRUE/FALSE + clause
```

* **Amendments win.** The 12 entries in the Amendments Register are applied to the clause text when the index is
  built (only those whose effective date has passed). The verifier sees the current wording plus a note
  `<<AMENDED by A2 … "50%" replaced by "60%">>`, so an old value is caught as **superseded**.
* **Citations are checked.** If an answer cites "(Section 2.5)" but the fact lives in 2.11, the claim is FALSE
  (**misattributed**). The cited clause is always pulled into the candidates, and a rule-based guard re-checks the
  model's verdict. A clause and its amendment (14.9 / A12) count as the same reference.
* **Cheap and fast.** Sentence splitting is rule-based. All claims are embedded in one call and verified in one
  LLM call, so an answer costs about $0.002.
* **Stored.** Clauses, embeddings and every check run (with its full trace) are kept in SQLite at `data/store.db`.

## Results on the practice set

| model | verdict accuracy | verdict + correct clause | cost (84 claims) |
|---|---|---|---|
| deepseek-v4-flash (default) | **100%** | **100%** | ~$0.03 |

To reproduce: `python3 -m app.evaluate deepseek-v4-flash`, or use the **Eval** tab.

## Run it

```bash
pip install -r requirements.txt
```

```bash
cp .env.example .env   # then put your CAIMEX_API_KEY in it
```

```bash
python3 -m uvicorn app.server:app --port 8000
```

Open http://localhost:8000. The index builds itself on first start (about 6s). **Rebuild index** in the Index tab
re-parses and re-embeds the policies.

## UI tabs

* **Check**: paste an answer and press Ctrl+Enter. You get a summary, the answer with each claim marked inline, the
  pipeline timeline (click any step to see the exact prompt, the model's reasoning and the raw JSON), and one card
  per claim. Each card shows the verdict, the clause, the evidence (with the amendment change) and a
  "behind the scenes" table of retrieval scores.
* **Index**: a 2-D PCA map of the clause embeddings, store stats, the Amendments Register as applied, and a
  clause browser you can filter.
* **Search**: the retriever on its own, with dense, BM25, RRF and rerank scores per hit.
* **Eval**: runs the 84 labelled practice claims, with accuracy by error type.
* **History**: every stored run. Click one to reload it.

## Layout

```
app/corpus.py    parse policy markdown → clauses, apply Amendments Register
app/index.py     bge-m3 embeddings + BM25 + RRF + reranker
app/checker.py   split → retrieve → verify → guards (with trace)
app/store.py     SQLite store (clauses, vectors, runs)
app/server.py    FastAPI + static UI
app/evaluate.py  practice-set scorer
static/          black / white / silver dark UI (vanilla JS)
data/            challenge pack (policies, practice items & labels)
```

Settings live in `.env` (see `.env.example`): `CHAT_MODEL`, `EMBED_MODEL`, `RERANK_MODEL`, and `AS_OF_DATE` to
pretend "today" is a different date when deciding which amendments are in force.
