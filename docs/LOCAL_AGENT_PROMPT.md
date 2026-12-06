# Paste this into your local coding agent (Claude Code, Cursor, etc.)

Copy everything in the box below into the agent on your laptop. It will clone the repo, set up the key and start
the app. Then read `AGENTS.md` for the architecture.

```text
Set up and run the "Hallucination Hunt" app locally for me.

1. Clone https://github.com/TinevimboMusingadi/eco-hacks-stage1 and check out the branch
   claude/vibrant-thompson-99rg0n (git fetch origin claude/vibrant-thompson-99rg0n && git checkout claude/vibrant-thompson-99rg0n).
2. Read AGENTS.md in the repo root first. It explains the app, how to run it, the architecture and how the agent's
   live events (SSE) work.
3. Create a file named .env in the repo root containing one line:
   CAIMEX_API_KEY=<ask me for the key; never print it back, never commit it>
   .env is already git-ignored. Do not put the key anywhere else.
4. Start it:
   - Windows: run.bat (or: powershell -ExecutionPolicy Bypass -File .\run.ps1)
   - macOS/Linux: ./run.sh
   Both create .venv, install requirements.txt, and start uvicorn on http://localhost:8000.
   Requires Python 3.10+.
5. Verify: GET http://localhost:8000/api/status should return "ready": true and n_clauses 194 (the first start
   embeds the policies with CAIMEX in about 6 s and saves data/store.db). Then open http://localhost:8000.
6. Optional check: python -m app.evaluate deepseek-v4-flash ask should print accuracy 1.0 (about 1 minute, about $0.02).

Rules: run a single server process (Agent mode keeps its runs in memory). Don't move CAIMEX calls into the browser
code. After changing prompts or verdict logic, rerun the evaluation for both ask and agent modes; both must stay at
1.0.
```

## Hosted copy
A live copy runs on Render (free plan) at https://hallucination-hunt-iyxk.onrender.com. It sleeps after 15 minutes
with no traffic, so open it about a minute before you demo. Its key is set as a Render environment variable
(dashboard → hallucination-hunt → Environment). It redeploys automatically when the branch is pushed.
