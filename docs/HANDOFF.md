# Handoff context for the next coding agent

Read `AGENTS.md` first (run, architecture, SSE events, rules). This file is the quick state + what changed lately.

## Install and run locally (Windows, what was done on this machine)
1. Folder `D:\eco-hack-stage1` = clone of `TinevimboMusingadi/eco-hacks-stage1`, branch `claude/vibrant-thompson-99rg0n`
   (`git pull origin claude/vibrant-thompson-99rg0n` to update). `Tertiary/` holds the unzipped challenge material (untracked).
2. `python -m venv .venv` then `.venv\Scripts\python -m pip install -r requirements.txt` (Python 3.10+; 3.13 works).
3. Create `.env` in the repo root (git-ignored, never commit, never print):
   ```
   CAIMEX_API_KEY=...
   GEMINI_API_KEY=...        # only used by the optional fallback below
   GEMINI_FALLBACK=1         # optional, see below
   ```
4. Start ONE server process: `.venv\Scripts\python -m uvicorn app.server:app --port 8000` (or `run.bat`).
5. Check `http://localhost:8000/api/status` -> `ready: true`, `n_clauses: 194`.
   Then `python -m app.evaluate deepseek-v4-flash ask` and `... agent` should both print accuracy 1.0.
   If a restart seems to do nothing, an old process still holds port 8000 - kill it first.

## Gemini fallback (added)
* Why: CAIMEX chat calls were failing intermittently. If a CAIMEX chat call fails (after its own retries and
  `fallback_models`), `app/llm.py::_chat_post` re-sends the same request to Gemini's OpenAI-compatible endpoint.
* Covers `chat()` and `chat_tools()` only. Embeddings and rerank stay on CAIMEX (no fallback).
* Config (`app/config.py`): `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-3.5-flash-lite`; `gemini-2.5-flash`
  is rejected for new keys), `GEMINI_BASE_URL`, `GEMINI_FALLBACK` (default **off**).
* A fallback call is visible in the trace: model `gemini:<name>`, route `gemini-fallback`; cost is not tracked (0).
* **Rule conflict:** `data/CHALLENGE.md` says "Use CAIMEX for all AI". Keep `GEMINI_FALLBACK` off (or remove the
  key) for the judged demo unless the organisers allow it. Do not mention the key in code, logs or commits.
* Tested with a simulated CAIMEX chat outage: Fast and Deep check both answered via Gemini with correct verdicts
  (late registration USD 25 → FALSE superseded by A1; 14-character passwords → TRUE 9.4). The run summary then
  reads `deepseek-v4-flash → gemini:gemini-3.5-flash-lite (fallback)`, the agent log says which turns Gemini
  answered, and the header shows the fallback when it is enabled.
* If CAIMEX embeddings fail too, retrieval drops to keyword (BM25) search only, so a check can still finish.
* Enabled on the Render deploy (`GEMINI_FALLBACK=1`, key as a secret env var) at the team's request.

## Keys
Both keys were pasted into chat; rotate them (caimex.ai -> API keys, Google AI Studio) after the event.
