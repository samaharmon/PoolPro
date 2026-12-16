import { db, doc, getDoc, setDoc, getDocs, collection, addDoc, deleteDoc, getPools, listenPools, savePoolDoc, deletePoolDoc } from '../firebase.js';
 
let poolsCache = [];
let currentPoolId = '';
let poolsListenerStarted = false;
let activePoolLoadToken = 0;
let editorSaveInProgress = false;
let cleanlinessQuestionBank = [];
let pendingCleanlinessPoolUpdates = new Map();

let currentEditorMode = window.currentEditorMode ?? null;
window.currentEditorMode = currentEditorMode;

// Safety alias in case any older inline handler references the typo:
window.CurrentEditorMide = window.currentEditorMode;

// ---- Per-sanitation rule state ----
const SANITATION_METHODS = ['bleach', 'granular', 'tablet', 'off'];
const PH_RULE_METHODS = ['muriaticAcid', 'noChanges'];
const DEFAULT_PH_RULE_METHOD = 'muriaticAcid';
const SUPPLY_SECTIONS = [
  {
    label: 'Pool Chemistry Supplies',
    items: [
      { id: 'r001_reagent', label: 'R-001 reagent (DPD reagent 1)' },
      { id: 'r002_reagent', label: 'R-002 reagent (DPD reagent 2)' },
      { id: 'r004_reagent', label: 'R-004 reagent (pH indicator)' },
    ],
  },
  {
    label: 'First Aid Supplies',
    items: [
      { id: 'bandaids', label: 'Bandaids' },
      { id: 'gauze', label: 'Gauze' },
      { id: 'roller_bandages', label: 'Roller bandages' },
      { id: 'sanitation_wipes', label: 'Sanitation wipes' },
      { id: 'sting_relief', label: 'Sting relief' },
      { id: 'antibiotic_gel', label: 'Antibiotic gel' },
      { id: 'disposable_gloves', label: 'Disposable gloves' },
    ],
  },
  {
    label: 'Cleaning Supplies',
    items: [
      { id: 'toilet_paper', label: 'Toilet paper' },
      { id: 'paper_towels', label: 'Paper towels' },
      { id: 'black_trash_bags', label: 'Black trash bags' },
      { id: 'clear_trash_bags', label: 'Clear trash bags' },
      { id: 'disinfectant_spray', label: 'Disinfectant spray' },
      { id: 'glass_cleaner', label: 'Glass cleaner' },
      { id: 'scrub_pads', label: 'Scrub pads' },
      { id: 'hand_soap', label: 'Hand soap' },
      { id: 'toilet_bowl_cleaner', label: 'Toilet bowl cleaner' },
    ],
  },
];
const CLEANLINESS_REPORT_QUESTION_TYPES = [
  { id: 'deck', label: 'Deck photos', instructions: 'Submit clear photos showing the full deck area.', minPhotos: 2 },
  { id: 'pool', label: 'Pool photos', instructions: 'Submit clear photos showing the pool water and surrounding edge.', minPhotos: 2 },
  { id: 'skimmers', label: 'Skimmer photos', instructions: 'Submit photos of the skimmer baskets and skimmer areas.', minPhotos: 2 },
  { id: 'damaged', label: 'Damaged equipment photos and notes', instructions: 'Document any damaged, unsafe, or missing equipment.', minPhotos: 0 },
  { id: 'bleachFeeders', label: 'Bleach feeder photos', instructions: 'Submit photos of each bleach feeder.', minPhotos: 1 },
  { id: 'desLogbooks', label: 'DES logbook photos', instructions: 'Submit photos where the whole DES logbook page is clearly visible.', minPhotos: 0 },
  { id: 'fillLines', label: 'Fill line photos', instructions: 'Submit photos showing pool fill line conditions.', minPhotos: 0 },
  { id: 'otherNotes', label: 'Other notes', instructions: 'Add any other notes that should be included with this report.', minPhotos: 0 },
];
const CLEANLINESS_REPORT_SETTINGS_DOC_ID = 'cleanlinessReport';
const CLEANLINESS_REPORT_SHIFTS = [
  { key: 'opening', label: 'Opening Shift' },
  { key: 'closing', label: 'Closing Shift' },
];
const CLEANLINESS_BUILT_IN_IDS = new Set(CLEANLINESS_REPORT_QUESTION_TYPES.map((item) => item.id));

// ruleStateByPool[poolIndex] = { bleach: { ph:{}, cl:{} }, granular: { ph:{}, cl:{} }, tablet: { ph:{}, cl:{} }, off: { ph:{}, cl:{} } }
const ruleStateByPool = {};

// ---------- Rockbridge preset handling ----------

const ROCKBRIDGE_PRESET_STORAGE_KEY = 'chemlog_rockbridge_preset_v1';
const RULE_RESPONSE_SELECTOR = '.ruleResponse';
const ALLOWED_RULE_TAGS = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'BR']);

function escapeHtmlUnsafe(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showMessage(message, type = 'info') {
  // Pinned to the top of the browser window (not the page) so it's always visible, wherever the user has scrolled.
  let messageEl = document.getElementById('editorMessage');
  if (!messageEl) {
    messageEl = document.createElement('div');
    messageEl.id = 'editorMessage';
    messageEl.className = 'editor-message';
    messageEl.setAttribute('role', 'status');
    messageEl.setAttribute('aria-live', 'polite');
  }
  if (messageEl.parentNode !== document.body) document.body.appendChild(messageEl);

  const normalizedType = type === true ? 'error' : (type || 'info');
  messageEl.textContent = String(message || '');
  messageEl.dataset.type = normalizedType;
  messageEl.classList.add('visible');

  clearTimeout(showMessage.hideTimer);
  showMessage.hideTimer = window.setTimeout(() => {
    messageEl.classList.remove('visible');
  }, 5000);
}

function getResponseFields(block, poolIndex) {
  return block.querySelectorAll(`${RULE_RESPONSE_SELECTOR}[id^="pool${poolIndex}_"]`);
}

function getRuleContent(field) {
  if (!field) return '';
  if (field.getAttribute('contenteditable') !== null) return field.innerHTML.trim();
  return (field.value || '').trim();
}

function setRuleContent(field, html) {
  const safeHtml = sanitizeRuleMarkup(html);
  if (field.getAttribute('contenteditable') !== null) {
    field.innerHTML = safeHtml;
  } else {
    field.value = safeHtml;
  }
}

function sanitizeRuleMarkup(inputHtml) {
  if (!inputHtml) return '';
  const root = document.createElement('div');
  root.innerHTML = String(inputHtml);

  const cleanNode = (node) => {
    if (node.nodeType === Node.TEXT_NODE) return escapeHtmlUnsafe(node.textContent || '');
    if (node.nodeType !== Node.ELEMENT_NODE) return '';

    const tag = node.tagName.toUpperCase();
    if (!ALLOWED_RULE_TAGS.has(tag)) {
      const inner = Array.from(node.childNodes).map(cleanNode).join('');
      if (tag === 'DIV' || tag === 'P' || tag === 'LI') return `${inner}<br>`;
      return inner;
    }

    if (tag === 'BR') return '<br>';
    const inner = Array.from(node.childNodes).map(cleanNode).join('');
    const normalized = tag === 'B' ? 'strong' : tag === 'I' ? 'em' : tag.toLowerCase();
    return `<${normalized}>${inner}</${normalized}>`;
  };

  return Array.from(root.childNodes).map(cleanNode).join('');
}

/**
 * Read the current metadata + rule tables from the editor and, if the
 * pool name is "Rockbridge", store them in localStorage so they can be
 * used as defaults for any *new* pools that get created later.
 */
function captureRockbridgePresetIfNeeded() {
  const nameInput = document.getElementById('editorPoolName');
  if (!nameInput) return;

  const poolName = (nameInput.value || '').trim();
  if (poolName !== 'Rockbridge') return;

  const numPoolsSelect = document.getElementById('editorNumPools');
  const marketCheckboxes = document.querySelectorAll('input[name="editorMarket"]');

  const preset = {
    metadata: {
      numPools: numPoolsSelect ? Number(numPoolsSelect.value || 2) : 2,
      markets: Array.from(marketCheckboxes)
        .filter(cb => cb.checked)
        .map(cb => cb.value),
    },
    rulesByPoolIndex: {},
  };

  // Capture all rules from each pool rule block
  document.querySelectorAll('.pool-rule-block').forEach(block => {
    const poolIndex = block.dataset.poolIndex;
    if (!poolIndex) return;

    const poolRules = { ph: {}, cl: {} };
    const autoControllerCheckbox = block.querySelector('.pool-auto-controller-checkbox');
    const weeklyBackwashCheckbox = block.querySelector('.pool-weekly-backwash-checkbox');
    const chemPhotosCheckbox = block.querySelector('.pool-chem-photo-checkbox');

    getResponseFields(block, poolIndex).forEach((area) => {
      const typeKey = area.id.includes('_ph_') ? 'ph' : 'cl';
      const key = area.id.replace(`pool${poolIndex}_${typeKey}_`, '');
      const levelSelect = document.getElementById(`${area.id}_level`);

      poolRules[typeKey][key] = {
        response: sanitizeRuleMarkup(getRuleContent(area)),
        concernLevel: levelSelect ? levelSelect.value : 'none',
      };
    });

    poolRules.autoController = !!autoControllerCheckbox?.checked;
    poolRules.requiresWeeklyBackwashing = weeklyBackwashCheckbox?.checked !== false;
    poolRules.requiresChemPhotos = !!chemPhotosCheckbox?.checked;

    preset.rulesByPoolIndex[poolIndex] = poolRules;
  });

  try {
    localStorage.setItem(
      ROCKBRIDGE_PRESET_STORAGE_KEY,
      JSON.stringify(preset)
    );
    // console.log('Rockbridge preset updated', preset);
  } catch (err) {
    console.error('Unable to save Rockbridge preset', err);
  }
}

/**
 * Apply the last-saved Rockbridge preset to the editor while in
 * "Add new pool" mode.  Pool name is intentionally reset to "New Pool"
 * so you don't accidentally create another Rockbridge.
 */
function applyRockbridgePresetToNewPool() {
  let raw = null;
  try {
    raw = localStorage.getItem(ROCKBRIDGE_PRESET_STORAGE_KEY);
  } catch {
    raw = null;
  }
  if (!raw) return;

  let preset;
  try {
    preset = JSON.parse(raw);
  } catch {
    return;
  }

  const nameInput = document.getElementById('editorPoolName');
  const numPoolsSelect = document.getElementById('editorNumPools');
  const marketCheckboxes = document.querySelectorAll('input[name="editorMarket"]');

  // Always reset the name to something generic for a new pool
  if (nameInput) {
    nameInput.value = 'New Pool';
  }
  if (numPoolsSelect && preset.metadata && preset.metadata.numPools) {
    numPoolsSelect.value = String(preset.metadata.numPools);
  }

  // Markets
  if (preset.metadata && Array.isArray(preset.metadata.markets)) {
    const set = new Set(preset.metadata.markets);
    marketCheckboxes.forEach(cb => {
      cb.checked = set.has(cb.value);
    });
  }

  // Rules for each pool index (1, 2, etc.)
  if (!preset.rulesByPoolIndex) return;

  Object.entries(preset.rulesByPoolIndex).forEach(([poolIndex, rules]) => {
    const autoControllerCheckbox = document.querySelector(`.pool-rule-block[data-pool-index="${poolIndex}"] .pool-auto-controller-checkbox`);
    if (autoControllerCheckbox) autoControllerCheckbox.checked = !!rules.autoController;
    const weeklyBackwashCheckbox = document.querySelector(`.pool-rule-block[data-pool-index="${poolIndex}"] .pool-weekly-backwash-checkbox`);
    if (weeklyBackwashCheckbox) weeklyBackwashCheckbox.checked = rules.requiresWeeklyBackwashing !== false;
    const chemPhotosCheckbox = document.querySelector(`.pool-rule-block[data-pool-index="${poolIndex}"] .pool-chem-photo-checkbox`);
    if (chemPhotosCheckbox) chemPhotosCheckbox.checked = !!rules.requiresChemPhotos;
    ['ph', 'cl'].forEach(typeKey => {
      const group = rules[typeKey] || {};
      Object.entries(group).forEach(([key, rule]) => {
        const responseField = document.getElementById(
          `pool${poolIndex}_${typeKey}_${key}`
        );
        const levelSelect = document.getElementById(
          `pool${poolIndex}_${typeKey}_${key}_level`
        );

        if (responseField && typeof rule.response === 'string') {
          setRuleContent(responseField, rule.response);
        }
        if (levelSelect && rule.concernLevel) {
          levelSelect.value = rule.concernLevel;
        }
      });
    });
  });
}


function createEmptyMethodRules() {
  return { ph: {}, cl: {} };
}

function createEmptyPhMethodRules() {
  return { ph: {} };
}

function createEmptyPhMethods() {
  return Object.fromEntries(
    PH_RULE_METHODS.map(method => [method, createEmptyPhMethodRules()])
  );
}

function getActivePhMethod(block) {
  const activeTab = block?.querySelector('.ph-rule-tabs .ph-rule-tab.active[data-ph-method]');
  const method = activeTab?.dataset.phMethod || block?.dataset.activePhMethod || DEFAULT_PH_RULE_METHOD;
  return PH_RULE_METHODS.includes(method) ? method : DEFAULT_PH_RULE_METHOD;
}

function getSanitationMethodTabs(block) {
  const clWrapper = block?.querySelector('.rules-table.cl-table')?.closest('.table-wrapper');
  const tabsRoot = clWrapper?.querySelector('.sanitation-tabs') || block?.querySelector('.sanitation-tabs');
  return Array.from(tabsRoot?.querySelectorAll('.sanitation-tab[data-method]') || []);
}

function getActiveSanitationMethod(block) {
  const activeTab = getSanitationMethodTabs(block).find((tab) => tab.classList.contains('active'));
  const method = activeTab?.dataset.method || block?.dataset.activeMethod || 'bleach';
  return SANITATION_METHODS.includes(method) ? method : 'bleach';
}

function updateSanitationTabVisuals(block, activeMethod) {
  const normalizedMethod = SANITATION_METHODS.includes(activeMethod) ? activeMethod : 'bleach';
  getSanitationMethodTabs(block).forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.method === normalizedMethod);
  });
}

function cloneRuleMap(ruleMap = {}) {
  return JSON.parse(JSON.stringify(ruleMap || {}));
}

function getPhMethodsFromDoc(source = {}) {
  const sharedPh = {
    ...SANITATION_METHODS.reduce((acc, method) => ({
      ...acc,
      ...(source[method]?.ph || {}),
    }), {}),
    ...(source.ph || {}),
  };

  return Object.fromEntries(
    PH_RULE_METHODS.map((method) => {
      const hasPhMethod = !!source.phMethods?.[method];
      const directPh = source.phMethods?.[method]?.ph || {};
      return [
        method,
        { ph: cloneRuleMap(hasPhMethod ? directPh : sharedPh) },
      ];
    })
  );
}

function getOrCreatePoolRuleState(poolIndex) {
  if (!ruleStateByPool[poolIndex]) {
    ruleStateByPool[poolIndex] = {
      phMethods: createEmptyPhMethods(),
      bleach: createEmptyMethodRules(),
      granular: createEmptyMethodRules(),
      tablet: createEmptyMethodRules(),
      off: createEmptyMethodRules(),
    };
  } else if (!ruleStateByPool[poolIndex].phMethods) {
    ruleStateByPool[poolIndex].phMethods = getPhMethodsFromDoc(ruleStateByPool[poolIndex]);
  }
  return ruleStateByPool[poolIndex];
}

/**
 * Read the currently visible textareas + Concern dropdowns for a block
 * into ruleStateByPool[poolIndex][method].
 */
function captureRulesFromBlock(block, method) {
  const poolIndex = block.dataset.poolIndex;
  const state = getOrCreatePoolRuleState(poolIndex);
  const activePhMethod = getActivePhMethod(block);
  const activeClMethod = method || getActiveSanitationMethod(block);

  const methodRules = { ph: {}, cl: {} };

  getResponseFields(block, poolIndex).forEach((area) => {
    const typeKey = area.id.includes('_ph_') ? 'ph' : 'cl';
    const key = area.id.replace(`pool${poolIndex}_${typeKey}_`, '');
    const levelSelect = document.getElementById(`${area.id}_level`);
    methodRules[typeKey][key] = {
      response: sanitizeRuleMarkup(getRuleContent(area)),
      concernLevel: levelSelect ? levelSelect.value : 'none',
    };
  });

  if (!state.phMethods) state.phMethods = createEmptyPhMethods();
  if (!state.phMethods[activePhMethod]) state.phMethods[activePhMethod] = createEmptyPhMethodRules();
  state.phMethods[activePhMethod].ph = cloneRuleMap(methodRules.ph);

  // Chlorine rules remain method-specific.
  if (!state[activeClMethod]) state[activeClMethod] = createEmptyMethodRules();
  state[activeClMethod].cl = cloneRuleMap(methodRules.cl);

  const defaultPh = state.phMethods[DEFAULT_PH_RULE_METHOD]?.ph || {};
  SANITATION_METHODS.forEach((m) => {
    if (!state[m]) state[m] = createEmptyMethodRules();
    state[m].ph = cloneRuleMap(defaultPh);
  });
}

/**
 * Push one method’s rules from ruleStateByPool back into the DOM
 * for a single pool block.
 */
function showRulesForMethod(block, method) {
  const poolIndex = block.dataset.poolIndex;
  const state = getOrCreatePoolRuleState(poolIndex);
  const activeMethod = SANITATION_METHODS.includes(method) ? method : 'bleach';

  // If switching to granular or tablet and their Cl rules are empty,
  // clone bleach Cl rules so the user never sees a blank Cl section by default.
  if (activeMethod === 'granular' || activeMethod === 'tablet') {
    const bleach     = state.bleach   || createEmptyMethodRules();
    const methodData = state[activeMethod]  || createEmptyMethodRules();

    const methodCl = methodData.cl || {};
    const hasAnyCl = Object.values(methodCl).some(
      (rule) =>
        rule &&
        typeof rule.response === 'string' &&
        rule.response.trim() !== ''
    );

    if (!hasAnyCl && bleach.cl) {
      methodData.cl = JSON.parse(JSON.stringify(bleach.cl));
      state[activeMethod] = methodData;
    }
  }

  const methodState = state[activeMethod] || createEmptyMethodRules();
  const activePhMethod = getActivePhMethod(block);
  const phRules = state.phMethods?.[activePhMethod]?.ph || methodState.ph || {};
  applyRuleToInputs(block, { ph: phRules, cl: methodState.cl || {} });
  block.dataset.activeMethod = activeMethod;
  updateSanitationTabVisuals(block, activeMethod);
}

function showRulesForPhMethod(block, phMethod) {
  const poolIndex = block.dataset.poolIndex;
  const state = getOrCreatePoolRuleState(poolIndex);
  if (!state.phMethods?.[phMethod]) {
    state.phMethods[phMethod] = createEmptyPhMethodRules();
  }

  const activeClMethod = getActiveSanitationMethod(block);
  const clRules = state[activeClMethod]?.cl || {};
  const phRules = state.phMethods[phMethod]?.ph || {};
  applyRuleToInputs(block, { ph: phRules, cl: clRules });
  block.dataset.activePhMethod = phMethod;
}

const poolRuleContainerSelector = '#poolRuleBlocks .pool-rule-block';

function setModeButtonsActive(mode) {
  const addBtn = document.getElementById('editorModeAdd');
  const editBtn = document.getElementById('editorModeEdit');
  if (!addBtn || !editBtn) return;

  addBtn.classList.toggle('active', mode === 'add');
  editBtn.classList.toggle('active', mode === 'edit');
}

function showEditorDetails() {
  const poolMetadataSection = document.getElementById('poolMetadataSection');
  const ruleEditorSection = document.getElementById('ruleEditorSection');
  if (poolMetadataSection) poolMetadataSection.style.display = '';
  if (ruleEditorSection) ruleEditorSection.style.display = '';
}

function removeDuplicateRuleHeaderControls() {
  document.querySelectorAll('.pool-rule-header').forEach((header) => {
    const duplicateTitle = Array.from(header.querySelectorAll('h4')).find((h4) => !h4.classList.contains('pool-rule-title'));
    if (duplicateTitle) duplicateTitle.remove();

    const duplicateTabs = header.querySelector('.sanitation-tabs');
    if (duplicateTabs) duplicateTabs.remove();
  });
}

 
function removePoolShapeGallonage() {
  const stale = document.getElementById('poolShapeGallonage');
  if (stale?.parentElement) {
    stale.parentElement.removeChild(stale);
  }
}

function getPoolName(pool) {
  return pool?.name || pool?.poolName || pool?.id || '';
}
 
function renderSelectOptions(selectEl, pools) {
  if (!selectEl) return;
  const previous = selectEl.value;
  selectEl.innerHTML = '<option value="">Choose an existing facility to edit</option>';

  // Group pools by market (matching chem.html Pool Location style)
  const marketMap = {};
  pools.forEach(pool => {
    const markets = Array.isArray(pool.markets) ? pool.markets
      : (pool.market ? [pool.market] : ['Other']);
    const primary = markets[0] || 'Other';
    if (!marketMap[primary]) marketMap[primary] = [];
    marketMap[primary].push(pool);
  });

  Object.keys(marketMap).sort().forEach(market => {
    const group = document.createElement('optgroup');
    group.label = market;
    marketMap[market].sort((a, b) => getPoolName(a).localeCompare(getPoolName(b))).forEach(pool => {
      const option = document.createElement('option');
      option.value = pool.id;
      option.textContent = getPoolName(pool);
      group.appendChild(option);
    });
    selectEl.appendChild(group);
  });

  if (previous && selectEl.querySelector(`option[value="${previous}"]`)) {
    selectEl.value = previous;
  }
}
 
function updateGlobalPoolOptions(pools) {
  const poolLocationSelect = document.getElementById('poolLocation'); // ChemLog form
  const poolFilterSelect   = document.getElementById('poolFilter');   // dashboard filter
  const guardPoolSelect    = document.getElementById('guardPool');    // lifeguard signup

  const applyOptions = (selectEl, placeholderText) => {
    if (!selectEl) return;

    const prev = selectEl.value;
    const placeholder = placeholderText || 'Select a pool.';

    selectEl.innerHTML = `<option value="">${placeholder}</option>`;

    pools.forEach((pool) => {
      const name = getPoolName(pool);
      if (!name) return;

      const option = document.createElement('option');
      option.value = name;
      option.textContent = name;
      selectEl.appendChild(option);
    });

    if (prev && selectEl.querySelector(`option[value="${prev}"]`)) {
      selectEl.value = prev;
    }
  };

  applyOptions(poolLocationSelect, 'Select a pool.');
  applyOptions(poolFilterSelect, 'All pools');
  applyOptions(guardPoolSelect, 'Select your home pool');
}
 
function startPoolListener() {
  if (poolsListenerStarted) return;
  poolsListenerStarted = true;
  listenPools((pools) => {
    poolsCache = pools;
    renderSelectOptions(document.getElementById('editorPoolSelect'), pools);
    updateGlobalPoolOptions(pools);
   });
 }
 

function setBlockEnabled(block, enabled) {
  const ruleInputs = block.querySelectorAll(`.rules-table ${RULE_RESPONSE_SELECTOR}, .rules-table select`);
  ruleInputs.forEach((el) => {
    if (el.matches('select')) {
      el.disabled = !enabled;
      return;
    }
    if (el.isContentEditable || el.getAttribute('contenteditable') !== null) {
      el.setAttribute('contenteditable', enabled ? 'true' : 'false');
      el.classList.toggle('readonly-editor', !enabled);
    } else {
      el.disabled = !enabled;
    }
  });

  // Also enable/disable the pool name input in the header
  const nameInput = block.querySelector('.pool-name-input');
  if (nameInput) nameInput.disabled = !enabled;
  const autoControllerCheckbox = block.querySelector('.pool-auto-controller-checkbox');
  if (autoControllerCheckbox) autoControllerCheckbox.disabled = !enabled;
  const weeklyBackwashCheckbox = block.querySelector('.pool-weekly-backwash-checkbox');
  if (weeklyBackwashCheckbox) weeklyBackwashCheckbox.disabled = !enabled;
  const chemPhotosCheckbox = block.querySelector('.pool-chem-photo-checkbox');
  if (chemPhotosCheckbox) chemPhotosCheckbox.disabled = !enabled;

  // add overlay class to the rules-table region and checkbox toggles in header
  block.querySelectorAll('.rules-table').forEach(tbl => {
    tbl.classList.toggle('overlay-disabled', !enabled);
  });
  block.querySelectorAll('.pool-rule-option-toggle').forEach(t => {
    t.classList.toggle('overlay-disabled', !enabled);
  });

  block.classList.toggle('is-saved-mode', !enabled);
  block.dataset.isEditing = enabled ? 'true' : 'false';
  block.querySelectorAll('.formatting-toolbar .format-btn').forEach((btn) => {
    btn.disabled = !enabled;
  });
}
 
function setMetadataEnabled(enabled) {
  const metadataSection = document.getElementById('poolMetadataSection');
  if (!metadataSection) return;

  const fields = [
    document.getElementById('editorPoolName'),
    document.getElementById('editorNumPools'),
    document.getElementById('editorStaffSize'),
    ...document.querySelectorAll('input[name="editorMarket"]'),
  ];

  fields.forEach((el) => {
    if (el) el.disabled = !enabled;
  });

  metadataSection.classList.toggle('overlay-disabled', !enabled);
}

function getDefaultSupplyInfo() {
  return Object.fromEntries(
    SUPPLY_SECTIONS.flatMap((section) => section.items).map((item) => [
      item.id,
      { enabled: true, type: '', types: [] },
    ])
  );
}

function normalizeSupplyTypeList(setting = {}) {
  const rawTypes = Array.isArray(setting.types) ? setting.types : [];
  const values = [...rawTypes, setting.type]
    .map((value) => String(value || '').trim())
    .filter(Boolean);
  return [...new Set(values)];
}

function normalizeSupplyInfo(source = {}) {
  const defaults = getDefaultSupplyInfo();
  Object.keys(defaults).forEach((itemId) => {
    const existing = source?.[itemId] || {};
    const types = normalizeSupplyTypeList(existing);
    const selectedType = (existing.type || '').toString().trim();
    defaults[itemId] = {
      enabled: existing.enabled !== false,
      type: selectedType && types.includes(selectedType) ? selectedType : (types[0] || ''),
      types,
    };
  });
  return defaults;
}

function getAllSupplyEditorItems() {
  return SUPPLY_SECTIONS.flatMap((section) =>
    section.items.map((item) => ({ ...item, section: section.label }))
  );
}

function getSupplyTypeEditorElements() {
  return {
    action: document.getElementById('supplyTypeEditorAction'),
    supply: document.getElementById('supplyTypeEditorSupply'),
    fields: document.getElementById('supplyTypeEditorFields'),
    save: document.getElementById('supplyTypeEditorSave'),
    message: document.getElementById('supplyTypeEditorMessage'),
  };
}

function setSupplyTypeEditorMessage(message = '', type = '') {
  const { message: messageEl } = getSupplyTypeEditorElements();
  if (!messageEl) return;
  messageEl.textContent = message;
  messageEl.classList.toggle('error', type === 'error');
  messageEl.classList.toggle('success', type === 'success');
}

function getSupplyTypeSelect(itemId) {
  return Array.from(document.querySelectorAll('.supply-info-type'))
    .find((select) => select.dataset.supplyType === itemId) || null;
}

function typeOptionsHtml(types, selectedType = '') {
  const options = ['<option value="">Type</option>'];
  types.forEach((type) => {
    options.push(`<option value="${escapeHtmlUnsafe(type)}" ${type === selectedType ? 'selected' : ''}>${escapeHtmlUnsafe(type)}</option>`);
  });
  return options.join('');
}

function updateSupplyTypeSelect(itemId, setting) {
  const select = getSupplyTypeSelect(itemId);
  if (!select) return;
  const types = normalizeSupplyTypeList(setting);
  const selectedType = types.includes(setting.type) ? setting.type : (types[0] || '');
  select.innerHTML = typeOptionsHtml(types, selectedType);
  select.value = selectedType;
}

function populateSupplyTypeEditorSupplyOptions(selectedSupplyId = '') {
  const { supply } = getSupplyTypeEditorElements();
  if (!supply) return;
  const selected = selectedSupplyId || supply.value;
  supply.innerHTML = '';
  SUPPLY_SECTIONS.forEach((section) => {
    const group = document.createElement('optgroup');
    group.label = section.label;
    section.items.forEach((item) => {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.label;
      group.appendChild(option);
    });
    supply.appendChild(group);
  });
  const allIds = getAllSupplyEditorItems().map((item) => item.id);
  supply.value = allIds.includes(selected) ? selected : (allIds[0] || '');
}

function renderSupplyTypeEditorFields() {
  const { action, supply, fields } = getSupplyTypeEditorElements();
  if (!action || !supply || !fields) return;
  const info = collectSupplyInfo();
  const setting = info[supply.value] || { type: '', types: [] };
  const types = normalizeSupplyTypeList(setting);
  fields.innerHTML = '';
  setSupplyTypeEditorMessage('');

  if (action.value === 'add') {
    fields.innerHTML = `
      <label class="supply-type-editor-field">
        <span>New Type</span>
        <input type="text" id="supplyTypeEditorValue" class="adjustment-feedback" autocomplete="off">
      </label>
    `;
    return;
  }

  if (action.value === 'edit') {
    fields.innerHTML = `
      <label class="supply-type-editor-field">
        <span>Current Type</span>
        <select id="supplyTypeEditorExisting" class="adjustment-feedback" ${types.length ? '' : 'disabled'}>
          ${types.length
            ? types.map((type) => `<option value="${escapeHtmlUnsafe(type)}" ${type === setting.type ? 'selected' : ''}>${escapeHtmlUnsafe(type)}</option>`).join('')
            : '<option value="">No types</option>'}
        </select>
      </label>
      <label class="supply-type-editor-field">
        <span>Edited Type</span>
        <input type="text" id="supplyTypeEditorValue" class="adjustment-feedback" autocomplete="off" value="${escapeHtmlUnsafe(types.includes(setting.type) ? setting.type : (types[0] || ''))}">
      </label>
    `;
    const existingSelect = document.getElementById('supplyTypeEditorExisting');
    const valueInput = document.getElementById('supplyTypeEditorValue');
    existingSelect?.addEventListener('change', () => {
      if (valueInput) valueInput.value = existingSelect.value;
    });
  }
}

function setupSupplyTypeEditorEvents() {
  const { action, supply, save } = getSupplyTypeEditorElements();
  if (!action || !supply || !save || save.dataset.bound === 'true') return;
  save.dataset.bound = 'true';
  action.addEventListener('change', renderSupplyTypeEditorFields);
  supply.addEventListener('change', renderSupplyTypeEditorFields);
  save.addEventListener('click', saveSupplyTypeEditorChange);
}

function renderSupplyTypeEditorControls() {
  populateSupplyTypeEditorSupplyOptions();
  setupSupplyTypeEditorEvents();
  renderSupplyTypeEditorFields();
}

async function saveSupplyTypeEditorChange() {
  const { action, supply } = getSupplyTypeEditorElements();
  if (!action || !supply?.value) return;

  const info = collectSupplyInfo();
  const itemId = supply.value;
  const setting = info[itemId] || { enabled: true, type: '', types: [] };
  const types = normalizeSupplyTypeList(setting);

  if (action.value === 'add') {
    const newType = document.getElementById('supplyTypeEditorValue')?.value?.trim() || '';
    if (!newType) {
      setSupplyTypeEditorMessage('Enter a type to add.', 'error');
      return;
    }
    if (types.includes(newType)) {
      setSupplyTypeEditorMessage('That type already exists for this supply.', 'error');
      return;
    }
    setting.types = [...types, newType];
    setting.type = newType;
  } else if (action.value === 'edit') {
    const oldType = document.getElementById('supplyTypeEditorExisting')?.value?.trim() || '';
    const newType = document.getElementById('supplyTypeEditorValue')?.value?.trim() || '';
    if (!oldType || !newType) {
      setSupplyTypeEditorMessage('Select a type and enter the replacement text.', 'error');
      return;
    }
    setting.types = types.map((type) => type === oldType ? newType : type);
    setting.types = [...new Set(setting.types)];
    if (setting.type === oldType || !setting.type) setting.type = newType;
  } else if (action.value === 'delete') {
    const typeToDelete = setting.type || types[0] || '';
    if (!typeToDelete) {
      setSupplyTypeEditorMessage('There is no selected type to delete.', 'error');
      return;
    }
    setting.types = types.filter((type) => type !== typeToDelete);
    setting.type = setting.types[0] || '';
  }

  updateSupplyTypeSelect(itemId, setting);
  renderSupplyTypeEditorFields();
  const success = await attemptSave();
  setSupplyTypeEditorMessage(success ? 'Supply type saved.' : 'Supply type was not saved.', success ? 'success' : 'error');
}

function setSupplyInfoEnabled(enabled) {
  const section = document.getElementById('supplyInfoSection');
  if (!section) return;
  section.querySelectorAll('.supply-info-content input, .supply-info-content select, .supply-info-content textarea, .supply-info-content button').forEach((field) => {
    field.disabled = !enabled;
  });
  section.classList.toggle('overlay-disabled', !enabled);
}

function renderSupplyInfo(poolDoc = {}) {
  const container = document.getElementById('supplyInfoRows');
  if (!container) return;
  const supplyInfo = normalizeSupplyInfo(poolDoc.supplyInfo || {});
  container.innerHTML = '';

  SUPPLY_SECTIONS.forEach((section) => {
    const card = document.createElement('div');
    card.className = 'supply-info-card';
    card.innerHTML = `<h4>${escapeHtmlUnsafe(section.label)}</h4>`;
    section.items.forEach((item) => {
      const setting = supplyInfo[item.id] || { enabled: true, type: '' };
      const row = document.createElement('div');
      row.className = 'supply-info-row';
      row.innerHTML = `
        <input type="checkbox" class="market-filter-checkbox supply-info-enabled" data-supply-id="${escapeHtmlUnsafe(item.id)}" ${setting.enabled ? 'checked' : ''}>
        <span class="supply-info-name">${escapeHtmlUnsafe(item.label)}</span>
        <select class="supply-info-type adjustment-feedback" data-supply-type="${escapeHtmlUnsafe(item.id)}">
          ${typeOptionsHtml(setting.types || [], setting.type || '')}
        </select>
      `;
      card.appendChild(row);
    });
    container.appendChild(card);
  });
  renderSupplyTypeEditorControls();
  setSupplyInfoEnabled(false);
}

function collectSupplyInfo() {
  const info = getDefaultSupplyInfo();
  document.querySelectorAll('.supply-info-enabled').forEach((checkbox) => {
    const itemId = checkbox.dataset.supplyId;
    if (!itemId || !info[itemId]) return;
    info[itemId].enabled = !!checkbox.checked;
  });
  document.querySelectorAll('.supply-info-type').forEach((input) => {
    const itemId = input.dataset.supplyType;
    if (!itemId || !info[itemId]) return;
    const types = Array.from(input.options || [])
      .map((option) => option.value.trim())
      .filter(Boolean);
    info[itemId].types = [...new Set(types)];
    info[itemId].type = input.value.trim();
    if (info[itemId].type && !info[itemId].types.includes(info[itemId].type)) {
      info[itemId].types.push(info[itemId].type);
    }
  });
  return info;
}

function getDefaultCleanlinessQuestionBank() {
  return CLEANLINESS_REPORT_QUESTION_TYPES.map((item) => ({
    ...item,
    builtIn: true,
  }));
}

function normalizeCleanlinessQuestionId(value) {
  const base = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return base || `requirement_${Date.now()}`;
}

function createUniqueCleanlinessQuestionId(label) {
  const usedIds = new Set(cleanlinessQuestionBank.map((item) => item.id));
  const base = `custom_${normalizeCleanlinessQuestionId(label)}`;
  let candidate = base;
  let index = 2;
  while (usedIds.has(candidate)) {
    candidate = `${base}_${index}`;
    index += 1;
  }
  return candidate;
}

function normalizeCleanlinessQuestionBank(items = []) {
  const byId = new Map();
  getDefaultCleanlinessQuestionBank().forEach((item) => byId.set(item.id, item));

  (Array.isArray(items) ? items : []).forEach((item) => {
    const label = String(item?.label || '').trim();
    if (!label) return;
    const id = normalizeCleanlinessQuestionId(item.id || label);
    const builtIn = CLEANLINESS_BUILT_IN_IDS.has(id);
    const existing = byId.get(id) || {};
    const minPhotos = Number.isFinite(Number(item?.minPhotos)) ? Math.max(0, Number(item.minPhotos)) : Number(existing.minPhotos || 0);
    byId.set(id, {
      ...existing,
      id,
      label,
      instructions: String(item?.instructions ?? existing.instructions ?? '').trim(),
      minPhotos,
      builtIn,
      custom: !builtIn,
    });
  });

  return Array.from(byId.values());
}

async function loadCleanlinessQuestionBank() {
  try {
    const snap = await getDoc(doc(db, 'settings', CLEANLINESS_REPORT_SETTINGS_DOC_ID));
    cleanlinessQuestionBank = normalizeCleanlinessQuestionBank(snap.exists() ? snap.data()?.questionBank : []);
  } catch (err) {
    console.error('[Pool Editor] Error loading cleanliness question bank:', err);
    cleanlinessQuestionBank = normalizeCleanlinessQuestionBank();
  }
}

async function saveCleanlinessQuestionBank() {
  syncCleanlinessQuestionBankFromEditor();
  const questionBank = normalizeCleanlinessQuestionBank(cleanlinessQuestionBank)
    .filter((item) => item.custom || !CLEANLINESS_BUILT_IN_IDS.has(item.id))
    .map(({ id, label, instructions, minPhotos, custom }) => ({ id, label, instructions: instructions || '', minPhotos: Number(minPhotos || 0), custom: custom !== false }));
  await setDoc(doc(db, 'settings', CLEANLINESS_REPORT_SETTINGS_DOC_ID), { questionBank }, { merge: true });
}

function syncCleanlinessQuestionBankFromEditor() {
  const rowsById = new Map();
  document.querySelectorAll('.cleanliness-question-row').forEach((row) => {
    const checkbox = row.querySelector('.cleanliness-question-enabled');
    const questionId = checkbox?.dataset.cleanlinessQuestion;
    if (!questionId || rowsById.has(questionId)) return;
    rowsById.set(questionId, row);
  });
  cleanlinessQuestionBank = normalizeCleanlinessQuestionBank(getCleanlinessQuestionBank().map((item) => {
    if (!item.custom) return item;
    const row = rowsById.get(item.id);
    if (!row) return item;
    const label = row.querySelector('.cleanliness-question-label-input')?.value?.trim() || item.label;
    const instructions = row.querySelector('.cleanliness-question-instructions-input')?.value?.trim() ?? item.instructions ?? '';
    const minPhotos = Math.max(0, Number(row.querySelector('.cleanliness-question-min-photos-input')?.value || item.minPhotos || 0));
    return {
      ...item,
      label,
      instructions,
      minPhotos: Number.isFinite(minPhotos) ? minPhotos : Number(item.minPhotos || 0),
    };
  }));
}

function isCleanlinessBuiltInQuestion(questionId) {
  return CLEANLINESS_BUILT_IN_IDS.has(questionId);
}

function getCleanlinessQuestionBank() {
  if (!cleanlinessQuestionBank.length) {
    cleanlinessQuestionBank = normalizeCleanlinessQuestionBank();
  }
  return cleanlinessQuestionBank;
}

function getDefaultCleanlinessShiftSettings() {
  const enabledQuestionTypes = {};
  getCleanlinessQuestionBank().forEach((item) => {
    enabledQuestionTypes[item.id] = isCleanlinessBuiltInQuestion(item.id);
  });
  return {
    enabledQuestionTypes,
    questionLabels: {},
    questionInstructions: {},
    questionMinPhotos: {},
    hiddenQuestionTypes: {},
    requireBathroomPhotos: false,
  };
}

function getDefaultCleanlinessReportSettings() {
  return Object.fromEntries(
    CLEANLINESS_REPORT_SHIFTS.map(({ key }) => [key, getDefaultCleanlinessShiftSettings()])
  );
}

function normalizeCleanlinessShiftSettings(source = {}, legacySource = null) {
  const defaults = getDefaultCleanlinessShiftSettings();
  const fallback = legacySource && typeof legacySource === 'object' ? legacySource : null;
  const enabledSource = source.enabledQuestionTypes || source.questionTypes || fallback?.enabledQuestionTypes || fallback?.questionTypes || {};
  const labelSource = source.questionLabels || source.labels || {};
  const instructionSource = source.questionInstructions || source.instructions || {};
  const photoSource = source.questionMinPhotos || source.minPhotos || {};
  const hiddenSource = source.hiddenQuestionTypes || source.deletedQuestionTypes || source.removedQuestionTypes || {};

  getCleanlinessQuestionBank().forEach(({ id, instructions, minPhotos }) => {
    if (hiddenSource[id] === true) {
      defaults.hiddenQuestionTypes[id] = true;
      defaults.enabledQuestionTypes[id] = false;
    }
    if (Object.prototype.hasOwnProperty.call(enabledSource, id)) {
      defaults.enabledQuestionTypes[id] = enabledSource[id] !== false;
    } else if (Object.prototype.hasOwnProperty.call(source, id)) {
      defaults.enabledQuestionTypes[id] = source[id] !== false;
    } else if (fallback && Object.prototype.hasOwnProperty.call(fallback, id)) {
      defaults.enabledQuestionTypes[id] = fallback[id] !== false;
    }
    const label = String(labelSource[id] || '').trim();
    if (label) defaults.questionLabels[id] = label;
    const instruction = String(instructionSource[id] ?? '').trim();
    if (instruction) defaults.questionInstructions[id] = instruction;
    if (Object.prototype.hasOwnProperty.call(photoSource, id)) {
      const parsedMin = Number(photoSource[id]);
      if (Number.isFinite(parsedMin) && parsedMin >= 0 && parsedMin !== Number(minPhotos || 0)) {
        defaults.questionMinPhotos[id] = parsedMin;
      }
    }
    if (defaults.hiddenQuestionTypes[id] === true) {
      defaults.enabledQuestionTypes[id] = false;
    }
  });

  defaults.requireBathroomPhotos =
    source.requireBathroomPhotos === true ||
    source.bathroomPhotosRequired === true ||
    source.requireBathrooms === true ||
    fallback?.requireBathroomPhotos === true ||
    fallback?.bathroomPhotosRequired === true ||
    fallback?.requireBathrooms === true;

  return defaults;
}

function normalizeCleanlinessReportSettings(source = {}) {
  const hasShiftSettings = CLEANLINESS_REPORT_SHIFTS.some(({ key }) => source && typeof source[key] === 'object');
  const legacySource = hasShiftSettings ? null : source;
  const settings = {};
  CLEANLINESS_REPORT_SHIFTS.forEach(({ key }) => {
    settings[key] = normalizeCleanlinessShiftSettings(source?.[key] || {}, legacySource);
  });
  return settings;
}

function setCleanlinessReportEnabled(enabled) {
  const section = document.getElementById('cleanlinessReportSection');
  if (!section) return;
  section.querySelectorAll(
    '.cleanliness-report-content input, .cleanliness-report-content select, .cleanliness-report-content textarea, .cleanliness-report-content .cleanliness-add-question-btn'
  ).forEach((field) => {
    field.disabled = !enabled;
  });
  section.classList.toggle('overlay-disabled', !enabled);
}

function renderCleanlinessReportSettings(poolDoc = {}) {
  const container = document.getElementById('cleanlinessQuestionRows');
  if (!container) return;
  const settings = normalizeCleanlinessReportSettings(poolDoc.cleanlinessReport || {});
  container.innerHTML = '';

  CLEANLINESS_REPORT_SHIFTS.forEach(({ key, label }) => {
    const shiftSettings = settings[key] || getDefaultCleanlinessShiftSettings();
    const shiftCard = document.createElement('section');
    shiftCard.className = 'supply-info-card cleanliness-info-card cleanliness-shift-card editor-accordion';
    const contentId = `cleanliness-${key}-content`;
    shiftCard.innerHTML = `
      <button type="button" class="editor-accordion-toggle cleanliness-shift-toggle" aria-expanded="false" aria-controls="${contentId}">
        <span class="editor-accordion-indicator" aria-hidden="true">+</span>
        <span class="editor-accordion-title">${escapeHtmlUnsafe(label)}</span>
      </button>
      <div class="editor-accordion-content cleanliness-shift-content" id="${contentId}" hidden>
        <div class="cleanliness-question-list"></div>
        <label class="supply-info-row cleanliness-info-row cleanliness-bathroom-row">
          <input type="checkbox" class="market-filter-checkbox cleanliness-bathroom-required" data-cleanliness-shift="${escapeHtmlUnsafe(key)}" ${shiftSettings.requireBathroomPhotos ? 'checked' : ''}>
          <span class="supply-info-name">
            Require at least 2 photos from each bathroom
            <small>Requires a minimum of 4 total bathroom photos: 2 men's and 2 women's.</small>
          </span>
        </label>
        <div class="cleanliness-add-requirement">
          <h4>Add Question or Requirement</h4>
          <label class="cleanliness-add-label">
            <span>Requirement Text</span>
            <input type="text" class="cleanliness-new-question-input" data-cleanliness-shift="${escapeHtmlUnsafe(key)}" placeholder="Type a new question or requirement">
          </label>
          <label class="cleanliness-add-label">
            <span>Instructions</span>
            <textarea class="cleanliness-new-question-instructions" data-cleanliness-shift="${escapeHtmlUnsafe(key)}" rows="3" placeholder="Add instructions shown below the title"></textarea>
          </label>
          <label class="cleanliness-add-label cleanliness-min-photo-label">
            <span>Minimum Photos</span>
            <input type="number" class="cleanliness-new-question-min-photos" data-cleanliness-shift="${escapeHtmlUnsafe(key)}" min="0" step="1" value="0">
          </label>
          <fieldset class="cleanliness-pool-assignment">
            <legend>Require For</legend>
            <label class="cleanliness-pool-option">
              <input type="checkbox" class="market-filter-checkbox cleanliness-pool-assignment-all" data-cleanliness-shift="${escapeHtmlUnsafe(key)}">
              <span>All</span>
            </label>
            <div class="cleanliness-pool-options" data-cleanliness-shift="${escapeHtmlUnsafe(key)}">
              ${buildCleanlinessPoolAssignmentOptions()}
            </div>
          </fieldset>
          <button type="button" class="submit-btn cleanliness-add-question-btn" data-cleanliness-shift="${escapeHtmlUnsafe(key)}">Add Requirement</button>
        </div>
      </div>
    `;

    const list = shiftCard.querySelector('.cleanliness-question-list');
    getCleanlinessQuestionBank().forEach((item) => {
      const isHidden = shiftSettings.hiddenQuestionTypes?.[item.id] === true;
      const currentLabel = shiftSettings.questionLabels[item.id] || item.label;
      const currentInstructions = shiftSettings.questionInstructions[item.id] ?? item.instructions ?? '';
      const currentMinPhotos = Object.prototype.hasOwnProperty.call(shiftSettings.questionMinPhotos || {}, item.id)
        ? shiftSettings.questionMinPhotos[item.id]
        : Number(item.minPhotos || 0);
      const row = document.createElement('div');
      row.className = `supply-info-row cleanliness-info-row cleanliness-question-row${isHidden ? ' is-deleted' : ''}`;
      row.dataset.cleanlinessShift = key;
      row.dataset.cleanlinessQuestion = item.id;
      row.innerHTML = `
        <input type="hidden" class="cleanliness-question-hidden" data-cleanliness-shift="${escapeHtmlUnsafe(key)}" data-cleanliness-question="${escapeHtmlUnsafe(item.id)}" value="${isHidden ? 'true' : 'false'}">
        <label class="cleanliness-question-check">
          <input type="checkbox" class="market-filter-checkbox cleanliness-question-enabled" data-cleanliness-shift="${escapeHtmlUnsafe(key)}" data-cleanliness-question="${escapeHtmlUnsafe(item.id)}" ${shiftSettings.enabledQuestionTypes[item.id] && !isHidden ? 'checked' : ''}>
          <span class="supply-info-name">${escapeHtmlUnsafe(item.label)}</span>
        </label>
        <span class="cleanliness-question-editable">
          <input type="text" class="cleanliness-question-label-input" data-cleanliness-shift="${escapeHtmlUnsafe(key)}" data-cleanliness-question="${escapeHtmlUnsafe(item.id)}" value="${escapeHtmlUnsafe(currentLabel)}" aria-label="${escapeHtmlUnsafe(label)} ${escapeHtmlUnsafe(item.label)} label">
          <textarea class="cleanliness-question-instructions-input" data-cleanliness-shift="${escapeHtmlUnsafe(key)}" data-cleanliness-question="${escapeHtmlUnsafe(item.id)}" rows="2" aria-label="${escapeHtmlUnsafe(label)} ${escapeHtmlUnsafe(item.label)} instructions" placeholder="Instructions shown below the question title">${escapeHtmlUnsafe(currentInstructions)}</textarea>
          <label class="cleanliness-min-photo-inline">
            <span>Minimum photos</span>
            <input type="number" class="cleanliness-question-min-photos-input" data-cleanliness-shift="${escapeHtmlUnsafe(key)}" data-cleanliness-question="${escapeHtmlUnsafe(item.id)}" min="0" step="1" value="${escapeHtmlUnsafe(currentMinPhotos)}">
          </label>
          <button type="button" class="cleanliness-requirement-save-btn submit-btn">Save</button>
        </span>
      `;
      list.appendChild(row);
    });

    container.appendChild(shiftCard);
    const toggle = shiftCard.querySelector('.cleanliness-shift-toggle');
    const content = shiftCard.querySelector('.cleanliness-shift-content');
    toggle?.addEventListener('click', () => setEditorAccordionState(toggle, content, !content.hidden));
    setEditorAccordionState(toggle, content, true);
  });

  bindCleanlinessQuestionEditorEvents();
  bindCleanlinessRequirementRowEvents();
  setCleanlinessReportEnabled(false);
}

function collectCleanlinessReportSettings() {
  const settings = getDefaultCleanlinessReportSettings();
  document.querySelectorAll('.cleanliness-question-enabled').forEach((checkbox) => {
    const questionId = checkbox.dataset.cleanlinessQuestion;
    const shiftKey = checkbox.dataset.cleanlinessShift;
    if (!questionId || !settings[shiftKey]) return;
    settings[shiftKey].enabledQuestionTypes[questionId] = !!checkbox.checked;
  });
  document.querySelectorAll('.cleanliness-question-hidden').forEach((input) => {
    const questionId = input.dataset.cleanlinessQuestion;
    const shiftKey = input.dataset.cleanlinessShift;
    if (!questionId || !settings[shiftKey]) return;
    if (input.value === 'true') {
      settings[shiftKey].hiddenQuestionTypes[questionId] = true;
      settings[shiftKey].enabledQuestionTypes[questionId] = false;
    } else {
      delete settings[shiftKey].hiddenQuestionTypes[questionId];
    }
  });
  document.querySelectorAll('.cleanliness-question-label-input').forEach((input) => {
    const questionId = input.dataset.cleanlinessQuestion;
    const shiftKey = input.dataset.cleanlinessShift;
    if (!questionId || !settings[shiftKey]) return;
    const bankLabel = getCleanlinessQuestionBank().find((item) => item.id === questionId)?.label || '';
    const label = String(input.value || '').trim();
    if (label && label !== bankLabel) settings[shiftKey].questionLabels[questionId] = label;
  });
  document.querySelectorAll('.cleanliness-question-instructions-input').forEach((input) => {
    const questionId = input.dataset.cleanlinessQuestion;
    const shiftKey = input.dataset.cleanlinessShift;
    if (!questionId || !settings[shiftKey]) return;
    const bankInstructions = getCleanlinessQuestionBank().find((item) => item.id === questionId)?.instructions || '';
    const instructions = String(input.value || '').trim();
    if (instructions && instructions !== bankInstructions) settings[shiftKey].questionInstructions[questionId] = instructions;
  });
  document.querySelectorAll('.cleanliness-question-min-photos-input').forEach((input) => {
    const questionId = input.dataset.cleanlinessQuestion;
    const shiftKey = input.dataset.cleanlinessShift;
    if (!questionId || !settings[shiftKey]) return;
    const bankMin = Number(getCleanlinessQuestionBank().find((item) => item.id === questionId)?.minPhotos || 0);
    const minPhotos = Math.max(0, Number(input.value || 0));
    if (Number.isFinite(minPhotos) && minPhotos !== bankMin) settings[shiftKey].questionMinPhotos[questionId] = minPhotos;
  });
  document.querySelectorAll('.cleanliness-bathroom-required').forEach((checkbox) => {
    const shiftKey = checkbox.dataset.cleanlinessShift;
    if (settings[shiftKey]) settings[shiftKey].requireBathroomPhotos = checkbox.checked === true;
  });
  return normalizeCleanlinessReportSettings(settings);
}

function isCleanlinessReportEditing() {
  const saveBtn = document.getElementById('saveCleanlinessReportBtn');
  return !!saveBtn && !saveBtn.disabled;
}

function ensureCleanlinessReportEditing() {
  if (isCleanlinessReportEditing()) return;
  const editBtn = document.getElementById('editCleanlinessReportBtn');
  const saveBtn = document.getElementById('saveCleanlinessReportBtn');
  setCleanlinessReportEnabled(true);
  if (editBtn) editBtn.disabled = true;
  if (saveBtn) saveBtn.disabled = false;
  syncCleanlinessToggleFromButtons();
}

function getCleanlinessRequirementKey(row) {
  return `${row?.dataset.cleanlinessShift || ''}::${row?.dataset.cleanlinessQuestion || ''}`;
}

function closeCleanlinessRequirementActions(exceptRow = null) {
  document.querySelectorAll('.cleanliness-requirement-popover').forEach((popover) => {
    const row = popover.closest('.cleanliness-question-row');
    if (exceptRow && row === exceptRow) return;
    popover.remove();
    if (!row?.classList.contains('is-row-editing') && !row?.classList.contains('is-delete-pending')) {
      row?.classList.remove('cleanliness-requirement-active');
    }
  });
}

function openCleanlinessRequirementActions(row) {
  if (!row || row.classList.contains('is-deleted') || row.classList.contains('is-delete-pending')) return;
  closeCleanlinessRequirementActions(row);
  row.classList.add('cleanliness-requirement-active');
  let popover = row.querySelector('.cleanliness-requirement-popover');
  if (!popover) {
    popover = document.createElement('div');
    popover.className = 'cleanliness-requirement-popover';
    row.appendChild(popover);
  }
  popover.innerHTML = `
    <button type="button" class="cleanliness-requirement-action-btn" data-cleanliness-requirement-edit>Edit</button>
    <button type="button" class="cleanliness-requirement-action-btn delete" data-cleanliness-requirement-delete>Delete</button>
  `;
  popover.querySelector('[data-cleanliness-requirement-edit]')?.addEventListener('click', (event) => {
    event.stopPropagation();
    enterCleanlinessRequirementEdit(row);
  });
  popover.querySelector('[data-cleanliness-requirement-delete]')?.addEventListener('click', (event) => {
    event.stopPropagation();
    showCleanlinessDeleteConfirmation(row);
  });
}

function enterCleanlinessRequirementEdit(row) {
  if (!row) return;
  ensureCleanlinessReportEditing();
  closeCleanlinessRequirementActions(row);
  row.classList.add('cleanliness-requirement-active', 'is-row-editing');
  row.querySelectorAll('input, textarea, select').forEach((field) => {
    if (field.type === 'hidden') return;
    field.disabled = false;
  });
  const saveBtn = row.querySelector('.cleanliness-requirement-save-btn');
  if (saveBtn) saveBtn.style.display = 'inline-flex';
}

function exitCleanlinessRequirementEdit(row) {
  if (!row) return;
  row.classList.remove('cleanliness-requirement-active', 'is-row-editing');
  const saveBtn = row.querySelector('.cleanliness-requirement-save-btn');
  if (saveBtn) saveBtn.style.display = '';
}

async function saveCleanlinessRequirementRow(row) {
  if (!row) return;
  ensureCleanlinessReportEditing();
  const saveBtn = row.querySelector('.cleanliness-requirement-save-btn');
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';
  }
  const success = await attemptSave();
  if (success) {
    exitCleanlinessRequirementEdit(row);
    showMessage('Requirement saved.', 'success');
  }
  if (saveBtn) {
    saveBtn.disabled = false;
    saveBtn.textContent = 'Save';
  }
}

function showCleanlinessDeleteConfirmation(row) {
  if (!row) return;
  row.classList.add('cleanliness-requirement-active');
  const popover = row.querySelector('.cleanliness-requirement-popover');
  if (!popover) return;
  popover.innerHTML = `
    <span class="cleanliness-delete-copy">Delete this requirement?</span>
    <button type="button" class="cleanliness-requirement-action-btn delete" data-cleanliness-confirm-delete>Confirm Delete</button>
    <button type="button" class="cleanliness-requirement-action-btn" data-cleanliness-cancel-delete>Cancel</button>
  `;
  popover.querySelector('[data-cleanliness-confirm-delete]')?.addEventListener('click', (event) => {
    event.stopPropagation();
    deleteCleanlinessRequirementRow(row);
  });
  popover.querySelector('[data-cleanliness-cancel-delete]')?.addEventListener('click', (event) => {
    event.stopPropagation();
    closeCleanlinessRequirementActions();
  });
}

function deleteCleanlinessRequirementRow(row) {
  if (!row) return;
  ensureCleanlinessReportEditing();
  const key = getCleanlinessRequirementKey(row);
  const hiddenInput = row.querySelector('.cleanliness-question-hidden');
  const enabledInput = row.querySelector('.cleanliness-question-enabled');
  if (hiddenInput) hiddenInput.value = 'true';
  if (enabledInput) enabledInput.checked = false;
  closeCleanlinessRequirementActions(row);
  row.classList.remove('is-row-editing');
  row.classList.add('cleanliness-requirement-active', 'is-delete-pending');

  let undoBtn = row.querySelector('.cleanliness-delete-undo');
  if (!undoBtn) {
    undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'cleanliness-delete-undo editAndSave';
    undoBtn.textContent = 'Undo';
    row.appendChild(undoBtn);
  }

  window.clearTimeout(deleteCleanlinessRequirementRow.timers?.get(key));
  deleteCleanlinessRequirementRow.timers ||= new Map();

  undoBtn.onclick = (event) => {
    event.stopPropagation();
    window.clearTimeout(deleteCleanlinessRequirementRow.timers.get(key));
    deleteCleanlinessRequirementRow.timers.delete(key);
    if (hiddenInput) hiddenInput.value = 'false';
    if (enabledInput) enabledInput.checked = true;
    undoBtn.remove();
    row.classList.remove('is-delete-pending', 'cleanliness-requirement-active');
    showMessage('Requirement restored. Save to keep it visible.', 'info');
  };

  const timer = window.setTimeout(async () => {
    deleteCleanlinessRequirementRow.timers.delete(key);
    row.classList.remove('is-delete-pending', 'cleanliness-requirement-active');
    row.classList.add('is-deleted');
    undoBtn.remove();
    await attemptSave();
    showMessage('Requirement deleted.', 'success');
  }, 15000);
  deleteCleanlinessRequirementRow.timers.set(key, timer);
  showMessage('Requirement deleted. Undo is available for 15 seconds.', 'info');
}

function bindCleanlinessRequirementRowEvents() {
  document.querySelectorAll('.cleanliness-question-row').forEach((row) => {
    if (row.dataset.cleanlinessActionsBound === 'true') return;
    row.dataset.cleanlinessActionsBound = 'true';
    row.addEventListener('click', (event) => {
      if (event.target.closest('input, textarea, select, button, a, .cleanliness-requirement-popover')) return;
      openCleanlinessRequirementActions(row);
    });
    row.querySelector('.cleanliness-requirement-save-btn')?.addEventListener('click', (event) => {
      event.stopPropagation();
      saveCleanlinessRequirementRow(row);
    });
  });
}

function buildCleanlinessPoolAssignmentOptions() {
  const sortedPools = [...poolsCache].sort((a, b) => getPoolName(a).localeCompare(getPoolName(b)));
  if (!sortedPools.length) {
    return '<p class="cleanliness-pool-empty">Existing pools will appear here after they load.</p>';
  }
  return sortedPools.map((pool) => {
    const poolId = pool.id || '';
    if (!poolId) return '';
    const checked = poolId === currentPoolId ? 'checked' : '';
    return `
      <label class="cleanliness-pool-option">
        <input type="checkbox" class="market-filter-checkbox cleanliness-pool-assignment-option" data-cleanliness-pool-id="${escapeHtmlUnsafe(poolId)}" ${checked}>
        <span>${escapeHtmlUnsafe(getPoolName(pool))}</span>
      </label>
    `;
  }).join('');
}

function bindCleanlinessQuestionEditorEvents() {
  document.querySelectorAll('.cleanliness-pool-assignment-all').forEach((checkbox) => {
    if (checkbox.dataset.cleanlinessAllBound === 'true') return;
    checkbox.dataset.cleanlinessAllBound = 'true';
    checkbox.addEventListener('change', () => {
      const shiftKey = checkbox.dataset.cleanlinessShift;
      const options = document.querySelectorAll(`.cleanliness-pool-options[data-cleanliness-shift="${shiftKey}"] .cleanliness-pool-assignment-option`);
      options.forEach((option) => {
        option.checked = checkbox.checked;
      });
    });
  });

  document.querySelectorAll('.cleanliness-pool-assignment-option').forEach((checkbox) => {
    if (checkbox.dataset.cleanlinessPoolBound === 'true') return;
    checkbox.dataset.cleanlinessPoolBound = 'true';
    checkbox.addEventListener('change', () => {
      const wrapper = checkbox.closest('.cleanliness-add-requirement');
      const allBox = wrapper?.querySelector('.cleanliness-pool-assignment-all');
      if (!allBox) return;
      const options = Array.from(wrapper.querySelectorAll('.cleanliness-pool-assignment-option'));
      allBox.checked = options.length > 0 && options.every((option) => option.checked);
    });
  });

  document.querySelectorAll('.cleanliness-add-question-btn').forEach((button) => {
    if (button.dataset.cleanlinessAddBound === 'true') return;
    button.dataset.cleanlinessAddBound = 'true';
    button.addEventListener('click', () => handleAddCleanlinessQuestion(button.dataset.cleanlinessShift));
  });
}

function getSelectedCleanlinessAssignmentPoolIds(shiftKey) {
  const options = document.querySelectorAll(`.cleanliness-pool-options[data-cleanliness-shift="${shiftKey}"] .cleanliness-pool-assignment-option:checked`);
  return Array.from(options)
    .map((option) => option.dataset.cleanlinessPoolId)
    .filter(Boolean);
}

function applyCleanlinessQuestionToPool(pool, questionId, shiftKey) {
  if (!pool || !questionId || !shiftKey) return null;
  const cleanlinessReport = normalizeCleanlinessReportSettings(pool.cleanlinessReport || {});
  if (!cleanlinessReport[shiftKey]) cleanlinessReport[shiftKey] = getDefaultCleanlinessShiftSettings();
  cleanlinessReport[shiftKey].enabledQuestionTypes[questionId] = true;
  pool.cleanlinessReport = cleanlinessReport;
  return cleanlinessReport;
}

function queueCleanlinessQuestionForPools(questionId, shiftKey, poolIds = []) {
  const uniquePoolIds = [...new Set(poolIds.filter(Boolean))];
  uniquePoolIds.forEach((poolId) => {
    const pool = poolsCache.find((item) => item.id === poolId);
    if (!pool) return;
    const cleanlinessReport = applyCleanlinessQuestionToPool(pool, questionId, shiftKey);
    if (poolId !== currentPoolId && cleanlinessReport) {
      pendingCleanlinessPoolUpdates.set(poolId, { cleanlinessReport });
    }
  });
}

function handleAddCleanlinessQuestion(shiftKey) {
  if (!CLEANLINESS_REPORT_SHIFTS.some((shift) => shift.key === shiftKey)) return;
  const input = document.querySelector(`.cleanliness-new-question-input[data-cleanliness-shift="${shiftKey}"]`);
  const instructionInput = document.querySelector(`.cleanliness-new-question-instructions[data-cleanliness-shift="${shiftKey}"]`);
  const minPhotosInput = document.querySelector(`.cleanliness-new-question-min-photos[data-cleanliness-shift="${shiftKey}"]`);
  const label = String(input?.value || '').trim();
  if (!label) {
    showMessage('Type the question or requirement before adding it.', 'error');
    input?.focus();
    return;
  }
  const instructions = String(instructionInput?.value || '').trim();
  const minPhotos = Math.max(0, Number(minPhotosInput?.value || 0));

  const questionId = createUniqueCleanlinessQuestionId(label);
  cleanlinessQuestionBank = normalizeCleanlinessQuestionBank([
    ...getCleanlinessQuestionBank(),
    { id: questionId, label, instructions, minPhotos: Number.isFinite(minPhotos) ? minPhotos : 0, custom: true },
  ]);

  const currentSettings = collectCleanlinessReportSettings();
  currentSettings[shiftKey].enabledQuestionTypes[questionId] = true;
  const selectedPoolIds = getSelectedCleanlinessAssignmentPoolIds(shiftKey);
  if (currentPoolId && !selectedPoolIds.includes(currentPoolId)) selectedPoolIds.push(currentPoolId);
  queueCleanlinessQuestionForPools(questionId, shiftKey, selectedPoolIds);

  renderCleanlinessReportSettings({ cleanlinessReport: currentSettings });
  setCleanlinessReportEnabled(true);
  const editBtn = document.getElementById('editCleanlinessReportBtn');
  const saveBtn = document.getElementById('saveCleanlinessReportBtn');
  if (editBtn) editBtn.disabled = true;
  if (saveBtn) saveBtn.disabled = false;
  syncCleanlinessToggleFromButtons();
  showMessage('Requirement added. Save to deploy it.', 'success');
}

async function savePendingCleanlinessPoolUpdates() {
  if (!pendingCleanlinessPoolUpdates.size) return;
  const updates = Array.from(pendingCleanlinessPoolUpdates.entries());
  pendingCleanlinessPoolUpdates = new Map();
  for (const [poolId, data] of updates) {
    try {
      await savePoolDoc(poolId, data);
    } catch (err) {
      console.error('[Pool Editor] Error saving cleanliness assignment for pool:', poolId, err);
      pendingCleanlinessPoolUpdates.set(poolId, data);
      throw err;
    }
  }
}

function setEditorAccordionState(toggle, content, collapsed) {
  if (!toggle || !content) return;
  const isCollapsed = !!collapsed;
  toggle.setAttribute('aria-expanded', String(!isCollapsed));
  content.hidden = isCollapsed;
  const indicator = toggle.querySelector('.editor-accordion-indicator');
  if (indicator) indicator.textContent = isCollapsed ? '+' : '-';
  const root = toggle.closest('.editor-accordion');
  if (root) {
    root.classList.toggle('is-collapsed', isCollapsed);
    root.classList.toggle('is-open', !isCollapsed);
  }
}

function createEditorAccordionToggle(title, className = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = ['editor-accordion-toggle', className].filter(Boolean).join(' ');
  button.innerHTML = `
    <span class="editor-accordion-indicator" aria-hidden="true">+</span>
    <span class="editor-accordion-title">${escapeHtmlUnsafe(title)}</span>
  `;
  button.setAttribute('aria-expanded', 'false');
  return button;
}

function wrapSectionAccordion(section, title) {
  if (!section || section.dataset.editorAccordionReady === 'true') return;
  const content = document.createElement('div');
  content.className = 'editor-accordion-content editor-section-accordion-content';
  const toggle = createEditorAccordionToggle(title, 'editor-section-accordion-toggle');
  const contentId = `${section.id || `editor-section-${Date.now()}`}-accordion-content`;
  content.id = contentId;
  toggle.setAttribute('aria-controls', contentId);

  // Build sticky actions bar — will hold Edit/Save/Delete buttons for this section
  const stickyActions = document.createElement('div');
  stickyActions.className = 'editor-section-sticky-actions';
  stickyActions.dataset.sectionActionsFor = section.id || '';
  stickyActions.hidden = true;

  Array.from(section.childNodes).forEach((node) => content.appendChild(node));
  section.append(toggle, stickyActions, content);
  section.classList.add('editor-accordion', 'editor-section-accordion');
  section.dataset.editorAccordionReady = 'true';

  toggle.addEventListener('click', () => setEditorAccordionState(toggle, content, !content.hidden));
  setEditorAccordionState(toggle, content, true);

  // Move this section's .metadata-actions-row (edit/save/delete buttons) into the sticky bar
  const actionsRow = content.querySelector('.metadata-actions-row');
  if (actionsRow) {
    stickyActions.appendChild(actionsRow);
    stickyActions.hidden = false;
  }
}

function wrapPoolRuleBlockAccordion(block) {
  if (!block || block.dataset.poolAccordionReady === 'true') return;
  const header = block.querySelector(':scope > .pool-rule-header');
  if (!header) return;

  const poolIndex = block.dataset.poolIndex || '';
  const toggle = createEditorAccordionToggle(`Pool ${poolIndex}`, 'pool-rule-accordion-toggle');
  toggle.classList.add('editor-inline-accordion-toggle');
  const content = document.createElement('div');
  content.className = 'editor-accordion-content pool-rule-block-content';
  const contentId = `pool${poolIndex || Date.now()}RuleAccordionContent`;
  content.id = contentId;
  toggle.setAttribute('aria-controls', contentId);

  header.insertBefore(toggle, header.firstElementChild);
  Array.from(block.children).forEach((child) => {
    if (child !== header) content.appendChild(child);
  });
  block.appendChild(content);
  block.classList.add('editor-accordion', 'pool-rule-accordion');
  block.dataset.poolAccordionReady = 'true';
  toggle.addEventListener('click', (event) => {
    event.preventDefault();
    setEditorAccordionState(toggle, content, !content.hidden);
  });
  setEditorAccordionState(toggle, content, true);
}

function wrapRuleTableAccordion(tableWrapper) {
  if (!tableWrapper || tableWrapper.dataset.ruleTableAccordionReady === 'true') return;
  const isPh = !!tableWrapper.querySelector('.ph-table');
  const isCl = !!tableWrapper.querySelector('.cl-table');
  const title = isPh ? 'pH' : isCl ? 'Cl' : 'Rules';
  const poolIndex = tableWrapper.closest('.pool-rule-block')?.dataset.poolIndex || '';
  const metricKey = isPh ? 'ph' : isCl ? 'cl' : 'rules';
  const toggle = createEditorAccordionToggle(title, 'rule-table-accordion-toggle');
  const content = document.createElement('div');
  content.className = 'editor-accordion-content rule-table-accordion-content';
  const contentId = `pool${poolIndex || Date.now()}${metricKey}AccordionContent`;
  content.id = contentId;
  toggle.setAttribute('aria-controls', contentId);

  Array.from(tableWrapper.childNodes).forEach((node) => content.appendChild(node));
  tableWrapper.append(toggle, content);
  tableWrapper.classList.add('editor-accordion', 'rule-table-accordion');
  tableWrapper.dataset.ruleTableAccordionReady = 'true';
  toggle.addEventListener('click', () => setEditorAccordionState(toggle, content, !content.hidden));
  setEditorAccordionState(toggle, content, true);
}

function setupEditorAccordions() {
  const metadataSection = document.getElementById('poolMetadataSection');
  const cleanlinessSection = document.getElementById('cleanlinessReportSection');
  const supplySection = document.getElementById('supplyInfoSection');
  const ruleSection = document.getElementById('ruleEditorSection');

  if (metadataSection && cleanlinessSection && supplySection && ruleSection) {
    metadataSection.insertAdjacentElement('afterend', cleanlinessSection);
    cleanlinessSection.insertAdjacentElement('afterend', supplySection);
    supplySection.insertAdjacentElement('afterend', ruleSection);
  }

  wrapSectionAccordion(document.getElementById('poolMetadataSection'), 'General Information');
  wrapSectionAccordion(document.getElementById('cleanlinessReportSection'), 'Opening and Closing Reports');
  wrapSectionAccordion(document.getElementById('supplyInfoSection'), 'Supplies Information');
  wrapSectionAccordion(document.getElementById('ruleEditorSection'), 'Pool Chemistry Log Feedback Editor');

  document.querySelectorAll('#poolRuleBlocks .pool-rule-block').forEach((block) => {
    wrapPoolRuleBlockAccordion(block);
    block.querySelectorAll('.table-wrapper').forEach(wrapRuleTableAccordion);
  });
}

 
function updatePoolBlockVisibility(count) {
  const blocks = document.querySelectorAll('#poolRuleBlocks .pool-rule-block');
  blocks.forEach((block, index) => {
    block.style.display = index < count ? '' : 'none';
  });
}

function applyRuleToInputs(block, rules = {}) {
  const poolIndex = block.dataset.poolIndex;

  getResponseFields(block, poolIndex).forEach((area) => {
    const typeKey = area.id.includes('_ph_') ? 'ph' : 'cl';
    const key = area.id.replace(`pool${poolIndex}_${typeKey}_`, '');
    const levelSelect = document.getElementById(`${area.id}_level`);

    const ruleEntry = rules[typeKey]?.[key] || {};
    setRuleContent(area, ruleEntry.response || '');
    autoResizeRuleTextarea(area);

    if (levelSelect) {
      levelSelect.value = ruleEntry.concernLevel || 'none';
      applyConcernToRow(levelSelect);
    }
  });
}
 
function extractLegacyRulesFromDoc(rawDoc, poolIndex) {
  // Attempt to reconstruct rules from old flat fields like:
  // pool1_ph_lt_7_0, pool1_ph_7_0, pool1_cl_0_1, etc.
  if (!rawDoc) return { ph: {}, cl: {} };

  const ph = {};
  const cl = {};

  const prefixPh = `pool${poolIndex}_ph_`;
  const prefixCl = `pool${poolIndex}_cl_`;

  Object.keys(rawDoc).forEach((key) => {
    if (key.startsWith(prefixPh) && !key.endsWith('_level')) {
      const valueKey = key.slice(prefixPh.length);  // e.g. "lt_7_0"
      const response = rawDoc[key];
      const concernLevel = rawDoc[`${key}_level`] || 'none';
      ph[valueKey] = { response, concernLevel };
    }

    if (key.startsWith(prefixCl) && !key.endsWith('_level')) {
      const valueKey = key.slice(prefixCl.length);
      const response = rawDoc[key];
      const concernLevel = rawDoc[`${key}_level`] || 'none';
      cl[valueKey] = { response, concernLevel };
    }
  });

  return { ph, cl };
}

async function maybeMigrateLegacyRules(poolDoc) {
  const raw = poolDoc.rawData || {};
  const existing = poolDoc.rules?.pools || [];

  // If we already have rules in the new shape, nothing to do
  if (Array.isArray(existing) && existing.some(p => p && (p.phMethods || SANITATION_METHODS.some(method => p[method])))) {
    return poolDoc;
  }

  // Try to build new rules array from legacy fields
  const migratedPools = [];
  for (let poolIndex = 1; poolIndex <= 5; poolIndex++) {
    const legacy = extractLegacyRulesFromDoc(raw, poolIndex);

    const hasAny =
      (legacy.ph && Object.keys(legacy.ph).length) ||
      (legacy.cl && Object.keys(legacy.cl).length);

    if (!hasAny) {
      migratedPools.push({
        phMethods: createEmptyPhMethods(),
        ...Object.fromEntries(
        SANITATION_METHODS.map(method => [method, { ph: {}, cl: {} }])
        ),
      });
      continue;
    }

    migratedPools.push({
      phMethods: {
        muriaticAcid: { ph: legacy.ph || {} },
        noChanges: { ph: legacy.ph || {} },
      },
      ...Object.fromEntries(
        SANITATION_METHODS.map(method => [
          method,
          {
            ph: legacy.ph || {},
            cl: legacy.cl || {},
          },
        ])
      ),
    });
  }

  const newRules = { pools: migratedPools };
  const updatedDoc = {
    ...poolDoc,
    rules: newRules,
  };

  // Persist the migrated rules back to Firestore so we don't have to do this again
  if (typeof savePoolDoc === 'function' && poolDoc.id) {
    try {
      await savePoolDoc(poolDoc.id, { rules: newRules });
      console.log('✅ Migrated legacy rules for pool', poolDoc.id);
    } catch (err) {
      console.error('Error migrating legacy rules for pool', poolDoc.id, err);
    }
  }

  return updatedDoc;
}

function updateEditorPoolNameDisplay(name) {
  const el = document.getElementById('editorCurrentPoolName');
  if (el) el.textContent = name || '';
  const deleteBtn = document.getElementById('editorTopDeleteBtn');
  if (deleteBtn) deleteBtn.hidden = !name || name === 'New Pool';
}

async function loadPoolIntoEditor(poolDoc, loadToken = null) {
  if (!poolDoc) return;

  // poolDoc.rawData should be the original Firestore data; if you're currently
  // passing plain .data(), adjust getPools/listenPools to include it.
  const normalizedDoc =
    poolDoc.rules && poolDoc.rules.pools ?
      poolDoc
      : await maybeMigrateLegacyRules(poolDoc);

  if (loadToken !== null && loadToken !== activePoolLoadToken) return;

  currentPoolId = normalizedDoc.id || '';

  // Reveal the metadata + rule sections when editing
  const metadataSection = document.getElementById('poolMetadataSection');
  const supplyInfoSection = document.getElementById('supplyInfoSection');
  const cleanlinessReportSection = document.getElementById('cleanlinessReportSection');
  const ruleSection = document.getElementById('ruleEditorSection');
  metadataSection?.classList.remove('hidden');
  supplyInfoSection?.classList.remove('hidden');
  cleanlinessReportSection?.classList.remove('hidden');
  ruleSection?.classList.remove('hidden');

  const poolNameInput   = document.getElementById('editorPoolName');
  const numPoolsInput   = document.getElementById('editorNumPools');
  const marketCheckboxes = document.querySelectorAll('input[name="editorMarket"]');

  // Basic metadata
  if (poolNameInput) {
    poolNameInput.value = getPoolName(normalizedDoc);
  }
  updateEditorPoolNameDisplay(getPoolName(normalizedDoc));

  if (numPoolsInput) {
    const savedCount = normalizedDoc.numPools || normalizedDoc.poolCount || 1;
    numPoolsInput.value = String(savedCount);

    const count = Math.max(1, Math.min(5, Number(savedCount) || 1));
    updatePoolBlockVisibility(count);
  }

  if (marketCheckboxes?.length) {
    const markets = normalizedDoc.markets || normalizedDoc.market || [];
    marketCheckboxes.forEach((cb) => {
      cb.checked = markets.includes(cb.value);
    });
  }

  const staffSizeInput = document.getElementById('editorStaffSize');
  if (staffSizeInput) {
    staffSizeInput.value = normalizedDoc.staffSize != null ? String(normalizedDoc.staffSize) : '';
  }

  renderSupplyInfo(normalizedDoc);
  renderCleanlinessReportSettings(normalizedDoc);

  // Load rules for each pool into editor state.
  const rulesForPools = normalizedDoc.rules?.pools || [];
  const blocks = document.querySelectorAll(poolRuleContainerSelector);

  blocks.forEach((block, idx) => {
    const poolIndex = block.dataset.poolIndex;
    const state = getOrCreatePoolRuleState(poolIndex);
    const fromDoc = rulesForPools[idx] || {};

    if (fromDoc.phMethods || SANITATION_METHODS.some(method => fromDoc[method])) {
      state.phMethods = getPhMethodsFromDoc(fromDoc);
      const sharedPh = SANITATION_METHODS.reduce((acc, method) => ({
        ...acc,
        ...(fromDoc[method]?.ph || {}),
      }), { ...(state.phMethods[DEFAULT_PH_RULE_METHOD]?.ph || {}) });
      const fallbackCl = SANITATION_METHODS
        .map(method => fromDoc[method]?.cl || {})
        .find(cl => Object.keys(cl).length > 0) || {};

      SANITATION_METHODS.forEach((method) => {
        const hasMethodDoc = !!fromDoc[method];
        const methodCl = fromDoc[method]?.cl || {};
        state[method] = {
          ph: JSON.parse(JSON.stringify(sharedPh)),
          cl: JSON.parse(JSON.stringify(hasMethodDoc ? methodCl : fallbackCl)),
        };
      });
    }

    block.dataset.activePhMethod = DEFAULT_PH_RULE_METHOD;
    block.dataset.activeMethod = 'bleach';
    activeSanitationByPool[poolIndex] = 'bleach';
    showRulesForMethod(block, 'bleach');

    // Load pool sub-name if stored
    const nameInput = block.querySelector('.pool-name-input');
    if (nameInput) nameInput.value = fromDoc.poolName || '';
    const autoControllerCheckbox = block.querySelector('.pool-auto-controller-checkbox');
    if (autoControllerCheckbox) autoControllerCheckbox.checked = !!fromDoc.autoController;
    const weeklyBackwashCheckbox = block.querySelector('.pool-weekly-backwash-checkbox');
    if (weeklyBackwashCheckbox) weeklyBackwashCheckbox.checked = fromDoc.requiresWeeklyBackwashing !== false;
    const chemPhotosCheckbox = block.querySelector('.pool-chem-photo-checkbox');
    if (chemPhotosCheckbox) chemPhotosCheckbox.checked = !!fromDoc.requiresChemPhotos;
  });

  // Make sure the right sanitize tab is active & buttons are wired
  setupPhRuleTabs();
  setupSanitationTabs();
  wireBlockButtons();
  wireRuleEditorSectionToggle();

  // Start in read-only state; user must click Edit to modify metadata
  setMetadataEnabled(false);
  const editBtn = document.getElementById('editMetadataBtn');
  const saveBtn = document.getElementById('saveMetadataBtn');
  if (editBtn) editBtn.disabled = false;
  if (saveBtn) saveBtn.disabled = true;
  syncMetadataToggleFromButtons();
}
 
const EDITOR_FADE_MS = 300;

function fadeShow(el) {
  if (!el) return;

  // If the element has an inline "display:none" (rockbridge wrapper does),
  // clear it so the element can appear.
  if (el.style && el.style.display === "none") el.style.display = "";

  el.classList.remove("hidden");
  el.style.opacity = "0";
  el.style.transition = `opacity ${EDITOR_FADE_MS}ms ease`;

  requestAnimationFrame(() => {
    el.style.opacity = "1";
  });
}

function fadeHide(el) {
  if (!el) return;
  if (el.classList.contains("hidden")) return;

  el.style.transition = `opacity ${EDITOR_FADE_MS}ms ease`;
  el.style.opacity = "0";

  window.setTimeout(() => {
    el.classList.add("hidden");
    el.style.removeProperty("opacity");
    el.style.removeProperty("transition");
  }, EDITOR_FADE_MS);
}

function readEditorToObject() {
  const poolNameInput   = document.getElementById('editorPoolName');
  const numPoolsInput   = document.getElementById('editorNumPools');
  const marketCheckboxes = document.querySelectorAll('input[name="editorMarket"]');

  const name = poolNameInput?.value.trim() || '';
  const numPools = numPoolsInput ? parseInt(numPoolsInput.value || '1', 10) : 1;

  const markets = [];
  marketCheckboxes.forEach((cb) => {
    if (cb.checked) markets.push(cb.value);
  });

  const blocks = document.querySelectorAll(poolRuleContainerSelector);
  const pools = [];

  blocks.forEach((block, idx) => {
    if (idx >= numPools) return; // respect "Number of pools"

    const poolIndex = block.dataset.poolIndex;
    const currentMethod = getActiveSanitationMethod(block);

    // Make sure the currently visible method is captured from DOM
    captureRulesFromBlock(block, currentMethod);

    const state = getOrCreatePoolRuleState(poolIndex);
    const nameInput = block.querySelector('.pool-name-input');
    const autoControllerCheckbox = block.querySelector('.pool-auto-controller-checkbox');
    const weeklyBackwashCheckbox = block.querySelector('.pool-weekly-backwash-checkbox');
    const chemPhotosCheckbox = block.querySelector('.pool-chem-photo-checkbox');
    const poolName = nameInput ? nameInput.value.trim() : '';
    const phMethods = state.phMethods || createEmptyPhMethods();
    const defaultPh = phMethods[DEFAULT_PH_RULE_METHOD]?.ph || {};

    pools.push({
      phMethods,
      bleach: { ...(state.bleach || createEmptyMethodRules()), ph: cloneRuleMap(defaultPh) },
      granular: { ...(state.granular || createEmptyMethodRules()), ph: cloneRuleMap(defaultPh) },
      tablet: { ...(state.tablet || createEmptyMethodRules()), ph: cloneRuleMap(defaultPh) },
      off: { ...(state.off || createEmptyMethodRules()), ph: cloneRuleMap(defaultPh) },
      poolName,
      autoController: !!autoControllerCheckbox?.checked,
      requiresWeeklyBackwashing: weeklyBackwashCheckbox?.checked !== false,
      requiresChemPhotos: !!chemPhotosCheckbox?.checked,
    });
  });

  const staffSizeInput = document.getElementById('editorStaffSize');
  const staffSize = staffSizeInput ? (parseInt(staffSizeInput.value, 10) || 0) : 0;

  return {
    name,
    markets,
    numPools,
    staffSize,
    supplyInfo: collectSupplyInfo(),
    cleanlinessReport: collectCleanlinessReportSettings(),
    rules: { pools },
  };
}

async function handleSavePoolClick() {
  if (!currentPoolId && !getPoolNameFromEditor()) {
    showMessage('Please give the pool a name before saving.', 'error');
    return;
  }

  const poolDoc = readEditorToObject();

  // Safety: don’t allow saving a pool with zero rules
  const poolsArray = (poolDoc.rules && poolDoc.rules.pools) || [];
  if (!Array.isArray(poolsArray) || poolsArray.length === 0) {
    showMessage('No rule rows found. Add at least one PH / Cl rule block before saving.', 'error');
    return;
  }

  const updatedId = await savePoolDoc(currentPoolId, poolDoc);
  if (updatedId) {
    currentPoolId = updatedId;
    try {
      await saveCleanlinessQuestionBank();
      await savePendingCleanlinessPoolUpdates();
    } catch (err) {
      console.error('[Pool Editor] Error saving cleanliness report settings:', err);
      showMessage('Pool saved, but some Opening and Closing Reports settings could not be saved.', 'warning');
      return;
    }
    showMessage('Pool rules saved.', 'success');
  } else {
    showMessage('There was an error saving this pool.', 'error');
  }
}
 
async function attemptSave() {
  if (editorSaveInProgress) return false;
  const poolData = readEditorToObject();
  if (!poolData) return false;

  editorSaveInProgress = true;
  try {
    const poolId = currentPoolId || poolData.name;
    const savedId = await savePoolDoc(poolId, poolData);
    if (!savedId) throw new Error('Pool save did not complete.');
    await saveCleanlinessQuestionBank();
    await savePendingCleanlinessPoolUpdates();
    currentPoolId = savedId;
    updatePoolsCacheAfterSave(savedId, poolData);
    onSaveSuccess(currentPoolId);
    disableAllEditors();
    return true;
  } catch (error) {
    console.error('Failed to save pool', error);
    showMessage('Could not save the pool. Please try again.', 'error');
    return false;
  } finally {
    editorSaveInProgress = false;
  }
}
 
function disableAllEditors() {
  const blocks = document.querySelectorAll(poolRuleContainerSelector);
  blocks.forEach((block) => {
    setBlockEnabled(block, false);
  });

  // Match the IDs in NewRules.html
  const metadataEditBtn = document.getElementById('editMetadataBtn');
  const metadataSaveBtn = document.getElementById('saveMetadataBtn');
  const supplyEditBtn = document.getElementById('editSupplyInfoBtn');
  const supplySaveBtn = document.getElementById('saveSupplyInfoBtn');
  const cleanlinessEditBtn = document.getElementById('editCleanlinessReportBtn');
  const cleanlinessSaveBtn = document.getElementById('saveCleanlinessReportBtn');
  if (metadataEditBtn && metadataSaveBtn) {
    metadataEditBtn.disabled = false;
    metadataSaveBtn.disabled = true;
  }
  if (supplyEditBtn && supplySaveBtn) {
    supplyEditBtn.disabled = false;
    supplySaveBtn.disabled = true;
  }
  if (cleanlinessEditBtn && cleanlinessSaveBtn) {
    cleanlinessEditBtn.disabled = false;
    cleanlinessSaveBtn.disabled = true;
  }
  syncMetadataToggleFromButtons();
  syncSupplyToggleFromButtons();
  syncCleanlinessToggleFromButtons();

  setMetadataEnabled(false);
  setSupplyInfoEnabled(false);
  setCleanlinessReportEnabled(false);
  captureRockbridgePresetIfNeeded();
}

 
function buildEditSaveToggle(onEdit, onSave) {
  const label = document.createElement('label');
  label.className = 'theme-toggle rule-edit-save-toggle';

  const switchDiv = document.createElement('div');
  switchDiv.className = 'theme-switch';

  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.className = 'edit-save-toggle-input';
  cb.checked = true; // initial: saved/read-only

  const track = document.createElement('div');
  track.className = 'theme-switch-track';

  const editSpan = document.createElement('span');
  editSpan.className = 'theme-switch-text theme-light-text';
  editSpan.textContent = 'Edit';

  const saveSpan = document.createElement('span');
  saveSpan.className = 'theme-switch-text theme-dark-text';
  saveSpan.textContent = 'Save';

  const thumb = document.createElement('div');
  thumb.className = 'theme-switch-thumb';

  track.append(editSpan, saveSpan, thumb);
  switchDiv.append(cb, track);
  label.append(switchDiv);

  cb.addEventListener('change', async () => {
    if (!cb.checked) {
      onEdit(cb);
    } else {
      const reverted = await onSave(cb);
      if (reverted) cb.checked = false;
    }
  });

  return { label, cb };
}

// Turn each block's Edit / Save pair into a theme-switch style toggle.
// Blocks inside #ruleEditorSection are skipped — they use the section-level toggle.
function wireBlockButtons(singleBlock) {
  const blocks = singleBlock ?
    [singleBlock]
    : Array.from(document.querySelectorAll(poolRuleContainerSelector));

  blocks.forEach((block) => {
    // ruleEditorSection blocks use the single section-level toggle
    if (block.closest('#ruleEditorSection')) {
      const ruleButtons = block.querySelector('.rule-buttons');
      if (ruleButtons) ruleButtons.style.display = 'none';
      setBlockEnabled(block, false);
      return;
    }

    const ruleButtons = block.querySelector('.rule-buttons');
    if (!ruleButtons) return;

    const editBtn = ruleButtons.querySelector('.pool-edit-btn');
    const saveBtn = ruleButtons.querySelector('.pool-save-btn');
    if (!editBtn || !saveBtn) return;

    // Skip if already converted
    if (ruleButtons.querySelector('.theme-switch')) return;

    editBtn.style.display = 'none';
    saveBtn.style.display = 'none';

    const { label } = buildEditSaveToggle(
      () => {
        setBlockEnabled(block, true);
        block.dataset.isEditing = 'true';
      },
      async (cb) => {
        setBlockEnabled(block, false);
        block.dataset.isEditing = 'false';
        const success = await attemptSave();
        if (success) {
          captureRockbridgePresetIfNeeded();
          return false;
        }
        setBlockEnabled(block, true);
        block.dataset.isEditing = 'true';
        return true; // signal revert
      }
    );
    ruleButtons.appendChild(label);

    // Initial state: read-only (checked = saved)
    setBlockEnabled(block, false);
  });
}

function wireRuleEditorSectionToggle() {
  const stickyActions = document.querySelector('[data-section-actions-for="ruleEditorSection"]');
  if (!stickyActions || stickyActions.dataset.ruleSectionToggleReady === 'true') return;
  stickyActions.dataset.ruleSectionToggleReady = 'true';

  const getAllPoolBlocks = () =>
    Array.from(document.querySelectorAll('#ruleEditorSection .pool-rule-block'));

  const { label } = buildEditSaveToggle(
    () => {
      getAllPoolBlocks().forEach(b => setBlockEnabled(b, true));
    },
    async (cb) => {
      getAllPoolBlocks().forEach(b => setBlockEnabled(b, false));
      const success = await attemptSave();
      if (success) {
        captureRockbridgePresetIfNeeded();
        return false;
      }
      getAllPoolBlocks().forEach(b => setBlockEnabled(b, true));
      return true; // signal revert
    }
  );

  stickyActions.appendChild(label);
  stickyActions.hidden = false;

  // Initial state: all blocks read-only
  getAllPoolBlocks().forEach(b => setBlockEnabled(b, false));
}

 // ===============================
// Rule block editing helpers
// ===============================

function setBlockEditing(block, isEditing) {
  const fields = block.querySelectorAll(`${RULE_RESPONSE_SELECTOR}, select`);
  fields.forEach((field) => {
    if (field.matches('select')) {
      field.disabled = !isEditing;
      field.classList.toggle('editable', isEditing);
      return;
    }
    if (field.isContentEditable || field.getAttribute('contenteditable') !== null) {
      field.setAttribute('contenteditable', isEditing ? 'true' : 'false');
      field.classList.toggle('editable', isEditing);
      field.classList.toggle('readonly-editor', !isEditing);
    } else {
      if (isEditing) {
        field.removeAttribute('disabled');
        field.classList.add('editable');
      } else {
        field.setAttribute('disabled', 'disabled');
        field.classList.remove('editable');
      }
    }
  });

  // Sync formatting toolbar button states
  block.querySelectorAll('.formatting-toolbar button').forEach(btn => {
    btn.disabled = !isEditing;
  });
  const autoControllerCheckbox = block.querySelector('.pool-auto-controller-checkbox');
  if (autoControllerCheckbox) autoControllerCheckbox.disabled = !isEditing;
  const weeklyBackwashCheckbox = block.querySelector('.pool-weekly-backwash-checkbox');
  if (weeklyBackwashCheckbox) weeklyBackwashCheckbox.disabled = !isEditing;
  const chemPhotosCheckbox = block.querySelector('.pool-chem-photo-checkbox');
  if (chemPhotosCheckbox) chemPhotosCheckbox.disabled = !isEditing;

  const editBtn = block.querySelector('.pool-edit-btn');
  const saveBtn = block.querySelector('.pool-save-btn');

  if (editBtn && saveBtn) {
    if (isEditing) {
      editBtn.classList.add('hidden');
      saveBtn.classList.remove('hidden');
    } else {
      editBtn.classList.remove('hidden');
      saveBtn.classList.add('hidden');
    }
  }
}

// Sync the contents of one pool block back into the in-memory rule state.
function syncBlockIntoState(block) {
  if (!block?.dataset.poolIndex) return;
  captureRulesFromBlock(block, getActiveSanitationMethod(block));
}

function syncMetadataToggleFromButtons() {
  const saveBtn = document.getElementById('saveMetadataBtn');
  const toggle = document.querySelector('.metadata-rule-buttons .edit-save-toggle-input');
  if (saveBtn && toggle) toggle.checked = saveBtn.disabled;
}

function syncSupplyToggleFromButtons() {
  const saveBtn = document.getElementById('saveSupplyInfoBtn');
  const toggle = document.querySelector('#supplyInfoSection .edit-save-toggle-input');
  if (saveBtn && toggle) toggle.checked = saveBtn.disabled;
}

function syncCleanlinessToggleFromButtons() {
  const saveBtn = document.getElementById('saveCleanlinessReportBtn');
  const toggle = document.querySelector('#cleanlinessReportSection .edit-save-toggle-input');
  if (saveBtn && toggle) toggle.checked = saveBtn.disabled;
}

function wireCleanlinessReportButtons() {
  const editBtn = document.getElementById('editCleanlinessReportBtn');
  const saveBtn = document.getElementById('saveCleanlinessReportBtn');
  const ruleButtons = document.querySelector('#cleanlinessReportSection .metadata-rule-buttons');
  if (!editBtn || !saveBtn || !ruleButtons) return;

  const setEditing = (isEditing) => {
    setCleanlinessReportEnabled(isEditing);
    editBtn.disabled = isEditing;
    saveBtn.disabled = !isEditing;
    syncCleanlinessToggleFromButtons();
  };

  const saveCleanlinessReport = async () => {
    setCleanlinessReportEnabled(false);
    editBtn.disabled = true;
    saveBtn.disabled = true;
    syncCleanlinessToggleFromButtons();
    const success = await attemptSave();
    if (success) setEditing(false);
    else setEditing(true);
    return success;
  };

  if (editBtn.dataset.cleanlinessBound !== 'true') {
    editBtn.dataset.cleanlinessBound = 'true';
    editBtn.addEventListener('click', () => setEditing(true));
  }
  if (saveBtn.dataset.cleanlinessBound !== 'true') {
    saveBtn.dataset.cleanlinessBound = 'true';
    saveBtn.addEventListener('click', saveCleanlinessReport);
  }
  if (ruleButtons.querySelector('.theme-switch')) {
    syncCleanlinessToggleFromButtons();
    return;
  }

  const label = document.createElement('label');
  label.className = 'theme-toggle rule-edit-save-toggle';
  label.setAttribute('aria-label', 'Opening and Closing Reports edit and save mode');
  const switchDiv = document.createElement('div');
  switchDiv.className = 'theme-switch';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.className = 'edit-save-toggle-input';
  cb.setAttribute('aria-label', 'Toggle Opening and Closing Reports edit and save mode');
  cb.checked = !!saveBtn.disabled;
  const track = document.createElement('div');
  track.className = 'theme-switch-track';
  const editSpan = document.createElement('span');
  editSpan.className = 'theme-switch-text theme-light-text';
  editSpan.textContent = 'Edit';
  const saveSpan = document.createElement('span');
  saveSpan.className = 'theme-switch-text theme-dark-text';
  saveSpan.textContent = 'Save';
  const thumb = document.createElement('div');
  thumb.className = 'theme-switch-thumb';
  track.append(editSpan, saveSpan, thumb);
  switchDiv.append(cb, track);
  label.append(switchDiv);
  ruleButtons.appendChild(label);
  cb.addEventListener('change', async () => {
    if (!cb.checked) {
      setEditing(true);
    } else {
      cb.disabled = true;
      const success = await saveCleanlinessReport();
      cb.disabled = false;
      if (!success) cb.checked = false;
    }
  });
  new MutationObserver(syncCleanlinessToggleFromButtons).observe(saveBtn, { attributes: true, attributeFilter: ['disabled'] });
  syncCleanlinessToggleFromButtons();
}

function wireSupplyInfoButtons() {
  const editBtn = document.getElementById('editSupplyInfoBtn');
  const saveBtn = document.getElementById('saveSupplyInfoBtn');
  const ruleButtons = document.querySelector('#supplyInfoSection .metadata-rule-buttons');
  if (!editBtn || !saveBtn || !ruleButtons) return;

  const setEditing = (isEditing) => {
    setSupplyInfoEnabled(isEditing);
    editBtn.disabled = isEditing;
    saveBtn.disabled = !isEditing;
    syncSupplyToggleFromButtons();
  };

  const saveSupplyInfo = async () => {
    setSupplyInfoEnabled(false);
    editBtn.disabled = true;
    saveBtn.disabled = true;
    syncSupplyToggleFromButtons();
    const success = await attemptSave();
    if (success) setEditing(false);
    else setEditing(true);
    return success;
  };

  if (editBtn.dataset.supplyBound !== 'true') {
    editBtn.dataset.supplyBound = 'true';
    editBtn.addEventListener('click', () => setEditing(true));
  }
  if (saveBtn.dataset.supplyBound !== 'true') {
    saveBtn.dataset.supplyBound = 'true';
    saveBtn.addEventListener('click', saveSupplyInfo);
  }
  if (ruleButtons.querySelector('.theme-switch')) {
    syncSupplyToggleFromButtons();
    return;
  }

  const label = document.createElement('label');
  label.className = 'theme-toggle rule-edit-save-toggle';
  label.setAttribute('aria-label', 'Supply information edit and save mode');
  const switchDiv = document.createElement('div');
  switchDiv.className = 'theme-switch';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.className = 'edit-save-toggle-input';
  cb.setAttribute('aria-label', 'Toggle supply information edit and save mode');
  cb.checked = !!saveBtn.disabled;
  const track = document.createElement('div');
  track.className = 'theme-switch-track';
  const editSpan = document.createElement('span');
  editSpan.className = 'theme-switch-text theme-light-text';
  editSpan.textContent = 'Edit';
  const saveSpan = document.createElement('span');
  saveSpan.className = 'theme-switch-text theme-dark-text';
  saveSpan.textContent = 'Save';
  const thumb = document.createElement('div');
  thumb.className = 'theme-switch-thumb';
  track.append(editSpan, saveSpan, thumb);
  switchDiv.append(cb, track);
  label.append(switchDiv);
  ruleButtons.appendChild(label);
  cb.addEventListener('change', async () => {
    if (!cb.checked) {
      setEditing(true);
    } else {
      cb.disabled = true;
      const success = await saveSupplyInfo();
      cb.disabled = false;
      if (!success) cb.checked = false;
    }
  });
  new MutationObserver(syncSupplyToggleFromButtons).observe(saveBtn, { attributes: true, attributeFilter: ['disabled'] });
  syncSupplyToggleFromButtons();
}
 
function wireMetadataButtons() {
  const editBtn = document.getElementById('editMetadataBtn');
  const saveBtn = document.getElementById('saveMetadataBtn');
  const ruleButtons = document.querySelector('.metadata-rule-buttons');

  if (!editBtn || !saveBtn || !ruleButtons) return;

  const syncToggle = syncMetadataToggleFromButtons;

  const setMetadataEditing = (isEditing) => {
    setMetadataEnabled(isEditing);
    editBtn.disabled = isEditing;
    saveBtn.disabled = !isEditing;
    syncToggle();
  };

  const saveMetadata = async () => {
    setMetadataEnabled(false);
    editBtn.disabled = true;
    saveBtn.disabled = true;
    syncToggle();

    const success = await attemptSave();
    if (success) {
      setMetadataEditing(false);
    } else {
      setMetadataEditing(true);
    }
    return success;
  };

  if (editBtn.dataset.metadataBound !== 'true') {
    editBtn.dataset.metadataBound = 'true';
    editBtn.addEventListener('click', () => setMetadataEditing(true));
  }

  if (saveBtn.dataset.metadataBound !== 'true') {
    saveBtn.dataset.metadataBound = 'true';
    saveBtn.addEventListener('click', saveMetadata);
  }

  // Skip if already converted to toggle
  if (ruleButtons.querySelector('.theme-switch')) {
    syncToggle();
    return;
  }

  // Build theme-switch style toggle matching rule block headers
  const label = document.createElement('label');
  label.className = 'theme-toggle rule-edit-save-toggle';
  label.setAttribute('aria-label', 'Pool metadata edit and save mode');

  const switchDiv = document.createElement('div');
  switchDiv.className = 'theme-switch';

  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.className = 'edit-save-toggle-input';
  cb.setAttribute('aria-label', 'Toggle pool metadata edit and save mode');
  cb.checked = !!saveBtn.disabled; // checked = saved/read-only, unchecked = editing

  const track = document.createElement('div');
  track.className = 'theme-switch-track';

  const editSpan = document.createElement('span');
  editSpan.className = 'theme-switch-text theme-light-text';
  editSpan.textContent = 'Edit';

  const saveSpan = document.createElement('span');
  saveSpan.className = 'theme-switch-text theme-dark-text';
  saveSpan.textContent = 'Save';

  const thumb = document.createElement('div');
  thumb.className = 'theme-switch-thumb';

  track.append(editSpan, saveSpan, thumb);
  switchDiv.append(cb, track);
  label.append(switchDiv);
  ruleButtons.appendChild(label);

  cb.addEventListener('change', async () => {
    if (!cb.checked) {
      // Switch to Edit mode
      setMetadataEditing(true);
    } else {
      // Switch to Save mode
      cb.disabled = true;
      const success = await saveMetadata();
      cb.disabled = false;
      if (!success) cb.checked = false;
    }
  });

  // Keep toggle in sync with external button state changes
  const observer = new MutationObserver(() => {
    syncToggle();
  });
  observer.observe(saveBtn, { attributes: true, attributeFilter: ['disabled'] });
  syncToggle();
}

// Rename concern level options (values stay the same)
function relabelConcernOptions() {
  document
    .querySelectorAll('#poolRuleBlocks .concernLevel')
    .forEach((select) => {
      select.querySelectorAll('option').forEach((opt) => {
        if (opt.value === 'none') opt.textContent = 'None';
        if (opt.value === 'yellow') opt.textContent = 'Minor';
        if (opt.value === 'red') opt.textContent = 'Major';
      });
    });
}

async function refreshPools() {
  poolsCache = await getPools();
  renderSelectOptions(document.getElementById('editorPoolSelect'), poolsCache);
  populateCopyRulesLocationSelects();
}

function updatePoolsCacheAfterSave(poolId, poolData) {
  if (!poolId || !poolData) return;
  const savedPool = { id: poolId, ...poolData };
  const existingIndex = poolsCache.findIndex((pool) => pool.id === poolId);
  if (existingIndex >= 0) poolsCache[existingIndex] = savedPool;
  else poolsCache.push(savedPool);
  renderSelectOptions(document.getElementById('editorPoolSelect'), poolsCache);
  populateCopyRulesLocationSelects();
}

function hasUnsavedEditorChanges() {
  const metadataSaveBtn = document.getElementById('saveMetadataBtn');
  const supplySaveBtn = document.getElementById('saveSupplyInfoBtn');
  const cleanlinessSaveBtn = document.getElementById('saveCleanlinessReportBtn');
  const metadataEditing = !!metadataSaveBtn && !metadataSaveBtn.disabled;
  const supplyEditing = !!supplySaveBtn && !supplySaveBtn.disabled;
  const cleanlinessEditing = !!cleanlinessSaveBtn && !cleanlinessSaveBtn.disabled;
  const blockEditing = !!document.querySelector('.pool-rule-block[data-is-editing="true"]');
  return metadataEditing || supplyEditing || cleanlinessEditing || blockEditing;
}

async function saveCurrentPoolBeforeSwitch(nextPoolId) {
  if (!currentPoolId || nextPoolId === currentPoolId || !hasUnsavedEditorChanges()) return true;
  showMessage('Saving current pool before switching...', 'info');
  return attemptSave();
}
 
function findPoolById(poolId) {
  return poolsCache.find((pool) => pool.id === poolId);
 }
 
function applyRockbridgeMetadataFromCache() {
  const poolNameInput    = document.getElementById('editorPoolName');
  const numPoolsInput    = document.getElementById('editorNumPools');
  const marketCheckboxes = document.querySelectorAll('input[name="editorMarket"]');

  const rockbridge = poolsCache.find((pool) => getPoolName(pool) === 'Rockbridge');

  // If we can't find Rockbridge, fall back to a simple default
  if (!rockbridge) {
    if (poolNameInput) poolNameInput.value = 'New Pool';
    if (numPoolsInput) {
      numPoolsInput.value = '2';
      updatePoolBlockVisibility(2);
    }
    if (marketCheckboxes?.length) {
      marketCheckboxes.forEach((cb) => {
        cb.checked = cb.value === 'Columbia';
      });
    }
    return;
  }

  // Use a generic name so you don't accidentally create a second “Rockbridge”
  if (poolNameInput) {
    poolNameInput.value = 'New Pool';
  }

  // Copy numPools
  if (numPoolsInput) {
    const count = typeof rockbridge.numPools === 'number' ? rockbridge.numPools : 2;
    numPoolsInput.value = String(count);
    updatePoolBlockVisibility(count);
  }

  // Copy markets
  if (marketCheckboxes?.length) {
    const set = new Set(rockbridge.markets || []);
    marketCheckboxes.forEach((cb) => {
      cb.checked = set.size ? set.has(cb.value) : cb.value === 'Columbia';
    });
  }
}


// === Switch between "Add new pool" and "Edit existing pool" ===

// --- Simple fade helpers for showing/hiding editor sections ---
const EDITOR_SECTION_FADE_MS = 300;

function fadeShowSection(el) {
  if (!el) return;
  if (!el.classList.contains('hidden')) return;

  el.classList.remove('hidden');
  el.style.opacity = '0';
  el.style.transition = `opacity ${EDITOR_SECTION_FADE_MS}ms ease`;
  el.style.pointerEvents = 'none';

  requestAnimationFrame(() => {
    el.style.opacity = '1';
    el.style.pointerEvents = 'auto';
  });
}

function fadeHideSection(el) {
  if (!el) return;
  if (el.classList.contains('hidden')) return;

  el.style.opacity = '0';
  el.style.transition = `opacity ${EDITOR_SECTION_FADE_MS}ms ease`;
  el.style.pointerEvents = 'none';

  window.setTimeout(() => {
    el.classList.add('hidden');
  }, EDITOR_SECTION_FADE_MS);
}

// === Switch between "Add new pool" and "Edit existing pool" ===
function toggleMode(mode) {
  const poolSelectWrapper   = document.getElementById('editorPoolSelectWrapper');
  const rockbridgeWrapper   = document.getElementById('rockbridgePresetWrapper');
  const poolMetadataSection = document.getElementById('poolMetadataSection');
  const supplyInfoSection   = document.getElementById('supplyInfoSection');
  const cleanlinessReportSection = document.getElementById('cleanlinessReportSection');
  const ruleEditorSection   = document.getElementById('ruleEditorSection');

  const addBtn  = document.getElementById('editorModeAdd');
  const editBtn = document.getElementById('editorModeEdit');

  if (addBtn && editBtn) {
    addBtn.classList.toggle('active', mode === 'add');
    editBtn.classList.toggle('active', mode === 'edit');
  }

  if (mode === 'add') {
    // "Add new pool" mode
    poolSelectWrapper?.classList.add('hidden');
    rockbridgeWrapper?.classList.remove('hidden');
    poolMetadataSection?.classList.remove('hidden');
    supplyInfoSection?.classList.remove('hidden');
    cleanlinessReportSection?.classList.remove('hidden');
    ruleEditorSection?.classList.remove('hidden');
    renderSupplyInfo({ supplyInfo: getDefaultSupplyInfo() });
    renderCleanlinessReportSettings({ cleanlinessReport: getDefaultCleanlinessReportSettings() });
  } else {
    // "Edit existing pool" mode
    poolSelectWrapper?.classList.remove('hidden');
    rockbridgeWrapper?.classList.add('hidden');

    const poolSelect = document.getElementById('editorPoolSelect');

    if (poolSelect && poolSelect.value) {
      poolMetadataSection?.classList.remove('hidden');
      supplyInfoSection?.classList.remove('hidden');
      cleanlinessReportSection?.classList.remove('hidden');
      ruleEditorSection?.classList.remove('hidden');
    } else {
      // Force selection before exposing the editor
      poolMetadataSection?.classList.add('hidden');
      supplyInfoSection?.classList.add('hidden');
      cleanlinessReportSection?.classList.add('hidden');
      ruleEditorSection?.classList.add('hidden');
    }
  }
}

async function cloneRockbridgePresets() {
  // Make sure we have the latest list of pools
  if (!poolsCache.length) {
    await refreshPools();
  }

  const rockbridge = poolsCache.find((pool) => getPoolName(pool) === 'Rockbridge');
  if (!rockbridge || !rockbridge.rules || !Array.isArray(rockbridge.rules.pools)) {
    console.warn('Rockbridge rules not found or malformed', rockbridge);
    showMessage('Rockbridge rules could not be loaded for presets.', 'error');
    return;
  }

  const rulesArray = rockbridge.rules.pools || [];
  const blocks = document.querySelectorAll(poolRuleContainerSelector);

  blocks.forEach((block, idx) => {
    const poolIndex = block.dataset.poolIndex;
    if (!poolIndex) return;

    // Pick the Rockbridge pool rules to clone into this block
    const fromDoc = rulesArray[idx] || rulesArray[0] || {};

    // Support both the new per-method shape and the older {ph, cl} shape.
    const methodDocs = Object.fromEntries(
      SANITATION_METHODS.map(method => [method, fromDoc[method] || (method === 'bleach' ? fromDoc : {})])
    );
    const phMethods = getPhMethodsFromDoc(fromDoc);

    // pH is shared across methods. Merge any separate ph rules.
    const sharedPh = SANITATION_METHODS.reduce((acc, method) => ({
      ...acc,
      ...(methodDocs[method]?.ph || {}),
    }), { ...(phMethods[DEFAULT_PH_RULE_METHOD]?.ph || {}) });
    const fallbackCl = SANITATION_METHODS
      .map(method => methodDocs[method]?.cl || {})
      .find(cl => Object.keys(cl).length > 0) || {};

    const state = getOrCreatePoolRuleState(poolIndex);
    state.phMethods = phMethods;

    SANITATION_METHODS.forEach((method) => {
      const hasMethodDoc = !!fromDoc[method] || (method === 'bleach' && (!!fromDoc.ph || !!fromDoc.cl));
      const methodCl = methodDocs[method]?.cl || {};
      state[method] = {
        ph: JSON.parse(JSON.stringify(sharedPh)),
        cl: JSON.parse(JSON.stringify(hasMethodDoc ? methodCl : fallbackCl)),
      };
    });

    // Default view is Bleach
    block.dataset.activePhMethod = DEFAULT_PH_RULE_METHOD;
    showRulesForMethod(block, 'bleach');
    block.dataset.activeMethod = 'bleach';
  });

  showMessage('Rockbridge presets applied.', 'success');
}

function resetPoolEditorState() {
  updateEditorPoolNameDisplay('');
  // Clear in-memory rule state
  Object.keys(ruleStateByPool).forEach((k) => delete ruleStateByPool[k]);
  Object.keys(activeSanitationByPool).forEach((k) => delete activeSanitationByPool[k]);

  // Clear rule textareas + concern dropdowns
  document.querySelectorAll(`#poolRuleBlocks ${RULE_RESPONSE_SELECTOR}`).forEach((t) => {
    setRuleContent(t, '');
  });

  document.querySelectorAll('#poolRuleBlocks select.concernLevel').forEach((sel) => {
    if ([...sel.options].some((o) => o.value === 'none')) sel.value = 'none';
    else sel.selectedIndex = 0;

    try {
      if (typeof applyConcernToRow === 'function') applyConcernToRow(sel);
    } catch {
      // ignore
    }
  });

  // Reset method tabs to bleach and refresh UI
  document.querySelectorAll('.pool-rule-block').forEach((block) => {
    block.dataset.activeMethod = 'bleach';
    block.dataset.activePhMethod = DEFAULT_PH_RULE_METHOD;

    block.querySelectorAll('.sanitation-tabs .sanitation-tab').forEach((btn) => {
      const method = btn.dataset.method || 'bleach';
      btn.classList.toggle('active', method === 'bleach');
    });
    block.querySelectorAll('.ph-rule-tab').forEach((btn) => {
      const method = btn.dataset.phMethod || DEFAULT_PH_RULE_METHOD;
      btn.classList.toggle('active', method === DEFAULT_PH_RULE_METHOD);
    });

    try {
      showRulesForMethod(block, 'bleach');
    } catch {
      // ignore
    }
  });

  // Clear metadata fields (they will be re-filled by presets or selected pool)
  const nameInput = document.getElementById('editorPoolName');
  if (nameInput) nameInput.value = '';

  const numPoolsInput = document.getElementById('editorNumPools');
  if (numPoolsInput) numPoolsInput.value = '2';

  document.querySelectorAll('input[name=\"editorMarket\"]').forEach((cb) => {
    cb.checked = false;
  });

  renderSupplyInfo({ supplyInfo: getDefaultSupplyInfo() });
  renderCleanlinessReportSettings({ cleanlinessReport: getDefaultCleanlinessReportSettings() });
  currentPoolId = '';
}

// ------------------------------------------------------------------
// Legacy alias: some older code still calls applyRockbridgePresets.
// Keep it as a thin wrapper around the new cloneRockbridgePresets.
// ------------------------------------------------------------------
async function applyRockbridgePresets() {
  console.warn(
    '[Pool Editor] applyRockbridgePresets is deprecated – using cloneRockbridgePresets instead.'
  );
  return cloneRockbridgePresets();
}

// Expose for any inline / global callers that still reference it
window.applyRockbridgePresets = applyRockbridgePresets;
 
function setActiveModeButton(mode) {
  const addBtn = document.getElementById('editorModeAdd');
  const editBtn = document.getElementById('editorModeEdit');

  if (!addBtn || !editBtn) return;

  addBtn.classList.toggle('active', mode === 'add');
  editBtn.classList.toggle('active', mode === 'edit');
}

function attachEditorEvents() {
  const addModeBtn = document.getElementById('editorModeAdd');
  const editModeBtn = document.getElementById('editorModeEdit');
  const poolSelect = document.getElementById('editorPoolSelect');
  const numPoolsSelect = document.getElementById('editorNumPools');

  if (addModeBtn && addModeBtn.dataset.editorModeBound !== 'true') {
    addModeBtn.dataset.editorModeBound = 'true';
    addModeBtn.addEventListener('click', async () => {
      activePoolLoadToken += 1;
      toggleMode('add');
      document.getElementById('ruleEditorContent')?.removeAttribute('hidden');

      currentPoolId = '';
      if (poolSelect) poolSelect.value = '';

      resetPoolEditorState();
      updateEditorPoolNameDisplay('New Pool');

      // Auto-apply Rockbridge defaults for new pools
      applyRockbridgeMetadataFromCache();

      const count = Math.max(1, Math.min(5, Number(numPoolsSelect?.value || 2)));
      updatePoolBlockVisibility(count);

      await cloneRockbridgePresets();

      // Start read-only; user must click Edit before making changes
      disableAllEditors();
    });
  }

  if (editModeBtn && editModeBtn.dataset.editorModeBound !== 'true') {
    editModeBtn.dataset.editorModeBound = 'true';
    editModeBtn.addEventListener('click', () => {
      activePoolLoadToken += 1;
      document.getElementById('ruleEditorContent')?.removeAttribute('hidden');
      currentPoolId = '';
      if (poolSelect) poolSelect.value = '';

      resetPoolEditorState();
      updatePoolBlockVisibility(0);
      disableAllEditors();
      toggleMode('edit');
    });
  }

  if (poolSelect && poolSelect.dataset.editorPoolSelectBound !== 'true') {
    poolSelect.dataset.editorPoolSelectBound = 'true';
    poolSelect.addEventListener('change', async () => {
      const selectedId = poolSelect.value;
      const previousPoolId = currentPoolId;

      const savedBeforeSwitch = await saveCurrentPoolBeforeSwitch(selectedId);
      if (!savedBeforeSwitch) {
        if (previousPoolId) poolSelect.value = previousPoolId;
        return;
      }

      if (!selectedId) {
        activePoolLoadToken += 1;
        toggleMode('edit');
        resetPoolEditorState();
        updatePoolBlockVisibility(0);
        disableAllEditors();
        return;
      }

      const poolDoc = findPoolById(selectedId);
      if (!poolDoc) {
        showMessage('Selected pool not found in cache. Try refreshing.', true);
        return;
      }

      const loadToken = ++activePoolLoadToken;
      resetPoolEditorState();

      await loadPoolIntoEditor(poolDoc, loadToken);
      if (loadToken !== activePoolLoadToken) return;

      // Ensure sections are visible in edit mode once selected
      toggleMode('edit');

      // Lock everything until Edit is clicked
      disableAllEditors();
    });
  }

  if (numPoolsSelect && numPoolsSelect.dataset.editorPoolCountBound !== 'true') {
    numPoolsSelect.dataset.editorPoolCountBound = 'true';
    numPoolsSelect.addEventListener('change', () => {
      const count = Math.max(1, Math.min(5, Number(numPoolsSelect.value || 1)));
      updatePoolBlockVisibility(count);
    });
  }
}

const activeSanitationByPool = {};

function setupPhRuleTabs() {
  const blocks = document.querySelectorAll(poolRuleContainerSelector);

  blocks.forEach((block) => {
    const tabs = block.querySelector('.ph-rule-tabs');
    if (!tabs) return;

    const buttons = Array.from(tabs.querySelectorAll('.ph-rule-tab'));
    if (!buttons.length) return;

    const updateVisual = (activeMethod) => {
      buttons.forEach((btn) => {
        const method = btn.dataset.phMethod || DEFAULT_PH_RULE_METHOD;
        btn.classList.toggle('active', method === activeMethod);
      });
    };

    if (tabs.dataset.phTabsBound !== 'true') {
      tabs.dataset.phTabsBound = 'true';
      buttons.forEach((tab) => {
        tab.addEventListener('click', () => {
          const newMethod = tab.dataset.phMethod || DEFAULT_PH_RULE_METHOD;
          const currentMethod = getActivePhMethod(block);
          if (newMethod === currentMethod) return;

          captureRulesFromBlock(block, getActiveSanitationMethod(block));
          showRulesForPhMethod(block, newMethod);
          updateVisual(newMethod);
        });
      });
    }

    const initialMethod = getActivePhMethod(block);
    block.dataset.activePhMethod = initialMethod;
    updateVisual(initialMethod);
  });
}

function setupSanitationTabs() {
  const blocks = document.querySelectorAll(poolRuleContainerSelector);

  blocks.forEach((block) => {
    const buttons = getSanitationMethodTabs(block);
    if (!buttons.length) return;
    const tabs = buttons[0].closest('.sanitation-tabs');
    if (!tabs) return;

    const updateVisual = (activeMethod) => {
      updateSanitationTabVisuals(block, activeMethod);
    };

    if (tabs.dataset.sanitationTabsBound !== 'true') {
      tabs.dataset.sanitationTabsBound = 'true';
      buttons.forEach((tab) => {
        tab.addEventListener('click', () => {
          const newMethod = tab.dataset.method || 'bleach';
          const currentMethod = getActiveSanitationMethod(block);
          if (newMethod === currentMethod) return;

          // Save the currently visible rules under the old method
          captureRulesFromBlock(block, currentMethod);

          // Switch method in state + DOM
          showRulesForMethod(block, newMethod);
          block.dataset.activeMethod = newMethod;
          activeSanitationByPool[block.dataset.poolIndex] = newMethod;

          updateVisual(newMethod);
        });
      });
    }

    const initialMethod =
      activeSanitationByPool[block.dataset.poolIndex] ||
      getActiveSanitationMethod(block) ||
      'bleach';

    block.dataset.activeMethod = initialMethod;
    updateVisual(initialMethod);
  });
}

function applyConcernToRow(select) {
  const row = select.closest('.table-row');
  if (!row) return;

  const responseArea = row.querySelector(RULE_RESPONSE_SELECTOR);

  // remove previous concern classes (row keeps class for CSS parent selectors; response area is not colored)
  ['concern-none', 'concern-minor', 'concern-major'].forEach((cls) => {
    row.classList.remove(cls);
    select.classList.remove(cls);
  });

  const level = select.value || 'none';
  const cls =
    (level === 'major' || level === 'red') ? 'concern-major' :
    (level === 'minor' || level === 'yellow') ? 'concern-minor' :
    'concern-none';

  row.classList.add(cls);
  select.classList.add(cls);

  if (level === 'major' || level === 'red') {
    select.style.backgroundColor = '#8b0000';
    select.style.color = '#fff';
  } else if (level === 'minor' || level === 'yellow') {
    select.style.backgroundColor = '#c89a00';
    select.style.color = '#fff';
  } else {
    select.style.backgroundColor = '';
    select.style.color = '';
  }
}

function wireConcernDropdowns() {
  document.querySelectorAll('.concernLevel').forEach((sel) => {
    sel.addEventListener('change', () => applyConcernToRow(sel));
    // apply initial state from saved value
    applyConcernToRow(sel);
  });
}

function showEditorModalOverlay() {
  const overlay = document.getElementById('settingsOverlay');
  if (!overlay) return null;
  overlay.style.display = 'block';
  requestAnimationFrame(() => overlay.classList.add('visible'));
  return overlay;
}

function hideEditorModalOverlay() {
  const overlay = document.getElementById('settingsOverlay');
  const settingsModal = document.getElementById('settingsModal');
  const deleteModal = document.getElementById('deletePoolModal');
  const deleteOpen = deleteModal && deleteModal.style.display !== 'none' && deleteModal.classList.contains('visible');
  const settingsOpen = settingsModal && settingsModal.classList.contains('visible');
  if (!overlay || deleteOpen || settingsOpen) return;
  overlay.classList.remove('visible');
  setTimeout(() => {
    if (!overlay.classList.contains('visible')) overlay.style.display = 'none';
  }, 320); // after the 0.3s fade-out
}

function setupDeletePool() {
  const modal = document.getElementById('deletePoolModal');
  const confirmBtn = document.getElementById('confirmDeletePoolBtn');
  const cancelBtn = document.getElementById('cancelDeletePoolBtn');

  if (!modal || !confirmBtn || !cancelBtn) {
    console.warn('Delete pool UI not fully present.');
    return;
  }

  const topDeleteBtn = document.getElementById('editorTopDeleteBtn');
  if (!topDeleteBtn || topDeleteBtn.dataset.deletePoolBound === 'true') return;
  topDeleteBtn.dataset.deletePoolBound = 'true';

  const closeModal = () => {
    modal.classList.remove('visible');
    setTimeout(() => {
      if (!modal.classList.contains('visible')) modal.style.display = 'none';
      hideEditorModalOverlay();
    }, 320); // after the 0.3s fade-out
  };

  const onDocClick = (evt) => {
    if (modal.style.display !== 'none' && !modal.contains(evt.target)) {
      closeModal();
    }
  };

  modal.addEventListener('click', (evt) => evt.stopPropagation());

  topDeleteBtn.addEventListener('click', () => {
    if (!currentPoolId) {
      showMessage('You can only delete an existing saved pool.', 'warning');
      return;
    }
    const overlay = showEditorModalOverlay();
    modal.style.display = 'block';
    requestAnimationFrame(() => modal.classList.add('visible'));
    overlay?.addEventListener('click', closeModal, { once: true });
    setTimeout(() => document.addEventListener('click', onDocClick, { once: true }), 0);
  });

  cancelBtn.addEventListener('click', closeModal);

  confirmBtn.addEventListener('click', async () => {
    if (!currentPoolId) return;

    const deletedPoolName = getPoolName(findPoolById(currentPoolId)) || currentPoolId;
    const originalText = confirmBtn.textContent;
    confirmBtn.disabled = true;
    confirmBtn.textContent = 'Deleting...';

    try {
      const result = await deletePoolDoc(currentPoolId);

      if (!result) {
        console.error('deletePoolDoc indicated failure for id:', currentPoolId, 'result:', result);
        showMessage('Could not delete pool. Check console for details.', 'error');
        return;
      }

      closeModal();
      await refreshPools();

      const poolSelect = document.getElementById('editorPoolSelect');
      if (poolSelect) poolSelect.value = '';
      currentPoolId = '';

      const metadataSection = document.getElementById('poolMetadataSection');
      const ruleSection = document.getElementById('ruleEditorSection');
      metadataSection?.classList.add('hidden');
      ruleSection?.classList.add('hidden');

      showMessage(`${deletedPoolName} deleted.`, 'success');
    } catch (err) {
      console.error('Error deleting pool:', err);
      showMessage(`Could not delete pool: ${err?.message || String(err)}`, 'error');
    } finally {
      confirmBtn.disabled = false;
      confirmBtn.textContent = originalText;
    }
  });
}

// Utility: make sure rule textareas/selects inside #poolRuleBlocks
// don't share the same id attribute. This prevents
// "Duplicate form field id in the same form" warnings at runtime.
function dedupeRuleFieldIds() {
  const seen = Object.create(null);

  const fields = document.querySelectorAll(
    `#poolRuleBlocks ${RULE_RESPONSE_SELECTOR}[id], #poolRuleBlocks select[id]`
  );

  fields.forEach((el) => {
    const originalId = el.id;
    if (!originalId) return;

    if (!seen[originalId]) {
      // first time we've seen this id – keep it as‑is
      seen[originalId] = 1;
      return;
    }

    // Subsequent duplicates: give them a unique suffix
    let counter = ++seen[originalId];
    let newId = `${originalId}__${counter}`;

    // Just in case something else already has that id
    while (document.getElementById(newId)) {
      counter += 1;
      newId = `${originalId}__${counter}`;
    }

    el.id = newId;
  });
}

function formatRuleValueLabel(valueKey) {
  return String(valueKey || '')
    .replace(/^lt_/, 'less than ')
    .replace(/^gt_/, 'greater than ')
    .replace(/_/g, '.');
}

function labelRuleControl(el) {
  const id = el.id || '';
  const match = id.match(/^pool(\d+)_(ph|cl)_(.+?)(?:_level)?(?:__\d+)?$/);
  if (!match) return;

  const [, poolIndex, metricKey, valueKey] = match;
  const metricLabel = metricKey === 'ph' ? 'pH' : 'chlorine';
  const valueLabel = formatRuleValueLabel(valueKey);
  const fieldType = el.matches('select') ? 'concern level' : 'response';
  el.setAttribute('aria-label', `Pool ${poolIndex} ${metricLabel} ${valueLabel} ${fieldType}`);
}

function ensureEditorAccessibility() {
  document.querySelectorAll('.pool-rule-block').forEach((block) => {
    const poolIndex = block.dataset.poolIndex || '';
    if (!poolIndex) return;

    const poolNameInput = block.querySelector('.pool-name-input');
    if (poolNameInput) {
      if (!poolNameInput.id) poolNameInput.id = `pool${poolIndex}_name`;
      poolNameInput.setAttribute('aria-label', `Pool ${poolIndex} name`);
    }

    const autoControllerCheckbox = block.querySelector('.pool-auto-controller-checkbox');
    if (autoControllerCheckbox) {
      if (!autoControllerCheckbox.id) autoControllerCheckbox.id = `pool${poolIndex}_auto_controller`;
      autoControllerCheckbox.setAttribute('aria-label', `Pool ${poolIndex} auto controller`);
    }
    const weeklyBackwashCheckbox = block.querySelector('.pool-weekly-backwash-checkbox');
    if (weeklyBackwashCheckbox) {
      if (!weeklyBackwashCheckbox.id) weeklyBackwashCheckbox.id = `pool${poolIndex}_weekly_backwash_required`;
      weeklyBackwashCheckbox.setAttribute('aria-label', `Pool ${poolIndex} requires weekly backwashing`);
    }

    block.querySelectorAll('.copy-rules-location').forEach((copyLocation) => {
      const copyKind = copyLocation.closest('.copy-rules-row')?.dataset.copyKind || 'rules';
      if (!copyLocation.id) copyLocation.id = `pool${poolIndex}_copy_location`;
      copyLocation.setAttribute('aria-label', `Pool ${poolIndex} ${copyKind} copy from facility`);
    });

    block.querySelectorAll('.copy-rules-block').forEach((copyBlock) => {
      const copyKind = copyBlock.closest('.copy-rules-row')?.dataset.copyKind || 'rules';
      if (!copyBlock.id) copyBlock.id = `pool${poolIndex}_copy_block`;
      copyBlock.setAttribute('aria-label', `Pool ${poolIndex} ${copyKind} copy from rule block`);
    });

    block.querySelectorAll('.copy-rules-btn').forEach((copyBtn) => {
      const copyKind = copyBtn.closest('.copy-rules-row')?.dataset.copyKind || 'rules';
      copyBtn.setAttribute('aria-label', `Copy ${copyKind} rules into Pool ${poolIndex}`);
    });

    block.querySelectorAll('.sanitation-tabs .sanitation-tab').forEach((tab) => {
      const method = tab.dataset.method || tab.textContent.trim() || 'sanitation';
      tab.setAttribute('aria-label', `Pool ${poolIndex} ${method} rules`);
    });
    block.querySelectorAll('.ph-rule-tab').forEach((tab) => {
      const method = tab.textContent.trim() || 'pH';
      tab.setAttribute('aria-label', `Pool ${poolIndex} ${method} pH rules`);
    });
  });

  document.querySelectorAll(`#poolRuleBlocks ${RULE_RESPONSE_SELECTOR}[id], #poolRuleBlocks select.concernLevel[id]`).forEach(labelRuleControl);

  const marketOptions = document.querySelector('#poolMetadataSection .market-options');
  if (marketOptions) {
    marketOptions.setAttribute('role', 'group');
    marketOptions.setAttribute('aria-label', 'Markets');
    marketOptions.querySelectorAll('input[name="editorMarket"]').forEach((input) => {
      input.setAttribute('aria-label', `${input.value} market`);
    });
  }

  document.getElementById('employeeFileInput')?.setAttribute('aria-label', 'Employee file');
  document.getElementById('employeeMarketFilter')?.setAttribute('aria-label', 'Filter employees by market');
  document.getElementById('employeePoolFilter')?.setAttribute('aria-label', 'Filter employees by home pool');
  document.getElementById('darkModeToggle')?.setAttribute('aria-label', 'Toggle dark mode');
}

function ensureAutoControllerToggles() {
  document.querySelectorAll('.pool-rule-block').forEach((block) => {
    const title = block.querySelector('.pool-rule-title');
    if (!title) return;
    const poolIndex = block.dataset.poolIndex || '';

    let autoToggle = block.querySelector('.pool-auto-controller-toggle');
    if (!autoToggle) {
      autoToggle = document.createElement('label');
      autoToggle.className = 'pool-auto-controller-toggle pool-rule-option-toggle';
      autoToggle.innerHTML = `
        <input type="checkbox" class="market-filter-checkbox pool-auto-controller-checkbox" data-pool-index="${poolIndex}">
        <span>Auto Controller</span>
      `;
      title.insertAdjacentElement('afterend', autoToggle);
    } else {
      autoToggle.classList.add('pool-rule-option-toggle');
    }

    if (!block.querySelector('.pool-weekly-backwash-toggle')) {
      const backwashToggle = document.createElement('label');
      backwashToggle.className = 'pool-weekly-backwash-toggle pool-rule-option-toggle';
      backwashToggle.innerHTML = `
        <input type="checkbox" class="market-filter-checkbox pool-weekly-backwash-checkbox" data-pool-index="${poolIndex}" checked>
        <span>Requires Weekly Backwashing.</span>
      `;
      autoToggle.insertAdjacentElement('afterend', backwashToggle);
    }

    if (!block.querySelector('.pool-chem-photo-toggle')) {
      const chemPhotoToggle = document.createElement('label');
      chemPhotoToggle.className = 'pool-chem-photo-toggle pool-rule-option-toggle';
      chemPhotoToggle.innerHTML = `
        <input type="checkbox" class="market-filter-checkbox pool-chem-photo-checkbox" data-pool-index="${poolIndex}">
        <span>Requires photos for pool chemistry logs.</span>
      `;
      const cb = chemPhotoToggle.querySelector('.pool-chem-photo-checkbox');
      if (cb) cb.checked = false;
      const backwashToggle = block.querySelector('.pool-weekly-backwash-toggle');
      (backwashToggle || autoToggle).insertAdjacentElement('afterend', chemPhotoToggle);
    }
  });
}

// ---- Copy Existing Rules ----

function getSanitationMethodLabel(method) {
  return {
    bleach: 'Bleach',
    granular: 'Granular',
    tablet: 'Tablet',
    off: 'No Changes',
  }[method] || 'Bleach';
}

async function getLatestPoolForCopy(poolId) {
  let fallbackPool = poolsCache.find(p => p.id === poolId) || null;

  try {
    poolsCache = await getPools();
    fallbackPool = poolsCache.find(p => p.id === poolId) || fallbackPool;
  } catch (err) {
    console.warn('Unable to fetch the latest pool rules for copy; using cached rules.', err);
  }

  return fallbackPool;
}

function getRulesForMethodCopy(sourcePoolRules = {}, method = 'bleach', phMethod = DEFAULT_PH_RULE_METHOD) {
  const sourceHasLegacyShape = sourcePoolRules.ph || sourcePoolRules.cl;
  const hasMethodDoc = !!sourcePoolRules[method];
  const methodDoc = hasMethodDoc ? sourcePoolRules[method] : (sourceHasLegacyShape ? sourcePoolRules : {});
  const phMethods = getPhMethodsFromDoc(sourcePoolRules);
  const directCl = methodDoc.cl || {};
  const clSource = hasMethodDoc || sourceHasLegacyShape ? directCl : {};

  return {
    ph: cloneRuleMap(phMethods[phMethod]?.ph || phMethods[DEFAULT_PH_RULE_METHOD]?.ph || {}),
    cl: cloneRuleMap(clSource),
  };
}

function getRulesForCopyPool(pool, blockIdx) {
  const rulesForPools = pool?.rules?.pools || [];
  if (rulesForPools.length) return rulesForPools[blockIdx] || null;

  const legacyRules = extractLegacyRulesFromDoc(pool?.rawData || pool, blockIdx + 1);
  return Object.fromEntries(
    [
      ['phMethods', {
        muriaticAcid: { ph: cloneRuleMap(legacyRules.ph) },
        noChanges: { ph: cloneRuleMap(legacyRules.ph) },
      }],
      ...SANITATION_METHODS.map(method => [
        method,
        {
          ph: cloneRuleMap(legacyRules.ph),
          cl: cloneRuleMap(legacyRules.cl),
        },
      ]),
    ]
  );
}

function populateCopyRulesLocationSelects() {
  const locationSelects = document.querySelectorAll('.copy-rules-location');
  if (!locationSelects.length) return;

  const marketMap = {};
  poolsCache.forEach(pool => {
    const markets = Array.isArray(pool.markets) ? pool.markets
      : (pool.market ? [pool.market] : ['Other']);
    const primary = markets[0] || 'Other';
    if (!marketMap[primary]) marketMap[primary] = [];
    marketMap[primary].push(pool);
  });

  locationSelects.forEach(select => {
    const currentVal = select.value;
    select.innerHTML = '<option value="">— Pool location —</option>';
    Object.keys(marketMap).sort().forEach(market => {
      const group = document.createElement('optgroup');
      group.label = market;
      marketMap[market].sort((a, b) => getPoolName(a).localeCompare(getPoolName(b))).forEach(pool => {
        const opt = document.createElement('option');
        opt.value = pool.id;
        opt.textContent = getPoolName(pool);
        group.appendChild(opt);
      });
      select.appendChild(group);
    });
    if (currentVal) select.value = currentVal;
  });
}

function wireCopyRulesDropdowns() {
  document.querySelectorAll('.copy-rules-row').forEach(copyRow => {
    if (copyRow.dataset.copyRulesBound === 'true') return;
    copyRow.dataset.copyRulesBound = 'true';

    const locationSelect = copyRow.querySelector('.copy-rules-location');
    const blockSelect = copyRow.querySelector('.copy-rules-block');
    const copyBtn = copyRow.querySelector('.copy-rules-btn');
    if (!locationSelect || !blockSelect || !copyBtn) return;

    const poolIndex = locationSelect.dataset.poolIndex;
    const copyKind = copyRow.dataset.copyKind || 'cl';

    locationSelect.addEventListener('change', async () => {
      const poolId = locationSelect.value;
      blockSelect.innerHTML = '<option value="">— Rule block —</option>';
      blockSelect.disabled = true;
      copyBtn.disabled = true;
      if (!poolId) return;

      const pool = await getLatestPoolForCopy(poolId);
      if (!pool) return;

      const rulesForPools = pool.rules?.pools || [];
      if (rulesForPools.length) {
        rulesForPools.forEach((poolRule, idx) => {
          const opt = document.createElement('option');
          opt.value = String(idx);
          opt.textContent = poolRule.poolName || `Pool ${idx + 1}`;
          blockSelect.appendChild(opt);
        });
      } else {
        const opt = document.createElement('option');
        opt.value = '0';
        opt.textContent = getPoolName(pool) || 'Pool 1';
        blockSelect.appendChild(opt);
      }

      blockSelect.disabled = false;
      copyBtn.disabled = false;
    });

    copyBtn.addEventListener('click', async () => {
      const poolId = locationSelect.value;
      if (!poolId || blockSelect.value === '') return;

      const blockIdx = Number(blockSelect.value);
      const targetBlock = document.querySelector(`.pool-rule-block[data-pool-index="${poolIndex}"]`);
      if (!targetBlock) return;

      const activeMethod = getActiveSanitationMethod(targetBlock);
      const activePhMethod = getActivePhMethod(targetBlock);
      const originalText = copyBtn.textContent;
      copyBtn.disabled = true;
      copyBtn.textContent = 'Copying...';

      try {
        const pool = await getLatestPoolForCopy(poolId);
        if (!pool) {
          showMessage('Could not find the selected pool to copy from.', 'error');
          return;
        }

        const sourcePoolRules = getRulesForCopyPool(pool, blockIdx);
        if (!sourcePoolRules) {
          showMessage('No saved rule block was found for that pool.', 'error');
          return;
        }

        captureRulesFromBlock(targetBlock, activeMethod);
        const state = getOrCreatePoolRuleState(poolIndex);
        const copiedRules = getRulesForMethodCopy(sourcePoolRules, activeMethod, activePhMethod);

        if (copyKind === 'ph') {
          if (!state.phMethods) state.phMethods = createEmptyPhMethods();
          if (!state.phMethods[activePhMethod]) state.phMethods[activePhMethod] = createEmptyPhMethodRules();
          state.phMethods[activePhMethod].ph = cloneRuleMap(copiedRules.ph);
          const defaultPh = state.phMethods[DEFAULT_PH_RULE_METHOD]?.ph || {};
          SANITATION_METHODS.forEach((method) => {
            if (!state[method]) state[method] = createEmptyMethodRules();
            state[method].ph = cloneRuleMap(defaultPh);
          });
          showRulesForPhMethod(targetBlock, activePhMethod);
          showMessage(`${activePhMethod === 'noChanges' ? 'No Changes' : 'Muriatic Acid'} pH rules copied into Pool ${poolIndex}.`, 'success');
        } else {
          if (!state[activeMethod]) state[activeMethod] = createEmptyMethodRules();
          state[activeMethod].cl = cloneRuleMap(copiedRules.cl);
          const phRules = state.phMethods?.[activePhMethod]?.ph || state[activeMethod].ph || {};
          targetBlock.dataset.activeMethod = activeMethod;
          updateSanitationTabVisuals(targetBlock, activeMethod);
          applyRuleToInputs(targetBlock, { ph: phRules, cl: state[activeMethod].cl || {} });
          showMessage(`${getSanitationMethodLabel(activeMethod)} chlorine rules copied into Pool ${poolIndex}.`, 'success');
        }

        locationSelect.value = '';
        blockSelect.innerHTML = '<option value="">— Rule block —</option>';
        blockSelect.disabled = true;
      } catch (err) {
        console.error('Error copying rules:', err);
        showMessage(`Could not copy rules: ${err?.message || String(err)}`, 'error');
      } finally {
        copyBtn.textContent = originalText;
        copyBtn.disabled = !locationSelect.value || blockSelect.value === '';
      }
    });
  });
}

async function initEditor() {
  removePoolShapeGallonage();
  ensureAutoControllerToggles();
  startPoolListener();
  await refreshPools();
  await loadCleanlinessQuestionBank();
  convertRuleTextareasToRichEditors();
  removeDuplicateRuleHeaderControls();
  setupEditorAccordions();

  // Deduplicate any repeated ids in the rule blocks BEFORE wiring events
  if (typeof dedupeRuleFieldIds === 'function') {
    dedupeRuleFieldIds();
  }
  ensureEditorAccessibility();

  wireMetadataButtons();
  wireSupplyInfoButtons();
  wireCleanlinessReportButtons();
  wireBlockButtons();
  wireRuleEditorSectionToggle();
  injectFormattingToolbars();
  wireAutoResizeRuleTextareas();
  setupPhRuleTabs();
  setupSanitationTabs();
  wireConcernDropdowns();
  setupDeletePool();
  wireCopyRulesDropdowns();
  populateCopyRulesLocationSelects();

  relabelConcernOptions();
  attachEditorEvents();

  const editorSection = document.getElementById('poolRuleEditorSection');
  if (editorSection) editorSection.classList.remove('hidden');

  // Start with only the two mode buttons visible
  disableAllEditors();

  // Initialize the site editor tab structure and audit editor
  initAuditEditor();
}

function onSaveSuccess(poolId) {
  showMessage('Saved', 'success');
  refreshPools();
  currentPoolId = poolId;
  const poolNameInput = document.getElementById('editorPoolName');
  updateEditorPoolNameDisplay(poolNameInput?.value || '');
}

window.initEditor = initEditor;
window.cloneRockbridgePresets = cloneRockbridgePresets;

// ================================================================
// SITE EDITOR TABS
// ================================================================

function setupSiteEditorTabs() {
  const tabs = document.querySelectorAll('#siteEditorTabs .emp-page-tab');
  if (!tabs.length) return;

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      tabs.forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.dataset.tab;
      document.getElementById('facilityMetadataPanel')?.classList.toggle('hidden', target !== 'facility-metadata');
      document.getElementById('auditsInspectionsPanel')?.classList.toggle('hidden', target !== 'audits-inspections');
    });
  });
}

// ================================================================
// AUDIT EDITOR
// ================================================================

let currentAuditId = '';
let currentAuditMode = null; // 'add' | 'edit'
let currentAuditPublished = false;
let auditAutoSaveTimer = null;

// Styled "Are you sure?" popup from script.js; falls back to the browser's box if it isn't loaded yet.
async function confirmPoolProAction(options) {
  if (typeof window.showPoolProConfirmation === 'function') return window.showPoolProConfirmation(options);
  return window.confirm(options?.message || 'Are you sure?');
}

function auditsCollectionRef() {
  return collection(db, 'audits');
}

async function getAudits() {
  const snap = await getDocs(auditsCollectionRef());
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

// What the Audits page shows. Publish/Republish refresh it; Save never touches it.
function buildPublishedAuditSnapshot(data = {}) {
  return {
    title: data.title || '',
    instructions: data.instructions || '',
    sections: Array.isArray(data.sections) ? data.sections : [],
    passScore: data.passScore != null ? data.passScore : 80,
  };
}

// Order-independent comparison (Firestore doesn't keep map key order)
function stableAuditJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableAuditJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableAuditJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

async function saveAuditDoc(auditIdOrNull, data) {
  if (auditIdOrNull) {
    await setDoc(doc(db, 'audits', auditIdOrNull), data, { merge: true });
    return auditIdOrNull;
  }
  const ref = await addDoc(auditsCollectionRef(), data);
  return ref.id;
}

async function deleteAuditDoc(auditId) {
  await deleteDoc(doc(db, 'audits', auditId));
}

function readAuditEditorToObject() {
  const title = document.getElementById('auditEditorTitle')?.value.trim() || '';
  const passPercent = parseInt(document.getElementById('auditEditorOverallPassScore')?.value, 10) || 80;

  const sections = [];
  document.querySelectorAll('#auditSectionsContainer .audit-section-block').forEach((secBlock) => {
    sections.push(readSectionFromBlock(secBlock));
  });

  const notesEl = document.getElementById('auditEditorNotes');
  const notes = notesEl ? sanitizeRuleMarkup(notesEl.innerHTML.trim()) : '';
  const instructionsEl = document.getElementById('auditEditorInstructions');
  const instructions = instructionsEl ? sanitizeRuleMarkup(instructionsEl.innerHTML.trim()) : '';

  const data = { title, instructions, sections, passScore: passPercent, notes };
  return data;
}

function readSectionFromBlock(secBlock) {
  const secTitle = secBlock.querySelector('.audit-section-title')?.value.trim() || '';
  const subheading = secBlock.querySelector('.audit-section-subheading')?.value.trim() || 'Requirements and Questions';
  const hasScenarios = secBlock.querySelector('.audit-section-has-scenarios')?.checked || false;

  const section = {
    title: secTitle,
    subheading,
    checkboxHeader: 'Correctly Demonstrated (✓)',
  };

  if (hasScenarios) {
    section.scenarios = [];
    secBlock.querySelectorAll('.audit-scenario-block').forEach((scenBlock) => {
      section.scenarios.push(readScenarioFromBlock(scenBlock));
    });
  } else {
    section.rows = readRowsFromContainer(secBlock.querySelector('.audit-rows-container'));
  }
  return section;
}

function readScenarioFromBlock(scenBlock) {
  const label = scenBlock.querySelector('.audit-scenario-label')?.value.trim() || '';
  const passScore = parseInt(scenBlock.querySelector('.audit-scenario-pass-score')?.value, 10) || 0;
  const rows = readRowsFromContainer(scenBlock.querySelector('.audit-rows-container'));
  const maxScore = rows.reduce((s, r) => s + (r.points || 1), 0);
  return { label, passScore, maxScore, rows };
}

function readRowFromBlock(rowBlock) {
  const textEl = rowBlock.querySelector('.audit-row-text');
  const text = textEl
    ? (textEl.getAttribute('contenteditable') !== null ? textEl.innerHTML.trim() : textEl.value.trim())
    : '';
  const points = parseInt(rowBlock.querySelector('.audit-row-points')?.value, 10) || 1;
  const autoFail = rowBlock.querySelector('.audit-row-autofail')?.checked || false;
  const row = { id: rowBlock.dataset.rowId || makeAuditRowId(), text, points };
  if (autoFail) row.autoFail = true;
  if (rowBlock.querySelector('.audit-row-per-rescuer')?.checked) row.perRescuer = true;
  return row;
}

function readRowsFromContainer(container) {
  if (!container) return [];
  // :scope > keeps a section's rows separate from rows nested inside its scenarios
  return Array.from(container.querySelectorAll(':scope > .audit-row-block')).map(readRowFromBlock);
}

// --- Drag to reorder (hamburger handles) -----------------------------------
// Requirements can move between any requirement lists, scenarios between scenario lists,
// sections within the audit. Works with mouse, touch and pen; arrow keys move one step.
const AUDIT_DRAG_TYPES = {
  row: { item: '.audit-row-block', container: '.audit-rows-container', label: 'requirement' },
  scenario: { item: '.audit-scenario-block', container: '.audit-scenarios-wrap', label: 'scenario' },
  section: { item: '.audit-section-block', container: '#auditSectionsContainer', label: 'section' },
};

function buildAuditDragHandle(kind) {
  const handle = document.createElement('button');
  handle.type = 'button';
  handle.className = `audit-drag-handle audit-drag-handle--${kind}`;
  handle.dataset.dragKind = kind;
  handle.title = `Drag to move this ${AUDIT_DRAG_TYPES[kind].label}`;
  handle.setAttribute('aria-label', `Move ${AUDIT_DRAG_TYPES[kind].label} (drag, or use the up and down arrow keys)`);
  handle.innerHTML = '<span></span><span></span><span></span>';
  handle.addEventListener('pointerdown', (event) => startAuditDrag(event, handle, kind));
  handle.addEventListener('keydown', (event) => moveAuditItemByKey(event, handle, kind));
  return handle;
}

function afterAuditItemMoved() {
  renumberAuditSections();
  document.querySelectorAll('#auditSectionsContainer .audit-scenarios-wrap').forEach(renumberAuditScenarios);
  scheduleAuditAutoSave();
}

function moveAuditItemByKey(event, handle, kind) {
  if (handle.disabled || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
  event.preventDefault();
  const item = handle.closest(AUDIT_DRAG_TYPES[kind].item);
  const selector = AUDIT_DRAG_TYPES[kind].item;
  let sibling = event.key === 'ArrowUp' ? item.previousElementSibling : item.nextElementSibling;
  while (sibling && !sibling.matches(selector)) {
    sibling = event.key === 'ArrowUp' ? sibling.previousElementSibling : sibling.nextElementSibling;
  }
  if (!sibling) return;
  pushAuditUndo(item, { type: 'moved', node: item, container: item.parentElement, index: getAuditItemIndex(item, selector), selector });
  if (event.key === 'ArrowUp') sibling.before(item);
  else sibling.after(item);
  handle.focus();
  afterAuditItemMoved();
}

function startAuditDrag(event, handle, kind) {
  if (handle.disabled || (event.pointerType === 'mouse' && event.button !== 0)) return;
  const config = AUDIT_DRAG_TYPES[kind];
  const item = handle.closest(config.item);
  if (!item) return;
  event.preventDefault();
  handle.setPointerCapture?.(event.pointerId);
  // Remember where the item started (for Undo) and freeze every "Requirement #" until the drop
  const originContainer = item.parentElement;
  const originIndex = getAuditItemIndex(item, config.item);
  freezeAuditRequirementNumbers();
  item.classList.add('audit-dragging');
  document.body.classList.add('audit-drag-active');

  let pointerX = event.clientX;
  let pointerY = event.clientY;
  let moved = false;
  let scrollFrame = null;

  const reposition = () => {
    const under = document.elementFromPoint(pointerX, pointerY);
    if (!under || item.contains(under)) return;
    const target = under.closest(config.item);
    if (target && target !== item && !target.contains(item) && document.getElementById('auditSectionsContainer')?.contains(target)) {
      const rect = target.getBoundingClientRect();
      const upperHalf = pointerY < rect.top + rect.height / 2;
      if (target.parentElement !== item.parentElement) {
        // Moving into another list: drop above or below the item under the pointer
        if (upperHalf) target.before(item); else target.after(item);
        moved = true;
        return;
      }
      // Same list: swap once the pointer passes the neighbour's midpoint (prevents flicker)
      const targetIsAfter = !!(item.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (targetIsAfter && !upperHalf) { target.after(item); moved = true; }
      else if (!targetIsAfter && upperHalf) { target.before(item); moved = true; }
      return;
    }
    // Dropping into an empty list of the same kind
    const container = under.closest(config.container);
    if (container && !item.contains(container) && !container.querySelector(`:scope > ${config.item}`)) {
      container.appendChild(item);
      moved = true;
    }
  };

  const autoScroll = () => {
    const topZone = 150;
    const bottomZone = window.innerHeight - 70;
    let delta = 0;
    if (pointerY < topZone) delta = -Math.ceil((topZone - pointerY) / 6);
    else if (pointerY > bottomZone) delta = Math.ceil((pointerY - bottomZone) / 6);
    if (delta) {
      window.scrollBy(0, delta);
      reposition();
    }
    scrollFrame = requestAnimationFrame(autoScroll);
  };
  scrollFrame = requestAnimationFrame(autoScroll);

  const onMove = (moveEvent) => {
    pointerX = moveEvent.clientX;
    pointerY = moveEvent.clientY;
    reposition();
  };
  // Listen on window: moving the item in the DOM releases the handle's pointer capture
  const onEnd = () => {
    cancelAnimationFrame(scrollFrame);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onEnd);
    window.removeEventListener('pointercancel', onEnd);
    item.classList.remove('audit-dragging');
    document.body.classList.remove('audit-drag-active');
    unfreezeAuditRequirementNumbers();
    const reallyMoved = moved && (item.parentElement !== originContainer || getAuditItemIndex(item, config.item) !== originIndex);
    if (reallyMoved) {
      pushAuditUndo(item, { type: 'moved', node: item, container: originContainer, index: originIndex, selector: config.item });
      afterAuditItemMoved();
    }
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onEnd);
  window.addEventListener('pointercancel', onEnd);
}

// Section headers pin just below the Structure and Content Edit/Save bar, whose height varies
function trackAuditFormatActionsHeight() {
  const section = document.getElementById('auditFormatSection');
  const bar = section?.querySelector('.editor-section-sticky-actions');
  if (!section || !bar || bar.dataset.heightTracked === 'true') return;
  bar.dataset.heightTracked = 'true';
  const update = () => {
    if (bar.offsetHeight) section.style.setProperty('--audit-format-actions-h', `${bar.offsetHeight}px`);
  };
  if (typeof ResizeObserver === 'function') new ResizeObserver(update).observe(bar);
  window.addEventListener('resize', update, { passive: true });
  update();
}

// While dragging, every "Requirement #" keeps the number it had when the drag started
function freezeAuditRequirementNumbers() {
  document.querySelectorAll('#auditSectionsContainer .audit-rows-container').forEach((container) => {
    container.querySelectorAll(':scope > .audit-row-block').forEach((row, i) => {
      const label = row.querySelector(':scope > .audit-item-head .audit-req-num-label');
      if (label) label.dataset.frozenNum = `Requirement #${i + 1}`;
    });
  });
  document.body.classList.add('audit-numbers-frozen');
}

function unfreezeAuditRequirementNumbers() {
  document.body.classList.remove('audit-numbers-frozen');
  document.querySelectorAll('#auditSectionsContainer .audit-req-num-label[data-frozen-num]')
    .forEach((label) => { delete label.dataset.frozenNum; });
}

// --- Per-item Undo -----------------------------------------------------------
// Each requirement, scenario and section keeps its own list of changes. Its Undo button
// (beside Duplicate and X) appears once something has changed and steps back one change
// at a time. Changes to the list of sections itself (add, duplicate, remove a section)
// are undone with the Undo button next to "+ Add Section".
const AUDIT_ITEM_SELECTOR = '.audit-row-block, .audit-scenario-block, .audit-section-block';
const AUDIT_UNDO_LIMIT = 50;
let auditTopUndoStack = [];
let auditUndoReplaying = false;

function getAuditItemIndex(item, selector) {
  const parent = item.parentElement;
  if (!parent) return -1;
  return Array.from(parent.querySelectorAll(`:scope > ${selector}`)).indexOf(item);
}

function insertAuditItemAt(container, node, index, selector) {
  const items = Array.from(container.querySelectorAll(`:scope > ${selector}`)).filter((n) => n !== node);
  if (items[index]) items[index].before(node);
  else if (items.length) items[items.length - 1].after(node);
  else container.appendChild(node);
}

function getAuditUndoOwner(el) {
  return el?.parentElement?.closest(AUDIT_ITEM_SELECTOR) || null;
}

function getAuditUndoStack(owner) {
  if (!owner) return auditTopUndoStack;
  if (!owner._auditUndoStack) owner._auditUndoStack = [];
  return owner._auditUndoStack;
}

function getAuditUndoButton(owner) {
  if (!owner) return document.getElementById('auditSectionsUndoBtn');
  return owner.querySelector(':scope > .audit-item-actions > .audit-undo-btn, :scope > .audit-section-header > .audit-undo-btn');
}

function refreshAuditUndoButton(owner) {
  const btn = getAuditUndoButton(owner);
  if (btn) btn.hidden = getAuditUndoStack(owner).length === 0;
}

function pushAuditUndo(owner, entry) {
  if (auditUndoReplaying) return;
  const stack = getAuditUndoStack(owner);
  stack.push(entry);
  if (stack.length > AUDIT_UNDO_LIMIT) stack.shift();
  refreshAuditUndoButton(owner);
}

function buildAuditUndoButton(owner) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'audit-undo-btn editAndSave';
  btn.textContent = '↶ Undo';
  btn.title = 'Undo the last change';
  btn.hidden = true;
  btn.addEventListener('click', () => undoAuditChange(owner));
  return btn;
}

function refreshAuditNumbering() {
  renumberAuditSections();
  document.querySelectorAll('#auditSectionsContainer .audit-scenarios-wrap').forEach(renumberAuditScenarios);
}

// Applies one change in reverse; returns false if it no longer applies (e.g. its list was deleted)
function applyAuditUndoEntry(entry) {
  switch (entry.type) {
    case 'field': {
      if (!entry.el.isConnected) return false;
      if (entry.el.getAttribute('contenteditable') !== null) entry.el.innerHTML = entry.prev;
      else entry.el.value = entry.prev;
      entry.el._auditUndoBase = entry.prev;
      entry.el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    case 'check': {
      if (!entry.el.isConnected) return false;
      entry.el.checked = entry.prev;
      entry.el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    case 'children': {
      if (!entry.container.isConnected) return false;
      if (entry.checkbox) entry.checkbox.checked = entry.prevChecked;
      entry.container.replaceChildren(...entry.nodes);
      return true;
    }
    case 'added': {
      if (!entry.node.isConnected) return false;
      entry.node.remove();
      return true;
    }
    case 'removed':
    case 'moved': {
      if (!entry.container.isConnected) return false;
      insertAuditItemAt(entry.container, entry.node, entry.index, entry.selector);
      return true;
    }
    default:
      return false;
  }
}

function undoAuditChange(owner) {
  const stack = getAuditUndoStack(owner);
  auditUndoReplaying = true;
  try {
    while (stack.length) {
      const entry = stack.pop();
      if (applyAuditUndoEntry(entry)) {
        if (entry.node && entry.node.isConnected) entry.node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        break;
      }
    }
  } finally {
    auditUndoReplaying = false;
  }
  refreshAuditNumbering();
  refreshAuditUndoButton(owner);
  scheduleAuditAutoSave();
}

// Adds a new requirement / scenario / section to a list and records it on the list's owner
function addAuditItem(container, node) {
  container.appendChild(node);
  pushAuditUndo(getAuditUndoOwner(node), { type: 'added', node });
  refreshAuditNumbering();
  scheduleAuditAutoSave();
}

function removeAuditItem(node) {
  const selector = node.matches('.audit-row-block') ? '.audit-row-block'
    : node.matches('.audit-scenario-block') ? '.audit-scenario-block' : '.audit-section-block';
  const container = node.parentElement;
  if (!container) return;
  const owner = getAuditUndoOwner(node);
  const index = getAuditItemIndex(node, selector);
  node.remove();
  pushAuditUndo(owner, { type: 'removed', node, container, index, selector });
  refreshAuditNumbering();
  scheduleAuditAutoSave();
}

// Typing, formatting and checkbox changes are recorded on the item that holds the field
function setupAuditUndoTracking() {
  const root = document.getElementById('auditSectionsContainer');
  if (!root || root.dataset.undoBound === 'true') return;
  root.dataset.undoBound = 'true';
  const isTrackedField = (el) => el instanceof Element
    && (el.matches('input[type="text"], input[type="number"]') || el.matches('.audit-row-text[contenteditable]'));
  const readValue = (el) => (el.getAttribute('contenteditable') !== null ? el.innerHTML : el.value);
  const commitField = (el) => {
    if (!('_auditUndoBase' in el)) return;
    const value = readValue(el);
    if (value === el._auditUndoBase) return;
    pushAuditUndo(el.closest(AUDIT_ITEM_SELECTOR), { type: 'field', el, prev: el._auditUndoBase });
    el._auditUndoBase = value;
  };
  root.addEventListener('focusin', (event) => {
    if (isTrackedField(event.target)) event.target._auditUndoBase = readValue(event.target);
  });
  root.addEventListener('focusout', (event) => {
    if (isTrackedField(event.target)) commitField(event.target);
  });
  root.addEventListener('change', (event) => {
    const el = event.target;
    if (isTrackedField(el)) { commitField(el); return; }
    if (el instanceof HTMLInputElement && el.type === 'checkbox' && !el.matches('.audit-section-has-scenarios')) {
      pushAuditUndo(el.closest(AUDIT_ITEM_SELECTOR), { type: 'check', el, prev: !el.checked });
    }
  });
}

// --- Duplicate helpers ------------------------------------------------------

function withCopySuffix(label) {
  const text = String(label || '').trim();
  return text ? `${text} (Copy)` : '';
}

function renumberAuditSections() {
  document.querySelectorAll('#auditSectionsContainer > .audit-section-block').forEach((block, i) => {
    block.dataset.sectionIdx = i;
    const num = block.querySelector('.audit-section-num');
    if (num) num.textContent = `Section ${i + 1}`;
  });
}

function renumberAuditScenarios(scenariosWrap) {
  if (!scenariosWrap) return;
  scenariosWrap.querySelectorAll(':scope > .audit-scenario-block').forEach((block, i) => {
    block.dataset.scenarioIdx = i;
    const num = block.querySelector('.audit-scenario-label-text');
    if (num) num.textContent = `Scenario ${i + 1}`;
    block._syncScenarioPreview?.();
  });
}

// Each requirement keeps a permanent id so Performance Dashboard topics and scores
// stay attached to it when requirements are reordered or reworded.
function makeAuditRowId() {
  return `req_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function insertDuplicateAfter(original, clone) {
  // A copy is a new requirement (or holds new ones), so it gets fresh ids
  [clone, ...clone.querySelectorAll('.audit-row-block')].forEach((block) => {
    if (block.classList?.contains('audit-row-block')) block.dataset.rowId = makeAuditRowId();
  });
  original.after(clone);
  pushAuditUndo(getAuditUndoOwner(clone), { type: 'added', node: clone });
  refreshAuditNumbering();
  clone.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  scheduleAuditAutoSave();
}

function buildAuditDuplicateButton(className, label) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `audit-duplicate-btn ${className} editAndSave`;
  btn.textContent = label;
  btn.title = label;
  return btn;
}

function buildAuditRowFormattingToolbar(editorEl) {
  const toolbar = document.createElement('div');
  toolbar.className = 'formatting-toolbar';

  let savedRange = null;

  const saveSelection = () => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (editorEl.contains(range.startContainer)) savedRange = range.cloneRange();
  };

  const restoreSelection = () => {
    if (!savedRange) return;
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(savedRange);
  };

  const updateState = () => {
    toolbar.querySelectorAll('.format-btn').forEach(btn => {
      if (editorEl.getAttribute('contenteditable') !== 'true') { btn.classList.remove('active'); return; }
      try { btn.classList.toggle('active', document.queryCommandState(btn.dataset.cmd)); } catch (_) {}
    });
  };

  [{ label: 'B', cmd: 'bold', title: 'Bold' },
   { label: 'I', cmd: 'italic', title: 'Italic' },
   { label: 'U', cmd: 'underline', title: 'Underline' }].forEach(({ label, cmd, title }) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    btn.title = title;
    btn.className = 'format-btn';
    btn.dataset.cmd = cmd;
    btn.disabled = true;
    btn.addEventListener('mousedown', e => e.preventDefault());
    btn.addEventListener('click', () => {
      const current = window.getSelection();
      const cursorInside = !!(current && current.rangeCount && editorEl.contains(current.getRangeAt(0).commonAncestorContainer));
      editorEl.focus();
      // Re-selecting the saved text would cancel formats that are already switched on (so Bold then
      // Italic lost Bold); only restore it when the cursor has left the box
      if (!cursorInside) restoreSelection();
      document.execCommand(cmd, false);
      saveSelection();
      updateState();
    });
    toolbar.appendChild(btn);
  });

  editorEl.addEventListener('focus', () => { saveSelection(); updateState(); });
  editorEl.addEventListener('mouseup', () => { saveSelection(); updateState(); });
  editorEl.addEventListener('keyup', () => { saveSelection(); updateState(); });

  return toolbar;
}

function buildAuditRowBlock(rowData = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'audit-row-block';
  wrap.dataset.rowId = rowData.id || makeAuditRowId();

  // Duplicate + X buttons — top-right corner
  const actions = document.createElement('div');
  actions.className = 'audit-item-actions';
  const duplicateBtn = buildAuditDuplicateButton('audit-duplicate-row-btn', 'Duplicate Requirement');
  duplicateBtn.addEventListener('click', () => {
    insertDuplicateAfter(wrap, buildAuditRowBlock(readRowFromBlock(wrap)));
  });
  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'audit-remove-row-btn editAndSave';
  removeBtn.title = 'Remove requirement';
  removeBtn.textContent = '×';
  removeBtn.addEventListener('click', () => removeAuditItem(wrap));
  actions.append(buildAuditUndoButton(wrap), duplicateBtn, removeBtn);
  wrap.appendChild(actions);

  // Drag handle + requirement label (number via CSS counter)
  const rowHead = document.createElement('div');
  rowHead.className = 'audit-item-head';
  const reqLabel = document.createElement('span');
  reqLabel.className = 'audit-req-num-label';
  rowHead.append(buildAuditDragHandle('row'), reqLabel);
  wrap.appendChild(rowHead);

  // Contenteditable text field + formatting toolbar
  const textDiv = document.createElement('div');
  textDiv.className = 'audit-row-text';
  textDiv.setAttribute('contenteditable', 'true');
  textDiv.innerHTML = sanitizeRuleMarkup(rowData.text || '');
  textDiv.setAttribute('data-placeholder', 'Requirement or question text');

  const toolbar = buildAuditRowFormattingToolbar(textDiv);
  wrap.appendChild(toolbar);
  wrap.appendChild(textDiv);

  // Footer: Pts + Auto-Fail
  const footer = document.createElement('div');
  footer.className = 'audit-row-footer';

  const ptsWrap = document.createElement('div');
  ptsWrap.className = 'audit-row-points-wrap';
  ptsWrap.innerHTML = `<label>Pts</label>`;
  const ptsInput = document.createElement('input');
  ptsInput.type = 'number';
  ptsInput.className = 'audit-row-points adjustment-feedback';
  ptsInput.min = '1';
  ptsInput.value = rowData.points || 1;
  ptsWrap.appendChild(ptsInput);

  const afWrap = document.createElement('label');
  afWrap.className = 'audit-row-autofail-wrap';
  const afCb = document.createElement('input');
  afCb.type = 'checkbox';
  afCb.className = 'sanitation-checkbox audit-row-autofail';
  if (rowData.autoFail) afCb.checked = true;
  const afLabel = document.createElement('span');
  afLabel.className = 'audit-row-autofail-label';
  afLabel.textContent = 'Auto-Fail';
  afWrap.append(afCb, afLabel);

  // One set of checkboxes per rescuer on the published audit
  const prWrap = document.createElement('label');
  prWrap.className = 'audit-row-autofail-wrap audit-row-per-rescuer-wrap';
  const prCb = document.createElement('input');
  prCb.type = 'checkbox';
  prCb.className = 'sanitation-checkbox audit-row-per-rescuer';
  if (rowData.perRescuer) prCb.checked = true;
  const prLabel = document.createElement('span');
  prLabel.className = 'audit-row-per-rescuer-label';
  prLabel.textContent = 'Include separate checkboxes for each rescuer';
  prWrap.append(prCb, prLabel);

  footer.append(ptsWrap, afWrap, prWrap);
  wrap.appendChild(footer);

  return wrap;
}

function buildAuditScenarioBlock(scenarioData = {}, scenarioIdx = 0, { collapsed = false } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'audit-scenario-block editor-accordion';
  wrap.dataset.scenarioIdx = scenarioIdx;

  // Duplicate + X buttons — top-right corner
  const actions = document.createElement('div');
  actions.className = 'audit-item-actions';
  const duplicateBtn = buildAuditDuplicateButton('audit-duplicate-scenario-btn', 'Duplicate Scenario');
  duplicateBtn.addEventListener('click', () => {
    const data = readScenarioFromBlock(wrap);
    data.label = withCopySuffix(data.label);
    const scenariosWrap = wrap.parentElement;
    insertDuplicateAfter(wrap, buildAuditScenarioBlock(data, 0, { collapsed: scenarioBody.hidden }));
    renumberAuditScenarios(scenariosWrap);
  });
  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'audit-remove-scenario-btn editAndSave';
  removeBtn.title = 'Remove scenario';
  removeBtn.textContent = '×';
  actions.append(buildAuditUndoButton(wrap), duplicateBtn, removeBtn);
  wrap.appendChild(actions);

  // Header: drag handle + dropdown toggle ("Scenario N: title"), like the section headers
  const header = document.createElement('div');
  header.className = 'audit-scenario-header';
  header.innerHTML = `
    <button type="button" class="editor-accordion-toggle editor-inline-accordion-toggle audit-scenario-accordion-toggle" aria-expanded="true">
      <span class="editor-accordion-indicator" aria-hidden="true">-</span>
      <span class="editor-accordion-title"><span class="audit-scenario-label-text">Scenario ${scenarioIdx + 1}</span><span class="audit-scenario-title-preview"></span></span>
    </button>
  `;
  header.prepend(buildAuditDragHandle('scenario'));
  wrap.appendChild(header);

  const scenarioBody = document.createElement('div');
  scenarioBody.className = 'editor-accordion-content audit-scenario-body';
  scenarioBody.id = `auditScenarioBody_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  scenarioBody.innerHTML = `
    <div class="form-group audit-scenario-label-group">
      <label class="audit-field-label">Title</label>
      <input type="text" class="audit-scenario-label adjustment-feedback" value="${escapeHtmlUnsafe(scenarioData.label || `Scenario ${scenarioIdx + 1}`)}">
    </div>
  `;
  wrap.appendChild(scenarioBody);

  const scenarioToggle = header.querySelector('.audit-scenario-accordion-toggle');
  scenarioToggle.setAttribute('aria-controls', scenarioBody.id);
  scenarioToggle.addEventListener('click', () => setEditorAccordionState(scenarioToggle, scenarioBody, !scenarioBody.hidden));
  setEditorAccordionState(scenarioToggle, scenarioBody, collapsed);

  // Show the scenario's title next to "Scenario N" (unless it is just "Scenario N")
  const labelInput = scenarioBody.querySelector('.audit-scenario-label');
  const labelText = header.querySelector('.audit-scenario-label-text');
  const labelPreview = header.querySelector('.audit-scenario-title-preview');
  const syncLabelPreview = () => {
    const value = labelInput.value.trim();
    labelPreview.textContent = value && value !== labelText.textContent.trim() ? `: ${value}` : '';
  };
  labelInput.addEventListener('input', syncLabelPreview);
  wrap._syncScenarioPreview = syncLabelPreview;
  syncLabelPreview();

  const rowsContainer = document.createElement('div');
  rowsContainer.className = 'audit-rows-container';
  (scenarioData.rows || []).forEach((r) => rowsContainer.appendChild(buildAuditRowBlock(r)));
  scenarioBody.appendChild(rowsContainer);

  const addRowBtn = document.createElement('button');
  addRowBtn.type = 'button';
  addRowBtn.className = 'audit-add-row-btn submit-btn secondary-btn';
  addRowBtn.textContent = '+ Add Requirement';
  addRowBtn.addEventListener('click', () => addAuditItem(rowsContainer, buildAuditRowBlock()));
  scenarioBody.appendChild(addRowBtn);

  removeBtn.addEventListener('click', () => removeAuditItem(wrap));
  return wrap;
}

function buildAuditSectionBlock(sectionData = {}, sectionIdx = 0, { collapsed = false } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'audit-section-block editor-accordion';
  wrap.dataset.sectionIdx = sectionIdx;

  const isScenario = !!(sectionData.scenarios && sectionData.scenarios.length);

  wrap.innerHTML = `
    <div class="audit-section-header">
      <button type="button" class="editor-accordion-toggle editor-inline-accordion-toggle audit-section-accordion-toggle" aria-expanded="true">
        <span class="editor-accordion-indicator" aria-hidden="true">-</span>
        <span class="editor-accordion-title"><span class="audit-section-num">Section ${sectionIdx + 1}</span><span class="audit-section-title-preview"></span></span>
      </button>
      <span class="audit-section-undo-slot"></span>
      <button type="button" class="audit-duplicate-btn audit-duplicate-section-btn editAndSave">Duplicate Section</button>
      <button type="button" class="audit-remove-section-btn editAndSave">× Remove Section</button>
    </div>
    <div class="editor-accordion-content audit-section-body">
    <div class="form-group">
      <label class="audit-field-label">Section title</label>
      <input type="text" class="audit-section-title adjustment-feedback" placeholder="e.g. EAP and Rapid Assessment" value="${escapeHtmlUnsafe(sectionData.title || '')}">
    </div>
    <div class="form-group">
      <label class="audit-field-label">Column subheading</label>
      <input type="text" class="audit-section-subheading adjustment-feedback" placeholder="Requirements and Questions" value="${escapeHtmlUnsafe(sectionData.subheading || 'Requirements and Questions')}">
    </div>
    <div class="audit-scenarios-checkbox-wrap">
      <label class="market-option" style="cursor:pointer;">
        <input type="checkbox" class="sanitation-checkbox audit-section-has-scenarios"${isScenario ? ' checked' : ''}>
        Multiple scenarios?
      </label>
      <p class="audit-scenarios-descriptor">Select this option if the audit will have more than one possible testing scenario, with only one scenario required for each audit.</p>
    </div>
    <div class="audit-rows-area"></div>
    </div>
  `;

  const header = wrap.querySelector('.audit-section-header');
  header.prepend(buildAuditDragHandle('section'));
  header.querySelector('.audit-section-undo-slot').replaceWith(buildAuditUndoButton(wrap));
  const sectionToggle = header.querySelector('.audit-section-accordion-toggle');
  const sectionBody = wrap.querySelector('.audit-section-body');
  sectionBody.id = `auditSectionBody_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  sectionToggle.setAttribute('aria-controls', sectionBody.id);
  sectionToggle.addEventListener('click', () => setEditorAccordionState(sectionToggle, sectionBody, !sectionBody.hidden));
  setEditorAccordionState(sectionToggle, sectionBody, collapsed);

  // Show the section's title next to "Section N" so collapsed sections are easy to tell apart
  const titleInput = wrap.querySelector('.audit-section-title');
  const titlePreview = header.querySelector('.audit-section-title-preview');
  const syncTitlePreview = () => {
    const value = titleInput.value.trim();
    titlePreview.textContent = value ? `: ${value}` : '';
  };
  titleInput.addEventListener('input', syncTitlePreview);
  syncTitlePreview();

  const rowsArea = wrap.querySelector('.audit-rows-area');
  const scenariosCb = wrap.querySelector('.audit-section-has-scenarios');

  function renderRowsArea() {
    rowsArea.innerHTML = '';

    if (scenariosCb.checked) {
      const scenariosWrap = document.createElement('div');
      scenariosWrap.className = 'audit-scenarios-wrap';
      (sectionData.scenarios || []).forEach((sc, i) =>
        scenariosWrap.appendChild(buildAuditScenarioBlock(sc, i, { collapsed: scenariosStartCollapsed }))
      );
      rowsArea.appendChild(scenariosWrap);

      const addScenarioBtn = document.createElement('button');
      addScenarioBtn.type = 'button';
      addScenarioBtn.className = 'audit-add-scenario-btn submit-btn secondary-btn';
      addScenarioBtn.textContent = '+ Add Scenario';
      addScenarioBtn.addEventListener('click', () => {
        const idx = scenariosWrap.querySelectorAll(':scope > .audit-scenario-block').length;
        addAuditItem(scenariosWrap, buildAuditScenarioBlock({}, idx));
      });
      rowsArea.appendChild(addScenarioBtn);
    } else {
      const rowsContainer = document.createElement('div');
      rowsContainer.className = 'audit-rows-container';
      (sectionData.rows || []).forEach((r) => rowsContainer.appendChild(buildAuditRowBlock(r)));
      rowsArea.appendChild(rowsContainer);

      const addRowBtn = document.createElement('button');
      addRowBtn.type = 'button';
      addRowBtn.className = 'audit-add-row-btn submit-btn secondary-btn';
      addRowBtn.textContent = '+ Add Requirement';
      addRowBtn.addEventListener('click', () => addAuditItem(rowsContainer, buildAuditRowBlock()));
      rowsArea.appendChild(addRowBtn);
    }
  }

  // Scenarios inside a section that loads closed also start closed
  let scenariosStartCollapsed = collapsed;
  scenariosCb.addEventListener('change', () => {
    // Switching between scenarios and plain requirements rebuilds this area; keep the old one for Undo
    pushAuditUndo(wrap, { type: 'children', container: rowsArea, nodes: Array.from(rowsArea.childNodes), checkbox: scenariosCb, prevChecked: !scenariosCb.checked });
    sectionData = { ...sectionData };
    scenariosStartCollapsed = false;
    renderRowsArea();
  });

  renderRowsArea();

  wrap.querySelector('.audit-remove-section-btn').addEventListener('click', () => removeAuditItem(wrap));
  wrap.querySelector('.audit-duplicate-section-btn').addEventListener('click', () => {
    const data = readSectionFromBlock(wrap);
    data.title = withCopySuffix(data.title);
    const clone = buildAuditSectionBlock(data, 0, { collapsed: sectionBody.hidden });
    // Keep "Multiple scenarios?" ticked even when the section has no scenarios yet
    const cloneCb = clone.querySelector('.audit-section-has-scenarios');
    if (data.scenarios && cloneCb && !cloneCb.checked) {
      cloneCb.checked = true;
      auditUndoReplaying = true; // setting up the copy is not a change to undo
      try { cloneCb.dispatchEvent(new Event('change')); } finally { auditUndoReplaying = false; }
    }
    insertDuplicateAfter(wrap, clone);
    renumberAuditSections();
  });
  return wrap;
}

function loadAuditIntoEditor(auditData) {
  document.getElementById('auditEditorTitle').value = auditData.title || '';
  document.getElementById('auditEditorOverallPassScore').value = auditData.passScore != null ? auditData.passScore : 80;
  setupAuditNotesEditor();
  const notesEl = document.getElementById('auditEditorNotes');
  if (notesEl) notesEl.innerHTML = sanitizeRuleMarkup(auditData.notes || '');
  const instructionsEl = document.getElementById('auditEditorInstructions');
  if (instructionsEl) instructionsEl.innerHTML = sanitizeRuleMarkup(auditData.instructions || '');

  const container = document.getElementById('auditSectionsContainer');
  container.innerHTML = '';
  auditTopUndoStack = [];
  refreshAuditUndoButton(null);
  setupAuditUndoTracking();
  (auditData.sections || []).forEach((sec, i) =>
    container.appendChild(buildAuditSectionBlock(sec, i, { collapsed: true }))
  );

}

function setAuditSectionLocked(sectionId, locked) {
  const section = document.getElementById(sectionId);
  if (!section) return;
  section.classList.toggle('overlay-disabled', locked);
  const content = section.querySelector('.editor-section-accordion-content');
  if (!content) return;
  content.querySelectorAll('input, textarea, select, button').forEach(el => {
    if (el.closest('.editor-section-sticky-actions')) return;
    if (el.classList.contains('audit-section-accordion-toggle') || el.classList.contains('audit-scenario-accordion-toggle')) return; // always allow open/close
    el.disabled = locked;
  });
  content.querySelectorAll('[contenteditable]').forEach(el => {
    el.setAttribute('contenteditable', locked ? 'false' : 'true');
  });
}

const AUDIT_SECTION_IDS = ['auditGeneralInfoSection', 'auditFormatSection', 'auditScoringSection', 'auditNotesSection'];

// Instructions + Notes boxes: same B / I / U toolbar as the audit requirement fields,
// styled like Training Setup's Notes.
function setupAuditNotesEditor() {
  [['auditEditorNotes', 'auditNotesToolbarSlot'],
   ['auditEditorInstructions', 'auditInstructionsToolbarSlot']].forEach(([editorId, slotId]) => {
    const editorEl = document.getElementById(editorId);
    const slot = document.getElementById(slotId);
    if (!editorEl || !slot || slot.dataset.ready === 'true') return;
    slot.dataset.ready = 'true';
    const toolbar = buildAuditRowFormattingToolbar(editorEl);
    toolbar.classList.add('audit-notes-toolbar');
    slot.replaceWith(toolbar);
  });
}

function lockAllAuditSections() {
  AUDIT_SECTION_IDS.forEach(id => setAuditSectionLocked(id, true));
  document.querySelectorAll('#auditEditorContent .audit-rule-buttons .edit-save-toggle-input')
    .forEach(cb => { cb.checked = true; });
}

function unlockAllAuditSections() {
  AUDIT_SECTION_IDS.forEach(id => setAuditSectionLocked(id, false));
  document.querySelectorAll('#auditEditorContent .audit-rule-buttons .edit-save-toggle-input')
    .forEach(cb => { cb.checked = false; });
}

function expandAllAuditSections() {
  AUDIT_SECTION_IDS.forEach(id => {
    const section = document.getElementById(id);
    if (!section) return;
    const toggle = section.querySelector('.editor-section-accordion-toggle');
    const content = section.querySelector('.editor-section-accordion-content');
    if (toggle && content) setEditorAccordionState(toggle, content, false);
  });
}

function setAuditEditorEnabled(enabled) {
  ['auditEditorTitle', 'auditEditorOverallPassScore'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.disabled = !enabled;
  });
  const addSecBtn = document.getElementById('auditAddSectionBtn');
  if (addSecBtn) addSecBtn.disabled = !enabled;
  document.querySelectorAll('.audit-section-block input, .audit-section-block textarea, .audit-section-block select').forEach((el) => {
    el.disabled = !enabled;
  });
  document.querySelectorAll('.audit-section-block [contenteditable]').forEach((el) => {
    el.setAttribute('contenteditable', enabled ? 'true' : 'false');
    el.querySelectorAll && el.closest('.audit-row-block')?.querySelectorAll('.format-btn').forEach(btn => { btn.disabled = !enabled; });
  });
  document.querySelectorAll('.audit-remove-section-btn, .audit-add-row-btn, .audit-remove-row-btn, .audit-add-scenario-btn, .audit-remove-scenario-btn, .audit-duplicate-btn, .audit-drag-handle, .audit-undo-btn').forEach((btn) => {
    btn.disabled = !enabled;
  });
}

async function saveAuditEditor(publish = false, { silent = false } = {}) {
  // A manual save/publish covers any pending auto-save
  if (!silent && auditAutoSaveTimer) {
    clearTimeout(auditAutoSaveTimer);
    auditAutoSaveTimer = null;
  }
  const data = readAuditEditorToObject();
  if (!data.title) {
    showMessage('Audit title is required.', 'warning');
    return false;
  }

  try {
    const publishedValue = publish ? true : currentAuditPublished;
    const payload = { ...data, published: publishedValue };
    if (publish) {
      payload.publishedVersion = buildPublishedAuditSnapshot(data);
      payload.hasUnpublishedChanges = false;
    } else if (publishedValue && currentAuditId) {
      // Saving edits to a live audit: keep the Audits page on the last published version.
      // Older audits have no separate published copy yet, so preserve what's live now before overwriting.
      const existing = await getDoc(doc(db, 'audits', currentAuditId));
      const stored = existing.exists() ? existing.data() : null;
      const live = stored?.publishedVersion || (stored ? buildPublishedAuditSnapshot(stored) : null);
      if (stored && !stored.publishedVersion) payload.publishedVersion = live;
      payload.hasUnpublishedChanges = !live ||
        stableAuditJson(buildPublishedAuditSnapshot(data)) !== stableAuditJson(buildPublishedAuditSnapshot(live));
    }
    const id = await saveAuditDoc(currentAuditId || null, payload);
    currentAuditId = id;
    if (publish) currentAuditPublished = true;
    document.getElementById('auditCurrentTitle').textContent = data.title;
    // Auto-saves stay quiet; only manual saves / publishes show the green message.
    if (!silent) showMessage(publish ? 'Audit published.' : 'Draft saved.', 'success');
    await populateAuditSelect();
    const auditSelect = document.getElementById('auditSelect');
    if (auditSelect && id) auditSelect.value = id;
    return true;
  } catch (err) {
    console.error('Error saving audit:', err);
    showMessage(`Could not save audit: ${err?.message || String(err)}`, 'error');
    return false;
  }
}

async function populateAuditSelect() {
  const select = document.getElementById('auditSelect');
  if (!select) return;
  select.innerHTML = '<option value="">Choose an existing audit to edit</option>';
  try {
    const audits = await getAudits();
    audits.forEach((a) => {
      const opt = document.createElement('option');
      opt.value = a.id;
      const name = a.title || a.id;
      opt.textContent = !a.published
        ? `${name} (Draft)`
        : a.hasUnpublishedChanges ? `${name} (Unpublished changes)` : name;
      select.appendChild(opt);
    });
  } catch (err) {
    console.error('Error loading audits:', err);
  }
}

function wireAuditSectionButtons() {
  const sectionDefs = [
    { editId: 'editAuditInfoBtn',    sectionId: 'auditGeneralInfoSection' },
    { editId: 'editAuditFormatBtn',  sectionId: 'auditFormatSection' },
    { editId: 'editAuditScoringBtn', sectionId: 'auditScoringSection' },
    { editId: 'editAuditNotesBtn',   sectionId: 'auditNotesSection' },
  ];

  sectionDefs.forEach(({ editId, sectionId }) => {
    const editBtn = document.getElementById(editId);
    if (!editBtn) return;
    const ruleButtons = editBtn.closest('.audit-rule-buttons');
    if (!ruleButtons || ruleButtons.querySelector('.theme-switch')) return;

    editBtn.style.display = 'none';
    const saveBtn = ruleButtons.querySelector('.pool-save-btn');
    if (saveBtn) saveBtn.style.display = 'none';

    const { label } = buildEditSaveToggle(
      () => setAuditSectionLocked(sectionId, false),
      async () => {
        setAuditSectionLocked(sectionId, true);
        await saveAuditEditor();
        return false; // never revert; overlay stays locked
      }
    );
    ruleButtons.appendChild(label);
  });

  // Update ratio display when percentage changes
  const addSecBtn = document.getElementById('auditAddSectionBtn');
  if (addSecBtn && !addSecBtn.dataset.addSectionBound) {
    addSecBtn.dataset.addSectionBound = 'true';
    addSecBtn.addEventListener('click', () => {
      const container = document.getElementById('auditSectionsContainer');
      const idx = container.querySelectorAll(':scope > .audit-section-block').length;
      addAuditItem(container, buildAuditSectionBlock({}, idx));
    });
    // Undo for adding, duplicating and removing whole sections
    const topUndo = buildAuditUndoButton(null);
    topUndo.id = 'auditSectionsUndoBtn';
    topUndo.classList.add('audit-sections-undo-btn');
    addSecBtn.after(topUndo);
    refreshAuditUndoButton(null);
  }
}

function setupAuditModeButtons() {
  const addBtn = document.getElementById('auditModeAdd');
  const editBtn = document.getElementById('auditModeEdit');
  const deleteBtn = document.getElementById('auditTopDeleteBtn');
  const saveAllBtn = document.getElementById('auditSaveAllBtn');
  const publishBtn = document.getElementById('auditPublishBtn');
  const republishBtn = document.getElementById('auditRepublishBtn');
  const selectWrapper = document.getElementById('auditSelectWrapper');
  const editorContent = document.getElementById('auditEditorContent');
  const auditSelect = document.getElementById('auditSelect');
  const titleDisplay = document.getElementById('auditCurrentTitle');

  function showAuditEditor(startUnlocked = false) {
    editorContent?.removeAttribute('hidden');
    if (publishBtn) publishBtn.hidden = currentAuditMode !== 'add';
    if (republishBtn) republishBtn.hidden = currentAuditMode !== 'edit';
    wireAuditSectionButtons();
    if (startUnlocked) {
      unlockAllAuditSections();
    } else {
      lockAllAuditSections();
    }
  }

  addBtn?.addEventListener('click', () => {
    currentAuditId = '';
    currentAuditMode = 'add';
    currentAuditPublished = false;
    addBtn.classList.add('active');
    editBtn?.classList.remove('active');
    selectWrapper?.classList.add('hidden');
    if (titleDisplay) titleDisplay.textContent = 'New Audit';
    loadAuditIntoEditor({ title: '', sections: [] });
    showAuditEditor(true);
    if (deleteBtn) deleteBtn.hidden = true;
  });

  editBtn?.addEventListener('click', async () => {
    currentAuditMode = 'edit';
    currentAuditId = '';
    currentAuditPublished = false;
    editBtn.classList.add('active');
    addBtn?.classList.remove('active');
    editorContent?.setAttribute('hidden', '');
    selectWrapper?.classList.remove('hidden');
    if (titleDisplay) titleDisplay.textContent = '';
    if (deleteBtn) deleteBtn.hidden = true;
    if (publishBtn) publishBtn.hidden = true;
    if (republishBtn) republishBtn.hidden = true;
    await populateAuditSelect();
  });

  auditSelect?.addEventListener('change', async () => {
    const id = auditSelect.value;
    if (!id) {
      editorContent?.setAttribute('hidden', '');
      if (deleteBtn) deleteBtn.hidden = true;
      if (republishBtn) republishBtn.hidden = true;
      return;
    }
    currentAuditId = id;
    try {
      const snap = await getDoc(doc(db, 'audits', id));
      if (snap.exists()) {
        const auditData = snap.data();
        currentAuditPublished = !!auditData.published;
        loadAuditIntoEditor(auditData);
        if (titleDisplay) titleDisplay.textContent = auditData.title || id;
        if (deleteBtn) deleteBtn.hidden = false;
        showAuditEditor();
      }
    } catch (err) {
      console.error('Error loading audit:', err);
      showMessage(`Could not load audit: ${err?.message || String(err)}`, 'error');
    }
  });

  deleteBtn?.addEventListener('click', async () => {
    if (!currentAuditId) return;
    if (!(await confirmPoolProAction({ title: 'Delete Audit', message: 'Delete this audit? This cannot be undone.', confirmText: 'Delete' }))) return;
    try {
      await deleteAuditDoc(currentAuditId);
      currentAuditId = '';
      currentAuditMode = null;
      currentAuditPublished = false;
      if (titleDisplay) titleDisplay.textContent = '';
      editorContent?.setAttribute('hidden', '');
      auditSelect.value = '';
      await populateAuditSelect();
      showMessage('Audit deleted.', 'success');
    } catch (err) {
      showMessage(`Could not delete audit: ${err?.message || String(err)}`, 'error');
    }
  });

  saveAllBtn?.addEventListener('click', async () => {
    saveAllBtn.disabled = true;
    saveAllBtn.textContent = 'Saving…';
    lockAllAuditSections();
    await saveAuditEditor(false);
    saveAllBtn.disabled = false;
    saveAllBtn.textContent = 'Save';
  });

  publishBtn?.addEventListener('click', async () => {
    publishBtn.disabled = true;
    publishBtn.textContent = 'Publishing…';
    lockAllAuditSections();
    await saveAuditEditor(true);
    publishBtn.disabled = false;
    publishBtn.textContent = 'Publish';
  });

  republishBtn?.addEventListener('click', async () => {
    republishBtn.disabled = true;
    republishBtn.textContent = 'Publishing…';
    lockAllAuditSections();
    await saveAuditEditor(true);
    republishBtn.disabled = false;
    republishBtn.textContent = 'Republish';
  });

  // Set up accordion-style sections with wrapSectionAccordion
  ['auditGeneralInfoSection', 'auditFormatSection', 'auditScoringSection', 'auditNotesSection'].forEach((id, i) => {
    const titles = ['General Information', 'Structure and Content', 'Scoring', 'Notes'];
    wrapSectionAccordion(document.getElementById(id), titles[i]);
  });
  trackAuditFormatActionsHeight();
}

function scheduleAuditAutoSave() {
  if (auditAutoSaveTimer) clearTimeout(auditAutoSaveTimer);
  auditAutoSaveTimer = setTimeout(async () => {
    if (!currentAuditMode) return;
    const title = document.getElementById('auditEditorTitle')?.value.trim();
    if (!title) return;
    await saveAuditEditor(false, { silent: true });
  }, 10000);
}

function setupAuditAutoSave() {
  const editorContent = document.getElementById('auditEditorContent');
  if (!editorContent || editorContent.dataset.autoSaveBound) return;
  editorContent.dataset.autoSaveBound = 'true';
  editorContent.addEventListener('input', scheduleAuditAutoSave);
  editorContent.addEventListener('change', scheduleAuditAutoSave);
}

// ================================================================
// BUILT-IN AUDIT SEED DATA
// Creates the 5 standard rubrics in Firestore if they don't exist.
// ================================================================

const CPR_RAPID_ROWS = [
  { text: 'Rescuer ensured the scene was safe and put on gloves.', points: 2 },
  { text: 'Rescuer checked for verbal and physical responsiveness.', points: 1 },
  { text: 'Rescuer simultaneously checked for pulse and breathing for 5–10 s.', points: 3, autoFail: true },
  { text: 'Rescuer pointed and shouted for bystanders to call 911 as well as retrieve an AED and BVM.', points: 5, autoFail: true },
  { text: 'If the victim drowned, rescuer begins CPR by correctly sealing the mask and opening the airway to the appropriate position, providing 2 ventilations.', points: 3, autoFail: true },
];

const BUILT_IN_AUDITS = [
  {
    id: 'builtin-drowning-recognition',
    title: 'Drowning Recognition Audit (Drop Test)',
    passScore: 80,
    sections: [
      {
        title: 'EAP and Rapid/Primary Assessment',
        subheading: 'Requirements and Questions',
        checkboxHeader: 'Correctly Demonstrated (✓)',
        rows: [
          { text: 'Rescuing lifeguard recognized the submerged silhouette within 30 seconds of the silhouette hitting the pool bottom.', points: 1 },
          { text: 'Rescuing lifeguard blew whistle 3 times (loudly) to activate the EAP.', points: 1 },
          { text: 'Emergency backup lifeguards cleared the pool.', points: 1 },
          { text: 'Rescuing lifeguard retrieved the silhouette and placed it on the pool deck within 1 minute and 30 seconds of the silhouette hitting the pool bottom.', points: 1 },
          { text: 'What is the first step of the rapid/primary assessment?<br><em>Answer: Verbally check for responsiveness as you put on gloves.</em>', points: 2, autoFail: true },
          { text: 'What is the next step if the victim is not verbally responsive?<br><em>Answer: Physically check for responsiveness by hitting the victim’s shoulders.</em>', points: 1 },
          { text: 'What is the next step if the victim is not physically responsive?<br><em>Answer: Simultaneously check for breathing and a pulse.</em>', points: 2, autoFail: true },
        ],
      },
      {
        title: 'Basic Life Support Techniques',
        subheading: 'Questions for the Rescuing Lifeguard (Choose 1 Scenario)',
        checkboxHeader: 'Correctly Demonstrated (✓)',
        scenarios: [
          {
            label: 'Scenario 1',
            passScore: 12, maxScore: 15,
            rows: [
              { text: 'If you determine that the victim has a pulse but is not breathing consistently, what do you need to call for, and what process do you begin?<br><em>Answer: Call for EMS, an AED, and a BVM, then begin rescue breathing.</em>', points: 4, autoFail: true },
              { text: 'What is rescue breathing?<br><em>Answer: A resuscitative technique that requires 1 ventilation every 5–6 seconds for an adult and 1 ventilation every 2–3 seconds for a baby.</em>', points: 2, autoFail: true },
            ],
          },
          {
            label: 'Scenario 2',
            passScore: 15, maxScore: 18,
            rows: [
              { text: 'If you determine that the victim has no pulse and is not breathing, what do you need to call for (3), and what process do you begin?<br><em>Answer: Call for EMS, an AED, and a BVM, then begin CPR.</em>', points: 4, autoFail: true },
              { text: 'Explain the difference in compressions between adult, child and baby CPR.<br><em>Answer: For adult/child CPR, use the two-hand technique, with the heel of the bottom hand overtop the sternum and compressing 2–2.4 inches for an adult or about 2 inches for a child. For baby CPR, use the encircling thumbs technique, with both fingers compressing the chest 1.5 inches per compression.</em>', points: 5, autoFail: true },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'builtin-rapid-assessment',
    title: 'Rapid Assessment Audit',
    passScore: 80,
    sections: [
      {
        title: 'Rapid Assessment',
        subheading: 'Requirements and Questions',
        checkboxHeader: 'Correctly Demonstrated (✓)',
        rows: CPR_RAPID_ROWS.map(r => ({ ...r })),
      },
    ],
  },
  {
    id: 'builtin-rescue-breathing',
    title: 'Rescue Breathing Audit',
    passScore: 80,
    sections: [
      {
        title: 'Rapid Assessment',
        subheading: 'Requirements and Questions',
        checkboxHeader: 'Correctly Demonstrated (✓)',
        rows: [
          { text: 'Rescuer ensured the scene was safe and put on gloves.', points: 2 },
          { text: 'Rescuer checked for verbal and physical responsiveness.', points: 1 },
          { text: 'Rescuer simultaneously checked for pulse and breathing for 5–10 s.', points: 3, autoFail: true },
          { text: 'Rescuer pointed and shouted for bystanders to call 911 as well as retrieve an AED and BVM.', points: 4, autoFail: true },
        ],
      },
      {
        title: 'Basic Life Support Techniques',
        subheading: 'Requirements and Questions (Choose 1 Scenario)',
        checkboxHeader: 'Correctly Demonstrated (✓)',
        scenarios: [
          {
            label: 'Scenario 1: Rescue Breathing on an Adult',
            passScore: 13, maxScore: 14,
            rows: [
              { text: 'Rescuer correctly seals the mask and opens the airway to the past neutral position.', points: 2, autoFail: true },
              { text: 'Rescuer provides rescue breaths at a rate of 1 breath per 5–6 s.', points: 1 },
              { text: 'After about 2 minutes of rescue breathing, what do you need to check on?<br><em>Answer: Check signs of life (pulse, breathing, responsiveness).</em>', points: 1 },
            ],
          },
          {
            label: 'Scenario 2: Rescue Breathing on a Child',
            passScore: 13, maxScore: 14,
            rows: [
              { text: 'Rescuer correctly seals the mask and opens the airway to the past neutral position.', points: 2, autoFail: true },
              { text: 'Rescuer provides rescue breaths at a rate of 1 breath per 5–6 s.', points: 1 },
              { text: 'After about 2 minutes of rescue breathing, what do you need to check on?<br><em>Answer: Check signs of life (pulse, breathing, responsiveness).</em>', points: 1 },
            ],
          },
          {
            label: 'Scenario 3: Rescue Breathing on an Infant',
            passScore: 13, maxScore: 14,
            rows: [
              { text: 'Rescuer correctly seals the mask and opens the airway to the past neutral position.', points: 2, autoFail: true },
              { text: 'Rescuer provides rescue breaths at a rate of 1 breath per 5–6 s.', points: 1 },
              { text: 'After about 2 minutes of rescue breathing, what do you need to check on?<br><em>Answer: Check signs of life (pulse, breathing, responsiveness).</em>', points: 1 },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'builtin-cpr',
    title: 'CPR Audit',
    passScore: 80,
    sections: [
      {
        title: 'Rapid Assessment',
        subheading: 'Requirements and Questions',
        checkboxHeader: 'Correctly Demonstrated (✓)',
        rows: CPR_RAPID_ROWS.map(r => ({ ...r })),
      },
      {
        title: 'Basic Life Support Techniques',
        subheading: 'Requirements and Questions (Choose 1 Scenario)',
        checkboxHeader: 'Correctly Demonstrated (✓)',
        scenarios: [
          {
            label: 'Scenario 1: CPR on an Adult',
            passScore: 17, maxScore: 19,
            rows: [
              { text: 'Rescuer compresses the chest 2–2.4 inches at a rate of 100–120 compressions per minute.', points: 2, autoFail: true },
              { text: 'Rescuer correctly seals the mask and opens the airway to the past neutral position, providing 2 ventilations after each set of compressions.', points: 2, autoFail: true },
              { text: 'After about 2 minutes of CPR (5–6 rounds), what do you need to check on?<br><em>Answer: Check signs of life (pulse, breathing, responsiveness).</em>', points: 1 },
            ],
          },
          {
            label: 'Scenario 2: CPR on a Child',
            passScore: 17, maxScore: 19,
            rows: [
              { text: 'Rescuer compresses the chest about 2 inches at a rate of 100–120 compressions per minute.', points: 2, autoFail: true },
              { text: 'Rescuer correctly seals the mask and opens the airway to the slightly past neutral position, providing 2 ventilations after each set of compressions.', points: 2, autoFail: true },
              { text: 'After about 2 minutes of CPR (5–6 rounds), what do you need to check on?<br><em>Answer: Check signs of life (pulse, breathing, responsiveness).</em>', points: 1 },
            ],
          },
          {
            label: 'Scenario 3: CPR on an Infant',
            passScore: 17, maxScore: 19,
            rows: [
              { text: 'Rescuer compresses the chest 1.5 inches at a rate of 100–120 compressions per minute.', points: 2, autoFail: true },
              { text: 'Rescuer correctly seals the mask and leaves the airway in neutral position while providing 2 small ventilations (puffs).', points: 2, autoFail: true },
              { text: 'After about 2 minutes of CPR (5–6 rounds), what do you need to check on?<br><em>Answer: Check signs of life (pulse, breathing, responsiveness).</em>', points: 1 },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'builtin-job-performance',
    title: 'Job Performance Audit',
    passScore: 80,
    sections: [
      {
        title: 'Guard Stand Behavior',
        subheading: 'Requirements',
        checkboxHeader: 'I Agree (X)',
        rows: [
          { text: 'Lifeguard is sitting with good posture.', points: 2 },
          { text: 'Lifeguard is moving their head to scan their entire zone.', points: 1 },
          { text: 'Lifeguard is enforcing rules frequently and loudly.', points: 2, autoFail: true },
          { text: 'Lifeguard is not engaging in extended (more than 30 seconds) conversation with someone off-stand.', points: 1 },
          { text: 'The lifeguard is wearing a whistle around their neck, a hip pack on their waist, and a rescue tube with the strap over their shoulder.', points: 3, autoFail: true },
          { text: 'Lifeguard is not distracted by an object (e.g., phone, fingernails, snack, etc.).', points: 1 },
        ],
      },
      {
        title: 'Off-Stand Behavior',
        subheading: 'Requirements',
        checkboxHeader: 'Correctly Demonstrated (✓)',
        rows: [
          { text: 'Lifeguard does not remain in the guard room for more than 30 seconds at a time.', points: 1 },
          { text: 'Lifeguard is actively participating in cleaning or maintenance tasks or is watching the pool (as an extra guard).', points: 1 },
          { text: 'Lifeguard does not distract another on-stand lifeguard.', points: 1 },
          { text: 'Lifeguard is not distracted by objects/tasks not related to the pool.', points: 1 },
        ],
      },
    ],
  },
];

async function seedBuiltInAudits() {
  try {
    const checks = await Promise.all(
      BUILT_IN_AUDITS.map(a => getDoc(doc(db, 'audits', a.id)))
    );
    const toCreate = BUILT_IN_AUDITS.filter((_, i) => !checks[i].exists());
    if (!toCreate.length) return;
    await Promise.all(
      toCreate.map(({ id, ...data }) => setDoc(doc(db, 'audits', id), data))
    );
  } catch (err) {
    console.warn('[AuditSeed] Could not seed built-in audits:', err?.message || err);
  }
}

function initAuditEditor() {
  setupSiteEditorTabs();
  setupAuditModeButtons();
  setupAuditAutoSave();
  seedBuiltInAudits();
}
window.loadPoolIntoEditor = loadPoolIntoEditor;
window.readEditorToObject = readEditorToObject;
window.onSaveSuccess = onSaveSuccess;

// ============================================================
// FORMATTING TOOLBAR — B / I / U buttons for rule textareas
// ============================================================

function injectFormattingToolbars() {
  const selectionByEditor = new WeakMap();
  let activeEditor = null;

  const selectionInside = (editor) => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return false;
    const range = sel.getRangeAt(0);
    return editor.contains(range.startContainer) && editor.contains(range.endContainer);
  };

  const saveSelection = (editor) => {
    const sel = window.getSelection();
    if (!editor || !sel || sel.rangeCount === 0) return;
    if (!selectionInside(editor)) return;
    selectionByEditor.set(editor, sel.getRangeAt(0).cloneRange());
    activeEditor = editor;
  };

  const restoreSelection = (editor) => {
    if (!editor) return;
    const range = selectionByEditor.get(editor);
    if (!range) return;
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    activeEditor = editor;
  };

  const updateToolbarState = (editor) => {
    if (!editor) return;
    const toolbar = editor.previousElementSibling;
    if (!toolbar || !toolbar.classList.contains('formatting-toolbar')) return;
    toolbar.querySelectorAll('.format-btn').forEach((btn) => {
      const cmd = btn.dataset.cmd;
      if (!cmd || editor.getAttribute('contenteditable') !== 'true') {
        btn.classList.remove('active');
        return;
      }
      try {
        btn.classList.toggle('active', document.queryCommandState(cmd));
      } catch (_) {
        btn.classList.remove('active');
      }
    });
  };

  document.querySelectorAll(RULE_RESPONSE_SELECTOR).forEach((field) => {
    // Avoid double-injection
    if (field.previousElementSibling && field.previousElementSibling.classList.contains('formatting-toolbar')) return;

    const toolbar = document.createElement('div');
    toolbar.className = 'formatting-toolbar';

    const formats = [
      { label: 'B', cmd: 'bold', title: 'Bold' },
      { label: 'I', cmd: 'italic', title: 'Italic' },
      { label: 'U', cmd: 'underline', title: 'Underline' },
    ];

    formats.forEach(({ label, cmd, title }) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.title = title;
      btn.className = 'format-btn';
      btn.dataset.cmd = cmd;
      btn.disabled = true; // disabled until block is in edit mode
      btn.addEventListener('mousedown', (event) => {
        event.preventDefault();
      });
      btn.addEventListener('click', () => {
        const current = window.getSelection();
        const cursorInside = !!(current && current.rangeCount && field.contains(current.getRangeAt(0).commonAncestorContainer));
        field.focus();
        // Re-selecting the saved text would cancel formats that are already switched on (so Bold then
        // Italic lost Bold); only restore it when the cursor has left the box
        if (!cursorInside) restoreSelection(field);
        document.execCommand(cmd, false);
        autoResizeRuleTextarea(field);
        saveSelection(field);
        updateToolbarState(field);
      });
      toolbar.appendChild(btn);
    });

    field.parentNode.insertBefore(toolbar, field);

    field.addEventListener('focus', () => {
      activeEditor = field;
      saveSelection(field);
      updateToolbarState(field);
    });
    field.addEventListener('mouseup', () => {
      saveSelection(field);
      updateToolbarState(field);
    });
    field.addEventListener('keyup', () => {
      saveSelection(field);
      updateToolbarState(field);
    });
    field.addEventListener('input', () => {
      saveSelection(field);
      updateToolbarState(field);
    });
  });

  document.addEventListener('selectionchange', () => {
    if (!activeEditor || !selectionInside(activeEditor)) return;
    saveSelection(activeEditor);
    updateToolbarState(activeEditor);
  });
}

function autoResizeRuleTextarea(textarea) {
  if (!textarea) return;
  if (textarea.isContentEditable) {
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.max(48, textarea.scrollHeight)}px`;
    return;
  }
  textarea.style.height = 'auto';
  textarea.style.height = `${Math.max(48, textarea.scrollHeight)}px`;
}

function wireAutoResizeRuleTextareas() {
  document.querySelectorAll(RULE_RESPONSE_SELECTOR).forEach((textarea) => {
    autoResizeRuleTextarea(textarea);
    textarea.addEventListener('input', () => autoResizeRuleTextarea(textarea));
  });
}

function convertRuleTextareasToRichEditors() {
  document.querySelectorAll('textarea.ruleResponse').forEach((textarea) => {
    const editor = document.createElement('div');
    editor.id = textarea.id;
    editor.className = textarea.className;
    editor.dataset.fromTextarea = 'true';
    editor.setAttribute('contenteditable', 'false');
    editor.innerHTML = sanitizeRuleMarkup(textarea.value || '');
    textarea.replaceWith(editor);
  });
}

window.addEventListener('beforeunload', (e) => {
  const editingBlocks = document.querySelectorAll('.pool-rule-block[data-is-editing="true"]');
  if (editingBlocks.length > 0) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// Header choosers ("Choose an existing … to edit"): the closed box shows the choice at button size,
// while the real <select> stays at normal size so its dropped-down list is normal size too
// (macOS draws that list at the select's own font size and ignores option styling).
function enhanceHeaderSelect(select) {
  if (!select || select.dataset.headerDisplayReady === 'true') return;
  select.dataset.headerDisplayReady = 'true';
  const shell = document.createElement('div');
  shell.className = 'editor-header-select-shell';
  select.parentNode.insertBefore(shell, select);
  shell.appendChild(select);
  const display = document.createElement('span');
  display.className = 'editor-header-select-display';
  display.setAttribute('aria-hidden', 'true');
  shell.appendChild(display);
  const sync = () => {
    const option = select.options[select.selectedIndex];
    display.textContent = option ? option.textContent.trim() : '';
  };
  // Keep the label right when code sets .value / .selectedIndex directly (no change event).
  ['value', 'selectedIndex'].forEach((prop) => {
    const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop);
    if (!desc?.set) return;
    Object.defineProperty(select, prop, {
      configurable: true,
      get() { return desc.get.call(this); },
      set(v) { desc.set.call(this, v); sync(); },
    });
  });
  select.addEventListener('change', sync);
  select.addEventListener('input', sync);
  new MutationObserver(sync).observe(select, { childList: true, subtree: true, characterData: true, attributes: true });
  sync();
}

document.addEventListener('DOMContentLoaded', () => {
  enhanceHeaderSelect(document.getElementById('editorPoolSelect'));
  enhanceHeaderSelect(document.getElementById('auditSelect'));
});

document.addEventListener('DOMContentLoaded', async () => {
  try {
    await initEditor();
  } catch (err) {
    console.error('Failed to initialize pool editor:', err);
  }
});

// Global fade‑in helper for this page
window.addEventListener('load', () => {
  document.body.classList.add('page-loaded');
});

// NOTE: We deliberately do NOT override window.logout here.
// The shared logout implementation in script.js handles navigation
// correctly for index.html, newRules.html, and training.html.
