# Hallucination Hunt: system design

**Team Swimming Elephants** · Tinevimbo Musingadi, Student @ HIT · Stage 1 Tertiary · powered by **CAIMEX**

This document explains how the whole system works: which models we use and why, how every CAIMEX API call is made,
how the policies are indexed and searched, how verdicts are reached in both modes, how the agent streams its
reasoning, what is stored, how it is deployed, and what it costs. All values here come from the code
(`app/*.py`, `static/*`).

---

## Contents
1. [The task](#1-the-task)
2. [Architecture at a glance](#2-architecture-at-a-glance)
3. [Models we use (all through CAIMEX)](#3-models-we-use-all-through-caimex)
4. [How we call the CAIMEX API](#4-how-we-call-the-caimex-api)
5. [Turning the policies into an index](#5-turning-the-policies-into-an-index)
6. [Retrieval: hybrid search + rerank](#6-retrieval-hybrid-search--rerank)
7. [Ask mode (fast check)](#7-ask-mode-fast-check)
8. [Agent mode (deep check)](#8-agent-mode-deep-check)
9. [The guards: rule-based checks shared by both modes](#9-the-guards-rule-based-checks-shared-by-both-modes)
10. [Streaming the agent to the browser (SSE)](#10-streaming-the-agent-to-the-browser-sse)
11. [Data store (SQLite)](#11-data-store-sqlite)
12. [HTTP API](#12-http-api)
13. [Front end](#13-front-end)
14. [Evaluation and test results](#14-evaluation-and-test-results)
15. [Cost and latency](#15-cost-and-latency)
16. [Deployment and configuration](#16-deployment-and-configuration)
17. [Security](#17-security)
18. [Limitations and next steps](#18-limitations-and-next-steps)

---

## 1. The task
Read an AI-written answer about **Mopane University's 2026 policies** and split it into claims. Mark each claim
**TRUE** (backed by the policies) or **FALSE**, and give the clause that proves it.

Three things make this hard:
* **Amendments win.** An Amendments Register (A1–A12) replaces wording in 12 clauses. Where the register and the
  policy differ, the register prevails, so a claim using the original wording is now false.
* **Errors are subtle.** The labelled practice set uses four kinds of false claim:
  `wrong_value` (18), `invented` (7), `misattributed` (6, right fact but wrong section number) and `superseded`
  (4, the pre-amendment value). That is 35 false and 49 true out of 84 claims.
* **Cost and speed.** Sending every word to a large model for every sentence is slow and expensive.

Source pack (in `data/`): 14 policy markdown files plus the register (`policies_text/`), the same as a PDF,
`practice_items.jsonl` (20 answers, 84 claims) and `practice_labels.csv` (labels and accepted references).

---

## 2. Architecture at a glance

```mermaid
flowchart LR
  subgraph Browser["Browser (static/app.js)"]
    UI[Check · Index · Search · Eval · History]
  end
  subgraph Server["FastAPI server (app/server.py)"]
    ASK[checker.check<br/>Ask · fast check]
    AG[agent.AgentRun<br/>Agent · deep check]
    IDX[index.INDEX<br/>vectors + BM25]
    GU[checker.finalize<br/>guards]
    DB[(SQLite<br/>data/store.db)]
  end
  subgraph CAIMEX["CAIMEX API (api.caimex.ai/v1)"]
    CH[/chat/completions<br/>deepseek-v4-flash/]
    EM[/embeddings<br/>bge-m3/]
    RR[/rerank<br/>bge-reranker-v2-m3/]
  end
  UI -- POST /api/check --> ASK
  UI -- POST /api/agent/start + SSE --> AG
  ASK --> IDX --> EM
  IDX --> RR
  AG -- tools --> IDX
  ASK --> CH
  AG --> CH
  ASK --> GU
  AG --> GU
  GU --> DB
  IDX <--> DB
```

| Layer | Files | Role |
|---|---|---|
| Config | `app/config.py` | Reads `.env`: key, base URL, model names, price table, `AS_OF_DATE` |
| CAIMEX client | `app/llm.py` | `chat`, `chat_tools`, `embed`, `rerank`, retries, fallback, cost |
| Corpus | `app/corpus.py` | Markdown → clauses, applies the Amendments Register |
| Index | `app/index.py` | Embeddings + BM25 + RRF + rerank, builds and loads from SQLite |
| Ask mode | `app/checker.py` | Split → retrieve → one LLM call → guards |
| Agent mode | `app/agent.py` | Tool-calling loop with `ask_user`, emits live events |
| Store | `app/store.py` | SQLite: clauses and vectors, metadata, run history |
| API | `app/server.py` | REST + Server-Sent Events + static files |
| Evaluation | `app/evaluate.py` | Scores either mode on the labelled practice set |
| UI | `static/index.html`, `style.css`, `app.js` | Vanilla JS, dark and light themes |

Runtime: Python 3.10+ (3.12 on Render), FastAPI, uvicorn, httpx, numpy and python-dotenv. There is no vector
database: the 194 × 1024 matrix fits in memory and numpy does the search.

---

## 3. Models we use (all through CAIMEX)

| Job | Model | Endpoint | Why we chose it |
|---|---|---|---|
| Verifying claims (Ask) and running the agent (Agent) | **`deepseek-v4-flash`** | `/v1/chat/completions` | It reasons well, follows a strict JSON format and supports tool calls. It is cheap ($0.38 in / $0.80 out per 1M tokens), and prompt caching cuts repeat cost. It scored 100% in both modes. |
| Automatic fallback | `glm-5.3-flash` | via `fallback_models` | It also supports tool calls. It scored 98.8% before our prompt fix, the same as DeepSeek. |
| Embeddings | **`bge-m3`** | `/v1/embeddings` | 1024-dimension multilingual model that is strong at retrieval, at $0.04 per 1M tokens. Embedding the whole corpus costs about $0.0018. |
| Reranking | **`bge-reranker-v2-m3`** | `/v1/rerank` | A cross-encoder that reads the query and the clause together. It is much sharper than cosine similarity at telling "USD 40 penalty" from "USD 100 owing", at $0.02 per 1M tokens. |

Other models can be picked in the UI: `glm-5.3-flash`, `mistral-small-latest`, `mistral-large-2512`,
`qwen3.5-122b`, `caimex/auto`. We checked the CAIMEX `/v1/models` list before choosing. Its embedding options
include `bge-m3`, `embeddinggemma-300m`, `nomic-embed-text-v1.5`, `qwen3-embedding-0.6b` and the OpenAI
`text-embedding-3-*` models, and it offers one reranker family.

---

## 4. How we call the CAIMEX API
All calls go through `app/llm.py`, which uses one shared `httpx.Client(timeout=120)`.

**Authentication:** `Authorization: Bearer $CAIMEX_API_KEY` on every request. The key is read from `.env` on the
server and never reaches the browser.

**Reliability (`_post`):**
* Up to 3 attempts. A 5xx or 429 response, or a network error, waits `0.8 s × attempt` and retries.
* Other 4xx responses raise at once, with CAIMEX's error message.
* Every chat request also sends **`fallback_models`**: the other models from `["deepseek-v4-flash",
  "glm-5.3-flash"]`. If the chosen model's provider is down, CAIMEX reroutes the request itself. We saw this
  happen: `mistral-small-latest` returned `provider_unavailable` and was answered by `deepseek-v4-flash`.
* Ask mode adds a second safety net in `_verify_batch`: if a call fails or returns invalid JSON, it retries
  with the next model.

**Gemini fallback (optional, `GEMINI_FALLBACK=1`).** If a CAIMEX chat call still fails after its retries and
`fallback_models`, `_chat_post` re-sends the same request (tools included) to Gemini's OpenAI-compatible endpoint
(`gemini-3.5-flash-lite`). The call is labelled `gemini:<model>` in the trace and run summary. If embeddings
fail, retrieval falls back to BM25 only. It is off by default because the challenge says all AI must go through
CAIMEX; it only runs when CAIMEX is unavailable.

### 4.1 Embeddings
```http
POST https://api.caimex.ai/v1/embeddings
{"model": "bge-m3", "input": ["Late registration costs USD 25.", "..."]}
```
Response (real): `200`, `data[i].embedding` is a list of **1024** floats, `usage: {"prompt_tokens": 31}`, and the
header `x-caimex-generation-id`. Inputs are sent in **batches of 64**, so the 194 clauses take 4 calls. At check
time, all of an answer's claims go in **one** call.

### 4.2 Rerank
```http
POST https://api.caimex.ai/v1/rerank
{"model": "bge-reranker-v2-m3", "query": "late registration penalty",
 "documents": ["Late registration attracts a non-refundable penalty of USD 40.", "The pass mark ... is 50%."]}
```
Response (real): `results: [{"index": 0, "relevance_score": 0.9971}, {"index": 1, "relevance_score": 0.0000157}]`.
One call per claim, run in parallel (8 threads). If the reranker fails, the order falls back to the RRF ranking.

### 4.3 Chat (Ask mode verifier)
```http
POST https://api.caimex.ai/v1/chat/completions
{"model": "deepseek-v4-flash", "temperature": 0, "max_tokens": 4000,
 "fallback_models": ["glm-5.3-flash"],
 "messages": [{"role": "system", "content": "<verifier rules>"},
              {"role": "user", "content": "### Sentence 1: ...\nCandidate clauses:\n- [2.4] ... <<AMENDED by A2 ...>>"}]}
```
Response headers we read (real):

| Header | Example | Used for |
|---|---|---|
| `x-caimex-cost-usd` | `0.000038` | **Real cost** shown in the UI (the price table is only a fallback) |
| `x-caimex-route` | `CAIMEx/deepseek-v4-flash` | Shows which model actually answered |
| `x-caimex-fallbacks-tried` | `0` | Whether `fallback_models` were needed |
| `x-caimex-cache` | `miss` | Prompt-cache status |
| `x-caimex-generation-id` | `9b36…` | Cross-reference with CAIMEX logs |

We also read `choices[0].message.reasoning_content`, the model's reasoning, and show it in the trace.

### 4.4 Chat with tools (Agent mode)
The same endpoint, with OpenAI-style `tools` (JSON Schema function definitions, see §8), `tool_choice: "auto"` and
`max_tokens: 6000`. The model replies with `message.tool_calls[]` (`id`, `function.name`, `function.arguments` as a
JSON string). We run each tool and append `{"role": "tool", "tool_call_id": id, "content": "<json, max 12,000
chars>"}`. The assistant message goes back with its `tool_calls` and `reasoning_content`, so the model keeps its
own context between turns.

### 4.5 Cost accounting
* Chat calls use `x-caimex-cost-usd` when present.
* Embeddings and rerank don't return a cost header, so they are priced from `config.PRICING` (per 1M tokens:
  bge-m3 $0.04, bge-reranker $0.02, deepseek-v4-flash $0.38 in / $0.80 out).
* Every run's total cost is added up across all its calls and shown in the summary bar.

---

## 5. Turning the policies into an index
`app/corpus.py` + `app/index.py`, run on first start, after an upload, or via **Quick re-index** / **Full rebuild**
(`POST /api/reindex?full=false|true`).

1. **Parse clauses** from each `NN_CODE_*.md`:
   * Headed sections `## 2.1 Purpose` + body, which covers Purpose, Scope, Definitions (with their bullets),
     Responsibilities and Review.
   * Numbered statements `**2.4** At least 50% ...`.
   * The result is **182 policy clauses** across 14 policies (ADM, FEE, ASM, APL, INT, DEF, ACC, LIB, ICT, DPP, DIS,
     BUR, HSW, ETH).
2. **Parse the Amendments Register** with one regex per entry: `A2 — <policy>, clause 2.4. With effect from
   1 January 2026, the words "50%" are replaced by "60%".` Each entry gives `{id, clause, effective, old, new}`.
3. **Apply amendments.** If `effective ≤ as_of`, where `as_of` is `AS_OF_DATE` or today, the clause's `text`
   becomes the amended wording. The replacement only matches whole tokens, so `"12"` won't hit `"120"`. The clause
   keeps its `original` text and an `amendment` record. In 2026 all 12 amendments are in force.
4. **Index the register too.** A1–A12 become 12 extra "clauses", so an answer can cite `A12` and the agent can
   `get_clause("A2")`. That makes **194 entries** in total.
5. **Embedding text** per clause: `"<policy> — clause <id> <heading>: <current text>"`, plus `"(previously:
   <original>)"` for amended clauses. Including the old wording lets a claim that uses an old value still find
   the right clause.
6. **Embed** with `bge-m3` (4 calls, about 6 s, about $0.0018), **L2-normalise**, and save to SQLite as float32
   blobs.
7. **BM25** is built in memory from the same embedding texts every time the index loads.

---

### 5.1 Adding documents (upload)
`POST /api/documents` (Index tab → **Documents**, drag and drop):
1. **Extract text.** `.md`/`.txt` are decoded as they are. `.pdf` goes through `pypdf`; scanned PDFs with no text
   layer are refused. The text is saved as `data/uploads/<num>_<CODE>_<slug>.md`, where `<num>` is the next free
   policy number (15, 16, …; 99 is skipped) and `<CODE>` comes from the title (e.g. `CAM` for Campus Parking).
2. **Split into clauses** (`corpus.parse_upload`). If the file has 3+ numbered statements (`**1.2** …`, `1.2 …`),
   each becomes clause `<num>.<n>`, keeping its original number in the heading. Otherwise paragraphs under each
   `#` heading are cut into passages of one or two sentences (about 170 characters), so a claim can point at a
   precise clause.
3. **Amendments.** Lines of the form `[A13 —] <policy>, clause 2.4. With effect from 1 June 2026, the words "60%"
   are replaced by "65%".` are added to the register (renumbered if the id is taken). They are applied in date
   order with the built-in ones, so a clause can be amended twice (2.4: 50% → 60% by A2 → 65% by A13). The regex
   accepts straight or curly quotes and parses the official register exactly as before.
4. **Quick re-index.** `Index.build()` looks up every clause's embedding text in the stored vectors
   (`store.embedding_cache`, same embedding model only) and sends only the missing ones to `/embeddings`. Adding a
   5-clause policy took 1.9 s and $0.00003; an amendment re-embeds just the changed clause and the new register
   entry. `?full=true` ignores the cache.
5. **Atomic swap.** `Index.load()` builds clauses, vectors, BM25 and lookup tables first, then swaps them in at once.
   A lock stops two builds running together. Fast and Deep check see the new clauses from the next request; the
   agent's `read_policy` accepts the new numbers and codes.

`DELETE /api/documents/{num}` removes the file and re-indexes. Uploads live on local disk, so on Render's free plan
they are lost when the service restarts.

Tested: a parking policy (.md, 5 clauses), an amendment notice (.txt, A13 on clause 2.4) and a PDF (2 clauses).
Fast check then marked "60% … registration" FALSE *superseded by A13*, the parking fee TRUE (15.2) and a wrong gym
fee FALSE (17.1). Deep check found 17.2 and 15.4 through `search_policies`. With the uploads removed, the practice
set still scores 100%.

## 6. Retrieval: hybrid search + rerank
`Index.search_many(queries, k=6, rerank=True, pool=14, forced=...)`:

1. **Dense:** embed all queries in one call. The cosine score is `q · Vᵀ` (both normalised).
2. **Sparse (BM25):** our own implementation with `k1 = 1.4`, `b = 0.75`, and
   `idf = ln(1 + (N − df + 0.5)/(df + 0.5))`.
   * The tokenizer keeps numbers with decimals and percent signs (`0.50`, `60%`) and hyphenated words.
   * It drops a stop-list that includes `student`, `university`, `policy`, `section` and `clause`, because those
     appear everywhere.
3. **Fusion (Reciprocal Rank Fusion):** `rrf(d) = Σ 1/(60 + rank)` over the top 40 of each list. BM25 only counts
   when its score is above 0. The top **14** form the candidate pool.
4. **Forced candidates:** a citation in the claim (`Section 2.5`, `clause 9.4`, `(2.11)`, `A12`) is added to the
   pool with its equivalents (clause ↔ amendment). That way the verifier always sees the clause the answer
   pointed at, which makes misattribution detectable.
5. **Rerank** the pool with `bge-reranker-v2-m3` (query = claim, document = embedding text). We keep the top
   **k = 6**, plus any forced clauses.

Every hit carries `dense`, `bm25`, `rrf`, `rerank`, `dense_rank`, `bm25_rank` and `forced`. The UI shows all of these
under "Behind the scenes" and in the Search tab.

---

## 7. Ask mode (fast check)
`checker.check(text, model, rerank=True, k=6)`:

| Step | What happens | AI calls |
|---|---|---|
| 1. Split | A rule-based sentence splitter splits on `.!?` followed by a capital, digit, quote or bracket, which keeps decimals like `USD 0.50` intact. Bullets are split too. | 0 |
| 2. Find citations | A regex finds `Section/clause/§/para N.M`, `(N.M)` and `A<n>` | 0 |
| 3. Retrieve | §6, for all claims at once | 1 embeddings call + 1 rerank call per claim |
| 4. Verify | **One** chat call for up to 6 claims (larger answers are split into batches of 6, run in parallel) | 1 per 6 claims |
| 5. Guards | §9 | 0 |

**Verifier prompt** (`checker.SYSTEM`), in short:
* Clause text is the **current** wording, and amendments are flagged with
  `<<AMENDED by A2 from 1 January 2026: "50%" replaced by "60%". The old value "50%" is NO LONGER valid.>>`.
* `is_claim = false` only for sentences with nothing to check ("Here are the key points.").
* TRUE only if **every** detail matches: numbers, durations, deadlines, who decides, conditions, frequency and scope.
* FALSE types: `wrong_value`, `superseded`, `invented` (if no clause says it, it's false, and no outside knowledge
  is allowed), `misattributed` (the cited section isn't the one that states the fact).
* Watch for **added qualifiers** the clause doesn't contain ("only", "average", "all", "free", "full"). This
  general rule fixed the only two misses in our first run.
* Return only JSON: `{"results": [{"i", "is_claim", "verdict", "clause", "error_type", "evidence", "explanation"}]}`.

The trace records the exact prompt, the raw reply, the reasoning, latency, tokens and cost.

---

## 8. Agent mode (deep check)
`agent.AgentRun.run()` runs in a background thread and emits events (§10).

**Tools given to the model:**

| Tool | Arguments | Returns |
|---|---|---|
| `search_policies` | `query`, `k` (default 5, max 10) | Hybrid search + rerank (§6), with clauses in current wording, amendment notes and scores |
| `get_clause` | `clause_id` (`2.4` or `A2`) | One clause and its amendment history. For `A2`, also the clause it amends |
| `read_policy` | `policy` (`1`–`14`, a code like `FEE`, or `AMD`) | Every clause of that policy |
| `check_claim_rules` | `sentence`, `clause_id` | **The rule checks, as a tool:** whether the citation matches, superseded values, numbers in the claim missing from the clause, plus the amendment note |
| `ask_user` | `question`, `options[]` (2–4), `sentence` | Pauses the run and waits for the person's answer (at most **2** per run, 240 s timeout). Only offered when "agent may ask me" is on |
| `submit_verdicts` | `results[]` (same fields as Ask mode) | Ends the run, after which the guards run |

**The loop** (at most **14 turns**):
1. Send `system` + `user` ("Sentences to check: 1. … [cites 2.5]") + `tools`.
2. Show any reasoning (`thinking`) or text (`message`).
3. Run every tool call from that turn **in parallel** (6 threads). `ask_user` runs on its own, after the others.
   Results are added as `tool` messages.
4. If `submit_verdicts` leaves out any sentence, the model is told which ones are missing and must submit again.
5. On turn 14 the model is told to submit now. If it answers without calling any tool, it is reminded to use them.

**When it asks.** If questions are on and a claim looks *misremembered*, the agent **must** call `ask_user` once
before submitting, putting every such claim into one question. "Misremembered" means a superseded
pre-amendment value, or a number, role or deadline close to the real one. It also asks when the meaning is
genuinely ambiguous. The verdict always follows the **current** policy. The person's answer only adds context to
the explanation, for example "You confirmed you used an older version of the policy…".

A typical run: 4–5 turns, 9–15 tool calls, 20–35 s.

---

## 9. The guards: rule-based checks shared by both modes
`checker.finalize(items, verdicts)` runs on every result, in both modes:

| Guard | Rule | Result |
|---|---|---|
| Unknown clause | The clause the model returned doesn't exist in the index | Clause cleared |
| **Misattributed** | The verdict is TRUE, the claim cites X, and the supporting clause ∉ equivalents(X) (a clause and its amendment count as the same) | → FALSE `misattributed` |
| **Superseded** | The verdict is TRUE, the clause was amended, and the claim contains the old value but not the new one | → FALSE `superseded` |
| **No evidence** | The verdict is TRUE but there is no valid clause | → FALSE `invented` |

`checker.rule_findings()` exposes the same logic as the agent's `check_claim_rules` tool, plus a check for numbers
in the claim that are missing from the clause. Labels like `2.4 (as amended by A2)` come from `ref_label()`.

---

## 10. Streaming the agent to the browser (SSE)

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as FastAPI
  participant A as AgentRun thread
  participant C as CAIMEX
  B->>S: POST /api/agent/start {text, model, allow_questions}
  S->>A: start run() in a thread
  S-->>B: {run_id}
  B->>S: GET /api/agent/{id}/events (EventSource)
  loop each turn
    A->>C: chat/completions + tools
    C-->>A: tool_calls
    A-->>S: emit thinking / tool_call / tool_result
    S-->>B: data: {...}
  end
  A-->>B: question (ask_user blocks)
  B->>S: POST /api/agent/{id}/answer {answer}
  S->>A: answer() sets the Event
  A-->>B: answer, submitted, result, done
```

* `emit()` appends `{type, t, seq, …}` to `run.events` and calls `notify_all()` on a `threading.Condition`.
* The `/events` generator waits on the condition, writes `data: <json>\n\n`, sends a `: keep-alive` every 15 s and
  stops after `done`. `?since=N` resumes from event N.
* Event types: `claims`, `thinking`, `message`, `tool_call`, `tool_result`, `question`, `answer`, `submitted`,
  `result`, `error`, `done`.
* Runs live in `agent.RUNS` in memory, so the app must run as **one** process (no `--workers`).

---

## 11. Data store (SQLite)
File: `data/store.db` (git-ignored, rebuilt if missing).

| Table | Columns | Content |
|---|---|---|
| `clauses` | `id, policy_num, policy_code, policy, heading, text, original, amendment (JSON), embed_text, embedding (BLOB float32), dim` | 194 rows |
| `meta` | `k, v (JSON)` | `built_at, as_of, embed_model, dim, n_clauses, n_amendments, embed_ms, embed_cost, build_ms` |
| `runs` | `id, ts, kind (check/agent/eval), input, model, summary (JSON), result (JSON), ms, cost` | Every run, with its full trace and agent events, so History can replay it |

---

## 12. HTTP API

| Method & path | Body / query | Returns |
|---|---|---|
| `GET /api/status` | | ready, index metadata, models, policies |
| `POST /api/check` | `{text, model?, rerank?=true, k?=6}` | `{claims[], trace[], summary, run_id}` |
| `POST /api/agent/start` | `{text, model?, allow_questions?=true}` | `{run_id}` |
| `GET /api/agent/{id}/events` | `?since=0` | SSE stream (§10) |
| `POST /api/agent/{id}/answer` | `{answer}` (empty = skip) | `{ok}` |
| `POST /api/search` | `{query, k?=8, rerank?}` | hits with all scores |
| `GET /api/clauses` | | clauses, amendments, policies, metadata |
| `GET /api/projection` | | 2-D PCA of the embeddings (numpy SVD) for the map |
| `POST /api/reindex` | `?full=false` | quick re-index (reuses stored vectors) or full rebuild; returns metadata incl. `n_embedded`, `n_reused` |
| `GET /api/documents` | | documents (built in + uploaded) and amendments |
| `POST /api/documents` | `{filename, content_b64}` | adds a .pdf/.md/.txt document (§5.1) |
| `DELETE /api/documents/{num}` | | removes an uploaded document and re-indexes |
| `POST /api/eval` | `?mode=ask\|agent&model=` | starts the evaluation in the background |
| `GET /api/eval` | | `{running, result, error}` |
| `GET /api/history`, `GET /api/history/{id}` | | stored runs |
| `GET /api/practice` | | practice answers and labels |

**Claim result fields:** `i`, `text`, `is_claim`, `verdict` (TRUE/FALSE/null), `clause`, `clause_label`,
`error_type`, `evidence`, `explanation`, `cited[]`, `clause_text`, `clause_policy`, `original_text`, `amendment`,
`hits[]`, `pool[]`.

---

## 13. Front end
Vanilla HTML, CSS and JS with no build step (`static/`). Monochrome black, white and silver, with a **light theme**
for projectors (CSS variables, saved in `localStorage`).

* **Check:** an *Ask · fast check* / *Agent · deep check* switch, the practice-answer loader, example chips and
  Ctrl+Enter.
  * Results: a summary bar, the answer with each claim marked inline, a pipeline timeline (click a step to open
    the prompt, reasoning and raw JSON), and claim cards with an expandable retrieval table.
  * Deep check adds a **phase stepper** (Plan → Research → Rule check → Ask you → Decide → Guards), a **claim
    board** that tracks each claim through search → read → rules → asked → verdict, a numbered **thought & action
    log**, and **question cards** with option buttons, free text or Skip.
* **Document viewer:** click any clause id anywhere. The full policy opens, scrolled to that clause and
  highlighted, with links between each clause and its amendment.
* **Index:** a 2-D PCA map of the embeddings drawn on a canvas (hover and click), store metadata, the register as
  applied, and a clause browser you can filter.
* **Search**, **Eval** (pick a mode, see results by error type and per claim) and **History** (replays agent
  transcripts).

---

## 14. Evaluation and test results
`python -m app.evaluate <model|-> <ask|agent>` runs every practice answer through the real pipeline (5 in
parallel), using the claim splits from the pack. A claim counts as **correct** if the verdict matches. It counts
as **correct with clause** if, in addition, a TRUE verdict cites one of the accepted references (e.g. `14.9;A12`).

| Run | Mode | Model | Verdict | + clause | Wall time | Cost |
|---|---|---|---|---|---|---|
| 1 | Ask | deepseek-v4-flash | 98.8% (83/84) | 98.8% | 47 s | ~$0.03* |
| 1 | Ask | glm-5.3-flash | 98.8% (83/84) | 98.8% | 45 s | ~$0.04* |
| 2 (added the "added qualifiers" rule) | Ask | deepseek-v4-flash | **100%** | **100%** | 66 s | **$0.020** |
| 2 | Agent (no questions) | deepseek-v4-flash | **100%** | **100%** | 109 s | **$0.054** |

\*estimated from the price table, before we switched to the cost header.

Results by error type in run 2: misattributed 6/6, supported 49/49, invented 7/7, wrong_value 18/18,
superseded 4/4, in both modes.

**Other tests:**
* A provider outage (`mistral-small-latest` down) was rerouted automatically.
* A free-form judge-style paragraph with a lead-in sentence came back 6/6 correct, with the lead-in marked "not a
  claim".
* The agent's question flow was tested end to end in a browser (Playwright): it asked, the answer was sent, and
  the explanation used it.

We never tune to individual items. The one prompt change was a general rule.

---

## 15. Cost and latency

| | Fast check | Deep check |
|---|---|---|
| AI calls per answer | 1 embeddings + n rerank + **1 chat** | 1 embeddings + n rerank per search, **4–5 chat turns**, 9–15 tool calls |
| Cost per answer (measured) | **~$0.001** | **~$0.003** (2.7×) |
| Time per answer | ~8–18 s | ~20–35 s |
| One-off index build | ~6 s, ~$0.0018 | same index |

Deep check costs more because it loops (each turn resends the whole conversation) and can pause for the user. It
pays for transparency and conversation, not for extra accuracy: both modes score 100%.

---

## 16. Deployment and configuration

**Local** (see `AGENTS.md`): `run.bat` / `run.ps1` on Windows or `./run.sh` on macOS/Linux. These create `.venv`,
install `requirements.txt`, ask for the key once into `.env`, start uvicorn on `:8000` and open the browser.

**Hosted on Render:** web service `hallucination-hunt` (free plan, Frankfurt) at
https://hallucination-hunt-iyxk.onrender.com.
* Build: `pip install -r requirements.txt`. Start: `uvicorn app.server:app --host 0.0.0.0 --port $PORT`.
* Auto-deploys on every push to `claude/vibrant-thompson-99rg0n`.
* The disk is ephemeral, so the index rebuilds on each start (about 6 s) and history resets.
* The free plan sleeps after 15 minutes idle.

**Environment variables:**

| Variable | Default | Notes |
|---|---|---|
| `CAIMEX_API_KEY` | (none) | Required. Kept in `.env` locally, or as a Render env var |
| `CAIMEX_BASE_URL` | `https://api.caimex.ai/v1` | |
| `CHAT_MODEL` | `deepseek-v4-flash` | Verifier and agent model |
| `EMBED_MODEL` | `bge-m3` | Changing it requires a rebuild |
| `RERANK_MODEL` | `bge-reranker-v2-m3` | |
| `AS_OF_DATE` | today | `YYYY-MM-DD`; decides which amendments are in force |
| `PYTHON_VERSION` | `3.12.7` | Render only |

---

## 17. Security
* The API key exists only on the server (`.env` is git-ignored; on Render it's an env var). The browser never
  calls CAIMEX directly, as CAIMEX's docs advise.
* The public demo has no login, so anyone with the URL spends credit on the key. Set a budget on the key in CAIMEX
  and **rotate it after the event**, because it was shared in chat.
* Policy text and the model's output are escaped before they are rendered in the UI.

---

## 18. Limitations and next steps
* Claims are split at the sentence level. A sentence that joins two facts is judged as one claim (the practice
  labels do the same).
* Agent runs live in memory, so the app needs a single process. Multiple workers would need Redis or a database
  for the event queue.
* The corpus is fixed to this pack. **Next:**
  * upload any policy PDF (CAIMEX has OCR models)
  * use the checker as a guardrail in front of student chatbots
  * alert when a new amendment changes a rule that was cited before
  * cache claim verdicts so repeated questions cost nothing
