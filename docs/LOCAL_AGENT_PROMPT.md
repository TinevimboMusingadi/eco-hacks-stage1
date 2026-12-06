# Paste this into your local coding agent (Claude Code, Cursor, etc.)

Copy everything in the box below into the agent on your laptop. It will get the latest code, set up the keys and
start the app. The details are in `AGENTS.md`, `docs/HANDOFF.md` and `docs/SYSTEM_DESIGN.md`.

```text
Set up and run the "Hallucination Hunt" app on this computer for me.

1. Get the latest code.
   - If the repo is already cloned (e.g. D:\eco-hack-stage1): cd into it and run
     git fetch origin claude/vibrant-thompson-99rg0n && git checkout claude/vibrant-thompson-99rg0n && git pull origin claude/vibrant-thompson-99rg0n
   - Otherwise: git clone https://github.com/TinevimboMusingadi/eco-hacks-stage1 && cd eco-hacks-stage1 &&
     git checkout claude/vibrant-thompson-99rg0n
2. Read AGENTS.md, then docs/HANDOFF.md. They explain how to run the app, how it is built, how the agent's live
   events (SSE) work, the Gemini fallback, document upload, and the rules for editing.
3. Make sure .env exists in the repo root (it is git-ignored). It needs:
     CAIMEX_API_KEY=<ask me>
     GEMINI_API_KEY=<ask me>   (only used if CAIMEX is down)
     GEMINI_FALLBACK=1         (set to 0 to use CAIMEX only, as the challenge rules require)
   If .env already has these, keep it. Never print the keys, paste them into chat or logs, or commit them.
4. Install and start (Python 3.10+; any older server on the same port must be stopped first):
   - Windows: run.bat   (or: powershell -ExecutionPolicy Bypass -File .\run.ps1)
   - macOS/Linux: ./run.sh
   - Manual: python -m venv .venv, install requirements.txt into it (it now includes pypdf for PDF uploads),
     then: python -m uvicorn app.server:app --port 8000
   Run ONE server process only (no --workers): Deep check keeps its runs in memory.
5. Verify:
   - GET http://localhost:8000/api/status -> "ready": true, n_clauses 194, gemini_fallback true/false as set.
     The first start embeds the policies through CAIMEX (about 6 s) and saves data/store.db.
   - Open http://localhost:8000. Click a Fast-check example chip. "Late registration costs USD 25" should come back
     FALSE (superseded by A1, clause 1.7).
   - Switch to "Agent (deep check)" and run the same sentence. You should see tool calls stream in and the same verdict.
   - Index tab -> Documents: drop a .md/.txt/.pdf file. It should appear as policy 15 with its clauses.
     Remove it afterwards to get back to the original 194 clauses.
6. Optional: python -m app.evaluate deepseek-v4-flash ask (then agent). Both should print accuracy 1.0
   (about 1-2 min each, about $0.02-0.05).

Rules: don't move CAIMEX/Gemini calls into the browser code (static/). After changing prompts or verdict logic,
rerun the evaluation for both ask and agent; both must stay at 1.0. Uploaded files are saved in data/uploads/
(git-ignored). If something fails, check the Troubleshooting table in AGENTS.md first.
```

## Hosted copy
A live copy runs on Render (free plan) at https://hallucination-hunt-iyxk.onrender.com and redeploys on every push to
the branch.
* It sleeps after 15 minutes idle, so open it about a minute before you demo.
* Uploaded documents are lost when it restarts.
* Its keys are Render environment variables (dashboard → hallucination-hunt → Environment). Set `GEMINI_FALLBACK=0`
  there to go CAIMEX-only.

## Troubleshooting
| Symptom | Fix |
|---|---|
| Port 8000 in use / changes don't show | An old server is still running. Stop it (Windows: `netstat -ano \| findstr :8000`, then `taskkill /PID <pid> /F`) |
| `CAIMEX ... 401` | Wrong or missing `CAIMEX_API_KEY` in `.env` |
| `ModuleNotFoundError: pypdf` | Run `pip install -r requirements.txt` again in the venv |
| Page looks old after an update | Hard refresh (Ctrl+F5) |
| Summary says "→ gemini:… (fallback)" | CAIMEX chat failed and Gemini answered. Check the CAIMEX key and status |
