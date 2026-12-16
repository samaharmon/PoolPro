// training.js

// ChemLog Training Page logic
// - Supervisor login gating
// - Training session CRUD (date, time, pool, address, capacity, notes)
// - Lifeguard signup with capacity enforcement

const STORAGE_KEY = 'chemlogTrainingSessions_v1';
const LOGIN_KEY = 'chemlogTrainingSupervisorLoggedIn';
const SUPERVISOR_SESSION_VERIFICATION_VERSION = 1;

// Local cache of training sessions (localStorage)
let trainingSessions = [];

// Active filters for admin and public Scheduled Sessions tables
let activeAdminTypeFilter = 'all';
let activeAdminCityFilter = 'all';
let activePublicTypeFilter = 'all';
let activePublicCityFilter = 'all';
const adminScheduleOpenState = {};
const publicScheduleOpenState = {};
const adminScheduleEditState = {};
let selectedAdminSessionId = '';
let selectedAdminSessionMonth = '';
let trainingUndoState = null;

function openTrainingModal(modal, display = 'flex') {
  if (!modal) return;
  modal.style.display = display;
  requestAnimationFrame(() => modal.classList.add('visible'));
}

function closeTrainingAnimatedModal(modal, delay = 260) {
  if (!modal) return;
  modal.classList.remove('visible');
  setTimeout(() => {
    if (!modal.classList.contains('visible')) modal.style.display = 'none';
  }, delay);
}

// "#trainings" in the URL marks the supervisor Trainings view so a refresh reopens it.
// Read once at load, before any setup code switches views and rewrites the URL.
const TRAININGS_VIEW_HASH = '#trainings';
const OPENED_ON_TRAININGS_VIEW = window.location.hash === TRAININGS_VIEW_HASH;

// Market derived from lifeguard's selected home pool (filters signup session dropdown)
let activeSignupMarket = '';

// ---------- Menu handlers for Lifeguard / Supervisor views ----------

const menuLifeguard = document.getElementById('menuLifeguardSignup');
if (menuLifeguard) {
  menuLifeguard.addEventListener('click', (e) => {
    e.preventDefault();
    showLifeguardView();
    document
      .querySelectorAll('.dropdown-menu.show')
      .forEach((m) => m.classList.remove('show'));
  });
}

const menuSupervisor = document.getElementById('menuSupervisorLogin');
if (menuSupervisor) {
  menuSupervisor.addEventListener('click', (e) => {
    e.preventDefault();

    const modal = document.getElementById('trainingLoginModal');
    if (modal) {
      openTrainingModal(modal);
    } else {
      // Fallback: if no modal, just show the supervisor section
      showSupervisorView();
    }

    document
      .querySelectorAll('.dropdown-menu.show')
      .forEach((m) => m.classList.remove('show'));
  });
}

// ---------- Storage helpers ----------

function generateId() {
  return (
    'sess_' +
    Math.random().toString(36).slice(2, 10) +
    Date.now().toString(36)
  );
}

function normalizeSession(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      id: generateId(),
      market: '',
      date: '',
      startTime: '',
      endTime: '',
      pool: '',
      address: '',
      capacity: 0,
      notes: '',
      attendees: []
    };
  }

  const capacity = parseInt(raw.capacity, 10);

  return {
    id: raw.id || generateId(),
    trainingType: raw.trainingType || '',
    market: raw.market || '',
    date: raw.date || '',
    startTime: raw.startTime || raw.time || '',  // backwards compat with old `time` field
    endTime: raw.endTime || '',
    multiDay: !!raw.multiDay,
    startDate: raw.startDate || raw.date || '',
    endDate: raw.endDate || '',
    dayTimes: (raw.dayTimes && typeof raw.dayTimes === 'object') ? raw.dayTimes : {},
    pool: raw.pool || '',
    address: raw.address || '',
    capacity: Number.isFinite(capacity) && capacity > 0 ? capacity : 0,
    notes: raw.notes || '',
    attendees: Array.isArray(raw.attendees) ? raw.attendees : []
  };
}

/**
 * This is the function the console is complaining about.
 * It loads any locally saved sessions and returns them as an array.
 */
function loadSessions() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeSession);
  } catch (err) {
    console.error('Error loading training sessions from storage:', err);
    return [];
  }
}

// Returns true once the schedule is saved to Firestore (false if that save failed)
async function saveSessions() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(trainingSessions));
  } catch (err) {
    console.error('Error saving training sessions to storage:', err);
  }
  // Sync to Firestore so the lifeguard view (loadPublicTrainingSessions) stays current
  if (window.syncTrainingSessionsToFirestore) {
    return window.syncTrainingSessionsToFirestore(trainingSessions);
  }
  return true;
}

// ---------- Date / time helpers ----------

const MONTH_KEYS = ['january','february','march','april','may','june','july','august','september','october','november','december'];
const MONTH_LABELS = ['January','February','March','April','May','June','July','August','September','October','November','December'];

function parseTrainingDateOnly(dateStr) {
  if (!dateStr) return null;
  const value = String(dateStr).trim();
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0, 0);
  }
  const d = new Date(value.includes('T') ? value : `${value}T12:00:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatDateInputValue(dateObj) {
  if (!(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) return '';
  const year = dateObj.getFullYear();
  const month = String(dateObj.getMonth() + 1).padStart(2, '0');
  const day = String(dateObj.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getMonthKeyFromDateString(dateStr) {
  if (!dateStr) return null;
  const d = parseTrainingDateOnly(dateStr);
  if (!d) return null;
  return MONTH_KEYS[d.getMonth()];
}

function formatTimeRange(startTime, endTime) {
  if (startTime && endTime) return `${startTime} - ${endTime}`;
  if (startTime) return startTime;
  if (endTime) return endTime;
  return '';
}

function formatDateNice(dateStr) {
  if (!dateStr) return '';
  const d = parseTrainingDateOnly(dateStr);
  if (!d) return dateStr;
  const weekday = d.toLocaleString(undefined, { weekday: 'long' });
  const month = d.toLocaleString(undefined, { month: 'short' });
  const day = d.getDate();
  const year = d.getFullYear();
  return `${weekday}, ${month} ${day}, ${year}`;
}

function escapeTrainingHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeTrainingNotesHtml(value) {
  if (!value) return '';
  const template = document.createElement('template');
  template.innerHTML = String(value);
  const allowedTags = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'BR', 'DIV', 'P', 'OL', 'UL', 'LI', 'FONT', 'BLOCKQUOTE']);

  function cleanNode(parent) {
    Array.from(parent.childNodes).forEach((node) => {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const element = node;
        if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED'].includes(element.tagName)) {
          element.remove();
          return;
        }
        cleanNode(element);
        // Keep only a font size from the font size picker (<font size="1–7">); drop everything else
        const fontSize = element.tagName === 'FONT' ? element.getAttribute('size') || '' : '';
        Array.from(element.attributes).forEach((attr) => element.removeAttribute(attr.name));
        if (element.tagName === 'FONT') {
          if (/^[1-7]$/.test(fontSize)) element.setAttribute('size', fontSize);
          else element.replaceWith(...Array.from(element.childNodes));
          return;
        }
        if (!allowedTags.has(element.tagName)) {
          element.replaceWith(...Array.from(element.childNodes));
        }
      }
    });
  }

  cleanNode(template.content);
  return template.innerHTML.trim();
}

function trainingNotesToHtml(value) {
  const raw = String(value || '');
  if (!raw.trim()) return '';
  if (/<\/?[a-z][\s\S]*>/i.test(raw)) {
    return sanitizeTrainingNotesHtml(raw);
  }
  return escapeTrainingHtml(raw).replace(/\n/g, '<br>');
}

function getTrainingNotesHtml(editor) {
  if (!editor) return '';
  if (editor.getAttribute('contenteditable') !== null) {
    return sanitizeTrainingNotesHtml(editor.innerHTML || '');
  }
  return trainingNotesToHtml(editor.value || '');
}

function setTrainingNotesHtml(editor, value) {
  if (!editor) return;
  const html = trainingNotesToHtml(value);
  if (editor.getAttribute('contenteditable') !== null) {
    editor.innerHTML = html;
  } else {
    editor.value = html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
  }
}

function inferMarketFromSelectedPool(selectEl) {
  const selected = selectEl?.selectedOptions?.[0] || null;
  const group = selected?.parentElement;
  if (group?.tagName === 'OPTGROUP' && group.label) return group.label;
  return inferMarketFromPoolName(selectEl?.value || '');
}

function inferMarketFromPoolName(poolName) {
  const normalizedPool = String(poolName || '').trim().toLowerCase();
  if (!normalizedPool) return '';
  const pools = window._poolsForDuties || [];
  const pool = pools.find((candidate) => {
    const name = String(candidate.name || candidate.id || '').trim().toLowerCase();
    return name === normalizedPool;
  });
  const markets = Array.isArray(pool?.markets) ? pool.markets : [];
  return markets[0] || pool?.market || '';
}

function getSessionMarket(session) {
  return session?.market || inferMarketFromPoolName(session?.pool || '');
}

let activeTrainingNotesEditor = null;
let savedTrainingNotesSelection = null;

function trainingNotesSelectionInside(editor) {
  const selection = window.getSelection();
  if (!editor || !selection || selection.rangeCount === 0) return false;
  const range = selection.getRangeAt(0);
  return editor.contains(range.startContainer) && editor.contains(range.endContainer);
}

function saveTrainingNotesSelection(editor) {
  const selection = window.getSelection();
  if (!editor || !selection || selection.rangeCount === 0) return;
  if (!trainingNotesSelectionInside(editor)) return;
  savedTrainingNotesSelection = selection.getRangeAt(0).cloneRange();
  activeTrainingNotesEditor = editor;
}

function restoreTrainingNotesSelection(editor) {
  if (!editor || !savedTrainingNotesSelection) return;
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(savedTrainingNotesSelection);
  activeTrainingNotesEditor = editor;
}

function updateTrainingNotesToolbarState(editor) {
  // Same rule as Alerts and Reminders (shared with script.js) when it's available
  const sharedToolbar = editor?.previousElementSibling;
  if (typeof window.poolproRefreshRichTextToolbar === 'function' && sharedToolbar?.querySelector('[data-training-format]')) {
    window.poolproRefreshRichTextToolbar(sharedToolbar, editor);
    return;
  }
  const toolbar = editor?.previousElementSibling;
  if (!toolbar?.classList?.contains('training-notes-toolbar')) return;
  toolbar.querySelectorAll('[data-training-format]').forEach((btn) => {
    const cmd = btn.dataset.trainingFormat;
    // Like Alerts and Reminders: only Bold / Italic / Underline stay highlighted while on
    if (!['bold', 'italic', 'underline'].includes(cmd)) return;
    let on = false;
    try { on = document.queryCommandState(cmd); } catch (_) { on = false; }
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function initTrainingNotesEditor(editor) {
  if (!editor || editor.dataset.trainingNotesReady === 'true') return;
  editor.dataset.trainingNotesReady = 'true';
  const toolbar = editor.previousElementSibling;
  window.poolproBindRichTextFontSize?.(toolbar?.querySelector('.alerts-toolbar-font-size'), editor);
  toolbar?.querySelectorAll('[data-training-format]').forEach((btn) => {
    btn.addEventListener('mousedown', (event) => event.preventDefault());
    btn.addEventListener('click', () => {
      const cmd = btn.dataset.trainingFormat;
      if (!cmd) return;
      const cursorInside = trainingNotesSelectionInside(editor);
      editor.focus();
      // Re-selecting the saved text would cancel formats that are already switched on (so Bold then
      // Italic lost Bold); only restore it when the cursor has left the box
      if (!cursorInside) restoreTrainingNotesSelection(editor);
      document.execCommand(cmd, false);
      saveTrainingNotesSelection(editor);
      updateTrainingNotesToolbarState(editor);
    });
  });

  ['focus', 'mouseup', 'keyup', 'input'].forEach((eventName) => {
    editor.addEventListener(eventName, () => {
      activeTrainingNotesEditor = editor;
      saveTrainingNotesSelection(editor);
      updateTrainingNotesToolbarState(editor);
    });
  });

  document.addEventListener('selectionchange', () => {
    if (!activeTrainingNotesEditor || !trainingNotesSelectionInside(activeTrainingNotesEditor)) return;
    saveTrainingNotesSelection(activeTrainingNotesEditor);
    updateTrainingNotesToolbarState(activeTrainingNotesEditor);
  });
}

const TIME_OPTIONS = [
  '8:00 AM',
  '9:00 AM',
  '10:00 AM',
  '11:00 AM',
  '12:00 PM',
  '1:00 PM',
  '2:00 PM',
  '3:00 PM',
  '4:00 PM',
  '5:00 PM',
  '6:00 PM',
  '7:00 PM',
  '8:00 PM'
];

function buildTimeOptions(selectEl, placeholderText) {
  if (!selectEl) return;
  if (selectEl.tagName === 'INPUT') {
    const text = String(placeholderText || 'Enter time')
      .replace(/^Select\s+/i, 'Enter ');
    selectEl.placeholder = text === placeholderText ? 'e.g. 3:00 PM' : text;
    return;
  }
  const current = selectEl.value;
  selectEl.innerHTML = '';

  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = placeholderText || 'Select time';
  selectEl.appendChild(placeholder);

  TIME_OPTIONS.forEach((timeStr) => {
    const opt = document.createElement('option');
    opt.value = timeStr;
    opt.textContent = timeStr;
    selectEl.appendChild(opt);
  });

  if (current) {
    selectEl.value = current;
    if (selectEl.value !== current) {
      const customOpt = document.createElement('option');
      customOpt.value = current;
      customOpt.textContent = current;
      customOpt.selected = true;
      selectEl.appendChild(customOpt);
    }
  }
}

// ---------- UI helpers ----------

function normalizeTrainingHeaderCopy() {
  const subtitle = document.querySelector('.header-title-block p, #CCA');
  if (subtitle && subtitle.dataset.headerCopyReady !== 'true') {
    subtitle.textContent = '';
    subtitle.dataset.headerCopyReady = 'true';
  }
}

function getResponsiveTableMinWidth(table) {
  if (table.matches('.training-schedule-table')) return '760px';
  if (table.matches('.attendance-table')) return '900px';
  if (table.matches('.employee-table')) return '980px';
  if (table.matches('.resource-table')) return '980px';
  if (table.matches('.sanitation-table')) return '700px';
  return '720px';
}

function wrapResponsiveTables(root = document) {
  const tables = root.querySelectorAll('table');
  tables.forEach((table) => {
    table.style.setProperty('--table-min-width', getResponsiveTableMinWidth(table));
    const existingWrapper = table.closest('.table-scroll-wrap');
    if (existingWrapper) {
      ensureTableScrollShell(existingWrapper);
      bindTableScrollShadow(existingWrapper);
      updateTableScrollShadow(existingWrapper);
      return;
    }

    const wrapper = document.createElement('div');
    wrapper.className = 'table-scroll-wrap';
    const shell = document.createElement('div');
    shell.className = 'table-scroll-shell';
    table.parentNode.insertBefore(shell, table);
    shell.appendChild(wrapper);
    wrapper.appendChild(table);
    bindTableScrollShadow(wrapper);
  });
}

function ensureTableScrollShell(wrapper) {
  if (!wrapper || wrapper.parentElement?.classList.contains('table-scroll-shell')) return wrapper?.parentElement || null;
  const shell = document.createElement('div');
  shell.className = 'table-scroll-shell';
  wrapper.parentNode.insertBefore(shell, wrapper);
  shell.appendChild(wrapper);
  return shell;
}

function updateTableScrollShadow(wrapper) {
  if (!wrapper) return;
  const shell = ensureTableScrollShell(wrapper) || wrapper;
  const hasOverflow = wrapper.scrollWidth > wrapper.clientWidth + 2;
  const hasRight = hasOverflow && (wrapper.scrollLeft + wrapper.clientWidth) < (wrapper.scrollWidth - 2);
  const hasLeft = hasOverflow && wrapper.scrollLeft > 2;
  wrapper.classList.toggle('has-overflow-right', hasRight);
  wrapper.classList.toggle('has-overflow-left', hasLeft);
  wrapper.classList.toggle('has-overflow', hasOverflow);
  shell.classList.toggle('has-overflow-right', hasRight);
  shell.classList.toggle('has-overflow-left', hasLeft);
  shell.classList.toggle('has-overflow', hasOverflow);
  shell.style.setProperty('--table-scroll-shadow-height', `${Math.max(0, wrapper.clientHeight - 8)}px`);
}

function bindTableScrollShadow(wrapper) {
  if (!wrapper || wrapper.dataset.shadowBound === 'true') return;
  wrapper.dataset.shadowBound = 'true';
  const refresh = () => updateTableScrollShadow(wrapper);
  wrapper.addEventListener('scroll', refresh, { passive: true });
  window.addEventListener('resize', refresh, { passive: true });
  requestAnimationFrame(refresh);
}

function observeResponsiveTables() {
  if (!document.body || document.body.dataset.trainingTableObserverReady === 'true') return;
  document.body.dataset.trainingTableObserverReady = 'true';

  const observer = new MutationObserver((mutations) => {
    mutations.forEach((mutation) => {
      mutation.addedNodes.forEach((node) => {
        if (!(node instanceof Element)) return;
        if (node.matches?.('table')) {
          wrapResponsiveTables(node.parentElement || document);
          return;
        }
        if (node.querySelector?.('table')) {
          wrapResponsiveTables(node);
        }
      });
    });
  });

  observer.observe(document.body, { childList: true, subtree: true });
}

function hasFreshSupervisorSession() {
  try {
    const token = JSON.parse(localStorage.getItem('loginToken') || 'null');
    const verified =
      token?.emailVerified === true &&
      Number(token?.verificationVersion || 0) >= SUPERVISOR_SESSION_VERIFICATION_VERSION;
    if (token?.expires && Date.now() < Number(token.expires) && verified) return true;
    if (token?.expires && Date.now() >= Number(token.expires)) {
      localStorage.setItem(LOGIN_KEY, 'false');
      localStorage.removeItem('loginToken');
      localStorage.removeItem('ChemLogSupervisor');
      localStorage.removeItem('trainingSupervisorLoggedIn');
      localStorage.removeItem('training_supervisor_logged_in_v1');
      localStorage.removeItem('chemlogTrainingSupervisorLoggedIn');
      if (localStorage.getItem('chemlogRole') === 'supervisor') localStorage.removeItem('chemlogRole');
    }
    if (token?.expires && !verified) {
      localStorage.setItem(LOGIN_KEY, 'false');
      localStorage.removeItem('loginToken');
      localStorage.removeItem('ChemLogSupervisor');
      localStorage.removeItem('trainingSupervisorLoggedIn');
      localStorage.removeItem('training_supervisor_logged_in_v1');
      localStorage.removeItem('chemlogTrainingSupervisorLoggedIn');
      if (localStorage.getItem('chemlogRole') === 'supervisor') localStorage.removeItem('chemlogRole');
    }
  } catch (_) { /* ignore */ }
  return false;
}

function hasTrainingSetupPermission() {
  if (hasFreshSupervisorSession()) return true;
  if (typeof window.poolProHasPermission === 'function') {
    return window.poolProHasPermission('trainingSetup');
  }
  try {
    const profile = JSON.parse(localStorage.getItem('poolproRolePermissionsProfile') || 'null');
    return profile?.permissions?.trainingSetup === true;
  } catch (_) {
    return false;
  }
}

function updateCapacityInfo(session, el) {
  if (!el.capacityInfo) return;

  if (!session) {
    el.capacityInfo.textContent =
      'Spots used / remaining will appear after you save this session.';
    return;
  }

  const capacity = session.capacity || 0;
  const taken = Array.isArray(session.attendees) ?
    session.attendees.length
    : 0;

  if (!capacity) {
    el.capacityInfo.textContent =
      `${taken} sign-ups so far. Add a capacity to track remaining spots.`;
    return;
  }

  const remaining = Math.max(capacity - taken, 0);
  el.capacityInfo.textContent =
    `${taken} of ${capacity} spots used - ${remaining} remaining`;
}

function updateSessionSelectForType(typeKey, el) {
  const select = el.trainingSessionSelect;
  if (!select) return;

  select.innerHTML = '';
  const placeholder = document.createElement('option');
  placeholder.value = '';

  if (!typeKey) {
    placeholder.textContent = 'Select a training type first';
    select.appendChild(placeholder);
    return;
  }

  let sessionsForType = trainingSessions.filter(
    (s) => s.trainingType === typeKey
  );

  // Further filter to the lifeguard's market (derived from their home pool selection)
  if (activeSignupMarket) {
    sessionsForType = sessionsForType.filter(s => s.market === activeSignupMarket);
  }

  if (!sessionsForType.length) {
    placeholder.textContent = activeSignupMarket
      ? `No sessions available in ${activeSignupMarket} for this type`
      : 'No sessions available for this type';
    select.appendChild(placeholder);
    return;
  }

  placeholder.textContent = 'Select a session';
  select.appendChild(placeholder);

  // Group by month with optgroup headers
  const monthOrder = ['may', 'june', 'july'];
  const monthLabels = { may: 'May', june: 'June', july: 'July' };
  const byMonth = {};

  sessionsForType.forEach((session) => {
    const mKey = getMonthKeyFromDateString(session.date);
    if (!mKey) return;
    if (!byMonth[mKey]) byMonth[mKey] = [];
    byMonth[mKey].push(session);
  });

  monthOrder.forEach((mKey) => {
    if (!byMonth[mKey] || !byMonth[mKey].length) return;

    const group = document.createElement('optgroup');
    group.label = monthLabels[mKey];

    byMonth[mKey].forEach((session) => {
      const opt = document.createElement('option');
      opt.value = session.id;

      const datePart = formatDateNice(session.date);
      const timeRange = formatTimeRange(session.startTime, session.endTime);
      const pieces = [datePart, timeRange, session.pool].filter(Boolean);
      let label = pieces.join(' - ');

      const taken = Array.isArray(session.attendees) ? session.attendees.length : 0;
      const capacity = session.capacity || 0;
      const remaining = capacity ? Math.max(capacity - taken, 0) : null;

      if (capacity) {
        label += ` (${taken}/${capacity} spots filled${remaining === 0 ? ' - FULL' : ''})`;
      } else if (taken) {
        label += ` (${taken} signed up)`;
      }

      opt.textContent = label;
      if (remaining === 0) opt.disabled = true;

      group.appendChild(opt);
    });

    select.appendChild(group);
  });
}

// ---------- Admin (supervisor) handlers ----------

function isAnyAdminScheduleEditable() {
  return Object.values(adminScheduleEditState).some(Boolean);
}

function clearTrainingSessionForm(el) {
  if (el.marketSelect) el.marketSelect.value = '';
  if (el.trainingTypeInput) el.trainingTypeInput.value = '';
  if (el.dateInput) el.dateInput.value = '';
  if (el.startTimeSelect) el.startTimeSelect.value = '';
  if (el.endTimeSelect) el.endTimeSelect.value = '';
  if (el.poolSelect) el.poolSelect.value = '';
  if (el.addressInput) el.addressInput.value = '';
  if (el.capacityInput) el.capacityInput.value = '';
  setTrainingNotesHtml(el.notesInput, '');
  if (el.sessionIdInput) el.sessionIdInput.value = '';
  if (el.multiDayCheckbox) el.multiDayCheckbox.checked = false;
  if (el.startDateInput) el.startDateInput.value = '';
  if (el.endDateInput) el.endDateInput.value = '';
  if (el.startDaySelect) el.startDaySelect.value = '';
  if (el.endDaySelect) el.endDaySelect.value = '';
  window._currentDayTimes = {};
  if (el.dayTimesList) el.dayTimesList.innerHTML = '';
  setMultiDayUI(el, false);
  updateCapacityInfo(null, el);
}

function ensureTrainingSessionActionButtons(el) {
  const saveBtn = el.saveSessionBtn;
  if (!saveBtn) return;

  if (!saveBtn.parentElement?.classList.contains('training-session-action-row')) {
    const row = document.createElement('div');
    row.className = 'training-session-action-row employee-action-row';
    saveBtn.parentElement.insertBefore(row, saveBtn);
    row.appendChild(saveBtn);
  }

  const row = saveBtn.parentElement;
  if (!document.getElementById('deleteTrainingSessionBtn')) {
    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.id = 'deleteTrainingSessionBtn';
    deleteBtn.className = 'submit-btn button-shadow employee-action-btn hidden';
    deleteBtn.textContent = 'Delete';
    row.appendChild(deleteBtn);
  }

  if (!document.getElementById('undoTrainingSessionBtn')) {
    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.id = 'undoTrainingSessionBtn';
    undoBtn.className = 'submit-btn button-shadow employee-action-btn hidden';
    undoBtn.textContent = 'Undo';
    row.appendChild(undoBtn);
  }
}

function syncTrainingSessionActionButtons(el) {
  ensureTrainingSessionActionButtons(el);
  const deleteBtn = document.getElementById('deleteTrainingSessionBtn');
  const undoBtn = document.getElementById('undoTrainingSessionBtn');
  const selectedEditable = selectedAdminSessionId
    && selectedAdminSessionMonth
    && adminScheduleEditState[selectedAdminSessionMonth];
  const anyEditable = isAnyAdminScheduleEditable();

  if (deleteBtn) deleteBtn.classList.toggle('hidden', !selectedEditable);
  if (undoBtn) undoBtn.classList.toggle('hidden', !(anyEditable && trainingUndoState));
}

function setTrainingUndoAction(action, el) {
  trainingUndoState = action || null;
  syncTrainingSessionActionButtons(el);
}

function selectAdminTrainingRow(sessionId, monthKey, el) {
  if (!adminScheduleEditState[monthKey]) return;
  const session = trainingSessions.find((s) => s.id === sessionId);
  if (!session) return;
  selectedAdminSessionId = sessionId;
  selectedAdminSessionMonth = monthKey;
  handleEditSessionClick(sessionId, el);
  syncTrainingSessionActionButtons(el);
  renderAdminTables(el);
}

function setAdminScheduleEditable(monthKey, editable, el) {
  adminScheduleEditState[monthKey] = !!editable;
  if (!editable && selectedAdminSessionMonth === monthKey) {
    selectedAdminSessionId = '';
    selectedAdminSessionMonth = '';
    clearTrainingSessionForm(el);
  }
  syncTrainingSessionActionButtons(el);
  renderAdminTables(el);
}

async function undoLastTrainingAction(el) {
  if (!trainingUndoState) return;
  const { type, session, index } = trainingUndoState;
  if (type === 'delete' && session) {
    const restoreIndex = Math.max(0, Math.min(index ?? trainingSessions.length, trainingSessions.length));
    trainingSessions.splice(restoreIndex, 0, normalizeSession(session));
    selectedAdminSessionId = session.id || '';
    selectedAdminSessionMonth = getMonthKeyFromDateString(session.date) || '';
    if (selectedAdminSessionMonth) adminScheduleEditState[selectedAdminSessionMonth] = true;
    saveSessions();
    handleEditSessionClick(selectedAdminSessionId, el);
    renderAdminTables(el);
  }
  setTrainingUndoAction(null, el);
  if (el.trainingMonthSelect && el.trainingMonthSelect.value) {
    updateSessionSelectForType(el.trainingMonthSelect.value, el);
  }
}

function handleSaveSession(el) {
  const trainingType = el.trainingTypeInput?.value || '';
  const isMultiDay = el.multiDayCheckbox?.checked || false;
  const pool = el.poolSelect?.value?.trim() || '';
  const market = inferMarketFromSelectedPool(el.poolSelect) || inferMarketFromPoolName(pool);
  const address = el.addressInput?.value?.trim() || '';
  const capacityRaw = el.capacityInput?.value?.trim() || '';
  const notes = getTrainingNotesHtml(el.notesInput);
  // Messages show right under the Save button so they're seen
  const messageEl = document.getElementById('trainingSaveMessage') || el.adminMessage;

  if (!messageEl) return;
  messageEl.textContent = '';
  messageEl.classList.remove('success', 'error');

  let date, startTime, endTime, startDate, endDate, dayTimes;

  if (isMultiDay) {
    startDate = el.startDateInput?.value?.trim() || '';
    endDate = el.endDateInput?.value?.trim() || '';
    date = startDate;
    startTime = '';
    endTime = '';
    dayTimes = collectTrainingDayTimes(el);
    if (!startDate || !endDate) {
      messageEl.textContent = 'Please enter a start and end date for the multi-day session.';
      messageEl.classList.add('error');
      return;
    }
    // Require at least 2 days with both start AND end times
    const completeDays = Object.values(dayTimes).filter(d => d.startTime && d.endTime).length;
    if (completeDays < 2) {
      messageEl.textContent = 'Please enter start and end times for at least 2 days.';
      messageEl.classList.add('error');
      return;
    }
  } else {
    date = el.dateInput?.value?.trim() || '';
    startDate = date;
    endDate = '';
    startTime = el.startTimeSelect?.value || '';
    endTime = el.endTimeSelect?.value || '';
    dayTimes = {};
    if (!date || !startTime || !pool || !capacityRaw) {
      messageEl.textContent =
        'Please enter a date, start time, location, and capacity for the training session.';
      messageEl.classList.add('error');
      return;
    }
  }

  if (!pool || !capacityRaw) {
    messageEl.textContent = 'Please enter a pool location and capacity.';
    messageEl.classList.add('error');
    return;
  }

  const capacity = parseInt(capacityRaw, 10);
  if (!Number.isFinite(capacity) || capacity <= 0) {
    messageEl.textContent = 'Capacity must be a positive number.';
    messageEl.classList.add('error');
    return;
  }

  const id = el.sessionIdInput?.value;
  let targetSession = null;
  let isNewSession = false;

  if (id) {
    targetSession = trainingSessions.find((s) => s.id === id);
    if (!targetSession) {
      messageEl.textContent =
        'Could not find that session to update (it may have been deleted). Saving as a new session.';
    }
  }

  if (targetSession) {
    const taken = Array.isArray(targetSession.attendees) ? targetSession.attendees.length : 0;
    if (capacity < taken) {
      messageEl.textContent =
        `Capacity (${capacity}) cannot be less than current sign-ups (${taken}).`;
      messageEl.classList.add('error');
      return;
    }

    targetSession.trainingType = trainingType;
    targetSession.market = market;
    targetSession.date = date;
    targetSession.startTime = startTime;
    targetSession.endTime = endTime;
    targetSession.multiDay = isMultiDay;
    targetSession.startDate = startDate;
    targetSession.endDate = endDate;
    targetSession.dayTimes = dayTimes;
    targetSession.pool = pool;
    targetSession.address = address;
    targetSession.capacity = capacity;
    targetSession.notes = notes;
  } else {
    isNewSession = true;
    targetSession = {
      id: generateId(),
      trainingType,
      market,
      date,
      startTime,
      endTime,
      multiDay: isMultiDay,
      startDate,
      endDate,
      dayTimes,
      pool,
      address,
      capacity,
      notes,
      attendees: []
    };
    trainingSessions.push(targetSession);
    if (el.sessionIdInput) {
      el.sessionIdInput.value = targetSession.id;
    }
  }

  const savePromise = saveSessions();
  selectedAdminSessionId = '';
  selectedAdminSessionMonth = '';
  renderAdminTables(el);
  if (el.trainingMonthSelect && el.trainingMonthSelect.value) {
    updateSessionSelectForType(el.trainingMonthSelect.value, el);
  }

  updateCapacityInfo(targetSession, el);

  messageEl.textContent = 'Saving...';

  clearTrainingSessionForm(el);
  syncTrainingSessionActionButtons(el);

  savePromise.then((saved) => {
    messageEl.classList.remove('success', 'error');
    if (saved === false) {
      messageEl.textContent = 'The training could not be saved. Check your connection and try again.';
      messageEl.classList.add('error');
      return;
    }
    messageEl.textContent = isNewSession ? 'Training saved.' : 'Training session saved.';
    messageEl.classList.add('success');
  });
}

function handleEditSessionClick(sessionId, el) {
  const session = trainingSessions.find((s) => s.id === sessionId);
  if (!session) return;

  if (el.sessionIdInput) el.sessionIdInput.value = session.id;
  if (el.marketSelect) el.marketSelect.value = session.market || '';
  if (el.trainingTypeInput) el.trainingTypeInput.value = session.trainingType || '';

  const isMultiDay = !!session.multiDay;
  if (el.multiDayCheckbox) el.multiDayCheckbox.checked = isMultiDay;
  setMultiDayUI(el, isMultiDay);

  if (isMultiDay) {
    if (el.startDateInput) el.startDateInput.value = session.startDate || session.date || '';
    if (el.endDateInput) el.endDateInput.value = session.endDate || '';
    if (el.dayTimesList) el.dayTimesList.innerHTML = '';
    window._currentDayTimes = session.dayTimes ? { ...session.dayTimes } : {};
    renderTrainingDayTimeRows(el);
  } else {
    if (el.dateInput) el.dateInput.value = session.date || '';
    if (el.startTimeSelect) {
      buildTimeOptions(el.startTimeSelect, 'Select start time');
      el.startTimeSelect.value = session.startTime || '';
      if (session.startTime && el.startTimeSelect.value !== session.startTime) {
        const opt = document.createElement('option');
        opt.value = session.startTime; opt.textContent = session.startTime;
        el.startTimeSelect.appendChild(opt); el.startTimeSelect.value = session.startTime;
      }
    }
    if (el.endTimeSelect) {
      buildTimeOptions(el.endTimeSelect, 'Select end time');
      el.endTimeSelect.value = session.endTime || '';
      if (session.endTime && el.endTimeSelect.value !== session.endTime) {
        const opt = document.createElement('option');
        opt.value = session.endTime; opt.textContent = session.endTime;
        el.endTimeSelect.appendChild(opt); el.endTimeSelect.value = session.endTime;
      }
    }
  }

  if (el.poolSelect) {
    el.poolSelect.value = session.pool || '';
    if (session.pool && el.poolSelect.value !== session.pool) {
      const opt = document.createElement('option');
      opt.value = session.pool; opt.textContent = session.pool;
      el.poolSelect.appendChild(opt); el.poolSelect.value = session.pool;
    }
  }

  if (el.addressInput) el.addressInput.value = session.address || '';
  if (el.capacityInput) el.capacityInput.value = session.capacity != null ? String(session.capacity) : '';
  setTrainingNotesHtml(el.notesInput, session.notes || '');

  updateCapacityInfo(session, el);
  if (el.dateInput && !isMultiDay) el.dateInput.focus();
}

// Styled "Are you sure?" popup from script.js; falls back to the browser's box if it isn't loaded yet.
async function confirmPoolProAction(options) {
  if (typeof window.showPoolProConfirmation === 'function') return window.showPoolProConfirmation(options);
  return window.confirm(options?.message || 'Are you sure?');
}

async function handleDeleteSessionClick(sessionId, el) {
  const idx = trainingSessions.findIndex((s) => s.id === sessionId);
  if (idx === -1) return;

  const session = normalizeSession(trainingSessions[idx]);
  const taken = Array.isArray(session.attendees) ?
    session.attendees.length
    : 0;

  const confirmMsg = `Delete ${formatDateNice(session.date)} ${
    session.time || ''
  } at ${session.pool || 'this location'}?\n\nThis will also remove ${taken} existing sign-up(s).`;
  if (!(await confirmPoolProAction({ title: 'Delete Training Session', message: confirmMsg, confirmText: 'Delete' }))) {
    return;
  }

  trainingSessions.splice(idx, 1);
  selectedAdminSessionId = '';
  selectedAdminSessionMonth = '';
  setTrainingUndoAction({ type: 'delete', session, index: idx }, el);
  saveSessions();
  renderAdminTables(el);

  if (el.sessionIdInput && el.sessionIdInput.value === sessionId) {
    clearTrainingSessionForm(el);
  }

  if (el.trainingMonthSelect && el.trainingMonthSelect.value) {
    updateSessionSelectForType(el.trainingMonthSelect.value, el);
  }
  syncTrainingSessionActionButtons(el);
}

function getDayDate(startDate, dayNum) {
  if (!startDate) return '';
  const d = parseTrainingDateOnly(startDate);
  if (!d) return '';
  d.setDate(d.getDate() + dayNum - 1);
  return formatDateInputValue(d);
}

function getTrainingSessionDateTimeMarkup(session) {
  if (!session) return '';
  if (session.multiDay && session.dayTimes && Object.keys(session.dayTimes).length > 0) {
    const dayNums = Object.keys(session.dayTimes).sort((a, b) => Number(a) - Number(b));
    return dayNums.map((dayNum, idx) => {
      const dt = session.dayTimes[dayNum];
      const dayDate = getDayDate(session.startDate || session.date, Number(dayNum));
      const timeRange = formatTimeRange(dt.startTime, dt.endTime);
      const sep = idx > 0 ? ' class="multi-day-day-sep"' : '';
      return `<div${sep} class="multi-day-row"><strong>Day ${dayNum}:</strong> ${formatDateNice(dayDate)}${timeRange ? ` / ${timeRange}` : ''}</div>`;
    }).join('');
  }

  const timeRange = formatTimeRange(session.startTime, session.endTime);
  return formatDateNice(session.date) + (timeRange ? `<br>${timeRange}` : '');
}

function getTrainingSessionDateTimeText(session) {
  if (!session) return '';
  if (session.multiDay && session.dayTimes && Object.keys(session.dayTimes).length > 0) {
    const dayNums = Object.keys(session.dayTimes).sort((a, b) => Number(a) - Number(b));
    return dayNums.map((dayNum) => {
      const dt = session.dayTimes[dayNum];
      const dayDate = getDayDate(session.startDate || session.date, Number(dayNum));
      const timeRange = formatTimeRange(dt.startTime, dt.endTime);
      return `Day ${dayNum}: ${formatDateNice(dayDate)}${timeRange ? ` / ${timeRange}` : ''}`;
    }).join('\n');
  }

  const timeRange = formatTimeRange(session.startTime, session.endTime);
  return [formatDateNice(session.date), timeRange].filter(Boolean).join(' / ');
}

function getTrainingSessionLocationText(session) {
  return [session?.pool, session?.address].filter(Boolean).join('\n');
}

function isTrainingSessionFull(session) {
  const taken = Array.isArray(session?.attendees) ? session.attendees.length : 0;
  const capacity = session?.capacity || 0;
  return !!(capacity && taken >= capacity);
}

function buildScheduleTableSection(sessions, isAdmin, el = null) {
  // Group into month buckets
  const byMonth = {};
  for (const session of sessions) {
    const mKey = getMonthKeyFromDateString(session.date);
    if (!mKey) continue;
    if (!byMonth[mKey]) byMonth[mKey] = [];
    byMonth[mKey].push(session);
  }

  const fragment = document.createDocumentFragment();

  MONTH_KEYS.forEach((mKey, mIdx) => {
    const monthSessions = byMonth[mKey];
    if (!monthSessions || !monthSessions.length) return;

    const section = document.createElement('div');
    section.className = 'scheduled-section';

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'emp-metrics-toggle';
    toggle.innerHTML = `<span class="emp-metrics-arrow">▸</span><span>${MONTH_LABELS[mIdx]}</span>`;
    section.appendChild(toggle);

    const contentWrap = document.createElement('div');
    contentWrap.className = 'emp-metrics-body hidden';
    const stateMap = isAdmin ? adminScheduleOpenState : publicScheduleOpenState;
    if (stateMap[mKey]) {
      contentWrap.classList.remove('hidden');
      toggle.querySelector('.emp-metrics-arrow').textContent = '▾';
    }

    const monthEditable = !!adminScheduleEditState[mKey];

    if (isAdmin) {
      const controlsRow = document.createElement('div');
      controlsRow.className = 'toggle-btn training-month-edit-row';
      controlsRow.innerHTML = `
        <div class="sanitation-controls training-month-controls" data-training-month="${mKey}">
          <div class="sanitation-controls-thumb"></div>
          <button type="button" class="editAndSave ${monthEditable ? 'active' : ''}" data-training-edit-month="${mKey}" ${monthEditable ? 'disabled' : ''}>Edit</button>
          <button type="button" class="editAndSave ${monthEditable ? '' : 'active'}" data-training-save-month="${mKey}" ${monthEditable ? '' : 'disabled'}>Save</button>
        </div>
      `;
      const thumb = controlsRow.querySelector('.sanitation-controls-thumb');
      if (thumb) thumb.style.transform = monthEditable ? 'translateX(0%)' : 'translateX(100%)';
      // Slide the thumb first (same feel as the Performance Dashboard toggle), then re-render.
      const switchMode = (editable) => {
        if (thumb) thumb.style.transform = editable ? 'translateX(0%)' : 'translateX(100%)';
        controlsRow.querySelectorAll('.editAndSave').forEach((b) => { b.disabled = true; });
        setTimeout(() => setAdminScheduleEditable(mKey, editable, el), 220);
      };
      controlsRow.querySelector('[data-training-edit-month]')?.addEventListener('click', () => switchMode(true));
      controlsRow.querySelector('[data-training-save-month]')?.addEventListener('click', () => switchMode(false));
      contentWrap.appendChild(controlsRow);
    }

    const table = document.createElement('table');
    table.className = isAdmin
      ? 'schedule-table training-schedule-table training-schedule-table--admin'
      : 'sanitation-table training-schedule-table training-schedule-table--public';

    const thead = document.createElement('thead');
    thead.innerHTML = isAdmin
      ? `<tr><th>Training Type</th><th>Date &amp; Time</th><th>Location</th><th>Notes</th><th>Spots Filled</th><th>Actions</th></tr>`
      : `<tr><th>Training Type</th><th>Date &amp; Time</th><th>Location</th><th>Notes</th><th>Spots Filled</th></tr>`;
    table.appendChild(thead);

    const tbody = document.createElement('tbody');

    for (const session of monthSessions) {
      const row = document.createElement('tr');
      row.dataset.sessionId = session.id;
      if (isAdmin && monthEditable) {
        row.classList.add('training-row-clickable');
        row.addEventListener('click', () => selectAdminTrainingRow(session.id, mKey, el));
      }
      if (!isAdmin) {
        row.classList.add('training-signup-row');
        if (isTrainingSessionFull(session)) {
          row.classList.add('session-row-full');
          row.setAttribute('title', 'Currently at capacity');
        } else {
          row.classList.add('training-row-clickable');
          row.addEventListener('click', () => openTrainingSignupModal(session.id, el));
        }
      }
      if (isAdmin && monthEditable && session.id === selectedAdminSessionId) {
        row.classList.add('training-row-selected');
      }

      // Col 1: Training Type
      const typeCell = document.createElement('td');
      typeCell.textContent = session.trainingType || '';
      row.appendChild(typeCell);

      // Col 2: Date & Time
      const dateTimeCell = document.createElement('td');
      dateTimeCell.innerHTML = getTrainingSessionDateTimeMarkup(session);
      row.appendChild(dateTimeCell);

      // Col 3: Location (14px, no smaller sub-text)
      const locCell = document.createElement('td');
      const locParts = [session.pool, session.address].filter(Boolean);
      locCell.innerHTML = locParts.join('<br>');
      row.appendChild(locCell);

      // Col 4: Notes
      const notesCell = document.createElement('td');
      notesCell.className = 'notes-cell';
      notesCell.innerHTML = trainingNotesToHtml(session.notes || '');
      row.appendChild(notesCell);

      // Col 5: Spots Filled
      const capCell = document.createElement('td');
      const taken = Array.isArray(session.attendees) ? session.attendees.length : 0;
      const capacity = session.capacity || 0;
      capCell.textContent = capacity ? `${taken} / ${capacity}` : `${taken} / -`;
      row.appendChild(capCell);

      if (capacity && taken >= capacity) row.classList.add('session-row-full');
      if (session.trainingType === 'Makeup In-Service') row.classList.add('training-row-makeup');

      if (isAdmin) {
        const actionsCell = document.createElement('td');
        actionsCell.className = 'training-actions-cell actions-cell';
        const rosterBtn = document.createElement('button');
        rosterBtn.type = 'button';
        rosterBtn.className = 'editAndSave training-roster-btn';
        rosterBtn.textContent = 'Roster';
        rosterBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          openRosterModal(session.id);
        });
        actionsCell.appendChild(rosterBtn);
        row.appendChild(actionsCell);
      }

      tbody.appendChild(row);
    }

    table.appendChild(tbody);
    const tableShell = document.createElement('div');
    tableShell.className = `training-edit-table-shell${isAdmin && monthEditable ? ' is-editable' : ' is-locked'}`;
    tableShell.appendChild(table);
    if (isAdmin) {
      const overlay = document.createElement('div');
      overlay.className = 'training-table-body-overlay';
      overlay.setAttribute('aria-hidden', 'true');
      tableShell.appendChild(overlay);
      const sync = () => syncTrainingTableOverlay(tableShell, overlay, tbody, thead);
      requestAnimationFrame(sync);
      if (typeof ResizeObserver !== 'undefined') new ResizeObserver(sync).observe(table);
      tableShell._syncOverlay = sync;
    }
    contentWrap.appendChild(tableShell);
    toggle.addEventListener('click', () => {
      contentWrap.classList.toggle('hidden');
      const open = !contentWrap.classList.contains('hidden');
      stateMap[mKey] = open;
      toggle.querySelector('.emp-metrics-arrow').textContent = open ? '▾' : '▸';
      if (open && isAdmin) requestAnimationFrame(() => tableShell._syncOverlay?.());
    });
    section.appendChild(contentWrap);
    fragment.appendChild(section);
  });

  return fragment;
}

// Cover exactly the table body (not the header, not the Actions column, never below the table).
function syncTrainingTableOverlay(shell, overlay, tbody, thead) {
  if (!shell || !overlay || !tbody) return;
  const shellRect = shell.getBoundingClientRect();
  const bodyRect = tbody.getBoundingClientRect();
  if (!bodyRect.height) return;
  const actionsHeader = thead?.querySelector('th:last-child');
  const actionsLeft = actionsHeader ? actionsHeader.getBoundingClientRect().left : bodyRect.right;
  const scrollParent = tbody.closest('.table-scroll-wrap');
  if (scrollParent && !scrollParent._trainingOverlayBound) {
    scrollParent._trainingOverlayBound = true;
    const resync = () => syncTrainingTableOverlay(shell, overlay, tbody, thead);
    scrollParent.addEventListener('scroll', resync, { passive: true });
    window.addEventListener('resize', resync, { passive: true });
  }
  const visibleRight = scrollParent ? Math.min(actionsLeft, scrollParent.getBoundingClientRect().right) : actionsLeft;
  const visibleLeft = scrollParent ? Math.max(bodyRect.left, scrollParent.getBoundingClientRect().left) : bodyRect.left;
  overlay.style.top = `${bodyRect.top - shellRect.top}px`;
  overlay.style.left = `${visibleLeft - shellRect.left}px`;
  overlay.style.width = `${Math.max(0, visibleRight - visibleLeft)}px`;
  overlay.style.height = `${bodyRect.height}px`;
  overlay.style.right = 'auto';
  overlay.style.bottom = 'auto';
}

function applyFiltersAndSort(typeFilter, cityFilter) {
  let filtered = trainingSessions;
  if (typeFilter !== 'all') filtered = filtered.filter(s => s.trainingType === typeFilter);
  if (cityFilter !== 'all') {
    const cityName = cityFilter.replace(/ Area$/, '');
    filtered = filtered.filter(s => {
      const m = getSessionMarket(s);
      return m === cityName || m === cityFilter;
    });
  }
  return [...filtered].sort((a, b) => {
    if (a.date !== b.date) return (a.date || '').localeCompare(b.date || '');
    return (a.startTime || '').localeCompare(b.startTime || '');
  });
}

function renderAdminTables(el) {
  const container = el.adminTablesContainer;
  if (!container) return;

  const sorted = applyFiltersAndSort(activeAdminTypeFilter, activeAdminCityFilter);
  if (selectedAdminSessionId && !sorted.some((session) => session.id === selectedAdminSessionId)) {
    selectedAdminSessionId = '';
    selectedAdminSessionMonth = '';
    clearTrainingSessionForm(el);
  }

  container.innerHTML = '';
  if (!sorted.length) {
    container.innerHTML = '<p style="text-align:center;color:#888;font-style:italic;margin:20px 0;">No trainings fit these filters.</p>';
    syncTrainingSessionActionButtons(el);
    return;
  }

  container.appendChild(buildScheduleTableSection(sorted, true, el));
  syncTrainingSessionActionButtons(el);
}

function renderPublicTables(el) {
  const container = el.publicTablesContainer;
  if (!container) return;

  if (activePublicTypeFilter === 'all' || activePublicCityFilter === 'all') {
    container.innerHTML = '<p style="text-align:center;color:#888;font-style:italic;margin:20px 0;">Select a training type and location above to view available sessions.</p>';
    return;
  }

  const sorted = applyFiltersAndSort(activePublicTypeFilter, activePublicCityFilter);

  container.innerHTML = '';
  if (!sorted.length) {
    container.innerHTML = '<p style="text-align:center;color:#888;font-style:italic;margin:20px 0;">No trainings fit these filters.</p>';
    return;
  }

  container.appendChild(buildScheduleTableSection(sorted, false, el));
}

// Multi-day UI helpers
function setMultiDayUI(el, isMultiDay) {
  const singleDate = el.dateInput;
  const rangeGroup = el.dateRangeGroup;
  if (singleDate) singleDate.style.display = isMultiDay ? 'none' : '';
  if (rangeGroup) rangeGroup.style.display = isMultiDay ? 'flex' : 'none';
  // One Start/End pair for a single day; one pair per day for a multi-day session
  if (el.timeRowSingle) el.timeRowSingle.style.display = isMultiDay ? 'none' : '';
  if (el.dayTimesList) {
    el.dayTimesList.style.display = isMultiDay ? '' : 'none';
    if (isMultiDay) renderTrainingDayTimeRows(el);
    else el.dayTimesList.innerHTML = '';
  }
}

const MAX_TRAINING_DAYS = 31;

// Number of calendar days from the start date to the end date, inclusive (0 if not a valid range).
function getTrainingRangeDayCount(el) {
  const start = el.startDateInput?.value || '';
  const end = el.endDateInput?.value || '';
  if (!start || !end) return 0;
  const [sy, sm, sd] = start.split('-').map(Number);
  const [ey, em, ed] = end.split('-').map(Number);
  const days = Math.round((Date.UTC(ey, em - 1, ed) - Date.UTC(sy, sm - 1, sd)) / 86400000) + 1;
  return Number.isFinite(days) && days > 0 ? days : 0;
}

// Copy what's typed in the per-day rows into window._currentDayTimes.
function captureTrainingDayTimeRows(el) {
  if (!el.dayTimesList) return;
  window._currentDayTimes = window._currentDayTimes || {};
  el.dayTimesList.querySelectorAll('.training-day-time-row').forEach((row) => {
    const day = row.dataset.day;
    window._currentDayTimes[day] = {
      startTime: row.querySelector('.training-day-start')?.value.trim() || '',
      endTime: row.querySelector('.training-day-end')?.value.trim() || '',
    };
  });
}

// One stacked row per day in the range, each with Start Time | End Time side by side.
function renderTrainingDayTimeRows(el) {
  const list = el.dayTimesList;
  if (!list) return;
  captureTrainingDayTimeRows(el);
  const dayCount = getTrainingRangeDayCount(el);
  list.innerHTML = '';
  if (!dayCount) {
    list.innerHTML = '<p class="training-day-times-hint">Choose a start and end date to enter times for each day.</p>';
    return;
  }
  if (dayCount > MAX_TRAINING_DAYS) {
    list.innerHTML = `<p class="training-day-times-hint">Multi-day sessions can span up to ${MAX_TRAINING_DAYS} days.</p>`;
    return;
  }
  const times = window._currentDayTimes || {};
  for (let day = 1; day <= dayCount; day += 1) {
    const key = String(day);
    const row = document.createElement('div');
    row.className = 'training-day-time-row';
    row.dataset.day = key;
    const dateLabel = formatDateNice(getDayDate(el.startDateInput.value, day));
    const startId = `trainingDay${day}Start`;
    const endId = `trainingDay${day}End`;
    row.innerHTML = `
      <div class="training-day-time-heading">Day ${day}${dateLabel ? ` · ${escapeTrainingHtml(dateLabel)}` : ''}</div>
      <div class="training-time-row">
        <div class="training-time-field">
          <label for="${startId}">Start Time</label>
          <input type="text" id="${startId}" class="training-day-start" placeholder="e.g. 3:00 PM" autocomplete="off" />
        </div>
        <div class="training-time-field">
          <label for="${endId}">End Time</label>
          <input type="text" id="${endId}" class="training-day-end" placeholder="e.g. 4:00 PM" autocomplete="off" />
        </div>
      </div>
    `;
    row.querySelector('.training-day-start').value = times[key]?.startTime || '';
    row.querySelector('.training-day-end').value = times[key]?.endTime || '';
    list.appendChild(row);
  }
}

// Times for the days in the current range that have at least one time entered.
function collectTrainingDayTimes(el) {
  captureTrainingDayTimeRows(el);
  const dayCount = getTrainingRangeDayCount(el);
  const result = {};
  Object.entries(window._currentDayTimes || {}).forEach(([day, t]) => {
    if (Number(day) < 1 || Number(day) > dayCount) return;
    if (!t?.startTime && !t?.endTime) return;
    result[day] = { startTime: t.startTime || '', endTime: t.endTime || '' };
  });
  return result;
}

function updateDaySelects(el) {
  const startDay = el.startDaySelect;
  const endDay = el.endDaySelect;
  if (!startDay || !endDay) return;

  [startDay, endDay].forEach(sel => {
    const prev = sel.value;
    sel.innerHTML = '<option value="">Day</option>';
    for (let i = 1; i <= 5; i++) {
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = String(i);
      sel.appendChild(opt);
    }
    if (prev && Number(prev) <= 5) sel.value = prev;
  });
}

function loadDayTimes(el, dayNum) {
  const times = (window._currentDayTimes || {})[dayNum] || {};
  buildTimeOptions(el.startTimeSelect, 'Select start time');
  buildTimeOptions(el.endTimeSelect, 'Select end time');
  if (times.startTime) el.startTimeSelect.value = times.startTime;
  if (times.endTime) el.endTimeSelect.value = times.endTime;
}

function saveDayTimes(el, dayNum) {
  if (!dayNum) return;
  window._currentDayTimes = window._currentDayTimes || {};
  window._currentDayTimes[dayNum] = {
    startTime: el.startTimeSelect?.value || '',
    endTime: el.endTimeSelect?.value || ''
  };
}

function setupAdmin(el) {
  if (!el.scheduleSection || !el.saveSessionBtn) return;
  ensureTrainingSessionActionButtons(el);
  syncTrainingSessionActionButtons(el);

  // Wire dual filter dropdowns for admin tables
  const typeFilter = document.getElementById('adminTrainingTypeFilter');
  if (typeFilter) {
    typeFilter.addEventListener('change', () => {
      activeAdminTypeFilter = typeFilter.value || 'all';
      renderAdminTables(el);
    });
  }
  const cityFilter = document.getElementById('adminTrainingCityFilter');
  if (cityFilter) {
    cityFilter.addEventListener('change', () => {
      activeAdminCityFilter = cityFilter.value || 'all';
      renderAdminTables(el);
    });
  }

  buildTimeOptions(el.startTimeSelect, 'Select start time');
  buildTimeOptions(el.endTimeSelect, 'Select end time');
  window._currentDayTimes = {};

  // Multi-day checkbox toggle
  if (el.multiDayCheckbox) {
    // Ensure unchecked on page load
    el.multiDayCheckbox.checked = false;
    setMultiDayUI(el, false);

    el.multiDayCheckbox.addEventListener('change', () => {
      const isMultiDay = el.multiDayCheckbox.checked;
      window._currentDayTimes = {};
      if (el.dayTimesList) el.dayTimesList.innerHTML = '';
      setMultiDayUI(el, isMultiDay);
      if (!isMultiDay) {
        if (el.startTimeSelect) el.startTimeSelect.value = '';
        if (el.endTimeSelect) el.endTimeSelect.value = '';
        if (el.startDaySelect) el.startDaySelect.value = '';
        if (el.endDaySelect) el.endDaySelect.value = '';
      }
    });
  }

  // Changing the date range adds or removes per-day time rows (typed times are kept)
  [el.startDateInput, el.endDateInput].forEach((input) => {
    input?.addEventListener('change', () => {
      if (el.multiDayCheckbox?.checked) renderTrainingDayTimeRows(el);
    });
  });

  // Day selector sync: when either changes, sync both and load that day's times
  function onDayChange(changedSel, otherSel) {
    const prev = otherSel._prevDay;
    if (prev) saveDayTimes(el, prev);
    const day = changedSel.value;
    otherSel.value = day;
    changedSel._prevDay = day;
    otherSel._prevDay = day;
    if (day) {
      loadDayTimes(el, day);
    } else {
      if (el.startTimeSelect) el.startTimeSelect.value = '';
      if (el.endTimeSelect) el.endTimeSelect.value = '';
    }
  }

  if (el.startDaySelect) {
    el.startDaySelect.addEventListener('change', () => onDayChange(el.startDaySelect, el.endDaySelect));
  }
  if (el.endDaySelect) {
    el.endDaySelect.addEventListener('change', () => onDayChange(el.endDaySelect, el.startDaySelect));
  }

  el.saveSessionBtn.addEventListener('click', () => {
    handleSaveSession(el);
  });

  document.getElementById('deleteTrainingSessionBtn')?.addEventListener('click', () => {
    if (selectedAdminSessionId) handleDeleteSessionClick(selectedAdminSessionId, el);
  });

  document.getElementById('adminDownloadAttendanceBtn')?.addEventListener('click', () => {
    openTrainingSpreadsheet();
  });

  document.getElementById('undoTrainingSessionBtn')?.addEventListener('click', async () => {
    await undoLastTrainingAction(el);
  });
}

let rosterEmployeeSuggestionsCache = [];

function normalizeRosterEmployeeOption(employee) {
  const normalized = mergeTrainingEmployeeSources(employee);
  return {
    id: normalized.id || normalized.employeeId || normalized.email || '',
    employeeId: normalized.employeeId || normalized.id || normalized.email || '',
    email: normalized.email || '',
    username: normalized.username || '',
    legalFirstName: normalized.legalFirstName || '',
    firstName: normalized.firstName || normalized.name || '',
    lastName: normalized.lastName || '',
    homePool: normalized.homePool || normalized.pool || '',
    phone: normalized.phone || '',
    roles: normalized.roles || '',
  };
}

function setRosterEmployeeSuggestionsCache(employees) {
  if (!Array.isArray(employees)) return;
  rosterEmployeeSuggestionsCache = employees
    .map(normalizeRosterEmployeeOption)
    .filter((employee) => employee.firstName || employee.lastName || employee.email);
}

function getRosterEmployeeSuggestions() {
  const sharedEmployees = Array.isArray(window.poolProEmployeesData)
    ? window.poolProEmployeesData
    : (Array.isArray(window.poolProEmployees) ? window.poolProEmployees : null);
  if (sharedEmployees) {
    setRosterEmployeeSuggestionsCache(sharedEmployees);
  }
  return rosterEmployeeSuggestionsCache;
}

window.addEventListener('poolpro:employees-loaded', (event) => {
  setRosterEmployeeSuggestionsCache(event.detail?.employees || []);
});

function findRosterEmployee(firstName, lastName, email) {
  const cleanFirst = normalizeTrainingIdentityKey(firstName);
  const cleanLast = normalizeTrainingIdentityKey(lastName);
  const cleanEmail = normalizeTrainingIdentityKey(email);
  const employees = getRosterEmployeeSuggestions();
  if (cleanEmail) {
    const byEmail = employees.find((employee) => [
      employee.email,
      employee.employeeId,
      employee.id,
      employee.username,
    ].map(normalizeTrainingIdentityKey).some((key) => key && key === cleanEmail));
    if (byEmail) return byEmail;
  }
  if (cleanLast) {
    return employees.find((employee) => {
      const employeeLast = normalizeTrainingIdentityKey(employee.lastName);
      const employeeFirst = normalizeTrainingIdentityKey(employee.firstName);
      return employeeLast === cleanLast && (!cleanFirst || employeeFirst.startsWith(cleanFirst) || cleanFirst.startsWith(employeeFirst));
    }) || null;
  }
  return null;
}

// Swim coaches never have a home facility, so tables show "N/A" for them
function isTrainingSwimCoachOnly(record) {
  const roles = String(record?.roles || '').split(',')
    .map((role) => role.toLowerCase().replace(/[^a-z]/g, ''))
    .filter(Boolean);
  return roles.length > 0 && roles.every((role) => role === 'swimcoach');
}

function getTrainingHomePoolLabel(record) {
  return isTrainingSwimCoachOnly(record) ? 'N/A' : (record?.homePool || record?.pool || '');
}

function resolveRosterAttendee(attendee) {
  const employee = findRosterEmployee(
    attendee?.firstName || attendee?.name || '',
    attendee?.lastName || '',
    attendee?.email || attendee?.employeeId || attendee?.id || attendee?.username || ''
  );
  return mergeTrainingEmployeeSources(attendee, employee);
}

function backfillRosterAttendee(attendee, resolved) {
  let changed = false;
  ['legalFirstName', 'firstName', 'lastName', 'homePool', 'phone', 'email', 'employeeId', 'username'].forEach((key) => {
    if (attendee[key] || !resolved[key]) return;
    attendee[key] = resolved[key];
    changed = true;
  });
  if (!attendee.name && resolved.firstName) {
    attendee.name = resolved.firstName;
    changed = true;
  }
  return changed;
}

// ---------- Attendance modal: "Columns Displayed" ----------
const ATTENDANCE_COLUMNS = [
  { key: 'legalFirstName', label: 'Legal First Name' },
  { key: 'firstName', label: 'Preferred First Name' },
  { key: 'lastName', label: 'Last Name' },
  { key: 'homePool', label: 'Home Pool' },
  { key: 'email', label: 'Email Address' },
  { key: 'phone', label: 'Phone Number' },
];
// Every column is shown by default each time the page loads
let attendanceVisibleColumns = ATTENDANCE_COLUMNS.map((column) => column.key);
let attendanceColumnsChangeHandler = null;

function getVisibleAttendanceColumns() {
  return ATTENDANCE_COLUMNS.filter((column) => attendanceVisibleColumns.includes(column.key));
}

function getAttendanceCellValue(resolved, key) {
  switch (key) {
    case 'firstName': return resolved.firstName || resolved.name || '';
    case 'homePool': return getTrainingHomePoolLabel(resolved);
    case 'phone': return formatTrainingPhone(resolved.phone);
    case 'email': {
      const email = resolved.email || [resolved.employeeId, resolved.id, resolved.username].find((v) => String(v || '').includes('@')) || '';
      return String(email).toLowerCase();
    }
    default: return resolved[key] || '';
  }
}

function renderAttendanceTableHeader() {
  const headRow = document.getElementById('attendanceTableHeadRow');
  if (!headRow) return;
  headRow.innerHTML = '<th class="att-col-delete" aria-label="Remove participant"></th><th class="att-col-attended">Attendance</th>'
    + getVisibleAttendanceColumns().map((column) => `<th class="att-col-data">${escapeTrainingHtml(column.label)}</th>`).join('');
}

function setAttendanceColumnsPanelOpen(open) {
  const picker = document.getElementById('attendanceColumnsPicker');
  const panel = document.getElementById('attendanceColumnsPanel');
  const button = document.getElementById('attendanceColumnsBtn');
  if (!picker || !panel) return;
  picker.classList.toggle('is-open', open);
  button?.setAttribute('aria-expanded', open ? 'true' : 'false');
  poolproFadeElement(panel, open);
}

// Shows/hides an element with the site's 0.3s fade (the dropdown menu's speed)
function poolproFadeElement(element, show) {
  if (typeof window.poolproFadeToggle === 'function') {
    window.poolproFadeToggle(element, show);
    return;
  }
  element.hidden = !show;
}

function renderAttendanceColumnsPicker() {
  const panel = document.getElementById('attendanceColumnsPanel');
  const summary = document.getElementById('attendanceColumnsSummary');
  if (panel) {
    panel.innerHTML = ATTENDANCE_COLUMNS.map((column) => `
      <label class="attendance-columns-option">
        <input type="checkbox" class="market-filter-checkbox" value="${column.key}" ${attendanceVisibleColumns.includes(column.key) ? 'checked' : ''}>
        <span>${escapeTrainingHtml(column.label)}</span>
      </label>`).join('');
  }
  if (summary) {
    const count = attendanceVisibleColumns.length;
    summary.textContent = count === ATTENDANCE_COLUMNS.length
      ? 'All columns'
      : count === 0
        ? 'No columns'
        : count === 1
          ? getVisibleAttendanceColumns()[0].label
          : `${count} of ${ATTENDANCE_COLUMNS.length} columns`;
  }
}

function setupAttendanceColumnsPicker(onChange) {
  attendanceColumnsChangeHandler = onChange;
  renderAttendanceColumnsPicker();
  renderAttendanceTableHeader();
  const picker = document.getElementById('attendanceColumnsPicker');
  if (!picker || picker.dataset.bound === 'true') return;
  picker.dataset.bound = 'true';
  document.getElementById('attendanceColumnsBtn')?.addEventListener('click', () => {
    setAttendanceColumnsPanelOpen(!picker.classList.contains('is-open'));
  });
  document.getElementById('attendanceColumnsPanel')?.addEventListener('change', (event) => {
    const input = event.target.closest('input[type="checkbox"]');
    if (!input) return;
    const next = new Set(attendanceVisibleColumns);
    if (input.checked) next.add(input.value);
    else next.delete(input.value);
    attendanceVisibleColumns = ATTENDANCE_COLUMNS.map((column) => column.key).filter((key) => next.has(key));
    renderAttendanceColumnsPicker();
    renderAttendanceTableHeader();
    attendanceColumnsChangeHandler?.();
  });
  document.addEventListener('click', (event) => {
    if (picker.classList.contains('is-open') && !picker.contains(event.target)) setAttendanceColumnsPanelOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && picker.classList.contains('is-open')) setAttendanceColumnsPanelOpen(false);
  });
}

function openRosterModal(sessionId) {
  const session = trainingSessions.find(s => s.id === sessionId);
  if (!session) return;

  const modal = document.getElementById('attendanceModal');
  const tbody = document.getElementById('attendanceTableBody');
  if (!modal || !tbody) return;

  let selectedRosterEmployee = null;

  function renderRosterRows() {
    tbody.innerHTML = '';
    if (!Array.isArray(session.attendees)) session.attendees = [];
    const attendees = session.attendees;

    if (!attendees.length) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td colspan="${2 + getVisibleAttendanceColumns().length}" style="text-align:center;color:#999;">No attendees yet.</td>`;
      tbody.appendChild(tr);
      return;
    }

    let rosterChanged = false;
    attendees.forEach((a, idx) => {
      const resolvedAttendee = resolveRosterAttendee(a);
      rosterChanged = backfillRosterAttendee(a, resolvedAttendee) || rosterChanged;
      const tr = document.createElement('tr');

      const deleteTd = document.createElement('td');
      deleteTd.className = 'attendance-delete-cell att-col-delete';
      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'attendance-row-delete-btn';
      deleteBtn.setAttribute('aria-label', `Remove ${a.firstName || a.name || 'participant'} from roster`);
      deleteBtn.textContent = '×';
      deleteBtn.addEventListener('click', () => {
        attendees.splice(idx, 1);
        saveSessions();
        renderRosterRows();
      });
      deleteTd.appendChild(deleteBtn);
      tr.appendChild(deleteTd);

      // Attendance checkbox (2nd column)
      const cbTd = document.createElement('td');
      cbTd.className = 'att-col-attended';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'market-filter-checkbox';
      cb.checked = !!a.attended;
      cb.addEventListener('change', () => {
        a.attended = cb.checked;
        saveSessions();
      });
      cbTd.appendChild(cb);
      tr.appendChild(cbTd);

      // Text cells: only the columns picked under "Columns Displayed"
      const cellValues = getVisibleAttendanceColumns().map((column) => getAttendanceCellValue(resolvedAttendee, column.key));
      cellValues.forEach((val, cellIdx) => {
        const td = document.createElement('td');
        td.className = 'att-col-data';
        td.textContent = val;
        // A lifeguard asked (from My Trainings) to change this signup
        if (cellIdx === 0 && a.changeRequest && a.changeRequest.requestedAt) {
          const badge = document.createElement('span');
          badge.className = 'training-change-request-badge';
          badge.textContent = 'Change requested';
          badge.title = a.changeRequest.message || 'No details given';
          td.appendChild(document.createElement('br'));
          td.appendChild(badge);
        }
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    if (rosterChanged) saveSessions();
  }

  setupAttendanceColumnsPicker(renderRosterRows);
  renderRosterRows();

  const searchInputOrig = document.getElementById('attendanceSearchInput');
  const searchSuggestionsEl = document.getElementById('attendanceSearchSuggestions');
  let searchInput = searchInputOrig;

  if (searchInputOrig?.parentNode) {
    const cloned = searchInputOrig.cloneNode(true);
    searchInputOrig.parentNode.replaceChild(cloned, searchInputOrig);
    searchInput = cloned;
  }

  function hideSearchSuggestions() {
    if (!searchSuggestionsEl) return;
    searchSuggestionsEl.classList.remove('show');
    searchSuggestionsEl.innerHTML = '';
  }

  function renderSearchSuggestions() {
    if (!searchSuggestionsEl || !searchInput) return;
    const query = searchInput.value.trim().toLowerCase();
    selectedRosterEmployee = null;
    searchSuggestionsEl.innerHTML = '';
    if (!query) { searchSuggestionsEl.classList.remove('show'); return; }

    const matches = getRosterEmployeeSuggestions()
      .filter((emp) => {
        const name = `${emp.firstName || ''} ${emp.lastName || ''}`.toLowerCase();
        const email = (emp.email || '').toLowerCase();
        return name.includes(query) || email.includes(query);
      })
      .slice(0, 8);

    if (!matches.length) { searchSuggestionsEl.classList.remove('show'); return; }

    matches.forEach((emp) => {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'attendance-suggestion-option';
      const name = [emp.firstName, emp.lastName].filter(Boolean).join(' ');
      const detail = [emp.homePool, emp.email].filter(Boolean).join(' - ');
      option.innerHTML = `<span>${name || emp.email}</span>${detail ? `<small>${detail}</small>` : ''}`;
      option.addEventListener('mousedown', (event) => {
        event.preventDefault();
        selectedRosterEmployee = emp;
        searchInput.value = [emp.firstName, emp.lastName].filter(Boolean).join(' ');
        hideSearchSuggestions();
      });
      searchSuggestionsEl.appendChild(option);
    });
    searchSuggestionsEl.classList.add('show');
  }

  searchInput?.addEventListener('input', renderSearchSuggestions);
  searchInput?.addEventListener('focus', renderSearchSuggestions);
  searchInput?.addEventListener('blur', () => window.setTimeout(hideSearchSuggestions, 150));

  // Wire Add button - replace node to clear previous listeners
  const oldAddBtn = document.getElementById('attendanceAddBtn');
  if (oldAddBtn) {
    const newAddBtn = oldAddBtn.cloneNode(true);
    oldAddBtn.parentNode.replaceChild(newAddBtn, oldAddBtn);
    newAddBtn.addEventListener('click', () => {
      if (!Array.isArray(session.attendees)) session.attendees = [];
      const rawInput = searchInput ? searchInput.value.trim() : '';
      if (!rawInput && !selectedRosterEmployee) return;

      const empRec = selectedRosterEmployee
        || (rawInput.includes('@') && window.getEmployeeByEmail ? window.getEmployeeByEmail(rawInput) : null)
        || findRosterEmployee('', '', rawInput);

      const firstName = empRec?.firstName || (rawInput.includes('@') ? '' : (rawInput.split(' ')[0] || ''));
      const lastName = empRec?.lastName || (rawInput.includes('@') ? '' : (rawInput.split(' ').slice(1).join(' ') || ''));
      const email = (empRec?.email || empRec?.employeeId || (rawInput.includes('@') ? rawInput : '')).toLowerCase();
      const homePool = empRec?.homePool || '';
      const phone = empRec?.phone || '';

      const entry = {
        id: 'att_' + Math.random().toString(36).slice(2, 9),
        firstName,
        lastName,
        homePool,
        phone,
        email,
        employeeId: email || empRec?.employeeId || '',
        attended: false,
        signupTimestamp: new Date().toISOString()
      };

      session.attendees.push(entry);
      saveSessions();
      renderRosterRows();
      selectedRosterEmployee = null;
      if (searchInput) searchInput.value = '';
      hideSearchSuggestions();
    });
  }

  // Wire View Spreadsheet button (opens this session in the live Google Sheet)
  const oldDownloadBtn = document.getElementById('attendanceSubmitBtn');
  if (oldDownloadBtn) {
    const newDownloadBtn = oldDownloadBtn.cloneNode(true);
    oldDownloadBtn.parentNode.replaceChild(newDownloadBtn, oldDownloadBtn);
    newDownloadBtn.addEventListener('click', () => openTrainingSpreadsheet(session));
  }

  openTrainingModal(modal);

  // Close button - replace node to clear previous listeners
  const oldClose = document.getElementById('attendanceModalClose');
  if (oldClose) {
    const newClose = oldClose.cloneNode(true);
    oldClose.parentNode.replaceChild(newClose, oldClose);
    newClose.addEventListener('click', () => closeTrainingAnimatedModal(modal));
  }

  // Close on overlay click (click outside modal content)
  const onOverlayClick = (evt) => {
    if (evt.target === modal) {
      closeTrainingAnimatedModal(modal);
      modal.removeEventListener('click', onOverlayClick);
    }
  };
  modal.removeEventListener('click', onOverlayClick);
  modal.addEventListener('click', onOverlayClick);
}

// ---------- Lifeguard signup handlers ----------

function normalizeTrainingIdentityKey(value) {
  return (value || '').toString().trim().toLowerCase();
}

function mergeTrainingEmployeeSources(...sources) {
  return sources.filter(Boolean).reduce((merged, source) => {
    const normalized = {
      id: source.id || source.employeeId || '',
      employeeId: source.employeeId || source.id || source.email || '',
      email: source.email || source.employeeEmail || source.authEmail || '',
      username: source.username || '',
      legalFirstName: source.legalFirstName || '',
      firstName: source.firstName || source.name || '',
      lastName: source.lastName || '',
      homePool: source.homePool || source.pool || '',
      phone: source.phone || '',
      roles: [source.role, ...(Array.isArray(source.roles) ? source.roles : [])].filter(Boolean).join(','),
    };
    Object.entries(normalized).forEach(([key, value]) => {
      const cleanValue = (value || '').toString().trim();
      if (cleanValue) merged[key] = cleanValue;
    });
    return merged;
  }, {});
}

function getStoredTrainingEmployeeRecord() {
  let storedSession = {};
  try {
    storedSession = JSON.parse(localStorage.getItem('poolproLifeguardSession') || '{}') || {};
  } catch (_) {
    storedSession = {};
  }

  return mergeTrainingEmployeeSources(storedSession, {
    email: sessionStorage.getItem('chemlogEmployeeEmail') || '',
    employeeId: sessionStorage.getItem('chemlogEmployeeId') || '',
    username: sessionStorage.getItem('chemlogEmployeeUsername') || '',
    firstName: sessionStorage.getItem('chemlogEmployeeFirstName') || '',
    lastName: sessionStorage.getItem('chemlogEmployeeLastName') || '',
    homePool: sessionStorage.getItem('chemlogEmployeeHomePool') || '',
    phone: sessionStorage.getItem('chemlogEmployeePhone') || '',
  });
}

function getCurrentTrainingEmployeeRecord() {
  const stored = getStoredTrainingEmployeeRecord();
  const helperRecord = typeof window.getCurrentEmployeeRecord === 'function'
    ? window.getCurrentEmployeeRecord()
    : null;
  const lookupKey = helperRecord?.email || helperRecord?.employeeId || stored.email || stored.employeeId || stored.username;
  const tableRecord = lookupKey && typeof window.getEmployeeByID === 'function'
    ? window.getEmployeeByID(lookupKey)
    : null;
  return mergeTrainingEmployeeSources(stored, helperRecord, tableRecord);
}

function getTrainingEmployeePrimaryKey(employee) {
  return normalizeTrainingIdentityKey(employee.email || employee.employeeId || employee.id || employee.username);
}

function getTrainingEmployeeMarket(employee) {
  const homePool = (employee.homePool || '').trim();
  if (!homePool) return '';
  if (typeof window.getPoolMarketByName === 'function') {
    return window.getPoolMarketByName(homePool) || '';
  }
  return '';
}

function refreshSignupMarketFromEmployee(el) {
  const employee = getCurrentTrainingEmployeeRecord();
  activeSignupMarket = getTrainingEmployeeMarket(employee);
  if (el?.trainingMonthSelect?.value) {
    updateSessionSelectForType(el.trainingMonthSelect.value, el);
  }
}

function waitForCurrentTrainingEmployeeRecord(timeoutMs = 4000) {
  const initial = getCurrentTrainingEmployeeRecord();
  if (getTrainingEmployeePrimaryKey(initial) && (initial.homePool || window.poolProEmployeesLoaded)) {
    return Promise.resolve(initial);
  }

  return new Promise((resolve) => {
    let settled = false;
    let timeoutId = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      window.removeEventListener('poolpro:employees-loaded', finish);
      resolve(getCurrentTrainingEmployeeRecord());
    };
    window.addEventListener('poolpro:employees-loaded', finish, { once: true });
    timeoutId = window.setTimeout(finish, timeoutMs);
    if (window.poolProEmployeesReady && typeof window.poolProEmployeesReady.then === 'function') {
      window.poolProEmployeesReady.then(finish).catch(finish);
    }
  });
}

let pendingTrainingSignupSessionId = '';

function getTrainingSignupModalEls() {
  return {
    modal: document.getElementById('trainingSignupConfirmModal'),
    body: document.getElementById('trainingSignupConfirmBody'),
    actions: document.getElementById('trainingSignupConfirmActions'),
    confirmBtn: document.getElementById('trainingSignupConfirmBtn'),
    closeBtn: document.getElementById('trainingSignupModalClose'),
  };
}

function closeTrainingSignupModal() {
  const { modal, confirmBtn } = getTrainingSignupModalEls();
  pendingTrainingSignupSessionId = '';
  trainingSignupConfirmArmed = false;
  clearTimeout(trainingSignupConfirmTimer);
  if (confirmBtn) confirmBtn.disabled = false;
  closeTrainingAnimatedModal(modal);
}

function showTrainingSignupModalError(message) {
  const { body } = getTrainingSignupModalEls();
  if (!body) return;
  const existing = body.querySelector('.training-signup-modal-error');
  if (existing) existing.remove();
  const banner = document.createElement('div');
  banner.className = 'training-signup-modal-error';
  banner.textContent = message;
  body.prepend(banner);
}

function getTrainingSpotsFilledText(session) {
  const taken = Array.isArray(session?.attendees) ? session.attendees.length : 0;
  const capacity = session?.capacity || 0;
  return capacity ? `${taken} / ${capacity}` : `${taken} / -`;
}

// Every column of the Scheduled Trainings table for one session. Notes longer than one line
// start collapsed (ellipsis + arrow) and expand when the arrow is clicked.
function buildTrainingSessionSummaryHtml(session, label = 'Training details') {
  const notesHtml = trainingNotesToHtml(session.notes || '');
  const notesLines = trainingNotesToPlainText(session.notes || '').split('\n').map((line) => line.trim()).filter(Boolean);
  const notesMarkup = notesHtml
    ? `<div class="training-notes-clamp${notesLines.length > 1 ? ' has-more-lines' : ''}">
        <span class="training-notes-clamp-line">${escapeTrainingHtml(notesLines[0] || '')}${notesLines.length > 1 ? '<span class="training-notes-clamp-more">\u2026</span>' : ''}</span>
        <div class="training-notes-clamp-full notes-cell" hidden>${notesHtml}</div>
        <button type="button" class="training-notes-clamp-toggle" aria-expanded="false" aria-label="Show all notes" hidden>
          <span class="training-notes-clamp-arrow" aria-hidden="true">\u25BE</span>
        </button>
      </div>`
    : '<span class="training-notes-empty">None</span>';
  return `
    <dl class="training-signup-summary-list" aria-label="${escapeTrainingHtml(label)}">
      <div><dt>Training Type</dt><dd>${escapeTrainingHtml(session.trainingType || '')}</dd></div>
      <div><dt>Date &amp; Time</dt><dd>${escapeTrainingHtml(getTrainingSessionDateTimeText(session)).replace(/\n/g, '<br>')}</dd></div>
      <div><dt>Location</dt><dd>${escapeTrainingHtml(getTrainingSessionLocationText(session)).replace(/\n/g, '<br>')}</dd></div>
      <div><dt>Notes</dt><dd>${notesMarkup}</dd></div>
      <div><dt>Spots Filled</dt><dd>${escapeTrainingHtml(getTrainingSpotsFilledText(session))}</dd></div>
    </dl>
  `;
}

// Show the arrow only when the notes run past one line; the arrow toggles the full text.
function bindTrainingNotesClamps(root) {
  root?.querySelectorAll('.training-notes-clamp').forEach((clamp) => {
    const line = clamp.querySelector('.training-notes-clamp-line');
    const full = clamp.querySelector('.training-notes-clamp-full');
    const toggle = clamp.querySelector('.training-notes-clamp-toggle');
    if (!line || !full || !toggle || toggle.dataset.bound) return;
    toggle.dataset.bound = 'true';
    const measure = () => {
      if (clamp.classList.contains('is-expanded')) return;
      const overflowing = clamp.classList.contains('has-more-lines') || line.scrollWidth > line.clientWidth + 1;
      toggle.hidden = !overflowing;
    };
    toggle.addEventListener('click', (event) => {
      event.stopPropagation();
      const expanded = clamp.classList.toggle('is-expanded');
      line.hidden = expanded;
      full.hidden = !expanded;
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.setAttribute('aria-label', expanded ? 'Show less' : 'Show all notes');
    });
    requestAnimationFrame(measure);
    // Re-check once the modal has finished opening (sizes can change during the animation)
    setTimeout(measure, 350);
  });
}

function showTrainingSignupSuccess(session) {
  const { body, actions } = getTrainingSignupModalEls();
  if (!body) return;
  body.innerHTML = `
    <div class="training-signup-success-banner">You are signed up for this training.</div>
    <div class="training-signup-reminder-box">
      <strong>REMINDER!</strong>
      <p>Add this event to your calendar immediately and arrive 5 minutes early. You will not receive email reminders for the event.</p>
      <div class="training-signup-reminder-actions">
        <button type="button" class="submit-btn training-add-calendar-btn" data-add-calendar>${TRAINING_CALENDAR_ICON}<span>Add to Calendar</span></button>
      </div>
    </div>
    ${buildTrainingSessionSummaryHtml(session, 'Signed up training details')}
  `;
  body.querySelector('[data-add-calendar]')?.addEventListener('click', () => openTrainingCalendarChooser(session));
  bindTrainingNotesClamps(body);
  if (actions) actions.style.display = 'none';
}

function renderTrainingSignupConfirmation(session) {
  const { body, actions, confirmBtn } = getTrainingSignupModalEls();
  if (!body) return;
  const full = isTrainingSessionFull(session);
  body.innerHTML = `
    <p class="training-signup-modal-copy">Confirm that you want to sign up for this training.</p>
    ${buildTrainingSessionSummaryHtml(session)}
    ${full ? '<div class="training-signup-modal-error">This training is full. Please choose another session.</div>' : ''}
  `;
  bindTrainingNotesClamps(body);
  if (actions) actions.style.display = '';
  if (confirmBtn) confirmBtn.disabled = full;
}

async function submitTrainingSignupForSession(sessionId, el) {
  const session = trainingSessions.find((s) => s.id === sessionId);
  if (!session) {
    showTrainingSignupModalError('Could not find the selected session. Please try again.');
    return false;
  }

  if (isTrainingSessionFull(session)) {
    showTrainingSignupModalError('Sorry, that session is already full. Please pick another option.');
    renderPublicTables(el);
    return false;
  }

  const { confirmBtn } = getTrainingSignupModalEls();
  if (confirmBtn) confirmBtn.disabled = true;

  try {
    const employeeRecord = await waitForCurrentTrainingEmployeeRecord();
    const resolvedEmployee = mergeTrainingEmployeeSources(
      employeeRecord,
      findRosterEmployee(employeeRecord.firstName, employeeRecord.lastName, employeeRecord.email || employeeRecord.employeeId || employeeRecord.username)
    );
    const employeeId = getTrainingEmployeePrimaryKey(resolvedEmployee);
    const firstName = resolvedEmployee.firstName || '';
    const lastName = resolvedEmployee.lastName || '';
    const homePool = resolvedEmployee.homePool || '';
    const phone = resolvedEmployee.phone || '';
    const email = normalizeTrainingIdentityKey(resolvedEmployee.email || (employeeId.includes('@') ? employeeId : ''));

    if (!employeeId) {
      showTrainingSignupModalError('PoolPro could not identify your employee profile. Please log out and sign in again.');
      return false;
    }

    const employeeKeys = getTrainingEmployeeKeys(resolvedEmployee);
    employeeKeys.add(employeeId);
    // One signup per training type at a time: a training that has already ended doesn't count,
    // so the same type can be taken again once the earlier session is over.
    const isSignedUpFor = (sessionList) => sessionList
      .filter(s => s && s.trainingType === session.trainingType)
      .filter(s => s.id === sessionId || !hasTrainingSessionEnded(s))
      .some(s => Array.isArray(s.attendees) && s.attendees.some((att) => attendeeMatchesKeys(att, employeeKeys)));

    if (isSignedUpFor(trainingSessions)) {
      showTrainingSignupModalError('You are already signed up for an upcoming session of this training type.');
      return false;
    }

    const attendee = {
      id: 'att_' + Math.random().toString(36).slice(2, 9),
      employeeId,
      email,
      username: resolvedEmployee.username || '',
      name: firstName,
      firstName,
      lastName,
      homePool,
      phone,
      signupTimestamp: new Date().toISOString()
    };

    if (typeof window.updateTrainingScheduleInFirestore === 'function') {
      // Sign up against the latest schedule so nobody else's signup is overwritten and the
      // capacity / one-per-type checks use current numbers.
      let outcome;
      try {
        outcome = await window.updateTrainingScheduleInFirestore((latest) => {
          const target = latest.find((s) => s && s.id === sessionId);
          if (!target) return { ok: false, error: 'This training is no longer on the schedule.' };
          if (isTrainingSessionFull(target)) return { ok: false, error: 'Sorry, that session is already full. Please pick another option.' };
          if (isSignedUpFor(latest)) return { ok: false, error: 'You are already signed up for an upcoming session of this training type.' };
          if (!Array.isArray(target.attendees)) target.attendees = [];
          target.attendees.push(attendee);
          return { ok: true };
        });
      } catch (err) {
        console.error('Training signup failed:', err);
        showTrainingSignupModalError('Your signup could not be saved. Check your connection and try again.');
        return false;
      }
      applyLatestTrainingSessions(outcome.sessions);
      if (!outcome.ok) {
        showTrainingSignupModalError(outcome.error || 'Your signup could not be saved.');
        renderPublicTables(el);
        renderMyTrainings(el);
        return false;
      }
    } else {
      if (!Array.isArray(session.attendees)) {
        session.attendees = [];
      }
      session.attendees.push(attendee);
      saveSessions();
    }

    if (window.addTrainingSignupToSchedule) {
      window.addTrainingSignupToSchedule({
        sessionId,
        firstName,
        lastName,
        homePool,
        email,
        employeeId,
        username: resolvedEmployee.username || '',
        phone
      });
    }

    renderPublicTables(el);
    renderMyTrainings(el);
    showTrainingSignupSuccess(trainingSessions.find((s) => s.id === sessionId) || session);
    return true;
  } finally {
    if (confirmBtn) confirmBtn.disabled = false;
  }
}

// A quick second tap on a table row used to land on "Sign Up" while the modal was still fading
// in (invisible), signing people up without them ever seeing it. "Sign Up" now stays disabled
// until the modal has fully appeared, and only counts a press that starts on the button itself.
const TRAINING_SIGNUP_CONFIRM_DELAY_MS = 700;
let trainingSignupModalOpenedAt = 0;
let trainingSignupConfirmArmed = false;
let trainingSignupConfirmTimer = null;

function openTrainingSignupModal(sessionId, el) {
  const session = trainingSessions.find((s) => s.id === sessionId);
  const { modal, confirmBtn } = getTrainingSignupModalEls();
  if (!session || !modal) return;
  if (modal.classList.contains('visible') && pendingTrainingSignupSessionId) return;
  pendingTrainingSignupSessionId = sessionId;
  trainingSignupModalOpenedAt = Date.now();
  trainingSignupConfirmArmed = false;
  renderTrainingSignupConfirmation(session);
  const full = isTrainingSessionFull(session);
  if (confirmBtn) confirmBtn.disabled = true;
  clearTimeout(trainingSignupConfirmTimer);
  trainingSignupConfirmTimer = setTimeout(() => {
    if (confirmBtn && pendingTrainingSignupSessionId === sessionId) confirmBtn.disabled = full;
  }, TRAINING_SIGNUP_CONFIRM_DELAY_MS);
  openTrainingModal(modal);
}

function isTrainingSignupConfirmAllowed(event) {
  const { modal } = getTrainingSignupModalEls();
  if (!modal || !modal.classList.contains('visible')) return false;
  if (Date.now() - trainingSignupModalOpenedAt < TRAINING_SIGNUP_CONFIRM_DELAY_MS) return false;
  // Keyboard activation (Enter/Space) has no pointer press
  if (event && event.detail === 0) return true;
  return trainingSignupConfirmArmed;
}

function setupSignup(el) {
  refreshSignupMarketFromEmployee(el);
  window.addEventListener('poolpro:employees-loaded', () => refreshSignupMarketFromEmployee(el));
  window.addEventListener('poolpro:pools-ready', () => refreshSignupMarketFromEmployee(el));
  [el.guardEmployeeIdInput, el.guardNameInput, el.guardPoolInput, el.trainingMonthSelect, el.trainingSessionSelect]
    .filter(Boolean)
    .forEach((field) => {
      field.required = false;
      field.removeAttribute('required');
    });

  const { modal, confirmBtn, closeBtn } = getTrainingSignupModalEls();
  confirmBtn?.addEventListener('pointerdown', () => {
    trainingSignupConfirmArmed = Date.now() - trainingSignupModalOpenedAt >= TRAINING_SIGNUP_CONFIRM_DELAY_MS;
  });
  confirmBtn?.addEventListener('click', async (event) => {
    if (!pendingTrainingSignupSessionId) return;
    const allowed = isTrainingSignupConfirmAllowed(event);
    trainingSignupConfirmArmed = false;
    if (!allowed) return;
    await submitTrainingSignupForSession(pendingTrainingSignupSessionId, el);
  });
  initMyTrainings(el);
  closeBtn?.addEventListener('click', closeTrainingSignupModal);
  modal?.addEventListener('click', (event) => {
    if (event.target === modal) closeTrainingSignupModal();
  });
}

// ---------- My Trainings: the signed-in employee's own signups ----------

const TRAINING_CALENDAR_ICON = '<svg class="training-calendar-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><rect x="3.5" y="5" width="17" height="15.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3.5 10h17M8 3v4M16 3v4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M12 13v5M9.5 15.5h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

function getTrainingEmployeeKeys(employee) {
  return new Set([employee?.email, employee?.employeeId, employee?.id, employee?.username]
    .map(normalizeTrainingIdentityKey)
    .filter(Boolean));
}

function attendeeMatchesKeys(attendee, keys) {
  if (!attendee || !keys || !keys.size) return false;
  return [attendee.employeeId, attendee.email, attendee.username]
    .map(normalizeTrainingIdentityKey)
    .some((key) => key && keys.has(key));
}

// Use the schedule returned by a transaction as the page's copy.
function applyLatestTrainingSessions(sessions) {
  if (!Array.isArray(sessions)) return;
  trainingSessions = sessions.map(normalizeSession);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(trainingSessions)); } catch (_) {}
}

// In-Services can be dropped freely; everything else (Makeup In-Services included) needs a supervisor.
function isFreelyEditableTraining(session) {
  const type = String(session?.trainingType || '');
  return /in-service/i.test(type) && !/makeup/i.test(type);
}

function sortTrainingSessionsByDate(sessions) {
  return [...sessions].sort((a, b) => {
    const aDate = a.startDate || a.date || '';
    const bDate = b.startDate || b.date || '';
    if (aDate !== bDate) return aDate.localeCompare(bDate);
    return (a.startTime || '').localeCompare(b.startTime || '');
  });
}

function getMyTrainingSessions(keys = getTrainingEmployeeKeys(getCurrentTrainingEmployeeRecord())) {
  if (!keys.size) return [];
  return sortTrainingSessionsByDate(trainingSessions.filter((session) =>
    Array.isArray(session.attendees) && session.attendees.some((attendee) => attendeeMatchesKeys(attendee, keys))));
}

let myTrainingsEl = null;
let myTrainingsOverlayRow = null;

function initMyTrainings(el) {
  myTrainingsEl = el;
  renderMyTrainings(el);
  window.addEventListener('poolpro:employees-loaded', () => renderMyTrainings(el));
  // Tapping anywhere else hides the row buttons (touch screens have no hover)
  document.addEventListener('click', (event) => {
    if (!event.target.closest?.('.my-trainings-table-shell')) hideMyTrainingsOverlay();
  });
}

function setMyTrainingsStatus(message, isError = false) {
  const status = document.getElementById('myTrainingsStatus');
  if (!status) return;
  status.textContent = message || '';
  status.classList.toggle('is-error', !!isError);
  status.hidden = !message;
}

function renderMyTrainings(el = myTrainingsEl) {
  const container = el?.myTrainingsContainer;
  if (!container) return;
  const keys = getTrainingEmployeeKeys(getCurrentTrainingEmployeeRecord());
  const sessions = getMyTrainingSessions(keys);
  myTrainingsOverlayRow = null;
  container.innerHTML = '';

  if (!sessions.length) {
    container.innerHTML = '<p class="my-trainings-empty">You have not signed up for any trainings yet.</p>';
    return;
  }

  const shell = document.createElement('div');
  shell.className = 'my-trainings-table-shell';
  const table = document.createElement('table');
  table.className = 'sanitation-table training-schedule-table training-schedule-table--public my-trainings-table';
  table.innerHTML = '<thead><tr><th>Training Type</th><th>Date &amp; Time</th><th>Location</th><th>Notes</th><th>Spots Filled</th></tr></thead>';
  const tbody = document.createElement('tbody');

  sessions.forEach((session) => {
    const mine = (session.attendees || []).find((attendee) => attendeeMatchesKeys(attendee, keys)) || {};
    const row = document.createElement('tr');
    row.className = 'my-trainings-row';
    row.tabIndex = 0;
    row.dataset.sessionId = session.id;
    if (session.trainingType === 'Makeup In-Service') row.classList.add('training-row-makeup');

    const typeCell = document.createElement('td');
    typeCell.textContent = session.trainingType || '';
    if (mine.changeRequest?.requestedAt) {
      const tag = document.createElement('span');
      tag.className = 'training-change-request-badge';
      tag.textContent = 'Change requested';
      tag.title = mine.changeRequest.message || '';
      typeCell.appendChild(document.createElement('br'));
      typeCell.appendChild(tag);
    }
    const dateCell = document.createElement('td');
    dateCell.innerHTML = getTrainingSessionDateTimeMarkup(session);
    const locCell = document.createElement('td');
    locCell.innerHTML = [session.pool, session.address].filter(Boolean).map(escapeTrainingHtml).join('<br>');
    const notesCell = document.createElement('td');
    notesCell.className = 'notes-cell';
    notesCell.innerHTML = trainingNotesToHtml(session.notes || '');
    const spotsCell = document.createElement('td');
    spotsCell.textContent = getTrainingSpotsFilledText(session);
    row.append(typeCell, dateCell, locCell, notesCell, spotsCell);

    row.addEventListener('mouseenter', () => showMyTrainingsOverlay(row, session));
    row.addEventListener('focus', () => showMyTrainingsOverlay(row, session));
    row.addEventListener('click', () => showMyTrainingsOverlay(row, session));
    tbody.appendChild(row);
  });

  table.appendChild(tbody);
  shell.appendChild(table);

  const overlay = document.createElement('div');
  overlay.className = 'my-trainings-row-overlay';
  overlay.hidden = true;
  overlay.innerHTML = `
    <div class="my-trainings-row-actions">
      <button type="button" class="submit-btn my-trainings-change-btn" data-my-training-change></button>
      <button type="button" class="submit-btn training-add-calendar-btn" data-add-calendar>${TRAINING_CALENDAR_ICON}<span>Add to Calendar</span></button>
    </div>
  `;
  shell.appendChild(overlay);
  shell.addEventListener('mouseleave', (event) => {
    if (!shell.contains(event.relatedTarget)) hideMyTrainingsOverlay();
  });
  container.appendChild(shell);
}

function showMyTrainingsOverlay(row, session) {
  const shell = row.closest('.my-trainings-table-shell');
  const overlay = shell?.querySelector('.my-trainings-row-overlay');
  if (!shell || !overlay) return;
  myTrainingsOverlayRow = row;
  const shellRect = shell.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  overlay.style.top = `${rowRect.top - shellRect.top}px`;
  overlay.style.height = `${rowRect.height}px`;
  overlay.style.left = `${Math.max(0, rowRect.left - shellRect.left)}px`;
  overlay.style.width = `${Math.min(rowRect.width, shellRect.width)}px`;

  const changeBtn = overlay.querySelector('[data-my-training-change]');
  const calendarBtn = overlay.querySelector('[data-add-calendar]');
  const editable = isFreelyEditableTraining(session);
  changeBtn.textContent = editable ? 'Delete Signup' : 'Request to Change Signup';
  changeBtn.classList.toggle('danger-button', editable);
  changeBtn.onclick = (event) => {
    event.stopPropagation();
    hideMyTrainingsOverlay();
    if (editable) deleteMyTrainingSignup(session.id, myTrainingsEl);
    else requestMyTrainingChange(session.id, myTrainingsEl);
  };
  calendarBtn.onclick = (event) => {
    event.stopPropagation();
    openTrainingCalendarChooser(session);
  };
  overlay.hidden = false;
}

function hideMyTrainingsOverlay() {
  myTrainingsOverlayRow = null;
  document.querySelectorAll('.my-trainings-row-overlay').forEach((overlay) => { overlay.hidden = true; });
}

async function runMyTrainingUpdate(sessionId, keys, change) {
  if (typeof window.updateTrainingScheduleInFirestore !== 'function') {
    const session = trainingSessions.find((s) => s.id === sessionId);
    const result = session ? change(session) : { ok: false, error: 'This training is no longer on the schedule.' };
    if (result.ok) saveSessions();
    return result;
  }
  const outcome = await window.updateTrainingScheduleInFirestore((latest) => {
    const target = latest.find((s) => s && s.id === sessionId);
    if (!target || !Array.isArray(target.attendees)) return { ok: false, error: 'This training is no longer on the schedule.' };
    if (!target.attendees.some((attendee) => attendeeMatchesKeys(attendee, keys))) {
      return { ok: false, error: 'You are no longer signed up for this training.' };
    }
    return change(target);
  });
  applyLatestTrainingSessions(outcome.sessions);
  return outcome;
}

async function deleteMyTrainingSignup(sessionId, el) {
  const session = trainingSessions.find((s) => s.id === sessionId);
  if (!session) return;
  const keys = getTrainingEmployeeKeys(getCurrentTrainingEmployeeRecord());
  const when = getTrainingSessionDateTimeText(session).split('\n')[0];
  const confirmed = await confirmPoolProAction({
    title: 'Delete Signup',
    message: `Delete your signup for ${session.trainingType || 'this training'} (${when})? You can then sign up for a different ${session.trainingType || 'training'} session.`,
    confirmText: 'Delete Signup',
  });
  if (!confirmed) return;

  let outcome;
  try {
    outcome = await runMyTrainingUpdate(sessionId, keys, (target) => {
      target.attendees = target.attendees.filter((attendee) => !attendeeMatchesKeys(attendee, keys));
      return { ok: true };
    });
  } catch (err) {
    console.error('Could not delete training signup:', err);
    setMyTrainingsStatus('Your signup could not be deleted. Check your connection and try again.', true);
    return;
  }
  renderMyTrainings(el);
  renderPublicTables(el);
  if (!outcome.ok) {
    setMyTrainingsStatus(outcome.error || 'Your signup could not be deleted.', true);
    return;
  }
  setMyTrainingsStatus(`Your ${session.trainingType || 'training'} signup was deleted. Choose another session below.`);
  showTrainingOptionsLike(session, el);
}

// After dropping an In-Service, open the Scheduled Trainings list on that training type and area.
function showTrainingOptionsLike(session, el) {
  const typeSelect = el?.publicTypeFilter;
  const citySelect = el?.publicCityFilter;
  if (typeSelect && [...typeSelect.options].some((o) => o.value === session.trainingType)) {
    typeSelect.value = session.trainingType;
    activePublicTypeFilter = session.trainingType;
  }
  const market = getSessionMarket(session);
  if (citySelect && market) {
    const match = [...citySelect.options].find((o) => o.value === market || o.value === `${market} Area`);
    if (match) {
      citySelect.value = match.value;
      activePublicCityFilter = match.value;
    }
  }
  renderPublicTables(el);
  (document.getElementById('publicTrainingFilterBar')?.closest('.training-card'))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function requestMyTrainingChange(sessionId, el) {
  const session = trainingSessions.find((s) => s.id === sessionId);
  if (!session) return;
  const keys = getTrainingEmployeeKeys(getCurrentTrainingEmployeeRecord());
  const ask = typeof window.showPoolProPrompt === 'function'
    ? window.showPoolProPrompt({
      title: 'Request to Change Signup',
      message: `Supervisor approval is required to change your ${session.trainingType || 'training'} signup. Describe the change you need.`,
      confirmText: 'Send Request',
      placeholder: 'e.g. I need to switch to a different date',
    })
    : Promise.resolve(window.prompt('Describe the change you need:'));
  const message = await ask;
  if (message === null || message === undefined) return;
  const trimmed = String(message).trim();
  if (!trimmed) {
    setMyTrainingsStatus('Please describe the change you need, then send the request again.', true);
    return;
  }

  let outcome;
  try {
    outcome = await runMyTrainingUpdate(sessionId, keys, (target) => {
      target.attendees.forEach((attendee) => {
        if (attendeeMatchesKeys(attendee, keys)) {
          attendee.changeRequest = { message: trimmed.slice(0, 500), requestedAt: new Date().toISOString() };
        }
      });
      return { ok: true };
    });
  } catch (err) {
    console.error('Could not send training change request:', err);
    setMyTrainingsStatus('Your request could not be sent. Check your connection and try again.', true);
    return;
  }
  renderMyTrainings(el);
  if (!outcome.ok) {
    setMyTrainingsStatus(outcome.error || 'Your request could not be sent.', true);
    return;
  }
  setMyTrainingsStatus('Request sent. A supervisor will review it on the training roster.');
}

// ---------- Add to Calendar ----------

function parseTrainingClock(value) {
  const match = String(value || '').trim().match(/^(\d{1,2})(?::(\d{2}))?\s*([AaPp])\.?\s*[Mm]?\.?$/);
  if (!match) return null;
  let hours = Number(match[1]) % 12;
  if (/p/i.test(match[3])) hours += 12;
  return { hours, minutes: Number(match[2] || 0) };
}

function trainingNotesToPlainText(value) {
  const holder = document.createElement('div');
  holder.innerHTML = trainingNotesToHtml(value || '');
  holder.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  holder.querySelectorAll('li, p, div').forEach((block) => block.append('\n'));
  return (holder.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
}

// One calendar event per training day.
// True once the last day of a training is over (a training with no date never counts as ended)
function hasTrainingSessionEnded(session, now = new Date()) {
  const events = getTrainingCalendarEvents(session).filter(Boolean);
  if (!events.length) return false;
  const lastEnd = events.reduce((latest, event) => (event.end > latest ? event.end : latest), events[0].end);
  return lastEnd instanceof Date && !Number.isNaN(lastEnd.getTime()) && lastEnd <= now;
}

function getTrainingCalendarEvents(session) {
  const title = session.trainingType || 'PoolPro Training';
  const location = [session.pool, session.address].filter(Boolean).join(', ');
  const notes = trainingNotesToPlainText(session.notes);
  const description = [notes, 'Arrive 5 minutes early. You will not receive email reminders for this event.']
    .filter(Boolean).join('\n\n');

  let days;
  if (session.multiDay && session.dayTimes && Object.keys(session.dayTimes).length) {
    days = Object.keys(session.dayTimes)
      .map(Number)
      .filter((n) => n > 0)
      .sort((a, b) => a - b)
      .map((dayNum) => ({
        label: `Day ${dayNum}`,
        date: getDayDate(session.startDate || session.date, dayNum),
        start: session.dayTimes[dayNum]?.startTime,
        end: session.dayTimes[dayNum]?.endTime,
      }));
  } else {
    days = [{ label: '', date: session.date, start: session.startTime, end: session.endTime }];
  }

  return days.map((day) => {
    const base = parseTrainingDateOnly(day.date);
    if (!base) return null;
    const startClock = parseTrainingClock(day.start);
    const endClock = parseTrainingClock(day.end);
    if (!startClock) {
      const next = new Date(base);
      next.setDate(next.getDate() + 1);
      return { title: day.label && days.length > 1 ? `${title} (${day.label})` : title, label: day.label, location, description, allDay: true, start: base, end: next };
    }
    const start = new Date(base.getFullYear(), base.getMonth(), base.getDate(), startClock.hours, startClock.minutes);
    let end = endClock
      ? new Date(base.getFullYear(), base.getMonth(), base.getDate(), endClock.hours, endClock.minutes)
      : new Date(start.getTime() + 60 * 60 * 1000);
    if (end <= start) end = new Date(end.getTime() + 24 * 60 * 60 * 1000);
    return { title: day.label && days.length > 1 ? `${title} (${day.label})` : title, label: day.label, location, description, allDay: false, start, end };
  }).filter(Boolean);
}

const pad2 = (n) => String(n).padStart(2, '0');
const calDate = (d) => `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
const calLocal = (d) => `${calDate(d)}T${pad2(d.getHours())}${pad2(d.getMinutes())}00`;
function calIsoWithOffset(d) {
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:00${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

function escapeIcsText(value) {
  return String(value || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

function foldIcsLine(line) {
  if (line.length <= 73) return line;
  const parts = [];
  for (let i = 0; i < line.length; i += 73) parts.push((i ? ' ' : '') + line.slice(i, i + 73));
  return parts.join('\r\n');
}

function buildTrainingIcs(events) {
  const now = new Date();
  const stamp = `${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}T${pad2(now.getUTCHours())}${pad2(now.getUTCMinutes())}${pad2(now.getUTCSeconds())}Z`;
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//PoolPro//Training Signup//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  events.forEach((event, idx) => {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${calLocal(event.start)}-${idx}-${Math.random().toString(36).slice(2, 10)}@poolpro`,
      `DTSTAMP:${stamp}`,
      event.allDay ? `DTSTART;VALUE=DATE:${calDate(event.start)}` : `DTSTART:${calLocal(event.start)}`,
      event.allDay ? `DTEND;VALUE=DATE:${calDate(event.end)}` : `DTEND:${calLocal(event.end)}`,
      `SUMMARY:${escapeIcsText(event.title)}`,
      `LOCATION:${escapeIcsText(event.location)}`,
      `DESCRIPTION:${escapeIcsText(event.description)}`,
      'BEGIN:VALARM',
      'TRIGGER:-PT1H',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escapeIcsText(event.title)}`,
      'END:VALARM',
      'END:VEVENT'
    );
  });
  lines.push('END:VCALENDAR');
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}

function downloadTrainingIcs(session, events) {
  const ics = buildTrainingIcs(events);
  const isAppleTouch = /iP(hone|ad|od)/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isAppleTouch) {
    // iPhone/iPad open a calendar file straight into the "Add to Calendar" sheet
    window.location.href = `data:text/calendar;charset=utf-8,${encodeURIComponent(ics)}`;
    return;
  }
  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const slug = String(session.trainingType || 'training').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  link.href = url;
  link.download = `${slug || 'training'}-${session.startDate || session.date || 'event'}.ics`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function getTrainingCalendarLinks(event) {
  const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (_) { return ''; } })();
  const google = new URL('https://calendar.google.com/calendar/render');
  google.searchParams.set('action', 'TEMPLATE');
  google.searchParams.set('text', event.title);
  google.searchParams.set('dates', event.allDay ? `${calDate(event.start)}/${calDate(event.end)}` : `${calLocal(event.start)}/${calLocal(event.end)}`);
  google.searchParams.set('details', event.description);
  google.searchParams.set('location', event.location);
  if (tz && !event.allDay) google.searchParams.set('ctz', tz);

  const outlook = (host) => {
    const url = new URL(`https://${host}/calendar/0/deeplink/compose`);
    url.searchParams.set('path', '/calendar/action/compose');
    url.searchParams.set('rru', 'addevent');
    url.searchParams.set('subject', event.title);
    url.searchParams.set('startdt', event.allDay ? `${event.start.getFullYear()}-${pad2(event.start.getMonth() + 1)}-${pad2(event.start.getDate())}` : calIsoWithOffset(event.start));
    url.searchParams.set('enddt', event.allDay ? `${event.end.getFullYear()}-${pad2(event.end.getMonth() + 1)}-${pad2(event.end.getDate())}` : calIsoWithOffset(event.end));
    url.searchParams.set('allday', event.allDay ? 'true' : 'false');
    url.searchParams.set('body', event.description);
    url.searchParams.set('location', event.location);
    return url.toString();
  };

  const yahoo = new URL('https://calendar.yahoo.com/');
  yahoo.searchParams.set('v', '60');
  yahoo.searchParams.set('title', event.title);
  if (event.allDay) {
    yahoo.searchParams.set('st', calDate(event.start));
    yahoo.searchParams.set('dur', 'allday');
  } else {
    yahoo.searchParams.set('st', calLocal(event.start));
    yahoo.searchParams.set('et', calLocal(event.end));
  }
  yahoo.searchParams.set('desc', event.description);
  yahoo.searchParams.set('in_loc', event.location);

  return {
    google: google.toString(),
    outlook: outlook('outlook.live.com'),
    office: outlook('outlook.office.com'),
    yahoo: yahoo.toString(),
  };
}

function getTrainingCalendarModal() {
  let modal = document.getElementById('trainingCalendarModal');
  if (modal) return modal;
  modal = document.createElement('div');
  modal.id = 'trainingCalendarModal';
  modal.className = 'modal training-signup-confirm-modal training-calendar-modal';
  modal.style.display = 'none';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'trainingCalendarModalTitle');
  modal.innerHTML = `
    <div class="modal-content training-signup-confirm-card">
      <div class="modal-header">
        <h2 id="trainingCalendarModalTitle">Add to Calendar</h2>
        <button type="button" class="attendance-close-btn" data-calendar-close aria-label="Close">&times;</button>
      </div>
      <div class="training-signup-confirm-body training-calendar-body"></div>
    </div>
  `;
  modal.addEventListener('click', (event) => {
    if (event.target === modal || event.target.closest('[data-calendar-close]')) closeTrainingAnimatedModal(modal);
  });
  document.body.appendChild(modal);
  return modal;
}

function openTrainingCalendarChooser(session) {
  const events = getTrainingCalendarEvents(session);
  if (!events.length) {
    setMyTrainingsStatus('This training does not have a date yet, so it cannot be added to a calendar.', true);
    return;
  }
  const modal = getTrainingCalendarModal();
  const body = modal.querySelector('.training-calendar-body');
  const links = events.map(getTrainingCalendarLinks);
  const multi = events.length > 1;
  // Each choice either downloads a calendar file (Apple, other apps) or opens the calendar's website
  const options = [
    { key: 'apple', name: 'Apple Calendar (iPhone, iPad, Mac)', ics: true },
    { key: 'google', name: 'Google Calendar (Android, Gmail)' },
    { key: 'outlook', name: 'Outlook.com (Outlook, Hotmail, Live)' },
    { key: 'office', name: 'Microsoft 365 (work or school Outlook)' },
    { key: 'yahoo', name: 'Yahoo Calendar' },
    { key: 'other', name: 'Other calendar app (.ics file)', ics: true },
  ];
  body.innerHTML = `
    <p class="training-signup-modal-copy">Choose your calendar app. You will be able to review the event before it is saved.${multi ? ' Each training day is added as its own event.' : ''}</p>
    <label class="training-calendar-select-label" for="trainingCalendarSelect">Calendar</label>
    <select id="trainingCalendarSelect" class="training-filter-select training-calendar-select">
      ${options.map((o) => `<option value="${o.key}">${escapeTrainingHtml(o.name)}</option>`).join('')}
    </select>
    <div class="training-calendar-buttons" id="trainingCalendarButtons"></div>
  `;
  const select = body.querySelector('#trainingCalendarSelect');
  const buttonsHost = body.querySelector('#trainingCalendarButtons');
  const renderButtons = () => {
    const option = options.find((o) => o.key === select.value) || options[0];
    if (option.ics) {
      buttonsHost.innerHTML = `<button type="button" class="submit-btn training-calendar-option" data-calendar-ics>${option.key === 'other' ? 'Download' : 'Add to Calendar'}</button>`;
    } else {
      buttonsHost.innerHTML = links.map((l, i) => `<a class="submit-btn training-calendar-option" href="${escapeTrainingHtml(l[option.key])}" target="_blank" rel="noopener">${multi ? `Add ${escapeTrainingHtml(events[i].label || `Day ${i + 1}`)}` : 'Add to Calendar'}</a>`).join('');
    }
    buttonsHost.querySelector('[data-calendar-ics]')?.addEventListener('click', () => downloadTrainingIcs(session, events));
  };
  select.addEventListener('change', renderButtons);
  renderButtons();
  openTrainingModal(modal);
}

// ---------- Lifeguard / Supervisor view switching ----------

function updateTrainingMenuForView(view) {
  const menuL = document.getElementById('menuLifeguardSignup');
  const menuS = document.getElementById('menuSupervisorLogin');

  if (!menuL || !menuS) return;

  if (view === 'lifeguard') {
    menuL.classList.add('hidden');
    menuS.classList.remove('hidden');
  } else if (view === 'supervisor') {
    menuL.classList.remove('hidden');
    menuS.classList.add('hidden');
  }
}


function showLifeguardView() {
  const guardCards = document.querySelectorAll('.training-card:not(#trainingAdminPanel .training-card)');
  const adminPanel = document.getElementById('trainingAdminPanel');
  const title = document.getElementById('mainPageTitle');

  guardCards.forEach((guardCard) => {
    guardCard.classList.remove('hidden');
    guardCard.style.display = 'block';
  });

  if (adminPanel) {
    adminPanel.classList.add('hidden');
    adminPanel.style.display = 'none';
  }

  if (title) title.textContent = 'Training Signup';

  // Leaving the Trainings view: drop its marker so a refresh stays on Training Signup
  if (window.location.hash === TRAININGS_VIEW_HASH) {
    try { history.replaceState(null, '', window.location.pathname + window.location.search); } catch (_) {}
  }

  updateTrainingMenuForView('lifeguard');
}

function showSupervisorView() {
  const guardCards = document.querySelectorAll('.training-card:not(#trainingAdminPanel .training-card)');
  const adminPanel = document.getElementById('trainingAdminPanel');
  const title = document.getElementById('mainPageTitle');

  guardCards.forEach((guardCard) => {
    guardCard.classList.add('hidden');
    guardCard.style.display = 'none';
  });

  if (adminPanel) {
    adminPanel.classList.remove('hidden');
    adminPanel.style.display = 'block';
  }

  // Always start Trainings at the very top of the page.
  try { if ('scrollRestoration' in history) history.scrollRestoration = 'manual'; } catch (_) {}
  window.scrollTo({ top: 0, left: 0, behavior: 'auto' });

  if (title) title.textContent = 'Trainings';

  // Mark the URL so refreshing the page reopens Trainings instead of Training Signup
  if (window.location.hash !== TRAININGS_VIEW_HASH) {
    try { history.replaceState(null, '', window.location.pathname + window.location.search + TRAININGS_VIEW_HASH); } catch (_) {}
  }

  updateTrainingMenuForView('supervisor');
}

window.showLifeguardView = showLifeguardView;
window.showSupervisorView = showSupervisorView;

// ---------- Supervisor login handlers ----------

function setupLogin(el) {
  const modal = el.loginModal;
  const openBtn = el.openLoginBtn; // optional
  const closeBtn = el.closeLoginBtn;
  const form = el.loginForm;
  const messageEl = el.loginMessage;
  const panel = el.trainingAdminPanel;

  if (!modal || !form || !panel) return;

  function setLoggedIn(loggedIn) {
    try {
      localStorage.setItem(LOGIN_KEY, loggedIn ? 'true' : 'false');
    } catch (err) {
      console.error('Unable to persist supervisor login flag:', err);
    }

    panel.style.display = loggedIn ? 'block' : 'none';

    if (loggedIn) {
      if (typeof showSupervisorView === 'function') showSupervisorView();
    } else {
      if (typeof showLifeguardView === 'function') showLifeguardView();
    }

    // Refresh dropdown visibility now that login state changed
    if (typeof window.setupDropdownVisibility === 'function') {
      window.setupDropdownVisibility();
    }

    if (openBtn) {
      openBtn.textContent = loggedIn ? 'Supervisor Panel' : 'Supervisor Login';
    }

    if (messageEl) {
      messageEl.textContent = '';
      messageEl.classList.remove('success', 'error');
    }
  }

  function openModal() {
    openTrainingModal(modal);
    if (messageEl) {
      messageEl.textContent = '';
      messageEl.classList.remove('success', 'error');
    }
  }

  function closeModal() {
    closeTrainingAnimatedModal(modal);
  }

  setLoggedIn(hasFreshSupervisorSession());

  if (openBtn) {
    openBtn.addEventListener('click', () => {
      if (hasFreshSupervisorSession()) {
        if (typeof showSupervisorView === 'function') {
          showSupervisorView();
        } else {
          window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
        }
      } else {
        openModal();
      }
    });
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      closeModal();
    });
  }

  modal.addEventListener('click', (evt) => {
    if (evt.target === modal) {
      closeModal();
    }
  });

  document.addEventListener('keydown', (evt) => {
    if (evt.key === 'Escape' && modal.style.display === 'flex') {
      closeModal();
    }
  });

  form.addEventListener('submit', async (evt) => {
    evt.preventDefault();
    const email =
      document.getElementById('trainingUsername')?.value.trim() || '';
    const password =
      document.getElementById('trainingPassword')?.value.trim() || '';

    if (!messageEl) return;
    messageEl.textContent = '';
    messageEl.classList.remove('success', 'error');

    if (!email || !password) {
      messageEl.textContent = 'Please enter your email and password.';
      messageEl.classList.add('error');
      return;
    }

    try {
      if (window.supervisorSignIn) {
        await window.supervisorSignIn(email, password);
      } else {
        throw new Error('Auth service not ready. Please refresh and try again.');
      }
      setLoggedIn(true);
      closeModal();
    } catch (err) {
      const msg = err.code === 'auth/invalid-credential' || err.code === 'auth/wrong-password' || err.code === 'auth/user-not-found'
        ? 'Invalid email or password.'
        : (err.message || 'Login failed.');
      messageEl.textContent = msg;
      messageEl.classList.add('error');
    }
  });
}

// ---------- Styled attendance spreadsheet (matches attendance_template.xlsx) ----------
// Requires xlsx-js-style (loaded in training.html), which supports cell styles.

const ATTENDANCE_XLSX_STYLE = {
  font: 'Cambria',
  red: 'FF760000',      // stripes, title, thick borders
  dark: 'FF404040',     // label / header fill
  mid: 'FF808080',      // middle stripe
  light: 'FFF2F2F2',    // value fill, odd data rows, header text
  band: 'FFD9D9D9',     // even data rows
  white: 'FFFFFFFF',
  black: 'FF000000',
};

// Phone numbers everywhere read (XXX) XXX-XXXX; anything that isn't a US number is left as typed.
function formatTrainingPhone(raw) {
  const text = String(raw ?? '').trim();
  const digits = text.replace(/\D/g, '');
  if (digits.length === 10) return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  if (digits.length === 11 && digits[0] === '1') return `(${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`;
  return text;
}

// One section = one training session: label rows, a header row, then attendee rows.
function buildAttendanceSection(session) {
  const rows = [];
  if (Array.isArray(session.attendees) && session.attendees.length) {
    session.attendees.forEach((a, idx) => {
      const r = resolveRosterAttendee(a);
      rows.push([idx + 1, a.attended ? 'Yes' : 'No', r.legalFirstName || '', r.firstName || r.name || '', r.lastName || '', getTrainingHomePoolLabel(r), formatTrainingPhone(r.phone)]);
    });
  }
  return {
    trainingType: session.trainingType || '',
    dateTime: getTrainingSessionDateTimeText(session).replace(/\n/g, ' / '),
    location: getTrainingSessionLocationText(session).replace(/\n/g, ', '),
    rows,
  };
}

// Builds one worksheet: top stripes + title once, every section styled identically, bottom stripes once.
function buildStyledAttendanceSheet(XLSX, sections) {
  const C = ATTENDANCE_XLSX_STYLE;
  const ws = {};
  const rowHeights = [];
  const merges = [];
  const NCOLS = 7; // A–G
  let r = 0;

  const thick = { style: 'thick', color: { rgb: C.red } };
  const font = (opts = {}) => ({ name: C.font, sz: 12, color: { rgb: C.black }, ...opts });
  const TABLE_SZ = 11; // column header row and attendee rows (attendance_template.xlsx)
  const fill = (rgb) => ({ patternType: 'solid', fgColor: { rgb } });
  const put = (row, col, value, style) => {
    const cell = { s: style };
    if (value === null || value === undefined || value === '') {
      // Empty text (not a stub) so the library still writes the cell's fill and borders
      cell.t = 's'; cell.v = '';
    } else if (typeof value === 'number') {
      cell.t = 'n'; cell.v = value;
    } else {
      cell.t = 's'; cell.v = String(value);
    }
    ws[XLSX.utils.encode_cell({ r: row, c: col })] = cell;
  };
  const setHeight = (row, hpt) => { rowHeights[row] = { hpt }; };

  const stripe = (rgb) => {
    for (let c = 0; c < NCOLS; c++) {
      put(r, c, null, { font: { name: C.font, sz: 2, color: { rgb } }, fill: fill(rgb) });
    }
    setHeight(r, 4);
    r += 1;
  };

  // Top stripes + title
  stripe(C.red);
  stripe(C.dark);
  stripe(C.mid);
  put(r, 0, 'Training Attendance', { font: { name: C.font, sz: 24, bold: true, color: { rgb: C.red } } });
  setHeight(r, 30);
  r += 1;
  setHeight(r, 17);
  r += 1; // blank row

  sections.forEach((section, sIdx) => {
    if (sIdx > 0) {
      // Two blank rows between sections
      setHeight(r, 17); r += 1;
      setHeight(r, 17); r += 1;
    }

    // Training Type / Date & Time / Location box
    const info = [
      ['Training Type:', section.trainingType],
      ['Date & Time:', section.dateTime],
      ['Location:', section.location],
    ];
    info.forEach(([label, value], i) => {
      const top = i === 0 ? thick : undefined;
      const bottom = i === info.length - 1 ? thick : undefined;
      put(r, 0, label, {
        font: font({ bold: true, color: { rgb: C.white } }),
        fill: fill(C.dark),
        border: { left: thick, right: thick, top, bottom },
      });
      for (let c = 1; c < NCOLS; c++) {
        put(r, c, c === 1 ? value : null, {
          font: font(),
          fill: fill(C.light),
          border: {
            left: c === 1 ? thick : undefined,
            right: c === NCOLS - 1 ? thick : undefined,
            top,
            bottom,
          },
        });
      }
      // Value spans B–F so long dates/addresses display in full
      merges.push({ s: { r, c: 1 }, e: { r, c: NCOLS - 1 } });
      setHeight(r, 17);
      r += 1;
    });

    setHeight(r, 18);
    r += 1; // blank row

    // Column header row
    ['', 'Attended', 'Legal First Name', 'Preferred First Name', 'Last Name', 'Home Pool', 'Phone Number'].forEach((label, c) => {
      put(r, c, label, {
        font: font({ bold: true, color: { rgb: C.light }, sz: TABLE_SZ }),
        fill: fill(C.dark),
        border: {
          left: c === 0 ? thick : undefined,
          right: c === NCOLS - 1 ? thick : undefined,
          top: thick,
          bottom: thick,
        },
      });
    });
    setHeight(r, 18);
    r += 1;

    // Attendee rows (alternating bands)
    const dataRows = section.rows.length ? section.rows : [['', '', 'No attendees', '', '', '', '']];
    dataRows.forEach((values, i) => {
      const isLast = i === dataRows.length - 1;
      const bandFill = fill(i % 2 === 0 ? C.light : C.band);
      values.forEach((value, c) => {
        put(r, c, value, {
          font: font({ bold: c === 0, sz: TABLE_SZ }),
          fill: bandFill,
          alignment: c === 0 ? { horizontal: 'center' } : undefined,
          border: {
            left: c === 0 ? thick : undefined,
            right: c === NCOLS - 1 ? thick : undefined,
            top: i === 0 ? thick : undefined,
            bottom: isLast ? thick : undefined,
          },
        });
      });
      setHeight(r, 17);
      r += 1;
    });
  });

  // Bottom stripes
  setHeight(r, 17);
  r += 1; // blank row
  stripe(C.mid);
  stripe(C.dark);
  stripe(C.red);

  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: r - 1, c: NCOLS - 1 } });
  ws['!cols'] = [{ width: 15 }, { width: 9.6640625 }, { width: 20.83203125 }, { width: 20.83203125 }, { width: 20.83203125 }, { width: 20.83203125 }, { width: 15 }];
  ws['!rows'] = rowHeights;
  ws['!merges'] = merges;
  return ws;
}

// ---------- Live Google Sheet ("View Spreadsheet" buttons) ----------
// The Sheet is kept up to date by the onTrainingScheduleWritten Cloud Function, which also records
// each session's tab (gid) and first row in settings/trainingSheet.
const TRAINING_SHEET_URL = 'https://docs.google.com/spreadsheets/d/1fQnvWYTX_nQrE1YgK5aJYX40N2aPHPxw0UzR4hdJXmQ/edit';

async function openTrainingSpreadsheet(session = null) {
  // Open the tab right away (inside the click) so pop-up blockers allow it, then point it at the session.
  const win = window.open('about:blank', '_blank');
  let url = TRAINING_SHEET_URL;
  if (session?.id && window.loadTrainingSheetLinksFromFirestore) {
    const links = await window.loadTrainingSheetLinksFromFirestore().catch(() => null);
    const spot = links?.sessions?.[session.id];
    if (spot && spot.gid !== undefined) url = `${TRAINING_SHEET_URL}#gid=${spot.gid}&range=A${spot.row || 1}`;
  }
  if (win) {
    win.opener = null;
    win.location.href = url;
  } else {
    window.location.href = url;
  }
}

function downloadSessionAttendance(session) {
  if (!window.XLSX) { alert('Spreadsheet library not loaded. Please refresh and try again.'); return; }
  const wb = window.XLSX.utils.book_new();
  const ws = buildStyledAttendanceSheet(window.XLSX, [buildAttendanceSection(session)]);
  window.XLSX.utils.book_append_sheet(wb, ws, 'Attendance');
  const safeName = (session.trainingType || 'training').replace(/[^a-z0-9]/gi, '_');
  window.XLSX.writeFile(wb, `attendance_${safeName}_${session.date || 'date'}.xlsx`, { bookSST: true });
}

function downloadFilteredAttendance() {
  if (!window.XLSX) { alert('Spreadsheet library not loaded. Please refresh and try again.'); return; }
  const sorted = applyFiltersAndSort(activeAdminTypeFilter, activeAdminCityFilter);
  if (!sorted.length) { alert('No sessions to download.'); return; }

  const byMonth = {};
  for (const session of sorted) {
    const mKey = getMonthKeyFromDateString(session.date);
    if (!mKey) continue;
    if (!byMonth[mKey]) byMonth[mKey] = [];
    byMonth[mKey].push(session);
  }

  const wb = window.XLSX.utils.book_new();
  MONTH_KEYS.forEach((mKey, mIdx) => {
    const sessions = byMonth[mKey];
    if (!sessions?.length) return;
    const ws = buildStyledAttendanceSheet(window.XLSX, sessions.map(buildAttendanceSection));
    window.XLSX.utils.book_append_sheet(wb, ws, (MONTH_LABELS[mIdx] || mKey).substring(0, 31));
  });

  if (!wb.SheetNames.length) { alert('No data to download.'); return; }
  window.XLSX.writeFile(wb, 'training_attendance.xlsx', { bookSST: true });
}

function setupPublicFilters(el) {
  const typeFilter = document.getElementById('publicTrainingTypeFilter');
  if (typeFilter) {
    typeFilter.addEventListener('change', () => {
      activePublicTypeFilter = typeFilter.value || 'all';
      renderPublicTables(el);
    });
  }
  const cityFilter = document.getElementById('publicTrainingCityFilter');
  if (cityFilter) {
    cityFilter.addEventListener('change', () => {
      activePublicCityFilter = cityFilter.value || 'all';
      renderPublicTables(el);
    });
  }
}

// ---------- Bootstrapping ----------

document.addEventListener('DOMContentLoaded', async () => {
  normalizeTrainingHeaderCopy();
  wrapResponsiveTables();
  observeResponsiveTables();
  // Set up login + basic UI wiring
  const el = {
    trainingAdminPanel: document.getElementById('trainingAdminPanel'),
    openLoginBtn: document.getElementById('openTrainingLoginBtn'),
    loginModal: document.getElementById('trainingLoginModal'),
    loginForm: document.getElementById('trainingLoginForm'),
    loginMessage: document.getElementById('trainingLoginMessage'),
    closeLoginBtn: document.getElementById('closeTrainingLoginModal'),

    signupForm: document.getElementById('trainingSignupForm'),
    signupMessage: document.getElementById('signupMessage'),
    trainingMonthSelect: document.getElementById('trainingMonth'),
    trainingSessionSelect: document.getElementById('trainingSession'),
    guardEmployeeIdInput: document.getElementById('guardEmployeeId'),
    guardNameInput: document.getElementById('guardName'),
    guardPoolInput: document.getElementById('guardPool'),

    marketSelect: document.getElementById('trainingMarketSelect'),
    trainingTypeInput: document.getElementById('trainingTypeInput'),
    dateInput: document.getElementById('trainingDateInput'),
    multiDayCheckbox: document.getElementById('multiDayCheckbox'),
    dateRangeGroup: document.getElementById('trainingDateRangeGroup'),
    startDateInput: document.getElementById('trainingStartDateInput'),
    endDateInput: document.getElementById('trainingEndDateInput'),
    timeRowSingle: document.getElementById('trainingTimeRowSingle'),
    dayTimesList: document.getElementById('trainingDayTimesList'),
    startDaySelect: document.getElementById('trainingStartDaySelect'),
    endDaySelect: document.getElementById('trainingEndDaySelect'),
    startTimeSelect: document.getElementById('trainingStartTimeSelect'),
    endTimeSelect: document.getElementById('trainingEndTimeSelect'),
    poolSelect: document.getElementById('trainingPoolSelect'),
    addressInput: document.getElementById('trainingAddressInput'),
    capacityInput: document.getElementById('trainingCapacityInput'),
    capacityInfo: document.getElementById('trainingCapacityInfo'),
    notesInput: document.getElementById('trainingNotesInput'),
    sessionIdInput: document.getElementById('trainingSessionId'),
    saveSessionBtn: document.getElementById('saveTrainingSessionBtn'),
    scheduleSection: document.getElementById('scheduleTrainingsSection'),
    adminMessage: document.getElementById('adminMessage'),

    adminTablesContainer: document.getElementById('adminScheduledTablesContainer'),
    publicTablesContainer: document.getElementById('publicScheduledTablesContainer'),
    myTrainingsContainer: document.getElementById('myTrainingsContainer'),
    publicTypeFilter: document.getElementById('publicTrainingTypeFilter'),
    publicCityFilter: document.getElementById('publicTrainingCityFilter')
  };

  // Numeric-only Capacity
  const capacityInput = el.capacityInput;
  if (capacityInput) {
    capacityInput.addEventListener('input', () => {
      capacityInput.value = capacityInput.value.replace(/\D/g, '');
    });
  }
  initTrainingNotesEditor(el.notesInput);

  // Load sessions - prefer Firestore (shared/persistent), fall back to localStorage
  if (window.loadTrainingSessionsFromFirestore) {
    const firestoreSessions = await window.loadTrainingSessionsFromFirestore();
    if (firestoreSessions && firestoreSessions.length > 0) {
      trainingSessions = firestoreSessions.map(normalizeSession);
      // Keep localStorage in sync
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(trainingSessions)); } catch (_) {}
    } else {
      trainingSessions = loadSessions();
      // Only when the read succeeded and the live schedule is truly empty may a supervisor's
      // saved copy be pushed up. A failed read (null) must never overwrite the live schedule.
      if (Array.isArray(firestoreSessions) && trainingSessions.length > 0
        && hasTrainingSetupPermission() && window.syncTrainingSessionsToFirestore) {
        window.syncTrainingSessionsToFirestore(trainingSessions);
      }
    }
  } else {
    trainingSessions = loadSessions();
  }

  setupLogin(el);
  renderAdminTables(el);
  renderPublicTables(el);
  updateCapacityInfo(null, el);
  setupAdmin(el);
  setupPublicFilters(el);
  setupSignup(el);

  // Initialize the session dropdown based on any pre-selected month
  if (el.trainingMonthSelect && el.trainingMonthSelect.value) {
    updateSessionSelectForType(el.trainingMonthSelect.value, el);
  } else {
    updateSessionSelectForType('', el);
  }

  // Check if we arrived via "Trainings" from another page, or refreshed while on Trainings
  const adminIntent = sessionStorage.getItem('trainingIntentAdmin');
  if (adminIntent === '1' || OPENED_ON_TRAININGS_VIEW) {
    sessionStorage.removeItem('trainingIntentAdmin');
    // Check all auth sources before showing login modal
    const alreadyAuth = hasTrainingSetupPermission();
    if (alreadyAuth) {
      localStorage.setItem(LOGIN_KEY, 'true');
      showSupervisorView();
    } else {
      const loginModal = document.getElementById('trainingLoginModal');
      if (loginModal) {
        openTrainingModal(loginModal);
      }
    }
  } else {
    showLifeguardView();
  }
});

window.addEventListener('load', () => {
  document.body.classList.add('page-loaded');
});
