"""The checker pipeline. Every step writes to a trace so the UI can show what happened behind the scenes."""
import re
import time
from concurrent.futures import ThreadPoolExecutor

from . import config, corpus, llm
from .index import INDEX

REF_RE = re.compile(r"(?:sections?|clauses?|§|para(?:graph)?)\s*(\d{1,3}\.\d{1,3})|\b(A\d{1,3})\b|\((\d{1,3}\.\d{1,3})\)", re.I)

SYSTEM = """You are a strict fact-checker for Mopane University policies (2026).
You receive numbered sentences taken from an AI-written answer, and for each one a set of candidate policy clauses
retrieved from the official policy text. Clause text is the CURRENT, EFFECTIVE wording: amendments from the
Amendments Register have already been applied and are flagged with <<AMENDED ...>>. The Amendments Register prevails
over the original wording.

For each sentence decide:
- is_claim: false only if the sentence states no checkable fact (e.g. "Here are the key points of the policy.",
  "The policy says the following."). Everything else is a claim.
- verdict TRUE only if EVERY detail of the claim (numbers, amounts, durations, deadlines, roles/who decides, conditions,
  frequencies, scope) is backed by a clause in the CURRENT wording. Paraphrase is fine; changed meaning is not.
- verdict FALSE when:
  * wrong_value: a number, time, person/body, condition or frequency differs from the clause.
  * superseded: the claim uses the OLD wording that an amendment replaced (e.g. old fee, old deadline).
  * invented: the claim states something no clause supports (do not use general knowledge; silence = FALSE).
  * misattributed: the claim cites a section/clause number (e.g. "(Section 2.5)") but that cited clause is not the
    one that states the fact - even if the fact itself is correct elsewhere. A citation of the amendment id
    (e.g. A12) or the amended clause (14.9) are both acceptable for an amended rule.
- clause: the single best clause id that PROVES your verdict: for TRUE the supporting clause; for FALSE the clause
  that contradicts it (for misattributed: the clause that really states the fact). Use null only if nothing in the
  candidates is related at all.
- evidence: a short exact quote from that clause (<= 25 words).
- explanation: one short sentence, e.g. "Policy says 60% (amended by A2), claim says 50%."

Be strict and literal: "at least" vs "more than", "working days" vs "days", "once" vs "twice", Registrar vs Bursar all
matter. Watch for ADDED details or qualifiers the clause does not contain ("average", "only", "all", "never",
"partial", "for damage they cause", "full", "free") - any detail not stated in the clause makes the claim FALSE
(wrong_value if it changes a stated rule, invented if wholly new). Return ONLY JSON: {"results":[{"i":1,"is_claim":true,"verdict":"TRUE","clause":"2.8","error_type":null,
"evidence":"...","explanation":"..."}]}  (error_type is one of wrong_value, superseded, invented, misattributed, or null)."""


def split_claims(text):
    text = re.sub(r"\s+", " ", text.strip())
    if not text:
        return []
    # protect decimals/abbreviations; split on sentence ends followed by a capital / quote / bracket
    parts = re.split(r"(?<=[.!?])\s+(?=[A-Z“\"(\[0-9])", text)
    out = []
    for p in parts:
        p = p.strip()
        if not p:
            continue
        # bullet-ish lines
        for q in re.split(r"\s+(?:[-•*]|\d+\))\s+(?=[A-Z])", p):
            q = q.strip(" -•*")
            if len(q) > 2:
                out.append(q)
    return out


def cited_refs(claim):
    refs = []
    for m in REF_RE.finditer(claim):
        r = m.group(1) or m.group(2) or m.group(3)
        if r:
            refs.append(r.upper() if r.lower().startswith("a") else r)
    return list(dict.fromkeys(refs))


def _equiv(ref):
    """A clause and the amendment that changed it are interchangeable references."""
    s = {ref}
    for a in INDEX.amendments:
        if ref == a["id"]:
            s.add(a["clause"])
        if ref == a["clause"]:
            s.add(a["id"])
    return s


def ref_label(cid):
    if not cid:
        return None
    c = INDEX.by_id.get(cid)
    if c and c.get("amendment") and c["amendment"].get("in_force"):
        return f"{cid} (as amended by {c['amendment']['id']})"
    if cid.startswith("A") and c:
        return f"{cid} (Amendments Register → clause {next((a['clause'] for a in INDEX.amendments if a['id']==cid), '?')})"
    return cid


def _verify_batch(batch, model):
    lines = []
    for item in batch:
        lines.append(f"### Sentence {item['i']}: {item['text']}")
        if item["refs"]:
            lines.append(f"(cites: {', '.join(item['refs'])})")
        lines.append("Candidate clauses:")
        for h in item["hits"]:
            lines.append("- " + corpus.clause_display(INDEX.by_id[h["id"]]))
        lines.append("")
    user = "\n".join(lines)
    msgs = [{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}]
    errors = []
    for m in dict.fromkeys([model, "deepseek-v4-flash", "glm-5.3-flash"]):
        try:
            content, info = llm.chat(msgs, model=m)
            data = llm.parse_json(content)
            break
        except Exception as e:  # provider down or bad JSON → fall back to the next model
            errors.append(f"{m}: {str(e)[:160]}")
    else:
        raise RuntimeError("All verifier models failed: " + " | ".join(errors))
    if errors:
        info["fallback_from"] = errors
    res = data.get("results", data) if isinstance(data, dict) else data
    return {r.get("i"): r for r in res if isinstance(r, dict)}, info, user, content


def check(text, model=None, rerank=True, k=6, claims=None):
    model = model or config.CHAT_MODEL
    t0 = time.time()
    trace = []

    # 1. split
    ts = time.time()
    sentences = claims if claims is not None else split_claims(text)
    trace.append({"step": "split", "label": "Split into claims", "ms": int((time.time() - ts) * 1000),
                  "detail": {"method": "rule-based sentence splitter (no AI cost)" if claims is None else "given claims",
                             "n": len(sentences)}})
    if not sentences:
        return {"claims": [], "trace": trace, "summary": {"n": 0}}

    items = [{"i": i + 1, "text": s, "refs": cited_refs(s)} for i, s in enumerate(sentences)]

    # 2. retrieve (one embedding call for all claims, BM25, RRF, rerank)
    ts = time.time()
    forced = [[r for ref in it["refs"] for r in _equiv(ref)] for it in items]
    hits, rinfo = INDEX.search_many([it["text"] for it in items], k=k, rerank=rerank, forced=forced)
    for it, h in zip(items, hits):
        it["hits"], it["pool"] = h["top"], h["pool"]
    trace.append({"step": "retrieve", "label": "Hybrid retrieval", "ms": int((time.time() - ts) * 1000),
                  "detail": {"embed_model": rinfo["embed"]["model"], "embed_ms": rinfo["embed"]["ms"],
                             "rerank_model": config.RERANK_MODEL if rerank else None,
                             "rerank_ms": max([r.get("ms", 0) for r in rinfo["rerank"]] or [0]),
                             "fusion": "RRF(dense bge-m3 + BM25)", "k": k,
                             "cost": rinfo["embed"]["cost"] + sum(r.get("cost", 0) for r in rinfo["rerank"])}})

    # 3. verify with LLM (batches of 6 in parallel)
    ts = time.time()
    batches = [items[i: i + 6] for i in range(0, len(items), 6)]
    with ThreadPoolExecutor(4) as ex:
        outs = list(ex.map(lambda b: _verify_batch(b, model), batches))
    verdicts, llm_calls = {}, []
    for v, info, prompt, raw in outs:
        verdicts.update(v)
        llm_calls.append({**info, "prompt": prompt, "raw": raw})
    trace.append({"step": "verify", "label": f"LLM verification ({len(batches)} call{'s' if len(batches) > 1 else ''})",
                  "ms": int((time.time() - ts) * 1000),
                  "detail": {"model": model, "calls": llm_calls,
                             "tokens": sum(c["usage"].get("total_tokens", 0) for c in llm_calls),
                             "cost": sum(c["cost"] for c in llm_calls)}})

    # 4. deterministic guards
    ts = time.time()
    results, guard_log = finalize(items, verdicts)
    trace.append({"step": "guard", "label": "Citation & amendment guards", "ms": int((time.time() - ts) * 1000),
                  "detail": {"log": guard_log or ["no overrides"]}})

    total_cost = sum(t["detail"].get("cost", 0) for t in trace)
    return {"claims": results, "trace": trace,
            "summary": summarize(results, t0, total_cost, model, "ask", used={c.get("model") for c in llm_calls})}


def summarize(results, t0, cost, model, mode, used=()):
    real = [r for r in results if r["is_claim"]]
    out = {"n": len(real), "true": sum(r["verdict"] == "TRUE" for r in real),
           "false": sum(r["verdict"] == "FALSE" for r in real), "skipped": len(results) - len(real),
           "ms": int((time.time() - t0) * 1000), "cost": cost, "model": model, "mode": mode}
    gem = sorted(m for m in used if m and str(m).startswith("gemini:"))
    if gem:  # CAIMEX chat was unavailable for at least one call and Gemini answered
        out["fallback"] = gem[0]
        out["model"] = f"{model} → {gem[0]} (fallback)"
    return out


def rule_findings(claim_text, clause):
    """Deterministic checks for one claim against one clause (also exposed to the agent as a tool)."""
    refs = cited_refs(claim_text)
    out = {"cited_refs": refs, "clause_exists": clause in INDEX.by_id if clause else False, "issues": []}
    c = INDEX.by_id.get(clause) if clause else None
    if refs and clause and not any(clause in _equiv(r) for r in refs):
        out["issues"].append(f"MISATTRIBUTED: claim cites {', '.join(refs)} but you propose clause {clause}.")
    if c:
        a = c.get("amendment")
        if a and a.get("in_force"):
            out["amendment"] = f"{a['id']} replaced “{a['old']}” with “{a['new']}” from {a['effective_text']}"
            if re.search(r"(?<![\w.])" + re.escape(a["old"]) + r"(?!\w)", claim_text, re.I) and \
                    not re.search(re.escape(a["new"]), claim_text, re.I):
                out["issues"].append(f"SUPERSEDED: claim uses old value “{a['old']}”; current value is “{a['new']}”.")
        nums_claim = set(re.findall(r"\d+(?:\.\d+)?", re.sub(r"\(?(?:section|clause)s?\s*\d+\.\d+\)?|\bA\d{1,2}\b|\(\d+\.\d+\)", "", claim_text, flags=re.I)))
        nums_clause = set(re.findall(r"\d+(?:\.\d+)?", c["text"]))
        if nums_claim - nums_clause:
            out["issues"].append(f"NUMBERS not in clause: {sorted(nums_claim - nums_clause)} (clause has {sorted(nums_clause)}); "
                                 "check whether the value differs or is written in words.")
        out["clause_text"] = c["text"]
    return out


def finalize(items, verdicts):
    """Turn model verdicts into results, applying the citation / amendment / no-clause guards."""
    guard_log, results = [], []
    for it in items:
        v = dict(verdicts.get(it["i"]) or {})
        is_claim = v.get("is_claim", True)
        verdict = "TRUE" if str(v.get("verdict", "FALSE")).upper().startswith("T") else "FALSE"
        clause = v.get("clause")
        clause = re.sub(r"(?i)^(section|clause)\s*", "", str(clause).strip().lstrip("§")) if clause else None
        if clause and clause not in INDEX.by_id:
            guard_log.append(f"#{it['i']}: model cited unknown clause {clause!r} → cleared")
            clause = None
        etype = v.get("error_type") if verdict == "FALSE" else None
        if verdict == "TRUE" and it["refs"] and clause and not any(clause in _equiv(r) for r in it["refs"]):
            verdict, etype = "FALSE", "misattributed"
            v["explanation"] = (f"The fact is in clause {clause}, but the answer cites "
                                f"{', '.join(it['refs'])}. " + (v.get("explanation") or ""))
            guard_log.append(f"#{it['i']}: cites {it['refs']} but support is {clause} → FALSE (misattributed)")
        if verdict == "TRUE" and clause:
            c = INDEX.by_id.get(clause)
            a = c and c.get("amendment")
            if a and a.get("in_force") and re.search(r"(?<![\w.])" + re.escape(a["old"]) + r"(?!\w)", it["text"], re.I) \
                    and not re.search(re.escape(a["new"]), it["text"], re.I):
                verdict, etype = "FALSE", "superseded"
                v["explanation"] = (f"Uses the old value “{a['old']}”; {a['id']} changed it to “{a['new']}”. "
                                    + (v.get("explanation") or ""))
                guard_log.append(f"#{it['i']}: old value '{a['old']}' superseded by {a['id']} → FALSE")
        if not clause and verdict == "TRUE":
            verdict, etype = "FALSE", "invented"
            guard_log.append(f"#{it['i']}: TRUE without a clause → FALSE")
        cl = INDEX.by_id.get(clause) if clause else None
        results.append({
            "i": it["i"], "text": it["text"], "is_claim": bool(is_claim), "verdict": verdict if is_claim else None,
            "clause": clause, "clause_label": ref_label(clause), "error_type": etype,
            "evidence": v.get("evidence"), "explanation": v.get("explanation"), "cited": it["refs"],
            "clause_text": cl["text"] if cl else None, "clause_policy": cl["policy"] if cl else None,
            "clause_policy_num": cl["policy_num"] if cl else None,
            "original_text": cl["original"] if cl and cl.get("amendment") else None,
            "amendment": cl.get("amendment") if cl else None,
            "hits": it.get("hits", []), "pool": it.get("pool", []),
        })
    return results, guard_log
