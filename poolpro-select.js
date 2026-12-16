// poolpro-select.js — site-wide dropdown styling and behavior.
// Every single-choice <select> looks like the To Do / Alerts Market and Facility pickers, and opens
// a custom list that fades in and out (0.3s) instead of the browser's own list.
// The real <select> stays in the page and holds the value, so forms, saves and filters keep working:
// choosing an item sets select.value and fires the usual "input" and "change" events.
// To keep a select native, give it the data-native-select attribute.
(function () {
  if (window.__poolproSelectLoaded) return;
  window.__poolproSelectLoaded = true;

  const FADE_MS = 300;
  const CHEVRON = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='7' viewBox='0 0 12 7'%3E%3Cpath d='M1 1l5 5 5-5' fill='none' stroke='%23ffffff' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")";

  const css = `
    /* Closed look (same as the To Do picker button). Page rules aimed at a specific select
       (for example Pass/Fail fills) still win because they are more specific. */
    html body select.pp-select {
      background-color: #595959 !important;
      color: #fff !important;
      border: 0 !important;
      border-bottom: 4px solid #ddd !important;
      border-radius: 0 !important;
      box-shadow: 0 8px 10px rgba(0, 0, 0, 0.2) !important;
      font-family: 'Franklin Gothic Medium', Arial, sans-serif !important;
      font-size: 1rem !important;
      font-weight: 800 !important;
      min-height: 0;
      cursor: pointer;
    }
    html body select.pp-select:not([multiple]):not([size]):not(.operational-closure-select) {
      -webkit-appearance: none !important;
      appearance: none !important;
      background-image: ${CHEVRON} !important;
      background-repeat: no-repeat !important;
      background-position: right 14px center !important;
      background-size: 12px 7px !important;
      padding: 12px 40px 12px 14px !important;
    }
    html body select.pp-select:disabled {
      cursor: not-allowed;
      opacity: 0.75;
    }
    /* Focus ring only when moving around with the keyboard, like the To Do picker buttons */
    html body select.pp-select:focus,
    html body select.pp-select:focus-visible {
      outline: none !important;
    }
    html.pp-keyboard-nav body select.pp-select:focus {
      outline: 2px solid #fff !important;
      outline-offset: 2px;
    }
    /* Filter dropdowns grow to fit their longest choice on wider screens (the bold text no
       longer fits the old fixed 150px); phones keep their own sizing */
    @media (min-width: 769px) {
      html body select.pp-select.training-filter-select {
        width: auto !important;
        min-width: 150px;
      }
    }
    /* Inside tables the same look, a little more compact */
    html body td select.pp-select:not([multiple]):not([size]):not(.operational-closure-select) {
      padding: 7px 34px 7px 10px !important;
      font-size: 14px !important;
      background-position: right 10px center !important;
    }
    html body td select.pp-select {
      border-bottom-width: 3px !important;
      box-shadow: 0 4px 8px rgba(0, 0, 0, 0.2) !important;
    }

    /* Open list (same as the To Do picker list) */
    .pp-select-panel {
      position: fixed;
      z-index: 100000;
      box-sizing: border-box;
      overflow-y: auto;
      overscroll-behavior: contain;
      background: #2d2d2d;
      border: 1px solid #69140e;
      box-shadow: 0 12px 20px rgba(0, 0, 0, 0.45);
      padding: 6px 0;
      font-family: 'Franklin Gothic Medium', Arial, sans-serif;
      font-size: 15px;
      text-align: left;
    }
    .pp-select-panel[hidden] { display: none; }
    .pp-select-panel.pp-select-fade-in { animation: ppSelectFadeIn ${FADE_MS}ms ease both; }
    .pp-select-panel.pp-select-fade-out { animation: ppSelectFadeOut ${FADE_MS}ms ease both; pointer-events: none; }
    @keyframes ppSelectFadeIn { from { opacity: 0; } to { opacity: 1; } }
    @keyframes ppSelectFadeOut { from { opacity: 1; } to { opacity: 0; } }
    .pp-select-group {
      padding: 8px 14px 4px;
      color: #c7c7c7;
      font-size: 0.8rem;
      font-weight: 800;
      text-transform: uppercase;
    }
    .pp-select-option {
      display: block;
      width: 100%;
      box-sizing: border-box;
      padding: 8px 14px;
      border: 0;
      border-left: 3px solid transparent;
      border-radius: 0;
      background: transparent;
      color: #fff;
      font: inherit;
      font-weight: 800;
      text-align: left;
      white-space: normal;
      cursor: pointer;
    }
    .pp-select-group ~ .pp-select-option.in-group { padding-left: 24px; }
    .pp-select-option:hover,
    .pp-select-option.is-active {
      background: rgba(105, 20, 14, 0.45);
    }
    .pp-select-option.is-selected {
      border-left-color: #ff8080;
      background: rgba(105, 20, 14, 0.7);
    }
    .pp-select-option:disabled {
      color: #8a8a8a;
      cursor: default;
      background: transparent;
    }
    .pp-select-empty {
      margin: 0;
      padding: 10px 14px;
      color: #c7c7c7;
    }
  `;

  function injectStyles() {
    if (document.getElementById('poolproSelectStyles')) return;
    const style = document.createElement('style');
    style.id = 'poolproSelectStyles';
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  }

  function isEnhanceable(select) {
    return select instanceof HTMLSelectElement
      && !select.multiple
      && !(select.size > 1)
      && !select.hasAttribute('data-native-select');
  }

  function markSelects(root) {
    if (!root || root.nodeType !== 1) return;
    if (root.tagName === 'SELECT') {
      root.classList.toggle('pp-select', isEnhanceable(root));
      return;
    }
    root.querySelectorAll?.('select').forEach((select) => {
      if (isEnhanceable(select)) select.classList.add('pp-select');
    });
  }

  // ---- The open list ----
  let openSelect = null;
  let panel = null;
  let activeIndex = -1;
  let closeTimer = 0;
  let typeBuffer = '';
  let typeTimer = 0;

  function getPanel() {
    if (panel && panel.isConnected) return panel;
    panel = document.createElement('div');
    panel.className = 'pp-select-panel';
    panel.setAttribute('role', 'listbox');
    panel.hidden = true;
    // Keep focus on the select while clicking in the list
    panel.addEventListener('mousedown', (event) => event.preventDefault());
    panel.addEventListener('click', (event) => {
      const btn = event.target.closest('.pp-select-option');
      if (!btn || btn.disabled || !openSelect) return;
      choose(Number(btn.dataset.index));
    });
    document.body.appendChild(panel);
    return panel;
  }

  function isOptionShown(option) {
    return !option.hidden && option.style.display !== 'none';
  }

  function renderOptions(select) {
    const list = getPanel();
    list.innerHTML = '';
    let lastGroup = null;
    let count = 0;
    Array.from(select.options).forEach((option, index) => {
      if (!isOptionShown(option)) return;
      const group = option.parentElement && option.parentElement.tagName === 'OPTGROUP' ? option.parentElement : null;
      if (group && group !== lastGroup) {
        const heading = document.createElement('div');
        heading.className = 'pp-select-group';
        heading.textContent = group.label || '';
        list.appendChild(heading);
      }
      lastGroup = group;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.tabIndex = -1;
      btn.className = 'pp-select-option' + (group ? ' in-group' : '');
      btn.dataset.index = String(index);
      btn.setAttribute('role', 'option');
      btn.textContent = option.label || option.textContent || ' ';
      btn.disabled = option.disabled || !!(group && group.disabled);
      const selected = index === select.selectedIndex;
      btn.classList.toggle('is-selected', selected);
      btn.setAttribute('aria-selected', selected ? 'true' : 'false');
      list.appendChild(btn);
      count += 1;
    });
    if (!count) {
      const empty = document.createElement('p');
      empty.className = 'pp-select-empty';
      empty.textContent = 'No options';
      list.appendChild(empty);
    }
  }

  // Right under the select (or above it when there is more room there), at least as wide as it
  function position() {
    if (!openSelect || !panel) return;
    if (!openSelect.isConnected || !openSelect.getClientRects().length) {
      close(false);
      return;
    }
    const rect = openSelect.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const gap = 4;
    const margin = 8;
    panel.style.minWidth = `${Math.round(rect.width)}px`;
    panel.style.maxWidth = `${Math.max(160, vw - margin * 2)}px`;
    panel.style.maxHeight = '';
    const below = vh - rect.bottom - gap - margin;
    const above = rect.top - gap - margin;
    const natural = Math.min(panel.scrollHeight, 320);
    const openUp = below < Math.min(natural, 160) && above > below;
    const room = Math.max(100, openUp ? above : below);
    const height = Math.min(natural, room);
    panel.style.maxHeight = `${Math.min(320, room)}px`;
    panel.style.top = `${Math.round(openUp ? rect.top - gap - height : rect.bottom + gap)}px`;
    const width = panel.offsetWidth;
    const left = Math.min(Math.max(margin, rect.left), Math.max(margin, vw - width - margin));
    panel.style.left = `${Math.round(left)}px`;
  }

  function optionButtons() {
    return panel ? Array.from(panel.querySelectorAll('.pp-select-option')) : [];
  }

  function setActive(index, { scroll = true } = {}) {
    const buttons = optionButtons();
    buttons.forEach((b) => b.classList.toggle('is-active', Number(b.dataset.index) === index));
    activeIndex = index;
    const btn = buttons.find((b) => Number(b.dataset.index) === index);
    if (btn && scroll) btn.scrollIntoView({ block: 'nearest' });
  }

  function open(select) {
    if (!select || select.disabled) return;
    if (openSelect && openSelect !== select) close(false);
    clearTimeout(closeTimer);
    openSelect = select;
    const list = getPanel();
    renderOptions(select);
    list.classList.remove('pp-select-fade-out');
    list.hidden = false;
    void list.offsetWidth;
    list.classList.add('pp-select-fade-in');
    select.setAttribute('aria-expanded', 'true');
    position();
    setActive(select.selectedIndex);
    // The page's own "Close the menu" handlers treat the select as clicked
    if (typeof window.poolProCloseDropdownMenus === 'function' && !select.closest('.menu-container')) {
      window.poolProCloseDropdownMenus();
    }
  }

  function close(animate = true) {
    if (!panel || !openSelect) return;
    const list = panel;
    openSelect.setAttribute('aria-expanded', 'false');
    openSelect = null;
    activeIndex = -1;
    clearTimeout(closeTimer);
    list.classList.remove('pp-select-fade-in');
    if (!animate) {
      list.hidden = true;
      list.classList.remove('pp-select-fade-out');
      return;
    }
    list.classList.add('pp-select-fade-out');
    closeTimer = setTimeout(() => {
      list.hidden = true;
      list.classList.remove('pp-select-fade-out');
    }, FADE_MS);
  }

  function choose(index) {
    const select = openSelect;
    if (!select) return;
    const option = select.options[index];
    close();
    select.focus({ preventScroll: true });
    if (!option || option.disabled || index === select.selectedIndex) return;
    select.selectedIndex = index;
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function moveActive(step) {
    const indexes = optionButtons().filter((b) => !b.disabled).map((b) => Number(b.dataset.index));
    if (!indexes.length) return;
    let pos = indexes.indexOf(activeIndex);
    if (pos === -1) pos = step > 0 ? -1 : indexes.length;
    pos = Math.min(indexes.length - 1, Math.max(0, pos + step));
    setActive(indexes[pos]);
  }

  function typeAhead(char) {
    clearTimeout(typeTimer);
    typeBuffer += char.toLowerCase();
    typeTimer = setTimeout(() => { typeBuffer = ''; }, 700);
    const match = optionButtons().find((b) => !b.disabled && b.textContent.trim().toLowerCase().startsWith(typeBuffer));
    if (match) setActive(Number(match.dataset.index));
  }

  function enhancedSelectFrom(target) {
    const select = target && target.closest ? target.closest('select.pp-select') : null;
    return select && isEnhanceable(select) ? select : null;
  }

  // Mouse / pen: open our list instead of the browser's
  document.addEventListener('mousedown', (event) => {
    const select = enhancedSelectFrom(event.target);
    if (!select || event.button !== 0) return;
    event.preventDefault();
    if (select.disabled) return;
    select.focus({ preventScroll: true });
    if (openSelect === select) close();
    else open(select);
  }, true);

  // Touch: a tap opens our list (scrolling that starts on a select still scrolls the page)
  let touchStart = null;
  document.addEventListener('touchstart', (event) => {
    const select = enhancedSelectFrom(event.target);
    touchStart = select && event.touches.length === 1
      ? { select, x: event.touches[0].clientX, y: event.touches[0].clientY }
      : null;
  }, { capture: true, passive: true });
  document.addEventListener('touchmove', (event) => {
    if (!touchStart || !event.touches.length) return;
    const t = event.touches[0];
    if (Math.abs(t.clientX - touchStart.x) > 10 || Math.abs(t.clientY - touchStart.y) > 10) touchStart = null;
  }, { capture: true, passive: true });
  document.addEventListener('touchend', (event) => {
    const start = touchStart;
    touchStart = null;
    const select = enhancedSelectFrom(event.target);
    if (!start || select !== start.select) return;
    event.preventDefault(); // stops the phone's own picker
    if (select.disabled) return;
    if (openSelect === select) close();
    else open(select);
  }, { capture: true, passive: false });

  // Keyboard: Enter / Space / arrows open the list; arrows, Home/End and typing move through it
  document.addEventListener('keydown', (event) => {
    const select = enhancedSelectFrom(event.target);
    if (!select) return;
    const isOpen = openSelect === select;
    const key = event.key;
    if (!isOpen) {
      if (key === 'Enter' || key === ' ' || key === 'ArrowDown' || key === 'ArrowUp' || key === 'F4') {
        event.preventDefault();
        open(select);
      }
      return; // other keys (letters) keep the browser's quick select on the closed dropdown
    }
    if (key === 'Escape') { event.preventDefault(); close(); return; }
    if (key === 'Tab') { close(); return; }
    if (key === 'ArrowDown') { event.preventDefault(); moveActive(1); return; }
    if (key === 'ArrowUp') { event.preventDefault(); moveActive(-1); return; }
    if (key === 'Home') { event.preventDefault(); moveActive(-Infinity); return; }
    if (key === 'End') { event.preventDefault(); moveActive(Infinity); return; }
    if (key === 'Enter' || key === ' ') {
      event.preventDefault();
      if (activeIndex >= 0) choose(activeIndex);
      else close();
      return;
    }
    if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      typeAhead(key);
    }
  }, true);

  // Clicking anywhere else closes the list
  document.addEventListener('mousedown', (event) => {
    if (!openSelect) return;
    if (panel && panel.contains(event.target)) return;
    if (enhancedSelectFrom(event.target) === openSelect) return;
    close();
  });
  document.addEventListener('touchstart', (event) => {
    if (!openSelect) return;
    if (panel && panel.contains(event.target)) return;
    if (enhancedSelectFrom(event.target) === openSelect) return;
    close();
  }, { passive: true });

  // The list follows its select when the page or a container scrolls
  window.addEventListener('scroll', (event) => {
    if (!openSelect) return;
    if (panel && event.target instanceof Node && panel.contains(event.target)) return;
    position();
  }, { capture: true, passive: true });
  window.addEventListener('resize', () => position(), { passive: true });

  // Keyboard vs pointer, for the focus ring
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Tab' || event.key.startsWith('Arrow')) document.documentElement.classList.add('pp-keyboard-nav');
  }, true);
  ['mousedown', 'touchstart'].forEach((type) => document.addEventListener(type, () => {
    document.documentElement.classList.remove('pp-keyboard-nav');
  }, { capture: true, passive: true }));

  function start() {
    injectStyles();
    markSelects(document.body);
    new MutationObserver((mutations) => {
      mutations.forEach((m) => {
        m.addedNodes.forEach(markSelects);
        if (m.type === 'attributes' && m.target.tagName === 'SELECT') markSelects(m.target);
      });
      // A select that disappears while open closes its list
      if (openSelect && !openSelect.isConnected) close(false);
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['multiple', 'size', 'data-native-select'] });
  }

  injectStyles();
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start);

  window.poolproCloseSelectList = () => close(false);
})();
