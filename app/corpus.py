"""Parse the policy markdown into clauses and apply the Amendments Register."""
import re
from datetime import date, datetime

from . import config

MONTHS = {m: i for i, m in enumerate(
    ["january", "february", "march", "april", "may", "june", "july", "august",
     "september", "october", "november", "december"], 1)}


def _parse_date(s):
    d, m, y = s.split()
    return date(int(y), MONTHS[m.lower()], int(d))


def as_of():
    if config.AS_OF:
        return datetime.strptime(config.AS_OF, "%Y-%m-%d").date()
    return date.today()


def parse_policy(path):
    text = path.read_text(encoding="utf-8")
    title = re.search(r"^# (.+)$", text, re.M).group(1).replace("Mopane University — ", "").strip()
    pnum = int(path.name.split("_")[0])
    code = path.name.split("_")[1]
    meta = re.search(r"^Policy number:.*$", text, re.M)
    clauses = []

    # Numbered sections with headings: "## 2.1 Purpose" followed by body until next heading/clause
    for m in re.finditer(r"^## (\d+\.\d+) (.+?)\n(.*?)(?=^## |^\*\*\d+\.\d+\*\*|\Z)", text, re.M | re.S):
        cid, heading, body = m.group(1), m.group(2).strip(), m.group(3).strip()
        body = re.sub(r"\*\*(.+?)\*\*", r"\1", body)
        body = re.sub(r"\n+", " ", body)
        clauses.append({"id": cid, "heading": heading, "text": f"{heading}: {body}"})

    # Bold policy statements: "**2.4** At least 50% ..."
    for m in re.finditer(r"^\*\*(\d+\.\d+)\*\* (.+)$", text, re.M):
        clauses.append({"id": m.group(1), "heading": "Policy statement", "text": m.group(2).strip()})

    for c in clauses:
        c.update(policy_num=pnum, policy_code=code, policy=title, original=c["text"], amendment=None)
    clauses.sort(key=lambda c: tuple(int(x) for x in c["id"].split(".")))
    return {"num": pnum, "code": code, "title": title, "meta": meta.group(0) if meta else "", "clauses": clauses}


def parse_amendments(path):
    text = path.read_text(encoding="utf-8")
    out = []
    pat = re.compile(
        r"\*\*(A\d+)\*\* — (.+?), clause (\d+\.\d+)\. With effect from (\d+ \w+ \d{4}), the words “(.+?)” are replaced by “(.+?)”\.")
    for m in pat.finditer(text):
        out.append({
            "id": m.group(1), "policy": m.group(2), "clause": m.group(3),
            "effective": _parse_date(m.group(4)).isoformat(), "effective_text": m.group(4),
            "old": m.group(5), "new": m.group(6), "raw": m.group(0).replace("**", ""),
        })
    return out


def _replace_words(text, old, new):
    # whole-token replacement so "12" doesn't hit "120"
    pat = re.compile(r"(?<![\w.])" + re.escape(old) + r"(?![\w])")
    return pat.sub(new, text, count=1)


def load_corpus():
    policies = [parse_policy(p) for p in sorted(config.POLICY_DIR.glob("[0-9][0-9]_*.md")) if not p.name.startswith("99")]
    amendments = parse_amendments(config.POLICY_DIR / "99_amendments_register_2026.md")
    today = as_of()
    by_id = {c["id"]: c for p in policies for c in p["clauses"]}
    for a in amendments:
        c = by_id.get(a["clause"])
        a["in_force"] = date.fromisoformat(a["effective"]) <= today
        if not c:
            continue
        if a["in_force"]:
            c["text"] = _replace_words(c["text"], a["old"], a["new"])
        c["amendment"] = a
    clauses = []
    for p in policies:
        clauses += p["clauses"]
    # The register entries are clauses too, so "A2" can be cited / retrieved
    for a in amendments:
        clauses.append({
            "id": a["id"], "heading": "Amendments Register", "text": a["raw"], "original": a["raw"],
            "policy_num": 99, "policy_code": "AMD", "policy": "Amendments Register 2026", "amendment": None,
        })
    return {"policies": policies, "amendments": amendments, "clauses": clauses, "as_of": today.isoformat()}


def clause_display(c):
    """Text shown to the verifier: effective wording plus the amendment trail."""
    s = f"[{c['id']}] ({c['policy']}) {c['text']}"
    a = c.get("amendment")
    if a and a.get("in_force"):
        s += (f"  <<AMENDED by {a['id']} from {a['effective_text']}: \"{a['old']}\" replaced by \"{a['new']}\". "
              f"The old value \"{a['old']}\" is NO LONGER valid.>>")
    elif a:
        s += f"  <<Pending amendment {a['id']} from {a['effective_text']}: \"{a['old']}\" will become \"{a['new']}\".>>"
    return s


def embed_text(c):
    s = f"{c['policy']} — clause {c['id']} {c.get('heading', '')}: {c['text']}"
    if c.get("amendment"):
        s += f" (previously: {c['original']})"
    return s
