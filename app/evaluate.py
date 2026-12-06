"""Score the checker on practice_items.jsonl / practice_labels.csv."""
import csv
import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor

from . import agent, config, checker
from .index import INDEX


def load_practice():
    items = [json.loads(l) for l in open(config.DATA_DIR / "practice_items.jsonl", encoding="utf-8")]
    labels = {r["claim_id"]: r for r in csv.DictReader(open(config.DATA_DIR / "practice_labels.csv", encoding="utf-8"))}
    return items, labels


def run(model=None, rerank=True, limit=None, workers=5, mode="ask"):
    items, labels = load_practice()
    items = items[:limit] if limit else items
    t0 = time.time()

    def one(it):
        claims = [c["text"] for c in it["claims"]]
        if mode == "agent":
            r = agent.AgentRun(it["answer"], model=model, allow_questions=False, claims=claims).run()
            if r is None:  # one retry on a failed run
                r = agent.AgentRun(it["answer"], model=model, allow_questions=False, claims=claims).run()
        else:
            r = checker.check(it["answer"], model=model, rerank=rerank, claims=claims)
        return it, r

    with ThreadPoolExecutor(workers) as ex:
        outs = list(ex.map(one, items))
    rows, correct, ref_ok, cost = [], 0, 0, 0.0
    for it, r in outs:
        cost += r["summary"]["cost"]
        for c, res in zip(it["claims"], r["claims"]):
            lab = labels[c["claim_id"]]
            gold = "TRUE" if lab["label"] == "supported" else "FALSE"
            pred = res["verdict"] or "FALSE"
            ok = gold == pred
            refs = [x for x in lab["acceptable_refs"].split(";") if x]
            rok = ok and (gold == "FALSE" or res["clause"] in refs)
            correct += ok
            ref_ok += rok
            rows.append({"claim_id": c["claim_id"], "text": c["text"], "gold": gold, "pred": pred, "ok": ok,
                         "ref_ok": rok, "gold_refs": refs, "pred_clause": res["clause"],
                         "error_type": lab["error_type"], "pred_error": res["error_type"],
                         "explanation": res["explanation"]})
    n = len(rows)
    by_type = {}
    for r in rows:
        t = r["error_type"] or "supported"
        b = by_type.setdefault(t, [0, 0])
        b[0] += r["ok"]
        b[1] += 1
    return {"n": n, "accuracy": correct / n, "accuracy_with_ref": ref_ok / n, "by_type": by_type,
            "seconds": round(time.time() - t0, 1), "cost": cost, "model": model or config.CHAT_MODEL, "mode": mode,
            "rows": rows}


if __name__ == "__main__":
    INDEX.load() or INDEX.build()
    model = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] != "-" else None
    mode = sys.argv[2] if len(sys.argv) > 2 else "ask"
    res = run(model=model, mode=mode)
    for r in res["rows"]:
        if not r["ok"] or not r["ref_ok"]:
            print(("WRONG " if not r["ok"] else "REF   "), r["claim_id"], r["gold"], r["pred"], r["error_type"],
                  r["gold_refs"], r["pred_clause"], "|", r["text"], "|", r["explanation"])
    print(json.dumps({k: v for k, v in res.items() if k != "rows"}, indent=1))
