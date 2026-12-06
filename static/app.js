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
    $("#status").innerHTML = `<span class="dot"></span><b>${s.n_clauses}</b> clauses · <b>${s.policies.length}</b> policies · ${s.meta.n_amendments} amendments<br>${s.embed_model} · ${s.rerank_model} · as of ${s.meta.as_of}`;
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

async function runCheck() {
  const text = $("#answer").value.trim();
  if (!text) return;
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
  const hits = c.hits.map((h) => `<tr class="${h.id === c.clause ? "hl" : ""}"><td class="mono">${h.id}${h.forced ? " ⚑" : ""}</td><td>${esc(h.text.slice(0, 110))}${h.text.length > 110 ? "…" : ""}</td><td class="mono">${h.dense.toFixed(3)}</td><td class="mono">${h.bm25.toFixed(2)}</td><td class="mono">${h.rerank != null ? `<span class="sbar2" style="width:${Math.max(2, h.rerank * 60)}px"></span>${h.rerank.toFixed(3)}` : "–"}</td></tr>`).join("");
  return `<div class="claim ${T ? "T" : "F"}" id="claim-${c.i}">
    <div><div class="verdict ${T ? "T" : "F"}">${T ? "✓ TRUE" : "✕ FALSE"}</div><div class="num">claim ${c.i}</div></div>
    <div>
      <div class="text">${esc(c.text)}</div>
      <div>${c.clause ? `<span class="clause-ref">Clause ${esc(c.clause_label)}</span>` : `<span class="clause-ref">No clause supports this</span>`}${!T && c.error_type ? `<span class="etype">${esc(c.error_type.replace("_", " "))}</span>` : ""}${c.cited.length ? `<span class="etype">cites ${esc(c.cited.join(", "))}</span>` : ""}</div>
      ${c.clause_text ? `<div class="evidence"><div class="pol">${esc(c.clause_policy)} · clause ${esc(c.clause)}</div>${esc(c.clause_text)}${diff}</div>` : ""}
      <div class="explain">${esc(c.explanation || "")}</div>
      <details><summary>Behind the scenes · retrieval for this claim</summary>
        <table><tr><th>clause</th><th>text</th><th>dense</th><th>bm25</th><th>rerank</th></tr>${hits}</table>
        <div class="muted small" style="margin-top:6px">⚑ = forced in because the answer cited it. Highlighted row = clause the verdict rests on. ${c.pool.length} candidates pooled, top ${c.hits.length} sent to the verifier.</div>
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
  $("#policy-pills").innerHTML = `<button class="pill on" data-p="">All</button>` + STATE.policies.map((p) => `<button class="pill" data-p="${p.num}">${p.num} · ${esc(p.code)}</button>`).join("") + `<button class="pill" data-p="99">AMD</button>`;
  $("#policy-pills").onclick = (e) => {
    const b = e.target.closest(".pill"); if (!b) return;
    policyFilter = b.dataset.p ? +b.dataset.p : null;
    document.querySelectorAll("#policy-pills .pill").forEach((x) => x.classList.toggle("on", x === b));
    renderClauses();
  };
  renderClauses();
}
$("#clause-filter").addEventListener("input", renderClauses);
function renderClauses() {
  const f = $("#clause-filter").value.toLowerCase();
  const list = STATE.clauses.filter((c) => (policyFilter == null || c.policy_num === policyFilter) && (!f || (c.id + " " + c.text + " " + c.policy).toLowerCase().includes(f)));
  $("#clause-list").innerHTML = list.map((c) => `<div class="clause-row"><div class="id">${c.id}</div><div><div class="pol">${esc(c.policy)} · ${esc(c.heading)}${c.amendment ? `<span class="badge-amd">${c.amendment.id}</span>` : ""}</div>${esc(c.text)}${c.amendment ? `<div class="diff">was: ${esc(c.original)}</div>` : ""}</div></div>`).join("") || `<div class="muted">No clauses match.</div>`;
}
$("#reindex").addEventListener("click", async (e) => {
  e.target.disabled = true; e.target.textContent = "Rebuilding…";
  try { await api("/api/reindex", { method: "POST" }); const c = await api("/api/clauses"); STATE = { ...c, byId: Object.fromEntries(c.clauses.map((x) => [x.id, x])) }; MAP = null; renderIndex(); drawMap(); }
  finally { e.target.disabled = false; e.target.textContent = "Rebuild index"; }
});

let MAP = null;
async function drawMap() {
  if (!MAP) MAP = await api("/api/projection");
  const cv = $("#map"), ctx = cv.getContext("2d");
  const W = cv.width, H = cv.height, pad = 30;
  const xs = MAP.points.map((p) => p.x), ys = MAP.points.map((p) => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const sx = (x) => pad + ((x - x0) / (x1 - x0)) * (W - 2 * pad), sy = (y) => H - pad - ((y - y0) / (y1 - y0)) * (H - 2 * pad);
  ctx.clearRect(0, 0, W, H);
  ctx.strokeStyle = "#1a1a1d";
  for (let i = 0; i <= 10; i++) { ctx.beginPath(); ctx.moveTo((i * W) / 10, 0); ctx.lineTo((i * W) / 10, H); ctx.stroke(); ctx.beginPath(); ctx.moveTo(0, (i * H) / 10); ctx.lineTo(W, (i * H) / 10); ctx.stroke(); }
  const shade = (n) => { const v = n === 99 ? 255 : 90 + ((n * 37) % 150); return `rgb(${v},${v},${v + 4})`; };
  // policy centroids labels
  const groups = {};
  MAP.points.forEach((p) => { (groups[p.policy_num] ||= []).push(p); });
  MAP.points.forEach((p) => {
    p.px = sx(p.x); p.py = sy(p.y);
    ctx.beginPath(); ctx.arc(p.px, p.py, p.policy_num === 99 ? 3 : 4, 0, 7); ctx.fillStyle = shade(p.policy_num); ctx.fill();
    if (p.amended) { ctx.beginPath(); ctx.arc(p.px, p.py, 8, 0, 7); ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.2; ctx.stroke(); }
  });
  ctx.font = "10px ui-monospace, monospace"; ctx.fillStyle = "#8a8d94";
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
    const c = STATE.byId[p.id];
    openDrawer(`<h3>Clause ${esc(c.id)} · ${esc(c.policy)}</h3><div class="evidence">${esc(c.text)}${c.amendment ? `<div class="diff">${c.amendment.id}: <del>${esc(c.amendment.old)}</del> → <ins>${esc(c.amendment.new)}</ins></div>` : ""}</div><h3>Text embedded</h3><pre>${esc(c.embed_text)}</pre>`);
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
  await api("/api/eval?model=" + encodeURIComponent($("#model").value), { method: "POST" });
  pollEval();
});
async function pollEval() {
  const s = await api("/api/eval");
  if (s.running) { $("#eval-out").innerHTML = `<div class="loading"><div class="bar"></div>running 85 claims through the full pipeline…</div>`; return setTimeout(pollEval, 1500); }
  $("#eval-run").disabled = false;
  if (s.error) return ($("#eval-out").innerHTML = `<div>Error: ${esc(s.error)}</div>`);
  if (s.result) renderEval(s.result);
}
function renderEval(r) {
  $("#eval-out").innerHTML = `<div class="bigstats">
    <div><div class="n">${(100 * r.accuracy).toFixed(1)}%</div><div class="l">verdict accuracy</div></div>
    <div><div class="n">${(100 * r.accuracy_with_ref).toFixed(1)}%</div><div class="l">verdict + correct clause</div></div>
    <div><div class="n">${r.seconds}s</div><div class="l">wall time (5 parallel)</div></div>
    <div><div class="n">${money(r.cost)}</div><div class="l">cost · ${esc(r.model)}</div></div></div>
    <table><tr><th>category</th><th>correct</th><th>total</th><th></th></tr>${Object.entries(r.by_type).map(([k, [a, b]]) => `<tr><td>${esc(k)}</td><td class="mono">${a}</td><td class="mono">${b}</td><td><span class="sbar2" style="width:${(200 * a) / b}px"></span>${((100 * a) / b).toFixed(0)}%</td></tr>`).join("")}</table>
    <h3 style="margin-top:20px">Per claim</h3>
    <table><tr><th>id</th><th>claim</th><th>gold</th><th>pred</th><th>gold refs</th><th>pred clause</th><th>type</th></tr>
    ${r.rows.map((x) => `<tr class="${x.ok ? (x.ref_ok ? "" : "hl") : "bad"}"><td class="mono">${x.claim_id}</td><td>${esc(x.text)}<div class="muted small">${esc(x.explanation || "")}</div></td><td class="mono">${x.gold}</td><td class="mono">${x.pred}</td><td class="mono">${esc(x.gold_refs.join(";"))}</td><td class="mono">${esc(x.pred_clause || "")}</td><td class="mono">${esc(x.error_type)}</td></tr>`).join("")}</table>`;
}

// ---------- history ----------
async function loadHistory() {
  const h = await api("/api/history");
  $("#history").innerHTML = h.map((r) => `<div class="hist" data-id="${r.id}"><span class="mono">#${r.id}</span><span class="muted">${new Date(r.ts * 1000).toLocaleString()}</span><span>${esc(r.input)}</span><span class="mono muted">${esc(r.model)} · ${r.kind}</span><span class="mono">${r.kind === "check" ? `${r.summary.true}✓ ${r.summary.false}✕` : (100 * r.summary.accuracy).toFixed(1) + "%"}</span></div>`).join("") || `<div class="muted">No runs yet.</div>`;
  $("#history").onclick = async (e) => {
    const row = e.target.closest(".hist"); if (!row) return;
    const r = await api("/api/history/" + row.dataset.id);
    if (r.kind === "check") { $("#answer").value = r.input; showTab("check"); renderResult(r.result); }
    else { showTab("eval"); renderEval(r.result); }
  };
}

boot();
