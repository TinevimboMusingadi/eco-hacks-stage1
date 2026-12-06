# 6-minute demo script

## Before you start
* Start the server (`python3 -m uvicorn app.server:app --port 8000`) and open http://localhost:8000.
* On a projector, press **☀ Light** (top right).
* Run one check so the models are warm.
* Leave **Ask** mode selected for the judges: it is the fastest.

## 3 minutes: our walkthrough
1. **Problem** (20 s): AI answers about university policy sound right but slip on numbers, cite the wrong section,
   or use rules that an amendment has replaced.
2. **Ask mode** (60 s): pick *Load a practice answer → P-003* and press Ctrl+Enter.
   * Point at the inline marking, then the cards: "50%" is **FALSE: superseded**, Clause 2.4 *as amended by A2*,
     with the change 50% → 60% shown.
   * The misattributed citation (Section 2.8) is **FALSE** even though the fact is true. Click the clause chip
     to open the policy document at that clause.
   * Point out the time and cost: one LLM call, about $0.001 per answer.
3. **Behind the scenes** (40 s): click the *Hybrid retrieval* step, then *LLM verification* to show the exact
   prompt, the model's reasoning and the raw JSON. Open *Behind the scenes* on a card to show dense / BM25 / rerank
   scores. Optionally show the **Index** tab's embedding map.
4. **Agent mode** (60 s): switch to **Agent** and type
   `Late registration costs USD 25. Overdue library books are fined USD 0.20 per day (Section 8.7).`
   * Watch the agent call `search_policies` in parallel, then `get_clause` and `check_claim_rules`.
   * It **asks you** whether you used an older version of the policy. Click an option and the explanations
     mention your answer.
5. **Proof** (20 s): **Eval** tab. Ask and Agent both score 100% on the 84 labelled practice claims.

## 3 minutes: judges type
* Keep **Ask** mode on for speed (about 8–15 s per answer).
* Single sentences work. Paragraphs are split automatically, and lead-in sentences are shown as "not a claim".
* Don't edit anything while they test. Every run is saved in **History** if you need to revisit one.
