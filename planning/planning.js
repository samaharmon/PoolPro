// Planning Journal (Admin Tools): a private board of Ideas, Tasks and Notes with numbered
// Sections and Subsections, joined by hierarchy lines, plus sticky-note Comments.
// Only the admin account can open it; Firestore rules (planningJournal/{worksheetId}) enforce
// the same thing on the server. Each worksheet is one Firestore document.
import {
  db, auth, collection, doc, getDocs, setDoc, deleteDoc, onAuthStateChanged,
} from '../firebase.js';

const ADMIN_EMAIL = 'samaharmon@icloud.com';
const COLLECTION = 'planningJournal';
const LAST_WORKSHEET_KEY = 'poolproPlanningWorksheet';
const EXPANDED_KEY = 'poolproPlanningExpanded';

// Grid: every box is one cell wide; rows grow to fit the tallest open box in them
const COL_W = 280;
const GAP_X = 56;
const GAP_Y = 48;
const MIN_ROW_H = 52;
const PAD = 32;
const COMMENT_W = 210;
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
  select: $('pjWorksheetSelect'),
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
let rowTops = [];
let rowHeights = [];
const nodes = new Map(); // object/comment id -> element

// ---------------------------------------------------------------- helpers
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const clone = (value) => JSON.parse(JSON.stringify(value));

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
function setExpanded(id, open) {
  if (open) expanded.add(id); else expanded.delete(id);
  try { localStorage.setItem(EXPANDED_KEY, JSON.stringify({ sig: loginSignature(), ids: [...expanded] })); } catch { /* ignore */ }
}

// ---------------------------------------------------------------- hierarchy
const getObj = (id) => current?.objects.find((o) => o.id === id) || null;
const getComment = (id) => current?.comments.find((c) => c.id === id) || null;
const childrenOf = (id) => current.objects.filter((o) => o.parentId === id);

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
    applyEditable(node);
  });

  current.comments.forEach((comment) => {
    let node = nodes.get(comment.id);
    if (!node) { node = buildComment(comment); nodes.set(comment.id, node); els.board.appendChild(node); resizeObserver.observe(node); }
    node.className = `pj-comment pj-comment-${comment.color || 'yellow'}`;
    node.classList.toggle('is-open', expanded.has(comment.id));
    node.classList.toggle('pj-selected', selectedId === comment.id);
    node.querySelector('.pj-fold').setAttribute('aria-expanded', String(expanded.has(comment.id)));
    node.style.left = `${comment.x}px`;
    node.style.top = `${comment.y}px`;
    applyEditable(node);
  });

  layout();
}

// Places every box in its cell, sizes the rows, then draws the hierarchy lines
function layout() {
  if (!current) return;
  const objects = current.objects;
  const maxRow = objects.reduce((m, o) => Math.max(m, o.row), 0);
  const maxCol = objects.reduce((m, o) => Math.max(m, o.col), 0);
  const viewW = els.wrap.clientWidth || 1000;
  const viewH = els.wrap.clientHeight || 600;
  const cols = Math.max(maxCol + 3, Math.ceil((viewW - PAD) / (COL_W + GAP_X)) + 1);

  rowHeights = [];
  objects.forEach((obj) => {
    const h = nodes.get(obj.id)?.offsetHeight || MIN_ROW_H;
    rowHeights[obj.row] = Math.max(rowHeights[obj.row] || MIN_ROW_H, h);
  });
  let rows = maxRow + 3;
  rowTops = [];
  let y = PAD;
  for (let r = 0; r < rows || y < viewH; r += 1) {
    if (r >= rows) rows = r + 1;
    rowHeights[r] = rowHeights[r] || MIN_ROW_H;
    rowTops[r] = y;
    y += rowHeights[r] + GAP_Y;
  }

  objects.forEach((obj) => {
    const node = nodes.get(obj.id);
    if (!node) return;
    node.style.left = `${PAD + obj.col * (COL_W + GAP_X)}px`;
    node.style.top = `${rowTops[obj.row]}px`;
    node.querySelector('.pj-marker').textContent = TOP_KINDS[obj.kind] || markerFor(obj);
  });

  let width = PAD * 2 + cols * (COL_W + GAP_X);
  let height = y + PAD;
  current.comments.forEach((c) => {
    const node = nodes.get(c.id);
    width = Math.max(width, c.x + (node?.offsetWidth || COMMENT_W) + PAD);
    height = Math.max(height, c.y + (node?.offsetHeight || 60) + PAD);
  });
  els.board.style.width = `${width}px`;
  els.board.style.height = `${height}px`;
  drawLines(width, height);
}

function boxRect(obj) {
  const node = nodes.get(obj.id);
  const x = PAD + obj.col * (COL_W + GAP_X);
  const y = rowTops[obj.row];
  return { x, y, w: COL_W, h: node?.offsetHeight || MIN_ROW_H };
}

// Cladogram-style elbows: down from the parent, across, then down into the child
function drawLines(width, height) {
  els.lines.setAttribute('width', width);
  els.lines.setAttribute('height', height);
  const paths = [];
  current.objects.forEach((child) => {
    const parent = getObj(child.parentId);
    if (!parent) return;
    const p = boxRect(parent);
    const c = boxRect(child);
    const pcx = p.x + p.w / 2;
    const ccx = c.x + c.w / 2;
    const headY = 26;
    if (child.row > parent.row) {
      const mid = rowTops[parent.row] + rowHeights[parent.row] + GAP_Y / 2;
      paths.push(`M${pcx},${p.y + p.h} V${mid} H${ccx} V${c.y}`);
    } else if (child.row < parent.row) {
      const mid = rowTops[parent.row] - GAP_Y / 2;
      paths.push(`M${pcx},${p.y} V${mid} H${ccx} V${c.y + c.h}`);
    } else {
      const fromX = child.col > parent.col ? p.x + p.w : p.x;
      const toX = child.col > parent.col ? c.x : c.x + c.w;
      paths.push(`M${fromX},${p.y + headY} H${toX}`);
    }
  });
  els.lines.innerHTML = paths.map((d) => `<path d="${d}" />`).join('');
}

const resizeObserver = new ResizeObserver(() => {
  if (resizeFrame) return;
  resizeFrame = requestAnimationFrame(() => { resizeFrame = 0; layout(); });
});
let resizeFrame = 0;
window.addEventListener('resize', () => layout());

// ---------------------------------------------------------------- grid cells
function cellAt(x, y) {
  const col = Math.floor((x - PAD + GAP_X / 2) / (COL_W + GAP_X));
  let row = -1;
  for (let r = 0; r < rowTops.length; r += 1) {
    if (y >= rowTops[r] - GAP_Y / 2 && y < rowTops[r] + rowHeights[r] + GAP_Y / 2) { row = r; break; }
  }
  if (col < 0 || row < 0) return null;
  return { col, row };
}

const objectAtCell = (col, row) => current.objects.find((o) => o.col === col && o.row === row) || null;

// Keeps one empty row and column above and to the left of everything, so boxes can be added on
// every side. Moving the grid moves the comments along with it.
function normalizeGrid() {
  if (!current.objects.length) return;
  const minCol = Math.min(...current.objects.map((o) => o.col));
  const minRow = Math.min(...current.objects.map((o) => o.row));
  const dc = 1 - minCol;
  const dr = 1 - minRow;
  if (!dc && !dr) return;
  current.objects.forEach((o) => { o.col += dc; o.row += dr; });
  current.comments.forEach((c) => {
    c.x = Math.max(0, c.x + dc * (COL_W + GAP_X));
    c.y = Math.max(0, c.y + dr * (MIN_ROW_H + GAP_Y));
  });
}

function boardPoint(event) {
  const rect = els.board.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

els.board.addEventListener('mousemove', (event) => {
  if (!editing || event.target !== els.board && event.target !== els.lines && !els.lines.contains(event.target)) {
    els.hint.hidden = true;
    return;
  }
  const { x, y } = boardPoint(event);
  const cell = cellAt(x, y);
  if (!cell || objectAtCell(cell.col, cell.row) || !rowTops[cell.row]) { els.hint.hidden = true; return; }
  els.hint.hidden = false;
  els.hint.style.left = `${PAD + cell.col * (COL_W + GAP_X)}px`;
  els.hint.style.top = `${rowTops[cell.row]}px`;
  els.hint.style.width = `${COL_W}px`;
  els.hint.style.height = `${Math.max(MIN_ROW_H, Math.min(rowHeights[cell.row], 120))}px`;
});
els.board.addEventListener('mouseleave', () => { els.hint.hidden = true; });

// ---------------------------------------------------------------- "add" list
let addPanel = null;

function closeAddPanel() {
  if (!addPanel) return;
  const panel = addPanel;
  addPanel = null;
  panel.classList.remove('pp-select-fade-in');
  panel.classList.add('pp-select-fade-out');
  setTimeout(() => panel.remove(), 300);
}

// The choices for an empty cell: new Ideas/Tasks/Notes anywhere, Sections and Subsections only
// next to a box they can attach to, and Comments anywhere.
function addChoicesFor(cell) {
  const groups = [{ label: 'New', items: Object.entries(TOP_KINDS).map(([kind, label]) => ({ label, make: { kind, parentId: null } })) }];
  const seen = new Set();
  for (let dr = -1; dr <= 1; dr += 1) {
    for (let dc = -1; dc <= 1; dc += 1) {
      if (!dr && !dc) continue;
      const near = objectAtCell(cell.col + dc, cell.row + dr);
      if (!near || seen.has(near.id)) continue;
      seen.add(near.id);
      const name = near.title?.trim() || 'Untitled';
      const items = [];
      if (TOP_KINDS[near.kind]) {
        items.push({ label: 'Section', make: { kind: 'section', parentId: near.id } });
      } else if (near.kind === 'section') {
        items.push({ label: 'Section (same level)', make: { kind: 'section', parentId: near.parentId } });
        items.push({ label: 'Subsection', make: { kind: 'subsection', parentId: near.id } });
      } else {
        items.push({ label: 'Subsection (same level)', make: { kind: 'subsection', parentId: near.parentId } });
        items.push({ label: 'Subsection (next level down)', make: { kind: 'subsection', parentId: near.id } });
      }
      const marker = TOP_KINDS[near.kind] || markerFor(near);
      groups.push({ label: `Attach to ${marker} ${name}`, items });
    }
  }
  groups.push({ label: 'Comment', items: COMMENT_COLORS.map(({ key, label }) => ({ label: `${label} sticky note`, comment: key, swatch: key })) });
  return groups;
}

function openAddPanel(event, cell, point) {
  closeAddPanel();
  const panel = document.createElement('div');
  panel.className = 'pp-select-panel pj-add-panel pp-select-fade-in';
  panel.setAttribute('role', 'listbox');
  addChoicesFor(cell).forEach((group) => {
    const heading = document.createElement('div');
    heading.className = 'pp-select-group';
    heading.textContent = group.label;
    panel.appendChild(heading);
    group.items.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pp-select-option in-group';
      btn.setAttribute('role', 'option');
      if (item.swatch) {
        const swatch = document.createElement('span');
        swatch.className = `pj-swatch pj-comment-${item.swatch}`;
        btn.appendChild(swatch);
      }
      btn.appendChild(document.createTextNode(item.label));
      btn.addEventListener('click', () => {
        closeAddPanel();
        if (item.comment) addComment(item.comment, point);
        else addObject(item.make, cell);
      });
      panel.appendChild(btn);
    });
  });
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
}, true);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeAddPanel();
});
els.wrap.addEventListener('scroll', closeAddPanel, { passive: true });
window.addEventListener('scroll', closeAddPanel, { passive: true });

function addObject(make, cell) {
  pushUndo();
  const obj = { id: uid(), kind: make.kind, parentId: make.parentId, title: '', body: '', col: cell.col, row: cell.row };
  current.objects.push(obj);
  normalizeGrid();
  if (!els.status.classList.contains('error')) setStatus('');
  setExpanded(obj.id, true);
  selectedId = obj.id;
  markDirty();
  renderBoard();
  nodes.get(obj.id)?.querySelector('.pj-title')?.focus();
}

function addComment(color, point) {
  pushUndo();
  const comment = { id: uid(), title: '', body: '', color, x: Math.max(0, point.x - 20), y: Math.max(0, point.y - 14) };
  current.comments.push(comment);
  if (!els.status.classList.contains('error')) setStatus('');
  setExpanded(comment.id, true);
  selectedId = comment.id;
  markDirty();
  renderBoard();
  nodes.get(comment.id)?.querySelector('.pj-text')?.focus();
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
  const cell = cellAt(point.x, point.y);
  if (!cell || objectAtCell(cell.col, cell.row)) return;
  openAddPanel(event, cell, point);
});

function selectItem(id) {
  if (selectedId === id) return;
  selectedId = id;
  nodes.forEach((node, key) => node.classList.toggle('pj-selected', key === id));
  updateButtons();
}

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

// ---------------------------------------------------------------- dragging comments
let drag = null;
els.board.addEventListener('pointerdown', (event) => {
  if (!editing) return;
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
  drag.comment.x = Math.max(0, Math.round(drag.x + dx));
  drag.comment.y = Math.max(0, Math.round(drag.y + dy));
  drag.note.style.left = `${drag.comment.x}px`;
  drag.note.style.top = `${drag.comment.y}px`;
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
  els.formatBar.hidden = false;
  refreshFormatState();
});

// Hide the formatting buttons once focus leaves the text and the toolbar
document.addEventListener('focusout', () => {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    const active = document.activeElement;
    if (active?.closest?.('.pj-text') && editing) return;
    if (active?.closest?.('#pjFormatBar')) return;
    if (document.querySelector('.pp-select-panel:not([hidden]):not(.pj-add-panel)')) return;
    els.formatBar.hidden = true;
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
  updateButtons();
}

async function saveWorksheet() {
  if (!current) return;
  // Titles are required on everything except comments
  const missing = current.objects.filter((o) => !String(o.title || '').trim());
  nodes.forEach((node) => node.classList.remove('pj-missing-title'));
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
      title: current.title,
      objects: current.objects,
      comments: current.comments,
      createdAt: current.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await setDoc(doc(db, COLLECTION, current.id), data);
    const idx = worksheets.findIndex((w) => w.id === current.id);
    const saved = { id: current.id, ...clone(data) };
    if (idx >= 0) worksheets[idx] = saved; else worksheets.push(saved);
    editing = false;
    dirty = false;
    undoStack = [];
    els.formatBar.hidden = true;
    nodes.forEach(applyEditable);
    setStatus('');
  } catch (err) {
    console.error('[PoolPro] Could not save the worksheet:', err);
    setStatus(failureText('Could not save the worksheet. Please try again.', err), true);
  } finally {
    els.saveBtn.textContent = 'Save';
    updateButtons();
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

// ---------------------------------------------------------------- worksheets
function fillWorksheetSelect() {
  els.select.innerHTML = '<option value="">Select Existing Worksheet</option>';
  [...worksheets].sort((a, b) => String(a.title).localeCompare(String(b.title))).forEach((w) => {
    const option = document.createElement('option');
    option.value = w.id;
    option.textContent = w.title || 'Untitled worksheet';
    els.select.appendChild(option);
  });
  els.select.value = current?.id || '';
}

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
  selectedId = '';
  editing = false;
  dirty = false;
  undoStack = [];
  els.formatBar.hidden = true;
  if (!sheet) {
    current = null;
    els.wrap.hidden = true;
    setStatus(worksheets.length ? 'Select a worksheet to open it.' : 'No worksheets yet. Click “Add Worksheet” to start one.');
    fillWorksheetSelect();
    updateButtons();
    return;
  }
  current = clone({ objects: [], comments: [], ...sheet });
  current.objects = (current.objects || []).filter((o) => o && o.id);
  current.comments = (current.comments || []).filter((c) => c && c.id);
  try { localStorage.setItem(LAST_WORKSHEET_KEY, sheet.id); } catch { /* ignore */ }
  setStatus(current.objects.length || current.comments.length ? '' : 'Click Edit, then click an empty square on the grid to add your first Idea, Task or Note.');
  els.wrap.hidden = false;
  fillWorksheetSelect();
  updateButtons();
  renderBoard();
}

els.select.addEventListener('change', async () => {
  const next = els.select.value;
  if (!next || next === current?.id) return;
  if (!(await confirmDiscard())) { els.select.value = current?.id || ''; return; }
  openWorksheet(next);
});

els.addWorksheet.addEventListener('click', async () => {
  if (!(await confirmDiscard())) return;
  const ask = window.showPoolProPrompt;
  const name = ask
    ? await ask({ title: 'Add Worksheet', message: 'Name the new worksheet.', confirmText: 'Add', placeholder: 'Worksheet name' })
    : window.prompt('Name the new worksheet.');
  const title = String(name || '').trim();
  if (!title) return;
  const ref = doc(collection(db, COLLECTION));
  const now = new Date().toISOString();
  const data = { title, objects: [], comments: [], createdAt: now, updatedAt: now };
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
