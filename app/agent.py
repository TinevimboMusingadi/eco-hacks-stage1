"""Agent mode: the verifier model drives its own research with tools, can ask the user questions,
and submits verdicts that then pass through the same deterministic guards as Ask mode.

Events are pushed to `emit(event_dict)` as they happen so the UI can stream a live transcript.
"""
import json
import time
import uuid
import threading
from concurrent.futures import ThreadPoolExecutor

from . import config, corpus, llm
from .checker import cited_refs, finalize, ref_label, rule_findings, split_claims, summarize
from .index import INDEX

MAX_TURNS = 14
MAX_QUESTIONS = 2

SYSTEM = """You are the Hallucination Hunt agent. You fact-check numbered sentences from an AI-written answer about
Mopane University policies (2026) and must mark every claim TRUE or FALSE with the clause number that proves it.

You have tools. Work like a careful investigator:
1. For each claim, call search_policies with a focused query (you may call several tools in one turn - do it in
   parallel to save time). If a claim cites a section, also call get_clause on that cited number.
2. If the hits are not conclusive, search again with different wording or read_policy for the whole policy.
3. Before submitting, call check_claim_rules for claims you think are TRUE (and any claim with a citation or a
   number) - it runs deterministic checks for wrong citations, superseded amended values and number mismatches.
4. Call submit_verdicts exactly once with a result for EVERY sentence number.

Rules for verdicts (the Amendments Register prevails; clause text you receive is already the CURRENT wording):
- TRUE only if every detail (numbers, durations, deadlines, who decides, conditions, frequency, scope) matches a clause.
- FALSE + error_type:
  wrong_value (a detail differs), superseded (uses wording an amendment replaced), invented (nothing supports it;
  silence = FALSE, never use outside knowledge), misattributed (the cited section is not the clause stating the fact,
  even if the fact is true elsewhere; citing the amendment id e.g. A12 or the amended clause e.g. 14.9 is fine).
- Added qualifiers the clause lacks ("only", "average", "all", "free", "full") make a claim FALSE.
- clause = the clause that PROVES the verdict (supporting clause if TRUE; contradicting / real clause if FALSE).
- is_claim = false only for sentences with no checkable fact ("Here are the key points.").
{ask_rules}
Keep your own messages short; the user watches your tool calls live."""

ASK_RULES = """
The user is watching and you can talk to them with ask_user (at most {n} times per run), like a careful colleague:
- REQUIRED: if your research shows a claim that looks like a misremembered fact - a superseded pre-amendment value
  (e.g. "USD 25" when A1 made it USD 40), or a number/role/deadline close to but different from the real one - call
  ask_user ONCE before submit_verdicts. Bundle every such claim into that single short question, state what the
  policy actually says, and ask where their figure came from / whether they meant the older rule.
  Good options: "I used an older version of the policy", "I meant the rule before the amendment date",
  "Typo - I meant <correct value>", "I'm sure it's right - check again".
- Also ask when the meaning is genuinely ambiguous and the verdict depends on it (which student group, which policy).
- Do not ask about claims that are clearly correct or wholly invented.
Use the answer: verdicts are ALWAYS judged against the CURRENT (amended) policy, so an old value stays FALSE
(superseded) - but put the user's context in the explanation, e.g. "You used the pre-March 2026 rule; it is now USD 40."
If they say check again, re-search once. A reply never makes an unsupported claim TRUE."""

NO_ASK = "\nThe user is not available for questions in this run; decide from the policies alone."


def _tools(allow_questions):
    t = [
        {"name": "search_policies",
         "description": "Hybrid semantic + keyword search over all policy clauses and the Amendments Register "
                        "(bge-m3 embeddings + BM25, reranked). Returns the best clauses with CURRENT (amended) wording.",
         "parameters": {"type": "object", "properties": {
             "query": {"type": "string", "description": "What to look for, e.g. 'late registration penalty'"},
             "k": {"type": "integer", "description": "How many clauses (default 5, max 10)"}},
             "required": ["query"]}},
        {"name": "get_clause",
         "description": "Get one clause by number (e.g. '2.4') or amendment id (e.g. 'A2'), with its amendment history.",
         "parameters": {"type": "object", "properties": {"clause_id": {"type": "string"}}, "required": ["clause_id"]}},
        {"name": "read_policy",
         "description": "Read every clause of one policy document. Use the policy number (1-14 built in, 15+ for "
                        "uploaded documents), its code (ADM, FEE, ASM, APL, INT, DEF, ACC, LIB, ICT, DPP, DIS, BUR, "
                        "HSW, ETH, or an uploaded document's code) or 'AMD' for the Amendments Register.",
         "parameters": {"type": "object", "properties": {"policy": {"type": "string"}}, "required": ["policy"]}},
        {"name": "check_claim_rules",
         "description": "Deterministic code checks of a claim against the clause you plan to use: citation match, "
                        "superseded (pre-amendment) values, numbers that do not appear in the clause.",
         "parameters": {"type": "object", "properties": {
             "sentence": {"type": "integer", "description": "Sentence number"},
             "clause_id": {"type": "string"}}, "required": ["sentence", "clause_id"]}},
        {"name": "submit_verdicts",
         "description": "Submit the final verdict for every sentence. Call once, at the end.",
         "parameters": {"type": "object", "properties": {"results": {"type": "array", "items": {
             "type": "object", "properties": {
                 "i": {"type": "integer"}, "is_claim": {"type": "boolean"},
                 "verdict": {"type": "string", "enum": ["TRUE", "FALSE"]},
                 "clause": {"type": ["string", "null"]},
                 "error_type": {"type": ["string", "null"],
                                "enum": ["wrong_value", "superseded", "invented", "misattributed", None]},
                 "evidence": {"type": "string"}, "explanation": {"type": "string"}},
             "required": ["i", "is_claim", "verdict", "clause", "explanation"]}}}, "required": ["results"]}},
    ]
    if allow_questions:
        t.insert(4, {"name": "ask_user",
                     "description": "Ask the user a short clarifying question (e.g. whether they might have a fact "
                                    "wrong or mean an older rule). Blocks until they answer.",
                     "parameters": {"type": "object", "properties": {
                         "question": {"type": "string"},
                         "options": {"type": "array", "items": {"type": "string"}, "description": "2-4 suggested answers"},
                         "sentence": {"type": "integer", "description": "Which sentence this is about"}},
                         "required": ["question"]}})
    return [{"type": "function", "function": f} for f in t]


def _clause_view(c):
    d = {"id": c["id"], "policy": c["policy"], "text": c["text"]}
    a = c.get("amendment")
    if a and a.get("in_force"):
        d["amended"] = f"by {a['id']} from {a['effective_text']}: “{a['old']}” → “{a['new']}” (old value no longer valid)"
        d["original_text"] = c["original"]
    return d


def _find_policy(p):
    p = str(p).strip().upper()
    if p in ("AMD", "99", "AMENDMENTS", "AMENDMENTS REGISTER"):
        return 99
    for pol in INDEX.policies:
        if p in (str(pol["num"]), pol["code"].upper()) or p.lower() in pol["title"].lower():
            return pol["num"]
    return None


class AgentRun:
    """One agent run. Lives in RUNS while active so the UI can stream events and answer questions."""

    def __init__(self, text, model=None, allow_questions=True, claims=None, emit=None, answer_timeout=240):
        self.id = uuid.uuid4().hex[:12]
        self.text, self.model = text, model or config.CHAT_MODEL
        self.used = set()  # models that actually answered (shows a Gemini fallback if one happened)
        self.allow_questions = allow_questions
        self.claims_in = claims
        self.events, self.cond = [], threading.Condition()
        self.done = False
        self._emit_cb = emit
        self._answer, self._answer_evt = None, threading.Event()
        self.answer_timeout = answer_timeout
        self.result = None

    # ----- event plumbing -----
    def emit(self, type_, **kw):
        ev = {"type": type_, "t": round(time.time() - self.t0, 2) if hasattr(self, "t0") else 0, **kw}
        with self.cond:
            ev["seq"] = len(self.events)
            self.events.append(ev)
            self.cond.notify_all()
        if self._emit_cb:
            self._emit_cb(ev)

    def answer(self, text):
        self._answer = text
        self._answer_evt.set()

    # ----- tools -----
    def _tool(self, name, args):
        if name == "search_policies":
            k = max(1, min(int(args.get("k") or 5), 10))
            hits, info = INDEX.search_many([args["query"]], k=k, rerank=True)
            self.cost += info["embed"]["cost"] + sum(r.get("cost", 0) for r in info["rerank"])
            top = hits[0]["top"]
            return {"hits": [_clause_view(INDEX.by_id[h["id"]]) | {"score": h.get("rerank", h["rrf"])} for h in top]}
        if name == "get_clause":
            cid = str(args["clause_id"]).strip().upper().replace("SECTION", "").replace("CLAUSE", "").strip()
            c = INDEX.by_id.get(cid)
            if not c:
                return {"error": f"No clause {cid}. Clause ids look like '2.4' or 'A2'."}
            d = _clause_view(c)
            if cid.startswith("A"):
                a = next(a for a in INDEX.amendments if a["id"] == cid)
                d["amends_clause"] = _clause_view(INDEX.by_id[a["clause"]])
            return d
        if name == "read_policy":
            num = _find_policy(args["policy"])
            if num is None:
                return {"error": "Unknown policy. Use its number, a code like FEE, or AMD.",
                        "policies": [f"{p['num']} {p['code']} {p['title']}" for p in INDEX.policies]}
            return {"policy": num, "clauses": [_clause_view(c) for c in INDEX.clauses if c["policy_num"] == num]}
        if name == "check_claim_rules":
            i = int(args["sentence"])
            it = next((x for x in self.items if x["i"] == i), None)
            if not it:
                return {"error": f"No sentence {i}"}
            return rule_findings(it["text"], str(args["clause_id"]).strip())
        if name == "ask_user":
            if self.questions >= MAX_QUESTIONS:
                return {"answer": None, "note": "Question limit reached; decide from the policies."}
            self.questions += 1
            qid = f"q{self.questions}"
            self._answer, _ = None, self._answer_evt.clear()
            self.emit("question", id=qid, question=args.get("question", ""), options=args.get("options") or [],
                      sentence=args.get("sentence"))
            got = self._answer_evt.wait(self.answer_timeout)
            ans = self._answer if got and self._answer else None
            self.emit("answer", id=qid, answer=ans or "(no answer — skipped)")
            self.qa.append({"question": args.get("question"), "answer": ans})
            return {"answer": ans or "The user did not answer. Decide from the policies alone."}
        return {"error": f"unknown tool {name}"}

    # ----- main loop -----
    def run(self):
        self.t0 = time.time()
        self.cost, self.questions, self.qa = 0.0, 0, []
        try:
            sentences = self.claims_in if self.claims_in is not None else split_claims(self.text)
            self.items = [{"i": i + 1, "text": s, "refs": cited_refs(s)} for i, s in enumerate(sentences)]
            self.emit("claims", claims=[{"i": it["i"], "text": it["text"], "refs": it["refs"]} for it in self.items])
            if not self.items:
                raise ValueError("Nothing to check.")
            listing = "\n".join(f"{it['i']}. {it['text']}" + (f"   [cites {', '.join(it['refs'])}]" if it["refs"] else "")
                                for it in self.items)
            sys = SYSTEM.replace("{ask_rules}", ASK_RULES.format(n=MAX_QUESTIONS) if self.allow_questions else NO_ASK)
            msgs = [{"role": "system", "content": sys},
                    {"role": "user", "content": f"Sentences to check:\n{listing}"}]
            tools = _tools(self.allow_questions)
            submitted, turns, calls, tokens = None, 0, 0, 0
            for turns in range(1, MAX_TURNS + 1):
                force = turns == MAX_TURNS
                if force:
                    msgs.append({"role": "user", "content": "Turn limit reached. Call submit_verdicts now."})
                content, info = llm.chat_tools(msgs, tools, model=self.model)
                if str(info.get("model", "")).startswith("gemini:") and info["model"] not in self.used:
                    self.emit("message", text=f"CAIMEX chat is unavailable, so this turn was answered by the "
                                              f"Gemini fallback ({info['model'][7:]}).")
                self.used.add(info.get("model"))
                self.cost += info["cost"]
                tokens += info["usage"].get("total_tokens", 0)
                msg = info["message"]
                if info.get("reasoning"):
                    self.emit("thinking", text=info["reasoning"][:1500], ms=info["ms"])
                if content.strip():
                    self.emit("message", text=content.strip()[:1500])
                tcs = msg.get("tool_calls") or []
                asst = {"role": "assistant", "content": content or "", "tool_calls": tcs} if tcs else \
                    {"role": "assistant", "content": content or ""}
                if msg.get("reasoning_content"):
                    asst["reasoning_content"] = msg["reasoning_content"]
                msgs.append(asst)
                if not tcs:
                    msgs.append({"role": "user", "content": "Use the tools, then call submit_verdicts with every sentence."})
                    continue
                parsed = []
                for tc in tcs:
                    try:
                        args = json.loads(tc["function"].get("arguments") or "{}")
                    except json.JSONDecodeError:
                        args = {}
                    parsed.append((tc, tc["function"]["name"], args))
                    if tc["function"]["name"] != "submit_verdicts":
                        self.emit("tool_call", id=tc["id"], name=tc["function"]["name"], args=args)
                # run non-blocking tools in parallel, ask_user sequentially
                def run_one(p):
                    tc, name, args = p
                    if name == "submit_verdicts":
                        return tc, name, {"ok": True}
                    t = time.time()
                    try:
                        out = self._tool(name, args)
                    except Exception as e:
                        out = {"error": str(e)}
                    return tc, name, out | {"_ms": int((time.time() - t) * 1000)}

                normal = [p for p in parsed if p[1] != "ask_user"]
                with ThreadPoolExecutor(6) as ex:
                    outs = list(ex.map(run_one, normal))
                outs += [run_one(p) for p in parsed if p[1] == "ask_user"]
                order = {tc["id"]: i for i, (tc, _, _) in enumerate(parsed)}
                outs.sort(key=lambda o: order[o[0]["id"]])
                for tc, name, out in outs:
                    calls += 1
                    if name == "submit_verdicts":
                        args = next(a for t2, n, a in parsed if t2["id"] == tc["id"])
                        submitted = args.get("results") or []
                    else:
                        ms_ = out.pop("_ms", 0)
                        self.emit("tool_result", id=tc["id"], name=name, result=out, ms=ms_)
                    msgs.append({"role": "tool", "tool_call_id": tc["id"], "content": json.dumps(out)[:12000]})
                if submitted is not None:
                    missing = {it["i"] for it in self.items} - {int(r.get("i", 0)) for r in submitted if isinstance(r, dict)}
                    if missing and not force:
                        self.emit("message", text=f"(missing verdicts for {sorted(missing)} — asking agent to complete)")
                        msgs.append({"role": "user", "content": f"You did not submit sentences {sorted(missing)}. "
                                                                f"Call submit_verdicts again with ALL sentences."})
                        submitted = None
                        continue
                    break
            verdicts = {int(r["i"]): r for r in (submitted or []) if isinstance(r, dict) and "i" in r}
            self.emit("submitted", n=len(verdicts))
            results, guard_log = finalize(self.items, verdicts)
            trace = [
                {"step": "split", "label": "Split into claims", "ms": 0,
                 "detail": {"method": "rule-based sentence splitter", "n": len(self.items)}},
                {"step": "agent", "label": f"Agent loop ({turns} turns, {calls} tool calls)",
                 "ms": int((time.time() - self.t0) * 1000),
                 "detail": {"model": self.model, "turns": turns, "tool_calls": calls, "tokens": tokens,
                            "questions": self.qa, "cost": self.cost}},
                {"step": "guard", "label": "Citation & amendment guards", "ms": 0,
                 "detail": {"log": guard_log or ["no overrides"]}},
            ]
            self.result = {"claims": results, "trace": trace, "events": self.events, "qa": self.qa,
                           "summary": summarize(results, self.t0, self.cost, self.model, "agent", used=self.used)}
            self.emit("result", result={k: v for k, v in self.result.items() if k != "events"})
        except Exception as e:
            self.emit("error", message=str(e))
        finally:
            self.done = True
            self.emit("done")
        return self.result


RUNS: dict[str, AgentRun] = {}
