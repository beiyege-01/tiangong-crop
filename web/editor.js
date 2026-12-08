
/* ══════════════════════════════════════════════════════════════════════
   状态
   ════════════════════════════════════════════════════════════════════ */
let config = null;
let loadId = 0;
let loading = false;
let saving = false;
let savingSettings = false;
let batchRunning = false;
const QUICK = ["1:1", "3:4", "4:3", "9:16", "16:9", "4:5"];
const HANDLE_RADIUS = 7;

const el = (id) => document.getElementById(id);
const viewport = el("viewport");
const canvas = el("canvas");
const ctx = canvas.getContext("2d");

const state = {
  meta: null, image: null,
  keepMaxSelection: localStorage.getItem("crop.keepMaxSelection") === "true",
  rect: { x: 0, y: 0, w: 1, h: 1 },
  scale: 1, ox: 0, oy: 0,
  drag: null, hover: null,
  file: "", folder: "",
};

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ══════════════════════════════════════════════════════════════════════
   比例与矩形（与 ComfyUI 节点、Python 端完全同一套规则）
   ════════════════════════════════════════════════════════════════════ */
function parseRatio(name, custom) {
  let text = name === "自定义" ? String(custom || "") : String(name || "");
  if (!text || text === "自由比例") return null;
  text = text.replaceAll("：", ":").replaceAll("/", ":").replaceAll("x", ":").replaceAll("X", ":");
  const parts = text.split(":").map((s) => s.trim());
  if (parts.length !== 2) return null;
  const rw = Number(parts[0]), rh = Number(parts[1]);
  if (!Number.isFinite(rw) || !Number.isFinite(rh) || rw <= 0 || rh <= 0) return null;
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const a = Math.round(rw * 10000), b = Math.round(rh * 10000);
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 1 || b < 1) return null;
  const g = gcd(a, b) || 1;
  return Math.max(a / g, b / g) <= 9999999999 ? [a / g, b / g] : null;
}

function ratioNow() {
  return parseRatio(el("ratio").value, el("custom").value);
}

function enforceRect(rect, iw, ih, ratio) {
  let x = Number(rect.x) || 0, y = Number(rect.y) || 0;
  let w = Math.max(1, Math.min(Math.round(Number(rect.w) || 1), iw));
  let h = Math.max(1, Math.min(Math.round(Number(rect.h) || 1), ih));
  if (ratio) {
    const [rw, rh] = ratio;
    const maxUnit = Math.floor(Math.min(iw / rw, ih / rh));
    if (maxUnit >= 1) {
      const units = clamp(Math.round(w / rw), 1, maxUnit);
      w = units * rw;
      h = units * rh;
    } else {
      w = Math.max(1, Math.min(w, Math.round(ih * rw / rh)));
      h = clamp(Math.round(w * rh / rw), 1, ih);
    }
  }
  x = Math.max(0, Math.min(Math.round(x), iw - w));
  y = Math.max(0, Math.min(Math.round(y), ih - h));
  return { x, y, w, h };
}

/* ══════════════════════════════════════════════════════════════════════
   视图
   ════════════════════════════════════════════════════════════════════ */
function iw() { return state.meta?.width || 0; }
function ih() { return state.meta?.height || 0; }
function toScreen(ix, iy) { return { x: state.ox + ix * state.scale, y: state.oy + iy * state.scale }; }
function toImage(sx, sy) { return { x: (sx - state.ox) / state.scale, y: (sy - state.oy) / state.scale }; }

function fitView() {
  if (!iw() || !ih()) return;
  const r = viewport.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return;
  state.scale = Math.min(r.width / iw(), r.height / ih()) * 0.94;
  state.ox = (r.width - iw() * state.scale) / 2;
  state.oy = (r.height - ih() * state.scale) / 2;
  draw();
}

function centerRect() {
  commit({ x: (iw() - state.rect.w) / 2, y: (ih() - state.rect.h) / 2, w: state.rect.w, h: state.rect.h });
}
function reflowToRatio() {
  const ratio = ratioNow();
  if (!ratio) return;
  const [rw, rh] = ratio;
  const cx = state.rect.x + state.rect.w / 2;
  const cy = state.rect.y + state.rect.h / 2;
  let w = Math.max(1, state.rect.w);
  let h = Math.round((w * rh) / rw);
  if (h > ih()) { h = ih(); w = Math.round((h * rw) / rh); }
  if (w > iw()) { w = iw(); h = Math.round((w * rh) / rw); }
  commit({ x: cx - w / 2, y: cy - h / 2, w, h });
}
function defaultRect() {
  const ratio = ratioNow();
  let w = iw() * 0.8, h = ih() * 0.8;
  if (ratio) {
    h = (w * ratio[1]) / ratio[0];
    if (h > ih() * 0.9) { h = ih() * 0.9; w = (h * ratio[0]) / ratio[1]; }
  }
  commit({ x: (iw() - w) / 2, y: (ih() - h) / 2, w, h });
}
function fullRect() { commit({ x: 0, y: 0, w: iw(), h: ih() }); }

function commit(rect) {
  state.rect = enforceRect(rect, iw(), ih(), ratioNow());
  syncFields();
  draw();
}

function syncFields() {
  el("fx").value = Math.round(state.rect.x);
  el("fy").value = Math.round(state.rect.y);
  el("fw").value = state.rect.w;
  el("fh").value = state.rect.h;
  el("info").textContent = `原图 ${iw()} × ${ih()} · ${state.meta.bit_depth} bit`;
}

/* ══════════════════════════════════════════════════════════════════════
   绘制
   ════════════════════════════════════════════════════════════════════ */
function handles() {
  const { x, y, w, h } = state.rect;
  const p = toScreen(x, y), q = toScreen(x + w, y + h);
  const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
  return [["nw", p.x, p.y], ["n", mx, p.y], ["ne", q.x, p.y],
          ["w", p.x, my], ["e", q.x, my],
          ["sw", p.x, q.y], ["s", mx, q.y], ["se", q.x, q.y]];
}

function draw() {
  const r = viewport.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  canvas.width = Math.round(r.width * dpr);
  canvas.height = Math.round(r.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, r.width, r.height);

  if (!state.image || !state.meta) return;

  const o = toScreen(0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(state.image, o.x, o.y, iw() * state.scale, ih() * state.scale);

  ctx.strokeStyle = "rgba(255,255,255,.2)";
  ctx.lineWidth = 1;
  ctx.strokeRect(o.x, o.y, iw() * state.scale, ih() * state.scale);

  const a = toScreen(state.rect.x, state.rect.y);
  const b = toScreen(state.rect.x + state.rect.w, state.rect.y + state.rect.h);

  // 框外压暗
  ctx.save();
  ctx.fillStyle = "rgba(6,8,12,.66)";
  const right = o.x + iw() * state.scale, bottom = o.y + ih() * state.scale;
  ctx.fillRect(o.x, o.y, iw() * state.scale, Math.max(0, a.y - o.y));
  ctx.fillRect(o.x, b.y, iw() * state.scale, Math.max(0, bottom - b.y));
  ctx.fillRect(o.x, Math.max(a.y, o.y), Math.max(0, a.x - o.x), Math.max(0, b.y - Math.max(a.y, o.y)));
  ctx.fillRect(b.x, Math.max(a.y, o.y), Math.max(0, right - b.x), Math.max(0, b.y - Math.max(a.y, o.y)));
  ctx.restore();

  // 三分线
  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = "rgba(255,255,255,.26)";
  for (let i = 1; i <= 2; i += 1) {
    const gx = a.x + ((b.x - a.x) * i) / 3;
    const gy = a.y + ((b.y - a.y) * i) / 3;
    ctx.beginPath(); ctx.moveTo(gx, a.y); ctx.lineTo(gx, b.y); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(a.x, gy); ctx.lineTo(b.x, gy); ctx.stroke();
  }
  ctx.restore();

  // 边框
  ctx.save();
  ctx.strokeStyle = state.drag ? "#ffd166" : "#ffffff";
  ctx.lineWidth = 1.6;
  ctx.strokeRect(a.x + 0.5, a.y + 0.5, b.x - a.x, b.y - a.y);
  ctx.restore();

  // 把手
  for (const [name, hx, hy] of handles()) {
    const active = state.hover === name || state.drag?.mode === name;
    ctx.save();
    ctx.fillStyle = active ? "#ffd166" : "#ffffff";
    ctx.strokeStyle = "#11151b";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.rect(hx - 3.5, hy - 3.5, 7, 7);
    ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  // 尺寸标签
  const label = `${Math.round(state.rect.w)} × ${Math.round(state.rect.h)}`;
  ctx.save();
  ctx.font = "11px sans-serif";
  const width = ctx.measureText(label).width + 10;
  const lx = clamp(a.x, 0, Math.max(0, r.width - width));
  const ly = a.y - 18 < 0 ? b.y + 6 : a.y - 18;
  ctx.fillStyle = "rgba(17,21,27,.88)";
  ctx.fillRect(lx, ly, width, 16);
  ctx.fillStyle = "#e8edf5";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(label, lx + 5, ly + 8);
  ctx.restore();
}

/* ══════════════════════════════════════════════════════════════════════
   命中与拖拽
   ════════════════════════════════════════════════════════════════════ */
function hitTest(sx, sy) {
  for (const [name, hx, hy] of handles()) {
    if (Math.abs(sx - hx) <= HANDLE_RADIUS && Math.abs(sy - hy) <= HANDLE_RADIUS) return name;
  }
  const a = toScreen(state.rect.x, state.rect.y);
  const b = toScreen(state.rect.x + state.rect.w, state.rect.y + state.rect.h);
  if (sx >= a.x && sx <= b.x && sy >= a.y && sy <= b.y) return "move";
  return null;
}
const CURSORS = {
  nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize",
  n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize", move: "move",
};

function applyHandle(start, handle, dx, dy, ratio) {
  let left = start.x, top = start.y, right = start.x + start.w, bottom = start.y + start.h;
  const horizontal = handle === "e" || handle === "w";
  const vertical = handle === "n" || handle === "s";
  if (handle.includes("w")) left = clamp(start.x + dx, 0, right - 1);
  if (handle.includes("e")) right = clamp(start.x + start.w + dx, left + 1, iw());
  if (handle.includes("n")) top = clamp(start.y + dy, 0, bottom - 1);
  if (handle.includes("s")) bottom = clamp(start.y + start.h + dy, top + 1, ih());

  let w = right - left, h = bottom - top;
  if (ratio) {
    const [rw, rh] = ratio;
    if (vertical && !horizontal) {
      w = Math.round((h * rw) / rh);
      const cx = start.x + start.w / 2;
      left = cx - w / 2; right = cx + w / 2;
    } else if (horizontal && !vertical) {
      h = Math.round((w * rh) / rw);
      const cy = start.y + start.h / 2;
      top = cy - h / 2; bottom = cy + h / 2;
    } else {
      h = Math.round((w * rh) / rw);
      if (handle.includes("n")) top = bottom - h; else bottom = top + h;
    }
    if (left < 0) { right -= left; left = 0; }
    if (top < 0) { bottom -= top; top = 0; }
    if (right > iw()) { left -= right - iw(); right = iw(); }
    if (bottom > ih()) { top -= bottom - ih(); bottom = ih(); }
    left = Math.max(0, left); top = Math.max(0, top);
    w = Math.max(1, right - left); h = Math.max(1, bottom - top);
    if (Math.abs(w / h - rw / rh) > 0.01) {
      const byWidth = { w, h: Math.round((w * rh) / rw) };
      const byHeight = { w: Math.round((h * rw) / rh), h };
      const fit = byWidth.h <= h && byWidth.w <= w ? byWidth : byHeight;
      w = Math.min(w, fit.w); h = Math.min(h, fit.h);
      if (handle.includes("w")) left = right - w; else right = left + w;
      if (handle.includes("n")) top = bottom - h; else bottom = top + h;
    }
  }
  return {
    x: clamp(Math.round(left), 0, Math.max(0, iw() - 1)),
    y: clamp(Math.round(top), 0, Math.max(0, ih() - 1)),
    w: Math.max(1, Math.round(w)),
    h: Math.max(1, Math.round(h)),
  };
}

function localPoint(event) {
  const r = viewport.getBoundingClientRect();
  return { x: event.clientX - r.left, y: event.clientY - r.top };
}

viewport.addEventListener("pointerdown", (event) => {
  if (!state.image) return;
  viewport.focus();
  const p = localPoint(event);
  const hit = hitTest(p.x, p.y);
  viewport.setPointerCapture(event.pointerId);
  state.drag = hit
    ? { mode: hit, start: { ...state.rect }, origin: p }
    : { mode: "pan", origin: p, ox: state.ox, oy: state.oy };
  draw();
  event.preventDefault();
});

viewport.addEventListener("pointermove", (event) => {
  const p = localPoint(event);
  if (!state.drag) {
    const hit = state.image ? hitTest(p.x, p.y) : null;
    if (hit !== state.hover) {
      state.hover = hit;
      viewport.style.cursor = hit ? CURSORS[hit] || "default" : "crosshair";
      draw();
    }
    return;
  }
  if (state.drag.mode === "pan") {
    state.ox = state.drag.ox + (p.x - state.drag.origin.x);
    state.oy = state.drag.oy + (p.y - state.drag.origin.y);
    draw();
    return;
  }
  const dx = (p.x - state.drag.origin.x) / state.scale;
  const dy = (p.y - state.drag.origin.y) / state.scale;
  const start = state.drag.start;
  state.rect = state.drag.mode === "move"
    ? {
        x: clamp(start.x + dx, 0, iw() - start.w),
        y: clamp(start.y + dy, 0, ih() - start.h),
        w: start.w, h: start.h,
      }
    : applyHandle(start, state.drag.mode, dx, dy, ratioNow());
  syncFields();
  draw();
});

function endDrag(event) {
  if (!state.drag) return;
  state.drag = null;
  viewport.releasePointerCapture?.(event.pointerId);
  commit(state.rect);
}
viewport.addEventListener("pointerup", endDrag);
viewport.addEventListener("pointercancel", endDrag);

viewport.addEventListener("wheel", (event) => {
  if (!state.image) return;
  event.preventDefault();
  const p = localPoint(event);
  const before = toImage(p.x, p.y);
  const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
  state.scale = clamp(state.scale * factor, 0.005, 40);
  state.ox = p.x - before.x * state.scale;
  state.oy = p.y - before.y * state.scale;
  draw();
}, { passive: false });

viewport.addEventListener("keydown", (event) => {
  if (!state.image) return;
  if (event.key === "Escape") return;
  const step = event.shiftKey ? 10 : 1;
  const map = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  const d = map[event.key];
  if (!d) return;
  event.preventDefault();
  commit({
    x: clamp(state.rect.x + d[0], 0, iw() - state.rect.w),
    y: clamp(state.rect.y + d[1], 0, ih() - state.rect.h),
    w: state.rect.w, h: state.rect.h,
  });
});

new ResizeObserver(() => fitView()).observe(viewport);

/* ══════════════════════════════════════════════════════════════════════
   数字输入联动
   ════════════════════════════════════════════════════════════════════ */
for (const [id, key] of [["fx", "x"], ["fy", "y"], ["fw", "w"], ["fh", "h"]]) {
  el(id).addEventListener("change", () => {
    if (!state.meta) return;
    const next = { ...state.rect, [key]: Number(el(id).value) || 0 };
    const ratio = ratioNow();
    if (key === "h" && ratio) next.w = next.h * ratio[0] / ratio[1];
    commit(next);
  });
}

function ratioKey() {
  if (el("ratio").value !== "自定义") return el("ratio").value;
  const parts = ratioNow();
  if (!parts) return "";
  const preset = config?.presets.find(label => {
    const p = parseRatio(label);
    return p[0] === parts[0] && p[1] === parts[1];
  });
  return preset || parts.join(":");
}

function refreshControls() {
  const key = ratioKey();
  const rootReady = Boolean(config?.out_dir && el("root-path").value.trim() === config.out_dir && !savingSettings);
  const ready = Boolean(rootReady && key && state.image && !loading);
  el("save").disabled = !ready || saving;
  el("reveal").disabled = !rootReady || !key;
  el("apply-root").disabled = !config || !el("root-path").value.trim() || savingSettings || batchRunning;
  el("root-path").disabled = savingSettings || batchRunning;
  el("batch-choices").disabled = !config || savingSettings || batchRunning;
  el("batch-plan").disabled = el("batch-run").disabled = !rootReady || batchRunning || !el("batch-folder").value.trim();
  for (const id of ["fx","fy","fw","fh","fit","center","full"]) el(id).disabled = !state.image || loading;
  el("full").setAttribute("aria-pressed", String(state.keepMaxSelection));
  el("custom-row").hidden = el("ratio").value !== "自定义";
  el("destRoot").textContent = config?.out_dir || "请填写保存根目录";
  el("destName").textContent = !config ? "读取中…" : !key ? "请输入有效比例" : config.ratio_dirs[key] || key.replace(":", "比");
  el("custom").setAttribute("aria-invalid", String(!key && el("ratio").value === "自定义"));
  for (const btn of el("quick").children) btn.setAttribute("aria-pressed", String(btn.value === key));
}

function matchPreset(width, height) {
  // 匹配分数是保持目标比例裁到最大时，可保留的理论面积占比。
  let closest = "";
  let best = -1;
  for (const label of config.presets) {
    const [rw, rh] = parseRatio(label);
    const a = width * rh, b = height * rw;
    const retained = Math.min(a, b) / Math.max(a, b);
    if (retained > best) {
      closest = label;
      best = retained;
    }
  }
  return closest;
}

function selectRatio() {
  localStorage.setItem("crop.ratio", el("ratio").value);
  if (el("ratio").value === "自定义" && ratioKey()) localStorage.setItem("crop.custom", el("custom").value);
  if (state.image && ratioKey()) {
    if (state.keepMaxSelection) fullRect();
    else reflowToRatio();
  }
  refreshControls();
}
el("ratio").addEventListener("change", selectRatio);
el("auto-ratio").checked = localStorage.getItem("crop.autoRatio") !== "false";
el("auto-ratio").addEventListener("change", () => {
  const enabled = el("auto-ratio").checked;
  localStorage.setItem("crop.autoRatio", String(enabled));
  if (!config) return;
  if (!enabled) {
    localStorage.setItem("crop.ratio", el("ratio").value);
  } else if (state.image) {
    const matched = matchPreset(iw(), ih());
    if (matched !== el("ratio").value) {
      el("ratio").value = matched;
      selectRatio();
    }
  }
});
el("custom").addEventListener("input", selectRatio);
el("fit").addEventListener("click", fitView);
el("center").addEventListener("click", () => { if (state.image) centerRect(); });
el("full").addEventListener("click", () => {
  state.keepMaxSelection = !state.keepMaxSelection;
  localStorage.setItem("crop.keepMaxSelection", String(state.keepMaxSelection));
  if (state.keepMaxSelection) fullRect();
  refreshControls();
});

/* ══════════════════════════════════════════════════════════════════════
   加载
   ════════════════════════════════════════════════════════════════════ */
async function apiJson(url) {
  const res = await fetch(url);
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || "请求失败");
  return data;
}

async function openFolder(folder) {
  const head = el("filehead");
  try {
    const data = await apiJson(`/api/list?dir=${encodeURIComponent(folder)}`);
    state.folder = data.folder;
    if (!el("batch-folder").value) el("batch-folder").value = data.folder;
    refreshControls();
    el("folder").value = data.folder;
    localStorage.setItem("crop.folder", data.folder);
    head.textContent = `${data.files.length} 张图片`;
    const list = el("files");
    list.innerHTML = "";
    for (const file of data.files) {
      const item = document.createElement("button");
      item.className = "item";
      item.dataset.path = file.path;
      const name = document.createElement("span");
      name.textContent = file.name;
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = `${(file.bytes / 1024 / 1024).toFixed(1)}M`;
      item.append(name, meta);
      item.addEventListener("click", () => {
        el("library").open = false;
        openFile(file.path);
      });
      list.append(item);
    }
  } catch (error) {
    head.textContent = `打开失败：${error.message}`;
  }
}

function startLoad() {
  loading = true;
  state.drag = null;
  el("result").className = "";
  el("result").textContent = "";
  refreshControls();
  return ++loadId;
}

async function openFile(path, originalName = "", token = startLoad(), uploadedMeta = null) {
  el("info").textContent = "加载中…";
  try {
    const meta = uploadedMeta || await apiJson(`/api/meta?path=${encodeURIComponent(path)}`);
    const image = new Image();
    image.src = `/api/preview?path=${encodeURIComponent(path)}&t=${Date.now()}`;
    await Promise.all([image.decode(), ratiosReady]);
    if (token !== loadId) return;
    state.meta = meta;
    state.file = path;
    state.image = image;
    state.name = originalName || meta.name;
    const format = meta.format.toLowerCase().replace("tiff", "tif");
    el("format").value = ["png","tif","bmp"].includes(format) ? format : "png";
    el("outname").value = "";
    el("outname").placeholder = defaultName();
    el("image-name").textContent = state.name;
    el("image-name").title = state.name;
    el("empty").hidden = true;
    for (const item of el("files").children) item.classList.toggle("active", item.dataset.path === path);
    if (config && el("auto-ratio").checked) el("ratio").value = matchPreset(meta.width, meta.height);
    if (state.keepMaxSelection) fullRect();
    else defaultRect();
    fitView();
    viewport.focus({preventScroll:true});
  } catch (error) {
    if (token === loadId) {
      showResult(`打开图片失败 · ${error.message}`, false);
      el("info").textContent = state.image ? "仍在编辑上一张图片" : "等待图片";
    }
  } finally {
    if (token === loadId) { loading = false; refreshControls(); }
  }
}

el("pick").addEventListener("click", () => el("picker").click());
el("picker").addEventListener("change", () => {
  const file = el("picker").files[0];
  if (file) openBlob(file, file.name);
  el("picker").value = "";
});
document.addEventListener("pointerdown", event => {
  if (!el("library").contains(event.target)) el("library").open = false;
});
el("open").addEventListener("click", () => openFolder(el("folder").value.trim()));
el("folder").addEventListener("keydown", (event) => {
  if (event.key === "Enter") openFolder(el("folder").value.trim());
});

/* ══════════════════════════════════════════════════════════════════════
   保存
   ════════════════════════════════════════════════════════════════════ */
function showResult(text, ok) {
  const box = el("result");
  box.className = `show ${ok ? "ok" : "err"}`;
  box.textContent = text;
}

function defaultName() {
  return (state.name || "图片").replace(/\.[^.]+$/, "") + "_crop";
}

async function confirmCrop() {
  if (el("save").disabled || state.drag) return;
  saving = true;
  refreshControls();
  const token = loadId;
  const folder = el("destName").textContent;
  showResult("正在保存…", true);
  try {
    const res = await fetch("/api/crop", {
      method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({path:state.file, ...state.rect, ratio:ratioKey(), out_dir:config.out_dir,
        name:el("outname").value.trim() || defaultName(), format:el("format").value}),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || "裁剪失败");
    if (token === loadId) {
      const name = data.output.split(/[\\/]/).pop();
      showResult(`已保存到「${folder}」\n${name} · ${data.width} × ${data.height} px`, true);
      el("result").title = data.output;
    }
  } catch (error) {
    if (token === loadId) showResult(error.message, false);
  } finally {
    saving = false;
    refreshControls();
  }
}
el("save").addEventListener("click", confirmCrop);
viewport.addEventListener("dblclick", event => {
  const p = localPoint(event);
  if (state.image && hitTest(p.x, p.y) === "move") confirmCrop();
});
document.addEventListener("keydown", event => {
  if (event.isComposing || event.keyCode === 229) return;
  const shortcut = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s";
  const plainEnter = event.key === "Enter" && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey;
  if (!shortcut && (!plainEnter || event.target.closest("input,select,textarea,button,summary,[contenteditable=true]"))) return;
  event.preventDefault();
  if (!event.repeat) confirmCrop();
});
/* ══════════════════════════════════════════════════════════════════════
   拖放 / 粘贴
   ════════════════════════════════════════════════════════════════════ */
const dropOverlay = el("drop");
let dragDepth = 0;
const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes("Files");

window.addEventListener("dragenter", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragDepth += 1;
  dropOverlay.classList.add("show");
});
window.addEventListener("dragover", (event) => {
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
});
window.addEventListener("dragleave", (event) => {
  if (!hasFiles(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) dropOverlay.classList.remove("show");
});
window.addEventListener("drop", async (event) => {
  if (!event.dataTransfer) return;
  event.preventDefault();
  dragDepth = 0;
  dropOverlay.classList.remove("show");
  const file = event.dataTransfer.files?.[0];
  if (file) await openBlob(file, file.name);
});

async function openBlob(blob, name) {
  const token = startLoad();
  el("info").textContent = `上传 ${name} …`;
  try {
    const res = await fetch(`/api/upload?name=${encodeURIComponent(name)}`, {
      method: "POST",
      body: await blob.arrayBuffer(),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || "上传失败");
    if (token === loadId) await openFile(data.path, name, token, data);
  } catch (error) {
    if (token !== loadId) return;
    loading = false;
    refreshControls();
    el("info").textContent = state.image ? "仍在编辑上一张图片" : "等待图片";
    showResult(`打开图片失败 · ${error.message}`, false);
  }
}

window.addEventListener("paste", async (event) => {
  const items = event.clipboardData?.items || [];
  for (const item of items) {
    if (!item.type.startsWith("image/")) continue;
    const blob = item.getAsFile();
    if (!blob) continue;
    event.preventDefault();
    const ext = (blob.type.split("/")[1] || "png").replace("jpeg", "jpg");
    await openBlob(blob, `剪贴板_${Date.now()}.${ext}`);
    return;
  }
});

el("reveal").addEventListener("click", async () => {
  const ratio = ratioKey();
  if (!ratio) return;
  try {
    const res = await fetch("/api/reveal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ratio, out_dir:config.out_dir }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || "打开失败");
  } catch (error) {
    showResult(error.message, false);
  }
});

/* ══════════════════════════════════════════════════════════════════════
   初始化
   ════════════════════════════════════════════════════════════════════ */
async function postJson(url, body) {
  const response = await fetch(url, {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)});
  const data = await response.json();
  if (!data.ok) throw new Error(data.error || "请求失败");
  return data;
}

function syncBatchChoices() {
  for (const radio of document.getElementsByName("batch-mode")) radio.checked = radio.value === config.batch_mode;
  const select = el("batch-ratio");
  if (![...select.options].some(option => option.value === config.batch_ratio)) {
    select.add(new Option(config.batch_ratio, config.batch_ratio));
  }
  select.value = config.batch_ratio;
  el("mode-help").textContent = config.batch_mode === "max"
    ? "取能放入原图的最大选区，从左上角开始。"
    : "默认取原图宽度的 80%，按比例限制高度，选区居中。";
}

async function changeSettings(changes, message) {
  if (!config || savingSettings) return;
  savingSettings = true;
  refreshControls();
  try {
    if ("batch_mode" in changes || "batch_ratio" in changes) changes.batch_folder = el("batch-folder").value.trim();
    config = await postJson("/api/settings", changes);
    if ("out_dir" in changes) el("root-path").value = config.out_dir;
    el(message).textContent = "设置已保存";
  } catch (error) {
    el(message).textContent = error.message;
  } finally {
    savingSettings = false;
    syncBatchChoices();
    refreshControls();
  }
}
el("root-path").addEventListener("input", refreshControls);
el("root-path").addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.isComposing) el("apply-root").click();
});
el("apply-root").addEventListener("click", () => changeSettings({out_dir:el("root-path").value.trim()}, "root-message"));
el("batch-folder").addEventListener("input", refreshControls);
let pendingFolder = Promise.resolve();
function rememberBatchFolder() {
  const folder = el("batch-folder").value.trim();
  pendingFolder = pendingFolder.then(async () => {
    if (!config || folder !== el("batch-folder").value.trim() || folder === config.batch_folder) return;
    const saved = await postJson("/api/settings", {batch_folder:folder});
    config.batch_folder = saved.batch_folder;
  }).catch(error => { el("batch-status").textContent = error.message; });
  return pendingFolder;
}
el("batch-folder").addEventListener("change", rememberBatchFolder);
el("batch-folder").addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.isComposing) el("batch-folder").blur();
});
for (const radio of document.getElementsByName("batch-mode")) {
  radio.addEventListener("change", () => changeSettings({batch_mode:radio.value}, "batch-status"));
}
el("batch-ratio").addEventListener("change", () => changeSettings({batch_ratio:el("batch-ratio").value}, "batch-status"));

async function runBatch(preview) {
  if (batchRunning || savingSettings) return;
  batchRunning = true;
  refreshControls();
  const status = el("batch-status");
  status.textContent = preview ? "正在计算选区…" : "正在逐张裁剪并保存…";
  try {
    await rememberBatchFolder();
    const report = await postJson("/api/batch", {folder:el("batch-folder").value.trim(), mode:config.batch_mode,
      ratio:config.batch_ratio, out_dir:config.out_dir, dry_run:preview});
    const summary = preview ? `计划处理 ${report.succeeded} 张` : `已保存 ${report.succeeded} 张`;
    const lines = [`${summary}，失败 ${report.failed} 张`];
    const counts = new Map();
    for (const file of report.files) {
      if (file.error) lines.push(`${file.source} · ${file.error}`);
      else counts.set(file.ratio, (counts.get(file.ratio) || 0) + 1);
    }
    lines.splice(1, 0, ...Array.from(counts, ([ratio,count]) => `${ratio} · ${count} 张`));
    status.textContent = lines.join("\n");
  } catch (error) { status.textContent = error.message; }
  finally { batchRunning = false; refreshControls(); }
}
el("batch-plan").addEventListener("click", () => runBatch(true));
el("batch-run").addEventListener("click", () => runBatch(false));

async function initRatios() {
  try {
    const data = await apiJson("/api/config");
    if (data.app_id !== "tiangong-frame-crop") throw new Error("请重新启动桌面裁剪工具，然后刷新页面");
    config = data;
    el("root-path").value = config.out_dir;
    if (config.batch_folder) el("batch-folder").value = config.batch_folder;
    el("root-edit").open = !config.out_dir;
    for (const p of ["auto", ...config.presets, "自由比例"]) {
      el("batch-ratio").add(new Option(p === "auto" ? "随原图自动匹配" : p, p));
    }
    syncBatchChoices();
    for (const label of ["自由比例", ...config.presets, "自定义"]) el("ratio").add(new Option(label, label));
    for (const label of QUICK) {
      const [w,h] = parseRatio(label);
      const button = document.createElement("button");
      button.value = label;
      button.className = "ratio-btn";
      const shape = document.createElement("span");
      shape.className = "shape";
      shape.setAttribute("aria-hidden","true");
      shape.style.setProperty("--w", `${19*w/Math.max(w,h)}px`);
      shape.style.setProperty("--h", `${19*h/Math.max(w,h)}px`);
      button.append(shape, document.createTextNode(label));
      button.addEventListener("click", () => {
        el("ratio").value = label;
        selectRatio();
        if (state.image) viewport.focus({preventScroll:true});
      });
      el("quick").append(button);
    }
    const last = localStorage.getItem("crop.ratio");
    el("ratio").value = [...el("ratio").options].some(o => o.value === last) ? last : "3:4";
    el("custom").value = localStorage.getItem("crop.custom") || "16:9";
    el("ratio").disabled = false;
    selectRatio();
  } catch (error) { showResult(error.message, false); }
}
refreshControls();
const ratiosReady = initRatios();

const params = new URLSearchParams(location.search);
const startFolder = params.get("dir") || localStorage.getItem("crop.folder") || "";
if (startFolder) {
  el("folder").value = startFolder;
  openFolder(startFolder);
}
fitView();
