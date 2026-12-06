# Context for coding agents (and humans) working on this repo locally

This file explains how to run and change **Hallucination Hunt** on a laptop. Read it before editing.
`CLAUDE.md` points here. Latest state and the Gemini fallback: `docs/HANDOFF.md`. For the full design (models, CAIMEX calls, retrieval, guards, schema, costs) see
[`docs/SYSTEM_DESIGN.md`](docs/SYSTEM_DESIGN.md).

## What this is
A CAIMEX-powered checker for the Stage 1 Tertiary challenge. It reads an AI-written answer about Mopane University
policies, splits it into claims, and marks each claim TRUE/FALSE with the clause that proves it. The Amendments
Register overrides original clauses. Challenge rules: `data/CHALLENGE.md`. All AI must go through CAIMEX, and the app
runs on your own laptop.

## Run it
| OS | Command |
|---|---|
| Windows | double-click `run.bat` (or `powershell -ExecutionPolicy Bypass -File .\run.ps1`) |
| macOS / Linux | `./run.sh` |
| Manual | `pip install -r requirements.txt`, create `.env`, then `python -m uvicorn app.server:app --port 8000` |

The script creates `.venv`, installs dependencies, asks for the CAIMEX key the first time and saves it to `.env`,
starts the server and opens http://localhost:8000.

### The API key
* It lives only in `.env` at the repo root. That file is **git-ignored and must never be committed**.
* Format: `CAIMEX_API_KEY=sk-or-...`. Optional settings are in `.env.example`.
* The key is read on the server (`app/config.py`) and is never sent to the browser. Do not move CAIMEX calls into
  `static/` JavaScript.
* The key used during the hackathon was pasted into a chat. Rotate it on caimex.ai → API keys after the event.

### Checks after starting
* `GET http://localhost:8000/api/status` should show `"ready": true` and `n_clauses: 194`.
* The first start builds the index (`data/store.db`, about 6 s). Delete that file or click **Full rebuild** to
  rebuild it. **Quick re-index** only embeds new or changed clauses.
* `python -m app.evaluate deepseek-v4-flash ask` should print accuracy 1.0. Replace `ask` with `agent` for Agent mode.

## Architecture in one screen
```
static/app.js ──HTTP──► app/server.py (FastAPI)
                         ├─ POST /api/check ─────────► checker.check()        Ask (fast check)
                         ├─ POST /api/agent/start ───► agent.AgentRun.run()   Agent (deep check), in a thread
                         │   GET  /api/agent/{id}/events  ◄── SSE stream of AgentRun.events
                         │   POST /api/agent/{id}/answer  ──► AgentRun.answer() unblocks ask_user
                         ├─ /api/search, /api/clauses, /api/projection, /api/reindex[?full=true]
                         ├─ /api/documents (GET list · POST upload · DELETE /{num}) → data/uploads/ → quick re-index
                         ├─ /api/eval (ask|agent), /api/history
                         └─ index.INDEX (bge-m3 vectors + BM25, from store.db) ─► llm.py ─► api.caimex.ai/v1
```

### How the agent's events work
1. `POST /api/agent/start {text, model, allow_questions}` creates an `AgentRun`, stores it in `agent.RUNS[run_id]`,
   starts `run()` in a daemon thread, and returns `{run_id}`.
2. `AgentRun.emit(type, **data)` appends `{type, t, seq, ...}` to `run.events` and calls `cond.notify_all()`.
3. `GET /api/agent/{id}/events` is a `StreamingResponse` generator. It waits on `run.cond`, writes each new event
   as `data: {json}\n\n`, sends a `: keep-alive` comment every 15 s, and stops after the `done` event. Pass
   `?since=N` to resume from event N.
4. The browser uses `EventSource`. `onAgentEvent()` in `static/app.js` updates the phase stepper, the claim board,
   the thought & action log and the question cards from these events.
5. `ask_user`: the tool emits `question`, then blocks on `threading.Event` for up to 240 s.
   `POST /api/agent/{id}/answer {answer}` sets it (an empty answer means skip). Then an `answer` event is emitted
   and the loop continues.
6. At the end: `submitted`, then `result` (same shape as the Ask-mode result), then `done`. The run is also saved to
   SQLite history.

Event types: `claims, thinking, message, tool_call, tool_result, question, answer, submitted, result, error, done`.

Because the runs live in memory, run **one** server process (no `--workers N`), or questions won't find their run.

## Hosted copy (Render)
Service `hallucination-hunt` (free plan, Frankfurt) at https://hallucination-hunt-iyxk.onrender.com. It auto-deploys
on every push to `claude/vibrant-thompson-99rg0n`. Build: `pip install -r requirements.txt`. Start:
`uvicorn app.server:app --host 0.0.0.0 --port $PORT`. Environment variables: `CAIMEX_API_KEY` (secret),
`PYTHON_VERSION=3.12.7`, `CHAT_MODEL`. The disk is ephemeral, so the index is rebuilt on each start and history
resets.

## Uploaded documents
* `POST /api/documents {filename, content_b64}` extracts text (`corpus.extract_text`, pypdf for PDFs) and saves it
  as `data/uploads/<num>_<CODE>_<slug>.md`. `corpus.load_corpus()` parses every upload (`parse_upload`) as policy
  `<num>` and merges any amendment lines it contains into the register before amendments are applied.
* `Index.build()` reuses stored vectors whose `embed_text` is unchanged (`store.embedding_cache`), so only new or
  changed clauses are embedded. `Index.load()` swaps the whole index in at once, so running checks are safe.

## Rules when editing
* Keep the verdict logic in `checker.finalize()` (shared guards). Both modes must use it.
* After any prompt or logic change, run the evaluation for **both** modes. They must stay at 100% on the practice
  set. Don't tune to individual practice items; add general rules instead.
* The UI is vanilla JS/CSS with no build step. Colours come from CSS variables in `static/style.css`, with dark
  and light themes. Keep it monochrome (black/white/silver).
* Never print, log or commit the key. `.env` and `data/store.db` are git-ignored.

## Troubleshooting
| Symptom | Fix |
|---|---|
| `CAIMEX ... 401` | Wrong or missing key in `.env` |
| `provider_unavailable` / 503 | Handled by `fallback_models`. If it persists, pick another model in the UI dropdown |
| Agent stuck on "waiting for your answer" | Answer or click **Skip**. After 240 s it continues on its own |
| Port in use | `PORT=8010 ./run.sh` or `$env:PORT=8010; .\run.ps1` |
| Wrong amendments in force | Set `AS_OF_DATE=YYYY-MM-DD` in `.env` and rebuild the index |
