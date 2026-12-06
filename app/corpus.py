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


# Amendment entries. Strict form used by the official register, plus a looser one for uploaded documents
# ("A13 - Fees Policy, clause 2.4. With effect from 1 March 2026, the words "USD 40" are replaced by "USD 45".").
AMEND_RE = re.compile(
    r"(?:(?:\*\*)?(A\d+)(?:\*\*)?\s*[—–:-]\s*)?(?:([^\n*]{0,80}?),\s*)?clause\s+(\d+\.\d+)\.?\s*With effect from\s+"
    r"(\d{1,2} [A-Za-z]+ \d{4}),?\s*the words?\s*[“\"'](.+?)[”\"']\s*(?:is|are) replaced by\s*[“\"'](.+?)[”\"']\.?",
    re.I)


def parse_amendments_text(text):
    out = []
    for m in AMEND_RE.finditer(text):
        try:
            eff = _parse_date(m.group(4))
        except (KeyError, ValueError):
            continue
        out.append({
            "id": m.group(1), "policy": (m.group(2) or "").strip(" *—–-"), "clause": m.group(3),
            "effective": eff.isoformat(), "effective_text": m.group(4),
            "old": m.group(5), "new": m.group(6), "raw": re.sub(r"\s+", " ", m.group(0).replace("**", "")).strip(),
        })
    return out


def parse_amendments(path):
    return parse_amendments_text(path.read_text(encoding="utf-8"))


# ---------- uploaded documents ----------
def extract_text(filename, data: bytes):
    """Raw bytes of an uploaded file → plain text (.md/.txt as-is, .pdf via pypdf)."""
    if filename.lower().endswith(".pdf"):
        import io

        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(data))
        return "\n\n".join((p.extract_text() or "") for p in reader.pages)
    for enc in ("utf-8", "utf-16", "latin-1"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", "replace")


def guess_title(text, filename):
    h = re.search(r"^#\s+(.+)$", text, re.M)
    first = next((ln.strip() for ln in text.splitlines() if ln.strip()), "")
    stem = re.sub(r"^\d+_[A-Z0-9]+_", "", filename.rsplit(".", 1)[0]).replace("_", " ").replace("-", " ").strip()
    title = (h.group(1) if h else (first if 3 < len(first) < 90 else stem)).replace("Mopane University — ", "")
    return re.sub(r"[*#]", "", title).strip() or stem or "Uploaded document"


def _code_for(title, taken):
    words = [w for w in re.findall(r"[A-Za-z]+", title) if w.lower() not in
             {"mopane", "university", "policy", "the", "of", "and", "on", "for", "a", "an", "2026"}]
    cands = []
    if words:
        cands.append(words[0][:3].upper())
        cands.append("".join(w[0] for w in words[:4]).upper())
    for c in cands:
        if len(c) >= 2 and c not in taken:
            return c
    return f"U{len(taken) + 1}"


def _chunks(paras, limit=170):
    """Paragraphs → clause-sized passages of about one or two sentences, never crossing a paragraph break
    (short fragments such as list items are merged with their neighbours)."""
    out = []
    for p in paras:
        sents = [x.strip() for x in re.split(r"(?<=[.!?;])\s+(?=[A-Z0-9“\"(•-])", p) if x.strip()]
        buf = ""
        for x in sents:
            if buf and len(buf) + len(x) > limit and len(buf) >= 60:
                out.append(buf)
                buf = ""
            buf = (buf + " " + x).strip()
        if buf:
            if out and len(buf) < 40 and len(out[-1]) + len(buf) <= limit + 80:
                out[-1] += " " + buf
            else:
                out.append(buf)
    return out


def parse_upload(path, num, taken_codes):
    """An uploaded document (saved as text) → a policy with clauses numbered <num>.<n>.

    Numbered statements ("**3.2** ...", "3.2 ...") keep their own number in the heading; everything else is split
    into paragraphs. Amendment entries in the document are returned separately and applied like the register."""
    text = path.read_text(encoding="utf-8")
    meta_line = ""
    title = guess_title(text, path.name)
    code = path.name.split("_")[1] if re.match(r"^\d+_[A-Z0-9]+_", path.name) else _code_for(title, taken_codes)
    amendments = parse_amendments_text(text)
    body = AMEND_RE.sub("", text) if amendments else text
    # drop the title line itself (PDFs have no "# " heading, so it would end up inside the first clause)
    first = next((ln for ln in body.splitlines() if ln.strip()), "")
    if re.sub(r"[*#]", "", first).replace("Mopane University — ", "").strip() == title:
        body = body.replace(first, "", 1)

    clauses, heading = [], "Text"
    numbered = list(re.finditer(r"^\s*(?:\*\*)?(\d+(?:\.\d+)+)(?:\*\*)?[.)]?\s+(.{12,})$", body, re.M))
    if len(numbered) >= 3:
        for k, m in enumerate(numbered, 1):
            t = re.sub(r"\*\*(.+?)\*\*", r"\1", m.group(2)).strip()
            clauses.append({"id": f"{num}.{k}", "heading": f"Clause {m.group(1)} in the document", "text": t})
    else:
        paras = []
        for block in re.split(r"\n\s*\n", body):
            b = block.strip()
            if not b:
                continue
            hm = re.match(r"^#{1,6}\s+(.+)$", b)
            if hm and "\n" not in b:
                heading = hm.group(1).strip()
                continue
            b = re.sub(r"^#{1,6}\s+", "", b, flags=re.M)
            b = re.sub(r"\*\*(.+?)\*\*", r"\1", b)
            b = re.sub(r"\s*\n\s*", " ", b)
            if b == title or len(b) < 15:
                continue
            paras.append((heading, b))
        groups = {}
        order = []
        for hd, b in paras:
            if hd not in groups:
                groups[hd] = []
                order.append(hd)
            groups[hd].append(b)
        k = 0
        for hd in order:
            for ch in _chunks(groups[hd]):
                k += 1
                clauses.append({"id": f"{num}.{k}", "heading": hd, "text": ch})
    for c in clauses:
        c.update(policy_num=num, policy_code=code, policy=title, original=c["text"], amendment=None, uploaded=True)
    pol = {"num": num, "code": code, "title": title, "meta": meta_line, "clauses": clauses,
           "uploaded": True, "file": path.name}
    return pol, amendments


def uploaded_files():
    if not config.UPLOAD_DIR.exists():
        return []
    return sorted(config.UPLOAD_DIR.glob("[0-9]*_*.md"), key=lambda p: int(p.name.split("_")[0]))


def _replace_words(text, old, new):
    # whole-token replacement so "12" doesn't hit "120"
    pat = re.compile(r"(?<![\w.])" + re.escape(old) + r"(?![\w])")
    return pat.sub(new, text, count=1)


def load_corpus():
    policies = [parse_policy(p) for p in sorted(config.POLICY_DIR.glob("[0-9][0-9]_*.md")) if not p.name.startswith("99")]
    amendments = parse_amendments(config.POLICY_DIR / "99_amendments_register_2026.md")
    for a in amendments:
        a["source"] = "Amendments Register 2026"
    # Documents uploaded from the UI: new policies, and/or new amendments to existing clauses
    taken = {p["code"] for p in policies}
    for path in uploaded_files():
        pol, extra = parse_upload(path, int(path.name.split("_")[0]), taken)
        taken.add(pol["code"])
        policies.append(pol)  # listed even if it only carries amendments
        used = {a["id"] for a in amendments}
        n = max([int(a["id"][1:]) for a in amendments if a["id"]] + [0])
        for a in extra:
            if not a["id"] or a["id"] in used:
                n += 1
                a["id"] = f"A{n}"
            used.add(a["id"])
            a["source"] = pol["title"]
            a["raw"] = re.sub(r"^(?:A\d+)?\s*[—–-]?\s*", f"{a['id']} — ", a["raw"])
            amendments.append(a)
        pol["n_amendments"] = len(extra)
    amendments.sort(key=lambda a: (a["clause"], a["effective"]))
    today = as_of()
    by_id = {c["id"]: c for p in policies for c in p["clauses"]}
    for a in amendments:
        c = by_id.get(a["clause"])
        a["in_force"] = date.fromisoformat(a["effective"]) <= today
        if not c:
            continue
        if a["in_force"]:
            c["text"] = _replace_words(c["text"], a["old"], a["new"])
        if a["in_force"] or not (c.get("amendment") or {}).get("in_force"):
            c["amendment"] = a
    clauses = []
    for p in policies:
        clauses += p["clauses"]
    amendments.sort(key=lambda a: int(a["id"][1:]))
    # The register entries are clauses too, so "A2" can be cited / retrieved
    for a in amendments:
        clauses.append({
            "id": a["id"], "heading": "Amendments Register", "text": a["raw"], "original": a["raw"],
            "policy_num": 99, "policy_code": "AMD", "policy": "Amendments Register 2026", "amendment": None,
            "uploaded": a.get("source") != "Amendments Register 2026",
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
