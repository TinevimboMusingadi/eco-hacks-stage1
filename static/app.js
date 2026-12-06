const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const api = async (path, opts = {}) => {
  const r = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
  return r.json();
};
const money = (x) => "$" + (x || 0).toFixed(x < 0.01 ? 5 : 3);
const ms = (x) => (x >= 1000 ? (x / 1000).toFixed(2) + "s" : x + "ms");

let STATE = { clauses: [], amendments: [], policies: [], byId: {} };

// ---------- tabs ----------
document.querySelectorAll(".tabs button").forEach((b) =>
  b.addEventListener("click", () => showTab(b.dataset.tab))
);
function showTab(t) {
  document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("active", x.dataset.tab === t));
  document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x.id === "tab-" + t));
  if (t === "index") drawMap();
  if (t === "history") loadHistory();
}

// ---------- boot ----------
const EXAMPLES = [
  "Registration is only confirmed once 50% of the semester's tuition has been paid.",
  "Payment plans allow at most three instalments (Section 2.5).",
  "CCTV recordings are kept for 14 days unless needed for an investigation (Section 10.8).",
  "Students may be represented by a lawyer at an appeal hearing.",
  "Passwords must be at least 14 characters long.",
];

async function boot() {
  try {
    const s = await api("/api/status");
    $("#status").innerHTML = `<span class="dot"></span><b>${s.n_clauses}</b> clauses · <b>${s.policies.length}</b> policies · ${s.meta.n_amendments} amendments<br>${s.embed_model} · ${s.rerank_model} · as of ${s.meta.as_of}${s.gemini_fallback ? `<br>fallback: CAIMEX models → ${esc(s.gemini_model)} (Gemini, only if CAIMEX is down)` : ""}`;
    $("#model").innerHTML = s.models.map((m) => `<option ${m === s.chat_model ? "selected" : ""}>${m}</option>`).join("");
    $("#emb-model").textContent = s.embed_model;
  } catch (e) {
    $("#status").textContent = "server error: " + e.message;
  }
  $("#chips").innerHTML = EXAMPLES.map((e, i) => `<button class="chip" data-i="${i}">${esc(e.slice(0, 34))}…</button>`).join("");
  $("#chips").addEventListener("click", (ev) => {
    const b = ev.target.closest(".chip");
    if (b) { $("#answer").value = EXAMPLES[b.dataset.i]; runCheck(); }
  });
  const practice = await api("/api/practice");
  $("#sample").innerHTML += practice.map((p, i) => `<option value="${i}">${p.item_id} · ${esc(p.question.slice(0, 60))}</option>`).join("");
  $("#sample").addEventListener("change", (e) => { if (e.target.value !== "") $("#answer").value = practice[e.target.value].answer; });
  const c = await api("/api/clauses");
  STATE = { ...c, byId: Object.fromEntries(c.clauses.map((x) => [x.id, x])) };
  renderIndex();
}

// ---------- check ----------
$("#run").addEventListener("click", runCheck);
$("#answer").addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") runCheck(); });

let MODE = "ask";
document.querySelectorAll("#mode button").forEach((b) => b.addEventListener("click", () => {
  MODE = b.dataset.mode;
  document.querySelectorAll("#mode button").forEach((x) => x.classList.toggle("on", x === b));
  document.querySelectorAll(".agent-only").forEach((x) => x.classList.toggle("hidden", MODE !== "agent"));
  $("#run").firstChild.textContent = MODE === "agent" ? "Deep check " : "Fast check ";
}));

async function runCheck() {
  const text = $("#answer").value.trim();
  if (!text) return;
  if (MODE === "agent") return runAgent(text);
  $("#agent-panel").classList.add("hidden");
  $("#run").disabled = true;
  $("#result").classList.add("hidden");
  $("#loading").classList.remove("hidden");
  const msgs = ["Splitting into claims…", "Embedding claims with bge-m3…", "Fusing dense + BM25 hits…", "Reranking candidates…", "Verifying against effective clauses…", "Applying citation & amendment guards…"];
  let k = 0;
  $("#loading-text").textContent = msgs[0];
  const timer = setInterval(() => { k = Math.min(k + 1, msgs.length - 1); $("#loading-text").textContent = msgs[k]; }, 900);
  try {
    const res = await api("/api/check", { method: "POST", body: JSON.stringify({ text, model: $("#model").value, rerank: $("#rerank").checked }) });
    renderResult(res);
  } catch (e) {
    $("#result").classList.remove("hidden");
    $("#claims").innerHTML = `<div class="card">Error: ${esc(e.message)}</div>`;
    $("#summary").innerHTML = $("#annotated").innerHTML = $("#pipeline").innerHTML = "";
  } finally {
    clearInterval(timer);
    $("#run").disabled = false;
    $("#loading").classList.add("hidden");
  }
}

function renderResult(res) {
  const s = res.summary;
  $("#result").classList.remove("hidden");
  $("#summary").innerHTML = [
    [s.n, "claims"], [s.true, "true"], [s.false, "false"], [ms(s.ms), "end-to-end"], [money(s.cost), "CAIMEX cost"],
  ].map(([n, l]) => `<div><div class="n">${n}</div><div class="l">${l}</div></div>`).join("");

  $("#annotated").innerHTML = res.claims.map((c) => {
    const cls = !c.is_claim ? "N" : c.verdict === "TRUE" ? "T" : "F";
    return `<span class="s ${cls}" data-i="${c.i}">${esc(c.text)}${c.is_claim ? `<sup>${c.i}</sup>` : ""}</span> `;
  }).join("");
  $("#annotated").onclick = (e) => {
    const s = e.target.closest(".s");
    if (s) document.getElementById("claim-" + s.dataset.i)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const maxMs = Math.max(...res.trace.map((t) => t.ms), 1);
  $("#pipeline").innerHTML = res.trace.map((t, i) => {
    let d = "";
    if (t.step === "split") d = `${t.detail.n} sentences · ${t.detail.method.split(" (")[0]}`;
    if (t.step === "retrieve") d = `${t.detail.embed_model} ${t.detail.embed_ms}ms · ${t.detail.rerank_model || "no rerank"} ${t.detail.rerank_ms}ms`;
    if (t.step === "verify") d = `${t.detail.model} · ${t.detail.tokens} tok · ${money(t.detail.cost)}`;
    if (t.step === "guard") d = t.detail.log.length + " note(s)";
    if (t.step === "agent") d = `${t.detail.model} · ${t.detail.tokens} tok · ${money(t.detail.cost)} · ${t.detail.questions.length} question(s)`;
    return `<div class="step" data-i="${i}"><div class="t">${i + 1} · ${esc(t.label)}</div><div class="ms">${ms(t.ms)}</div><div class="sbar"><i style="width:${(100 * t.ms) / maxMs}%"></i></div><div class="d">${esc(d)}</div></div>`;
  }).join("");
  $("#pipeline").onclick = (e) => { const st = e.target.closest(".step"); if (st) openTrace(res.trace[st.dataset.i]); };

  $("#claims").innerHTML = res.claims.map(renderClaim).join("");
}

function renderClaim(c) {
  if (!c.is_claim) {
    return `<div class="claim" id="claim-${c.i}"><div><div class="verdict N">NOT A CLAIM</div></div><div><div class="text muted">${esc(c.text)}</div><div class="explain">${esc(c.explanation || "")}</div></div></div>`;
  }
  const T = c.verdict === "TRUE";
  let diff = "";
  if (c.amendment && c.amendment.in_force) {
    const a = c.amendment;
    diff = `<div class="diff">${a.id} · from ${esc(a.effective_text)}: <del>${esc(a.old)}</del> → <ins>${esc(a.new)}</ins></div>`;
  }
  const hits = c.hits.map((h) => `<tr class="${h.id === c.clause ? "hl" : ""}"><td class="mono"><a href="#" data-clause="${h.id}">${h.id}</a>${h.forced ? " ⚑" : ""}</td><td>${esc(h.text.slice(0, 110))}${h.text.length > 110 ? "…" : ""}</td><td class="mono">${h.dense.toFixed(3)}</td><td class="mono">${h.bm25.toFixed(2)}</td><td class="mono">${h.rerank != null ? `<span class="sbar2" style="width:${Math.max(2, h.rerank * 60)}px"></span>${h.rerank.toFixed(3)}` : "–"}</td></tr>`).join("");
  return `<div class="claim ${T ? "T" : "F"}" id="claim-${c.i}">
    <div><div class="verdict ${T ? "T" : "F"}">${T ? "✓ TRUE" : "✕ FALSE"}</div><div class="num">claim ${c.i}</div></div>
    <div>
      <div class="text">${esc(c.text)}</div>
      <div>${c.clause ? `<button class="clause-ref" data-clause="${esc(c.clause)}" title="Open in the policy document">Clause ${esc(c.clause_label)} ↗</button>` : `<span class="clause-ref">No clause supports this</span>`}${!T && c.error_type ? `<span class="etype">${esc(c.error_type.replace("_", " "))}</span>` : ""}${c.cited.length ? `<span class="etype">cites ${esc(c.cited.join(", "))}</span>` : ""}</div>
      ${c.clause_text ? `<div class="evidence"><div class="pol">${esc(c.clause_policy)} · clause ${esc(c.clause)} · <a href="#" data-clause="${esc(c.clause)}">open document</a></div>${esc(c.clause_text)}${diff}</div>` : ""}
      <div class="explain">${esc(c.explanation || "")}</div>
      <details><summary>Behind the scenes · ${c.hits.length ? "retrieval for this claim" : "how this was decided"}</summary>
        ${c.hits.length ? `<table><tr><th>clause</th><th>text</th><th>dense</th><th>bm25</th><th>rerank</th></tr>${hits}</table>
        <div class="muted small" style="margin-top:6px">⚑ = forced in because the answer cited it. Highlighted row = clause the verdict rests on. ${c.pool.length} candidates pooled, top ${c.hits.length} sent to the verifier.</div>` : `<div class="muted small">Agent mode: this claim was researched by the agent's own tool calls — see the transcript above.</div>`}
      </details>
    </div></div>`;
}

function openTrace(t) {
  let body = `<h3>${esc(t.label)} · ${ms(t.ms)}</h3>`;
  if (t.step === "verify") {
    body += t.detail.calls.map((c, i) => `
      <div class="kv"><div>model</div><div>${esc(c.model)}</div><div>latency</div><div>${ms(c.ms)}</div><div>tokens</div><div>${c.usage.prompt_tokens} in / ${c.usage.completion_tokens} out</div><div>cost</div><div>${money(c.cost)}</div>${c.fallback_from ? `<div>fallback</div><div>${esc(c.fallback_from.join(" | "))}</div>` : ""}</div>
      <h3>Prompt sent (call ${i + 1})</h3><pre>${esc(c.prompt)}</pre>
      ${c.reasoning ? `<h3>Model reasoning</h3><pre>${esc(c.reasoning)}</pre>` : ""}
      <h3>Raw response</h3><pre>${esc(c.raw)}</pre>`).join("");
  } else {
    body += `<pre>${esc(JSON.stringify(t.detail, null, 2))}</pre>`;
  }
  openDrawer(body);
}
function openDrawer(html) { $("#drawer-inner").innerHTML = `<div class="row between"><span></span><button class="ghost" onclick="closeDrawer()">Close ✕</button></div>` + html; $("#drawer").classList.remove("hidden"); }
function closeDrawer() { $("#drawer").classList.add("hidden"); }
$("#drawer").addEventListener("click", (e) => { if (e.target.id === "drawer") closeDrawer(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeDrawer(); });

// ---------- index ----------
let policyFilter = null;
function renderIndex() {
  const m = STATE.meta || {};
  $("#index-meta").innerHTML = [
    ["store", "SQLite · data/store.db"], ["clauses", m.n_clauses], ["embedding", `${m.embed_model} · ${m.dim}-d`],
    ["amendments", `${m.n_amendments} applied (as of ${m.as_of})`], ["build", `${ms(m.embed_ms || 0)} · ${money(m.embed_cost)}`],
    ["built", m.built_at ? new Date(m.built_at * 1000).toLocaleString() : "–"], ["retrieval", "dense + BM25 → RRF → rerank"],
  ].map(([k, v]) => `<div>${k}</div><div>${esc(v)}</div>`).join("");
  $("#amendments").innerHTML = STATE.amendments.map((a) => `<div class="amd"><b>${a.id}</b><span class="mono">${a.clause}</span><span><del class="muted">${esc(a.old)}</del> → <b>${esc(a.new)}</b> <span class="muted">· ${esc(a.effective_text)}${a.in_force ? "" : " (pending)"}</span></span></div>`).join("");
  $("#policy-pills").innerHTML = `<button class="pill on" data-p="">All</button>` + STATE.policies.filter((p) => p.n_clauses).map((p) => `<button class="pill" data-p="${p.num}">${p.num} · ${esc(p.code)}</button>`).join("") + `<button class="pill" data-p="99">AMD</button>`;
  $("#policy-pills").onclick = (e) => {
    const b = e.target.closest(".pill"); if (!b) return;
    policyFilter = b.dataset.p ? +b.dataset.p : null;
    document.querySelectorAll("#policy-pills .pill").forEach((x) => x.classList.toggle("on", x === b));
    renderClauses();
  };
  renderClauses();
  renderDocs();
}
$("#clause-filter").addEventListener("input", renderClauses);
function renderClauses() {
  const f = $("#clause-filter").value.toLowerCase();
  const list = STATE.clauses.filter((c) => (policyFilter == null || c.policy_num === policyFilter) && (!f || (c.id + " " + c.text + " " + c.policy).toLowerCase().includes(f)));
  $("#clause-list").innerHTML = list.map((c) => `<div class="clause-row"><div class="id"><a href="#" data-clause="${c.id}">${c.id}</a></div><div><div class="pol">${esc(c.policy)} · ${esc(c.heading)}${c.amendment ? `<span class="badge-amd">${c.amendment.id}</span>` : ""}</div>${esc(c.text)}${c.amendment ? `<div class="diff">was: ${esc(c.original)}</div>` : ""}</div></div>`).join("") || `<div class="muted">No clauses match.</div>`;
}
async function refreshIndex() {
  const c = await api("/api/clauses");
  STATE = { ...c, byId: Object.fromEntries(c.clauses.map((x) => [x.id, x])) };
  MAP = null; renderIndex(); drawMap(); refreshStatus();
}
async function refreshStatus() {
  try {
    const s = await api("/api/status");
    $("#status").innerHTML = `<span class="dot"></span><b>${s.n_clauses}</b> clauses · <b>${s.policies.length}</b> policies · ${s.meta.n_amendments} amendments<br>${s.embed_model} · ${s.rerank_model} · as of ${s.meta.as_of}${s.gemini_fallback ? `<br>fallback: CAIMEX models → ${esc(s.gemini_model)} (Gemini, only if CAIMEX is down)` : ""}`;
  } catch (e) { /* keep old status */ }
}
const buildNote = (m) => `${m.mode === "full" ? "full rebuild" : "quick index"}: ${m.n_embedded} embedded, ${m.n_reused} reused · ${ms(m.build_ms || 0)} · ${money(m.embed_cost)}`;
for (const [id, full, label] of [["#reindex", false, "Quick re-index"], ["#reindex-full", true, "Full rebuild"]]) {
  $(id).addEventListener("click", async (e) => {
    e.target.disabled = true; e.target.textContent = full ? "Rebuilding…" : "Indexing…";
    try { const m = await api("/api/reindex?full=" + full, { method: "POST" }); await refreshIndex(); $("#upload-log").innerHTML = `<div class="up-msg">${esc(buildNote(m))}</div>`; }
    catch (err) { $("#upload-log").innerHTML = `<div class="up-msg err">${esc(err.message)}</div>`; }
    finally { e.target.disabled = false; e.target.textContent = label; }
  });
}

// ---------- documents (upload) ----------
function renderDocs() {
  const docs = STATE.policies || [];
  const up = docs.filter((p) => p.uploaded);
  $("#docs-meta").textContent = `${docs.length} documents · ${up.length} uploaded · ${STATE.amendments.length} amendments`;
  $("#docs-list").innerHTML = docs.map((p) => `<div class="doc-row">
      <span class="mono">${p.num}</span><span class="mono">${esc(p.code)}</span>
      <span>${p.n_clauses ? `<a href="#" data-clause="${p.num}.1">${esc(p.title)}</a>` : esc(p.title)}</span>
      <span class="tag ${p.uploaded ? "new" : ""}">${p.uploaded ? "uploaded" : "built in"} · ${p.n_clauses} clauses${p.n_amendments ? ` · ${p.n_amendments} amend.` : ""}</span>
      <span>${p.uploaded ? `<button class="ghost small-btn" data-del="${p.num}" title="Remove this document and re-index">Remove</button>` : ""}</span>
    </div>`).join("") + `<div class="doc-row"><span class="mono">99</span><span class="mono">AMD</span><span><a href="#" data-clause="A1">Amendments Register 2026</a></span><span class="tag">register · ${STATE.amendments.length} entries</span><span></span></div>`;
}
$("#docs-list").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-del]"); if (!b) return;
  if (!confirm("Remove this uploaded document from the index?")) return;
  b.disabled = true; b.textContent = "Removing…";
  try { const r = await api("/api/documents/" + b.dataset.del, { method: "DELETE" }); await refreshIndex(); $("#upload-log").innerHTML = `<div class="up-msg">Removed document ${r.removed} · ${esc(buildNote(r.meta))}</div>`; }
  catch (err) { $("#upload-log").innerHTML = `<div class="up-msg err">${esc(err.message)}</div>`; b.disabled = false; b.textContent = "Remove"; }
});
const toB64 = (file) => new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] || ""); r.onerror = bad; r.readAsDataURL(file); });
async function uploadFiles(files) {
  for (const f of files) {
    const id = "up" + Math.random().toString(36).slice(2);
    $("#upload-log").insertAdjacentHTML("afterbegin", `<div class="up-msg" id="${id}">Uploading <b>${esc(f.name)}</b> · extracting text, splitting clauses, embedding…</div>`);
    try {
      const r = await api("/api/documents", { method: "POST", body: JSON.stringify({ filename: f.name, content_b64: await toB64(f) }) });
      const d = r.document, am = r.amendments || [];
      $("#" + id).innerHTML = `<b>${esc(f.name)}</b> → policy <b>${d.num} · ${esc(d.code)}</b> “${esc(d.title)}”: ${d.n_clauses} clauses` +
        (am.length ? `, ${am.length} amendment(s)` : "") + ` · ${esc(buildNote(r.meta))}` +
        (am.length ? `<ul>${am.map((a) => `<li><b>${a.id}</b> clause <a href="#" data-clause="${a.clause}">${a.clause}</a>: “${esc(a.old)}” → “${esc(a.new)}” from ${esc(a.effective_text)}${a.in_force ? "" : " (pending)"}${(r.unmatched || []).includes(a.id) ? " · <i>no such clause</i>" : ""}</li>`).join("")}</ul>` : "") +
        (r.clauses && r.clauses.length ? `<div class="muted small">First clauses: ${r.clauses.slice(0, 3).map((c) => `<a href="#" data-clause="${c.id}">${c.id}</a>`).join(", ")}${r.clauses.length > 3 ? "…" : ""}</div>` : "");
      await refreshIndex();
    } catch (err) {
      $("#" + id).classList.add("err");
      $("#" + id).innerHTML = `<b>${esc(f.name)}</b>: ${esc(err.message)}`;
    }
  }
}
$("#upload").addEventListener("change", (e) => { uploadFiles([...e.target.files]); e.target.value = ""; });
const dz = $("#dropzone");
["dragenter", "dragover"].forEach((t) => dz.addEventListener(t, (e) => { e.preventDefault(); dz.classList.add("over"); }));
["dragleave", "drop"].forEach((t) => dz.addEventListener(t, (e) => { e.preventDefault(); dz.classList.remove("over"); }));
dz.addEventListener("drop", (e) => uploadFiles([...e.dataTransfer.files]));

let MAP = null;
async function drawMap() {
  if (!MAP) MAP = await api("/api/projection");
  const cv = $("#map"), ctx = cv.getContext("2d");
  const W = cv.width, H = cv.height, pad = 30;
  const xs = MAP.points.map((p) => p.x), ys = MAP.points.map((p) => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const sx = (x) => pad + ((x - x0) / (x1 - x0)) * (W - 2 * pad), sy = (y) => H - pad - ((y - y0) / (y1 - y0)) * (H - 2 * pad);
  ctx.clearRect(0, 0, W, H);
  const css = getComputedStyle(document.documentElement), ink = css.getPropertyValue("--white").trim(), light = document.documentElement.dataset.theme === "light";
  ctx.strokeStyle = light ? "#e6e6ea" : "#1a1a1d";
  for (let i = 0; i <= 10; i++) { ctx.beginPath(); ctx.moveTo((i * W) / 10, 0); ctx.lineTo((i * W) / 10, H); ctx.stroke(); ctx.beginPath(); ctx.moveTo(0, (i * H) / 10); ctx.lineTo(W, (i * H) / 10); ctx.stroke(); }
  const shade = (n) => { let v = n === 99 ? 255 : 90 + ((n * 37) % 150); if (light) v = 230 - v * 0.85; return `rgb(${v},${v},${v + 4})`; };
  // policy centroids labels
  const groups = {};
  MAP.points.forEach((p) => { (groups[p.policy_num] ||= []).push(p); });
  MAP.points.forEach((p) => {
    p.px = sx(p.x); p.py = sy(p.y);
    ctx.beginPath(); ctx.arc(p.px, p.py, p.policy_num === 99 ? 3 : 4, 0, 7); ctx.fillStyle = shade(p.policy_num); ctx.fill();
    if (p.amended) { ctx.beginPath(); ctx.arc(p.px, p.py, 8, 0, 7); ctx.strokeStyle = ink; ctx.lineWidth = 1.2; ctx.stroke(); }
  });
  ctx.font = "10px ui-monospace, monospace"; ctx.fillStyle = light ? "#55585f" : "#8a8d94";
  Object.entries(groups).forEach(([n, ps]) => {
    const cx = ps.reduce((a, p) => a + p.px, 0) / ps.length, cy = ps.reduce((a, p) => a + p.py, 0) / ps.length;
    const pol = STATE.policies.find((x) => x.num === +n);
    ctx.fillText(pol ? pol.code : "AMD", cx + 6, cy - 6);
  });
  $("#map-meta").textContent = `PCA · ${(100 * (MAP.explained_variance[0] + MAP.explained_variance[1])).toFixed(1)}% variance`;
  const near = (e) => {
    const r = cv.getBoundingClientRect(), mx = ((e.clientX - r.left) * W) / r.width, my = ((e.clientY - r.top) * H) / r.height;
    let best = null, bd = 120;
    MAP.points.forEach((p) => { const d = (p.px - mx) ** 2 + (p.py - my) ** 2; if (d < bd) { bd = d; best = p; } });
    return best;
  };
  cv.onmousemove = (e) => {
    const p = near(e), tip = $("#tip");
    if (!p) return tip.classList.add("hidden");
    const c = STATE.byId[p.id];
    tip.innerHTML = `<b class="mono">${p.id}</b> <span class="muted">${esc(p.policy)}</span><br>${esc(c ? c.text.slice(0, 180) : "")}`;
    tip.style.left = e.clientX + 14 + "px"; tip.style.top = e.clientY + 14 + "px"; tip.classList.remove("hidden");
  };
  cv.onmouseleave = () => $("#tip").classList.add("hidden");
  cv.onclick = (e) => {
    const p = near(e); if (!p) return;
    openDoc(p.id);
  };
}

// ---------- search ----------
$("#qgo").addEventListener("click", runSearch);
$("#q").addEventListener("keydown", (e) => { if (e.key === "Enter") runSearch(); });
async function runSearch() {
  const q = $("#q").value.trim(); if (!q) return;
  $("#search-results").innerHTML = `<div class="loading"><div class="bar"></div>searching…</div>`;
  const r = await api("/api/search", { method: "POST", body: JSON.stringify({ query: q }) });
  $("#search-results").innerHTML = `<div class="card"><div class="muted small">embed ${r.info.embed_ms}ms · rerank ${r.info.rerank_ms ?? "–"}ms · ${r.pool.length} candidates fused</div>
    <table><tr><th>#</th><th>clause</th><th>text</th><th>dense (rank)</th><th>bm25 (rank)</th><th>rrf</th><th>rerank</th></tr>
    ${r.hits.map((h, i) => `<tr><td class="mono">${i + 1}</td><td class="mono">${h.id}</td><td><div class="muted small">${esc(h.policy)}</div>${esc(h.text)}</td><td class="mono">${h.dense.toFixed(3)} (${h.dense_rank})</td><td class="mono">${h.bm25.toFixed(2)} (${h.bm25_rank})</td><td class="mono">${h.rrf.toFixed(4)}</td><td class="mono">${h.rerank != null ? `<span class="sbar2" style="width:${Math.max(2, h.rerank * 70)}px"></span>${h.rerank.toFixed(3)}` : "–"}</td></tr>`).join("")}</table></div>`;
}

// ---------- eval ----------
$("#eval-run").addEventListener("click", async () => {
  $("#eval-run").disabled = true;
  const em = document.querySelector("#eval-mode .on").dataset.mode;
  await api(`/api/eval?mode=${em}&model=` + encodeURIComponent($("#model").value), { method: "POST" });
  pollEval();
});
async function pollEval() {
  const s = await api("/api/eval");
  if (s.running) { $("#eval-out").innerHTML = `<div class="loading"><div class="bar"></div>running all 84 practice claims through the ${document.querySelector("#eval-mode .on").dataset.mode} pipeline…</div>`; return setTimeout(pollEval, 1500); }
  $("#eval-run").disabled = false;
  if (s.error) return ($("#eval-out").innerHTML = `<div>Error: ${esc(s.error)}</div>`);
  if (s.result) renderEval(s.result);
}
function renderEval(r) {
  $("#eval-out").innerHTML = `<div class="bigstats">
    <div><div class="n">${(100 * r.accuracy).toFixed(1)}%</div><div class="l">verdict accuracy</div></div>
    <div><div class="n">${(100 * r.accuracy_with_ref).toFixed(1)}%</div><div class="l">verdict + correct clause</div></div>
    <div><div class="n">${r.seconds}s</div><div class="l">wall time (5 parallel)</div></div>
    <div><div class="n">${money(r.cost)}</div><div class="l">cost · ${esc(r.model)} · ${esc(r.mode || "ask")} mode</div></div></div>
    <table><tr><th>category</th><th>correct</th><th>total</th><th></th></tr>${Object.entries(r.by_type).map(([k, [a, b]]) => `<tr><td>${esc(k)}</td><td class="mono">${a}</td><td class="mono">${b}</td><td><span class="sbar2" style="width:${(200 * a) / b}px"></span>${((100 * a) / b).toFixed(0)}%</td></tr>`).join("")}</table>
    <h3 style="margin-top:20px">Per claim</h3>
    <table><tr><th>id</th><th>claim</th><th>gold</th><th>pred</th><th>gold refs</th><th>pred clause</th><th>type</th></tr>
    ${r.rows.map((x) => `<tr class="${x.ok ? (x.ref_ok ? "" : "hl") : "bad"}"><td class="mono">${x.claim_id}</td><td>${esc(x.text)}<div class="muted small">${esc(x.explanation || "")}</div></td><td class="mono">${x.gold}</td><td class="mono">${x.pred}</td><td class="mono">${esc(x.gold_refs.join(";"))}</td><td class="mono">${esc(x.pred_clause || "")}</td><td class="mono">${esc(x.error_type)}</td></tr>`).join("")}</table>`;
}

// ---------- history ----------
async function loadHistory() {
  const h = await api("/api/history");
  $("#history").innerHTML = h.map((r) => `<div class="hist" data-id="${r.id}"><span class="mono">#${r.id}</span><span class="muted">${new Date(r.ts * 1000).toLocaleString()}</span><span>${esc(r.input)}</span><span class="mono muted">${esc(r.model)} · ${r.kind}</span><span class="mono">${r.kind !== "eval" ? `${r.summary.true}✓ ${r.summary.false}✕` : (100 * r.summary.accuracy).toFixed(1) + "%"}</span></div>`).join("") || `<div class="muted">No runs yet.</div>`;
  $("#history").onclick = async (e) => {
    const row = e.target.closest(".hist"); if (!row) return;
    const r = await api("/api/history/" + row.dataset.id);
    if (r.kind === "check" || r.kind === "agent") {
      $("#answer").value = r.input; showTab("check");
      if (r.kind === "agent" && r.result.events) { resetAgentLog("replay"); r.result.events.forEach((e) => onAgentEvent(e, null, true)); }
      else $("#agent-panel").classList.add("hidden");
      renderResult(r.result);
    }
    else { showTab("eval"); renderEval(r.result); }
  };
}

boot();

// ---------- segmented controls (eval) ----------
document.querySelectorAll("#eval-mode button").forEach((b) => b.addEventListener("click", () =>
  document.querySelectorAll("#eval-mode button").forEach((x) => x.classList.toggle("on", x === b))));

// ---------- theme ----------
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem("hh-theme", t);
  $("#theme").textContent = t === "light" ? "☾ Dark" : "☀ Light";
  if ($("#tab-index").classList.contains("active")) drawMap();
}
$("#theme").addEventListener("click", () => setTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light"));
setTheme(localStorage.getItem("hh-theme") || "dark");

// ---------- document viewer ----------
document.addEventListener("click", (e) => {
  const a = e.target.closest("[data-clause]");
  if (!a) return;
  e.preventDefault();
  openDoc(a.dataset.clause);
});
function openDoc(id) {
  const c = STATE.byId[id];
  if (!c) return;
  const pol = STATE.policies.find((p) => p.num === c.policy_num);
  const clauses = STATE.clauses.filter((x) => x.policy_num === c.policy_num);
  const nav = STATE.policies.filter((p) => p.n_clauses).map((p) => `<button class="pill ${p.num === c.policy_num ? "on" : ""}" data-clause="${p.num}.1">${p.num} · ${esc(p.code)}</button>`).join("") + `<button class="pill ${c.policy_num === 99 ? "on" : ""}" data-clause="A1">AMD</button>`;
  const body = clauses.map((x) => {
    const a = x.amendment;
    const am = a && a.in_force ? `<div class="diff">${a.id} · from ${esc(a.effective_text)}: <del>${esc(a.old)}</del> → <ins>${esc(a.new)}</ins> · <a href="#" data-clause="${a.id}">register entry</a></div>` : "";
    const link = x.policy_num === 99 ? (() => { const am2 = STATE.amendments.find((q) => q.id === x.id); return am2 ? ` <a href="#" data-clause="${am2.clause}">→ clause ${am2.clause}</a>` : ""; })() : "";
    return `<div class="dc ${x.id === id ? "target" : ""}" id="doc-${x.id.replace(".", "-")}"><div class="id">${x.id}</div><div>${x.heading && x.heading !== "Policy statement" ? `<div class="muted small">${esc(x.heading)}</div>` : ""}${esc(x.text)}${link}${am}</div></div>`;
  }).join("");
  openDrawer(`<div class="doc"><div class="docnav">${nav}</div><h2>${esc(pol ? pol.title : "Amendments Register 2026")}</h2>
    <div class="meta">${esc(pol ? pol.meta : "Where a policy and this register differ, this register prevails.")} · amended wording shown</div>${body}</div>`);
  setTimeout(() => document.getElementById("doc-" + id.replace(".", "-"))?.scrollIntoView({ block: "center", behavior: "smooth" }), 60);
}

// ---------- agent mode ----------
const ICON = { search_policies: "⌕", get_clause: "§", read_policy: "▤", check_claim_rules: "⚖", ask_user: "?", thinking: "…", message: "›", claims: "≡", submitted: "✓", error: "!", result: "◼" };
let AGENT = null, clockT = null;
const PHASES = [["plan", "Plan"], ["research", "Research"], ["rules", "Rule check"], ["ask", "Ask you"], ["decide", "Decide"], ["guards", "Guards"]];
let COT = null;
function resetAgentLog(status) {
  $("#agent-panel").classList.remove("hidden");
  $("#agent-log").innerHTML = "";
  $("#board").innerHTML = "";
  COT = { phase: -1, counts: {}, thoughts: 0, claims: [], hitsBy: {} };
  $("#phases").innerHTML = PHASES.map(([k, l], i) => `<div class="ph" id="ph-${k}"><div class="n">${i + 1}</div><div class="l">${l}</div><div class="c"></div></div>`).join("");
  $("#agent-status").textContent = status || "";
  $("#agent-clock").textContent = "";
}
function evRow(e, icon, html, cls = "") {
  const d = document.createElement("div");
  d.className = "ev " + cls;
  d.dataset.id = e.id || "";
  d.innerHTML = `<div class="ts">${(e.t ?? 0).toFixed(1)}s</div><div class="ic">${icon}</div><div>${html}</div>`;
  $("#agent-log").appendChild(d);
  d.scrollIntoView({ block: "nearest" });
  return d;
}
const cidLinks = (ids) => ids.map((i) => `<button class="cid" data-clause="${esc(i)}">${esc(i)}</button>`).join("");
function argText(name, a) {
  if (name === "search_policies") return `“${esc(a.query)}”${a.k ? ` k=${a.k}` : ""}`;
  if (name === "get_clause") return esc(a.clause_id);
  if (name === "read_policy") return esc(a.policy);
  if (name === "check_claim_rules") return `sentence ${a.sentence} vs clause ${esc(a.clause_id)}`;
  return esc(JSON.stringify(a));
}
function resultHtml(name, r) {
  if (r.error) return `<div class="res">error: ${esc(r.error)}</div>`;
  if (name === "search_policies") return `<div class="res">${cidLinks(r.hits.map((h) => h.id))} ${esc(r.hits[0]?.text.slice(0, 90) || "")}…</div>`;
  if (name === "get_clause") return `<div class="res">${cidLinks([r.id])}${esc(r.text.slice(0, 140))}${r.amended ? ` <i>(amended ${esc(r.amended.split(":")[0])})</i>` : ""}</div>`;
  if (name === "read_policy") return `<div class="res">${r.clauses.length} clauses read · ${cidLinks(r.clauses.slice(0, 14).map((c) => c.id))}</div>`;
  if (name === "check_claim_rules") return `<div class="res">${r.issues.length ? r.issues.map((i) => `<div class="issue">${esc(i)}</div>`).join("") : "no rule issues"}${r.amendment ? `<div class="issue">${esc(r.amendment)}</div>` : ""}</div>`;
  if (name === "ask_user") return `<div class="res">answer: ${esc(r.answer)}</div>`;
  return `<div class="res">${esc(JSON.stringify(r).slice(0, 200))}</div>`;
}
// ----- chain-of-thought helpers -----
function setPhase(k, count) {
  if (!COT) return;
  const idx = PHASES.findIndex((p) => p[0] === k);
  if (count) COT.counts[k] = (COT.counts[k] || 0) + count;
  if (idx > COT.phase) COT.phase = idx;
  PHASES.forEach(([key], i) => {
    const el = $("#ph-" + key); if (!el) return;
    el.classList.toggle("active", i === COT.phase && key !== "guards");
    el.classList.toggle("done", i < COT.phase || (key === "guards" && COT.phase === i));
    if (COT.counts[key]) el.querySelector(".c").textContent = COT.counts[key] + (key === "ask" ? " question" : key === "plan" ? " thought" : " call") + (COT.counts[key] > 1 ? "s" : "");
  });
}
const toks = (t) => new Set(String(t).toLowerCase().match(/[a-z0-9.]+/g) || []);
function bestClaim(q) {
  const qt = toks(q); let best = null, bs = 0;
  COT.claims.forEach((c) => { const ct = toks(c.text); let sc = 0; qt.forEach((w) => { if (ct.has(w) && w.length > 2) sc++; }); if (sc > bs) { bs = sc; best = c.i; } });
  return best;
}
function mark(i, stage, note) {
  const card = $("#bc-" + i); if (!card) return;
  card.querySelector(`.st[data-s="${stage}"]`)?.classList.add("on");
  document.querySelectorAll(".bc").forEach((x) => x.classList.toggle("live", x === card));
  if (note) card.querySelector(".note").textContent = note;
}
function onAgentEvent(e, run, replay) {
  if (COT) {
    if (e.type === "claims") {
      COT.claims = e.claims;
      $("#board").innerHTML = e.claims.map((c) => `<div class="bc" id="bc-${c.i}"><div class="bt"><b>${c.i}</b>${esc(c.text.length > 110 ? c.text.slice(0, 110) + "…" : c.text)}</div>
        <div class="track"><span class="st" data-s="search">search</span><span class="st" data-s="read">read</span><span class="st" data-s="rules">rules</span><span class="st" data-s="ask">asked</span><span class="st" data-s="verdict">…</span></div><div class="note"></div></div>`).join("");
      setPhase("plan");
    } else if (e.type === "thinking") setPhase(COT.phase < 1 ? "plan" : PHASES[COT.phase][0], COT.phase < 1 ? 1 : 0);
    else if (e.type === "tool_call") {
      const a = e.args || {};
      if (e.name === "search_policies") { setPhase("research", 1); const i = bestClaim(a.query); if (i) { mark(i, "search", `searching “${a.query}”`); COT.hitsBy[e.id] = i; } }
      else if (e.name === "get_clause" || e.name === "read_policy") {
        setPhase("research", 1);
        const id = String(a.clause_id || "").toUpperCase();
        const c = COT.claims.find((x) => (x.refs || []).includes(id)) || COT.claims.find((x) => (COT.hitsBy["c" + x.i] || []).includes(id));
        if (c) mark(c.i, "read", `reading clause ${id}`);
        else if (e.name === "read_policy") COT.claims.forEach((x) => { if (!$("#bc-" + x.i + " .st[data-s=read]").classList.contains("on") && $("#bc-" + x.i + " .st[data-s=search]").classList.contains("on")) mark(x.i, "read", `reading policy ${a.policy}`); });
      } else if (e.name === "check_claim_rules") { setPhase("rules", 1); mark(a.sentence, "rules", `rule check vs clause ${a.clause_id}`); }
    } else if (e.type === "tool_result" && e.name === "search_policies" && COT.hitsBy[e.id]) {
      COT.hitsBy["c" + COT.hitsBy[e.id]] = (COT.hitsBy["c" + COT.hitsBy[e.id]] || []).concat((e.result.hits || []).map((h) => h.id));
    } else if (e.type === "tool_result" && e.name === "check_claim_rules" && e.result.issues) {
      const sent = [...document.querySelectorAll("#agent-log .ev")].find((x) => x.dataset.id === e.id);
      const i = sent && +(sent.querySelector(".args")?.textContent.match(/sentence (\d+)/) || [])[1];
      if (i) mark(i, "rules", e.result.issues.length ? e.result.issues.map((x) => x.split(":")[0]).join(" · ") : "rules: no issues");
    } else if (e.type === "question") { setPhase("ask", 1); if (e.sentence) mark(e.sentence, "ask", "waiting for your answer"); COT.claims.forEach((c) => { if (e.question.includes(c.text.slice(0, 18))) mark(c.i, "ask"); }); }
    else if (e.type === "submitted") setPhase("decide", 1);
    else if (e.type === "result") {
      setPhase("guards");
      (e.result.claims || []).forEach((c) => {
        const v = $("#bc-" + c.i + " .st[data-s=verdict]"); if (!v) return;
        v.textContent = c.is_claim ? (c.verdict === "TRUE" ? "✓ TRUE" : "✕ FALSE") : "not a claim";
        v.classList.add(c.verdict === "TRUE" ? "v-T" : "v-F");
        $("#bc-" + c.i + " .note").textContent = c.clause ? `clause ${c.clause_label}${c.error_type ? " · " + c.error_type.replace("_", " ") : ""}` : (c.is_claim ? "no clause supports this" : "");
      });
      document.querySelectorAll(".bc").forEach((x) => x.classList.remove("live"));
    }
  }
  if (e.type === "claims") evRow(e, ICON.claims, `<span class="tool">split</span> <span class="args">${e.claims.length} sentence(s) → handed to the agent</span>`);
  else if (e.type === "thinking") {
    const n = COT ? ++COT.thoughts : "";
    const ph = COT && COT.phase >= 0 ? PHASES[COT.phase][1] : "Plan";
    const d = evRow(e, String(n), `<div class="tlabel">Thought ${n} · ${esc(ph)}</div><div class="think" title="click to expand">${esc(e.text)}</div>`, "thought");
    d.querySelector(".think").onclick = (x) => x.target.classList.toggle("open");
  }
  else if (e.type === "message") evRow(e, ICON.message, `<span class="args">${esc(e.text)}</span>`);
  else if (e.type === "tool_call" && e.name !== "ask_user") evRow(e, ICON[e.name] || "•", `<span class="tool">${esc(e.name)}</span> <span class="args">${argText(e.name, e.args)}</span>`, replay ? "" : "running");
  else if (e.type === "tool_result") {
    const row = [...document.querySelectorAll("#agent-log .ev")].find((x) => x.dataset.id === e.id);
    if (row) { row.classList.remove("running"); row.lastElementChild.insertAdjacentHTML("beforeend", resultHtml(e.name, e.result) + `<span class="muted small mono"> ${e.ms}ms</span>`); }
  } else if (e.type === "question") {
    const d = evRow(e, ICON.ask_user, `<div class="qcard" id="qc-${e.id}"><div class="q">${esc(e.question)}</div>
      ${e.sentence ? `<div class="muted small" style="margin-bottom:8px">about sentence ${e.sentence}</div>` : ""}
      <div class="opts">${(e.options || []).map((o) => `<button>${esc(o)}</button>`).join("")}</div>
      <div class="row gap"><input placeholder="…or type your answer"><button class="primary">Answer</button><button class="ghost">Skip</button></div></div>`);
    const card = d.querySelector(".qcard");
    if (replay || !run) { card.classList.add("answered"); card.querySelectorAll("button,input").forEach((x) => (x.disabled = true)); return; }
    $("#agent-status").textContent = "· waiting for your answer";
    const send = async (ans) => {
      card.classList.add("answered"); card.querySelectorAll("button,input").forEach((x) => (x.disabled = true));
      $("#agent-status").textContent = "· working";
      await api(`/api/agent/${run}/answer`, { method: "POST", body: JSON.stringify({ answer: ans }) });
    };
    card.querySelectorAll(".opts button").forEach((b) => (b.onclick = () => send(b.textContent)));
    const inp = card.querySelector("input");
    card.querySelector(".primary").onclick = () => inp.value.trim() && send(inp.value.trim());
    inp.onkeydown = (k) => { if (k.key === "Enter" && inp.value.trim()) send(inp.value.trim()); };
    card.querySelector(".ghost").onclick = () => send("");
    inp.focus();
  } else if (e.type === "answer") {
    const card = $("#qc-" + e.id);
    if (card) card.insertAdjacentHTML("beforeend", `<div class="res" style="margin-top:8px">you answered: <b>${esc(e.answer)}</b></div>`);
  } else if (e.type === "submitted") evRow(e, ICON.submitted, `<span class="tool">submit_verdicts</span> <span class="args">${e.n} verdicts → citation & amendment guards</span>`);
  else if (e.type === "error") evRow(e, ICON.error, `<span class="tool">error</span> <span class="args">${esc(e.message)}</span>`);
  else if (e.type === "result" && !replay) renderResult(e.result);
}
async function runAgent(text) {
  $("#run").disabled = true;
  $("#result").classList.add("hidden");
  $("#loading").classList.add("hidden");
  resetAgentLog("· working");
  const t0 = Date.now();
  clearInterval(clockT);
  clockT = setInterval(() => ($("#agent-clock").textContent = ((Date.now() - t0) / 1000).toFixed(1) + "s"), 100);
  try {
    const { run_id } = await api("/api/agent/start", { method: "POST", body: JSON.stringify({ text, model: $("#model").value, allow_questions: $("#allow-q").checked }) });
    AGENT = run_id;
    await new Promise((resolve) => {
      const es = new EventSource(`/api/agent/${run_id}/events`);
      es.onmessage = (m) => {
        const e = JSON.parse(m.data);
        onAgentEvent(e, run_id, false);
        if (e.type === "done") { es.close(); resolve(); }
      };
      es.onerror = () => { es.close(); resolve(); };
    });
    $("#agent-status").textContent = "· done";
  } catch (e) {
    $("#agent-status").textContent = "· error: " + e.message;
  } finally {
    clearInterval(clockT);
    $("#run").disabled = false;
  }
}

$("#show-thoughts").addEventListener("change", (e) => $("#agent-log").classList.toggle("hide-thoughts", !e.target.checked));
