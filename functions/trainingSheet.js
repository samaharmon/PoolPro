// Live Google Sheet mirror of the training attendance spreadsheet.
// Rebuilds one tab per month (same layout and styling as attendance_template.xlsx)
// whenever training sessions or employees change.
// One-way: anything typed into the managed month tabs is overwritten on the next sync.
// Tabs whose names are not month names are left alone.

const admin = require('firebase-admin');
const { GoogleAuth } = require('google-auth-library');

const TRAINING_SHEET_ID = '1fQnvWYTX_nQrE1YgK5aJYX40N2aPHPxw0UzR4hdJXmQ';
const SHEETS_API = `https://sheets.googleapis.com/v4/spreadsheets/${TRAINING_SHEET_ID}`;

const MONTH_LABELS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const NCOLS = 7; // A–G
const COLUMN_WIDTHS_PX = [110, 73, 151, 151, 151, 221, 110]; // Excel widths 15 / 9.66 / 20.83 ×3 / 30.83 / 15

const STYLE = {
  font: 'Cambria',
  red: '760000',   // stripes, title, thick borders
  dark: '404040',  // label / header fill
  mid: '808080',   // middle stripe
  light: 'F2F2F2', // value fill, odd data rows, header text
  band: 'D9D9D9',  // even data rows
  white: 'FFFFFF',
  black: '000000',
};

let authClientPromise = null;
function getAuthClient() {
  if (!authClientPromise) {
    authClientPromise = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/spreadsheets'] }).getClient();
  }
  return authClientPromise;
}

async function sheetsRequest(method, path, data) {
  const client = await getAuthClient();
  const res = await client.request({ url: `${SHEETS_API}${path}`, method, data });
  return res.data;
}

// ---------- Text helpers (server copies of the ones in Training/training.js) ----------

function parseTrainingDateOnly(dateStr) {
  if (!dateStr) return null;
  const value = String(dateStr).trim();
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0, 0);
  const d = new Date(value.includes('T') ? value : `${value}T12:00:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatDateInputValue(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatDateNice(dateStr) {
  if (!dateStr) return '';
  const d = parseTrainingDateOnly(dateStr);
  if (!d) return dateStr;
  const weekday = d.toLocaleString('en-US', { weekday: 'long' });
  const month = d.toLocaleString('en-US', { month: 'short' });
  return `${weekday}, ${month} ${d.getDate()}, ${d.getFullYear()}`;
}

function formatTimeRange(startTime, endTime) {
  if (startTime && endTime) return `${startTime} - ${endTime}`;
  return startTime || endTime || '';
}

function getDayDate(startDate, dayNum) {
  const d = parseTrainingDateOnly(startDate);
  if (!d) return '';
  d.setDate(d.getDate() + dayNum - 1);
  return formatDateInputValue(d);
}

// Date & Time lines, as in attendance_template.xlsx:
// one day  -> "Friday, Jun 12, 2026 — 9:00 AM - 10:30 AM" on one line (column B)
// multi-day -> "Friday, Jun 12, 2026 to Sunday, Jun 14, 2026" (column B), then one
//              "Day N: 9:00 AM - 10:00 PM" line per day starting in column C
function getDateTimeLines(session) {
  const startTime = session.startTime || session.time || '';
  if (session.multiDay && session.dayTimes && typeof session.dayTimes === 'object' && Object.keys(session.dayTimes).length) {
    const days = Object.keys(session.dayTimes).map(Number).filter((n) => n > 0).sort((a, b) => a - b);
    const start = session.startDate || session.date;
    const first = formatDateNice(getDayDate(start, days[0]));
    const last = formatDateNice(getDayDate(start, days[days.length - 1]));
    const lines = [{ col: 1, text: days.length > 1 ? `${first} to ${last}` : first }];
    days.forEach((dayNum) => {
      const dt = session.dayTimes[dayNum] || {};
      const timeRange = formatTimeRange(dt.startTime, dt.endTime);
      lines.push({ col: 2, text: `Day ${dayNum}: ${timeRange}`.trim() });
    });
    return lines;
  }
  const timeRange = formatTimeRange(startTime, session.endTime);
  return [{ col: 1, text: [formatDateNice(session.date), timeRange].filter(Boolean).join(' \u2014 ') }];
}

function formatPhone(raw) {
  const text = String(raw ?? '').trim();
  const digits = text.replace(/\D/g, '');
  if (digits.length === 10) return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  if (digits.length === 11 && digits[0] === '1') return `(${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`;
  return text;
}

const key = (v) => (v || '').toString().trim().toLowerCase();

function mergeSources(...sources) {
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
    Object.entries(normalized).forEach(([k, value]) => {
      const clean = (value || '').toString().trim();
      if (clean) merged[k] = clean;
    });
    return merged;
  }, {});
}

// Same matching as findRosterEmployee on the training page: by email/ID first, then by name.
function findEmployee(employees, attendee) {
  const cleanEmail = key(attendee.email || attendee.employeeId || attendee.id || attendee.username);
  const cleanFirst = key(attendee.firstName || attendee.name);
  const cleanLast = key(attendee.lastName);
  if (cleanEmail) {
    const byEmail = employees.find((e) => [e.email, e.employeeId, e.id, e.username].map(key).some((k) => k && k === cleanEmail));
    if (byEmail) return byEmail;
  }
  if (cleanLast) {
    return employees.find((e) => {
      const first = key(e.firstName);
      return key(e.lastName) === cleanLast && (!cleanFirst || first.startsWith(cleanFirst) || cleanFirst.startsWith(first));
    }) || null;
  }
  return null;
}

function buildSection(session, employees) {
  const rows = (Array.isArray(session.attendees) ? session.attendees : []).map((a, idx) => {
    const r = mergeSources(a, findEmployee(employees, a || {}));
    const email = r.email || [r.employeeId, r.id, r.username].find((v) => String(v || '').includes('@')) || '';
    // Swim coaches never have a home facility
    const roles = String(r.roles || '').split(',').map((v) => v.toLowerCase().replace(/[^a-z]/g, '')).filter(Boolean);
    const homePool = roles.length && roles.every((v) => v === 'swimcoach') ? 'N/A' : (r.homePool || '');
    // "Legal First Name" column: the legal name when we have it, else the preferred name
    return [idx + 1, a.attended ? 'Yes' : 'No', r.legalFirstName || r.firstName || '', r.lastName || '', homePool, email.toLowerCase(), formatPhone(r.phone)];
  });
  return {
    trainingType: session.trainingType || '',
    dateTimeLines: getDateTimeLines(session),
    location: [session.pool, session.address].filter(Boolean).join(': '),
    rows,
  };
}

// ---------- Sheet layout (mirrors buildStyledAttendanceSheet in Training/training.js) ----------

function rgb(hex) {
  return {
    red: parseInt(hex.slice(0, 2), 16) / 255,
    green: parseInt(hex.slice(2, 4), 16) / 255,
    blue: parseInt(hex.slice(4, 6), 16) / 255,
  };
}

// Row heights in points, as in attendance_template.xlsx (16 pt is the template's default row height;
// rows with a thick border are 17 pt, the header row and the gap above it 18 pt).
const ptToPx = (pt) => Math.round(pt * 4 / 3);
// Column header row and attendee rows are 11 pt in the template; everything else 12 pt.
const TABLE_FONT_SIZE = 11;

// Returns { rows: [[cellData x6]], heights: [px], sectionRows: [first row index of each section] }
function buildMonthGrid(sections) {
  const thick = { style: 'SOLID_THICK', colorStyle: { rgbColor: rgb(STYLE.red) } };
  const grid = [];
  const heights = [];
  const sectionRows = [];

  const textFormat = (opts = {}) => ({ fontFamily: STYLE.font, fontSize: opts.size || 12, foregroundColorStyle: { rgbColor: rgb(opts.color || STYLE.black) }, bold: !!opts.bold });
  const cell = (value, format) => {
    const data = { userEnteredFormat: format };
    if (typeof value === 'number') data.userEnteredValue = { numberValue: value };
    else if (value !== null && value !== undefined && value !== '') data.userEnteredValue = { stringValue: String(value) };
    return data;
  };
  // Every cell in the template (blank ones included) is Cambria 12, bottom-aligned, text overflowing
  // into empty neighbours rather than wrapping.
  const base = { textFormat: textFormat(), verticalAlignment: 'BOTTOM', wrapStrategy: 'OVERFLOW_CELL' };
  const pushRow = (cells, heightPt) => {
    while (cells.length < NCOLS) cells.push(cell(null, base));
    grid.push(cells);
    heights.push(ptToPx(heightPt));
  };
  const blank = (heightPt = 17) => pushRow([], heightPt);
  // Stripe rows: the red rows use the 2 pt font in every cell; the grey rows only in column A (as in the template).
  const stripe = (hex) => pushRow(Array.from({ length: NCOLS }, (_, c) => cell(null, {
    ...base,
    backgroundColorStyle: { rgbColor: rgb(hex) },
    textFormat: hex === STYLE.red || c === 0
      ? { fontFamily: STYLE.font, fontSize: 2, foregroundColorStyle: { rgbColor: rgb(hex === STYLE.red ? STYLE.red : STYLE.black) } }
      : textFormat(),
  })), 4);

  stripe(STYLE.red);
  stripe(STYLE.dark);
  stripe(STYLE.mid);
  pushRow([cell('Training Attendance', { ...base, textFormat: { fontFamily: STYLE.font, fontSize: 24, bold: true, foregroundColorStyle: { rgbColor: rgb(STYLE.red) } } })], 30);
  blank();

  sections.forEach((section, sIdx) => {
    if (sIdx > 0) { blank(); blank(); }
    sectionRows.push(grid.length);

    // [label, value, column the value starts in]; extra Date & Time lines have no label
    const info = [['Training Type:', section.trainingType, 1]];
    section.dateTimeLines.forEach((line, i) => info.push([i === 0 ? 'Date & Time:' : '', line.text, line.col]));
    info.push(['Location:', section.location, 1]);
    info.forEach(([label, value, valueCol], i) => {
      const top = i === 0 ? thick : undefined;
      const bottom = i === info.length - 1 ? thick : undefined;
      const cells = [cell(label, {
        ...base,
        textFormat: textFormat({ bold: true, color: STYLE.white }),
        backgroundColorStyle: { rgbColor: rgb(STYLE.dark) },
        borders: { left: thick, right: thick, top, bottom },
      })];
      // Value sits in B (or C for the per-day lines) and overflows across the empty cells
      // to its right (not merged, same as the template)
      for (let c = 1; c < NCOLS; c++) {
        cells.push(cell(c === valueCol ? value : null, {
          ...base,
          backgroundColorStyle: { rgbColor: rgb(STYLE.light) },
          borders: { left: c === 1 ? thick : undefined, right: c === NCOLS - 1 ? thick : undefined, top, bottom },
        }));
      }
      pushRow(cells, top || bottom ? 17 : 16);
    });

    blank(18);

    pushRow(['', 'Attended', 'Legal First Name', 'Last Name', 'Home Pool', 'Email Address', 'Phone Number'].map((label, c) => cell(label, {
      ...base,
      textFormat: textFormat({ bold: true, color: STYLE.light, size: TABLE_FONT_SIZE }),
      backgroundColorStyle: { rgbColor: rgb(STYLE.dark) },
      borders: { left: c === 0 ? thick : undefined, right: c === NCOLS - 1 ? thick : undefined, top: thick, bottom: thick },
    })), 18);

    const dataRows = section.rows.length ? section.rows : [['', '', 'No attendees', '', '', '', '']];
    dataRows.forEach((values, i) => {
      const isLast = i === dataRows.length - 1;
      const band = rgb(i % 2 === 0 ? STYLE.light : STYLE.band);
      pushRow(values.map((value, c) => cell(value, {
        ...base,
        textFormat: textFormat({ bold: c === 0, size: TABLE_FONT_SIZE }),
        backgroundColorStyle: { rgbColor: band },
        horizontalAlignment: c === 0 ? 'CENTER' : undefined,
        borders: { left: c === 0 ? thick : undefined, right: c === NCOLS - 1 ? thick : undefined, top: i === 0 ? thick : undefined, bottom: isLast ? thick : undefined },
      })), i === 0 || isLast ? 17 : 16);
    });
  });

  blank();
  stripe(STYLE.mid);
  stripe(STYLE.dark);
  stripe(STYLE.red);

  return { rows: grid, heights, sectionRows };
}

// Like Excel, the tab keeps empty rows and columns past the content, all Cambria 12,
// default rows 16 pt and columns H onward at the template's default width (10.83 → 81 px).
const EXTRA_ROWS = 20;
const TOTAL_COLS = 26; // A–Z
const DEFAULT_COL_PX = 81;
const DEFAULT_ROW_PX = ptToPx(16);

function monthTabRequests(sheetId, grid) {
  const rowCount = grid.rows.length + EXTRA_ROWS;
  const requests = [
    // Wipe old values, formats and merges, then size the tab
    { updateCells: { range: { sheetId }, fields: '*' } },
    { unmergeCells: { range: { sheetId } } },
    { updateSheetProperties: { properties: { sheetId, gridProperties: { rowCount, columnCount: TOTAL_COLS, hideGridlines: false } }, fields: 'gridProperties.rowCount,gridProperties.columnCount,gridProperties.hideGridlines' } },
    { repeatCell: { range: { sheetId }, cell: { userEnteredFormat: { textFormat: { fontFamily: STYLE.font, fontSize: 12, foregroundColorStyle: { rgbColor: rgb(STYLE.black) } }, verticalAlignment: 'BOTTOM', wrapStrategy: 'OVERFLOW_CELL' } }, fields: 'userEnteredFormat' } },
    { updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 0 }, rows: grid.rows.map((values) => ({ values })), fields: 'userEnteredValue,userEnteredFormat' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: NCOLS, endIndex: TOTAL_COLS }, properties: { pixelSize: DEFAULT_COL_PX }, fields: 'pixelSize' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'ROWS', startIndex: grid.rows.length, endIndex: rowCount }, properties: { pixelSize: DEFAULT_ROW_PX }, fields: 'pixelSize' } },
  ];
  COLUMN_WIDTHS_PX.forEach((px, c) => {
    requests.push({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: c, endIndex: c + 1 }, properties: { pixelSize: px }, fields: 'pixelSize' } });
  });
  grid.heights.forEach((px, r) => {
    requests.push({ updateDimensionProperties: { range: { sheetId, dimension: 'ROWS', startIndex: r, endIndex: r + 1 }, properties: { pixelSize: px }, fields: 'pixelSize' } });
  });
  return requests;
}

// ---------- Sync ----------

async function syncTrainingSheet() {
  const db = admin.firestore();
  const [scheduleSnap, employeesSnap] = await Promise.all([
    db.collection('settings').doc('trainingSchedule').get(),
    db.collection('settings').doc('employees').get(),
  ]);
  const sessions = scheduleSnap.exists && Array.isArray(scheduleSnap.data().sessions) ? scheduleSnap.data().sessions : [];
  const employees = employeesSnap.exists && Array.isArray(employeesSnap.data().employees)
    ? employeesSnap.data().employees.map((e) => mergeSources(e))
    : [];

  // Same order and grouping as the download button: by date then start time, one tab per month
  const sorted = sessions.filter((s) => s && typeof s === 'object').sort((a, b) => {
    if ((a.date || '') !== (b.date || '')) return (a.date || '').localeCompare(b.date || '');
    return (a.startTime || a.time || '').localeCompare(b.startTime || b.time || '');
  });
  const byMonth = new Map();
  sorted.forEach((s) => {
    const d = parseTrainingDateOnly(s.date);
    if (!d) return;
    const label = MONTH_LABELS[d.getMonth()];
    if (!byMonth.has(label)) byMonth.set(label, []);
    byMonth.get(label).push(s);
  });
  const wanted = MONTH_LABELS.filter((m) => byMonth.has(m));

  // Make sure each needed month tab exists (in calendar order); drop month tabs with no sessions
  const meta = await sheetsRequest('GET', '?fields=sheets.properties(sheetId,title,index)');
  const existing = new Map((meta.sheets || []).map((s) => [s.properties.title, s.properties]));
  const structure = [];
  wanted.forEach((title, index) => {
    if (existing.has(title)) {
      structure.push({ updateSheetProperties: { properties: { sheetId: existing.get(title).sheetId, index }, fields: 'index' } });
    } else {
      structure.push({ addSheet: { properties: { title, index } } });
    }
  });
  // (Skipped when no month has sessions, since a spreadsheet can't have zero tabs.)
  MONTH_LABELS.filter((m) => wanted.length && !byMonth.has(m) && existing.has(m)).forEach((m) => {
    structure.push({ deleteSheet: { sheetId: existing.get(m).sheetId } });
  });
  // Remove Google's blank starter tab once there is a month tab to replace it
  if (wanted.length && existing.has('Sheet1')) {
    structure.push({ deleteSheet: { sheetId: existing.get('Sheet1').sheetId } });
  }

  let tabIds = new Map([...existing].map(([title, p]) => [title, p.sheetId]));
  if (structure.length) {
    const result = await sheetsRequest('POST', ':batchUpdate', { requests: structure });
    (result.replies || []).forEach((reply) => {
      if (reply.addSheet) tabIds.set(reply.addSheet.properties.title, reply.addSheet.properties.sheetId);
    });
  }

  const requests = [];
  const tabs = {};
  const sessionLinks = {};
  wanted.forEach((title) => {
    const monthSessions = byMonth.get(title);
    const gid = tabIds.get(title);
    const grid = buildMonthGrid(monthSessions.map((s) => buildSection(s, employees)));
    requests.push(...monthTabRequests(gid, grid));
    tabs[title] = gid;
    monthSessions.forEach((s, i) => {
      if (s.id) sessionLinks[s.id] = { gid, row: grid.sectionRows[i] + 1 };
    });
  });
  if (requests.length) await sheetsRequest('POST', ':batchUpdate', { requests });

  // Where each session lives in the Sheet, so the training page's "View Spreadsheet" buttons
  // can open the right tab and row.
  await db.collection('settings').doc('trainingSheet').set({
    spreadsheetId: TRAINING_SHEET_ID,
    tabs,
    sessions: sessionLinks,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  console.log(`[PoolPro] Training sheet synced: ${sorted.length} sessions across ${wanted.length} month tab(s).`);
}

module.exports = { syncTrainingSheet };
