# Hallucination Hunt: Mopane University policy claim checker

Paste any AI-written answer (or one sentence). Every claim is marked **TRUE** or **FALSE**, with the clause that
proves it. All AI runs through **CAIMEX**. There are two modes:

| | **Ask mode** | **Agent mode** |
|---|---|---|
| Label in the UI | **Ask · fast check** | **Agent · deep check** |
| What it is | Fixed pipeline: retrieve → one LLM call → guards | DeepSeek runs its own research with tools |
| Talks to you? | No | Yes: it asks when a fact looks misremembered (e.g. an old pre-amendment value) or ambiguous |
| Speed / cost per answer (measured, real CAIMEX cost) | ~8–16 s · ~$0.001 | ~20–35 s · ~$0.003 (2.7×) |
| Practice set (84 claims) | **100%** verdicts, **100%** with correct clause | **100%** verdicts, **100%** with correct clause |
| Best for | Judges typing many prompts quickly | Showing the reasoning live and catching misconceptions |

Both modes share the same index, the same deterministic **guards**, the same result cards and the same store.

---

## Quick start

**Live demo:** https://hallucination-hunt-iyxk.onrender.com (Render free plan: wake it about 1 minute before use).
**Local agent setup:** paste [`docs/LOCAL_AGENT_PROMPT.md`](docs/LOCAL_AGENT_PROMPT.md) into your coding agent.

**Windows:** double-click `run.bat`. **macOS/Linux:** `./run.sh`. Both ask for your CAIMEX key once, save it to the
git-ignored `.env`, and open the app. More detail, including how the agent's live events work, is in
[`AGENTS.md`](AGENTS.md).

Manual:

```bash
pip install -r requirements.txt
```

```bash
cp .env.example .env   # then put your CAIMEX_API_KEY in it
```

```bash
python3 -m uvicorn app.server:app --port 8000
```

Open http://localhost:8000. On first start the index builds itself in about 6 s and is saved to `data/store.db`.

To score the practice set from the command line:

```bash
python3 -m app.evaluate deepseek-v4-flash ask
```

```bash
python3 -m app.evaluate deepseek-v4-flash agent
```

---

## How it works

### 1. Index (`app/corpus.py`, `app/index.py`, `app/store.py`)
* The 14 policy markdown files are parsed into **182 clauses**: headed sections like `## 2.1 Purpose` and numbered
  statements like `**2.4** …`.
* The **Amendments Register** (A1–A12) is parsed and applied to the clause text if its effective date has passed.
  Each clause keeps its `original` wording and an `amendment` record. The 12 register entries are indexed as well,
  so `A2` can be cited, searched and opened.
* Each clause is embedded with **`bge-m3`** (1024-d). If it was amended, the embedded text includes the old wording
  too, so a claim using an old value still finds it. Vectors are stored as blobs in SQLite.
* Retrieval is hybrid: dense cosine plus **BM25** keyword scores, combined with **reciprocal-rank fusion**, then
  reranked with **`bge-reranker-v2-m3`**. A section the claim cites is always added to the candidates.

### 2. Ask mode (`app/checker.py`)
1. **Split**: a rule-based sentence splitter (no AI cost). The model marks lead-in sentences ("Here are the key
   points") as *not a claim*.
2. **Retrieve**: one embeddings call for all claims, then hybrid search and rerank. Top 6 clauses per claim.
3. **Verify**: one `deepseek-v4-flash` call for all claims. It receives each claim and its candidate clauses in
   their *current* wording, with `<<AMENDED by A2 … "50%" replaced by "60%" …>>` notes, and returns JSON.
4. **Guards** (rule-based, `finalize()`): see below.

### 3. Agent mode (`app/agent.py`)
DeepSeek gets the numbered sentences and these tools (OpenAI-style `tools`, which CAIMEX passes through):

| Tool | What it does |
|---|---|
| `search_policies(query, k)` | The same hybrid retriever as Ask mode. Returns clauses in their current wording plus amendment notes |
| `get_clause(clause_id)` | One clause (`2.4`) or amendment (`A2`) with its history |
| `read_policy(policy)` | A whole policy document (`4`, `APL`, or `AMD` for the register) |
| `check_claim_rules(sentence, clause_id)` | **The rule checks, as a tool**: citation match, superseded values, numbers in the claim that are missing from the clause |
| `ask_user(question, options, sentence)` | Pauses the run and shows you a question card. Required when a claim looks misremembered (e.g. "USD 25" when A1 made it USD 40). At most 2 per run |
| `submit_verdicts(results)` | Final verdict for every sentence. The guards run on these |

The loop (at most 14 turns) runs independent tool calls in parallel and asks the model again if it skips a
sentence. Every step is streamed to the browser over **Server-Sent Events**. The verdict is always judged against
the **current** policy. Your answer only adds context to the explanation (e.g. "You used the pre-March 2026 rule").
In eval runs, `ask_user` is switched off.

### 4. Guards (shared, `checker.finalize`)
* **Misattributed**: the claim cites §X, but the supporting clause is not X (or its amendment) → FALSE.
* **Superseded**: a TRUE verdict whose claim contains an amended-away value (and not the new one) → FALSE.
* **No evidence**: TRUE with no valid clause → FALSE (invented). Clause ids the model made up are cleared.

### 5. CAIMEX usage (`app/llm.py`)
* Chat `/v1/chat/completions` with `fallback_models` (if the chosen model's provider is down, CAIMEX
  reroutes. We saw this with `mistral-small-latest`). The client also retries on 5xx/429.
* Embeddings `/v1/embeddings` (`bge-m3`) and rerank `/v1/rerank` (`bge-reranker-v2-m3`).
* Cost per call comes from the **`x-caimex-cost-usd`** response header (falls back to the price table).
* The key stays on the server (in `.env`) and is never sent to the browser.

---

## The UI (`static/`)

Black / white / silver. The **☀ Light** button switches to a light theme with larger text for projectors (the
choice is remembered).

* **Check**: switch between **Ask** and **Agent**, paste text, press Ctrl+Enter.
  * Summary: number of claims, TRUE, FALSE, end-to-end time, CAIMEX cost.
  * The answer with each claim marked: underlined = TRUE, hatched and struck through = FALSE. Click to jump to its card.
  * Deep-check chain of thought (Agent mode): a **phase stepper** (Plan → Research → Rule check → Ask you → Decide →
    Guards), a **claim board** showing each claim move through search → read → rules → asked → verdict, and a
    numbered **thought & action log** (hide the thoughts with a toggle). The log shows each `search_policies`, `get_clause`, `check_claim_rules` call with its result
    and timing, the model's reasoning (click to expand), and **question cards** you answer with a button or by typing.
  * Pipeline timeline: click a step to see the exact prompt, the reasoning and the raw JSON.
  * One card per claim: verdict, **Clause x.y (as amended by Ax) ↗**, error type, evidence with the old→new change,
    explanation, and "behind the scenes" retrieval scores.
  * **Click any clause id anywhere** (cards, transcript chips, search, index, map) to open the **document viewer**:
    the whole policy, scrolled to that clause and highlighted, with amendment links both ways.
* **Index**: 2-D PCA map of the embeddings (hover / click), store stats, the Amendments Register as applied, and a
  clause browser.
* **Search**: the retriever on its own, showing dense, BM25, RRF and rerank scores.
* **Eval**: run the practice set in Ask or Agent mode. Shows accuracy by error type and a per-claim table.
* **History**: every run (Ask, Agent, Eval) is saved with its full trace. Agent runs replay their transcript.

---

## HTTP API (`app/server.py`)

| Method & path | Purpose |
|---|---|
| `GET /api/status` | Index stats, models |
| `POST /api/check` `{text, model?, rerank?, k?}` | Ask mode, returns `{claims, trace, summary, run_id}` |
| `POST /api/agent/start` `{text, model?, allow_questions?}` | Starts Agent mode, returns `{run_id}` |
| `GET /api/agent/{id}/events` | SSE stream: `claims`, `thinking`, `message`, `tool_call`, `tool_result`, `question`, `answer`, `submitted`, `result`, `error`, `done` |
| `POST /api/agent/{id}/answer` `{answer}` | Answer the agent's open question (empty = skip) |
| `POST /api/search` `{query, k?, rerank?}` | Retriever only |
| `GET /api/clauses`, `GET /api/projection` | Index contents, 2-D PCA map |
| `POST /api/reindex` | Re-parse and re-embed |
| `POST /api/eval?mode=ask\|agent&model=…`, `GET /api/eval` | Run / poll the practice evaluation |
| `GET /api/history`, `GET /api/history/{id}` | Stored runs |
| `GET /api/practice` | Practice answers (for the "Load a practice answer" menu) |

Result claim fields: `verdict` (TRUE/FALSE/null for non-claims), `clause`, `clause_label`, `error_type`
(`wrong_value` · `superseded` · `invented` · `misattributed`), `evidence`, `explanation`, `cited`, `amendment`.

---

## Project layout

```
app/config.py    settings (.env), model list, prices
app/llm.py       CAIMEX client: chat, chat_tools, embeddings, rerank, fallback_models, real cost
app/corpus.py    policy markdown → clauses; Amendments Register → applied
app/index.py     bge-m3 + BM25 + RRF + reranker; build/load from SQLite
app/store.py     SQLite: clauses + vectors, meta, run history
app/checker.py   Ask mode + shared guards (finalize, rule_findings)
app/agent.py     Agent mode: tool loop, ask_user, live events
app/evaluate.py  practice-set scorer (ask | agent)
app/server.py    FastAPI + SSE + static UI
static/          index.html, style.css (dark + light), app.js (vanilla JS)
data/            challenge pack: policies_text/, PDF, practice items & labels, CHALLENGE.md
docs/DEMO.md     6-minute demo script
```

## Settings (`.env`)

| Variable | Default | |
|---|---|---|
| `CAIMEX_API_KEY` | (none) | required |
| `CAIMEX_BASE_URL` | `https://api.caimex.ai/v1` | |
| `CHAT_MODEL` | `deepseek-v4-flash` | verifier / agent model (also selectable in the UI) |
| `EMBED_MODEL` | `bge-m3` | changing it needs **Rebuild index** |
| `RERANK_MODEL` | `bge-reranker-v2-m3` | |
| `AS_OF_DATE` | today | `YYYY-MM-DD`; decides which amendments are in force |
