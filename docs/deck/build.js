const pptxgen = require("pptxgenjs");
const React = require("react");
const ReactDOMServer = require("react-dom/server");
const sharp = require("sharp");
const fi = require("react-icons/fi");
const QR = require("qrcode");
const { applyTheme } = require("/root/.claude/skills/synced/bda7815d-c59c-4ec2-99ae-9653da3984b7_8669b283-5295-4a76-9942-416583367ffa/pptx/scripts/apply_theme.js");

const N = JSON.parse(process.env.NUMS || "{}");
const OUT = process.argv[2] || "pitch.pptx";

// Claude-inspired palette
const HEX = { ink: "141413", paper: "FAF9F5", clay: "D97757", sand: "E8E6DC", stone: "B0AEA5", sky: "6A9BCC", olive: "788C5D", slate: "3D3D3A" };
const THEME = {
  name: "Hallucination Hunt (Claude palette)", headFontFace: "Cambria", bodyFontFace: "Calibri",
  colors: { dk1: HEX.ink, lt1: "FFFFFF", dk2: HEX.slate, lt2: HEX.paper, accent1: HEX.clay, accent2: HEX.sky,
    accent3: HEX.olive, accent4: HEX.stone, accent5: HEX.sand, accent6: "BD5D3A", hlink: HEX.clay, folHlink: HEX.slate },
};

async function icon(Comp, color, px = 256) {
  const svg = ReactDOMServer.renderToStaticMarkup(React.createElement(Comp, { color: "#" + color, size: px }));
  const buf = await sharp(Buffer.from(svg)).resize(px, px).png().toBuffer();
  return "image/png;base64," + buf.toString("base64");
}

(async () => {
  const pres = new pptxgen();
  pres.layout = "LAYOUT_16x9"; // 10 x 5.625
  pres.title = "Hallucination Hunt — pitch";
  pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };
  const C = pres.SchemeColor;

  pres.defineSlideMaster({
    title: "Dark title", background: { color: HEX.ink },
    objects: [
      { placeholder: { options: { name: "title", type: "title", x: 0.6, y: 1.55, w: 8.4, h: 1.35, fontSize: 44, bold: true, color: C.background2, align: "left", valign: "bottom", margin: 0 }, text: "" } },
      { placeholder: { options: { name: "body", type: "body", x: 0.6, y: 3.05, w: 7.6, h: 1.0, fontSize: 18, color: C.accent4, align: "left", valign: "top", margin: 0 }, text: "" } },
    ],
  });
  pres.defineSlideMaster({
    title: "Dark close", background: { color: HEX.ink },
    objects: [
      { placeholder: { options: { name: "title", type: "title", x: 0.6, y: 1.45, w: 5.9, h: 1.6, fontSize: 34, bold: true, color: C.background2, align: "left", valign: "bottom", margin: 0 }, text: "" } },
      { placeholder: { options: { name: "body", type: "body", x: 0.6, y: 3.2, w: 5.9, h: 0.8, fontSize: 16, color: C.accent4, align: "left", valign: "top", margin: 0 }, text: "" } },
    ],
  });
  pres.defineSlideMaster({
    title: "Content", background: { color: HEX.paper },
    margin: [0.5, 0.5, 0.5, 0.5],
    objects: [
      { placeholder: { options: { name: "title", type: "title", x: 0.6, y: 0.32, w: 8.8, h: 0.95, fontSize: 28, bold: true, color: C.text1, align: "left", valign: "middle", margin: 0 }, text: "" } },
      { text: { text: "Swimming Elephants · Hallucination Hunt · powered by CAIMEX", options: { x: 0.6, y: 5.22, w: 5, h: 0.25, fontSize: 10, color: HEX.stone, margin: 0 } } },
    ],
    slideNumber: { x: 9.0, y: 5.22, w: 0.4, h: 0.25, fontSize: 10, color: HEX.stone, align: "right" },
  });

  const I = {
    burst: await icon(fi.FiSun, HEX.clay), alert: await icon(fi.FiAlertTriangle, "FFFFFF"), layers: await icon(fi.FiLayers, "FFFFFF"),
    hash: await icon(fi.FiHash, "FFFFFF"), clock: await icon(fi.FiClock, "FFFFFF"), search: await icon(fi.FiSearch, "FFFFFF"),
    file: await icon(fi.FiFileText, "FFFFFF"), book: await icon(fi.FiBookOpen, "FFFFFF"), shield: await icon(fi.FiShield, "FFFFFF"),
    msg: await icon(fi.FiMessageCircle, "FFFFFF"), check: await icon(fi.FiCheckCircle, "FFFFFF"), scissors: await icon(fi.FiScissors, "FFFFFF"),
    cpu: await icon(fi.FiCpu, "FFFFFF"), eye: await icon(fi.FiEye, "FFFFFF"), db: await icon(fi.FiDatabase, "FFFFFF"),
    refresh: await icon(fi.FiRefreshCw, "FFFFFF"), zap: await icon(fi.FiZap, "FFFFFF"), compass: await icon(fi.FiCompass, "FFFFFF"),
  };
  // motif: white icon inside a clay circle
  const badge = (s, img, x, y, d = 0.5, fill = HEX.clay, name = "icon") => {
    s.addShape(pres.shapes.OVAL, { x, y, w: d, h: d, fill: { color: fill }, line: { color: fill }, objectName: name + " circle" });
    s.addImage({ data: img, x: x + d * 0.24, y: y + d * 0.24, w: d * 0.52, h: d * 0.52, objectName: name, altText: name });
  };
  const card = (s, x, y, w, h, fill = "FFFFFF", name = "card") =>
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, rectRadius: 0.12, fill: { color: fill }, line: { color: fill === HEX.ink ? HEX.ink : HEX.sand, width: 1 }, objectName: name });
  const APP_URL = "https://hallucination-hunt-iyxk.onrender.com";
  const qr = "image/png;base64," + (await QR.toBuffer(APP_URL, { margin: 1, width: 700, color: { dark: "#141413", light: "#FFFFFF" } })).toString("base64");
  const SHOTS = process.env.SHOTS || require("path").join(__dirname, "..", "screenshots");
  // framed UI screenshot (16:9) with a clay label pill in its lower-left corner
  const shot = (s, file, x, y, w, label) => {
    const h = w * 1215 / 2160;
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: x - 0.04, y: y - 0.04, w: w + 0.08, h: h + 0.08, rectRadius: 0.06, fill: { color: HEX.ink }, line: { color: HEX.stone, width: 0.75 }, objectName: "frame " + file });
    s.addImage({ path: require("path").join(SHOTS, file), x, y, w, h, objectName: "screenshot " + file, altText: "Screenshot: " + label });
    if (label) {
      const lw = Math.min(w - 0.2, 0.24 + label.length * 0.062);
      s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: x + 0.1, y: y + h - 0.38, w: lw, h: 0.28, rectRadius: 0.06, fill: { color: HEX.clay }, line: { color: HEX.clay }, objectName: "label " + file });
      s.addText(label, { isTextBox: true, margin: 0, x: x + 0.1, y: y + h - 0.38, w: lw, h: 0.28, fontSize: 10.5, bold: true, color: "FFFFFF", align: "center", valign: "middle", fontFace: "Calibri" });
    }
    return h;
  };
  // big shot left + two stacked shots right
  const trio = (s, big, bigLabel, a, aLabel, b, bLabel, caption) => {
    const bh = shot(s, big, 0.6, 1.38, 5.5, bigLabel);
    shot(s, a, 6.3, 1.38, 3.1, aLabel);
    shot(s, b, 6.3, 1.38 + 3.1 * 1215 / 2160 + 0.16, 3.1, bLabel);
    s.addText(caption, { isTextBox: true, margin: 0, x: 0.6, y: 1.38 + bh + 0.14, w: 5.5, h: 0.5, fontSize: 11.5, color: HEX.slate, valign: "top", fontFace: "Calibri" });
  };
  const T = (s, text, o) => s.addText(text, { isTextBox: true, margin: 0, fontFace: "Calibri", color: HEX.ink, ...o });

  // ---------- 1. Title ----------
  pres.addSection({ title: "Opening" });
  let s = pres.addSlide({ masterName: "Dark title", sectionTitle: "Opening" });
  s.addText("Hallucination Hunt", { placeholder: "title" });
  s.addText("Every claim an AI makes about university policy, checked against the rule actually in force", { placeholder: "body" });
  s.addImage({ data: I.burst, x: 0.6, y: 0.65, w: 0.7, h: 0.7, objectName: "logo mark", altText: "logo mark" });
  T(s, "Team Swimming Elephants", { x: 0.6, y: 4.2, w: 6.5, h: 0.35, fontSize: 18, bold: true, color: HEX.clay, fontFace: "Cambria" });
  T(s, "Tinevimbo Musingadi · Student @ HIT  ·  Stage 1 Tertiary  ·  powered by CAIMEX", { x: 0.6, y: 4.62, w: 7.0, h: 0.3, fontSize: 12, color: HEX.stone });
  s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 8.15, y: 3.55, w: 1.3, h: 1.62, rectRadius: 0.08, fill: { color: "FFFFFF" }, line: { color: "FFFFFF" }, objectName: "qr card" });
  s.addImage({ data: qr, x: 8.25, y: 3.65, w: 1.1, h: 1.1, objectName: "QR code to live app", altText: "QR code linking to " + APP_URL });
  T(s, "scan to try it", { x: 8.15, y: 4.8, w: 1.3, h: 0.25, fontSize: 10, color: HEX.ink, align: "center" });
  s.addNotes("Introduce yourself: Tinevimbo Musingadi, student at HIT, team Swimming Elephants. Point at the QR code: judges can try it on their phones right now. Then the promise: paste any AI-written answer, get every claim marked TRUE or FALSE with the clause that proves it.");

  // ---------- 2. Problem ----------
  pres.addSection({ title: "Problem" });
  s = pres.addSlide({ masterName: "Content", sectionTitle: "Problem" });
  s.addText([{ text: "AI answers sound right,", options: { breakLine: true } }, { text: "yet 42% of their claims are wrong" }], { placeholder: "title" });
  card(s, 0.6, 1.45, 4.5, 3.5, "FFFFFF", "example answer card");
  T(s, "A typical AI answer", { x: 0.85, y: 1.62, w: 4, h: 0.3, fontSize: 11, bold: true, color: HEX.slate, charSpacing: 1 });
  const lines = [
    ["Registration is confirmed once 50% of tuition is paid.", "✕ old value: amended to 60%", true],
    ["Payment plans allow three instalments (Section 2.5).", "✕ wrong section: it's 2.11", true],
    ["CCTV is kept for 14 days (Section 10.8).", "✓ correct", false],
    ["Students may bring a lawyer to an appeal.", "✕ invented: no such rule", true],
  ];
  lines.forEach(([t, v, bad], i) => {
    T(s, t, { x: 0.85, y: 2.0 + i * 0.72, w: 4.05, h: 0.4, fontSize: 13, color: bad ? HEX.slate : HEX.ink, strike: bad ? "sngStrike" : undefined });
    T(s, v, { x: 0.85, y: 2.36 + i * 0.72, w: 4.05, h: 0.25, fontSize: 11, bold: true, color: bad ? HEX.clay : HEX.olive });
  });
  s.addChart(pres.charts.BAR, [{ name: "False claims", labels: ["Wrong value", "Invented", "Misattributed", "Superseded"], values: [18, 7, 6, 4] }], {
    x: 5.4, y: 1.45, w: 4.0, h: 3.5, barDir: "bar", chartColors: [HEX.clay], showValue: true, dataLabelPosition: "outEnd",
    dataLabelColor: HEX.ink, dataLabelFontSize: 12, dataLabelFontFace: "+mn-lt", showTitle: true,
    title: "35 of 84 practice claims are false", titleFontSize: 13, titleColor: HEX.ink, titleFontFace: "+mn-lt",
    catAxisLabelColor: HEX.slate, catAxisLabelFontSize: 12, catAxisLabelFontFace: "+mn-lt", valAxisHidden: true,
    valGridLine: { style: "none" }, catGridLine: { style: "none" }, showLegend: false, catAxisOrientation: "maxMin",
    objectName: "false claims by type chart", altText: "Bar chart of false claims by error type",
  });
  s.addNotes("Start with the pain. The answers read fluently, but in the official practice set 35 of 84 claims are false. The errors are small: a number, a section reference, an old rule.");

  // ---------- 3. Why it's hard ----------
  s = pres.addSlide({ masterName: "Content", sectionTitle: "Problem" });
  s.addText("Why it's hard to catch", { placeholder: "title" });
  [[I.layers, "Amendments win", "12 Senate amendments quietly replace the original wording. \"50%\" was true last year and is false now."],
   [I.hash, "Errors are subtle", "The right fact with the wrong section number is still a false claim. So is one extra word, like \"only\" or \"average\"."],
   [I.clock, "AI checks are slow and costly", "Sending every word of 14 policies to a big model for every sentence is slow, expensive, and still misses things."]]
    .forEach(([img, h, b], i) => {
      const x = 0.6 + i * 3.0;
      card(s, x, 1.5, 2.75, 3.35, "FFFFFF", "reason card " + (i + 1));
      badge(s, img, x + 0.3, 1.8, 0.62, HEX.clay, h + " icon");
      T(s, h, { x: x + 0.3, y: 2.6, w: 2.25, h: 0.62, fontSize: 17, bold: true, fontFace: "Cambria", valign: "top" });
      T(s, b, { x: x + 0.3, y: 3.3, w: 2.25, h: 1.4, fontSize: 13, color: HEX.slate, valign: "top" });
    });
  s.addNotes("These are the three reasons from the brief: amendments override clauses, the errors are subtle, and brute-force AI checking is slow and costly.");

  // ---------- 4. Solution ----------
  pres.addSection({ title: "Solution" });
  s = pres.addSlide({ masterName: "Content", sectionTitle: "Solution" });
  s.addText([{ text: "Paste any answer and get every claim back", options: { breakLine: true } }, { text: "as TRUE or FALSE, with its clause" }], { placeholder: "title" });
  const rows = [["✕ FALSE", "Clause 2.4 (as amended by A2)", "superseded: policy now says 60%"],
    ["✕ FALSE", "Clause 2.11", "misattributed: the answer cited 2.5"],
    ["✓ TRUE", "Clause 10.8 (as amended by A8)", "14 days, unless needed for an investigation"]];
  rows.forEach(([v, c, e], i) => {
    const y = 1.55 + i * 1.1, ok = v.startsWith("✓");
    card(s, 0.6, y, 5.6, 0.9, "FFFFFF", "result row " + (i + 1));
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 0.78, y: y + 0.26, w: 1.15, h: 0.38, rectRadius: 0.06, fill: { color: ok ? HEX.olive : HEX.ink }, line: { color: ok ? HEX.olive : HEX.ink }, objectName: "verdict pill " + (i + 1) });
    T(s, v, { x: 0.78, y: y + 0.26, w: 1.15, h: 0.38, fontSize: 12, bold: true, color: "FFFFFF", align: "center", valign: "middle" });
    T(s, c, { x: 2.1, y: y + 0.19, w: 4.0, h: 0.28, fontSize: 13, bold: true });
    T(s, e, { x: 2.1, y: y + 0.48, w: 4.0, h: 0.25, fontSize: 11, color: HEX.slate });
  });
  [["Fast check", "Ask mode", "A fixed pipeline. One AI call per answer. Built for volume.", I.zap, HEX.clay],
   ["Deep check", "Agent mode", "An agent that researches with tools and can ask you questions.", I.compass, HEX.ink]]
    .forEach(([h, sub, b, img, col], i) => {
      const y = 1.55 + i * 1.65;
      card(s, 6.5, y, 2.9, 1.45, "FFFFFF", h + " card");
      badge(s, img, 6.72, y + 0.2, 0.5, col, h + " icon");
      T(s, h, { x: 7.35, y: y + 0.18, w: 1.95, h: 0.3, fontSize: 16, bold: true, fontFace: "Cambria" });
      T(s, sub, { x: 7.35, y: y + 0.47, w: 1.95, h: 0.22, fontSize: 10, color: HEX.stone });
      T(s, b, { x: 6.72, y: y + 0.8, w: 2.55, h: 0.55, fontSize: 11, color: HEX.slate, valign: "top" });
    });
  s.addNotes("The product in one picture. Each claim gets a verdict, the clause that proves it (including the amendment), and the error type. Two ways to run it: fast and deep.");

  // ---------- 5. Fast check ----------
  s = pres.addSlide({ masterName: "Content", sectionTitle: "Solution" });
  s.addText("Fast check: four steps, one AI call", { placeholder: "title" });
  const steps = [[I.scissors, "Split", "Rule-based sentence splitter. No AI cost."],
    [I.search, "Retrieve", "bge-m3 embeddings + BM25 keywords, fused, then reranked. Cited sections are always added."],
    [I.cpu, "Verify", "One DeepSeek call checks every claim against the current (amended) wording."],
    [I.shield, "Guard", "Code re-checks citations and old amended values, and never trusts a missing clause."]];
  steps.forEach(([img, h, b], i) => {
    const x = 0.6 + i * 2.25;
    card(s, x, 1.5, 2.0, 2.55, "FFFFFF", "step card " + (i + 1));
    badge(s, img, x + 0.22, 1.72, 0.55, HEX.clay, h + " icon");
    T(s, `${i + 1}  ${h}`, { x: x + 0.22, y: 2.4, w: 1.65, h: 0.35, fontSize: 16, bold: true, fontFace: "Cambria" });
    T(s, b, { x: x + 0.22, y: 2.8, w: 1.62, h: 1.15, fontSize: 11.5, color: HEX.slate, valign: "top" });
    if (i < 3) T(s, "→", { x: x + 2.0, y: 2.55, w: 0.25, h: 0.4, fontSize: 18, color: HEX.clay, align: "center" });
  });
  [[N.fast_sec_per_answer || "~10 s", "per answer"], [N.fast_cost_per_answer || "~$0.002", "per answer"], ["1", "LLM call for all claims"]]
    .forEach(([n, l], i) => {
      T(s, n, { x: 0.6 + i * 3.0, y: 4.25, w: 2.8, h: 0.55, fontSize: 30, bold: true, color: HEX.clay, fontFace: "Cambria" });
      T(s, l, { x: 0.6 + i * 3.0, y: 4.78, w: 2.8, h: 0.3, fontSize: 12, color: HEX.slate });
    });
  s.addNotes("Fast check is a fixed pipeline. Retrieval narrows 194 clauses to the 6 most relevant per claim, one model call decides every claim at once, and plain code catches wrong citations and old values the model might miss.");


  // ---------- Fast check in the app (screens) ----------
  s = pres.addSlide({ masterName: "Content", sectionTitle: "Solution" });
  s.addText("Fast check in the app: paste, check, read the proof", { placeholder: "title" });
  trio(s, "01_fast_results.jpg", "2 · every claim marked, with time & cost", "00_home.jpg", "1 · paste any answer", "02_fast_cards.jpg", "3 · clause, evidence, scores",
    "Struck-through = FALSE, underlined = TRUE. The four-step timeline shows exactly where the 18 s and the $0.001 went.");
  s.addNotes("This is the real app. Paste an answer and press Ctrl+Enter. Every claim is marked inline, the timeline shows each step's time and cost, and every card gives the clause, the amendment change and the retrieval scores.");

  // ---------- 6. Deep check ----------
  s = pres.addSlide({ masterName: "Content", sectionTitle: "Solution" });
  s.addText([{ text: "Deep check: an agent that researches,", options: { breakLine: true } }, { text: "and asks when you may be wrong" }], { placeholder: "title" });
  const tools = [[I.search, "search_policies", "hybrid search, any wording"], [I.file, "get_clause", "one clause and its amendment history"],
    [I.book, "read_policy", "read a whole policy"], [I.shield, "check_claim_rules", "our code checks, as a tool"],
    [I.msg, "ask_user", "pause and ask you a question"], [I.check, "submit_verdicts", "then the same guards run"]];
  tools.forEach(([img, h, b], i) => {
    const y = 1.45 + i * 0.6;
    badge(s, img, 0.6, y, 0.44, i === 4 ? HEX.clay : HEX.ink, h + " icon");
    T(s, h, { x: 1.2, y: y - 0.02, w: 3.2, h: 0.26, fontSize: 13, bold: true, fontFace: "Courier New" });
    T(s, b, { x: 1.2, y: y + 0.23, w: 3.2, h: 0.22, fontSize: 11, color: HEX.slate });
  });
  s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 4.75, y: 1.45, w: 4.65, h: 3.4, rectRadius: 0.14, fill: { color: "FFFFFF" }, line: { color: HEX.clay, width: 2 }, objectName: "question card" });
  T(s, "THE AGENT ASKS", { x: 5.05, y: 1.65, w: 4, h: 0.25, fontSize: 10, bold: true, color: HEX.clay, charSpacing: 2 });
  T(s, "“Two of your figures look like pre-amendment values: late registration is now USD 40 (A1), and the library fine is now USD 0.50 (A6). Where did your figures come from?”",
    { x: 5.05, y: 1.95, w: 4.1, h: 1.2, fontSize: 14, fontFace: "Cambria", italic: true, valign: "top" });
  ["I used an older version", "I meant before the change", "Typo: USD 40 / 0.50"].forEach((o, i) => {
    const x = 5.05 + (i % 2) * 2.05, y = 3.22 + Math.floor(i / 2) * 0.48;
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w: 1.95, h: 0.38, rectRadius: 0.08, fill: { color: HEX.paper }, line: { color: HEX.stone, width: 1 }, objectName: "option " + (i + 1) });
    T(s, o, { x, y, w: 1.95, h: 0.38, fontSize: 10.5, align: "center", valign: "middle" });
  });
  T(s, "Your answer goes into the explanation. The verdict still follows the current policy.", { x: 5.05, y: 4.25, w: 4.1, h: 0.42, fontSize: 10.5, color: HEX.slate, valign: "top" });
  s.addNotes("Deep check hands DeepSeek six tools. It searches as many times as it needs, runs our rule checks as a tool, and when a fact looks misremembered it asks the user, live in the UI, like a colleague would.");


  // ---------- Deep check live (screens) ----------
  s = pres.addSlide({ masterName: "Content", sectionTitle: "Solution" });
  s.addText("Deep check, live: watch it think, and it asks you", { placeholder: "title" });
  trio(s, "05_deep_board.jpg", "phases · claim board · thought & action log", "06_deep_question.jpg", "it asks about old values", "07_deep_done.jpg", "done: 5 turns, 15 tool calls",
    "The stepper moves Plan → Research → Rule check → Ask you → Decide → Guards while each claim card fills in.");
  s.addNotes("Here the agent is mid-run: it has searched, read clauses and run our rule checks, then paused to ask whether the user used an older version of the policy. After the answer it submits, and the same guards as fast check run.");

  // ---------- 7. Why deep costs more ----------
  pres.addSection({ title: "Trade-off" });
  s = pres.addSlide({ masterName: "Content", sectionTitle: "Trade-off" });
  s.addText("Why deep check costs more, and when it's worth it", { placeholder: "title" });
  const metricChart = (title, vals, fmt, x, name) => s.addChart(pres.charts.BAR,
    [{ name: title, labels: ["Fast check", "Deep check"], values: vals }], {
    x, y: 1.45, w: 2.2, h: 3.45, barDir: "col", chartColors: [HEX.clay, HEX.ink], barGapWidthPct: 60,
    showValue: true, dataLabelPosition: "outEnd", dataLabelColor: HEX.ink, dataLabelFontSize: 12, dataLabelFontFace: "+mn-lt",
    dataLabelFormatCode: fmt, catAxisLabelColor: HEX.slate, catAxisLabelFontSize: 12, catAxisLabelFontFace: "+mn-lt",
    valAxisHidden: true, valAxisMinVal: 0, valGridLine: { style: "none" }, catGridLine: { style: "none" }, showLegend: false,
    showTitle: true, title, titleFontSize: 13, titleColor: HEX.ink, titleFontFace: "+mn-lt",
    objectName: name, altText: title + ", fast versus deep check",
  });
  metricChart("US cents per answer", [N.fast_cents || 0.15, N.deep_cents || 0.27], '0.00"¢"', 0.6, "cost per answer chart");
  metricChart("Seconds per answer", [N.fast_secs || 10, N.deep_secs || 28], '0.0" s"', 2.95, "seconds per answer chart");
  const why = [[I.refresh, "It thinks in loops", `About ${N.deep_turns || 4} model turns and ${N.deep_tools || 9} tool calls per answer, instead of one call.`],
    [I.eye, "It re-reads as it goes", "Every turn resends the conversation so far, so it uses more tokens."],
    [I.msg, "It can wait for you", "A question pauses the run until you answer. That's the point of it."]];
  why.forEach(([img, h, b], i) => {
    const y = 1.5 + i * 0.95;
    badge(s, img, 5.55, y, 0.48, HEX.clay, h + " icon");
    T(s, h, { x: 6.2, y: y - 0.02, w: 3.2, h: 0.3, fontSize: 14, bold: true, fontFace: "Cambria" });
    T(s, b, { x: 6.2, y: y + 0.28, w: 3.2, h: 0.55, fontSize: 11, color: HEX.slate, valign: "top" });
  });
  T(s, [{ text: "Use fast", options: { bold: true, color: HEX.clay } }, { text: " for volume and live judging. " },
    { text: "Use deep", options: { bold: true } }, { text: " when you need to see the reasoning, or to catch what the user misremembered." }],
    { x: 5.55, y: 4.42, w: 3.85, h: 0.6, fontSize: 11.5, color: HEX.ink });
  s.addNotes("This is the honest trade-off. Both modes are accurate. Deep check costs about twice as much and takes about three times as long, because it loops: search, read, check, sometimes ask. You pay for transparency and conversation, not for accuracy.");


  // ---------- How we tested ----------
  s = pres.addSlide({ masterName: "Content", sectionTitle: "Proof" });
  s.addText([{ text: "How we tested:", options: { breakLine: true } }, { text: "official labels, end to end, in both modes" }], { placeholder: "title" });
  [["1", "The data", "20 practice answers with 84 hand-labelled claims (49 true, 35 false) from the challenge pack."],
   ["2", "The run", "Every answer goes through the same live pipeline as the UI, five at a time, in each mode."],
   ["3", "The bar", "The verdict must match, and the cited clause must be an accepted one (e.g. 14.9 or A12)."],
   ["4", "The rule", "Fix generally, never per item. Two misses on run 1 were extra words like “only”; one general rule fixed both."]]
    .forEach(([n, h, b], i) => {
      const y = 1.45 + i * 0.9;
      s.addShape(pres.shapes.OVAL, { x: 0.6, y, w: 0.42, h: 0.42, fill: { color: HEX.clay }, line: { color: HEX.clay }, objectName: "step " + n });
      T(s, n, { x: 0.6, y, w: 0.42, h: 0.42, fontSize: 14, bold: true, color: "FFFFFF", align: "center", valign: "middle" });
      T(s, h, { x: 1.2, y: y - 0.03, w: 3.5, h: 0.3, fontSize: 14, bold: true, fontFace: "Cambria" });
      T(s, b, { x: 1.2, y: y + 0.27, w: 3.55, h: 0.55, fontSize: 11, color: HEX.slate, valign: "top" });
    });
  const hd = (t) => ({ text: t, options: { bold: true, color: "FFFFFF", fill: { color: HEX.ink }, fontSize: 11 } });
  const rowsT = [
    ["Run 1 · fast · deepseek-v4-flash", "98.8%", "83 / 84"],
    ["Run 1 · fast · glm-5.3-flash", "98.8%", "83 / 84"],
    ["Run 2 · fast (general rule added)", "100%", "84 / 84"],
    ["Run 2 · deep (agent, no questions)", "100%", "84 / 84"],
    ["Provider outage (mistral down)", "pass", "auto fallback"],
    ["Free-form judge-style paragraph", "pass", "6 / 6 claims"],
  ];
  s.addTable([[hd("Test"), hd("Score"), hd("Detail")], ...rowsT.map((r, i) => r.map((c, j) => ({ text: c, options: {
      fontSize: 11, color: j === 1 && (c === "100%" || c === "pass") ? HEX.clay : HEX.ink, bold: j === 1, fill: { color: i % 2 ? HEX.paper : "FFFFFF" } } })))],
    { x: 5.0, y: 1.45, w: 4.4, colW: [2.55, 0.75, 1.1], rowH: 0.42, border: { type: "solid", color: HEX.sand, pt: 0.75 }, fontFace: "Calibri", valign: "middle", margin: [0, 0.08, 0, 0.08], objectName: "test log table" });
  T(s, "Scored by app/evaluate.py · rerun live from the Eval tab", { x: 5.0, y: 4.55, w: 4.4, h: 0.3, fontSize: 10.5, color: HEX.slate });
  s.addNotes("This is how we know it works. We used the official labelled practice set and ran it end to end through the real pipeline. A claim only counts if the verdict and the clause are both right. The first run scored 98.8 percent; the two misses were claims with an extra qualifier, so we added one general rule rather than patching those items. Then both modes hit 100 percent. We also tested a provider outage and free-form paragraphs.");

  // ---------- Results ----------
  pres.addSection({ title: "Proof" });
  s = pres.addSlide({ masterName: "Content", sectionTitle: "Proof" });
  s.addText("100% on all 84 practice claims, in both modes", { placeholder: "title" });
  [["100%", "verdict accuracy", "fast and deep"], ["100%", "correct clause cited", "including amendments"], ["4 / 4", "error types caught", "value · invented · section · superseded"], [N.fast_cost_20 || "$0.03", "to check all 20 answers", "fast check, real CAIMEX cost"]]
    .forEach(([n, l, sub], i) => {
      const x = 0.6 + i * 2.25;
      card(s, x, 1.55, 2.05, 2.45, i === 0 ? HEX.ink : "FFFFFF", "stat card " + (i + 1));
      T(s, n, { x: x + 0.2, y: 1.8, w: 1.75, h: 0.8, fontSize: 36, bold: true, fontFace: "Cambria", color: i === 0 ? "FFFFFF" : HEX.clay });
      T(s, l, { x: x + 0.2, y: 2.68, w: 1.7, h: 0.55, fontSize: 13, bold: true, color: i === 0 ? "FFFFFF" : HEX.ink, valign: "top" });
      T(s, sub, { x: x + 0.2, y: 3.3, w: 1.7, h: 0.55, fontSize: 10.5, color: i === 0 ? HEX.stone : HEX.slate, valign: "top" });
    });
  T(s, [{ text: "Measured with the official practice_items.jsonl / practice_labels.csv. Rerun any time from the Eval tab, or with:", options: { breakLine: true } },
    { text: "python -m app.evaluate deepseek-v4-flash ask|agent", options: { fontFace: "Courier New", color: HEX.ink } }],
    { x: 0.6, y: 4.3, w: 8.8, h: 0.55, fontSize: 11, color: HEX.slate, paraSpaceBefore: 2 });
  s.addNotes("Proof, not promises. Both modes score 100 percent on verdicts and on citing the right clause. The judges can rerun this live from the Eval tab.");


  // ---------- Powered by CAIMEX ----------
  s = pres.addSlide({ masterName: "Content", sectionTitle: "Proof" });
  s.addText("Powered by CAIMEX, end to end", { placeholder: "title" });
  [[I.cpu, "Chat + tool calls", "deepseek-v4-flash verifies claims and runs the agent. glm-5.3-flash is the fallback."],
   [I.layers, "Embeddings", "bge-m3 (1024-d) turns all 194 clauses and every claim into vectors."],
   [I.search, "Rerank", "bge-reranker-v2-m3 picks the best clauses from the hybrid search."],
   [I.shield, "Platform features", "fallback_models for outages, real cost headers, and one key kept on the server."]]
    .forEach(([img, h, b], i) => {
      const x = 0.6 + (i % 2) * 2.95, y = 1.45 + Math.floor(i / 2) * 1.75;
      card(s, x, y, 2.75, 1.6, "FFFFFF", "caimex card " + (i + 1));
      badge(s, img, x + 0.22, y + 0.2, 0.48, HEX.clay, h + " icon");
      T(s, h, { x: x + 0.82, y: y + 0.27, w: 1.85, h: 0.35, fontSize: 14, bold: true, fontFace: "Cambria" });
      T(s, b, { x: x + 0.22, y: y + 0.78, w: 2.35, h: 0.75, fontSize: 11, color: HEX.slate, valign: "top" });
    });
  [["$0.0018", "to embed all 14 policies"], [N.fast_cost_20 || "$0.02", "to fast-check all 20 practice answers"], ["4", "CAIMEX model types in one app"]]
    .forEach(([n, l], i) => {
      const y = 1.45 + i * 1.17;
      card(s, 6.6, y, 2.8, 1.03, i === 0 ? HEX.ink : "FFFFFF", "caimex stat " + (i + 1));
      T(s, n, { x: 6.82, y: y + 0.1, w: 2.4, h: 0.5, fontSize: 26, bold: true, fontFace: "Cambria", color: i === 0 ? "FFFFFF" : HEX.clay });
      T(s, l, { x: 6.82, y: y + 0.6, w: 2.4, h: 0.3, fontSize: 11, color: i === 0 ? HEX.stone : HEX.slate });
    });
  s.addNotes("Everything AI in this app runs on CAIMEX: chat with tool calling, embeddings and reranking, plus platform features like fallback models and real cost headers. Embedding every policy cost less than a fifth of a cent.");

  // ---------- Trust ----------
  s = pres.addSlide({ masterName: "Content", sectionTitle: "Proof" });
  s.addText([{ text: "Nothing is hidden:", options: { breakLine: true } }, { text: "every verdict traces back to a clause" }], { placeholder: "title" });
  [[I.eye, "Live chain of thought", "Phase stepper, claim board and every tool call. Click any step for the exact prompt and raw JSON."],
   [I.book, "One click to the source", "Any clause number opens the full policy, scrolled to that clause, with its amendment."],
   [I.db, "Everything is stored", "Clauses, vectors and every run, with its full trace, are saved in SQLite. Replay any run from History."],
   [I.refresh, "Built to stay up", "CAIMEX fallback_models reroute around a provider outage. Costs come from CAIMEX's own headers."]]
    .forEach(([img, h, b], i) => {
      const x = 0.6 + (i % 2) * 4.5, y = 1.5 + Math.floor(i / 2) * 1.7;
      card(s, x, y, 4.3, 1.5, "FFFFFF", "trust card " + (i + 1));
      badge(s, img, x + 0.25, y + 0.25, 0.55, HEX.clay, h + " icon");
      T(s, h, { x: x + 1.0, y: y + 0.22, w: 3.1, h: 0.35, fontSize: 15, bold: true, fontFace: "Cambria" });
      T(s, b, { x: x + 1.0, y: y + 0.6, w: 3.1, h: 0.8, fontSize: 11.5, color: HEX.slate, valign: "top" });
    });
  s.addNotes("Trust comes from transparency. Judges can open any step, any clause and any past run. Show the Index tab embedding map if there's time.");


  // ---------- Under the hood (screens) ----------
  s = pres.addSlide({ masterName: "Content", sectionTitle: "Proof" });
  s.addText("Under the hood: the exact prompt, and the source", { placeholder: "title" });
  trio(s, "03_trace.jpg", "click any step: prompt, reasoning, raw JSON", "04_document.jpg", "click any clause: the full policy", "11_light.jpg", "light mode for projectors",
    "No black box: judges can read what DeepSeek was sent and why it decided, then jump to the clause itself.");
  s.addNotes("Click any pipeline step to see the exact prompt sent to CAIMEX, the model's reasoning and its raw JSON. Click any clause number to open the full policy at that clause. There is also a light theme for projectors.");

  // ---------- Explore the evidence (screens) ----------
  s = pres.addSlide({ masterName: "Content", sectionTitle: "Proof" });
  s.addText("Explore the evidence: index, search and eval", { placeholder: "title" });
  trio(s, "08_index.jpg", "embedding map + amendments applied", "09_search.jpg", "search: dense · BM25 · rerank", "10_eval.jpg", "eval tab: 100% live",
    "Every clause embedded with bge-m3 and stored in SQLite. The 12 amendments are applied before anything is checked.");
  s.addNotes("The Index tab shows the clause embeddings and the amendments as applied. Search shows the same retriever the checker uses, with every score. The Eval tab reruns the 84 labelled claims live: 100 percent.");

  // ---------- 10. Close ----------
  pres.addSection({ title: "Close" });
  s = pres.addSlide({ masterName: "Dark close", sectionTitle: "Close" });
  s.addText([{ text: "Every claim, checked", options: { breakLine: true } }, { text: "against the rule in force" }], { placeholder: "title" });
  s.addText("Scan and type any sentence: you get a verdict and its clause in seconds", { placeholder: "body" });
  s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 7.05, y: 0.75, w: 2.35, h: 2.75, rectRadius: 0.12, fill: { color: "FFFFFF" }, line: { color: "FFFFFF" }, objectName: "qr card" });
  s.addImage({ data: qr, x: 7.2, y: 0.9, w: 2.05, h: 2.05, objectName: "QR code to live app", altText: "QR code linking to " + APP_URL });
  T(s, "Try the live app", { x: 7.05, y: 3.05, w: 2.35, h: 0.3, fontSize: 13, bold: true, color: HEX.ink, align: "center" });
  T(s, "Team Swimming Elephants  ·  Tinevimbo Musingadi, Student @ HIT", { x: 0.6, y: 3.85, w: 8.8, h: 0.3, fontSize: 13, bold: true, color: HEX.clay });
  s.addImage({ data: I.burst, x: 0.6, y: 0.65, w: 0.7, h: 0.7, objectName: "logo mark", altText: "logo mark" });
  T(s, [{ text: "Next  ", options: { bold: true, color: HEX.clay } }, { text: "upload any policy PDF  ·  guardrail for student chatbots  ·  alerts when an amendment lands" }],
    { x: 0.6, y: 4.3, w: 8.8, h: 0.3, fontSize: 12, color: HEX.paper });
  T(s, "hallucination-hunt-iyxk.onrender.com", { x: 0.6, y: 4.72, w: 8.8, h: 0.3, fontSize: 12, color: HEX.stone, fontFace: "Courier New" });
  s.addNotes("Close on the promise, thank the judges on behalf of Swimming Elephants, leave the QR code up, and hand over to the judges: type anything, it's checked live.");

  await pres.writeFile({ fileName: OUT });
  await applyTheme(OUT, THEME);
  console.log("wrote", OUT);
})();
