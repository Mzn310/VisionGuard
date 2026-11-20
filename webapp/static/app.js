"use strict";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (x, d = 2) => (x * 100).toFixed(d) + "%";

let INFO = null;
let CATEGORIES = [];

/* ============================== theme ============================== */
const ICON_SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const ICON_MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
function applyThemeIcon() {
  const light = document.documentElement.dataset.theme === "light";
  $("#theme-toggle").innerHTML = light ? ICON_MOON : ICON_SUN;
}
$("#theme-toggle").addEventListener("click", () => {
  const light = document.documentElement.dataset.theme !== "light";
  if (light) document.documentElement.dataset.theme = "light";
  else delete document.documentElement.dataset.theme;
  try { localStorage.setItem("vg-theme", light ? "light" : "dark"); } catch (_) {}
  applyThemeIcon();
  if (typeof renderBatchSummary === "function") renderBatchSummary(); // chart colours follow the theme
});
applyThemeIcon();

/* ============================== tabs ============================== */
$$(".tab").forEach((t) =>
  t.addEventListener("click", () => {
    $$(".tab").forEach((x) => x.classList.toggle("active", x === t));
    $$(".panel").forEach((p) => p.classList.toggle("active", p.id === "tab-" + t.dataset.tab));
  })
);

function showTab(name) {
  $(`.tab[data-tab="${name}"]`).click();
}

/* ============================== lightbox ============================== */
const lightbox = $("#lightbox");
function openLightbox(src, caption) {
  $("img", lightbox).src = src;
  $("p", lightbox).textContent = caption || "";
  lightbox.hidden = false;
}
lightbox.addEventListener("click", () => (lightbox.hidden = true));
document.addEventListener("keydown", (e) => e.key === "Escape" && (lightbox.hidden = true));

/* ============================== settings ============================== */
const ctl = {
  category: $("#category"),
  conf: $("#conf"),
  sev: $("#sev"),
  iou: $("#iou"),
  roi: $("#use-roi"),
};
function settings() {
  return {
    category: ctl.category.value,
    conf: parseFloat(ctl.conf.value),
    severity_threshold: parseFloat(ctl.sev.value),
    iou: parseFloat(ctl.iou.value),
    use_roi: ctl.roi.checked,
  };
}
function syncLabels() {
  $("#conf-val").textContent = parseFloat(ctl.conf.value).toFixed(3);
  $("#sev-val").textContent = parseFloat(ctl.sev.value).toFixed(1) + "%";
  $("#iou-val").textContent = parseFloat(ctl.iou.value).toFixed(2);
}
let rerunTimer = null;
function scheduleRerun() {
  syncLabels();
  if (!inspectFile) return;
  clearTimeout(rerunTimer);
  rerunTimer = setTimeout(runInspect, 350);
}
["input", "change"].forEach((ev) => {
  ctl.conf.addEventListener(ev, scheduleRerun);
  ctl.sev.addEventListener(ev, scheduleRerun);
  ctl.iou.addEventListener(ev, scheduleRerun);
});
ctl.category.addEventListener("change", scheduleRerun);
ctl.roi.addEventListener("change", scheduleRerun);
$$(".chip[data-conf]").forEach((c) =>
  c.addEventListener("click", () => {
    ctl.conf.value = c.dataset.conf;
    scheduleRerun();
  })
);
syncLabels();

/* ============================== api ============================== */
async function api(path, fields) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  const res = await fetch(path, { method: "POST", body: fd });
  if (!res.ok) {
    let msg = res.status + " " + res.statusText;
    try { msg = (await res.json()).detail || msg; } catch (_) {}
    throw new Error(msg);
  }
  return res.json();
}

async function loadInfo() {
  const status = $("#status");
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const res = await fetch("/api/info");
      if (res.ok) {
        INFO = await res.json();
        break;
      }
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (!INFO) {
    status.textContent = "Server not reachable";
    status.className = "status err";
    return;
  }
  CATEGORIES = INFO.categories;
  status.textContent = `Models ready · ${INFO.device}`;
  status.className = "status ok";

  ctl.category.innerHTML =
    `<option value="auto">Auto (Product Classifier)</option>` +
    CATEGORIES.map((c) => `<option value="${c}">${c}</option>`).join("");

  renderAbout();
  updateButtons();
}

/* ============================== drop zones ============================== */
function setupDrop(zoneId, inputId, previewId, onFile) {
  const zone = $(zoneId), input = $(inputId), preview = $(previewId);
  const accept = (file, meta = null) => {
    if (!file || !file.type.startsWith("image/")) return;
    preview.src = URL.createObjectURL(file);
    preview.hidden = false;
    $(".drop-text", zone).hidden = true;
    onFile(file, meta);
  };
  input.addEventListener("change", () => accept(input.files[0]));
  zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("over"); });
  zone.addEventListener("dragleave", () => zone.classList.remove("over"));
  zone.addEventListener("drop", (e) => {
    e.preventDefault();
    zone.classList.remove("over");
    accept(e.dataTransfer.files[0]);
  });
  return accept;
}

let inspectFile = null;
let inspectMeta = null; // set when the image is one of the built-in test samples
let lightingFile = null;
const acceptInspect = setupDrop("#drop-inspect", "#file-inspect", "#preview-inspect", (f, meta) => {
  inspectFile = f;
  inspectMeta = meta;
  markActiveSample("#samples-inspect", meta);
  updateButtons();
  runInspect();
});
const acceptLighting = setupDrop("#drop-lighting", "#file-lighting", "#preview-lighting", (f, meta) => {
  lightingFile = f;
  markActiveSample("#samples-lighting", meta);
  updateButtons();
});

/* ============================== built-in test samples ============================== */
let SAMPLES = [];
const sampleFiles = new Map();

async function sampleFile(s) {
  if (!sampleFiles.has(s.file)) {
    const blob = await (await fetch("/static/samples/" + s.file)).blob();
    sampleFiles.set(s.file, new File([blob], s.file, { type: "image/webp" }));
  }
  return sampleFiles.get(s.file);
}

function markActiveSample(gridSel, meta) {
  $$(gridSel + " .sample").forEach((b) => b.classList.toggle("active", !!meta && b.dataset.file === meta.file));
}

function renderSampleGrid(gridSel, onPick) {
  const grid = $(gridSel);
  grid.innerHTML = SAMPLES.map(
    (s) => `<button class="sample" data-file="${esc(s.file)}" data-truth="${s.truth}"
      title="${esc(s.category)} · ${s.truth === "Good" ? "good" : esc(s.defect_type.replace(/_/g, " "))}">
      <img src="/static/samples/thumbs/${esc(s.file.replace(/\.webp$/, ".jpg"))}" alt="${esc(s.category)}" loading="lazy">
      <i class="${s.truth === "Good" ? "g" : "d"}"></i></button>`
  ).join("");
  $$(".sample", grid).forEach((b) =>
    b.addEventListener("click", async () => {
      const s = SAMPLES.find((x) => x.file === b.dataset.file);
      onPick(await sampleFile(s), s);
    })
  );
}

$$(".chip[data-filter]").forEach((c) =>
  c.addEventListener("click", () => {
    $$(".chip[data-filter]").forEach((x) => x.classList.toggle("on", x === c));
    $$("#samples-inspect .sample").forEach((b) =>
      b.classList.toggle("hidden", c.dataset.filter !== "all" && b.dataset.truth !== c.dataset.filter)
    );
  })
);

async function loadSamples() {
  try {
    const res = await fetch("/static/samples/samples.json");
    if (!res.ok) throw new Error(res.status);
    SAMPLES = (await res.json()).samples;
  } catch (_) {
    SAMPLES = [];
  }
  renderSampleGrid("#samples-inspect", (f, s) => {
    ctl.category.value = "auto"; // let the classifier choose, so both models are tested
    acceptInspect(f, s);
  });
  renderSampleGrid("#samples-lighting", (f, s) => acceptLighting(f, s));
  $("#load-samples").disabled = SAMPLES.length === 0;
}

function updateButtons() {
  $("#run-inspect").disabled = !INFO || !inspectFile;
  $("#run-lighting").disabled = !INFO || !lightingFile;
  $("#run-batch").disabled = !INFO || batch.length === 0 || batchRunning;
  $("#csv-batch").disabled = !batch.some((r) => r.result);
}

/* ============================== inspect ============================== */
$("#run-inspect").addEventListener("click", runInspect);
let inspectSeq = 0;

async function runInspect() {
  if (!INFO || !inspectFile) return;
  const seq = ++inspectSeq;
  const box = $("#results-inspect");
  const prev = box.querySelector(".verdict");
  if (!prev) box.innerHTML = `<div class="card"><span class="spinner"></span>Running pipeline…</div>`;
  else box.style.opacity = 0.6;
  try {
    const out = await api("/api/inspect", { file: inspectFile, ...settings() });
    if (seq !== inspectSeq) return; // a newer request superseded this one
    renderInspect(out);
  } catch (e) {
    if (seq !== inspectSeq) return;
    box.innerHTML = `<div class="error">Inspection failed: ${esc(e.message)}</div>`;
  } finally {
    if (seq === inspectSeq) box.style.opacity = 1;
  }
}

function sevBadge(s) {
  return `<span class="badge ${s.toLowerCase()}">${esc(s)}</span>`;
}
function decBadge(d) {
  return `<span class="badge ${d === "PASS" ? "pass" : "reject"}">${d}</span>`;
}

function expectLine(r) {
  const s = inspectMeta;
  if (!s) return "";
  const expected = s.truth === "Good" ? "PASS" : "REJECT";
  const decOk = r.Decision === expected;
  const catOk = r["Product Category"] === s.category;
  const mark = (ok) => (ok ? '<span class="ok-cell">✓</span>' : '<span class="bad-cell">✗</span>');
  const truth = s.truth === "Good" ? "good" : `defective · ${esc(s.defect_type.replace(/_/g, " "))}`;
  return `<div class="expect">Test sample <b>${esc(s.category)} — ${truth}</b> (never seen in training) ·
    expected <b>${expected}</b> ${mark(decOk)} · category ${mark(catOk)}</div>`;
}

function renderInspect(out) {
  const r = out.report;
  const pass = r.Decision === "PASS";
  const cls = out.classification;
  const imgs = out.images;

  const verdict = `
    <div class="verdict ${pass ? "pass" : "reject"}">
      <div class="big">${r.Decision}</div>
      <div class="meta">
        <div><span>Category</span><b>${esc(r["Product Category"])}</b></div>
        <div><span>Severity</span><b>${esc(r.Severity)}</b></div>
        <div><span>Affected area</span><b>${r["Affected Area (%)"].toFixed(2)}%</b></div>
        <div><span>Max confidence</span><b>${r["Confidence (%)"].toFixed(2)}%</b></div>
        <div><span>Defect regions</span><b>${r["Defect Regions"]}</b></div>
        <div><span>Time</span><b>${out.ms} ms</b></div>
      </div>
      ${expectLine(r)}
    </div>`;

  const gallery = [
    ["original", "Original", `${out.image_size[0]}×${out.image_size[1]} px`],
    ["yolo_mask", "YOLO defect mask", "all detections ≥ threshold (red)"],
    ["roi", "Inspection area (ROI)", `${r["Inspection Area (%)"]}% of image (green)`],
    ["final_mask", "Final defect area", `defect ∩ ROI · ${r["Affected Area (%)"].toFixed(2)}% coverage`],
    ["result", "Result", "overlay + boxes + confidence"],
  ]
    .map(([k, t, s]) => `<figure data-k="${k}"><img src="${imgs[k]}" alt="${t}"><figcaption><b>${t}</b><span>${s}</span></figcaption></figure>`)
    .join("");

  const reportRows = Object.entries(r)
    .map(([k, v]) => {
      let val = esc(v);
      if (k === "Decision") val = decBadge(v);
      if (k === "Severity") val = sevBadge(v);
      return `<tr><td>${esc(k)}</td><td>${val}</td></tr>`;
    })
    .join("");

  let clsHtml = `<p class="hint">Category chosen manually — classifier not used for the ROI.</p>`;
  if (cls) {
    clsHtml = `<div class="bars">${cls.top
      .map((t, i) => `<div class="bar ${i === 0 ? "top" : ""}"><span>${esc(t.category)}</span><div class="track"><div class="fill" style="width:${(t.prob * 100).toFixed(1)}%"></div></div><span class="num">${pct(t.prob, 1)}</span></div>`)
      .join("")}</div><p class="hint">YOLO11s-cls at 224 px · ${cls.ms} ms</p>`;
  }

  const dets = out.detections.length
    ? `<table><thead><tr><th>#</th><th>Confidence</th><th>Box (x1,y1,x2,y2)</th><th>Mask px</th><th>Inside ROI px</th></tr></thead><tbody>${out.detections
        .map((d) => `<tr><td>${d.id}</td><td>${(d.conf * 100).toFixed(2)}%</td><td><code>${d.box.join(", ")}</code></td><td>${d.mask_px.toLocaleString()}</td><td>${d.inside_roi_px.toLocaleString()}</td></tr>`)
        .join("")}</tbody></table>`
    : `<p class="hint">No detection at or above the threshold. Highest raw confidence on this image: <b>${(out.max_conf_any * 100).toFixed(2)}%</b>.</p>`;

  $("#results-inspect").innerHTML = `
    ${verdict}
    <div class="card"><div class="gallery">${gallery}</div></div>
    <div class="grid-2">
      <div class="card"><h3>Inspection report</h3><table class="kv">${reportRows}</table>
        <p style="margin-top:12px"><button class="ghost" id="dl-json">Download report (JSON)</button></p></div>
      <div class="card"><h3>Product classifier</h3>${clsHtml}</div>
    </div>
    <div class="card"><h3>Detections <span class="muted">(threshold ${out.settings.conf.toFixed(3)} · raw max ${(out.max_conf_any * 100).toFixed(2)}%)</span></h3>${dets}</div>`;

  $$("#results-inspect figure").forEach((f) =>
    f.addEventListener("click", () => openLightbox($("img", f).src, $("figcaption b", f).textContent))
  );
  $("#dl-json").addEventListener("click", () => {
    const { images, ...rest } = out;
    download(`visionguard_${(out.filename || "report").replace(/\.[^.]+$/, "")}.json`, JSON.stringify(rest, null, 2), "application/json");
  });
}

function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ============================== lighting ============================== */
$("#run-lighting").addEventListener("click", async () => {
  if (!lightingFile) return;
  const box = $("#results-lighting");
  box.innerHTML = `<div class="card"><span class="spinner"></span>Running 5 lighting variants…</div>`;
  try {
    const out = await api("/api/lighting", { file: lightingFile, ...settings() });
    const cards = out.rows
      .map(
        (r) => `<div class="variant">
        <img src="${r.image}" alt="${esc(r.variant)}">
        <div class="body">
          <div class="row"><b>${esc(r.variant)}</b>${decBadge(r.decision)}</div>
          <div class="row"><span>Severity</span>${sevBadge(r.severity)}</div>
          <div class="row"><span>Confidence</span><b>${r.confidence.toFixed(2)}%</b></div>
          <div class="row"><span>Raw max conf</span><b>${(r.max_conf_any * 100).toFixed(2)}%</b></div>
          <div class="row"><span>Coverage</span><b>${r.coverage.toFixed(2)}%</b></div>
          <div class="row"><span>Regions</span><b>${r.regions}</b></div>
          <div class="row"><span>Classifier</span><b>${esc(r.classifier)} · ${r.classifier_conf.toFixed(1)}%</b></div>
        </div></div>`
      )
      .join("");
    box.innerHTML = `
      <div class="verdict ${out.consistent ? "pass" : "reject"}">
        <div class="big">${out.consistent ? "CONSISTENT" : "INCONSISTENT"}</div>
        <div class="meta"><div><span>Category used for ROI</span><b>${esc(out.category)}</b></div>
        <div><span>Decisions</span><b>${out.rows.map((r) => r.decision[0]).join(" · ")}</b></div></div>
      </div>
      <div class="card"><div class="variants">${cards}</div></div>`;
    $$("#results-lighting .variant img").forEach((im) => im.addEventListener("click", () => openLightbox(im.src, im.alt)));
  } catch (e) {
    box.innerHTML = `<div class="error">Lighting test failed: ${esc(e.message)}</div>`;
  }
});

/* ============================== batch ============================== */
const DEFECT_WORDS = [
  "broken_large", "broken_small", "contamination", "bent_wire", "cable_swap", "combined", "cut_inner_insulation",
  "cut_outer_insulation", "missing_cable", "missing_wire", "poke_insulation", "crack", "faulty_imprint", "poke",
  "scratch", "squeeze", "color", "cut", "hole", "metal_contamination", "thread", "bent", "broken", "glue",
  "gray_stroke", "fold", "flip", "pill_type", "manipulated_front", "scratch_head", "scratch_neck", "thread_side",
  "thread_top", "glue_strip", "oil", "rough", "damaged_case", "misplaced", "liquid", "defective", "broken_teeth",
  "fabric_border", "fabric_interior", "split_teeth", "squeezed_teeth", "bent_lead", "cut_lead", "print", "defect", "bad", "ng",
];

let batch = [];
let batchRunning = false;

function guessCategory(path) {
  const p = path.toLowerCase().replace(/\\/g, "/");
  const segs = p.split("/");
  const name = segs[segs.length - 1].replace(/^hardneg_/, "");
  const sorted = [...CATEGORIES].sort((a, b) => b.length - a.length);
  for (const c of sorted) if (name.startsWith(c + "_")) return c;
  for (const c of sorted) if (segs.slice(0, -1).includes(c)) return c;
  return "";
}
function guessTruth(path) {
  const p = path.toLowerCase().replace(/\\/g, "/");
  if (/(^|[\/_\-.])(good|ok|normal)([\/_\-.]|$)/.test(p) || p.includes("hardneg_")) return "Good";
  const tokens = p.split(/[\/.]/);
  for (const t of tokens) {
    for (const w of DEFECT_WORDS) {
      if (t === w || t.includes("_" + w + "_") || t.startsWith(w + "_") || t.endsWith("_" + w)) return "Defective";
    }
  }
  if (p.includes("/test/") || p.includes("/ground_truth/")) return "Defective";
  return "";
}

function addBatchFiles(files) {
  for (const f of files) {
    if (!f.type.startsWith("image/")) continue;
    const path = f.webkitRelativePath || f.name;
    if (path.toLowerCase().includes("ground_truth/")) continue; // skip MVTec masks
    if (/_mask\.png$/i.test(path)) continue;
    batch.push({ file: f, path, trueCat: guessCategory(path), truth: guessTruth(path), result: null, thumb: URL.createObjectURL(f) });
  }
  renderBatchTable();
  updateButtons();
}
$("#load-samples").addEventListener("click", async () => {
  if (batchRunning || !SAMPLES.length) return;
  const btn = $("#load-samples");
  btn.disabled = true;
  const have = new Set(batch.map((r) => r.path));
  for (const s of SAMPLES) {
    const path = "samples/" + s.file;
    if (have.has(path)) continue;
    const f = await sampleFile(s);
    batch.push({ file: f, path, trueCat: s.category, truth: s.truth, result: null, meta: s,
                 thumb: "/static/samples/thumbs/" + s.file.replace(/\.webp$/, ".jpg") });
  }
  btn.disabled = false;
  renderBatchTable();
  updateButtons();
});
$("#file-batch").addEventListener("change", (e) => { addBatchFiles(e.target.files); e.target.value = ""; });
$("#dir-batch").addEventListener("change", (e) => { addBatchFiles(e.target.files); e.target.value = ""; });
$("#clear-batch").addEventListener("click", () => {
  if (batchRunning) return;
  batch.forEach((r) => r.thumb.startsWith("blob:") && URL.revokeObjectURL(r.thumb));
  batch = [];
  renderBatchTable();
  $("#batch-summary").hidden = true;
  updateButtons();
});

function batchThreshold() {
  return parseFloat($("#batch-thr").value);
}
function decisionAt(r, thr) {
  return r.result.max_conf_any >= thr ? "REJECT" : "PASS";
}

function renderBatchTable() {
  const tbody = $("#batch-table tbody");
  if (!batch.length) {
    tbody.innerHTML = `<tr class="placeholder"><td colspan="10">No images added yet.</td></tr>`;
    return;
  }
  const thr = batchThreshold();
  const catOpts = (sel) => `<option value="">?</option>` + CATEGORIES.map((c) => `<option ${c === sel ? "selected" : ""}>${c}</option>`).join("");
  tbody.innerHTML = batch
    .map((r, i) => {
      const res = r.result;
      let pred = "", maxc = "", dec = "", sev = "", cov = "", ok = "";
      if (res && res.error) {
        pred = `<span class="bad-cell">error</span>`;
        ok = `<span class="muted">${esc(res.error)}</span>`;
      } else if (res) {
        const pc = res.report["Product Category"];
        const catOk = r.trueCat ? pc === r.trueCat : null;
        pred = `${esc(pc)} <span class="muted">${res.classification ? pct(res.classification.top1_conf, 1) : ""}</span>${catOk === false ? ' <span class="bad-cell">✗</span>' : ""}`;
        maxc = (res.max_conf_any * 100).toFixed(2) + "%";
        const d = decisionAt(r, thr);
        dec = decBadge(d);
        sev = sevBadge(res.report.Severity);
        cov = res.report["Affected Area (%)"].toFixed(2) + "%";
        if (r.truth) {
          const expected = r.truth === "Good" ? "PASS" : "REJECT";
          ok = d === expected ? `<span class="ok-cell">✓ ${r.truth === "Good" ? "TN" : "TP"}</span>` : `<span class="bad-cell">✗ ${r.truth === "Good" ? "FP" : "FN"}</span>`;
        } else ok = `<span class="muted">—</span>`;
      }
      return `<tr data-i="${i}">
        <td><img class="thumb" src="${r.thumb}" alt="" title="Open in Inspect"></td>
        <td class="file" title="${esc(r.path)}">${esc(r.path)}</td>
        <td><select data-f="trueCat">${catOpts(r.trueCat)}</select></td>
        <td>${pred}</td>
        <td><select data-f="truth"><option value="">?</option><option ${r.truth === "Good" ? "selected" : ""}>Good</option><option ${r.truth === "Defective" ? "selected" : ""}>Defective</option></select></td>
        <td>${maxc}</td><td>${dec}</td><td>${sev}</td><td>${cov}</td><td>${ok}</td></tr>`;
    })
    .join("");

  $$("#batch-table select").forEach((s) =>
    s.addEventListener("change", () => {
      const i = +s.closest("tr").dataset.i;
      batch[i][s.dataset.f] = s.value;
      renderBatchTable();
      renderBatchSummary();
    })
  );
  $$("#batch-table img.thumb").forEach((im) =>
    im.addEventListener("click", () => {
      const r = batch[+im.closest("tr").dataset.i];
      ctl.category.value = r.meta ? "auto" : r.trueCat || "auto";
      showTab("inspect");
      acceptInspect(r.file, r.meta || null);
    })
  );
}

$("#run-batch").addEventListener("click", async () => {
  if (batchRunning) return;
  batchRunning = true;
  updateButtons();
  const s = settings();
  const prog = $("#batch-progress");
  prog.hidden = false;
  const todo = batch.filter((r) => !r.result || r.result.error);
  let done = 0;
  const t0 = performance.now();
  for (const r of todo) {
    $("span", prog).textContent = `Processing ${done + 1} / ${todo.length} · ${r.path}`;
    try {
      r.result = await api("/api/inspect", { file: r.file, ...s, with_images: false });
    } catch (e) {
      r.result = { error: e.message };
    }
    done++;
    $("div", prog).style.width = (done / todo.length) * 100 + "%";
    if (done % 5 === 0 || done === todo.length) {
      renderBatchTable();
      renderBatchSummary();
    }
  }
  const secs = ((performance.now() - t0) / 1000).toFixed(1);
  $("span", prog).textContent = `Done · ${todo.length} images in ${secs} s`;
  batchRunning = false;
  renderBatchTable();
  renderBatchSummary();
  updateButtons();
});

$("#batch-thr").addEventListener("input", () => {
  $("#batch-thr-val").textContent = batchThreshold().toFixed(3);
  renderBatchTable();
  renderBatchSummary();
});

function qcCounts(rows, thr) {
  let TP = 0, TN = 0, FP = 0, FN = 0;
  for (const r of rows) {
    const pred = r.result.max_conf_any >= thr;
    const gt = r.truth === "Defective";
    if (gt && pred) TP++;
    else if (!gt && !pred) TN++;
    else if (!gt && pred) FP++;
    else FN++;
  }
  const n = TP + TN + FP + FN;
  const precision = TP + FP ? TP / (TP + FP) : 0;
  const recall = TP + FN ? TP / (TP + FN) : 0;
  const specificity = TN + FP ? TN / (TN + FP) : 0;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { TP, TN, FP, FN, n, accuracy: n ? (TP + TN) / n : 0, precision, recall, specificity, f1 };
}

function renderBatchSummary() {
  const done = batch.filter((r) => r.result && !r.result.error);
  if (!done.length) return;
  $("#batch-summary").hidden = false;
  const thr = batchThreshold();
  const labeled = done.filter((r) => r.truth);

  // --- QC metrics
  if (labeled.length) {
    const m = qcCounts(labeled, thr);
    $("#sum-thr").textContent = `· ${labeled.length} labeled images`;
    $("#cm").innerHTML = `<div class="cm">
      <div class="h"></div><div class="h">Predicted REJECT</div><div class="h">Predicted PASS</div>
      <div class="h">Defective</div><div class="good">${m.TP}<small>TP</small></div><div class="bad">${m.FN}<small>FN · missed</small></div>
      <div class="h">Good</div><div class="bad">${m.FP}<small>FP · false alarm</small></div><div class="good">${m.TN}<small>TN</small></div></div>`;
    $("#qc-metrics").innerHTML = [
      ["Accuracy", m.accuracy], ["Precision", m.precision], ["Recall", m.recall], ["Specificity", m.specificity], ["F1", m.f1],
    ].map(([k, v]) => `<div class="kpi"><span>${k}</span><b>${pct(v)}</b></div>`).join("");
    renderSweep(labeled, thr);
  } else {
    $("#sum-thr").textContent = "";
    $("#cm").innerHTML = `<p class="hint">Set a ground truth (Good / Defective) on some rows to get QC metrics.</p>`;
    $("#qc-metrics").innerHTML = "";
    $("#sweep-chart").innerHTML = "";
    $("#sweep-best").textContent = "";
  }

  // --- classifier metrics
  const withCat = done.filter((r) => r.trueCat && r.result.classification);
  if (withCat.length) {
    const correct = withCat.filter((r) => r.result.report["Product Category"] === r.trueCat).length;
    const meanConf = withCat.reduce((a, r) => a + r.result.classification.top1_conf, 0) / withCat.length;
    $("#cls-metrics").innerHTML = `
      <div class="kpi"><span>Accuracy</span><b>${pct(correct / withCat.length)}</b></div>
      <div class="kpi"><span>Correct</span><b>${correct} / ${withCat.length}</b></div>
      <div class="kpi"><span>Mean confidence</span><b>${pct(meanConf)}</b></div>`;
  } else {
    $("#cls-metrics").innerHTML = `<p class="hint">Run with category “Auto” and set the true category on rows to score the classifier.</p>`;
  }
}

function renderSweep(rows, current) {
  const thrs = [];
  for (let t = 0.005; t <= 0.5001; t += 0.005) thrs.push(+t.toFixed(3));
  const data = thrs.map((t) => ({ t, ...qcCounts(rows, t) }));

  // Notebook rule: recall >= 95%, then best F1 (tie-break specificity)
  const eligible = data.filter((d) => d.recall >= 0.95);
  const best = eligible.length
    ? eligible.reduce((a, b) => (b.f1 > a.f1 || (b.f1 === a.f1 && b.specificity > a.specificity) ? b : a))
    : data.reduce((a, b) => (b.f1 > a.f1 ? b : a));

  const W = 560, H = 260, L = 40, R = 12, T = 12, B = 34;
  const x = (t) => L + ((t - 0.005) / (0.5 - 0.005)) * (W - L - R);
  const y = (v) => T + (1 - v) * (H - T - B);
  const css = getComputedStyle(document.documentElement);
  const series = [
    ["recall", css.getPropertyValue("--reject").trim(), "Recall"],
    ["specificity", css.getPropertyValue("--pass").trim(), "Specificity"],
    ["f1", css.getPropertyValue("--accent").trim(), "F1"],
  ];
  const paths = series
    .map(([k, c]) => `<path d="${data.map((d, i) => (i ? "L" : "M") + x(d.t).toFixed(1) + "," + y(d[k]).toFixed(1)).join("")}" fill="none" stroke="${c}" stroke-width="2"/>`)
    .join("");
  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="currentColor" opacity=".12"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end" font-size="10" fill="currentColor" opacity=".6">${v * 100}%</text>`)
    .join("");
  const xt = [0.005, 0.1, 0.2, 0.3, 0.4, 0.5]
    .map((t) => `<text x="${x(t)}" y="${H - 14}" text-anchor="middle" font-size="10" fill="currentColor" opacity=".6">${t}</text>`)
    .join("");
  const cur = Math.min(0.5, Math.max(0.005, current));
  $("#sweep-chart").innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Threshold sweep">
      ${grid}${xt}
      <text x="${(L + W - R) / 2}" y="${H - 1}" text-anchor="middle" font-size="10" fill="currentColor" opacity=".6">confidence threshold</text>
      <line x1="${x(best.t)}" x2="${x(best.t)}" y1="${T}" y2="${H - B}" stroke="currentColor" stroke-dasharray="3 3" opacity=".45"/>
      <line x1="${x(cur)}" x2="${x(cur)}" y1="${T}" y2="${H - B}" stroke="currentColor" opacity=".8"/>
      ${paths}
    </svg>
    <div class="legend">${series.map(([, c, n]) => `<span><i style="background:${c}"></i>${n}</span>`).join("")}<span>solid = current · dashed = recommended</span></div>`;
  $("#sweep-best").innerHTML = `Recommended threshold (${eligible.length ? "recall ≥ 95%, best F1" : "no threshold reaches 95% recall → best F1"}): <b>${best.t.toFixed(3)}</b> · recall ${pct(best.recall)} · specificity ${pct(best.specificity)} · F1 ${pct(best.f1)} <button class="chip" id="use-best">use</button>`;
  $("#use-best").addEventListener("click", () => {
    $("#batch-thr").value = best.t;
    $("#batch-thr").dispatchEvent(new Event("input"));
  });
}

$("#csv-batch").addEventListener("click", () => {
  const thr = batchThreshold();
  const head = ["file", "true_category", "pred_category", "classifier_conf", "ground_truth", "max_conf", "threshold", "decision", "severity", "coverage_pct", "regions", "correct"];
  const lines = [head.join(",")];
  for (const r of batch) {
    if (!r.result || r.result.error) continue;
    const res = r.result;
    const d = decisionAt(r, thr);
    const expected = r.truth ? (r.truth === "Good" ? "PASS" : "REJECT") : "";
    const row = [
      r.path, r.trueCat, res.report["Product Category"], res.classification ? res.classification.top1_conf.toFixed(4) : "",
      r.truth, res.max_conf_any.toFixed(5), thr, d, res.report.Severity, res.report["Affected Area (%)"],
      res.report["Defect Regions"], expected ? d === expected : "",
    ];
    lines.push(row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","));
  }
  download("visionguard_batch_report.csv", lines.join("\n"), "text/csv");
});

/* ============================== about ============================== */
function renderAbout() {
  const c = INFO.classifier, s = INFO.segmenter, d = INFO.defaults;
  $("#model-info").innerHTML = `<table class="kv">
    <tr><td>Device</td><td>${esc(INFO.device)}</td></tr>
    <tr><td>Classifier file</td><td><code>${esc(c.file)}</code></td></tr>
    <tr><td>Classifier</td><td>${esc(c.base)} · ${c.task} · ${Object.keys(c.classes).length} classes · ${c.imgsz} px</td></tr>
    <tr><td>Segmenter file</td><td><code>${esc(s.file)}</code></td></tr>
    <tr><td>Segmenter</td><td>${esc(s.base)} · ${s.task} · classes: ${esc(Object.values(s.classes).join(", "))} · ${s.imgsz} px</td></tr>
    <tr><td>Default confidence</td><td>${d.conf} (V4 locked) · V1 used ${d.v1_conf}</td></tr>
    <tr><td>Severity threshold</td><td>${d.severity_threshold}% of inspection area</td></tr>
    <tr><td>NMS IoU</td><td>${d.iou}</td></tr></table>`;
  $("#roi-info").innerHTML = `<table><thead><tr><th>Category</th><th>Inspection area strategy</th></tr></thead><tbody>${INFO.categories
    .map((k) => `<tr><td>${k}</td><td>${esc(INFO.roi_strategy[k])}</td></tr>`)
    .join("")}</tbody></table>`;
}

loadInfo();
loadSamples();
