// Planning Journal (Admin Tools): a private board of Ideas, Tasks, and Notes with numbered
// Sections and Subsections, joined by hierarchy lines, plus sticky-note Comments.
// Only the admin account can open it; Firestore rules (planningJournal/{worksheetId}) enforce
// the same thing on the server. Each worksheet is one Firestore document.
//
// Layout: every Idea, Task, or Note (a "top" box) sits wherever it was placed on the graph paper
// (x, y). Its Sections and Subsections sit on that box's own grid of columns and rows (col, row,
// counted from the top box), so everything under one top box stays evenly spaced. Column widths
// follow the widest box in the column; row heights follow the tallest box in the row.
import {
  db, auth, collection, doc, getDocs, setDoc, deleteDoc, onAuthStateChanged,
} from '../firebase.js';

const ADMIN_EMAIL = 'samaharmon@icloud.com';
const COLLECTION = 'planningJournal';
const LAST_WORKSHEET_KEY = 'poolproPlanningWorksheet';
const EXPANDED_KEY = 'poolproPlanningExpanded';
const LAYOUT_VERSION = 2;

const DEFAULT_W = 280; // starting width of a box
const COMMENT_W = 210; // starting width of a sticky note
const MIN_W = 160;
const MIN_COMMENT_W = 140;
const MAX_W = 1200;
const GAP_X = 56; // space between columns
const GAP_Y = 48; // space between rows
const MIN_ROW_H = 52;
const GRID = 28; // graph-paper square; top boxes snap to it
const FREE_GAP = 24; // space a new top box must keep from other boxes
const MARGIN_X = 420; // extra worksheet space kept around everything on it
const MARGIN_Y = 320;
const LEGACY_PAD = 32;
const UNDO_LIMIT = 60;

const TOP_KINDS = { idea: 'Idea', task: 'Task', note: 'Note' };
const COMMENT_COLORS = [
  { key: 'yellow', label: 'Yellow' },
  { key: 'pink', label: 'Pink' },
  { key: 'blue', label: 'Blue' },
  { key: 'green', label: 'Green' },
  { key: 'orange', label: 'Orange' },
  { key: 'purple', label: 'Purple' },
];

const $ = (id) => document.getElementById(id);
const els = {
  bar: $('pjBar'),
  status: $('pjStatus'),
  wrap: $('pjBoardWrap'),
  board: $('pjBoard'),
  lines: $('pjLines'),
  hint: $('pjCellHint'),
  addWorksheet: $('pjAddWorksheetBtn'),
  existing: $('pjExistingBtn'),
  title: $('pjWorksheetTitle'),
  collapseAll: $('pjCollapseAllBtn'),
  expandAll: $('pjExpandAllBtn'),
  formatBar: $('pjFormatBar'),
  editControls: $('pjEditControls'),
  editBtn: $('pjEditBtn'),
  saveBtn: $('pjSaveBtn'),
  undoBtn: $('pjUndoBtn'),
  deleteBtn: $('pjDeleteBtn'),
};

let worksheets = []; // [{ id, title, objects, comments, updatedAt }]
let current = null; // the open worksheet (a working copy while editing)
let editing = false;
let dirty = false;
let undoStack = [];
let selectedId = '';
const nodes = new Map(); // object/comment id -> element
const rects = new Map(); // object/comment id -> { x, y, w, h } in worksheet coordinates
let trees = []; // one lattice per top box (see treeOf)
let origin = null; // worksheet coordinate shown at the board's top-left corner
let basePaths = '';

// ---------------------------------------------------------------- helpers
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const clone = (value) => JSON.parse(JSON.stringify(value));
const snap = (v) => Math.round(v / GRID) * GRID;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Explain a database "permission denied" plainly (the Planning Journal rules must be deployed)
function failureText(message, err) {
  if (err && (err.code === 'permission-denied' || /permission/i.test(err.message || ''))) {
    return `${message} (The database refused access: the Planning Journal security rules have not been deployed yet.)`;
  }
  return message;
}

function setStatus(text, isError = false) {
  els.status.textContent = text || '';
  els.status.hidden = !text;
  els.status.classList.toggle('error', !!text && isError);
}

// Saved text is shown again with innerHTML, so drop anything that could run code
function cleanHtml(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = String(html || '');
  tpl.content.querySelectorAll('script, style, iframe, object, embed, link, meta, form').forEach((n) => n.remove());
  tpl.content.querySelectorAll('*').forEach((n) => {
    [...n.attributes].forEach((attr) => {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || (['href', 'src', 'xlink:href'].includes(name) && /^\s*javascript:/i.test(attr.value))) {
        n.removeAttribute(attr.name);
      }
    });
  });
  return tpl.innerHTML;
}

function toRoman(n) {
  const map = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let out = '';
  map.forEach(([v, s]) => { while (n >= v) { out += s; n -= v; } });
  return out;
}

function toAlpha(n) {
  let out = '';
  while (n > 0) { n -= 1; out = String.fromCharCode(65 + (n % 26)) + out; n = Math.floor(n / 26); }
  return out;
}

// Sections: I, II, III. Subsections change style at each lower level: A, B → 1, 2 → a, b → i, ii
const SUB_STYLES = [
  (n) => toAlpha(n),
  (n) => String(n),
  (n) => toAlpha(n).toLowerCase(),
  (n) => toRoman(n).toLowerCase(),
];

// This login (the login token's sign-in time): open boxes stay open until the next login
function loginSignature() {
  try {
    const token = JSON.parse(localStorage.getItem('loginToken') || 'null');
    return token ? String(token.verifiedAt || token.expires || '') : '';
  } catch {
    return '';
  }
}

function readExpanded() {
  try {
    const saved = JSON.parse(localStorage.getItem(EXPANDED_KEY) || 'null');
    if (saved && saved.sig === loginSignature() && Array.isArray(saved.ids)) return new Set(saved.ids);
  } catch { /* ignore */ }
  return new Set();
}

let expanded = readExpanded();
function saveExpanded() {
  try { localStorage.setItem(EXPANDED_KEY, JSON.stringify({ sig: loginSignature(), ids: [...expanded] })); } catch { /* ignore */ }
}
function setExpanded(id, open) {
  if (open) expanded.add(id); else expanded.delete(id);
  saveExpanded();
}

// ---------------------------------------------------------------- hierarchy
const getObj = (id) => current?.objects.find((o) => o.id === id) || null;
const getComment = (id) => current?.comments.find((c) => c.id === id) || null;
const childrenOf = (id) => current.objects.filter((o) => o.parentId === id);
const isTop = (obj) => !obj.parentId;
const colOf = (obj) => (isTop(obj) ? 0 : obj.col);
const rowOf = (obj) => (isTop(obj) ? 0 : obj.row);
const boxWidth = (obj) => clamp(Number(obj.w) || DEFAULT_W, MIN_W, MAX_W);
const commentWidth = (c) => clamp(Number(c.w) || COMMENT_W, MIN_COMMENT_W, MAX_W);

function subLevel(obj) {
  let level = 0;
  let parent = getObj(obj.parentId);
  while (parent && parent.kind === 'subsection') { level += 1; parent = getObj(parent.parentId); }
  return level;
}

function markerFor(obj) {
  if (TOP_KINDS[obj.kind]) return '';
  const siblings = current.objects
    .filter((o) => o.parentId === obj.parentId && o.kind === obj.kind)
    .sort((a, b) => (a.row - b.row) || (a.col - b.col));
  const n = siblings.indexOf(obj) + 1;
  if (obj.kind === 'section') return `${toRoman(n)}.`;
  return `${SUB_STYLES[subLevel(obj) % SUB_STYLES.length](n)}.`;
}

function descendantsOf(id) {
  const out = [];
  const walk = (pid) => childrenOf(pid).forEach((c) => { out.push(c); walk(c.id); });
  walk(id);
  return out;
}

function nameOf(obj) {
  const name = String(obj.title || '').trim() || 'Untitled';
  return TOP_KINDS[obj.kind] ? `${TOP_KINDS[obj.kind]}: ${name}` : `${markerFor(obj)} ${name}`;
}

// Worksheets made before free placement kept every box on one shared grid. Each top box now gets
// a spot on the graph paper where it used to be, and its boxes keep their places relative to it.
function migrateLayout(sheet) {
  if (sheet.layoutVersion === LAYOUT_VERSION) return;
  const byId = new Map(sheet.objects.map((o) => [o.id, o]));
  const rootOf = (o) => {
    let r = o;
    for (let guard = 0; r.parentId && byId.get(r.parentId) && guard < 200; guard += 1) r = byId.get(r.parentId);
    return r;
  };
  const base = new Map();
  sheet.objects.forEach((o) => {
    const r = rootOf(o);
    if (!base.has(r.id)) base.set(r.id, { col: Number(r.col) || 0, row: Number(r.row) || 0 });
  });
  const roots = new Map(sheet.objects.map((o) => [o.id, rootOf(o)]));
  sheet.objects.forEach((o) => {
    const r = roots.get(o.id);
    const b = base.get(r.id);
    if (o === r) {
      o.parentId = null;
      o.x = snap(LEGACY_PAD + b.col * (DEFAULT_W + GAP_X));
      o.y = snap(LEGACY_PAD + b.row * (MIN_ROW_H + GAP_Y + 40));
      delete o.col;
      delete o.row;
    } else {
      o.col = (Number(o.col) || 0) - b.col;
      o.row = (Number(o.row) || 0) - b.row;
    }
  });
  sheet.layoutVersion = LAYOUT_VERSION;
}

// ---------------------------------------------------------------- undo / dirty
function snapshot() {
  return clone({ objects: current.objects, comments: current.comments });
}

function pushUndo() {
  if (!editing || !current) return;
  undoStack.push(snapshot());
  if (undoStack.length > UNDO_LIMIT) undoStack.shift();
  updateButtons();
}

function markDirty() {
  dirty = true;
  updateButtons();
}

function updateButtons() {
  els.undoBtn.disabled = !editing || !undoStack.length;
  els.deleteBtn.disabled = !current || !editing;
  els.deleteBtn.title = selectedId ? 'Delete the selected box' : 'Delete this worksheet';
  els.editBtn.classList.toggle('active', !editing);
  els.editBtn.disabled = editing || !current;
  els.saveBtn.classList.toggle('active', editing);
  els.saveBtn.disabled = !editing;
  els.collapseAll.disabled = !current;
  els.expandAll.disabled = !current;
  els.title.readOnly = !editing;
  els.title.disabled = !current;
  els.formatBar.hidden = !editing;
  const thumb = els.editControls.querySelector('.sanitation-controls-thumb');
  if (thumb) thumb.style.transform = editing ? 'translateX(0%)' : 'translateX(100%)';
  document.body.classList.toggle('pj-editing', editing);
}

// ---------------------------------------------------------------- rendering
function boxClasses(obj) {
  if (TOP_KINDS[obj.kind]) return `pj-box pj-top pj-kind-${obj.kind}`;
  if (obj.kind === 'section') return 'pj-box pj-section';
  return `pj-box pj-subsection ${subLevel(obj) % 2 ? 'pj-sub-b' : 'pj-sub-a'}`;
}

const RESIZE_HANDLE = '<span class="pj-resize" aria-hidden="true" title="Drag to change the width"></span>';

function buildBox(obj) {
  const box = document.createElement('div');
  box.dataset.id = obj.id;
  box.innerHTML = `
    <div class="pj-box-head">
      <button type="button" class="pj-fold" aria-label="Show or hide details"><span aria-hidden="true">▾</span></button>
      <span class="pj-marker"></span>
      <input type="text" class="pj-title" maxlength="120" placeholder="Title (required)" aria-label="Title" />
    </div>
    <div class="pj-box-body">
      <div class="pj-text" data-placeholder="Add details…"></div>
    </div>
    ${RESIZE_HANDLE}
  `;
  box.querySelector('.pj-title').value = obj.title || '';
  box.querySelector('.pj-text').innerHTML = cleanHtml(obj.body);
  return box;
}

function buildComment(comment) {
  const note = document.createElement('div');
  note.dataset.id = comment.id;
  note.innerHTML = `
    <div class="pj-comment-head">
      <button type="button" class="pj-fold" aria-label="Show or hide comment"><span aria-hidden="true">▾</span></button>
      <input type="text" class="pj-title" maxlength="80" placeholder="Comment" aria-label="Comment title (optional)" />
      <span class="pj-drag" aria-hidden="true" title="Drag to move">⠿</span>
    </div>
    <div class="pj-box-body">
      <div class="pj-text" data-placeholder="Write a comment…"></div>
    </div>
    ${RESIZE_HANDLE}
  `;
  note.querySelector('.pj-title').value = comment.title || '';
  note.querySelector('.pj-text').innerHTML = cleanHtml(comment.body);
  return note;
}

function applyEditable(node) {
  node.querySelectorAll('.pj-title').forEach((input) => { input.readOnly = !editing; });
  node.querySelectorAll('.pj-text').forEach((text) => { text.contentEditable = editing ? 'true' : 'false'; });
}

function renderBoard() {
  if (!current) return;
  const keep = new Set([...current.objects.map((o) => o.id), ...current.comments.map((c) => c.id)]);
  nodes.forEach((node, id) => { if (!keep.has(id)) { node.remove(); nodes.delete(id); } });

  current.objects.forEach((obj) => {
    let node = nodes.get(obj.id);
    if (!node) { node = buildBox(obj); nodes.set(obj.id, node); els.board.appendChild(node); resizeObserver.observe(node); }
    node.className = boxClasses(obj);
    node.classList.toggle('is-open', expanded.has(obj.id));
    node.classList.toggle('pj-selected', selectedId === obj.id);
    node.querySelector('.pj-fold').setAttribute('aria-expanded', String(expanded.has(obj.id)));
    const kindBadge = TOP_KINDS[obj.kind];
    node.querySelector('.pj-marker').textContent = kindBadge || '';
    node.querySelector('.pj-marker').classList.toggle('pj-kind-badge', !!kindBadge);
    // Boxes in columns to the left of their top box grow leftward, so their handle is on the left
    node.querySelector('.pj-resize').classList.toggle('pj-resize-left', !isTop(obj) && obj.col < 0);
    applyEditable(node);
  });

  current.comments.forEach((comment) => {
    let node = nodes.get(comment.id);
    if (!node) { node = buildComment(comment); nodes.set(comment.id, node); els.board.appendChild(node); resizeObserver.observe(node); }
    node.className = `pj-comment pj-comment-${comment.color || 'yellow'}`;
    node.classList.toggle('is-open', expanded.has(comment.id));
    node.classList.toggle('pj-selected', selectedId === comment.id);
    node.querySelector('.pj-fold').setAttribute('aria-expanded', String(expanded.has(comment.id)));
    applyEditable(node);
  });

  layout();
}

// The columns and rows under one top box. The top box is column 0, row 0; columns to its left
// are negative. Empty columns and rows get the starting width and the smallest height.
function treeOf(root) {
  const members = descendantsOf(root.id);
  const colWidths = new Map([[0, boxWidth(root)]]);
  const rowHeights = new Map([[0, nodes.get(root.id)?.offsetHeight || MIN_ROW_H]]);
  members.forEach((o) => {
    colWidths.set(o.col, Math.max(colWidths.get(o.col) || 0, boxWidth(o)));
    rowHeights.set(o.row, Math.max(rowHeights.get(o.row) || 0, nodes.get(o.id)?.offsetHeight || MIN_ROW_H));
  });
  const minCol = Math.min(...colWidths.keys());
  const maxCol = Math.max(...colWidths.keys());
  const minRow = Math.min(...rowHeights.keys());
  const maxRow = Math.max(...rowHeights.keys());
  const colW = (c) => colWidths.get(c) || DEFAULT_W;
  const rowH = (r) => Math.max(MIN_ROW_H, rowHeights.get(r) || 0);

  // Column 0 is centred on the top box, which never moves
  const left = new Map([[0, root.x + boxWidth(root) / 2 - colW(0) / 2]]);
  for (let c = 1; c <= maxCol + 1; c += 1) left.set(c, left.get(c - 1) + colW(c - 1) + GAP_X);
  for (let c = -1; c >= minCol - 1; c -= 1) left.set(c, left.get(c + 1) - GAP_X - colW(c));
  const top = new Map([[0, root.y]]);
  for (let r = 1; r <= maxRow + 1; r += 1) top.set(r, top.get(r - 1) + rowH(r - 1) + GAP_Y);
  for (let r = -1; r >= minRow; r -= 1) top.set(r, top.get(r + 1) - GAP_Y - rowH(r));

  const all = [root, ...members];
  const cells = new Map(all.map((o) => [`${colOf(o)},${rowOf(o)}`, o]));
  return { root, all, members, minCol, maxCol, minRow, maxRow, colW, rowH, left, top, cells, colUsed: (c) => colWidths.has(c) };
}

function rectIn(tree, obj) {
  const c = colOf(obj);
  const r = rowOf(obj);
  const w = boxWidth(obj);
  return {
    x: tree.left.get(c) + (tree.colW(c) - w) / 2,
    y: tree.top.get(r),
    w,
    h: nodes.get(obj.id)?.offsetHeight || MIN_ROW_H,
    rowBottom: tree.top.get(r) + tree.rowH(r),
  };
}

// Places every box, sizes the worksheet to fit (plus room to grow on every side), and draws the lines
function layout() {
  if (!current) return;
  current.objects.forEach((o) => { const n = nodes.get(o.id); if (n) n.style.width = `${boxWidth(o)}px`; });
  current.comments.forEach((c) => { const n = nodes.get(c.id); if (n) n.style.width = `${commentWidth(c)}px`; });

  rects.clear();
  trees = current.objects.filter(isTop).map(treeOf);
  trees.forEach((tree) => tree.all.forEach((o) => rects.set(o.id, rectIn(tree, o))));
  current.comments.forEach((c) => {
    rects.set(c.id, { x: c.x, y: c.y, w: commentWidth(c), h: nodes.get(c.id)?.offsetHeight || 60 });
  });

  // A blank worksheet is exactly the size of the view; the space grows as boxes are added
  const viewW = els.wrap.clientWidth || 1000;
  const viewH = els.wrap.clientHeight || 600;
  let minX = 0;
  let minY = 0;
  let maxX = viewW;
  let maxY = viewH;
  rects.forEach((r) => {
    minX = Math.min(minX, r.x - MARGIN_X);
    minY = Math.min(minY, r.y - MARGIN_Y);
    maxX = Math.max(maxX, r.x + r.w + MARGIN_X);
    maxY = Math.max(maxY, r.y + r.h + MARGIN_Y);
  });
  const previous = origin;
  origin = { x: Math.floor(minX), y: Math.floor(minY) };

  rects.forEach((r, id) => {
    const node = nodes.get(id);
    if (!node) return;
    node.style.left = `${r.x - origin.x}px`;
    node.style.top = `${r.y - origin.y}px`;
  });
  current.objects.forEach((o) => {
    const marker = nodes.get(o.id)?.querySelector('.pj-marker');
    if (marker) marker.textContent = TOP_KINDS[o.kind] || markerFor(o);
  });

  const width = Math.ceil(maxX - minX);
  const height = Math.ceil(maxY - minY);
  els.board.style.width = `${width}px`;
  els.board.style.height = `${height}px`;
  const mod = (v) => ((v % GRID) + GRID) % GRID;
  els.board.style.backgroundPosition = `${mod(-origin.x)}px ${mod(-origin.y)}px`;

  // Keep the view still when space is added above or to the left
  if (!previous) {
    els.wrap.scrollLeft = -origin.x;
    els.wrap.scrollTop = -origin.y;
  } else if (previous.x !== origin.x || previous.y !== origin.y) {
    els.wrap.scrollLeft += previous.x - origin.x;
    els.wrap.scrollTop += previous.y - origin.y;
  }

  drawLines(width, height);
  if (!addPanel) hideProposal();
}

// Cladogram-style elbows: down from the parent, across, then down into the child
function elbow(p, c, childRow, parentRow) {
  const ox = origin.x;
  const oy = origin.y;
  const pcx = p.x + p.w / 2 - ox;
  const ccx = c.x + c.w / 2 - ox;
  if (childRow > parentRow) {
    const mid = p.rowBottom + GAP_Y / 2 - oy;
    return `M${pcx},${p.y + p.h - oy} V${mid} H${ccx} V${c.y - oy}`;
  }
  if (childRow < parentRow) {
    const mid = p.y - GAP_Y / 2 - oy;
    return `M${pcx},${p.y - oy} V${mid} H${ccx} V${c.y + c.h - oy}`;
  }
  const right = c.x > p.x;
  const headY = p.y + 26 - oy;
  return `M${(right ? p.x + p.w : p.x) - ox},${headY} H${(right ? c.x : c.x + c.w) - ox}`;
}

function drawLines(width, height) {
  els.lines.setAttribute('width', width);
  els.lines.setAttribute('height', height);
  const paths = [];
  current.objects.forEach((child) => {
    const parent = getObj(child.parentId);
    if (!parent || !rects.has(parent.id) || !rects.has(child.id)) return;
    paths.push(elbow(rects.get(parent.id), rects.get(child.id), rowOf(child), rowOf(parent)));
  });
  basePaths = paths.map((d) => `<path d="${d}" />`).join('');
  els.lines.innerHTML = basePaths;
}

const resizeObserver = new ResizeObserver(() => {
  if (resizeFrame) return;
  resizeFrame = requestAnimationFrame(() => { resizeFrame = 0; layout(); });
});
let resizeFrame = 0;
window.addEventListener('resize', () => layout());

// ---------------------------------------------------------------- placing new boxes
function boardPoint(event) {
  const rect = els.board.getBoundingClientRect();
  return { x: event.clientX - rect.left + (origin?.x || 0), y: event.clientY - rect.top + (origin?.y || 0) };
}

function overlapsBox(rect, gap) {
  for (const obj of current.objects) {
    const r = rects.get(obj.id);
    if (r && rect.x < r.x + r.w + gap && r.x < rect.x + rect.w + gap && rect.y < r.y + r.h + gap && r.y < rect.y + rect.h + gap) return true;
  }
  return false;
}

function columnAt(tree, x) {
  for (let c = tree.minCol - 1; c <= tree.maxCol + 1; c += 1) {
    const l = tree.left.get(c);
    if (x >= l - GAP_X / 2 && x < l + tree.colW(c) + GAP_X / 2) return c;
  }
  return null;
}

function rowAt(tree, y) {
  for (let r = 1; r <= tree.maxRow + 1; r += 1) {
    const t = tree.top.get(r);
    if (y >= t - GAP_Y / 2 && y < t + tree.rowH(r) + GAP_Y / 2) return r;
  }
  return null;
}

// Which box a new box in (c, r) belongs under: the box in the row above whose side of the
// worksheet it is on. Between two neighbours the dividing line is halfway between them, so a box
// under the left one never reaches past it to the right (and the reverse); a spot exactly halfway
// belongs to neither. Lines may not cross the lines of boxes already in that row.
function parentFor(tree, c, r) {
  const above = tree.all.filter((o) => rowOf(o) === r - 1).sort((a, b) => colOf(a) - colOf(b));
  if (!above.length) return null;
  let leftBox = null;
  let rightBox = null;
  above.forEach((o) => {
    if (colOf(o) <= c) leftBox = o;
    if (colOf(o) >= c && !rightBox) rightBox = o;
  });
  let parent = null;
  if (leftBox && colOf(leftBox) === c) parent = leftBox;
  else if (leftBox && rightBox) {
    const mid = (colOf(leftBox) + colOf(rightBox)) / 2;
    if (c < mid) parent = leftBox; else if (c > mid) parent = rightBox;
  } else parent = leftBox || rightBox;
  if (!parent) return null;

  const lo = Math.min(colOf(parent), c);
  const hi = Math.max(colOf(parent), c);
  const crosses = tree.members.some((o) => {
    if (o.row !== r || o.parentId === parent.id) return false;
    const op = getObj(o.parentId);
    if (!op) return false;
    const a = Math.min(colOf(op), o.col);
    const b = Math.max(colOf(op), o.col);
    return a <= hi && lo <= b;
  });
  return crosses ? null : parent;
}

// What a click at this point would add: a Section/Subsection attached to the one box it belongs
// under, or (away from other boxes) a new Idea, Task, or Note placed right there.
function proposalAt(point) {
  for (const tree of trees) {
    const c = columnAt(tree, point.x);
    const r = c === null ? null : rowAt(tree, point.y);
    if (r === null || tree.cells.has(`${c},${r}`)) continue;
    const parent = parentFor(tree, c, r);
    if (!parent) continue;
    const w = tree.colUsed(c) ? tree.colW(c) : DEFAULT_W;
    const rect = { x: tree.left.get(c) + (tree.colW(c) - w) / 2, y: tree.top.get(r), w, h: MIN_ROW_H };
    if (overlapsBox(rect, 8)) continue;
    return { attach: { parent, col: c, row: r, w, kind: isTop(parent) ? 'section' : 'subsection', rect } };
  }
  const rect = { x: snap(point.x - DEFAULT_W / 2), y: snap(point.y - MIN_ROW_H / 2), w: DEFAULT_W, h: MIN_ROW_H };
  if (!overlapsBox(rect, FREE_GAP)) return { free: { rect } };
  return {};
}

// The dashed outline (and dashed hierarchy lines) of what would be added where the pointer is
function showProposal(proposal) {
  const target = proposal.attach || proposal.free;
  if (!target) { hideProposal(); return; }
  const { rect } = target;
  els.hint.hidden = false;
  els.hint.style.left = `${rect.x - origin.x}px`;
  els.hint.style.top = `${rect.y - origin.y}px`;
  els.hint.style.width = `${rect.w}px`;
  els.hint.style.height = `${rect.h}px`;
  els.hint.querySelector('span').textContent = proposal.attach
    ? (proposal.attach.kind === 'section' ? 'Section' : 'Subsection')
    : 'Idea, Task, or Note';
  let extra = '';
  if (proposal.attach) {
    const p = rects.get(proposal.attach.parent.id);
    if (p) extra = `<path class="pj-proposed" d="${elbow(p, rect, proposal.attach.row, rowOf(proposal.attach.parent))}" />`;
  }
  els.lines.innerHTML = basePaths + extra;
}

function hideProposal() {
  els.hint.hidden = true;
  if (els.lines.innerHTML !== basePaths) els.lines.innerHTML = basePaths;
}

els.board.addEventListener('mousemove', (event) => {
  if (addPanel || resize || drag) return;
  const onEmpty = event.target === els.board || event.target === els.lines || els.lines.contains(event.target);
  if (!editing || !current || !onEmpty) { hideProposal(); return; }
  showProposal(proposalAt(boardPoint(event)));
});
els.board.addEventListener('mouseleave', () => { if (!addPanel) hideProposal(); });

// ---------------------------------------------------------------- "add" list
let addPanel = null;

function closeAddPanel() {
  if (!addPanel) return;
  const panel = addPanel;
  addPanel = null;
  panel.classList.remove('pp-select-fade-in');
  panel.classList.add('pp-select-fade-out');
  setTimeout(() => panel.remove(), 300);
  hideProposal();
}

function openAddPanel(event, proposal, point) {
  closeAddPanel();
  const panel = document.createElement('div');
  panel.className = 'pp-select-panel pj-add-panel pp-select-fade-in';
  panel.setAttribute('role', 'listbox');
  const addGroup = (label) => {
    const heading = document.createElement('div');
    heading.className = 'pp-select-group';
    heading.textContent = label;
    panel.appendChild(heading);
  };
  const addOption = (label, onPick) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pp-select-option in-group';
    btn.setAttribute('role', 'option');
    btn.textContent = label;
    btn.addEventListener('click', () => { closeAddPanel(); onPick(); });
    panel.appendChild(btn);
  };

  if (proposal.attach) {
    const a = proposal.attach;
    addGroup(`Attach to ${nameOf(a.parent)}`);
    addOption(a.kind === 'section' ? 'Section' : 'Subsection', () => addObject({
      kind: a.kind, parentId: a.parent.id, col: a.col, row: a.row, w: a.w,
    }));
  } else if (proposal.free) {
    const { rect } = proposal.free;
    addGroup('New');
    Object.entries(TOP_KINDS).forEach(([kind, label]) => addOption(label, () => addObject({
      kind, parentId: null, x: rect.x, y: rect.y, w: rect.w,
    })));
  }

  // Sticky notes: one row of colour squares
  addGroup('Comment');
  const row = document.createElement('div');
  row.className = 'pj-swatch-row';
  COMMENT_COLORS.forEach(({ key, label }) => {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    swatch.className = `pj-swatch pj-comment-${key}`;
    swatch.setAttribute('aria-label', `${label} sticky note`);
    swatch.addEventListener('click', () => { closeAddPanel(); addComment(key, point); });
    row.appendChild(swatch);
  });
  panel.appendChild(row);

  document.body.appendChild(panel);
  const width = 280;
  panel.style.width = `${width}px`;
  panel.style.maxHeight = `${Math.min(420, window.innerHeight - 24)}px`;
  const left = Math.min(event.clientX, window.innerWidth - width - 12);
  const top = Math.min(event.clientY + 6, window.innerHeight - panel.offsetHeight - 12);
  panel.style.left = `${Math.max(12, left)}px`;
  panel.style.top = `${Math.max(12, top)}px`;
  addPanel = panel;
}

document.addEventListener('mousedown', (event) => {
  if (addPanel && !addPanel.contains(event.target)) closeAddPanel();
  if (existingPanel && !existingPanel.contains(event.target) && !els.existing.contains(event.target)) closeExistingPanel();
}, true);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { closeAddPanel(); closeExistingPanel(); }
});
els.wrap.addEventListener('scroll', closeAddPanel, { passive: true });
window.addEventListener('scroll', () => { closeAddPanel(); closeExistingPanel(); }, { passive: true });

function addObject(make) {
  pushUndo();
  const obj = { id: uid(), kind: make.kind, parentId: make.parentId, title: '', body: '', w: make.w || DEFAULT_W };
  if (make.parentId) { obj.col = make.col; obj.row = make.row; } else { obj.x = make.x; obj.y = make.y; }
  current.objects.push(obj);
  if (!els.status.classList.contains('error')) setStatus('');
  setExpanded(obj.id, true);
  selectedId = obj.id;
  markDirty();
  renderBoard();
  nodes.get(obj.id)?.querySelector('.pj-title')?.focus({ preventScroll: true });
}

function addComment(color, point) {
  pushUndo();
  const comment = { id: uid(), title: '', body: '', color, x: Math.round(point.x - 20), y: Math.round(point.y - 14), w: COMMENT_W };
  current.comments.push(comment);
  if (!els.status.classList.contains('error')) setStatus('');
  setExpanded(comment.id, true);
  selectedId = comment.id;
  markDirty();
  renderBoard();
  nodes.get(comment.id)?.querySelector('.pj-text')?.focus({ preventScroll: true });
}

// ---------------------------------------------------------------- board clicks
els.board.addEventListener('click', (event) => {
  const fold = event.target.closest('.pj-fold');
  const item = event.target.closest('.pj-box, .pj-comment');
  if (fold && item) {
    const id = item.dataset.id;
    setExpanded(id, !expanded.has(id));
    item.classList.toggle('is-open', expanded.has(id));
    fold.setAttribute('aria-expanded', String(expanded.has(id)));
    layout();
    return;
  }
  if (item) {
    selectItem(item.dataset.id);
    return;
  }
  selectItem('');
  if (!editing || !current) return;
  const point = boardPoint(event);
  const proposal = proposalAt(point);
  showProposal(proposal);
  openAddPanel(event, proposal, point);
});

function selectItem(id) {
  if (selectedId === id) return;
  selectedId = id;
  nodes.forEach((node, key) => node.classList.toggle('pj-selected', key === id));
  updateButtons();
}

function setAllExpanded(open) {
  if (!current) return;
  [...current.objects, ...current.comments].forEach((item) => {
    if (open) expanded.add(item.id); else expanded.delete(item.id);
  });
  saveExpanded();
  renderBoard();
}
els.collapseAll.addEventListener('click', () => setAllExpanded(false));
els.expandAll.addEventListener('click', () => setAllExpanded(true));

// Typing: keep the worksheet in step with the boxes (and take an undo step before the first change)
let undoTakenFor = null;
els.board.addEventListener('beforeinput', (event) => {
  const field = event.target.closest('.pj-title, .pj-text');
  if (!field || !editing || undoTakenFor === field) return;
  pushUndo();
  undoTakenFor = field;
});
els.board.addEventListener('focusout', (event) => {
  if (event.target === undoTakenFor) undoTakenFor = null;
});
els.board.addEventListener('input', (event) => {
  const item = event.target.closest('.pj-box, .pj-comment');
  if (!item || !editing) return;
  const record = getObj(item.dataset.id) || getComment(item.dataset.id);
  if (!record) return;
  if (event.target.matches('.pj-title')) {
    record.title = event.target.value;
    item.classList.remove('pj-missing-title');
  } else if (event.target.matches('.pj-text')) {
    record.body = event.target.innerHTML;
  }
  markDirty();
});

// ---------------------------------------------------------------- changing widths
let resize = null;
els.board.addEventListener('pointerdown', (event) => {
  const handle = event.target.closest('.pj-resize');
  if (!handle || !editing) return;
  const node = handle.closest('.pj-box, .pj-comment');
  const record = getObj(node?.dataset.id) || getComment(node?.dataset.id);
  if (!record) return;
  event.preventDefault();
  event.stopPropagation();
  selectItem(record.id);
  const isComment = node.classList.contains('pj-comment');
  resize = {
    record,
    handle,
    isComment,
    leftSide: handle.classList.contains('pj-resize-left'),
    startX: event.clientX,
    startW: isComment ? commentWidth(record) : boxWidth(record),
    before: snapshot(),
  };
  handle.classList.add('is-active');
  handle.setPointerCapture(event.pointerId);
  hideProposal();
});
els.board.addEventListener('pointermove', (event) => {
  if (!resize) return;
  const dx = event.clientX - resize.startX;
  const w = Math.round(clamp(resize.startW + (resize.leftSide ? -dx : dx), resize.isComment ? MIN_COMMENT_W : MIN_W, MAX_W));
  if (w === resize.record.w) return;
  resize.record.w = w;
  layout();
});
const endResize = () => {
  if (!resize) return;
  resize.handle.classList.remove('is-active');
  const changed = resize.record.w !== resize.startW && resize.record.w !== undefined;
  if (changed) {
    undoStack.push(resize.before);
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    markDirty();
  }
  resize = null;
};
els.board.addEventListener('pointerup', endResize);
els.board.addEventListener('pointercancel', endResize);

// ---------------------------------------------------------------- dragging comments
let drag = null;
els.board.addEventListener('pointerdown', (event) => {
  if (!editing || resize) return;
  const head = event.target.closest('.pj-comment-head');
  if (!head || event.target.closest('.pj-fold') || (event.target.closest('.pj-title') && !event.target.closest('.pj-drag'))) return;
  const note = head.closest('.pj-comment');
  const comment = getComment(note.dataset.id);
  if (!comment) return;
  event.preventDefault();
  selectItem(comment.id);
  drag = { comment, note, startX: event.clientX, startY: event.clientY, x: comment.x, y: comment.y, before: snapshot(), moved: false };
  head.setPointerCapture(event.pointerId);
  note.classList.add('is-dragging');
});
els.board.addEventListener('pointermove', (event) => {
  if (!drag) return;
  const dx = event.clientX - drag.startX;
  const dy = event.clientY - drag.startY;
  if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
  drag.comment.x = Math.round(drag.x + dx);
  drag.comment.y = Math.round(drag.y + dy);
  drag.note.style.left = `${drag.comment.x - origin.x}px`;
  drag.note.style.top = `${drag.comment.y - origin.y}px`;
});
const endDrag = () => {
  if (!drag) return;
  drag.note.classList.remove('is-dragging');
  if (drag.moved) {
    undoStack.push(drag.before);
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    markDirty();
    layout();
  }
  drag = null;
};
els.board.addEventListener('pointerup', endDrag);
els.board.addEventListener('pointercancel', endDrag);

// ---------------------------------------------------------------- text formatting
let activeText = null;
let savedRange = null;
let hideTimer = 0;

function rangeInActive() {
  const sel = window.getSelection();
  if (!activeText || !sel?.rangeCount) return null;
  const range = sel.getRangeAt(0);
  return activeText.contains(range.commonAncestorContainer) ? range : null;
}

document.addEventListener('selectionchange', () => {
  const range = rangeInActive();
  if (!range) return;
  savedRange = range.cloneRange();
  refreshFormatState();
});

els.board.addEventListener('focusin', (event) => {
  const text = event.target.closest('.pj-text');
  if (!text || !editing) return;
  activeText = text;
  clearTimeout(hideTimer);
  els.formatBar.classList.remove('is-idle');
  refreshFormatState();
});

// Dim the formatting buttons once focus leaves the text and the toolbar
document.addEventListener('focusout', () => {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    const active = document.activeElement;
    if (active?.closest?.('.pj-text') && editing) return;
    if (active?.closest?.('#pjFormatBar')) return;
    if (document.querySelector('.pp-select-panel:not([hidden]):not(.pj-add-panel):not(.pj-existing-panel)')) return;
    activeText = null;
    els.formatBar.classList.add('is-idle');
    refreshFormatState();
  }, 180);
});

// Puts the cursor back into the text (selects all of it when nothing was highlighted)
function restoreSelection({ wholeIfEmpty = false } = {}) {
  if (!activeText) return null;
  activeText.focus({ preventScroll: true });
  let range = savedRange && activeText.contains(savedRange.commonAncestorContainer) ? savedRange : null;
  if (wholeIfEmpty && (!range || range.collapsed)) {
    range = document.createRange();
    range.selectNodeContents(activeText);
  }
  if (range) {
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }
  return range;
}

function afterFormat() {
  if (!activeText) return;
  const sel = window.getSelection();
  if (sel?.rangeCount) savedRange = sel.getRangeAt(0).cloneRange();
  const item = activeText.closest('.pj-box, .pj-comment');
  const record = getObj(item?.dataset.id) || getComment(item?.dataset.id);
  if (record) record.body = activeText.innerHTML;
  markDirty();
  refreshFormatState();
  layout();
}

function refreshFormatState() {
  ['bold', 'italic', 'underline', 'insertOrderedList', 'insertUnorderedList'].forEach((cmd) => {
    const btn = els.formatBar.querySelector(`[data-pj-cmd="${cmd}"]`);
    let on = false;
    try { on = !!rangeInActive() && document.queryCommandState(cmd); } catch { on = false; }
    btn?.classList.toggle('is-active', on);
    btn?.setAttribute('aria-pressed', String(on));
  });
  const range = rangeInActive();
  const sizeSelect = $('pjFontSize');
  if (range && document.activeElement !== sizeSelect) {
    const node = range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer : range.startContainer.parentElement;
    const px = node ? String(Math.round(parseFloat(getComputedStyle(node).fontSize))) : '';
    sizeSelect.value = [...sizeSelect.options].some((o) => o.value === px) ? px : '';
  } else if (!range && document.activeElement !== sizeSelect) {
    sizeSelect.value = '';
  }
}

els.formatBar.querySelectorAll('[data-pj-cmd]').forEach((btn) => {
  btn.addEventListener('mousedown', (event) => event.preventDefault());
  btn.addEventListener('click', () => {
    if (!activeText || !editing) return;
    pushUndo();
    restoreSelection();
    document.execCommand(btn.dataset.pjCmd, false);
    afterFormat();
  });
});

$('pjFontSize').addEventListener('change', (event) => {
  const value = event.target.value;
  if (!value || !activeText) return;
  pushUndo();
  restoreSelection({ wholeIfEmpty: true });
  try { document.execCommand('styleWithCSS', false, false); } catch { /* unsupported */ }
  document.execCommand('fontSize', false, '7');
  activeText.querySelectorAll('font[size="7"]').forEach((font) => {
    const span = document.createElement('span');
    span.style.fontSize = `${value}px`;
    // The new size replaces sizes already inside the selection
    font.querySelectorAll('[style*="font-size"]').forEach((inner) => { inner.style.fontSize = ''; });
    span.append(...font.childNodes);
    font.replaceWith(span);
  });
  afterFormat();
  event.target.value = value;
});

$('pjFontName').addEventListener('change', (event) => {
  const value = event.target.value;
  if (!value || !activeText) return;
  pushUndo();
  restoreSelection({ wholeIfEmpty: true });
  try { document.execCommand('styleWithCSS', false, true); } catch { /* unsupported */ }
  document.execCommand('fontName', false, value);
  afterFormat();
  event.target.value = '';
});

$('pjHighlight').addEventListener('change', (event) => {
  const value = event.target.value;
  if (!value || !activeText) return;
  pushUndo();
  restoreSelection({ wholeIfEmpty: true });
  try { document.execCommand('styleWithCSS', false, true); } catch { /* unsupported */ }
  document.execCommand('hiliteColor', false, value === 'none' ? 'transparent' : value);
  afterFormat();
  event.target.value = '';
});

$('pjAlign').addEventListener('change', (event) => {
  const value = event.target.value;
  if (!value || !activeText) return;
  pushUndo();
  restoreSelection();
  document.execCommand(value, false);
  afterFormat();
  event.target.value = '';
});

// Text direction: for the paragraphs in the selection, or the whole box
$('pjDirection').addEventListener('change', (event) => {
  const value = event.target.value;
  if (!value || !activeText) return;
  pushUndo();
  const range = restoreSelection();
  const blocks = [...activeText.children].filter((child) => /^(DIV|P|LI|UL|OL|H[1-6]|BLOCKQUOTE)$/.test(child.tagName)
    && range && !range.collapsed && range.intersectsNode(child));
  if (blocks.length) blocks.forEach((block) => block.setAttribute('dir', value));
  else activeText.setAttribute('dir', value);
  afterFormat();
  event.target.value = '';
});

// ---------------------------------------------------------------- toolbar actions
function enterEditing() {
  if (!current) return;
  editing = true;
  undoStack = [];
  nodes.forEach(applyEditable);
  els.formatBar.classList.add('is-idle');
  updateButtons();
  layout();
}

async function saveWorksheet() {
  if (!current) return;
  const title = String(current.title || '').trim();
  els.title.classList.toggle('pj-missing-title', !title);
  // Titles are required on the worksheet and on everything except comments
  const missing = current.objects.filter((o) => !String(o.title || '').trim());
  nodes.forEach((node) => node.classList.remove('pj-missing-title'));
  if (!title) {
    els.title.focus();
    setStatus('Add a worksheet title before saving.', true);
    return;
  }
  if (missing.length) {
    missing.forEach((o) => nodes.get(o.id)?.classList.add('pj-missing-title'));
    const first = nodes.get(missing[0].id);
    first?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
    first?.querySelector('.pj-title')?.focus({ preventScroll: true });
    setStatus(`Add a title to ${missing.length === 1 ? 'the highlighted box' : `the ${missing.length} highlighted boxes`} before saving.`, true);
    return;
  }
  els.saveBtn.disabled = true;
  els.saveBtn.textContent = 'Saving…';
  try {
    // Pick up the latest text from the boxes
    nodes.forEach((node, id) => {
      const record = getObj(id) || getComment(id);
      if (!record) return;
      record.title = node.querySelector('.pj-title')?.value || '';
      record.body = node.querySelector('.pj-text')?.innerHTML || '';
    });
    const data = {
      title,
      layoutVersion: LAYOUT_VERSION,
      objects: current.objects,
      comments: current.comments,
      createdAt: current.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await setDoc(doc(db, COLLECTION, current.id), data);
    current.title = title;
    els.title.value = title;
    const idx = worksheets.findIndex((w) => w.id === current.id);
    const saved = { id: current.id, ...clone(data) };
    if (idx >= 0) worksheets[idx] = saved; else worksheets.push(saved);
    editing = false;
    dirty = false;
    undoStack = [];
    activeText = null;
    nodes.forEach(applyEditable);
    setStatus('');
  } catch (err) {
    console.error('[PoolPro] Could not save the worksheet:', err);
    setStatus(failureText('Could not save the worksheet. Please try again.', err), true);
  } finally {
    els.saveBtn.textContent = 'Save';
    updateButtons();
    layout();
  }
}

function undo() {
  if (!editing || !undoStack.length) return;
  const previous = undoStack.pop();
  current.objects = previous.objects;
  current.comments = previous.comments;
  // Rebuild the boxes so their text matches the restored copy
  nodes.forEach((node) => node.remove());
  nodes.clear();
  if (selectedId && !getObj(selectedId) && !getComment(selectedId)) selectedId = '';
  markDirty();
  renderBoard();
}

async function deleteSelectedOrWorksheet() {
  if (!current || !editing) return;
  const confirm = window.showPoolProConfirmation || (async ({ message }) => window.confirm(message));
  if (selectedId) {
    const obj = getObj(selectedId);
    const comment = getComment(selectedId);
    if (obj) {
      const below = descendantsOf(obj.id);
      if (below.length) {
        const ok = await confirm({
          title: 'Delete Box',
          message: `Delete “${obj.title || 'Untitled'}” and the ${below.length} section${below.length === 1 ? '' : 's'}/subsection${below.length === 1 ? '' : 's'} attached below it? You can use Undo before saving.`,
          confirmText: 'Delete',
        });
        if (!ok) return;
      }
      pushUndo();
      const gone = new Set([obj.id, ...below.map((o) => o.id)]);
      current.objects = current.objects.filter((o) => !gone.has(o.id));
    } else if (comment) {
      pushUndo();
      current.comments = current.comments.filter((c) => c.id !== comment.id);
    }
    selectedId = '';
    markDirty();
    renderBoard();
    return;
  }
  const ok = await confirm({
    title: 'Delete Worksheet',
    message: `Permanently delete the worksheet “${current.title}” and everything on it? This cannot be undone.`,
    confirmText: 'Delete Worksheet',
  });
  if (!ok) return;
  try {
    await deleteDoc(doc(db, COLLECTION, current.id));
    worksheets = worksheets.filter((w) => w.id !== current.id);
    editing = false;
    dirty = false;
    undoStack = [];
    openWorksheet(worksheets[0]?.id || '');
  } catch (err) {
    console.error('[PoolPro] Could not delete the worksheet:', err);
    setStatus(failureText('Could not delete the worksheet. Please try again.', err), true);
  }
}

els.editBtn.addEventListener('click', enterEditing);
els.saveBtn.addEventListener('click', saveWorksheet);
els.undoBtn.addEventListener('click', undo);
els.deleteBtn.addEventListener('click', deleteSelectedOrWorksheet);

// The worksheet title (middle of the bar) can be changed while editing
els.title.addEventListener('input', () => {
  if (!current || !editing) return;
  current.title = els.title.value;
  els.title.classList.remove('pj-missing-title');
  markDirty();
});
els.title.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') els.title.blur();
});

// ---------------------------------------------------------------- worksheets
async function confirmDiscard() {
  if (!dirty || !editing) return true;
  const confirm = window.showPoolProConfirmation || (async ({ message }) => window.confirm(message));
  return confirm({
    title: 'Unsaved Changes',
    message: 'This worksheet has changes that have not been saved. Leave it without saving?',
    confirmText: 'Leave Without Saving',
  });
}

function openWorksheet(id) {
  const sheet = worksheets.find((w) => w.id === id);
  nodes.forEach((node) => node.remove());
  nodes.clear();
  rects.clear();
  trees = [];
  origin = null;
  selectedId = '';
  editing = false;
  dirty = false;
  undoStack = [];
  activeText = null;
  closeAddPanel();
  els.title.classList.remove('pj-missing-title');
  if (!sheet) {
    current = null;
    els.title.value = '';
    els.wrap.hidden = true;
    setStatus(worksheets.length ? 'Click “Edit Existing Worksheet” to open a worksheet.' : 'No worksheets yet. Click “Add Worksheet” to start one.');
    updateButtons();
    return;
  }
  current = clone({ objects: [], comments: [], ...sheet });
  current.objects = (current.objects || []).filter((o) => o && o.id);
  current.comments = (current.comments || []).filter((c) => c && c.id);
  migrateLayout(current);
  els.title.value = current.title || '';
  try { localStorage.setItem(LAST_WORKSHEET_KEY, sheet.id); } catch { /* ignore */ }
  setStatus(current.objects.length || current.comments.length ? '' : 'Click Edit, then click anywhere on the grid to add your first Idea, Task, or Note.');
  els.wrap.hidden = false;
  updateButtons();
  renderBoard();
}

// "Edit Existing Worksheet": a list of saved worksheets; the chosen one opens ready to edit
let existingPanel = null;

function closeExistingPanel() {
  if (!existingPanel) return;
  const panel = existingPanel;
  existingPanel = null;
  els.existing.setAttribute('aria-expanded', 'false');
  panel.classList.remove('pp-select-fade-in');
  panel.classList.add('pp-select-fade-out');
  setTimeout(() => panel.remove(), 300);
}

function openExistingPanel() {
  closeAddPanel();
  const panel = document.createElement('div');
  panel.className = 'pp-select-panel pj-existing-panel pp-select-fade-in';
  panel.setAttribute('role', 'listbox');
  panel.setAttribute('aria-label', 'Saved worksheets');
  const sorted = [...worksheets].sort((a, b) => String(a.title).localeCompare(String(b.title)));
  if (!sorted.length) {
    const empty = document.createElement('div');
    empty.className = 'pj-empty-option';
    empty.textContent = 'No saved worksheets yet.';
    panel.appendChild(empty);
  }
  sorted.forEach((w) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pp-select-option';
    btn.setAttribute('role', 'option');
    btn.textContent = w.title || 'Untitled worksheet';
    const isCurrent = w.id === current?.id;
    btn.classList.toggle('is-current', isCurrent);
    btn.setAttribute('aria-selected', String(isCurrent));
    btn.addEventListener('click', () => chooseExisting(w.id));
    panel.appendChild(btn);
  });
  document.body.appendChild(panel);
  const box = els.existing.getBoundingClientRect();
  const width = Math.max(box.width, 260);
  panel.style.width = `${width}px`;
  panel.style.maxHeight = `${Math.min(360, window.innerHeight - box.bottom - 16)}px`;
  panel.style.left = `${Math.max(12, Math.min(box.left, window.innerWidth - width - 12))}px`;
  panel.style.top = `${box.bottom + 4}px`;
  existingPanel = panel;
  els.existing.setAttribute('aria-expanded', 'true');
}

async function chooseExisting(id) {
  closeExistingPanel();
  if (id !== current?.id) {
    if (!(await confirmDiscard())) return;
    openWorksheet(id);
  }
  if (!editing) enterEditing();
}

els.existing.addEventListener('click', () => {
  if (existingPanel) closeExistingPanel(); else openExistingPanel();
});

els.addWorksheet.addEventListener('click', async () => {
  closeExistingPanel();
  if (!(await confirmDiscard())) return;
  const ask = window.showPoolProPrompt;
  const name = ask
    ? await ask({ title: 'Add Worksheet', message: 'Name the new worksheet.', confirmText: 'Add', placeholder: 'Worksheet name' })
    : window.prompt('Name the new worksheet.');
  const title = String(name || '').trim();
  if (!title) return;
  const ref = doc(collection(db, COLLECTION));
  const now = new Date().toISOString();
  const data = { title, layoutVersion: LAYOUT_VERSION, objects: [], comments: [], createdAt: now, updatedAt: now };
  try {
    await setDoc(ref, data);
    worksheets.push({ id: ref.id, ...data });
    openWorksheet(ref.id);
    enterEditing();
  } catch (err) {
    console.error('[PoolPro] Could not add the worksheet:', err);
    setStatus(failureText('Could not add the worksheet. Please try again.', err), true);
  }
});

window.addEventListener('beforeunload', (event) => {
  if (editing && dirty) { event.preventDefault(); event.returnValue = ''; }
});

// ---------------------------------------------------------------- start
async function start() {
  els.bar.hidden = false;
  setStatus('Loading worksheets…');
  try {
    const snap = await getDocs(collection(db, COLLECTION));
    worksheets = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) {
    console.error('[PoolPro] Could not load the Planning Journal:', err);
    setStatus(failureText('Could not load the Planning Journal. Please refresh the page.', err), true);
    return;
  }
  let last = '';
  try { last = localStorage.getItem(LAST_WORKSHEET_KEY) || ''; } catch { /* ignore */ }
  const first = worksheets.find((w) => w.id === last) || [...worksheets].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0];
  openWorksheet(first?.id || '');
}

function denyAccess() {
  els.bar.hidden = true;
  els.wrap.hidden = true;
  const main = $('pjMain');
  main.innerHTML = `
    <div class="section pj-access-required">
      <h2>Access Required</h2>
      <p>The Planning Journal is only available to the Admin account.</p>
    </div>
  `;
}

let started = false;
onAuthStateChanged(auth, (user) => {
  const isAdmin = !!user && user.emailVerified && String(user.email || '').trim().toLowerCase() === ADMIN_EMAIL;
  if (isAdmin && !started) {
    started = true;
    start();
  } else if (!isAdmin && !started) {
    denyAccess();
  }
});

updateButtons();
