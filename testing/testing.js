// testing.js — SET rubric testing forms for ChemLog
// Loaded as type="module" from testing/testing.html

import {
  db, auth,
  doc, getDoc, getDocs, setDoc, addDoc, collection,
  signOut, Timestamp
} from '../firebase.js';

// ============================================================
// STATE
// ============================================================

let employeesData = [];
let rescuerOutsideClickBound = false;
let firestoreRubrics = [];
let currentRubric = null;
let scoreDelegationBound = false;

const CPR_RAPID_ASSESSMENT_ROWS = [
  { text: 'Rescuer ensured the scene was safe and put on gloves.', points: 2 },
  { text: 'Rescuer checked for verbal and physical responsiveness.', points: 1 },
  { text: 'Rescuer simultaneously checked for pulse and breathing for 5\u201310 s.', points: 3, autoFail: true },
  { text: 'Rescuer pointed and shouted for bystanders to call 911 as well as retrieve an AED and BVM.', points: 5, autoFail: true },
  { text: 'If the victim drowned, rescuer begins CPR by correctly sealing the mask and opening the airway to the appropriate position, providing 2 ventilations.', points: 3, autoFail: true },
];

function cloneRows(rows) {
  return rows.map((row) => ({ ...row }));
}

// ============================================================
// RUBRIC DEFINITIONS
// Point values and pass thresholds sourced from original Word rubrics.
// autoFail: true — missing ANY checkbox in that row = automatic failure.
// ============================================================

const RUBRICS = [
  {
    key: 'dropTest',
    title: 'Drowning Recognition Audit (Drop Test)',
    rescuerLabel: 'Rescuer',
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
          { text: 'What is the first step of the rapid/primary assessment?', answer: 'Answer: Verbally check for responsiveness as you put on gloves.', points: 2, autoFail: true },
          { text: 'What is the next step if the victim is not verbally responsive?', answer: "Answer: Physically check for responsiveness by hitting the victim\u2019s shoulders.", points: 1 },
          { text: 'What is the next step if the victim is not physically responsive?', answer: 'Answer: Simultaneously check for breathing and a pulse.', points: 2, autoFail: true },
        ]
      },
      {
        title: 'Basic Life Support Techniques',
        subheading: 'Questions for the Rescuing Lifeguard (Choose 1 Scenario)',
        checkboxHeader: 'Correctly Demonstrated (✓)',
        scenarios: [
          {
            label: 'Scenario 1',
            passScore: 12,
            maxScore: 15,
            rows: [
              { text: 'If you determine that the victim has a pulse but is not breathing consistently, what do you need to call for, and what process do you begin?', answer: 'Answer: Call for EMS, an AED, and a BVM, then begin rescue breathing.', points: 4, autoFail: true },
              { text: 'What is rescue breathing?', answer: 'Answer: A resuscitative technique that requires 1 ventilation every 5\u20136 seconds for an adult and 1 ventilation every 2\u20133 seconds for a baby.', points: 2, autoFail: true },
            ]
          },
          {
            label: 'Scenario 2',
            passScore: 15,
            maxScore: 18,
            rows: [
              { text: 'If you determine that the victim has no pulse and is not breathing, what do you need to call for (3), and what process do you begin?', answer: 'Answer: Call for EMS, an AED, and a BVM, then begin CPR.', points: 4, autoFail: true },
              { text: 'Explain the difference in compressions between adult, child and baby CPR.', answer: 'Answer: For adult/child CPR, use the two-hand technique, with the heel of the bottom hand overtop the sternum and compressing 2\u20132.4 inches for an adult or about 2 inches for a child. For baby CPR, use the encircling thumbs technique, with both fingers compressing the chest 1.5 inches per compression.', points: 5, autoFail: true },
            ]
          }
        ]
      }
    ]
  },

  {
    key: 'rapidAssessment',
    title: 'Rapid Assessment Audit',
    rescuerLabel: 'Rescuer',
    passScore: 14,
    sections: [
      {
        title: 'Rapid Assessment',
        subheading: 'Requirements and Questions',
        checkboxHeader: 'Correctly Demonstrated (✓)',
        rows: cloneRows(CPR_RAPID_ASSESSMENT_ROWS),
      }
    ]
  },

  {
    key: 'cprTest',
    title: 'CPR Audit',
    rescuerLabel: 'Rescuer',
    sections: [
      {
        title: 'Rapid Assessment',
        subheading: 'Requirements and Questions',
        checkboxHeader: 'Correctly Demonstrated (✓)',
        rows: cloneRows(CPR_RAPID_ASSESSMENT_ROWS),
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
              { text: 'Rescuer compresses the chest 2\u20132.4 inches at a rate of 100\u2013120 compressions per minute.', points: 2, autoFail: true },
              { text: 'Rescuer correctly seals the mask and opens the airway to the past neutral position, providing 2 ventilations after each set of compressions.', points: 2, autoFail: true },
              { text: 'After about 2 minutes of CPR (5\u20136 rounds), what do you need to check on?', answer: 'Answer: Check signs of life (pulse, breathing, responsiveness).', points: 1 },
            ]
          },
          {
            label: 'Scenario 2: CPR on a Child',
            passScore: 17, maxScore: 19,
            rows: [
              { text: 'Rescuer compresses the chest about 2 inches at a rate of 100\u2013120 compressions per minute.', points: 2, autoFail: true },
              { text: 'Rescuer correctly seals the mask and opens the airway to the slightly past neutral position, providing 2 ventilations after each set of compressions.', points: 2, autoFail: true },
              { text: 'After about 2 minutes of CPR (5\u20136 rounds), what do you need to check on?', answer: 'Answer: Check signs of life (pulse, breathing, responsiveness).', points: 1 },
            ]
          },
          {
            label: 'Scenario 3: CPR on an Infant',
            passScore: 17, maxScore: 19,
            rows: [
              { text: 'Rescuer compresses the chest 1.5 inches at a rate of 100\u2013120 compressions per minute.', points: 2, autoFail: true },
              { text: 'Rescuer correctly seals the mask and leaves the airway in neutral position while providing 2 small ventilations (puffs).', points: 2, autoFail: true },
              { text: 'After about 2 minutes of CPR (5\u20136 rounds), what do you need to check on?', answer: 'Answer: Check signs of life (pulse, breathing, responsiveness).', points: 1 },
            ]
          }
        ]
      }
    ]
  },

  {
    key: 'rescueBreathing',
    title: 'Rescue Breathing Audit',
    rescuerLabel: 'Rescuer',
    sections: [
      {
        title: 'Rapid Assessment',
        subheading: 'Requirements and Questions',
        checkboxHeader: 'Correctly Demonstrated (✓)',
        rows: [
          { text: 'Rescuer ensured the scene was safe and put on gloves.', points: 2 },
          { text: 'Rescuer checked for verbal and physical responsiveness.', points: 1 },
          { text: 'Rescuer simultaneously checked for pulse and breathing for 5\u201310 s.', points: 3, autoFail: true },
          { text: 'Rescuer pointed and shouted for bystanders to call 911 as well as retrieve an AED and BVM.', points: 4, autoFail: true },
        ]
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
              { text: 'Rescuer provides rescue breaths at a rate of 1 breath per 5\u20136 s.', points: 1 },
              { text: 'After about 2 minutes of rescue breathing, what do you need to check on?', answer: 'Answer: Check signs of life (pulse, breathing, responsiveness).', points: 1 },
            ]
          },
          {
            label: 'Scenario 2: Rescue Breathing on a Child',
            passScore: 13, maxScore: 14,
            rows: [
              { text: 'Rescuer correctly seals the mask and opens the airway to the past neutral position.', points: 2, autoFail: true },
              { text: 'Rescuer provides rescue breaths at a rate of 1 breath per 5\u20136 s.', points: 1 },
              { text: 'After about 2 minutes of rescue breathing, what do you need to check on?', answer: 'Answer: Check signs of life (pulse, breathing, responsiveness).', points: 1 },
            ]
          },
          {
            label: 'Scenario 3: Rescue Breathing on an Infant',
            passScore: 13, maxScore: 14,
            rows: [
              { text: 'Rescuer correctly seals the mask and opens the airway to the past neutral position.', points: 2, autoFail: true },
              { text: 'Rescuer provides rescue breaths at a rate of 1 breath per 5\u20136 s.', points: 1 },
              { text: 'After about 2 minutes of rescue breathing, what do you need to check on?', answer: 'Answer: Check signs of life (pulse, breathing, responsiveness).', points: 1 },
            ]
          }
        ]
      }
    ]
  },

  {
    key: 'performanceAudit',
    title: 'Job Performance Audit',
    rescuerLabel: 'Rescuer',
    // Original rubric: 16/17 pts to pass. Visible items sum to 14 pts.
    // Using proportional threshold: 13/14 (93%) ≈ 94.1% of original.
    passScore: 13,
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
        ]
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
        ]
      }
    ]
  }
];

// ============================================================
// AUTH
// ============================================================

document.getElementById('testLogoutBtn')?.addEventListener('click', async (e) => {
  e.preventDefault();
  await signOut(auth);
  localStorage.removeItem('loginToken');
  localStorage.removeItem('ChemLogSupervisor');
  window.location.href = '../index.html';
});

// ============================================================
// INIT
// ============================================================

async function initPage() {
  await loadEmployees();
  await loadPublishedAudits();
  document.body.classList.add('page-loaded');

  document.getElementById('rubricSelect')?.addEventListener('change', (e) => {
    const key = e.target.value;
    const container = document.getElementById('rubricFormContainer');
    container.innerHTML = '';
    if (key) {
      const rubric = RUBRICS.find(r => r.key === key) || firestoreRubrics.find(r => r.key === key);
      if (rubric) renderRubric(rubric);
    }
  });
}

async function loadPublishedAudits() {
  try {
    const snap = await getDocs(collection(db, 'audits'));
    const select = document.getElementById('rubricSelect');
    firestoreRubrics = [];
    snap.docs.forEach(d => {
      const raw = { id: d.id, ...d.data() };
      if (!raw.published) return;
      // Show the published copy; edits saved (but not republished) in the Site Editor stay hidden.
      const a = raw.publishedVersion ? { id: raw.id, ...raw.publishedVersion } : raw;
      const rubric = {
        key: `firestore:${a.id}`,
        title: a.title || a.id,
        rescuerLabel: 'Employee',
        passPercent: typeof a.passScore === 'number' ? a.passScore : 80,
        instructions: a.instructions || '',
        sections: Array.isArray(a.sections) ? a.sections : [],
      };
      firestoreRubrics.push(rubric);
      if (select) {
        const opt = document.createElement('option');
        opt.value = rubric.key;
        opt.textContent = rubric.title;
        select.appendChild(opt);
      }
    });
  } catch (err) {
    console.error('[Testing] Could not load published audits:', err);
  }
}

async function loadEmployees() {
  try {
    const snap = await getDoc(doc(db, 'settings', 'employees'));
    if (snap.exists()) {
      const data = snap.data();
      employeesData = Array.isArray(data.employees) ? data.employees : [];
    }
  } catch (err) {
    console.error('[Testing] Error loading employees:', err);
  }
}

// ============================================================
// RENDERING
// ============================================================

function renderRubric(rubric) {
  const container = document.getElementById('rubricFormContainer');
  container.innerHTML = '';
  currentRubric = rubric;

  const form = document.createElement('div');
  form.className = 'test-form';

  // --- Header: title + employee/date/pool ---
  const titleRow = document.createElement('div');
  titleRow.className = 'test-rubric-title-row';

  const titleEl = document.createElement('h2');
  titleEl.className = 'test-rubric-title';
  titleEl.textContent = rubric.title;

  const fields = document.createElement('div');
  fields.className = 'test-header-fields';
  fields.innerHTML = `
    <div class="test-header-field test-rescuer-picker-field">
      <label for="testEmployeeName">${escHtml(rubric.rescuerLabel || 'Employee')}:</label>
      <div class="test-rescuer-search-wrap">
        <input
          type="text"
          class="test-header-select"
          id="testEmployeeName"
          name="poolpro-rescuer-search"
          placeholder="Type to find employee"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="words"
          spellcheck="false"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded="false"
          aria-controls="testEmployeeResults"
        />
        <div class="test-rescuer-results" id="testEmployeeResults" role="listbox" aria-label="Employee matches"></div>
      </div>
      <button type="button" class="test-rescuer-add-btn" id="testAddRescuerBtn">Add</button>
    </div>
    <div class="test-rescuer-list" id="testRescuerList"></div>
    <div class="test-header-field">
      <label>Date:</label>
      <input type="date" class="test-header-date" id="testDate" value="${todayStr()}" />
    </div>
  `;

  titleRow.appendChild(titleEl);
  titleRow.appendChild(fields);
  form.appendChild(titleRow);

  // --- Instructions (from the Site Editor), shown above the first section ---
  const instructions = buildFormattedText(rubric.instructions || '');
  if ((instructions.textContent || '').trim()) {
    const instructionsBox = document.createElement('section');
    instructionsBox.className = 'test-instructions';
    const heading = document.createElement('h3');
    heading.className = 'test-instructions-title';
    heading.textContent = 'Instructions';
    const body = document.createElement('div');
    body.className = 'test-instructions-body';
    body.appendChild(instructions);
    instructionsBox.append(heading, body);
    form.appendChild(instructionsBox);
  }

  // --- Sections ---
  const hasScenarios = rubric.sections.some(s => s.scenarios);
  rubric.sections.forEach((section, sectionIdx) => {
    form.appendChild(buildSection(section, rubric, sectionIdx));
  });

  // --- Score bar ---
  const staticMax = hasScenarios ? null : computeStaticMax(rubric);
  const scoreBar = document.createElement('div');
  scoreBar.className = 'test-score-bar';
  scoreBar.id = 'testScoreBar';
  scoreBar.innerHTML = `
    <span class="test-score-text">Score:&nbsp;<strong id="testScore">0</strong>&nbsp;/&nbsp;<strong id="testMaxScore">${staticMax !== null ? staticMax : '—'}</strong></span>
    <span class="test-result-badge pending" id="testResultBadge">${hasScenarios ? 'Select a scenario' : '—'}</span>
    <span class="test-autofail-note hidden" id="testAutoFailNote">⚠ Automatic failure triggered</span>
  `;
  form.appendChild(scoreBar);

  // --- Auto-fail note ---
  const note = document.createElement('p');
  note.className = 'test-rubric-note';
  note.textContent = '★ Failure to correctly demonstrate starred items will result in automatic failure.';
  form.appendChild(note);

  // --- Submit button ---
  const submitRow = document.createElement('div');
  submitRow.className = 'test-submit-row';
  const submitBtn = document.createElement('button');
  submitBtn.className = 'submit-btn';
  submitBtn.id = 'testSubmitBtn';
  submitBtn.textContent = 'Submit Result';
  submitBtn.addEventListener('click', () => handleSubmit(rubric));
  submitRow.appendChild(submitBtn);
  form.appendChild(submitRow);

  const card = document.createElement('div');
  card.className = 'test-rubric-card';
  card.appendChild(form);
  container.appendChild(card);
  requestAnimationFrame(() => card.classList.add('visible'));

  const empInput = document.getElementById('testEmployeeName');
  if (empInput) {
    const clearValidation = () => empInput.setCustomValidity('');
    empInput.addEventListener('input', () => {
      clearValidation();
      renderRescuerSearchResults(empInput.value);
    });
    empInput.addEventListener('focus', () => renderRescuerSearchResults(empInput.value));
    empInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      const employee = findEmployeeByName(empInput.value);
      addRescuer(employee ? fullName(employee) : empInput.value);
      hideRescuerSearchResults();
    });
  }
  document.getElementById('testAddRescuerBtn')?.addEventListener('click', () => {
    addRescuer(document.getElementById('testEmployeeName')?.value || '');
    hideRescuerSearchResults();
  });
  const results = document.getElementById('testEmployeeResults');
  results?.addEventListener('mousedown', (event) => event.preventDefault());
  results?.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const option = target?.closest('[data-rescuer-name]');
    if (!option) return;
    addRescuer(option.dataset.rescuerName || '');
    hideRescuerSearchResults();
  });
  if (!rescuerOutsideClickBound) {
    rescuerOutsideClickBound = true;
    document.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest('.test-rescuer-picker-field')) hideRescuerSearchResults();
    });
  }

  // Live score updates (delegated, so per-rescuer checkboxes added later are covered too)
  if (!scoreDelegationBound) {
    scoreDelegationBound = true;
    container.addEventListener('change', (event) => {
      if (event.target instanceof Element && event.target.matches('.test-cb') && currentRubric) updateScore(currentRubric);
    });
  }
  renderPerRescuerCheckSets();

  // Wire scenario radio listeners
  container.querySelectorAll('.test-scenario-radio').forEach(radio => {
    radio.addEventListener('change', () => {
      showScenario(parseInt(radio.value), rubric);
      updateScore(rubric);
    });
  });

  // Audits with scenarios start on the first scenario
  const firstScenarioRadio = container.querySelector('.test-scenario-radio');
  if (firstScenarioRadio) {
    firstScenarioRadio.checked = true;
    showScenario(parseInt(firstScenarioRadio.value, 10), rubric);
  }

  // Initialize score display
  updateScore(rubric);
}

// Identifies one requirement for the Performance Dashboard. Must match getAuditRequirementKey in employees.js.
function getAuditRequirementKey(row, sectionIdx, scenarioIdx, rowIdx) {
  if (row && row.id) return String(row.id);
  return `s${sectionIdx}${scenarioIdx === null || scenarioIdx === undefined ? '' : `-c${scenarioIdx}`}-r${rowIdx}`;
}

function buildSection(section, rubric, sectionIdx = 0) {
  const wrap = document.createElement('div');
  wrap.className = 'test-section';

  const tableWrap = document.createElement('div');
  tableWrap.className = 'test-table-wrap';

  const table = document.createElement('table');
  table.className = 'test-rubric-table';

  // Section header row
  const thead = document.createElement('thead');
  const secRow = document.createElement('tr');
  secRow.className = 'test-section-header';
  const secTh = document.createElement('th');
  secTh.colSpan = 2;
  secTh.textContent = section.title;
  secRow.appendChild(secTh);
  thead.appendChild(secRow);

  // Column sub-header row
  const colRow = document.createElement('tr');
  colRow.className = 'test-col-header';
  const thReq = document.createElement('th');
  thReq.textContent = section.subheading || 'Requirements';
  const thCheck = document.createElement('th');
  thCheck.textContent = section.checkboxHeader || 'Correctly Demonstrated (✓)';
  thCheck.style.width = '150px';
  colRow.appendChild(thReq);
  colRow.appendChild(thCheck);
  thead.appendChild(colRow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');

  if (section.rows) {
    section.rows.forEach((row, rowIdx) => tbody.appendChild(buildRow(row, null, getAuditRequirementKey(row, sectionIdx, null, rowIdx))));
  } else if (section.scenarios) {
    section.scenarios.forEach((scenario, sIdx) => {
      // Scenario selector row
      const selTr = document.createElement('tr');
      selTr.className = 'test-scenario-header-row';
      const selTd = document.createElement('td');
      selTd.colSpan = 2;
      const radioLabel = document.createElement('label');
      radioLabel.className = 'test-scenario-radio-label';
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = `scenario_${rubric.key}`;
      radio.value = sIdx;
      radio.className = 'test-scenario-radio';
      radioLabel.appendChild(radio);
      radioLabel.appendChild(document.createTextNode('\u00a0' + scenario.label));
      selTd.appendChild(radioLabel);
      selTr.appendChild(selTd);
      tbody.appendChild(selTr);

      // Scenario criterion rows
      scenario.rows.forEach((row, rowIdx) => {
        const tr = buildRow(row, sIdx, getAuditRequirementKey(row, sectionIdx, sIdx, rowIdx));
        if (sIdx > 0) tr.classList.add('scenario-hidden');
        tbody.appendChild(tr);
      });
    });
  }

  table.appendChild(tbody);
  tableWrap.appendChild(table);
  wrap.appendChild(tableWrap);
  return wrap;
}

const AUDIT_FORMAT_TAGS = { B: 'strong', STRONG: 'strong', I: 'em', EM: 'em', U: 'u' };

// Turns stored rich text (bold/italic/underline/line breaks from the Site Editor)
// into safe DOM nodes. Only those formats survive; every other tag or attribute is dropped.
function buildFormattedText(markup) {
  const fragment = document.createDocumentFragment();
  if (!markup) return fragment;
  const doc = new DOMParser().parseFromString(`<body>${String(markup)}</body>`, 'text/html');

  const append = (source, target) => {
    source.childNodes.forEach((node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        target.appendChild(document.createTextNode(node.textContent));
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const tag = node.tagName.toUpperCase();
      if (tag === 'BR') {
        target.appendChild(document.createElement('br'));
        return;
      }
      if (tag === 'SCRIPT' || tag === 'STYLE') return;

      // Inline styles from pasted text can carry formatting too.
      const style = node.getAttribute('style') || '';
      const wrappers = [];
      if (AUDIT_FORMAT_TAGS[tag]) wrappers.push(AUDIT_FORMAT_TAGS[tag]);
      if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(style) && !wrappers.includes('strong')) wrappers.push('strong');
      if (/font-style\s*:\s*italic/i.test(style) && !wrappers.includes('em')) wrappers.push('em');
      if (/text-decoration[^;]*underline/i.test(style) && !wrappers.includes('u')) wrappers.push('u');

      let outer = target;
      wrappers.forEach((name) => {
        const el = document.createElement(name);
        outer.appendChild(el);
        outer = el;
      });
      append(node, outer);
      if (tag === 'DIV' || tag === 'P' || tag === 'LI') target.appendChild(document.createElement('br'));
    });
  };

  append(doc.body, fragment);
  return fragment;
}

function buildRow(row, scenarioIdx, requirementKey = '') {
  const tr = document.createElement('tr');
  tr.className = 'test-row';
  if (requirementKey) tr.dataset.requirementKey = requirementKey;
  if (row.autoFail) tr.classList.add('autofail-row');
  if (scenarioIdx !== null) tr.dataset.scenarioIdx = scenarioIdx;

  // Criterion cell
  const tdText = document.createElement('td');
  const textSpan = document.createElement('span');
  textSpan.className = 'test-criterion-text';
  textSpan.appendChild(buildFormattedText(row.text));

  if (row.autoFail) {
    const badge = document.createElement('span');
    badge.className = 'autofail-badge';
    badge.textContent = ' ★';
    badge.title = 'Auto-Fail: missing any part of this item results in automatic failure';
    textSpan.appendChild(badge);
  }

  tdText.appendChild(textSpan);

  if (row.answer) {
    const ansSpan = document.createElement('span');
    ansSpan.className = 'test-criterion-answer';
    ansSpan.appendChild(buildFormattedText(row.answer));
    tdText.appendChild(ansSpan);
  }

  tr.appendChild(tdText);

  // Checkboxes (one per point) — or one set per rescuer, filled in by renderPerRescuerCheckSets()
  const tdChecks = document.createElement('td');
  tdChecks.className = 'test-checks-cell';
  tr.dataset.points = String(row.points);
  if (row.perRescuer) {
    tr.classList.add('per-rescuer-row');
  } else {
    appendNumberedCheckboxes(tdChecks, row.points, row.autoFail);
  }
  tr.appendChild(tdChecks);

  return tr;
}

function appendNumberedCheckboxes(target, points, autoFail, rescuerName = '') {
  for (let i = 0; i < points; i++) {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'test-cb';
    // Numbered so the auditor can keep their place across multi-point rows
    cb.dataset.num = String(i + 1);
    cb.setAttribute('aria-label', `${rescuerName ? `${rescuerName}: ` : ''}Point ${i + 1} of ${points}`);
    if (autoFail) cb.dataset.autofail = 'true';
    target.appendChild(cb);
  }
}

// ============================================================
// PER-RESCUER CHECKBOXES
// ============================================================

// Rescuers listed in the top-right name blanks, in order (duplicates/blank names skipped)
function getListedRescuers() {
  const seen = new Set();
  return Array.from(document.querySelectorAll('#testRescuerList .test-rescuer-name-input'))
    .map((input) => {
      const name = input.value.trim();
      const key = normalizeRescuerNameKey(name);
      if (!name || seen.has(key)) return null;
      seen.add(key);
      return { key, name };
    })
    .filter(Boolean);
}

// The people being scored: the listed rescuers, or one unnamed placeholder before anyone is added
function getScoringRescuers() {
  const listed = getListedRescuers();
  return listed.length ? listed : [{ key: '', name: '' }];
}

function renderPerRescuerCheckSets() {
  const rescuers = getScoringRescuers();
  document.querySelectorAll('#rubricFormContainer .test-row.per-rescuer-row').forEach((tr) => {
    const cell = tr.querySelector('.test-checks-cell');
    if (!cell) return;
    const points = parseInt(tr.dataset.points, 10) || 1;
    const autoFail = tr.classList.contains('autofail-row');
    const hidden = tr.classList.contains('scenario-hidden');

    // Keep each person's ticks when the rescuer list changes
    const previous = new Map();
    cell.querySelectorAll('.test-rescuer-checkset').forEach((set) => {
      previous.set(set.dataset.rescuerKey || '', Array.from(set.querySelectorAll('.test-cb')).map((cb) => cb.checked));
    });
    const unnamedTicks = previous.get('');

    cell.innerHTML = '';
    rescuers.forEach((rescuer, index) => {
      const set = document.createElement('div');
      set.className = 'test-rescuer-checkset';
      set.dataset.rescuerKey = rescuer.key;
      const label = document.createElement('div');
      label.className = 'test-rescuer-checkset-name';
      label.textContent = rescuer.name || 'Rescuer';
      const boxes = document.createElement('div');
      boxes.className = 'test-rescuer-checkset-boxes';
      appendNumberedCheckboxes(boxes, points, autoFail, rescuer.name);
      const ticks = previous.get(rescuer.key) || (index === 0 ? unnamedTicks : null);
      if (ticks && !hidden) boxes.querySelectorAll('.test-cb').forEach((cb, i) => { cb.checked = !!ticks[i]; });
      set.append(label, boxes);
      cell.appendChild(set);
    });
  });
}

function onRescuersChanged() {
  if (!currentRubric || !document.querySelector('#rubricFormContainer .test-rubric-card')) return;
  renderPerRescuerCheckSets();
  updateScore(currentRubric);
}

// Checkboxes that count toward one rescuer: shared rows count for everyone,
// per-rescuer rows only count that rescuer's own set.
function getRowCheckboxesForRescuer(tr, rescuerKey, rescuerIndex) {
  if (!tr.classList.contains('per-rescuer-row')) return Array.from(tr.querySelectorAll('.test-cb'));
  const sets = Array.from(tr.querySelectorAll('.test-rescuer-checkset'));
  const set = sets.find((candidate) => (candidate.dataset.rescuerKey || '') === rescuerKey) || sets[rescuerIndex] || null;
  return set ? Array.from(set.querySelectorAll('.test-cb')) : [];
}

function computeAuditResults(rubric) {
  const hasScenarios = rubric.sections.some(s => s.scenarios);
  const scenarioIdx = hasScenarios ? getSelectedScenarioIdx(rubric) : null;
  let passScore;
  let maxScore;
  const scenario = hasScenarios && scenarioIdx !== null ? getScenarioData(rubric, scenarioIdx) : null;
  if (hasScenarios) {
    passScore = scenario?.passScore ?? 0;
    maxScore = (scenario?.maxScore ?? 0) + computeBaseMax(rubric);
  } else {
    maxScore = computeStaticMax(rubric);
    passScore = rubric.passPercent != null
      ? Math.ceil((rubric.passPercent / 100) * maxScore)
      : (rubric.passScore ?? Math.ceil((16 / 17) * maxScore));
  }

  const visibleRows = Array.from(document.querySelectorAll('#rubricFormContainer .test-row'))
    .filter((tr) => !tr.classList.contains('scenario-hidden'));
  const rescuers = getScoringRescuers().map((rescuer, index) => {
    let score = 0;
    let autoFailed = false;
    visibleRows.forEach((tr) => {
      const boxes = getRowCheckboxesForRescuer(tr, rescuer.key, index);
      score += boxes.filter((cb) => cb.checked).length;
      if (tr.classList.contains('autofail-row') && boxes.some((cb) => !cb.checked)) autoFailed = true;
    });
    return { ...rescuer, index, score, autoFailed, passed: !autoFailed && score >= passScore };
  });

  return { hasScenarios, scenarioIdx, scenario, passScore, maxScore, rescuers };
}

// ============================================================
// SCENARIO VISIBILITY
// ============================================================

function showScenario(scenarioIdx, rubric) {
  // Show/hide rows for the selected scenario
  document.querySelectorAll('#rubricFormContainer [data-scenario-idx]').forEach(tr => {
    const idx = parseInt(tr.dataset.scenarioIdx);
    const hide = idx !== scenarioIdx;
    tr.classList.toggle('scenario-hidden', hide);
    // Uncheck hidden rows so they don't contribute to score
    if (hide) tr.querySelectorAll('.test-cb').forEach(cb => { cb.checked = false; });
  });

  // Max score display is refreshed by updateScore()
}

function getScenarioData(rubric, scenarioIdx) {
  for (const section of rubric.sections) {
    if (section.scenarios && section.scenarios[scenarioIdx]) {
      return section.scenarios[scenarioIdx];
    }
  }
  return null;
}

function getSelectedScenarioIdx(rubric) {
  const radio = document.querySelector(`input[name="scenario_${rubric.key}"]:checked`);
  return radio ? parseInt(radio.value) : null;
}

// ============================================================
// SCORE COMPUTATION
// ============================================================

function computeStaticMax(rubric) {
  let total = 0;
  rubric.sections.forEach(s => {
    if (s.rows) s.rows.forEach(r => { total += r.points; });
  });
  return total;
}

function computeBaseMax(rubric) {
  let total = 0;
  rubric.sections.forEach(s => {
    if (!s.scenarios && s.rows) s.rows.forEach(r => { total += r.points; });
  });
  return total;
}

function updateScore(rubric) {
  const bar = document.getElementById('testScoreBar');
  if (!bar) return;
  const results = computeAuditResults(rubric);

  if (results.hasScenarios && results.scenarioIdx === null) {
    bar.classList.remove('test-score-bar--multi');
    bar.innerHTML = `
      <span class="test-score-text">Score:&nbsp;<strong id="testScore">0</strong>&nbsp;/&nbsp;<strong id="testMaxScore">—</strong></span>
      <span class="test-result-badge pending" id="testResultBadge">Select a scenario</span>
    `;
    return;
  }

  // One score line per rescuer being tested (a single line when there is one or none)
  const multi = results.rescuers.length > 1;
  bar.classList.toggle('test-score-bar--multi', multi);
  bar.innerHTML = results.rescuers.map((rescuer) => `
    <div class="test-score-line">
      ${multi ? `<span class="test-score-name">${escHtml(rescuer.name)}</span>` : ''}
      <span class="test-score-text">Score:&nbsp;<strong${multi ? '' : ' id="testScore"'}>${rescuer.score}</strong>&nbsp;/&nbsp;<strong${multi ? '' : ' id="testMaxScore"'}>${results.maxScore ?? '—'}</strong></span>
      <span class="test-result-badge ${rescuer.passed ? 'pass' : 'fail'}"${multi ? '' : ' id="testResultBadge"'}>${rescuer.passed ? 'PASS' : 'FAIL'}</span>
      ${rescuer.autoFailed && rescuer.score > 0 ? '<span class="test-autofail-note">⚠ Automatic failure triggered</span>' : ''}
    </div>
  `).join('');
}

// ============================================================
// RESCUER SELECTION
// ============================================================

function normalizeRescuerNameKey(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function syncRescuerEntry(input) {
  if (!input) return null;
  const name = input.value.trim();
  const employee = findEmployeeByName(name);
  if (employee) {
    input.value = fullName(employee);
    input.dataset.employeeId = String(employee.id || employee.email || '');
    input.dataset.employeeName = fullName(employee);
    input.dataset.unlisted = 'false';
    input.classList.remove('test-unlisted-rescuer-input');
    return employee;
  }
  input.dataset.employeeId = '';
  input.dataset.employeeName = name;
  input.dataset.unlisted = name ? 'true' : 'false';
  input.classList.toggle('test-unlisted-rescuer-input', !!name);
  return null;
}

function getEmployeeMatches(query) {
  const normalizedQuery = normalizeRescuerNameKey(query);
  if (!normalizedQuery) return [];
  return [...employeesData]
    .filter((emp) => {
      const haystack = [
        fullName(emp),
        emp?.email,
        emp?.username,
        emp?.id,
        emp?.homePool,
      ].filter(Boolean).map(normalizeRescuerNameKey);
      return haystack.some((value) => value.includes(normalizedQuery));
    })
    .sort((a, b) => {
      const aName = normalizeRescuerNameKey(fullName(a));
      const bName = normalizeRescuerNameKey(fullName(b));
      const aStarts = aName.startsWith(normalizedQuery) ? 0 : 1;
      const bStarts = bName.startsWith(normalizedQuery) ? 0 : 1;
      return aStarts - bStarts || fullName(a).localeCompare(fullName(b));
    });
}

function renderRescuerSearchResults(query) {
  const input = document.getElementById('testEmployeeName');
  const panel = document.getElementById('testEmployeeResults');
  if (!input || !panel) return;
  const raw = String(query || '').trim();
  panel.innerHTML = '';
  if (!raw) {
    hideRescuerSearchResults();
    return;
  }

  const matches = getEmployeeMatches(raw).slice(0, 8);
  const exact = findEmployeeByName(raw);
  matches.forEach((emp) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'test-rescuer-result';
    button.dataset.rescuerName = fullName(emp);
    button.setAttribute('role', 'option');
    button.innerHTML = `
      <span class="test-rescuer-result-name">${escHtml(fullName(emp))}</span>
      <span class="test-rescuer-result-meta">${escHtml([emp.email, emp.homePool].filter(Boolean).join(' - '))}</span>
    `;
    panel.appendChild(button);
  });

  if (!exact) {
    const addButton = document.createElement('button');
    addButton.type = 'button';
    addButton.className = 'test-rescuer-result test-rescuer-result-new';
    addButton.dataset.rescuerName = raw;
    addButton.setAttribute('role', 'option');
    addButton.innerHTML = `
      <span class="test-rescuer-result-name">Add "${escHtml(raw)}"</span>
      <span class="test-rescuer-result-meta">Unlisted rescuer</span>
    `;
    panel.appendChild(addButton);
  }

  const hasResults = panel.children.length > 0;
  panel.classList.toggle('visible', hasResults);
  input.setAttribute('aria-expanded', hasResults ? 'true' : 'false');
}

function hideRescuerSearchResults() {
  const input = document.getElementById('testEmployeeName');
  const panel = document.getElementById('testEmployeeResults');
  if (panel) {
    panel.classList.remove('visible');
    panel.innerHTML = '';
  }
  if (input) input.setAttribute('aria-expanded', 'false');
}

function renumberRescuers() {
  document.querySelectorAll('#testRescuerList .test-rescuer-entry').forEach((row, index) => {
    const label = row.querySelector('label');
    const input = row.querySelector('.test-rescuer-name-input');
    if (label) label.textContent = `Rescuer ${index + 1}:`;
    if (input) input.id = `testRescuer_${index + 1}`;
    if (label && input) label.setAttribute('for', input.id);
  });
}

function addRescuer(rawName) {
  const name = String(rawName || '').trim();
  const picker = document.getElementById('testEmployeeName');
  const list = document.getElementById('testRescuerList');
  if (!name || !list) return false;

  const employee = findEmployeeByName(name);
  const displayName = employee ? fullName(employee) : name;
  const duplicate = Array.from(list.querySelectorAll('.test-rescuer-name-input'))
    .some((input) => normalizeRescuerNameKey(input.value) === normalizeRescuerNameKey(displayName));
  if (duplicate) {
    if (picker) picker.value = '';
    return false;
  }

  const row = document.createElement('div');
  row.className = 'test-rescuer-entry';

  const label = document.createElement('label');
  label.textContent = 'Rescuer:';

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'test-header-select test-rescuer-name-input';
  input.value = displayName;
  input.autocomplete = 'off';
  input.addEventListener('change', () => {
    syncRescuerEntry(input);
    onRescuersChanged();
  });
  input.addEventListener('input', () => input.setCustomValidity(''));

  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'test-rescuer-remove-btn';
  removeBtn.textContent = '\u00d7';
  removeBtn.setAttribute('aria-label', `Remove ${displayName}`);
  removeBtn.addEventListener('click', () => {
    row.remove();
    renumberRescuers();
    onRescuersChanged();
  });

  row.append(label, input, removeBtn);
  list.appendChild(row);
  syncRescuerEntry(input);
  renumberRescuers();
  if (picker) picker.value = '';
  onRescuersChanged();
  return true;
}

function collectRescuers() {
  const pendingName = document.getElementById('testEmployeeName')?.value?.trim();
  if (pendingName) addRescuer(pendingName);

  const seen = new Set();
  return Array.from(document.querySelectorAll('#testRescuerList .test-rescuer-name-input'))
    .map((input) => {
      syncRescuerEntry(input);
      const name = input.value.trim();
      const key = normalizeRescuerNameKey(name);
      if (!name || seen.has(key)) return null;
      seen.add(key);
      const employee = findEmployeeByName(name);
      return {
        name: employee ? fullName(employee) : name,
        employee,
        employeeId: employee ? String(employee.id || employee.email || '') : makeTypedRescuerId(name),
        unlisted: !employee,
      };
    })
    .filter(Boolean);
}

function makeTypedRescuerId(name) {
  const key = normalizeRescuerNameKey(name)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `typed:${key || 'unlisted-rescuer'}`;
}

// ============================================================
// SUBMISSION
// ============================================================

async function handleSubmit(rubric) {
  const empInput = document.getElementById('testEmployeeName');
  const dateInput = document.getElementById('testDate');
  const rescuers = collectRescuers();

  if (!rescuers.length) {
    if (empInput) {
      empInput.setCustomValidity('Add at least one rescuer.');
      empInput.reportValidity();
    } else {
      alert('Please add at least one rescuer.');
    }
    return;
  }
  if (!dateInput?.value) { alert('Please enter a date.'); return; }

  const hasScenarios = rubric.sections.some(s => s.scenarios);
  const scenarioIdx = hasScenarios ? getSelectedScenarioIdx(rubric) : null;
  if (hasScenarios && scenarioIdx === null) { alert('Please select a scenario.'); return; }

  // Compute each rescuer's own score + result (shared checkboxes count for everyone)
  renderPerRescuerCheckSets();
  const results = computeAuditResults(rubric);
  const { scenario, passScore, maxScore } = results;
  const resultFor = (rescuer, index) =>
    results.rescuers.find((entry) => entry.key && entry.key === normalizeRescuerNameKey(rescuer.name)) ||
    results.rescuers[index] ||
    results.rescuers[0];

  const knownPoolName = rescuers.find((rescuer) => rescuer.employee?.homePool)?.employee.homePool || '';
  const rescuerSnapshots = rescuers.map((rescuer, index) => ({
    order: index + 1,
    employeeId: rescuer.employeeId,
    employeeName: rescuer.name,
    name: rescuer.name,
    poolName: rescuer.employee?.homePool || knownPoolName || '',
    unlisted: !!rescuer.unlisted,
  }));
  const auditGroupId = `${rubric.key}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const submitBtn = document.getElementById('testSubmitBtn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Saving…';

  try {
    await Promise.all(rescuers.map((rescuer, index) => {
      const poolName = rescuer.employee?.homePool || knownPoolName || '';
      const own = resultFor(rescuer, index);
      const { score, passed, autoFailed } = own;
      const questionResults = buildQuestionResults(own.key, own.index);
      return addDoc(collection(db, 'testingResults'), {
        auditGroupId,
        rescuerIndex: index + 1,
        employeeId: rescuer.employeeId,
        employeeName: rescuer.name,
        rescuerName: rescuer.name,
        typedRescuerName: rescuer.unlisted ? rescuer.name : '',
        unlistedRescuer: !!rescuer.unlisted,
        poolName,
        date: dateInput.value,
        rubricKey: rubric.key,
        rubricTitle: rubric.title,
        scenario: scenario?.label ?? null,
        score,
        maxScore: maxScore ?? null,
        passScore,
        passed,
        autoFailed,
        questionResults,
        rescuers: rescuerSnapshots,
        timestamp: Timestamp.now(),
      });
    }));

    const perfSnap = await getDoc(doc(db, 'settings', 'employeePerformance'));
    const perfData = perfSnap.exists()
      ? perfSnap.data()
      : { training: {}, set: {} };
    if (!perfData.set) perfData.set = {};
    rescuers
      .forEach((rescuer, index) => {
        if (rescuer.unlisted || !rescuer.employeeId) return;
        const empId = String(rescuer.employeeId);
        if (!perfData.set[empId]) perfData.set[empId] = {};
        perfData.set[empId][rubric.key] = resultFor(rescuer, index).passed ? 'Pass' : 'Fail';
      });
    await setDoc(doc(db, 'settings', 'employeePerformance'), perfData, { merge: false });

    const savedSummary = rescuers
      .map((rescuer, index) => `${rescuer.name}: ${resultFor(rescuer, index).passed ? 'PASS' : 'FAIL'}`)
      .join(', ');
    showToast(`Saved — ${savedSummary}`);
    resetForm();
  } catch (err) {
    console.error('[Testing] Error saving result:', err);
    if (String(err?.code || '').includes('permission-denied')) {
      alert('Error saving result: missing Firestore permissions for testing results.');
    } else {
      alert('Error saving result. Please try again.');
    }
    submitBtn.disabled = false;
    submitBtn.textContent = 'Submit Result';
  }
}

function resetForm() {
  document.getElementById('rubricFormContainer').innerHTML = '';
  document.getElementById('rubricSelect').value = '';
}

// ============================================================
// UTILITIES
// ============================================================

function buildEmployeeOptions() {
  if (!employeesData.length) return '';
  return [...employeesData]
    .sort((a, b) => fullName(a).localeCompare(fullName(b)))
    .map(emp => {
      return `<option value="${escHtml(fullName(emp))}"></option>`;
    })
    .join('');
}

function findEmployeeByName(name) {
  const target = String(name || '').trim().toLowerCase();
  if (!target) return null;
  return employeesData.find((emp) => fullName(emp).toLowerCase() === target) || null;
}

function buildQuestionResults(rescuerKey = '', rescuerIndex = 0) {
  const results = [];
  let questionNumber = 0;
  document.querySelectorAll('#rubricFormContainer .test-row').forEach((tr) => {
    if (tr.classList.contains('scenario-hidden')) return;
    questionNumber += 1;
    const checks = getRowCheckboxesForRescuer(tr, rescuerKey, rescuerIndex);
    const earned = checks.filter((cb) => cb.checked).length;
    const total = checks.length;
    const textClone = tr.querySelector('.test-criterion-text')?.cloneNode(true);
    textClone?.querySelectorAll('.autofail-badge').forEach((badge) => badge.remove());
    textClone?.querySelectorAll('br').forEach((br) => br.replaceWith(' '));
    const questionText = (textClone?.textContent || '').replace(/\s+/g, ' ').trim();
    const sectionTitle = tr.closest('table')?.querySelector('.test-section-header th')?.textContent?.trim() || '';
    results.push({
      questionNumber,
      requirementKey: tr.dataset.requirementKey || '',
      questionText,
      sectionTitle,
      earned,
      total,
      correct: total > 0 && earned === total,
    });
  });
  return results;
}

function fullName(emp) {
  return [emp?.firstName, emp?.lastName].filter(Boolean).join(' ') || `Employee ${emp?.id || ''}`.trim();
}

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(message) {
  let toast = document.getElementById('testToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'testToast';
    toast.className = 'test-toast';
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.classList.add('visible');
  setTimeout(() => toast.classList.remove('visible'), 3500);
}

document.addEventListener('DOMContentLoaded', () => {
  initPage();
});
