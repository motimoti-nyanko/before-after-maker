(() => {
  'use strict';

  /* ================= 設定 ================= */
  const FONT_STACK = '"Helvetica Neue", Helvetica, Arimo, Arial, sans-serif';
  const SIDES = ['before', 'after'];
  const SIDE_NAME = { before: 'Before', after: 'After' };

  const RATIOS = [
    { id: '1:1', w: 1, h: 1, desc: '正方形' },
    { id: '4:5', w: 4, h: 5, desc: 'Instagram' },
    { id: '3:4', w: 3, h: 4, desc: '縦' },
    { id: '2:3', w: 2, h: 3, desc: '縦' },
    { id: '9:16', w: 9, h: 16, desc: 'ストーリー' },
    { id: '4:3', w: 4, h: 3, desc: '横' },
    { id: '3:2', w: 3, h: 2, desc: '横' },
    { id: '16:9', w: 16, h: 9, desc: 'ワイド' },
  ];

  // 長さの単位は「短辺 = 1000」とした相対値（どの解像度でも見た目が同じになる）
  const DEFAULTS = {
    ratio: '1:1',
    fit: 'cover',
    showLabels: true,
    beforeText: 'Before',
    afterText: 'After',
    fontWeight: 700,
    fontSize: 56,
    letterSpacing: 0,
    labelSpace: 36,
    textColor: '#111111',
    bg: '#ffffff',
    padding: 40,
    gap: 16,
    linkGap: true,
    radius: 0,
    arrow: false,
    size: 1080,
    format: 'png',
  };
  const DESIGN_KEYS = ['fit', 'showLabels', 'fontWeight', 'fontSize', 'letterSpacing', 'labelSpace', 'textColor', 'bg', 'padding', 'gap', 'linkGap', 'radius', 'arrow'];
  const STORE_KEY = 'before-after-maker:settings:v1';
  const MAX_ZOOM = 6;

  /* ================= 状態 ================= */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  let S = loadSettings();
  const items = { before: [], after: [] };
  let uid = 0;
  let dpr = 1;
  let lastLayout = null;
  let hoverCell = null;
  let renderQueued = false;

  const canvas = $('#preview');
  const ctx = canvas.getContext('2d');
  const wrap = $('#canvasWrap');

  function loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
      const out = { ...DEFAULTS };
      for (const k of Object.keys(DEFAULTS)) {
        if (k in saved && typeof saved[k] === typeof DEFAULTS[k]) out[k] = saved[k];
      }
      return out;
    } catch {
      return { ...DEFAULTS };
    }
  }
  function saveSettings() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(S)); } catch { /* ignore */ }
  }

  const ratioOf = (id) => RATIOS.find((r) => r.id === id) || RATIOS[0];
  function outputSize() {
    const r = ratioOf(S.ratio);
    const short = S.size;
    return r.w <= r.h
      ? { w: short, h: Math.round((short * r.h) / r.w) }
      : { w: Math.round((short * r.w) / r.h), h: short };
  }
  const hasAny = () => items.before.length + items.after.length > 0;

  /* ================= 画像の読み込み ================= */
  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve({ img, url });
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(file.name)); };
      img.src = url;
    });
  }
  // プレビュー描画用の軽量版（書き出しは元画像を使う）
  function makePreviewSource(img) {
    const max = 1800;
    const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    if (s >= 1) return img;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * s));
    c.height = Math.max(1, Math.round(img.naturalHeight * s));
    const x = c.getContext('2d');
    x.imageSmoothingQuality = 'high';
    x.drawImage(img, 0, 0, c.width, c.height);
    return c;
  }

  async function addFiles(side, fileList) {
    const files = Array.from(fileList || []).filter(
      (f) => (f.type && f.type.startsWith('image/')) || /\.(png|jpe?g|gif|webp|avif|bmp|heic|heif)$/i.test(f.name)
    );
    if (!files.length) { toast('画像ファイルを選んでください'); return; }
    const failed = [];
    for (const f of files) {
      try {
        const { img, url } = await loadImage(f);
        items[side].push({
          id: ++uid, img, url, name: f.name || '貼り付け画像',
          w: img.naturalWidth, h: img.naturalHeight,
          src: makePreviewSource(img),
          zoom: 1, ox: 0, oy: 0,
        });
      } catch {
        failed.push(f.name);
      }
    }
    if (failed.length) toast(`読み込めませんでした：${failed.join('、')}（HEIC などはブラウザによって未対応です）`, 4200);
    else toast(`${SIDE_NAME[side]} に ${files.length} 枚追加しました`);
    refresh();
  }

  function removeItem(side, id) {
    const i = items[side].findIndex((it) => it.id === id);
    if (i < 0) return;
    URL.revokeObjectURL(items[side][i].url);
    items[side].splice(i, 1);
    refresh();
  }
  function moveItem(side, id, dir) {
    const list = items[side];
    const i = list.findIndex((it) => it.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    refresh();
  }

  /* ================= レイアウト計算 ================= */
  function computeLayout(W, H) {
    const u = Math.min(W, H) / 1000;
    const pad = S.padding * u;
    // 「外側の余白と揃える」がオンなら、画像の間隔＝外側の余白
    const gap = (S.linkGap ? S.padding : S.gap) * u;
    const fs = S.fontSize * u;
    const showLabels = S.showLabels && (S.beforeText.trim() !== '' || S.afterText.trim() !== '');
    // 下部の帯：文字の高さ（大文字の高さ≒0.72em）＋上下に同じ余白。ラベルなしなら外側の余白だけ
    const labelH = showLabels ? fs * 0.72 + S.labelSpace * u * 2 : pad;
    const area = { x: pad, y: pad, w: Math.max(1, W - pad * 2), h: Math.max(1, H - pad - labelH) };
    const colW = Math.max(1, (area.w - gap) / 2);
    const cols = {
      before: { x: area.x, y: area.y, w: colW, h: area.h },
      after: { x: area.x + colW + gap, y: area.y, w: colW, h: area.h },
    };
    const cells = [];
    for (const side of SIDES) {
      const list = items[side];
      if (!list.length) { cells.push({ side, item: null, rect: cols[side] }); continue; }
      const aspect = list.reduce((a, it) => a + it.w / it.h, 0) / list.length;
      gridRects(list.length, cols[side], gap, aspect).forEach((rect, i) => cells.push({ side, item: list[i], rect }));
    }
    return { u, pad, gap, fs, labelH, showLabels, cols, cells, area, labelY: (area.y + area.h + H) / 2 }; // ラベルは画像の下端〜全体の下端のちょうど中央
  }

  // n 枚を枠内に並べる。画像の平均的な形に近いセルになる行列数を選ぶ
  function gridRects(n, rect, gap, aspect) {
    if (n <= 1) return [rect];
    let best = null;
    for (let c = 1; c <= n; c++) {
      const r = Math.ceil(n / c);
      const cw = (rect.w - gap * (c - 1)) / c;
      const ch = (rect.h - gap * (r - 1)) / r;
      if (cw <= 0 || ch <= 0) continue;
      const score = Math.abs(Math.log(cw / ch / aspect)) + (c * r - n) * 0.35;
      if (!best || score < best.score) best = { c, r, cw, ch, score };
    }
    if (!best) best = { c: 1, r: n, cw: rect.w, ch: Math.max(1, (rect.h - gap * (n - 1)) / n) };
    const out = [];
    for (let i = 0; i < n; i++) {
      const row = Math.floor(i / best.c);
      const col = i % best.c;
      const inRow = Math.min(best.c, n - row * best.c);
      const rowW = inRow * best.cw + (inRow - 1) * gap;
      const x0 = rect.x + (rect.w - rowW) / 2; // 最終行の端数は中央寄せ
      out.push({ x: x0 + col * (best.cw + gap), y: rect.y + row * (best.ch + gap), w: best.cw, h: best.ch });
    }
    return out;
  }

  function itemGeom(item, rect) {
    const base = S.fit === 'cover'
      ? Math.max(rect.w / item.w, rect.h / item.h)
      : Math.min(rect.w / item.w, rect.h / item.h);
    const sc = base * item.zoom;
    const dw = item.w * sc;
    const dh = item.h * sc;
    const sx = Math.max(0, (dw - rect.w) / 2); // 左右に動かせる量
    const sy = Math.max(0, (dh - rect.h) / 2);
    return {
      dw, dh, sx, sy,
      x: rect.x + rect.w / 2 - dw / 2 + item.ox * sx,
      y: rect.y + rect.h / 2 - dh / 2 + item.oy * sy,
    };
  }

  /* ================= 描画 ================= */
  function roundRectPath(c, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    c.beginPath();
    c.moveTo(x + r, y);
    c.lineTo(x + w - r, y);
    c.arcTo(x + w, y, x + w, y + r, r);
    c.lineTo(x + w, y + h - r);
    c.arcTo(x + w, y + h, x + w - r, y + h, r);
    c.lineTo(x + r, y + h);
    c.arcTo(x, y + h, x, y + h - r, r);
    c.lineTo(x, y + r);
    c.arcTo(x, y, x + r, y, r);
    c.closePath();
  }

  function drawScene(c, W, H, { preview = false, opaque = false } = {}) {
    const L = computeLayout(W, H);
    c.clearRect(0, 0, W, H);
    if (S.bg !== 'transparent') {
      c.fillStyle = S.bg;
      c.fillRect(0, 0, W, H);
    } else if (opaque) {
      c.fillStyle = '#ffffff';
      c.fillRect(0, 0, W, H);
    }

    const radius = S.radius * L.u;
    for (const cell of L.cells) {
      if (cell.item) drawItem(c, cell.item, cell.rect, radius, preview);
      else if (preview) drawPlaceholder(c, cell, radius);
    }

    if (L.showLabels) drawLabels(c, L, W);

    if (preview && hoverCell && hoverCell.item) {
      const cell = L.cells.find((x) => x.item === hoverCell.item);
      if (cell) {
        const lw = 2 * dpr;
        c.save();
        c.strokeStyle = '#2f62ff';
        c.lineWidth = lw;
        roundRectPath(c, cell.rect.x + lw / 2, cell.rect.y + lw / 2, cell.rect.w - lw, cell.rect.h - lw, Math.max(0, radius - lw / 2));
        c.stroke();
        c.restore();
      }
    }
    return L;
  }

  function drawItem(c, item, rect, radius, preview) {
    const g = itemGeom(item, rect);
    // 表示される範囲（セルと画像の重なり）に角丸をかける
    const x0 = Math.max(rect.x, g.x);
    const y0 = Math.max(rect.y, g.y);
    const x1 = Math.min(rect.x + rect.w, g.x + g.dw);
    const y1 = Math.min(rect.y + rect.h, g.y + g.dh);
    if (x1 <= x0 || y1 <= y0) return;
    c.save();
    roundRectPath(c, x0, y0, x1 - x0, y1 - y0, radius);
    c.clip();
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';
    c.drawImage(preview ? item.src : item.img, g.x, g.y, g.dw, g.dh);
    c.restore();
  }

  function drawPlaceholder(c, cell, radius) {
    const { x, y, w, h } = cell.rect;
    const dark = isDark(S.bg);
    const ink = dark ? '255,255,255' : '90,100,120';
    const lw = 1.5 * dpr;
    c.save();
    roundRectPath(c, x, y, w, h, radius);
    c.fillStyle = `rgba(${ink},${hoverCell && hoverCell.side === cell.side && !hoverCell.item ? 0.14 : 0.07})`;
    c.fill();
    c.setLineDash([7 * dpr, 6 * dpr]);
    c.strokeStyle = `rgba(${ink},0.45)`;
    c.lineWidth = lw;
    roundRectPath(c, x + lw / 2, y + lw / 2, w - lw, h - lw, Math.max(0, radius - lw / 2));
    c.stroke();
    c.setLineDash([]);
    const s = clamp(Math.min(w, h) * 0.07, 11 * dpr, 15 * dpr);
    c.fillStyle = `rgba(${ink},0.75)`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = `300 ${s * 2.4}px ${FONT_STACK}`;
    c.fillText('+', x + w / 2, y + h / 2 - s * 1.3);
    c.font = `600 ${s}px system-ui, -apple-system, "Hiragino Sans", "Noto Sans JP", sans-serif`;
    c.fillText(`${SIDE_NAME[cell.side]} 画像を追加`, x + w / 2, y + h / 2 + s * 0.9, w * 0.9);
    c.font = `400 ${s * 0.85}px system-ui, -apple-system, "Hiragino Sans", "Noto Sans JP", sans-serif`;
    c.fillStyle = `rgba(${ink},0.55)`;
    c.fillText('クリック または ドロップ', x + w / 2, y + h / 2 + s * 2.4, w * 0.9);
    c.restore();
  }

  function setFont(c, size) {
    c.font = `${S.fontWeight} ${size}px ${FONT_STACK}`;
  }
  function spacedWidth(c, text, ls) {
    if (!ls) return c.measureText(text).width;
    let w = 0;
    const chars = Array.from(text);
    for (const ch of chars) w += c.measureText(ch).width;
    return w + ls * (chars.length - 1);
  }

  function drawLabels(c, L, W) {
    const texts = { before: S.beforeText.trim(), after: S.afterText.trim() };
    const maxW = L.cols.before.w * 0.92;
    // 両方のラベルを同じ大きさで揃える（長い方が枠に収まるサイズ）
    let size = L.fs;
    setFont(c, size);
    let lsRatio = S.letterSpacing / 100;
    const widest = Math.max(...SIDES.map((s) => spacedWidth(c, texts[s], lsRatio * size)));
    if (widest > maxW) size *= maxW / widest;
    setFont(c, size);
    const ls = lsRatio * size;
    const m = c.measureText('H');
    const capH = m.actualBoundingBoxAscent || size * 0.72;
    const baseline = L.labelY + capH / 2;

    c.save();
    c.fillStyle = S.textColor;
    c.textBaseline = 'alphabetic';
    c.textAlign = 'left';
    for (const side of SIDES) {
      const t = texts[side];
      if (!t) continue;
      const col = L.cols[side];
      const w = spacedWidth(c, t, ls);
      let x = col.x + col.w / 2 - w / 2;
      if (!ls) { c.fillText(t, x, baseline); continue; }
      for (const ch of Array.from(t)) {
        c.fillText(ch, x, baseline);
        x += c.measureText(ch).width + ls;
      }
    }
    if (S.arrow) {
      const cx = L.cols.after.x - L.gap / 2;
      const cy = L.labelY;
      const a = size * 0.26;
      c.strokeStyle = S.textColor;
      c.lineWidth = Math.max(1, size * (S.fontWeight >= 700 ? 0.085 : 0.06));
      c.lineCap = 'round';
      c.lineJoin = 'round';
      c.beginPath();
      c.moveTo(cx - a * 0.5, cy - a);
      c.lineTo(cx + a * 0.5, cy);
      c.lineTo(cx - a * 0.5, cy + a);
      c.stroke();
    }
    c.restore();
    void W;
  }

  function isDark(color) {
    if (!color || color === 'transparent' || color[0] !== '#') return false;
    let h = color.slice(1);
    if (h.length === 3) h = h.split('').map((x) => x + x).join('');
    const n = parseInt(h, 16);
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return (0.299 * r + 0.587 * g + 0.114 * b) < 110;
  }

  /* ================= プレビュー ================= */
  function sizeCanvas() {
    const { w: OW, h: OH } = outputSize();
    const inset = window.innerWidth <= 920 ? 14 : 32;
    const bw = Math.max(50, wrap.clientWidth - inset * 2);
    const bh = Math.max(50, wrap.clientHeight - inset * 2);
    const scale = Math.min(bw / OW, bh / OH);
    const cssW = Math.max(1, Math.floor(OW * scale));
    const cssH = Math.max(1, Math.floor(OH * scale));
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    $('#sizeInfo').textContent = `${S.ratio}　${OW} × ${OH} px`;
  }

  function renderPreview() {
    renderQueued = false;
    lastLayout = drawScene(ctx, canvas.width, canvas.height, { preview: true });
  }
  function schedule() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(renderPreview);
  }

  /* ================= プレビュー上の操作 ================= */
  function toCanvasXY(e) {
    const r = canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * canvas.width) / r.width, y: ((e.clientY - r.top) * canvas.height) / r.height };
  }
  function hitTest(p) {
    if (!lastLayout) return null;
    for (const c of lastLayout.cells) {
      const r = c.rect;
      if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) return c;
    }
    return null;
  }
  function sameCell(a, b) {
    if (!a || !b) return a === b;
    return a.side === b.side && a.item === b.item;
  }
  function setHover(cell) {
    if (sameCell(cell, hoverCell)) return;
    hoverCell = cell;
    canvas.style.cursor = cell ? (cell.item ? 'grab' : 'pointer') : 'default';
    schedule();
  }
  function resetItem(item) {
    item.zoom = 1; item.ox = 0; item.oy = 0;
    schedule();
  }
  function zoomItem(item, factor) {
    item.zoom = clamp(item.zoom * factor, 1, MAX_ZOOM);
    schedule();
  }

  const pointers = new Map();
  let drag = null;
  let lastTap = { t: 0, item: null };

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const p = toCanvasXY(e);
    pointers.set(e.pointerId, p);
    canvas.setPointerCapture(e.pointerId);
    if (pointers.size === 1) {
      const cell = hitTest(p);
      drag = { cell, last: p, start: p, moved: false, pinch: null };
      if (cell && cell.item) { canvas.style.cursor = 'grabbing'; hoverCell = cell; schedule(); }
    } else if (pointers.size === 2 && drag && drag.cell && drag.cell.item) {
      const [a, b] = Array.from(pointers.values());
      drag.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: drag.cell.item.zoom };
      drag.moved = true;
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const p = toCanvasXY(e);
    if (!pointers.has(e.pointerId)) {
      if (e.pointerType === 'mouse') setHover(hitTest(p));
      return;
    }
    pointers.set(e.pointerId, p);
    if (!drag || !drag.cell || !drag.cell.item) {
      if (drag && Math.hypot(p.x - drag.start.x, p.y - drag.start.y) > 6 * dpr) drag.moved = true;
      return;
    }
    const item = drag.cell.item;
    if (drag.pinch && pointers.size >= 2) {
      const [a, b] = Array.from(pointers.values());
      item.zoom = clamp((drag.pinch.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / drag.pinch.dist, 1, MAX_ZOOM);
      schedule();
      return;
    }
    const dx = p.x - drag.last.x;
    const dy = p.y - drag.last.y;
    drag.last = p;
    if (Math.hypot(p.x - drag.start.x, p.y - drag.start.y) > 4 * dpr) drag.moved = true;
    const g = itemGeom(item, drag.cell.rect);
    if (g.sx > 0) item.ox = clamp(item.ox + dx / g.sx, -1, 1);
    if (g.sy > 0) item.oy = clamp(item.oy + dy / g.sy, -1, 1);
    schedule();
  });

  function endPointer(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pointers.size > 0) {
      if (drag) { drag.pinch = null; drag.last = Array.from(pointers.values())[0]; }
      return;
    }
    if (drag && e.type === 'pointerup' && !drag.moved) {
      const cell = drag.cell;
      if (cell && !cell.item) {
        openPicker(cell.side);
      } else if (cell && cell.item && e.pointerType !== 'mouse') {
        // スマホのダブルタップでリセット
        const now = performance.now();
        if (lastTap.item === cell.item && now - lastTap.t < 320) { resetItem(cell.item); lastTap = { t: 0, item: null }; }
        else lastTap = { t: now, item: cell.item };
      }
    }
    drag = null;
    if (e.pointerType === 'mouse') {
      const cell = hitTest(toCanvasXY(e));
      hoverCell = null;
      setHover(cell);
    } else if (hoverCell) {
      hoverCell = null;
      schedule();
    }
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && !pointers.size) setHover(null); });

  canvas.addEventListener('wheel', (e) => {
    const cell = hitTest(toCanvasXY(e));
    if (!cell || !cell.item) return;
    e.preventDefault();
    const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    zoomItem(cell.item, Math.exp(-delta * 0.0018));
  }, { passive: false });

  canvas.addEventListener('dblclick', (e) => {
    const cell = hitTest(toCanvasXY(e));
    if (cell && cell.item) { resetItem(cell.item); toast('位置と拡大をリセットしました'); }
  });

  /* ---------- ドラッグ & ドロップ ---------- */
  const overlay = $('#dropOverlay');
  let dragDepth = 0;
  const isFileDrag = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  function sideFromPoint(e) {
    const r = wrap.getBoundingClientRect();
    return e.clientX < r.left + r.width / 2 ? 'before' : 'after';
  }
  wrap.addEventListener('dragenter', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    dragDepth++;
    overlay.classList.add('show');
  });
  wrap.addEventListener('dragover', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    const side = sideFromPoint(e);
    $$('.drop-half', overlay).forEach((el) => el.classList.toggle('active', el.dataset.side === side));
  });
  wrap.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) overlay.classList.remove('show');
  });
  wrap.addEventListener('drop', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    dragDepth = 0;
    overlay.classList.remove('show');
    addFiles(sideFromPoint(e), e.dataTransfer.files);
  });
  // ページ外へのドロップで画像が開いてしまうのを防ぐ
  window.addEventListener('dragover', (e) => { if (isFileDrag(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => { if (isFileDrag(e)) e.preventDefault(); });

  $$('.dropzone').forEach((dz) => {
    const side = dz.dataset.side;
    const input = $('input[type=file]', dz);
    input.addEventListener('change', () => { addFiles(side, input.files); input.value = ''; });
    dz.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); }
    });
    dz.addEventListener('dragover', (e) => { if (isFileDrag(e)) { e.preventDefault(); dz.classList.add('dragover'); } });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', (e) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      dz.classList.remove('dragover');
      addFiles(side, e.dataTransfer.files);
    });
  });
  function openPicker(side) {
    $(`.dropzone[data-side="${side}"] input[type=file]`).click();
  }

  // 貼り付け：空いている側（両方埋まっていれば After）へ
  document.addEventListener('paste', (e) => {
    if (e.target && e.target.matches && e.target.matches('input[type=text]')) return;
    const files = Array.from(e.clipboardData ? e.clipboardData.files : []);
    if (!files.length) return;
    e.preventDefault();
    const side = !items.before.length ? 'before' : 'after';
    addFiles(side, files);
  });

  /* ================= サムネイル一覧 ================= */
  const ICONS = {
    up: '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="m12 8-6 6 1.4 1.4 4.6-4.6 4.6 4.6L18 14z"/></svg>',
    down: '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="m12 16 6-6-1.4-1.4-4.6 4.6-4.6-4.6L6 10z"/></svg>',
    del: '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6L19 6.4 17.6 5 12 10.6z"/></svg>',
  };
  function renderThumbs() {
    for (const side of SIDES) {
      const list = items[side];
      const ul = $(`.thumbs[data-side="${side}"]`);
      ul.textContent = '';
      list.forEach((it, i) => {
        const li = document.createElement('li');
        li.className = 'thumb';
        const img = document.createElement('img');
        img.src = it.url;
        img.alt = '';
        const name = document.createElement('span');
        name.className = 'thumb-name';
        name.textContent = it.name;
        name.title = `${it.name}（${it.w}×${it.h}）`;
        const acts = document.createElement('div');
        acts.className = 'thumb-actions';
        const mk = (act, label, disabled, cls = '') => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = `icon-btn ${cls}`;
          b.innerHTML = ICONS[act];
          b.setAttribute('aria-label', label);
          b.title = label;
          b.disabled = disabled;
          b.addEventListener('click', () => {
            if (act === 'del') removeItem(side, it.id);
            else moveItem(side, it.id, act === 'up' ? -1 : 1);
          });
          return b;
        };
        if (list.length > 1) {
          acts.append(mk('up', '前へ', i === 0), mk('down', '後ろへ', i === list.length - 1));
        }
        acts.append(mk('del', '削除', false, 'del'));
        li.append(img, name, acts);
        ul.append(li);
      });
      $(`#count-${side}`).textContent = `${list.length}枚`;
      $(`.side[data-side="${side}"]`).classList.toggle('has-items', list.length > 0);
    }
    $('#clearBtn').disabled = !hasAny();
    $('#swapBtn').disabled = !hasAny();
  }

  $('#swapBtn').addEventListener('click', () => {
    const b = items.before;
    items.before = items.after;
    items.after = b;
    refresh();
    toast('Before と After を入れ替えました');
  });
  $('#clearBtn').addEventListener('click', () => {
    if (!hasAny()) return;
    if (!confirm('追加した画像をすべて削除しますか？')) return;
    for (const side of SIDES) { items[side].forEach((it) => URL.revokeObjectURL(it.url)); items[side] = []; }
    refresh();
  });

  /* ================= 設定 UI ================= */
  function buildRatioChips() {
    const box = $('#ratioChips');
    for (const r of RATIOS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ratio-btn';
      b.setAttribute('role', 'radio');
      b.dataset.value = r.id;
      const k = 28 / Math.max(r.w, r.h);
      b.innerHTML = `<span class="shape-box"><span class="shape" style="width:${Math.round(r.w * k)}px;height:${Math.round(r.h * k)}px"></span></span>
        <span class="r">${r.id}</span><span class="d">${r.desc}</span>`;
      b.addEventListener('click', () => setSetting('ratio', r.id));
      box.append(b);
    }
  }

  function setSetting(key, value) {
    if (typeof DEFAULTS[key] === 'number') value = Number(value);
    if (typeof DEFAULTS[key] === 'boolean') value = Boolean(value);
    S[key] = value;
    saveSettings();
    syncUI();
    if (key === 'ratio' || key === 'size') sizeCanvas();
    schedule();
  }

  function sliderFill(input) {
    const min = Number(input.min), max = Number(input.max);
    input.style.setProperty('--p', `${((Number(input.value) - min) / (max - min)) * 100}%`);
  }

  function syncUI() {
    $$('.ratio-btn').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.value === S.ratio)));
    $$('.seg[data-key]').forEach((seg) => {
      $$('button', seg).forEach((b) => {
        b.setAttribute('role', 'radio');
        b.setAttribute('aria-checked', String(String(S[seg.dataset.key]) === b.dataset.value));
      });
    });
    $$('.swatches[data-key]').forEach((sw) => {
      const key = sw.dataset.key;
      let matched = false;
      $$('button', sw).forEach((b) => {
        const on = b.dataset.value.toLowerCase() === String(S[key]).toLowerCase();
        matched = matched || on;
        b.setAttribute('aria-checked', String(on));
      });
      const custom = $('.swatch-custom', sw);
      custom.classList.toggle('active', !matched);
      const ci = $('input[type=color]', sw);
      if (S[key] !== 'transparent') ci.value = S[key];
      if (!matched) custom.style.background = S[key];
      else custom.style.background = '';
    });
    $$('input[type=range][data-key]').forEach((inp) => {
      inp.value = S[inp.dataset.key];
      sliderFill(inp);
      const out = $(`output[data-for="${inp.dataset.key}"]`);
      if (out) out.textContent = inp.dataset.key === 'letterSpacing' ? `${S.letterSpacing}` : String(S[inp.dataset.key]);
    });
    $$('input[type=checkbox][data-key]').forEach((inp) => { inp.checked = !!S[inp.dataset.key]; });
    const gapInput = $('#gap');
    gapInput.disabled = S.linkGap;
    gapInput.closest('.field').classList.toggle('is-disabled', S.linkGap);
    if (S.linkGap) {
      gapInput.value = Math.min(S.padding, Number(gapInput.max));
      sliderFill(gapInput);
      $('output[data-for="gap"]').textContent = String(S.padding);
    }
    $$('input[type=text][data-key]').forEach((inp) => {
      if (document.activeElement !== inp) inp.value = S[inp.dataset.key];
      inp.disabled = !S.showLabels;
    });
    $('.label-inputs').classList.toggle('disabled', !S.showLabels);

    const note = $('#exportNote');
    note.textContent = (S.bg === 'transparent' && S.format === 'jpeg')
      ? 'JPG は透明にできないため、背景は白になります。'
      : '';
    updateExportState();
  }

  function bindControls() {
    $$('.seg[data-key]').forEach((seg) => {
      seg.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (b) setSetting(seg.dataset.key, b.dataset.value);
      });
    });
    $$('.swatches[data-key]').forEach((sw) => {
      sw.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (b) setSetting(sw.dataset.key, b.dataset.value);
      });
      const ci = $('input[type=color]', sw);
      ci.addEventListener('input', () => setSetting(sw.dataset.key, ci.value));
    });
    $$('input[type=range][data-key]').forEach((inp) => {
      inp.addEventListener('input', () => setSetting(inp.dataset.key, inp.value));
    });
    $$('input[type=checkbox][data-key]').forEach((inp) => {
      inp.addEventListener('change', () => setSetting(inp.dataset.key, inp.checked));
    });
    $$('input[type=text][data-key]').forEach((inp) => {
      inp.addEventListener('input', () => setSetting(inp.dataset.key, inp.value));
    });
    $('#resetBtn').addEventListener('click', () => {
      for (const k of DESIGN_KEYS) S[k] = DEFAULTS[k];
      S.beforeText = DEFAULTS.beforeText;
      S.afterText = DEFAULTS.afterText;
      saveSettings();
      syncUI();
      schedule();
      toast('デザインを初期値に戻しました');
    });
  }

  /* ================= 書き出し ================= */
  const dlBtn = $('#downloadBtn');
  const shareBtn = $('#shareBtn');

  function updateExportState() {
    dlBtn.disabled = !hasAny();
    shareBtn.disabled = !hasAny();
    $('span', dlBtn).textContent = hasAny()
      ? `画像をダウンロード（${S.format === 'jpeg' ? 'JPG' : 'PNG'}）`
      : 'まず画像を追加してください';
  }

  async function renderExport() {
    await fontsReady;
    const { w, h } = outputSize();
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const x = c.getContext('2d');
    drawScene(x, w, h, { preview: false, opaque: S.format === 'jpeg' });
    const type = S.format === 'jpeg' ? 'image/jpeg' : 'image/png';
    const blob = await new Promise((res) => c.toBlob(res, type, 0.93));
    if (!blob) throw new Error('toBlob failed');
    const name = `before-after_${stamp()}.${S.format === 'jpeg' ? 'jpg' : 'png'}`;
    return { blob, name, type };
  }
  function stamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  async function withBusy(btn, fn) {
    if (btn.disabled) return;
    const html = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span>作成中…</span>';
    try { await fn(); }
    catch (err) { if (err && err.name !== 'AbortError') { console.error(err); toast('書き出しに失敗しました。画像サイズを小さくしてお試しください', 4000); } }
    finally { btn.innerHTML = html; updateExportState(); }
  }

  dlBtn.addEventListener('click', () => withBusy(dlBtn, async () => {
    const { blob, name } = await renderExport();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast(`保存しました：${name}`);
  }));

  // スマホでは「共有」から写真アプリに保存できる
  try {
    const probe = new File([new Blob(['x'], { type: 'image/png' })], 'probe.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [probe] })) shareBtn.hidden = false;
  } catch { /* unsupported */ }
  shareBtn.addEventListener('click', () => withBusy(shareBtn, async () => {
    const { blob, name, type } = await renderExport();
    await navigator.share({ files: [new File([blob], name, { type })], title: 'Before / After' });
  }));

  /* ================= フォント ================= */
  function updateFontNote() {
    $('#fontNote').textContent = 'フォント：Helvetica（端末に無い場合は Arimo / Arial などのよく似た書体）';
  }
  const fontsReady = (document.fonts
    ? Promise.all([400, 700].map((w) => document.fonts.load(`${w} 40px Arimo`))).catch(() => {})
    : Promise.resolve()
  ).then(() => { updateFontNote(); schedule(); });

  /* ================= その他 ================= */
  let toastTimer = 0;
  function toast(msg, ms = 2200) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), ms);
  }

  function refresh() {
    renderThumbs();
    updateExportState();
    schedule();
  }

  if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
    $('#hint').innerHTML = '<b>ドラッグ</b>で位置調整　<b>ピンチ</b>で拡大　<b>ダブルタップ</b>で戻す';
  }

  buildRatioChips();
  bindControls();
  syncUI();
  sizeCanvas();
  renderThumbs();
  schedule();
  new ResizeObserver(() => { sizeCanvas(); schedule(); }).observe(wrap);
  window.addEventListener('resize', () => { sizeCanvas(); schedule(); });

  // 動作確認用（コンソールから参照できる）
  window.__bam = { items, get settings() { return S; }, addFiles, renderExport };
})();
