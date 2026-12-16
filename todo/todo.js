import {
  db,
  auth,
  collection,
  doc,
  setDoc,
  getDoc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  limit,
  serverTimestamp,
  deleteDoc,
  listenPools,
} from '../firebase.js';

const TASKS_COLLECTION = 'facilityTasks';
const TASK_MEDIA_COLLECTION = 'taskProofMedia';
const SELECTED_POOL_KEY_BASE = 'poolproTodoSelectedPool';
const ACCESS_MODE_STORAGE_KEY = 'poolproAccessMode';
const LIFEGUARD_SESSION_KEY = 'poolproLifeguardSession';
const PROOF_CHUNK_SIZE = 350000;
const SELECTED_POOL_FALLBACK_MS = 6 * 60 * 60 * 1000;
const URGENCY_RANK = { high: 0, medium: 1, low: 2 };

const FORM_PROOF_URLS = {
  poolChemistry: '../chem/chem.html',
  inventory: '../inventory/inventory.html',
  chemicalInventory: '../inventory/inventory.html',
  cleanlinessOpening: '../duties/duties.html',
  cleanlinessClosing: '../duties/duties.html',
  desLogbooks: '../des/des.html',
  desPreInspection: '../des/des.html',
  operationalStatus: '../operational/operational.html',
};

const FORM_PROOF_CONFIG = {
  poolChemistry: {
    label: 'Pool Chemistry Log',
    collection: 'poolSubmissions',
    facilityFields: ['poolLocation', 'facilityName', 'pool', 'poolName'],
    timeFields: ['timestamp', 'submittedAtIso', 'createdAt'],
  },
  inventory: {
    label: 'Inventory Form',
    collection: 'inventorySubmissions',
    facilityFields: ['facilityName', 'pool', 'poolLocation', 'poolName'],
    timeFields: ['timestamp', 'submittedAtIso', 'createdAt'],
    predicate: (data) => String(data.formType || '').toLowerCase() !== 'chemical',
  },
  chemicalInventory: {
    label: 'Chemical Inventory Log',
    collection: 'managerialReports',
    facilityFields: ['pool', 'facilityName', 'poolLocation', 'poolName'],
    timeFields: ['timestamp', 'submittedAtIso', 'createdAt'],
    predicate: (data) => {
      const type = String(data.formType || data.reportType || data.type || '').toLowerCase();
      return type === 'chemicalinventory' || type.includes('chemical inventory');
    },
  },
  cleanlinessOpening: {
    label: 'Opening Report',
    collection: 'dutySubmissions',
    facilityFields: ['pool', 'facilityName', 'poolLocation', 'poolName'],
    timeFields: ['timestamp', 'submittedAtIso', 'createdAt'],
    predicate: (data) => String(data.shift || data.reportShift || '').toLowerCase().includes('opening'),
  },
  cleanlinessClosing: {
    label: 'Closing Report',
    collection: 'dutySubmissions',
    facilityFields: ['pool', 'facilityName', 'poolLocation', 'poolName'],
    timeFields: ['timestamp', 'submittedAtIso', 'createdAt'],
    predicate: (data) => String(data.shift || data.reportShift || '').toLowerCase().includes('closing'),
  },
  desLogbooks: {
    label: 'DES Logbook Form',
    collection: 'desLogbookSubmissions',
    facilityFields: ['pool', 'facilityName', 'poolLocation', 'poolName'],
    timeFields: ['timestamp', 'submittedAtIso', 'createdAt'],
  },
  desPreInspection: {
    label: 'DES Pre-Inspection',
    collection: 'desPreInspections',
    facilityFields: ['pool', 'facilityName', 'poolLocation', 'poolName'],
    timeFields: ['timestamp', 'submittedAtIso', 'createdAt'],
  },
  operationalStatus: {
    label: 'Facility Maintenance Log',
    collection: 'operationalStatusLogs',
    facilityFields: ['facilityName', 'poolLocation', 'pool', 'poolName'],
    timeFields: ['timestamp', 'updatedAt', 'createdAt'],
  },
};

const state = {
  pools: [],
  // Market and facility pickers: either (or both) may be used. Markets narrow the facility list;
  // with markets but no facilities picked, every facility in those markets is selected.
  selectedMarkets: [],
  selectedPools: [],
  selectionInitialized: false,
  tasks: [],
  unsubscribeTasks: null,
  pendingProofTask: null,
  formCompletionCache: new Map(),
  autoCompleting: new Set(),
  editingTaskId: '',
  // Current page (10 listings each) of every list and table on the page
  pages: { active: 1, future: 1, favorites: 1, history: 1 },
};

const els = {};

document.addEventListener('DOMContentLoaded', () => {
  cacheElements();
  bindEvents();
  syncProofControls();
  loadPools();
  subscribeTasks();
});

function cacheElements() {
  els.marketPicker = document.getElementById('todoMarketPicker');
  els.facilityPicker = document.getElementById('todoFacilityPicker');
  els.taskCount = document.getElementById('todoTaskCount');
  els.list = document.getElementById('todoList');
  els.listPager = document.getElementById('todoListPager');
  els.futureList = document.getElementById('todoFutureList');
  els.futurePager = document.getElementById('todoFutureListPager');
  els.generatorPanel = document.getElementById('todoGeneratorPanel');
  els.form = document.getElementById('todoTaskForm');
  els.editingTaskId = document.getElementById('todoEditingTaskId');
  els.title = document.getElementById('todoTaskTitle');
  els.urgency = document.getElementById('todoTaskUrgency');
  els.due = document.getElementById('todoTaskDue');
  els.start = document.getElementById('todoTaskStart');
  els.expires = document.getElementById('todoTaskExpires');
  els.description = document.getElementById('todoTaskDescription');
  els.repeatMode = document.getElementById('todoTaskRepeatMode');
  els.repeatCount = document.getElementById('todoTaskRepeatCount');
  els.customDates = document.getElementById('todoTaskCustomDates');
  els.customDateAdd = document.getElementById('todoTaskCustomDateAdd');
  els.startNow = document.getElementById('todoTaskStartNow');
  els.scheduled = document.getElementById('todoScheduledRepetitions');
  els.descriptionToolbar = document.querySelector('.todo-editor-toolbar');
  els.proofType = document.getElementById('todoTaskProofType');
  els.minPhotos = document.getElementById('todoTaskMinPhotos');
  els.proofForm = document.getElementById('todoTaskProofForm');
  els.saveBtn = document.getElementById('todoSaveTaskBtn');
  els.clearBtn = document.getElementById('todoClearTaskBtn');
  els.formMessage = document.getElementById('todoFormMessage');
  els.favoritesTable = document.getElementById('todoFavoritesTable');
  els.historyTable = document.getElementById('todoHistoryTable');
  els.proofModal = document.getElementById('todoProofModal');
  els.proofClose = document.getElementById('todoProofClose');
  els.proofTitle = document.getElementById('todoProofTitle');
  els.proofSummary = document.getElementById('todoProofSummary');
  els.proofExplanation = document.getElementById('todoProofExplanation');
  els.proofImages = document.getElementById('todoProofImages');
  els.proofSubmit = document.getElementById('todoProofSubmit');
  els.proofMessage = document.getElementById('todoProofMessage');
}

function bindEvents() {
  [els.marketPicker, els.facilityPicker].forEach((picker) => {
    if (!picker) return;
    picker.querySelector('.todo-multi-select-btn')?.addEventListener('click', () => {
      setPickerOpen(picker, !picker.classList.contains('is-open'));
    });
    picker.querySelector('.todo-multi-select-panel')?.addEventListener('change', (event) => {
      const input = event.target.closest('input[type="checkbox"]');
      if (!input) return;
      const listKey = picker === els.marketPicker ? 'selectedMarkets' : 'selectedPools';
      const next = new Set(state[listKey]);
      if (input.checked) next.add(input.value);
      else next.delete(input.value);
      state[listKey] = [...next];
      handleSelectionChanged();
    });
  });
  document.addEventListener('click', (event) => {
    [els.marketPicker, els.facilityPicker].forEach((picker) => {
      if (picker && picker.classList.contains('is-open') && !picker.contains(event.target)) setPickerOpen(picker, false);
    });
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    [els.marketPicker, els.facilityPicker].forEach((picker) => picker?.classList.contains('is-open') && setPickerOpen(picker, false));
  });

  els.form?.addEventListener('submit', handleTaskFormSubmit);
  // The Enter key never saves or deploys a task; only the Save button does
  els.form?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    const target = event.target;
    if (target?.isContentEditable || target?.tagName === 'TEXTAREA' || target?.tagName === 'BUTTON') return;
    event.preventDefault();
  });
  els.startNow?.addEventListener('click', () => {
    if (!els.start) return;
    els.start.value = toDateTimeLocalInputValue(new Date());
    els.start.dispatchEvent(new Event('change', { bubbles: true }));
  });
  els.customDateAdd?.addEventListener('click', () => {
    addCustomDateRow('')?.focus();
    renderScheduledRepetitions();
  });
  ['input', 'change'].forEach((type) => {
    [els.due, els.repeatMode, els.repeatCount, els.customDates].forEach((el) => {
      el?.addEventListener(type, renderScheduledRepetitions);
    });
  });
  els.descriptionToolbar?.addEventListener('mousedown', (event) => {
    if (event.target.closest('[data-todo-cmd]')) event.preventDefault();
  });
  els.descriptionToolbar?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-todo-cmd]');
    if (!button || button.disabled) return;
    event.preventDefault();
    els.description?.focus();
    document.execCommand(button.dataset.todoCmd, false, null);
    window.poolproRefreshRichTextToolbar?.(els.descriptionToolbar, els.description);
  });
  if (els.descriptionToolbar && els.description) {
    window.poolproBindRichTextToolbar?.(els.descriptionToolbar, els.description, '[data-todo-cmd]', 'todoCmd');
    window.poolproBindRichTextFontSize?.(document.getElementById('todoTaskFontSize'), els.description);
  }
  resetCustomDateRows([]);
  renderScheduledRepetitions();
  els.clearBtn?.addEventListener('click', clearTaskForm);
  els.proofType?.addEventListener('change', syncProofControls);
  els.proofClose?.addEventListener('click', closeProofModal);
  els.proofModal?.addEventListener('click', (event) => {
    if (event.target === els.proofModal) closeProofModal();
  });
  els.proofSubmit?.addEventListener('click', submitProofAndCompleteTask);

  document.getElementById('todoSubmissionClose')?.addEventListener('click', closeSubmissionModal);
  document.getElementById('todoSubmissionModal')?.addEventListener('click', (event) => {
    if (event.target === document.getElementById('todoSubmissionModal')) closeSubmissionModal();
  });
}

function closeSubmissionModal() {
  const modal = document.getElementById('todoSubmissionModal');
  if (!modal) return;
  modal.classList.remove('visible');
  setTimeout(() => {
    if (!modal.classList.contains('visible')) modal.classList.add('hidden');
  }, 320); // after the 0.3s fade-out
  modal.setAttribute('aria-hidden', 'true');
}

function loadPools() {
  listenPools((pools) => {
    state.pools = Array.isArray(pools) ? pools : [];
    populatePoolSelect();
    render();
    runAutoCompletionChecks();
  });
}

function subscribeTasks() {
  const taskQuery = query(collection(db, TASKS_COLLECTION), orderBy('createdAt', 'desc'), limit(800));
  state.unsubscribeTasks = onSnapshot(
    taskQuery,
    (snap) => {
      state.tasks = snap.docs.map((docSnap) => normalizeTask({ id: docSnap.id, ...docSnap.data() }));
      render();
      runAutoCompletionChecks();
    },
    (error) => {
      console.error('[PoolPro] Error loading facility tasks:', error);
      if (els.list) {
        els.list.innerHTML = '<p class="todo-empty todo-error">Unable to load tasks. Check Firestore rules and console errors.</p>';
      }
    }
  );
}

function populatePoolSelect() {
  const poolNames = state.pools.map(getPoolName).filter(Boolean);
  if (!state.selectionInitialized && poolNames.length) {
    // First load: restore the last selection, else the user's home pool, else the first pool
    const remembered = getRememberedSelection();
    const homePool = getCurrentUserInfo().homePool;
    if (remembered.markets.length || remembered.pools.length) {
      state.selectedMarkets = remembered.markets;
      state.selectedPools = remembered.pools;
    } else {
      state.selectedPools = [[homePool].find((name) => poolNames.includes(name)) || poolNames[0]];
    }
    state.selectionInitialized = true;
  }
  pruneSelection();
  renderPickers();
}

function getPoolMarkets(pool) {
  const markets = Array.isArray(pool?.markets) ? pool.markets : (pool?.market ? [pool.market] : []);
  const clean = markets.map((market) => String(market || '').trim()).filter(Boolean);
  return clean.length ? clean : ['Other'];
}

function getAllMarkets() {
  return [...new Set(state.pools.flatMap(getPoolMarkets))].sort((a, b) => a.localeCompare(b));
}

// Pools shown in the Facility list: all pools, or only those in the selected markets
function getMarketFilteredPools() {
  if (!state.selectedMarkets.length) return state.pools;
  const markets = new Set(state.selectedMarkets);
  return state.pools.filter((pool) => getPoolMarkets(pool).some((market) => markets.has(market)));
}

function getSelectedFacilityNames() {
  const available = getMarketFilteredPools().map(getPoolName).filter(Boolean);
  if (state.selectedPools.length) return state.selectedPools.filter((name) => available.includes(name));
  if (state.selectedMarkets.length) return available;
  return [];
}

// Drop selections that no longer exist or that the market filter has hidden
function pruneSelection() {
  if (!state.pools.length) return;
  const markets = new Set(getAllMarkets());
  state.selectedMarkets = state.selectedMarkets.filter((market) => markets.has(market));
  const available = new Set(getMarketFilteredPools().map(getPoolName));
  state.selectedPools = state.selectedPools.filter((name) => available.has(name));
}

function handleSelectionChanged() {
  // A new market/facility choice starts every list back on page 1
  state.pages = { ...state.pages, active: 1, future: 1, favorites: 1, history: 1 };
  pruneSelection();
  rememberSelection();
  renderPickers();
  render();
  runAutoCompletionChecks();
}

function setPickerOpen(picker, open) {
  const panel = picker.querySelector('.todo-multi-select-panel');
  const button = picker.querySelector('.todo-multi-select-btn');
  if (!panel || !button) return;
  // Fades at the dropdown menu's speed (0.3s)
  if (typeof window.poolproFadeToggle === 'function') window.poolproFadeToggle(panel, open);
  else panel.hidden = !open;
  picker.classList.toggle('is-open', open);
  button.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function renderPickers() {
  const markets = getAllMarkets();
  const selectedMarkets = new Set(state.selectedMarkets);
  const selectedPools = new Set(state.selectedPools);
  const optionMarkup = (value, checked) => `
    <label class="todo-multi-select-option">
      <input type="checkbox" class="market-filter-checkbox" value="${escapeHtml(value)}" ${checked ? 'checked' : ''}>
      <span>${escapeHtml(value)}</span>
    </label>`;

  const marketPanel = els.marketPicker?.querySelector('.todo-multi-select-panel');
  if (marketPanel) {
    marketPanel.innerHTML = markets.length
      ? markets.map((market) => optionMarkup(market, selectedMarkets.has(market))).join('')
      : '<p class="todo-multi-select-empty">No markets found</p>';
  }

  const facilityPanel = els.facilityPicker?.querySelector('.todo-multi-select-panel');
  if (facilityPanel) {
    const groups = groupPoolsByMarket(getMarketFilteredPools());
    facilityPanel.innerHTML = groups.length
      ? groups.map(({ market, pools }) => `
        <div class="todo-multi-select-group">${escapeHtml(market)}</div>
        ${pools.map((pool) => getPoolName(pool)).filter(Boolean).map((name) => optionMarkup(name, selectedPools.has(name))).join('')}
      `).join('')
      : '<p class="todo-multi-select-empty">No pools found</p>';
  }

  const marketSummary = document.getElementById('todoMarketSummary');
  if (marketSummary) {
    marketSummary.textContent = !markets.length && !state.pools.length
      ? 'Loading markets...'
      : state.selectedMarkets.length === 0
        ? 'Select markets'
        : state.selectedMarkets.length === 1
          ? state.selectedMarkets[0]
          : `${state.selectedMarkets.length} markets`;
  }
  const facilitySummary = document.getElementById('todoFacilitySummary');
  if (facilitySummary) {
    const selectedCount = state.selectedPools.length;
    facilitySummary.textContent = !state.pools.length
      ? 'No pools found'
      : selectedCount === 1
        ? state.selectedPools[0]
        : selectedCount > 1
          ? `${selectedCount} facilities`
          : state.selectedMarkets.length
            ? `All facilities in ${state.selectedMarkets.length === 1 ? 'market' : 'markets'} (${getSelectedFacilityNames().length})`
            : 'Select facilities';
  }
}

function render() {
  renderTaskList();
  renderTaskTables();
  updateFormPermissions();
}

function getTodoPage(items, key) {
  const pageOf = window.poolproGetPage || ((list) => ({ page: 1, totalPages: 1, items: list }));
  const result = pageOf(items, state.pages[key]);
  state.pages[key] = result.page;
  return result;
}

function renderTodoPager(host, key, totalPages, rerender) {
  if (!host) return;
  if (typeof window.poolproRenderPagination !== 'function') {
    host.innerHTML = '';
    return;
  }
  window.poolproRenderPagination(host, state.pages[key], totalPages, (page) => {
    state.pages[key] = page;
    rerender();
  });
}

// Incomplete tasks for the selected facilities whose start time has not arrived yet
// (employees cannot see these until then)
function getFutureTasksForSelectedPool() {
  const now = Date.now();
  return getTasksForSelectedPool()
    .filter((task) => !task.completed)
    .filter((task) => toDate(task.startsAtIso)?.getTime() > now)
    .sort((a, b) => (toDate(a.startsAtIso)?.getTime() || 0) - (toDate(b.startsAtIso)?.getTime() || 0)
      || compareTasks(a, b));
}

function renderTaskList() {
  renderActiveTaskList();
  renderFutureTaskList();
}

function renderActiveTaskList() {
  if (!els.list) return;
  const tasks = getVisibleTasksForSelectedPool();
  if (els.taskCount) {
    const activeCount = tasks.filter((task) => !task.completed).length;
    els.taskCount.textContent = `${activeCount} active • ${tasks.length} shown`;
  }
  const selectedFacilities = getSelectedFacilityNames();
  if (!selectedFacilities.length) {
    els.list.innerHTML = '<p class="todo-empty">Select a market or facility to view tasks.</p>';
    renderTodoPager(els.listPager, 'active', 1, renderActiveTaskList);
    return;
  }
  if (!tasks.length) {
    els.list.innerHTML = `<p class="todo-empty">No active tasks for ${selectedFacilities.length === 1 ? 'this pool' : 'these facilities'}.</p>`;
    renderTodoPager(els.listPager, 'active', 1, renderActiveTaskList);
    return;
  }
  const { items, totalPages } = getTodoPage(tasks, 'active');
  renderTaskCards(els.list, items, { showFacility: selectedFacilities.length > 1, future: false });
  renderTodoPager(els.listPager, 'active', totalPages, renderActiveTaskList);
}

function renderFutureTaskList() {
  if (!els.futureList) return;
  if (!canManageTasks()) {
    els.futureList.innerHTML = '';
    renderTodoPager(els.futurePager, 'future', 1, renderFutureTaskList);
    return;
  }
  const selectedFacilities = getSelectedFacilityNames();
  if (!selectedFacilities.length) {
    els.futureList.innerHTML = '<p class="todo-empty">Select a market or facility to view tasks.</p>';
    renderTodoPager(els.futurePager, 'future', 1, renderFutureTaskList);
    return;
  }
  const tasks = getFutureTasksForSelectedPool();
  if (!tasks.length) {
    els.futureList.innerHTML = `<p class="todo-empty">No future tasks for ${selectedFacilities.length === 1 ? 'this pool' : 'these facilities'}.</p>`;
    renderTodoPager(els.futurePager, 'future', 1, renderFutureTaskList);
    return;
  }
  const { items, totalPages } = getTodoPage(tasks, 'future');
  renderTaskCards(els.futureList, items, { showFacility: selectedFacilities.length > 1, future: true });
  renderTodoPager(els.futurePager, 'future', totalPages, renderFutureTaskList);
}

function renderTaskCards(host, tasks, { showFacility = false, future = false } = {}) {
  host.innerHTML = '';
  tasks.forEach((task) => {
    const card = document.createElement('article');
    card.className = `todo-card${task.completed ? ' is-complete' : ''}${future ? ' is-future' : ''}`;
    const proofLabel = getProofLabel(task);
    const due = toDate(task.requiredCompletionAtIso);
    const isFormProof = task.proofType === 'form';
    const canEdit = canManageTasks();
    const canForceComplete = !future && canForceCompleteTask(task);
    // Future tasks can't be completed yet, so they show when they start instead of the toggle
    const statusMarkup = future
      ? `<span class="todo-chip todo-starts-chip">Starts ${escapeHtml(formatStartDate(toDate(task.startsAtIso)))}</span>`
      : `<label class="todo-status-toggle${task.completed ? ' is-complete' : ''}${isFormProof && !task.completed ? ' is-disabled' : ''}" title="${isFormProof && !task.completed ? 'This task completes automatically after the required form is submitted.' : ''}">
          <input type="checkbox" data-todo-complete="${escapeHtml(task.id)}" ${task.completed ? 'checked' : ''} ${isFormProof && !task.completed ? 'disabled' : ''}>
          <span>Incomplete</span>
          <span>Complete</span>
        </label>`;
    card.innerHTML = `
      <div class="todo-card-top">
        ${statusMarkup}
        <div class="todo-card-main">
          <h3 class="todo-card-title">${escapeHtml(task.title || 'Untitled Task')}</h3>
        </div>
      </div>
      <div class="todo-card-meta">
        ${showFacility ? `<span class="todo-chip todo-facility-chip">${escapeHtml(task.facilityName)}</span>` : ''}
        <span class="todo-chip urgency-${escapeHtml(task.urgency)}">${escapeHtml(formatUrgency(task.urgency))}</span>
        <span class="todo-chip">${escapeHtml(formatDueDate(due))}</span>
        ${future ? '' : `<span class="todo-chip">${escapeHtml(getTimeRemainingLabel(due, task.completed))}</span>`}
        ${!isFormProof ? `<span class="todo-chip">${escapeHtml(proofLabel)}</span>` : ''}
      </div>
      ${isFormProof ? `<div class="todo-card-form-row">
        <button type="button" class="todo-form-link-btn" data-todo-form-link="${escapeHtml(FORM_PROOF_URLS[task.proofForm] || '')}">${escapeHtml(proofLabel)}</button>
      </div>` : ''}
      ${getDescriptionText(task.description) ? `<div class="todo-card-desc">${getDescriptionHtml(task.description)}</div>` : ''}
      ${canEdit ? `
        <div class="todo-card-manage">
          <div class="todo-action-toggle" role="group" aria-label="Task actions">
            <button type="button" class="${state.editingTaskId === task.id ? 'is-editing' : ''}" data-todo-edit="${escapeHtml(task.id)}">Edit</button>
            <button type="button" data-todo-delete="${escapeHtml(task.id)}">Delete</button>
          </div>
          ${canForceComplete ? `<button type="button" class="todo-force-complete-btn" data-todo-force-complete="${escapeHtml(task.id)}">Force Complete</button>` : ''}
        </div>` : ''}
    `;
    host.appendChild(card);
  });

  host.querySelectorAll('[data-todo-complete]').forEach((input) => {
    input.addEventListener('change', () => handleCompletionToggle(input.dataset.todoComplete, input.checked));
  });
  host.querySelectorAll('[data-todo-edit]').forEach((button) => {
    button.addEventListener('click', () => editTask(button.dataset.todoEdit));
  });
  host.querySelectorAll('[data-todo-delete]').forEach((button) => {
    button.addEventListener('click', () => deleteTask(button.dataset.todoDelete));
  });
  host.querySelectorAll('[data-todo-force-complete]').forEach((button) => {
    button.addEventListener('click', () => forceCompleteTask(button.dataset.todoForceComplete));
  });
  host.querySelectorAll('[data-todo-form-link]').forEach((button) => {
    button.addEventListener('click', () => {
      const url = button.dataset.todoFormLink;
      if (url) window.location.href = url;
    });
  });
}

function renderTaskTables() {
  if (!canManageTasks()) {
    if (els.favoritesTable) els.favoritesTable.innerHTML = '';
    if (els.historyTable) els.historyTable.innerHTML = '';
    return;
  }
  renderTaskTable(els.favoritesTable, getGlobalFavoriteTasks(), true);
  renderTaskTable(els.historyTable, getTasksForSelectedPool(), false);
}

function renderTaskTable(host, tasks, favoritesOnly) {
  if (!host) return;
  // The Market / Facility pickers apply to Favorite Tasks and Task History too
  if (!getSelectedFacilityNames().length) {
    host.innerHTML = '<p class="todo-table-empty">Select a market or facility.</p>';
    return;
  }

  if (favoritesOnly) {
    renderFavoritesTable(host, tasks);
  } else {
    renderHistoryTable(host, tasks);
  }
}

function renderFavoritesTable(host, tasks) {
  if (!tasks.length) {
    host.innerHTML = '<p class="todo-table-empty">No favorite tasks yet.</p>';
    return;
  }
  const allSorted = [...tasks].sort((a, b) =>
    (toDate(b.updatedAtIso)?.getTime() || 0) - (toDate(a.updatedAtIso)?.getTime() || 0)
  );
  const { items: sorted, totalPages } = getTodoPage(allSorted, 'favorites');
  host.innerHTML = `
    <table class="todo-table">
      <thead>
        <tr>
          <th>Favorite</th>
          <th>Title</th>
          <th>Starts</th>
          <th>Ends</th>
          <th>Urgency</th>
          <th>Proof Required</th>
        </tr>
      </thead>
      <tbody>
        ${sorted.map((task) => `
          <tr class="todo-table-row" data-todo-table-row="${escapeHtml(task.id)}">
            <td>
              <button type="button" class="todo-heart-btn${task.favorite ? ' is-favorite' : ''}" data-todo-favorite="${escapeHtml(task.id)}" aria-label="${task.favorite ? 'Remove favorite' : 'Favorite task'}">
                <span class="todo-heart-icon" aria-hidden="true">♥</span>
              </button>
            </td>
            <td class="todo-table-title-cell">
              <div class="todo-table-title-text">${escapeHtml(task.title || 'Untitled Task')}</div>
              <div class="todo-table-row-actions" aria-label="Task actions">
                <button type="button" data-todo-table-edit="${escapeHtml(task.id)}">Edit</button>
                <button type="button" data-todo-table-delete="${escapeHtml(task.id)}">Delete</button>
                <button type="button" data-todo-table-redeploy="${escapeHtml(task.id)}">Redeploy</button>
                ${canCreateReminders() ? `<button type="button" data-todo-table-reminder="${escapeHtml(task.id)}">Create Reminder</button>` : ''}
              </div>
            </td>
            <td>${escapeHtml(formatStartDate(toDate(task.startsAtIso)))}</td>
            <td>${escapeHtml(formatDueDate(toDate(task.requiredCompletionAtIso)))}</td>
            <td>${escapeHtml(formatUrgency(task.urgency))}</td>
            <td>${escapeHtml(getFavoritesProofLabel(task))}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  `;
  attachTableListeners(host);
  wrapTodoTables(host);
  appendTablePager(host, 'favorites', totalPages);
}

// Page controls sit centered under the table, inside the same host
function appendTablePager(host, key, totalPages) {
  const pager = document.createElement('div');
  pager.className = 'pp-pagination-host';
  host.appendChild(pager);
  renderTodoPager(pager, key, totalPages, renderTaskTables);
}

function renderHistoryTable(host, tasks) {
  const completed = tasks.filter((task) => task.completed);
  if (!completed.length) {
    host.innerHTML = '<p class="todo-table-empty">No task history yet.</p>';
    return;
  }
  const allSorted = [...completed].sort((a, b) =>
    (toDate(b.completedAtIso)?.getTime() || 0) - (toDate(a.completedAtIso)?.getTime() || 0)
  );
  const { items: sorted, totalPages } = getTodoPage(allSorted, 'history');
  const showFacility = getSelectedFacilityNames().length > 1;
  host.innerHTML = `
    <table class="todo-table">
      <thead>
        <tr>
          <th>Favorite</th>
          <th>Title</th>
          <th>Starts</th>
          <th>Urgency</th>
          <th>Ends</th>
          <th>Status</th>
          <th>Proof</th>
        </tr>
      </thead>
      <tbody>
        ${sorted.map((task) => `
          <tr class="todo-table-row" data-todo-table-row="${escapeHtml(task.id)}">
            <td>
              <button type="button" class="todo-heart-btn${task.favorite ? ' is-favorite' : ''}" data-todo-favorite="${escapeHtml(task.id)}" aria-label="${task.favorite ? 'Remove favorite' : 'Favorite task'}">
                <span class="todo-heart-icon" aria-hidden="true">♥</span>
              </button>
            </td>
            <td class="todo-table-title-cell">
              <div class="todo-table-title-text">${escapeHtml(task.title || 'Untitled Task')}</div>
              ${showFacility ? `<div class="todo-table-facility">${escapeHtml(task.facilityName)}</div>` : ''}
              <div class="todo-table-row-actions" aria-label="Task actions">
                <button type="button" data-todo-table-edit="${escapeHtml(task.id)}">Edit</button>
                <button type="button" data-todo-table-delete="${escapeHtml(task.id)}">Delete</button>
                <button type="button" data-todo-table-redeploy="${escapeHtml(task.id)}">Redeploy</button>
                ${canCreateReminders() ? `<button type="button" data-todo-table-reminder="${escapeHtml(task.id)}">Create Reminder</button>` : ''}
              </div>
            </td>
            <td>${escapeHtml(formatStartDate(toDate(task.startsAtIso)))}</td>
            <td>${escapeHtml(formatUrgency(task.urgency))}</td>
            <td>${escapeHtml(formatDueDate(toDate(task.requiredCompletionAtIso)))}</td>
            <td>Complete — ${escapeHtml(task.completedAtIso ? formatDueDate(toDate(task.completedAtIso)) : '—')}</td>
            <td>${getTaskProofHistoryHtml(task)}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  `;
  attachTableListeners(host);
  wrapTodoTables(host);
  appendTablePager(host, 'history', totalPages);
}

function getFavoritesProofLabel(task) {
  if (!task.proofType || task.proofType === 'none') return 'None';
  if (task.proofType === 'images') {
    const minimum = getMinimumPhotoCount(task);
    return `${minimum} image${minimum === 1 ? '' : 's'}`;
  }
  if (task.proofType === 'explanation') return 'Explanation';
  if (task.proofType === 'form') return FORM_PROOF_CONFIG[task.proofForm]?.label || 'Form submission';
  return 'None';
}
function attachTableListeners(host) {
  host.querySelectorAll('[data-todo-view-submission]').forEach((button) => {
    button.addEventListener('click', () => openSubmissionViewer(button.dataset.todoViewSubmission, button.dataset.todoViewForm));
  });
  host.querySelectorAll('[data-todo-find-submission]').forEach((button) => {
    button.addEventListener('click', () => findAndOpenSubmission(button));
  });
  host.querySelectorAll('[data-todo-favorite]').forEach((button) => {
    button.addEventListener('click', () => toggleFavorite(button.dataset.todoFavorite));
  });
  host.querySelectorAll('[data-todo-proof-image]').forEach((button) => {
    button.addEventListener('click', () => openProofImageFromButton(button));
  });
  host.querySelectorAll('[data-todo-table-row]').forEach((row) => {
    row.addEventListener('click', (event) => {
      if (event.target.closest('button, a, input, select, textarea')) return;
      toggleTableRowActions(row);
    });
  });
  host.querySelectorAll('[data-todo-table-edit]').forEach((button) => {
    button.addEventListener('click', () => editTask(button.dataset.todoTableEdit));
  });
  host.querySelectorAll('[data-todo-table-delete]').forEach((button) => {
    button.addEventListener('click', () => deleteTask(button.dataset.todoTableDelete));
  });
  host.querySelectorAll('[data-todo-table-redeploy]').forEach((button) => {
    button.addEventListener('click', () => redeployTask(button.dataset.todoTableRedeploy));
  });
  host.querySelectorAll('[data-todo-table-reminder]').forEach((button) => {
    button.addEventListener('click', () => createReminderFromTask(button.dataset.todoTableReminder, button));
  });
}

function toggleTableRowActions(row) {
  if (!row) return;
  const wasOpen = row.classList.contains('is-actions-visible');
  row.closest('tbody')?.querySelectorAll('.todo-table-row.is-actions-visible').forEach((openRow) => {
    if (openRow !== row) openRow.classList.remove('is-actions-visible');
  });
  row.classList.toggle('is-actions-visible', !wasOpen);
}

function updateFormPermissions() {
  const canManage = canManageTasks();
  document.querySelectorAll('.todo-manager-only-section').forEach((section) => {
    section.hidden = !canManage;
    section.classList.toggle('hidden', !canManage);
  });
  els.form?.querySelectorAll('input, select, textarea, button').forEach((control) => {
    control.disabled = !canManage;
  });
  if (els.description) els.description.contentEditable = canManage ? 'true' : 'false';
  document.querySelectorAll('[data-todo-edit], [data-todo-delete], [data-todo-favorite], [data-todo-force-complete], [data-todo-table-edit], [data-todo-table-delete], [data-todo-table-redeploy], [data-todo-table-reminder]').forEach((button) => {
    button.disabled = !canManage;
  });
}

async function handleTaskFormSubmit(event) {
  event.preventDefault();
  setFormMessage('');
  if (!canManageTasks()) {
    setFormMessage('Only managers and supervisors can save tasks.', true);
    return;
  }
  const editingId = els.editingTaskId.value.trim();
  const editingTask = editingId ? state.tasks.find((item) => item.id === editingId) : null;
  const facilities = editingTask ? [editingTask.facilityName] : getSelectedFacilityNames();
  if (!facilities.length || !facilities[0]) {
    setFormMessage('Select at least one market or facility before saving a task.', true);
    return;
  }
  const title = els.title.value.trim();
  const dueDate = parseDateTimeLocal(els.due.value);
  const startDate = parseDateTimeLocal(els.start?.value || '');
  const proofType = els.proofType.value || 'none';
  const proofForm = els.proofForm.value || '';
  const minimumPhotos = Math.max(1, Number.parseInt(els.minPhotos?.value, 10) || 1);
  if (!title || !dueDate) {
    setFormMessage('Title and required completion time are required.', true);
    return;
  }
  if (startDate && startDate > dueDate) {
    setFormMessage('Start date and time must be before the required completion time.', true);
    return;
  }
  if (proofType === 'form' && !proofForm) {
    setFormMessage('Select the required form for form-submission proof.', true);
    return;
  }

  const nowIso = new Date().toISOString();
  const baseTask = {
    facilityName: facilities[0],
    facilityKey: normalizeFacilityName(facilities[0]),
    title,
    description: getDescriptionText(els.description.innerHTML) ? sanitizeDescriptionHtml(els.description.innerHTML) : '',
    urgency: els.urgency.value || 'medium',
    startsAtIso: startDate ? startDate.toISOString() : '',
    requiredCompletionAtIso: dueDate.toISOString(),
    expiresAfterDue: !!els.expires.checked,
    proofType,
    proofForm: proofType === 'form' ? proofForm : '',
    minimumPhotos: proofType === 'images' ? minimumPhotos : 0,
    repetition: {
      mode: els.repeatMode.value || 'none',
      count: Math.max(0, Number.parseInt(els.repeatCount.value, 10) || 0),
      customDates: getCustomDateInputValues().map((date) => date.toISOString()),
    },
    favoriteKey: '',
    updatedAt: serverTimestamp(),
    updatedAtIso: nowIso,
  };
  baseTask.favoriteKey = getTaskFavoriteKey(baseTask);

  try {
    els.saveBtn.disabled = true;
    if (editingId) {
      // An edit changes only this task; it stays at its own facility
      await setDoc(doc(db, TASKS_COLLECTION, editingId), baseTask, { merge: true });
      setFormMessage('Task updated.');
    } else {
      // One task (plus its repetitions) per selected facility, all sharing a deployment ID
      const createdBy = getCurrentUserInfo();
      const deploymentId = doc(collection(db, TASKS_COLLECTION)).id;
      const targetSelection = { markets: [...state.selectedMarkets], pools: [...state.selectedPools] };
      await Promise.all(facilities.map(async (facilityName) => {
        const taskRef = doc(collection(db, TASKS_COLLECTION));
        const createdTask = {
          ...baseTask,
          facilityName,
          facilityKey: normalizeFacilityName(facilityName),
          id: taskRef.id,
          baseTaskId: taskRef.id,
          deploymentId,
          targetSelection,
          targetFacilities: facilities,
          completed: false,
          favorite: false,
          createdBy,
          createdAt: serverTimestamp(),
          createdAtIso: nowIso,
        };
        await setDoc(taskRef, createdTask, { merge: true });
        await createRepeatedTasks(createdTask, taskRef.id);
      }));
      setFormMessage(facilities.length === 1 ? 'Task saved.' : `Task saved for ${facilities.length} facilities.`);
    }
    clearTaskForm({ keepMessage: true });
  } catch (error) {
    console.error('[PoolPro] Error saving task:', error);
    setFormMessage('Unable to save the task. Check the console.', true);
  } finally {
    els.saveBtn.disabled = false;
  }
}

async function createRepeatedTasks(baseTask, baseTaskId) {
  const repetition = baseTask.repetition || {};
  const due = toDate(baseTask.requiredCompletionAtIso);
  if (!due) return;
  const start = toDate(baseTask.startsAtIso);

  const repeats = getRepeatDates(due, repetition);

  await Promise.all(repeats.map(async (repeatDate) => {
    const repeatRef = doc(collection(db, TASKS_COLLECTION));
    const repeatStartsAtIso = start
      ? new Date(start.getTime() + (repeatDate.getTime() - due.getTime())).toISOString()
      : '';
    await setDoc(repeatRef, {
      ...baseTask,
      id: repeatRef.id,
      baseTaskId,
      startsAtIso: repeatStartsAtIso,
      requiredCompletionAtIso: repeatDate.toISOString(),
      completed: false,
      favorite: false,
      createdAt: serverTimestamp(),
      createdAtIso: new Date().toISOString(),
      updatedAt: serverTimestamp(),
      updatedAtIso: new Date().toISOString(),
    }, { merge: true });
  }));
}

async function handleCompletionToggle(taskId, complete) {
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return;
  if (task.proofType === 'form' && complete) {
    render();
    return;
  }
  if (complete && ['images', 'explanation'].includes(task.proofType)) {
    openProofModal(task);
    render();
    return;
  }
  await updateTaskCompletion(task, complete);
}

async function updateTaskCompletion(task, complete, extra = {}) {
  const user = getCurrentUserInfo();
  await setDoc(doc(db, TASKS_COLLECTION, task.id), {
    completed: !!complete,
    completedAtIso: complete ? new Date().toISOString() : '',
    completedBy: complete ? user : null,
    updatedAt: serverTimestamp(),
    updatedAtIso: new Date().toISOString(),
    ...extra,
  }, { merge: true });
}

function openProofModal(task) {
  state.pendingProofTask = task;
  if (!els.proofModal) return;
  els.proofTitle.textContent = `Complete this task: ${task.title || 'Untitled Task'}`;
  els.proofSummary.textContent = task.proofType === 'images'
    ? `Upload at least ${getMinimumPhotoCount(task)} image${getMinimumPhotoCount(task) === 1 ? '' : 's'} to complete this task.`
    : 'Enter an explanation to complete this task.';
  els.proofExplanation.value = '';
  els.proofImages.value = '';
  els.proofMessage.textContent = '';
  document.querySelector('.todo-proof-images').style.display = task.proofType === 'images' ? '' : 'none';
  document.querySelector('.todo-proof-explanation').style.display = task.proofType === 'explanation' ? '' : 'none';
  els.proofModal.classList.remove('hidden');
  requestAnimationFrame(() => els.proofModal.classList.add('visible'));
}

function closeProofModal() {
  if (!els.proofModal) return;
  els.proofModal.classList.remove('visible');
  setTimeout(() => {
    if (!els.proofModal.classList.contains('visible')) els.proofModal.classList.add('hidden');
  }, 320); // after the 0.3s fade-out
  state.pendingProofTask = null;
}

async function submitProofAndCompleteTask() {
  const task = state.pendingProofTask;
  if (!task) return;
  const explanation = els.proofExplanation.value.trim();
  const files = Array.from(els.proofImages.files || []);
  if (task.proofType === 'explanation' && !explanation) {
    setProofMessage('Enter an explanation before completing this task.', true);
    return;
  }
  if (task.proofType === 'images' && files.length < getMinimumPhotoCount(task)) {
    setProofMessage(`Upload at least ${getMinimumPhotoCount(task)} image${getMinimumPhotoCount(task) === 1 ? '' : 's'} before completing this task.`, true);
    return;
  }

  try {
    els.proofSubmit.disabled = true;
    setProofMessage('Saving proof...');
    const photoRefs = task.proofType === 'images' ? await uploadProofImages(task.id, files) : [];
    await updateTaskCompletion(task, true, {
      proof: {
        type: task.proofType,
        explanation,
        photoRefs,
        submittedAtIso: new Date().toISOString(),
        submittedBy: getCurrentUserInfo(),
      },
    });
    setProofMessage('Task completed.');
    setTimeout(closeProofModal, 350);
  } catch (error) {
    console.error('[PoolPro] Error saving task proof:', error);
    setProofMessage('Unable to save proof. Check the console.', true);
  } finally {
    els.proofSubmit.disabled = false;
  }
}

async function uploadProofImages(taskId, files) {
  const refs = [];
  for (const file of files) {
    const dataUrl = await readFileAsDataUrl(file);
    const [prefix, base64 = ''] = dataUrl.split(',');
    const photoRef = doc(collection(db, TASK_MEDIA_COLLECTION, taskId, 'photos'));
    const chunkCount = Math.ceil(base64.length / PROOF_CHUNK_SIZE);
    await setDoc(photoRef, {
      fileName: file.name || 'proof-image',
      contentType: file.type || 'image/jpeg',
      size: file.size || 0,
      dataUrlPrefix: prefix,
      chunkCount,
      uploadedAt: serverTimestamp(),
      uploadedAtIso: new Date().toISOString(),
    }, { merge: true });
    const chunks = [];
    for (let i = 0; i < chunkCount; i++) {
      const chunk = base64.slice(i * PROOF_CHUNK_SIZE, (i + 1) * PROOF_CHUNK_SIZE);
      chunks.push(setDoc(doc(db, TASK_MEDIA_COLLECTION, taskId, 'photos', photoRef.id, 'chunks', String(i).padStart(4, '0')), {
        index: i,
        data: chunk,
      }, { merge: true }));
    }
    await Promise.all(chunks);
    refs.push({
      taskId,
      photoId: photoRef.id,
      fileName: file.name || 'proof-image',
      contentType: file.type || 'image/jpeg',
    });
  }
  return refs;
}

function editTask(taskId) {
  if (!canManageTasks()) return;
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return;
  state.editingTaskId = taskId;
  renderTaskList();
  fillTaskForm(task, { mode: 'edit' });
}

function redeployTask(taskId) {
  if (!canManageTasks()) return;
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return;
  fillTaskForm(task, { mode: 'redeploy' });
}

// Edit: show the task's own facility. Redeploy: restore the markets/facilities it was deployed to.
function syncSelectedPoolForTask(task, mode = 'edit') {
  const facilityName = String(task?.facilityName || '').trim();
  const saved = task?.targetSelection;
  if (mode === 'redeploy' && saved && (saved.markets?.length || saved.pools?.length)) {
    state.selectedMarkets = Array.isArray(saved.markets) ? [...saved.markets] : [];
    state.selectedPools = Array.isArray(saved.pools) ? [...saved.pools] : [];
  } else if (facilityName) {
    state.selectedMarkets = [];
    state.selectedPools = [facilityName];
  } else {
    return;
  }
  pruneSelection();
  rememberSelection();
  renderPickers();
}

function fillTaskForm(task, { mode = 'edit' } = {}) {
  syncSelectedPoolForTask(task, mode);
  els.editingTaskId.value = mode === 'edit' ? task.id : '';
  els.title.value = task.title || '';
  els.urgency.value = task.urgency || 'medium';
  if (els.start) els.start.value = toDateTimeLocalInputValue(toDate(task.startsAtIso));
  els.due.value = toDateTimeLocalInputValue(toDate(task.requiredCompletionAtIso));
  els.expires.checked = !!task.expiresAfterDue;
  els.description.innerHTML = getDescriptionHtml(task.description);
  els.repeatMode.value = task.repetition?.mode || 'none';
  els.repeatCount.value = String(task.repetition?.count || 0);
  resetCustomDateRows((task.repetition?.customDates || []).map((value) => toDateTimeLocalInputValue(toDate(value))).filter(Boolean));
  els.proofType.value = task.proofType || 'none';
  if (els.minPhotos) els.minPhotos.value = String(getMinimumPhotoCount(task));
  els.proofForm.value = task.proofForm || '';
  syncProofControls();
  renderScheduledRepetitions();
  els.saveBtn.textContent = mode === 'redeploy' ? 'Redeploy Task' : 'Save Changes';
  renderTaskList();
  renderTaskTables();
  window.poolproSetPanelOpen?.(els.generatorPanel, true);
  els.title.focus();
  els.form?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  setFormMessage(mode === 'redeploy' ? 'Redeploying task template. Adjust the facility or dates if needed, then save.' : 'Editing task.');
}

// Styled "Are you sure?" popup from script.js; falls back to the browser's box if it isn't loaded yet.
async function confirmPoolProAction(options) {
  if (typeof window.showPoolProConfirmation === 'function') return window.showPoolProConfirmation(options);
  return window.confirm(options?.message || 'Are you sure?');
}

async function deleteTask(taskId) {
  if (!canManageTasks()) return;
  const task = state.tasks.find((item) => item.id === taskId);
  const label = task?.title || 'this task';
  if (!(await confirmPoolProAction({ title: 'Delete Task', message: `Delete "${label}"?`, confirmText: 'Delete' }))) return;
  try {
    await deleteDoc(doc(db, TASKS_COLLECTION, taskId));
  } catch (error) {
    console.error('[PoolPro] Error deleting task:', error);
    setFormMessage('Unable to delete the task. Check permissions.', true);
  }
}

async function toggleFavorite(taskId) {
  if (!canManageTasks()) return;
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return;
  const favoriteKey = getTaskFavoriteKey(task);
  const nextFavorite = !task.favorite;
  const nowIso = new Date().toISOString();
  const matchingTasks = state.tasks.filter((item) => getTaskFavoriteKey(item) === favoriteKey);
  await Promise.all(matchingTasks.map((item) => setDoc(doc(db, TASKS_COLLECTION, item.id), {
    favorite: nextFavorite,
    favoriteKey,
    updatedAt: serverTimestamp(),
    updatedAtIso: nowIso,
  }, { merge: true })));
}

async function forceCompleteTask(taskId) {
  const task = state.tasks.find((item) => item.id === taskId);
  if (!canForceCompleteTask(task)) return;
  try {
    await updateTaskCompletion(task, true, {
      proof: {
        type: 'force',
        note: 'Supervisor force completed this task without uploaded or submitted proof.',
        submittedAtIso: new Date().toISOString(),
        submittedBy: getCurrentUserInfo(),
      },
    });
  } catch (error) {
    console.error('[PoolPro] Error force completing task:', error);
    setFormMessage('Unable to force complete the task. Check permissions.', true);
  }
}

function clearTaskForm({ keepMessage = false } = {}) {
  els.form?.reset();
  if (els.editingTaskId) els.editingTaskId.value = '';
  if (els.urgency) els.urgency.value = 'medium';
  if (els.start) els.start.value = '';
  if (els.description) els.description.innerHTML = '';
  resetCustomDateRows([]);
  if (els.repeatMode) els.repeatMode.value = 'none';
  if (els.repeatCount) els.repeatCount.value = '0';
  if (els.proofType) els.proofType.value = 'none';
  if (els.minPhotos) els.minPhotos.value = '1';
  if (els.proofForm) els.proofForm.value = '';
  syncProofControls();
  if (els.saveBtn) els.saveBtn.textContent = 'Save Task';
  renderScheduledRepetitions();
  if (!keepMessage) setFormMessage('');
  if (state.editingTaskId) {
    state.editingTaskId = '';
    renderTaskList();
  }
}

async function runAutoCompletionChecks() {
  const tasks = getTasksForSelectedPool().filter((task) =>
    !task.completed &&
    task.proofType === 'form' &&
    task.proofForm &&
    !state.autoCompleting.has(task.id)
  );
  await Promise.all(tasks.map(async (task) => {
    state.autoCompleting.add(task.id);
    try {
      const submissionId = await findMatchingFormSubmission(task);
      if (submissionId) {
        await updateTaskCompletion(task, true, {
          completedBy: { name: 'Required form submission', id: 'form-submission:auto' },
          proof: {
            type: 'form',
            form: task.proofForm,
            submissionId,
            autoCompletedAtIso: new Date().toISOString(),
          },
        });
      }
    } catch (error) {
      console.warn('[PoolPro] Could not check form completion for task:', task.title, error);
    } finally {
      state.autoCompleting.delete(task.id);
    }
  }));
}

async function findMatchingFormSubmission(task) {
  const config = FORM_PROOF_CONFIG[task.proofForm];
  if (!config) return null;
  const period = getTaskCompletionPeriod(task);
  if (!period) return null;
  const cacheKey = `${task.proofForm}::${task.facilityKey}::${period.start.toISOString()}::${period.end.toISOString()}`;
  if (state.formCompletionCache.has(cacheKey)) return state.formCompletionCache.get(cacheKey);

  const snap = await getDocs(query(collection(db, config.collection), orderBy(config.timeFields[0], 'desc'), limit(600)));
  const facilityKey = normalizeFacilityName(task.facilityName);
  let matchedId = null;
  for (const docSnap of snap.docs) {
    const data = docSnap.data() || {};
    if (config.predicate && !config.predicate(data)) continue;
    const submissionFacility = getSubmissionFacilityKey(data, config.facilityFields);
    if (submissionFacility !== facilityKey) continue;
    const submittedAt = getFirstDateValue(data, config.timeFields);
    if (submittedAt && submittedAt >= period.start && submittedAt <= period.end) {
      matchedId = docSnap.id;
      break;
    }
  }
  state.formCompletionCache.set(cacheKey, matchedId);
  return matchedId;
}

async function hasMatchingFormSubmission(task) {
  return !!(await findMatchingFormSubmission(task));
}

function getTaskCompletionPeriod(task) {
  const due = toDate(task.requiredCompletionAtIso) || toDate(task.createdAtIso);
  if (!due) return null;
  const created = toDate(task.createdAtIso);
  const startsAt = toDate(task.startsAtIso);
  const earliestBase = startsAt || created || due;
  const startOfDay = new Date(earliestBase);
  startOfDay.setHours(0, 0, 0, 0);
  // Never before this task was created — prevents redeployed tasks from matching
  // form submissions that belonged to the original task's time window
  const start = created && startOfDay < created ? created : startOfDay;
  const end = new Date(due);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}

function getVisibleTasksForSelectedPool() {
  const now = Date.now();
  const incompleteTasks = getTasksForSelectedPool()
    .filter((task) => !task.completed)
    .filter((task) => !task.startsAtIso || !(toDate(task.startsAtIso)?.getTime() > now))
    .filter((task) => !task.expiresAfterDue || !(toDate(task.requiredCompletionAtIso)?.getTime() < now));
  const grouped = new Map();
  incompleteTasks.forEach((task) => {
    const key = getTaskSeriesKey(task);
    const list = grouped.get(key) || [];
    list.push(task);
    grouped.set(key, list);
  });
  return Array.from(grouped.values())
    .map(selectVisibleTaskForSeries)
    .filter(Boolean)
    .sort(compareTasks);
}

function getTasksForSelectedPool() {
  const keys = new Set(getSelectedFacilityNames().map(normalizeFacilityName));
  return state.tasks.filter((task) => keys.has(task.facilityKey));
}

function getGlobalFavoriteTasks() {
  const byKey = new Map();
  const selectedKeys = new Set(getSelectedFacilityNames().map(normalizeFacilityName));
  state.tasks
    .filter((task) => task.favorite)
    .filter((task) => selectedKeys.has(task.facilityKey))
    .forEach((task) => {
      const key = getTaskFavoriteKey(task);
      const list = byKey.get(key) || [];
      list.push(task);
      byKey.set(key, list);
    });
  return Array.from(byKey.values()).map((tasks) => {
    const sorted = [...tasks].sort((a, b) => (toDate(b.updatedAtIso)?.getTime() || 0) - (toDate(a.updatedAtIso)?.getTime() || 0));
    const representative = sorted[0];
    const facilityCount = new Set(tasks.map((task) => task.facilityKey || normalizeFacilityName(task.facilityName)).filter(Boolean)).size;
    return {
      ...representative,
      facilityName: facilityCount > 1 ? `${facilityCount} facilities` : representative.facilityName,
    };
  });
}

function compareTasks(a, b) {
  const rankDiff = getTaskDisplayRank(a) - getTaskDisplayRank(b);
  if (rankDiff) return rankDiff;
  const aDue = toDate(a.requiredCompletionAtIso)?.getTime() || Number.MAX_SAFE_INTEGER;
  const bDue = toDate(b.requiredCompletionAtIso)?.getTime() || Number.MAX_SAFE_INTEGER;
  if (aDue !== bDue) return aDue - bDue;
  const urgencyDiff = (URGENCY_RANK[a.urgency] ?? 1) - (URGENCY_RANK[b.urgency] ?? 1);
  if (urgencyDiff) return urgencyDiff;
  return String(a.title || '').localeCompare(String(b.title || ''));
}

function getTaskSeriesKey(task) {
  return String(task.baseTaskId || task.id || [
    task.facilityKey,
    task.title,
    task.proofType,
    task.proofForm,
  ].join('::'));
}

function selectVisibleTaskForSeries(tasks) {
  const sorted = [...tasks].sort((a, b) => {
    const aDue = toDate(a.requiredCompletionAtIso)?.getTime() || Number.MAX_SAFE_INTEGER;
    const bDue = toDate(b.requiredCompletionAtIso)?.getTime() || Number.MAX_SAFE_INTEGER;
    return aDue - bDue;
  });
  const now = new Date();
  const nowMs = now.getTime();
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const tomorrowStart = new Date(todayStart);
  tomorrowStart.setDate(tomorrowStart.getDate() + 1);

  const overdue = sorted
    .filter((task) => {
      const due = toDate(task.requiredCompletionAtIso);
      return due && due.getTime() < nowMs;
    })
    .sort((a, b) => (toDate(b.requiredCompletionAtIso)?.getTime() || 0) - (toDate(a.requiredCompletionAtIso)?.getTime() || 0));
  if (overdue.length) return overdue[0];

  const today = sorted.find((task) => {
    const due = toDate(task.requiredCompletionAtIso);
    return due && due >= todayStart && due < tomorrowStart;
  });
  if (today) return today;

  return sorted.find((task) => {
    const due = toDate(task.requiredCompletionAtIso);
    return due && due >= tomorrowStart;
  }) || sorted[0] || null;
}

function getTaskDisplayRank(task) {
  const due = toDate(task.requiredCompletionAtIso);
  if (!due) return 3;
  const now = new Date();
  if (due.getTime() < now.getTime()) return 0;
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const tomorrowStart = new Date(todayStart);
  tomorrowStart.setDate(tomorrowStart.getDate() + 1);
  if (due >= todayStart && due < tomorrowStart) return 1;
  return 2;
}

function normalizeTask(task) {
  return {
    ...task,
    id: String(task.id || ''),
    baseTaskId: String(task.baseTaskId || ''),
    facilityName: String(task.facilityName || ''),
    facilityKey: String(task.facilityKey || normalizeFacilityName(task.facilityName)),
    title: String(task.title || ''),
    description: String(task.description || ''),
    urgency: ['high', 'medium', 'low'].includes(task.urgency) ? task.urgency : 'medium',
    completed: !!task.completed,
    favorite: !!task.favorite,
    favoriteKey: String(task.favoriteKey || getTaskFavoriteKey(task)),
    proofType: ['none', 'images', 'explanation', 'form'].includes(task.proofType) ? task.proofType : 'none',
    proofForm: String(task.proofForm || ''),
    proof: task.proof && typeof task.proof === 'object' ? task.proof : null,
    minimumPhotos: Math.max(0, Number.parseInt(task.minimumPhotos, 10) || 0),
    startsAtIso: task.startsAtIso || '',
    requiredCompletionAtIso: task.requiredCompletionAtIso || '',
    createdAtIso: task.createdAtIso || getIsoFromTimestamp(task.createdAt) || '',
    updatedAtIso: task.updatedAtIso || getIsoFromTimestamp(task.updatedAt) || '',
  };
}

function getProofLabel(task) {
  if (task.proofType === 'images') {
    const minimum = getMinimumPhotoCount(task);
    return `${minimum} image${minimum === 1 ? '' : 's'} required`;
  }
  if (task.proofType === 'explanation') return 'Explanation required';
  if (task.proofType === 'form') return FORM_PROOF_CONFIG[task.proofForm]?.label || 'Form submission required';
  return 'No proof required';
}

function formatUrgency(value) {
  const normalized = ['high', 'medium', 'low'].includes(value) ? value : 'medium';
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

function formatStartDate(date) {
  return date ? formatDueDate(date) : 'Immediate';
}

function getTaskFavoriteKey(task = {}) {
  if (task.favoriteKey) return String(task.favoriteKey);
  return [
    normalizeFacilityName(task.title),
    normalizeFacilityName(getDescriptionText(task.description)),
    task.proofType || 'none',
    task.proofForm || '',
    String(getMinimumPhotoCount(task)),
    task.repetition?.mode || 'none',
  ].join('::');
}

function hasTaskProof(task = {}) {
  const proof = task.proof && typeof task.proof === 'object' ? task.proof : null;
  if (!proof?.type) return false;
  if (proof.type === 'images') return Array.isArray(proof.photoRefs) && proof.photoRefs.length > 0;
  if (proof.type === 'explanation') return !!String(proof.explanation || '').trim();
  if (proof.type === 'form') return true;
  if (proof.type === 'force') return true;
  return false;
}

function canForceCompleteTask(task = {}) {
  return getAccessMode() === 'supervisor' &&
    !task.completed &&
    task.proofType &&
    task.proofType !== 'none' &&
    !hasTaskProof(task);
}

function getTaskProofHistoryHtml(task) {
  if (!task.completed) return escapeHtml(getProofLabel(task));
  const proof = task.proof && typeof task.proof === 'object' ? task.proof : {};
  if (proof.type === 'images') {
    const refs = Array.isArray(proof.photoRefs) ? proof.photoRefs : [];
    const count = refs.length || getMinimumPhotoCount(task);
    return `<div class="todo-proof-summary">
      <strong>${escapeHtml(`${count} image${count === 1 ? '' : 's'} submitted`)}</strong>
      ${refs.length ? `<span class="todo-proof-image-list">${refs.map((ref, index) => `
        <button type="button" class="todo-proof-image-link" data-todo-proof-image="true" data-todo-proof-task="${escapeHtml(ref?.taskId || task.id)}" data-todo-proof-photo="${escapeHtml(ref?.photoId || '')}">
          ${escapeHtml(`View image ${index + 1}`)}
        </button>
      `).join('')}</span>` : ''}
    </div>`;
  }
  if (proof.type === 'explanation') {
    const explanation = String(proof.explanation || '').trim();
    return `<div class="todo-proof-summary">
      <strong>Explanation submitted</strong>
      ${explanation ? `<span>${escapeHtml(explanation)}</span>` : ''}
    </div>`;
  }
  if (proof.type === 'form') {
    const formKey = proof.form || task.proofForm || '';
    const formLabel = FORM_PROOF_CONFIG[formKey]?.label || 'Required form';
    const submissionId = proof.submissionId || '';
    if (submissionId) {
      return `<div class="todo-proof-summary">
        <button type="button" class="todo-proof-form-link" data-todo-view-submission="${escapeHtml(submissionId)}" data-todo-view-form="${escapeHtml(formKey)}">${escapeHtml(formLabel)}</button>
      </div>`;
    }
    // No saved submission id: the link looks up the matching submission when clicked
    return `<div class="todo-proof-summary">
      <button type="button" class="todo-proof-form-link" data-todo-find-submission="${escapeHtml(task.id)}" data-todo-view-form="${escapeHtml(formKey)}">${escapeHtml(formLabel)}</button>
    </div>`;
  }
  if (proof.type === 'force') {
    const by = proof.submittedBy?.name || proof.submittedBy?.email || 'Supervisor';
    return `<div class="todo-proof-summary">
      <strong>Force completed</strong>
      <span>${escapeHtml(by)} completed this task without proof.</span>
    </div>`;
  }
  return 'N/A';
}

async function openSubmissionViewer(submissionId, formKey) {
  if (!submissionId || !formKey) return;
  const config = FORM_PROOF_CONFIG[formKey];
  if (!config) return;

  // Show the submission the same way the rest of the site does (Operations Dashboard rows and
  // report windows). The plain field list below is only a fallback.
  if (window.poolproOpenSubmissionViewer) {
    try {
      const snap = await getDoc(doc(db, config.collection, submissionId));
      if (!snap.exists()) {
        window.alert('That form submission could not be found.');
        return;
      }
      if (window.poolproOpenSubmissionViewer(formKey, { id: snap.id, ...(snap.data() || {}) })) return;
    } catch (err) {
      console.error('[PoolPro] Submission viewer error:', err);
      window.alert('Unable to load that submission right now.');
      return;
    }
  }

  const modal = document.getElementById('todoSubmissionModal');
  const titleEl = document.getElementById('todoSubmissionTitle');
  const bodyEl = document.getElementById('todoSubmissionBody');
  if (!modal || !titleEl || !bodyEl) return;

  titleEl.textContent = config.label || 'Form Submission';
  bodyEl.innerHTML = '<p class="todo-muted">Loading…</p>';
  modal.classList.remove('hidden');
  modal.setAttribute('aria-hidden', 'false');
  requestAnimationFrame(() => modal.classList.add('visible'));

  try {
    const snap = await getDoc(doc(db, config.collection, submissionId));
    if (!snap.exists()) {
      bodyEl.innerHTML = '<p class="todo-muted">Submission not found.</p>';
      return;
    }
    const data = snap.data() || {};
    const rows = Object.entries(data)
      .filter(([key]) => !['__null', 'poolId', 'facilityId'].includes(key))
      .map(([key, value]) => {
        let display = value;
        if (value && typeof value === 'object' && 'seconds' in value) {
          display = new Date(value.seconds * 1000).toLocaleString();
        } else if (Array.isArray(value)) {
          display = value.join(', ');
        } else if (typeof value === 'object' && value !== null) {
          display = JSON.stringify(value);
        }
        const label = key.replace(/([A-Z])/g, ' $1').replace(/^./, (s) => s.toUpperCase());
        return `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(String(display ?? ''))}</td></tr>`;
      });
    bodyEl.innerHTML = rows.length
      ? `<table class="todo-submission-table"><tbody>${rows.join('')}</tbody></table>`
      : '<p class="todo-muted">No data available.</p>';
  } catch (err) {
    console.error('[PoolPro] Submission viewer error:', err);
    bodyEl.innerHTML = '<p class="todo-muted">Unable to load submission.</p>';
  }
}

async function findAndOpenSubmission(button) {
  const task = state.tasks.find((item) => item.id === button.dataset.todoFindSubmission);
  const formKey = button.dataset.todoViewForm || task?.proofForm || '';
  if (!task || !formKey) return;
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = 'Loading...';
  try {
    const submissionId = await findMatchingFormSubmission({ ...task, proofForm: formKey });
    if (submissionId) {
      openSubmissionViewer(submissionId, formKey);
    } else {
      window.alert('The form submission for this task could not be found.');
    }
  } catch (error) {
    console.error('[PoolPro] Unable to find task submission:', error);
    window.alert('Unable to load that submission right now.');
  } finally {
    button.disabled = false;
    button.textContent = originalText;
  }
}

async function openProofImageFromButton(button) {
  const taskId = button?.dataset.todoProofTask || '';
  const photoId = button?.dataset.todoProofPhoto || '';
  if (!taskId || !photoId) return;
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = 'Loading...';
  try {
    const dataUrl = await getProofImageDataUrl(taskId, photoId);
    showProofImageModal(dataUrl, originalText.trim() || 'Task proof image');
  } catch (error) {
    console.error('[PoolPro] Unable to load task proof image:', error);
    window.alert('Unable to load that proof image right now.');
  } finally {
    button.disabled = false;
    button.textContent = originalText;
  }
}

async function getProofImageDataUrl(taskId, photoId) {
  const metaSnap = await getDoc(doc(db, TASK_MEDIA_COLLECTION, taskId, 'photos', photoId));
  if (!metaSnap.exists()) throw new Error('Proof image metadata was not found.');
  const meta = metaSnap.data() || {};
  const chunksSnap = await getDocs(collection(db, TASK_MEDIA_COLLECTION, taskId, 'photos', photoId, 'chunks'));
  const chunks = chunksSnap.docs
    .map((chunkDoc) => ({
      id: chunkDoc.id,
      index: Number(chunkDoc.data()?.index ?? chunkDoc.id),
      data: String(chunkDoc.data()?.data || ''),
    }))
    .sort((a, b) => a.index - b.index || a.id.localeCompare(b.id));
  const base64 = chunks.map((chunk) => chunk.data).join('');
  if (!base64) throw new Error('Proof image data was not found.');
  return `${meta.dataUrlPrefix || 'data:image/jpeg;base64'},${base64}`;
}

function showProofImageModal(dataUrl, title) {
  const modal = ensureProofImageModal();
  modal.querySelector('.todo-proof-image-modal-title').textContent = title;
  modal.querySelector('.todo-proof-image-preview').src = dataUrl;
  modal.classList.remove('hidden');
  requestAnimationFrame(() => modal.classList.add('visible'));
}

function ensureProofImageModal() {
  let modal = document.getElementById('todoProofImageModal');
  if (modal) return modal;
  modal = document.createElement('div');
  modal.id = 'todoProofImageModal';
  modal.className = 'todo-proof-image-modal hidden';
  modal.innerHTML = `
    <div class="todo-proof-image-card" role="dialog" aria-modal="true" aria-labelledby="todoProofImageTitle">
      <button type="button" class="todo-proof-image-close" aria-label="Close image preview">&times;</button>
      <h2 id="todoProofImageTitle" class="todo-proof-image-modal-title">Task proof image</h2>
      <img class="todo-proof-image-preview" alt="Task proof image">
    </div>
  `;
  const close = () => {
    modal.classList.remove('visible');
    setTimeout(() => {
      if (!modal.classList.contains('visible')) modal.classList.add('hidden');
    }, 320); // after the 0.3s fade-out
  };
  modal.querySelector('.todo-proof-image-close')?.addEventListener('click', close);
  modal.addEventListener('click', (event) => {
    if (event.target === modal) close();
  });
  document.body.appendChild(modal);
  return modal;
}

function getMinimumPhotoCount(task = {}) {
  return Math.max(1, Number.parseInt(task.minimumPhotos, 10) || 1);
}

function syncProofControls() {
  const proofType = els.proofType?.value || 'none';
  const minPhotosField = document.querySelector('.todo-min-photos-field');
  const proofFormField = els.proofForm?.closest('.form-group');
  if (minPhotosField) minPhotosField.classList.toggle('hidden', proofType !== 'images');
  if (proofFormField) proofFormField.classList.toggle('hidden', proofType !== 'form');
}

function getSubmissionFacilityKey(data, fields) {
  for (const field of fields) {
    const value = data?.[field];
    if (value) return normalizeFacilityName(value);
  }
  return '';
}

function getFirstDateValue(data, fields) {
  for (const field of fields) {
    const date = toDate(data?.[field]);
    if (date) return date;
  }
  return null;
}

function getCurrentUserInfo() {
  const session = getStoredLifeguardSession();
  let token = {};
  try {
    token = JSON.parse(localStorage.getItem('loginToken') || 'null') || {};
  } catch (_) {
    token = {};
  }
  const firstName = sessionStorage.getItem('chemlogEmployeeFirstName') || session?.firstName || token.firstName || '';
  const lastName = sessionStorage.getItem('chemlogEmployeeLastName') || session?.lastName || token.lastName || '';
  const email = sessionStorage.getItem('chemlogEmployeeEmail') || session?.email || token.email || auth.currentUser?.email || '';
  const username = sessionStorage.getItem('chemlogEmployeeUsername') || session?.username || token.username || '';
  const homePool = sessionStorage.getItem('chemlogEmployeeHomePool') || session?.homePool || localStorage.getItem('chemlogEmployeeHomePool') || '';
  return {
    name: [firstName, lastName].filter(Boolean).join(' ') || username || email || 'Unknown user',
    firstName,
    lastName,
    email,
    username,
    id: email || username || '',
    homePool,
    accessMode: getAccessMode(),
  };
}

function getStoredLifeguardSession() {
  try {
    const raw = localStorage.getItem(LIFEGUARD_SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function getAccessMode() {
  if (hasFreshSupervisorToken() || localStorage.getItem('ChemLogSupervisor') === 'true') return 'supervisor';
  return normalizeAccessMode(
    sessionStorage.getItem(ACCESS_MODE_STORAGE_KEY) ||
    localStorage.getItem(ACCESS_MODE_STORAGE_KEY) ||
    getStoredLifeguardSession()?.accessMode ||
    sessionStorage.getItem('chemlogRole') ||
    localStorage.getItem('chemlogRole') ||
    'lifeguard'
  );
}

function canManageTasks() {
  const mode = getAccessMode();
  return mode === 'supervisor' || mode === 'manager' || mode === 'poolmanager';
}

function hasFreshSupervisorToken() {
  try {
    const token = JSON.parse(localStorage.getItem('loginToken') || 'null');
    return !!(token?.expires && Date.now() < Number(token.expires) && token?.emailVerified === true);
  } catch (_) {
    return false;
  }
}

function normalizeAccessMode(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'poolmanager' || raw === 'pool_manager' || raw === 'pool manager') return 'manager';
  if (raw === 'gate' || raw === 'gateattendant' || raw === 'gate attendant') return 'attendant';
  if (raw === 'supervisor') return 'supervisor';
  if (raw === 'manager') return 'manager';
  return raw || 'lifeguard';
}

function rememberSelection() {
  try {
    localStorage.setItem(getSelectedPoolStorageKey(), JSON.stringify({
      poolName: getSelectedFacilityNames()[0] || '',
      markets: state.selectedMarkets,
      pools: state.selectedPools,
      expires: getActiveSessionExpiration(),
    }));
  } catch (_) {
    /* ignore */
  }
}

function getRememberedSelection() {
  try {
    const keys = [getSelectedPoolStorageKey(), SELECTED_POOL_KEY_BASE];
    for (const key of keys) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      let parsed = null;
      try {
        parsed = JSON.parse(raw);
      } catch (_) {
        localStorage.removeItem(key);
        continue;
      }
      const expires = Number(parsed?.expires || 0);
      if (!expires || Date.now() >= expires) {
        localStorage.removeItem(key);
        continue;
      }
      const markets = Array.isArray(parsed?.markets) ? parsed.markets.map(String) : [];
      // Older saves only stored a single poolName
      const pools = Array.isArray(parsed?.pools)
        ? parsed.pools.map(String)
        : (String(parsed?.poolName || '').trim() ? [String(parsed.poolName).trim()] : []);
      if (markets.length || pools.length) return { markets, pools };
    }
  } catch (_) {
    /* ignore */
  }
  return { markets: [], pools: [] };
}

function getSelectedPoolStorageKey() {
  const user = getCurrentUserInfo();
  const identity = normalizeFacilityName(user.email || user.username || 'shared');
  return `${SELECTED_POOL_KEY_BASE}:${identity}`;
}

function getActiveSessionExpiration() {
  const expirations = [];
  try {
    const token = JSON.parse(localStorage.getItem('loginToken') || 'null');
    const expires = Number(token?.expires || 0);
    if (expires > Date.now()) expirations.push(expires);
  } catch (_) {
    /* ignore */
  }
  const lifeguardSession = getStoredLifeguardSession();
  const lifeguardExpires = Number(lifeguardSession?.expires || 0);
  if (lifeguardExpires > Date.now()) expirations.push(lifeguardExpires);
  return expirations.length ? Math.min(...expirations) : Date.now() + SELECTED_POOL_FALLBACK_MS;
}

function groupPoolsByMarket(pools) {
  const map = {};
  pools.forEach((pool) => {
    const markets = Array.isArray(pool.markets) ? pool.markets : (pool.market ? [pool.market] : ['Other']);
    const market = markets[0] || 'Other';
    if (!map[market]) map[market] = [];
    map[market].push(pool);
  });
  return Object.keys(map).sort().map((market) => ({
    market,
    pools: map[market].sort((a, b) => getPoolName(a).localeCompare(getPoolName(b))),
  }));
}

function getPoolName(pool) {
  return String(pool?.name || pool?.id || '').trim();
}

function normalizeFacilityName(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function parseDateTimeLocal(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

// ---- Description (rich text, same tools as the Alerts and Reminders message box) ----
function sanitizeDescriptionHtml(rawHtml) {
  const allowedTags = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'OL', 'UL', 'LI', 'DIV', 'P', 'BR', 'SPAN', 'FONT']);
  const template = document.createElement('template');
  template.innerHTML = String(rawHtml || '');
  const cleanNode = (node) => {
    if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent || '');
    if (node.nodeType !== Node.ELEMENT_NODE) return document.createDocumentFragment();
    const fragment = document.createDocumentFragment();
    Array.from(node.childNodes).forEach((child) => fragment.appendChild(cleanNode(child)));
    if (!allowedTags.has(node.tagName)) return fragment;
    const clean = document.createElement(node.tagName.toLowerCase());
    // Font size picker: keep only a plain 1–7 size
    if (node.tagName === 'FONT') {
      const size = node.getAttribute('size') || '';
      if (!/^[1-7]$/.test(size)) return fragment;
      clean.setAttribute('size', size);
    }
    clean.appendChild(fragment);
    return clean;
  };
  const output = document.createElement('div');
  Array.from(template.content.childNodes).forEach((node) => output.appendChild(cleanNode(node)));
  return output.innerHTML.trim();
}

// Older tasks stored plain text; newer ones store formatted HTML
function getDescriptionHtml(value) {
  const text = String(value || '');
  if (!text.trim()) return '';
  if (/<[a-z][\s\S]*>/i.test(text)) return sanitizeDescriptionHtml(text);
  return escapeHtml(text).replace(/\n/g, '<br>');
}

function getDescriptionText(value) {
  const div = document.createElement('div');
  div.innerHTML = getDescriptionHtml(value);
  return (div.textContent || '').replace(/\s+/g, ' ').trim();
}

// ---- Custom repetition dates: one date/time picker per row ----
function addCustomDateRow(value = '') {
  if (!els.customDates) return null;
  const row = document.createElement('div');
  row.className = 'todo-custom-date-row';
  const input = document.createElement('input');
  input.type = 'datetime-local';
  input.className = 'todo-custom-date-input';
  input.value = value;
  input.setAttribute('aria-label', 'Custom date and time');
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'todo-custom-date-remove';
  remove.textContent = '×';
  remove.setAttribute('aria-label', 'Remove this date');
  remove.addEventListener('click', () => {
    row.remove();
    renderScheduledRepetitions();
  });
  row.append(input, remove);
  els.customDates.appendChild(row);
  return input;
}

function resetCustomDateRows(values = []) {
  if (!els.customDates) return;
  els.customDates.innerHTML = '';
  // Blank date boxes only appear when Add is clicked
  values.forEach((value) => addCustomDateRow(value));
}

function getCustomDateInputValues() {
  if (!els.customDates) return [];
  return Array.from(els.customDates.querySelectorAll('.todo-custom-date-input'))
    .map((input) => parseDateTimeLocal(input.value))
    .filter(Boolean);
}

// Every repetition after the first: the Repeat/Number of repetitions schedule plus any custom dates
function getRepeatDates(due, repetition = {}) {
  if (!due) return [];
  const repeats = [];
  if (['daily', 'weekly', 'monthly'].includes(repetition.mode)) {
    const count = Math.max(0, Number.parseInt(repetition.count, 10) || 0);
    for (let i = 1; i <= count; i++) repeats.push(addRepeatInterval(due, repetition.mode, i));
  }
  (repetition.customDates || []).map(toDate).filter(Boolean).forEach((date) => repeats.push(date));
  const seen = new Set();
  return repeats
    .filter((date) => {
      const key = date.getTime();
      if (key === due.getTime() || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a - b);
}

const SCHEDULED_REPETITIONS_SHOWN = 10;
let scheduledRepetitionsExpanded = false;

function renderScheduledRepetitions() {
  const host = els.scheduled;
  if (!host) return;
  const due = parseDateTimeLocal(els.due?.value || '');
  const dates = getRepeatDates(due, {
    mode: els.repeatMode?.value || 'none',
    count: els.repeatCount?.value || 0,
    customDates: getCustomDateInputValues(),
  });
  if (!due) {
    host.innerHTML = '<p class="todo-scheduled-empty">Set the Required Completion Time to see the schedule.</p>';
    return;
  }
  if (!dates.length) {
    host.innerHTML = '<p class="todo-scheduled-empty">No repetitions scheduled.</p>';
    return;
  }
  const shown = scheduledRepetitionsExpanded ? dates : dates.slice(0, SCHEDULED_REPETITIONS_SHOWN);
  const hiddenCount = dates.length - SCHEDULED_REPETITIONS_SHOWN;
  host.innerHTML = `
    <ol class="todo-scheduled-items">
      ${shown.map((date) => `<li>${escapeHtml(date.toLocaleString([], { weekday: 'short', month: '2-digit', day: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit' }))}</li>`).join('')}
    </ol>
    ${hiddenCount > 0 ? `<button type="button" class="todo-scheduled-toggle${scheduledRepetitionsExpanded ? ' is-open' : ''}">${scheduledRepetitionsExpanded ? 'Show fewer' : `Show all ${dates.length}`} <span aria-hidden="true">▾</span></button>` : ''}
  `;
  host.querySelector('.todo-scheduled-toggle')?.addEventListener('click', () => {
    scheduledRepetitionsExpanded = !scheduledRepetitionsExpanded;
    renderScheduledRepetitions();
  });
}

function parseCustomRepeatDates(value) {
  return String(value || '')
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => new Date(line))
    .filter((date) => !Number.isNaN(date.getTime()));
}

function addRepeatInterval(date, mode, multiplier) {
  const next = new Date(date);
  if (mode === 'daily') next.setDate(next.getDate() + multiplier);
  if (mode === 'weekly') next.setDate(next.getDate() + (7 * multiplier));
  if (mode === 'monthly') next.setMonth(next.getMonth() + multiplier);
  return next;
}

function toDate(value) {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value.toDate === 'function') {
    const date = value.toDate();
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function getIsoFromTimestamp(value) {
  return toDate(value)?.toISOString() || '';
}

function toDateTimeLocalInputValue(date) {
  if (!date) return '';
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatDueDate(date) {
  if (!date) return 'No due date';
  return date.toLocaleString([], {
    month: '2-digit',
    day: '2-digit',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function getTimeRemainingLabel(date, complete) {
  if (complete) return 'Complete';
  if (!date) return 'No deadline';
  const diff = date.getTime() - Date.now();
  const absMinutes = Math.round(Math.abs(diff) / 60000);
  const hours = Math.floor(absMinutes / 60);
  const minutes = absMinutes % 60;
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  const label = days ? `${days}d ${remainingHours}h` : (hours ? `${hours}h ${minutes}m` : `${minutes}m`);
  return diff < 0 ? `${label} overdue` : `${label} left`;
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Unable to read file.'));
    reader.readAsDataURL(file);
  });
}

function setFormMessage(message, isError = false) {
  if (!els.formMessage) return;
  els.formMessage.textContent = message || '';
  els.formMessage.classList.toggle('todo-error', !!isError);
  els.formMessage.classList.toggle('todo-success', !!message && !isError);
}

function setProofMessage(message, isError = false) {
  if (!els.proofMessage) return;
  els.proofMessage.textContent = message || '';
  els.proofMessage.classList.toggle('todo-error', !!isError);
  els.proofMessage.classList.toggle('todo-success', !!message && !isError);
}

function wrapTodoTables(root) {
  root.querySelectorAll('table').forEach((table) => {
    if (table.closest('.todo-table-scroll')) return;
    const wrapper = document.createElement('div');
    wrapper.className = 'todo-table-scroll';
    table.parentNode.insertBefore(wrapper, table);
    wrapper.appendChild(table);
    const refresh = () => {
      const hasOverflow = wrapper.scrollWidth > wrapper.clientWidth + 2;
      wrapper.classList.toggle('has-overflow-left', hasOverflow && wrapper.scrollLeft > 2);
      wrapper.classList.toggle('has-overflow-right', hasOverflow && (wrapper.scrollLeft + wrapper.clientWidth) < wrapper.scrollWidth - 2);
    };
    wrapper.addEventListener('scroll', refresh, { passive: true });
    window.addEventListener('resize', refresh, { passive: true });
    requestAnimationFrame(refresh);
  });
}

// ---------- Create Reminder (To Do item -> Alerts and Reminders page) ----------

const ALERT_REMINDER_DRAFT_KEY = 'poolproAlertReminderDraft';
// To Do proof forms -> "Terminate the message if the following is completed" choices
const TODO_PROOF_TO_ALERT_CANCEL = {
  poolChemistry: 'poolChemistryLog',
  chemicalInventory: 'managerialReport',
  cleanlinessOpening: 'cleanlinessReport',
  cleanlinessClosing: 'cleanlinessReport',
  desLogbooks: 'desLogbooks',
  desPreInspection: 'desPreInspection',
};
const ALERT_ROLE_ALIASES = {
  lifeguard: 'lifeguard',
  'life guard': 'lifeguard',
  attendant: 'attendant',
  'gate attendant': 'attendant',
  'pool attendant': 'attendant',
  gate: 'attendant',
  manager: 'poolManager',
  poolmanager: 'poolManager',
  'pool manager': 'poolManager',
  supervisor: 'supervisor',
};

// The Alerts and Reminders page is supervisor-only
function canCreateReminders() {
  return getAccessMode() === 'supervisor';
}

function toAlertRoleKey(value) {
  const raw = String(value || '').trim();
  if (raw === 'poolManager') return raw;
  return ALERT_ROLE_ALIASES[raw.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').toLowerCase()] || '';
}

async function getEmployeesForReminder() {
  const shared = Array.isArray(window.poolProEmployeesData) ? window.poolProEmployeesData : null;
  if (shared?.length) return shared;
  const snap = await getDoc(doc(db, 'settings', 'employees'));
  return snap.exists() && Array.isArray(snap.data().employees) ? snap.data().employees : [];
}

// Every role held by an employee whose home pool is one of these facilities
async function getRolesAtFacilities(facilityNames) {
  const keys = new Set(facilityNames.map(normalizeFacilityName));
  const roles = new Set();
  (await getEmployeesForReminder()).forEach((employee) => {
    if (!keys.has(normalizeFacilityName(employee?.homePool))) return;
    const values = Array.isArray(employee.roles)
      ? employee.roles
      : String(employee.roles || '').split(',');
    [...values, employee.role].map(toAlertRoleKey).filter(Boolean).forEach((role) => roles.add(role));
  });
  return ['lifeguard', 'attendant', 'poolManager', 'supervisor'].filter((role) => roles.has(role));
}

function splitLocalDateTime(date) {
  const value = toDateTimeLocalInputValue(date);
  const [datePart = '', timePart = ''] = value.split('T');
  return { date: datePart, time: timePart.slice(0, 5) };
}

async function createReminderFromTask(taskId, button) {
  if (!canCreateReminders()) return;
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return;
  if (button) button.disabled = true;
  try {
    const facilities = Array.isArray(task.targetFacilities) && task.targetFacilities.length
      ? task.targetFacilities
      : [task.facilityName].filter(Boolean);
    const roles = await getRolesAtFacilities(facilities);

    // Same timing as the To Do item
    const start = splitLocalDateTime(toDate(task.startsAtIso) || toDate(task.createdAtIso) || new Date());
    const end = splitLocalDateTime(toDate(task.requiredCompletionAtIso) || new Date());

    const cancelFormKey = task.proofType === 'form' ? (TODO_PROOF_TO_ALERT_CANCEL[task.proofForm] || '') : '';
    const notices = ['Filled in from the To Do List item. Review the settings, then deploy.'];
    if (!roles.length) notices.push('No employees were found at the selected facilities, so every role is selected.');
    if (task.proofType === 'form' && !cancelFormKey) {
      notices.push(`"${FORM_PROOF_CONFIG[task.proofForm]?.label || 'The required form'}" can't end a reminder, so no termination form is set.`);
    }

    const draft = {
      type: 'reminder',
      startDate: start.date,
      startTime: start.time,
      endDate: end.date,
      endTime: end.time,
      repeat: 'None',
      roles,
      excludedEmployees: [],
      excludedFacilities: [],
      cancelFormKey,
      cancelPeriod: cancelFormKey ? 'since-posted' : '',
      continueUntilComplete: !!cancelFormKey,
      html: `<div>Complete the following To Do List item: ${escapeHtml(task.title || 'Untitled Task')}</div>`,
      notice: notices.join(' '),
    };
    sessionStorage.setItem(ALERT_REMINDER_DRAFT_KEY, JSON.stringify(draft));
    window.location.href = '../alerts/alerts.html';
  } catch (error) {
    console.error('[PoolPro] Unable to create a reminder from this task:', error);
    setFormMessage('Unable to create a reminder right now. Check the console.', true);
    if (button) button.disabled = false;
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

window.addEventListener('beforeunload', () => {
  if (typeof state.unsubscribeTasks === 'function') state.unsubscribeTasks();
});
