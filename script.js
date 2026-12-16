// script.js — Main ChemLog application logic
// Loaded as type="module" from chem/chem.html and training/training.html

import {
  db,
  auth,
  collection,
  doc,
  addDoc,
  setDoc,
  getDoc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  limit,
  Timestamp,
  serverTimestamp,
  writeBatch,
  deleteDoc,
  listenPools,
  signInWithEmailAndPassword,
  signOut,
  deleteUser,
  onAuthStateChanged,
  EmailAuthProvider,
  reauthenticateWithCredential
} from './firebase.js';
import { requireUserAgreement } from './agreement.js';
// `where` is not re-exported by firebase.js; this is the same SDK module (same URL), so it shares the db instance.
import { where, runTransaction } from 'https://www.gstatic.com/firebasejs/9.23.0/firebase-firestore.js';
import { getApp } from 'https://www.gstatic.com/firebasejs/9.23.0/firebase-app.js';
import { sendEmailVerification, sendPasswordResetEmail, verifyBeforeUpdateEmail } from 'https://www.gstatic.com/firebasejs/9.23.0/firebase-auth.js';
import { getStorage, ref as storageRef, uploadBytes, getDownloadURL, deleteObject } from 'https://www.gstatic.com/firebasejs/9.23.0/firebase-storage.js';

// ============================================================
// PAGE-LOADED FADE-IN
// ============================================================

let formSubmissions = [];           // ✅ fixes ReferenceError at line 792
let filteredSubmissions = [];
let allSubmissions = [];
let filteredData = [];
let paginatedData = [];
let allDutyReports = [];
let allManagerialReports = [];
let allDesPreInspections = [];
let allInventoryReports = [];
let currentPage = 1;
const itemsPerPage = 20;
let isLoggedIn = false;
let sanitationSettings = {};        // ✅ fixes ReferenceError at line 695
let currentView = 'form';
let dashboardRows = [];
let trainingSchedule = {
  sessions: []
};
let securitySettings = {
  sessionTimeout: '360',
  requirePasswordConfirm: true,
};
let alertsRemindersData = {
  active: [],
  history: [],
};
let alertsReminderEditing = {
  id: '',
  source: '',
};
let alertsRemindersLoaded = false;
let alertsReminderPopupChecked = false;
let alertReminderCompletionCache = new Map();
let securityIdleTimer = null;
// Role/permission data has been loaded at least once (gates the access-mode check below)
let rolesPermissionsLoaded = false;
// Whether this page was opened with an active session (decides reload vs. resume after re-login)
let pageLoadedWithSession = null;
let sessionExpiryWatchStarted = false;
let securityEventsBound = false;
let agreementGatePromise = null;
let accountDeletionInProgress = false;
let sanitationEditing = false;
let sanitationMarketFilter = 'all';
let sanitationFacilityFilter = 'all';
const FEEDBACK_RESPONSES_ENABLED = true;
const SESSION_WINDOW_MS = 6 * 60 * 60 * 1000;
const LIFEGUARD_SESSION_KEY = 'poolproLifeguardSession';
const LIFEGUARD_SESSION_EXPIRED_KEY = 'poolproLifeguardSessionExpired';
const LIFEGUARD_SESSION_VERIFICATION_VERSION = 2;
const SUPERVISOR_SESSION_VERIFICATION_VERSION = 1;
const CHEM_AUTO_CONTROLLER_STORAGE = 'firestoreChemControllerPhoto';
const CHEM_LOG_PHOTO_STORAGE = 'firestoreChemLogPhoto';
const CHEM_CONTROLLER_CHUNK_SIZE = 350000;
const CHEM_CONTROLLER_IMAGE_MAX_SIDE = 1280;
const CHEM_CONTROLLER_IMAGE_QUALITY = 0.72;
const CHEM_CONTROLLER_COMPRESS_THRESHOLD_BYTES = 1.5 * 1024 * 1024;
const CHEM_AUTO_CONTROLLER_REUSE_WINDOW_MS = 30 * 60 * 1000;
window.trainingSchedule = trainingSchedule;

const PAGE_LOADING_MIN_MS = 220;
const PAGE_LOADING_DELAY_MS = 320;
let pageLoadingStartedAt = Date.now();
let pageLoadingTimer = null;

function updatePoolProViewportMetrics() {
  const root = document.documentElement;
  const visualViewport = window.visualViewport;
  const viewportHeight = Math.max(320, Math.round(visualViewport?.height || window.innerHeight || root.clientHeight || 0));
  const viewportWidth = Math.max(280, Math.round(visualViewport?.width || window.innerWidth || root.clientWidth || 0));
  const keyboardInset = visualViewport
    ? Math.max(0, Math.round((window.innerHeight || viewportHeight) - visualViewport.height - visualViewport.offsetTop))
    : 0;
  root.style.setProperty('--poolpro-visual-vh', `${viewportHeight}px`);
  root.style.setProperty('--poolpro-visual-vw', `${viewportWidth}px`);
  root.style.setProperty('--poolpro-keyboard-inset', `${keyboardInset}px`);

  const openMenu = getOpenDropdownMenu?.();
  if (openMenu) updateDropdownMenuBounds(openMenu);
}

updatePoolProViewportMetrics();
window.addEventListener('resize', updatePoolProViewportMetrics, { passive: true });
window.addEventListener('orientationchange', updatePoolProViewportMetrics, { passive: true });
window.visualViewport?.addEventListener('resize', updatePoolProViewportMetrics, { passive: true });
window.visualViewport?.addEventListener('scroll', updatePoolProViewportMetrics, { passive: true });

function ensurePageLoadingOverlay() {
  if (!document.body || document.getElementById('poolproPageLoadingOverlay')) return null;
  const overlay = document.createElement('div');
  overlay.id = 'poolproPageLoadingOverlay';
  overlay.className = 'poolpro-loading-overlay';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML = '<div class="poolpro-loading-spinner" role="status" aria-label="Loading"></div>';
  document.body.appendChild(overlay);
  return overlay;
}

function markPageLoaded() {
  document.body.classList.add('page-loaded');
}

function hidePageLoadingOverlay() {
  if (pageLoadingTimer) {
    clearTimeout(pageLoadingTimer);
    pageLoadingTimer = null;
  }
  const overlay = document.getElementById('poolproPageLoadingOverlay');
  if (!overlay) return;
  const waitMs = Math.max(0, PAGE_LOADING_MIN_MS - (Date.now() - pageLoadingStartedAt));
  setTimeout(() => overlay.classList.add('hidden'), waitMs);
}

function showFormLoading(message = 'Saving…') {
  let overlay = document.getElementById('poolproSubmitOverlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'poolproSubmitOverlay';
    overlay.className = 'poolpro-submit-overlay';
    overlay.setAttribute('aria-live', 'polite');
    overlay.innerHTML = '<div class="poolpro-loading-spinner" role="status"></div><span class="poolpro-submit-overlay-label"></span>';
    document.body.appendChild(overlay);
  }
  overlay.querySelector('.poolpro-submit-overlay-label').textContent = message;
  requestAnimationFrame(() => overlay.classList.add('visible'));
}

function hideFormLoading() {
  const overlay = document.getElementById('poolproSubmitOverlay');
  if (overlay) overlay.classList.remove('visible');
}

function showPageLoadingOverlay() {
  pageLoadingStartedAt = Date.now();
  if (pageLoadingTimer) clearTimeout(pageLoadingTimer);
  pageLoadingTimer = setTimeout(() => {
    const overlay = ensurePageLoadingOverlay();
    overlay?.classList.remove('hidden');
  }, PAGE_LOADING_DELAY_MS);
}

function navigateWithPoolProFade(target, delay = 300) {
  if (!target) return;
  closeDropdownMenus();
  document.body.classList.add('page-exiting');
  showPageLoadingOverlay();
  setTimeout(() => {
    window.location.href = target;
  }, delay);
}

function openPoolProModal(modal, display = 'flex') {
  if (!modal) return;
  updatePoolProViewportMetrics();
  modal.style.display = display;
  modal.classList.remove('poolpro-modal-closing');
  requestAnimationFrame(() => modal.classList.add('visible'));
}

function closePoolProModal(modal, delay = 320) {
  if (!modal) return;
  modal.classList.add('poolpro-modal-closing');
  modal.classList.remove('visible');
  setTimeout(() => {
    if (!modal.classList.contains('visible')) {
      modal.style.display = 'none';
      modal.classList.remove('poolpro-modal-closing');
    }
  }, delay);
}

ensurePageLoadingOverlay();
markPageLoaded();
window.addEventListener('DOMContentLoaded', markPageLoaded);
window.addEventListener('load', () => {
  markPageLoaded();
  hidePageLoadingOverlay();
});
if (document.readyState === 'complete') hidePageLoadingOverlay();

// PoolPro now uses dark styling by default across the app.
localStorage.setItem('chemlogDarkMode', 'true');
document.body.classList.add('dark-mode');

// ============================================================
// MENU / DROPDOWN
// ============================================================

function ensureMenuContentOverlay() {
  if (!document.body) return null;
  let overlay = document.getElementById('poolproMenuContentOverlay');
  if (overlay) return overlay;
  overlay = document.createElement('div');
  overlay.id = 'poolproMenuContentOverlay';
  overlay.className = 'menu-content-overlay';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.addEventListener('click', closeDropdownMenus);
  document.body.appendChild(overlay);
  return overlay;
}

function getOpenDropdownMenu() {
  return document.querySelector('.dropdown-menu.show');
}

function getMenuOverlayHeader(anchor) {
  return anchor?.closest?.('.floating-header.visible, .floating-header, .header, .app-header, header') ||
    getOpenDropdownMenu()?.closest('.floating-header.visible, .floating-header, .header, .app-header, header') ||
    document.querySelector('.floating-header.visible') ||
    document.querySelector('.header, .app-header, header');
}

function getMenuOverlayFooter() {
  return document.querySelector('.footer, footer');
}

function updateMenuContentOverlayBounds(anchor) {
  const overlay = ensureMenuContentOverlay();
  if (!overlay) return;
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
  const header = getMenuOverlayHeader(anchor);
  const footer = getMenuOverlayFooter();
  let top = 0;
  let bottom = 0;

  if (header) {
    const rect = header.getBoundingClientRect();
    if (rect.bottom > 0 && rect.top < viewportHeight) {
      top = Math.max(0, Math.min(viewportHeight, rect.bottom));
    }
  }

  if (footer) {
    const rect = footer.getBoundingClientRect();
    if (rect.top < viewportHeight && rect.bottom > 0) {
      bottom = Math.max(0, viewportHeight - Math.max(0, rect.top));
    }
  }

  if (top + bottom > viewportHeight) bottom = Math.max(0, viewportHeight - top);
  overlay.style.setProperty('--menu-overlay-top', `${Math.round(top)}px`);
  overlay.style.setProperty('--menu-overlay-bottom', `${Math.round(bottom)}px`);
}

function showMenuContentOverlay(anchor) {
  const overlay = ensureMenuContentOverlay();
  if (!overlay) return;
  updateMenuContentOverlayBounds(anchor);
  overlay.setAttribute('aria-hidden', 'false');
  overlay.classList.add('visible');
}

function hideMenuContentOverlay() {
  const overlay = document.getElementById('poolproMenuContentOverlay');
  if (!overlay) return;
  overlay.classList.remove('visible');
  overlay.setAttribute('aria-hidden', 'true');
}

function syncMenuContentOverlay(anchor) {
  if (getOpenDropdownMenu()) showMenuContentOverlay(anchor || getOpenDropdownMenu());
  else hideMenuContentOverlay();
}

function closeDropdownMenus() {
  document.querySelectorAll('.dropdown-menu.show').forEach(m => m.classList.remove('show'));
  document.querySelectorAll('.menu-btn.open').forEach(btn => btn.classList.remove('open'));
  hideMenuContentOverlay();
}

function updateDropdownMenuBounds(menu) {
  if (!menu) return;
  const visualViewport = window.visualViewport;
  const viewportHeight = Math.max(320, visualViewport?.height || window.innerHeight || document.documentElement.clientHeight || 0);
  const menuRect = menu.getBoundingClientRect();
  // The menu sits in front of the footer, so it may extend down to the bottom of the viewport.
  const lowerLimit = viewportHeight - 12;
  const availableBelow = Math.floor(lowerLimit - menuRect.top);
  const maxHeight = Math.max(180, Math.min(720, availableBelow, viewportHeight - 24));
  menu.style.setProperty('--poolpro-dropdown-max-height', `${maxHeight}px`);
}

// Shadows at the top/bottom of the menu show when there is more to scroll to
function updateDropdownScrollShadows(menu) {
  if (!menu) return;
  const canScroll = menu.scrollHeight > menu.clientHeight + 2;
  menu.classList.toggle('can-scroll-up', canScroll && menu.scrollTop > 2);
  menu.classList.toggle('can-scroll-down', canScroll && menu.scrollTop + menu.clientHeight < menu.scrollHeight - 2);
}

function bindDropdownScrollShadows(menu) {
  if (!menu || menu.dataset.scrollShadowBound === 'true') return;
  menu.dataset.scrollShadowBound = 'true';
  const refresh = () => updateDropdownScrollShadows(menu);
  menu.addEventListener('scroll', refresh, { passive: true });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(refresh).observe(menu);
  // Opening/closing and folding sections change what fits
  new MutationObserver(() => requestAnimationFrame(refresh)).observe(menu, { attributes: true, attributeFilter: ['class', 'style'], childList: true });
  refresh();
}

function bindAllDropdownScrollShadows() {
  document.querySelectorAll('.dropdown-menu').forEach(bindDropdownScrollShadows);
}
bindAllDropdownScrollShadows();
document.addEventListener('DOMContentLoaded', bindAllDropdownScrollShadows);
window.addEventListener('resize', () => document.querySelectorAll('.dropdown-menu').forEach(updateDropdownScrollShadows), { passive: true });

window.toggleMenu = function (btn) {
  const container = btn.closest('.menu-container');
  if (!container) return;
  const menu = container.querySelector('.dropdown-menu');
  if (!menu) return;
  const isOpen = menu.classList.contains('show');
  // Close all open menus first
  document.querySelectorAll('.dropdown-menu.show').forEach(m => m.classList.remove('show'));
  document.querySelectorAll('.menu-btn.open').forEach(button => button.classList.remove('open'));
  if (!isOpen) {
    menu.classList.add('show');
    requestAnimationFrame(() => updateDropdownMenuBounds(menu));
  }
  btn.classList.toggle('open', !isOpen);
  syncMenuContentOverlay(!isOpen ? btn : null);
};

// Close dropdown when clicking outside any menu container
document.addEventListener('click', (e) => {
  if (!e.target.closest('.menu-container')) {
    closeDropdownMenus();
  }
});

window.addEventListener('resize', () => {
  const openMenu = getOpenDropdownMenu();
  if (openMenu) {
    updateMenuContentOverlayBounds(openMenu);
    updateDropdownMenuBounds(openMenu);
  }
}, { passive: true });

window.addEventListener('scroll', () => {
  if (getOpenDropdownMenu()) updateMenuContentOverlayBounds(getOpenDropdownMenu());
}, { passive: true });

window.poolProCloseDropdownMenus = closeDropdownMenus;
window.poolProShowMenuContentOverlay = showMenuContentOverlay;
window.poolProHideMenuContentOverlay = hideMenuContentOverlay;
window.poolProSyncMenuContentOverlay = syncMenuContentOverlay;

// Open inline/chunked resources as blob URLs (direct data: links are blocked in modern browsers)
document.addEventListener('click', async (e) => {
  const link = e.target.closest('.resource-doc-link');
  if (!link) return;
  e.preventDefault();
  const key = link.dataset.resourceKey;
  const resource = resourcesData.find((item) => item.id === key);
  const resourceUrl = resource?.fileUrl || resourceDataUrlMap.get(key) || '';
  if (!resourceUrl) return;
  try {
    const dataUrl = resource?.storageType === FIRESTORE_RESOURCE_STORAGE
      || resourceUrl.startsWith(`${FIRESTORE_RESOURCE_STORAGE}:`)
      ? await getFirestoreResourceDataUrl(key)
      : resourceUrl;
    if (isResourceESignPdf(resource)) {
      await openResourceESignModal(resource, dataUrl, {
        openedFromSettings: !!link.closest('#resourceTableSection, #resourceSettings'),
      });
      return;
    }
    openResourceDataUrl(dataUrl);
  } catch (err) {
    console.error('[PoolPro] Could not open resource file:', err);
    alert('Unable to open this resource right now.');
  }
});

function closeDashboardValuePopover() {
  document.getElementById('dashboardValuePopover')?.remove();
  document.querySelectorAll('.dash-value-cell[data-popover-open="true"]').forEach((cell) => {
    delete cell.dataset.popoverOpen;
  });
}

function openDashboardValuePopover(trigger) {
  const cell = trigger.closest('.dash-value-cell');
  const source = cell?.querySelector('.dash-value-popover');
  if (!cell || !source) return;
  if (cell.dataset.popoverOpen === 'true') {
    closeDashboardValuePopover();
    return;
  }
  closeDashboardValuePopover();
  cell.dataset.popoverOpen = 'true';

  const floating = document.createElement('div');
  floating.id = 'dashboardValuePopover';
  floating.className = 'dash-value-popover dash-value-popover-floating';
  floating.innerHTML = source.innerHTML;
  document.body.appendChild(floating);

  const rect = trigger.getBoundingClientRect();
  const gap = 8;
  const width = floating.offsetWidth;
  const height = floating.offsetHeight;
  let left = rect.left;
  let top = rect.bottom + gap;
  left = Math.max(gap, Math.min(left, window.innerWidth - width - gap));
  if (top + height > window.innerHeight - gap) {
    top = rect.top - height - gap;
  }
  top = Math.max(gap, Math.min(top, window.innerHeight - height - gap));
  floating.style.left = `${left}px`;
  floating.style.top = `${top}px`;
}

document.addEventListener('click', (e) => {
  const trigger = e.target.closest('.dash-value-trigger');
  if (!trigger) {
    if (!e.target.closest('#dashboardValuePopover')) closeDashboardValuePopover();
    return;
  }
  e.preventDefault();
  openDashboardValuePopover(trigger);
});

window.addEventListener('scroll', closeDashboardValuePopover, true);
window.addEventListener('resize', closeDashboardValuePopover);

function getPagePrefix() {
  const parts = window.location.pathname.split('/').filter(Boolean);
  parts.pop();
  const subDirs = ['chem', 'Chem', 'training', 'Training', 'editor', 'Editor', 'main', 'Main', 'duties', 'Duties', 'des-logbooks', 'DES-Logbooks', 'managerial', 'Managerial', 'employees', 'Employees', 'testing', 'Testing', 'resources', 'Resources', 'operational', 'Operational', 'des', 'DES', 'inventory', 'Inventory', 'todo', 'Todo', 'ToDo', 'settings', 'Settings', 'alerts', 'Alerts', 'planning', 'Planning'];
  const last = parts[parts.length - 1] || '';
  return subDirs.includes(last) ? '../' : '';
}

function injectOperationalStatusMenuLinks() {
  const prefix = getPagePrefix();
  const isOperationalPage = /\/operational\/operational\.html$/i.test(window.location.pathname);

  document.querySelectorAll('.dropdown-menu').forEach((menu) => {
    if (menu.querySelector('[data-nav="operational-status"]')) return;
    const anchorLink = menu.querySelector('[data-nav="duties"]');
    if (!anchorLink) return;

    const link = document.createElement('a');
    link.href = isOperationalPage ? 'operational.html' : `${prefix}operational/operational.html`;
    link.className = `dropdown-item${isOperationalPage ? ' active-page' : ''}`;
    link.dataset.nav = 'operational-status';
    link.textContent = 'Facility Maintenance Log';
    anchorLink.insertAdjacentElement('afterend', link);
  });
}

function injectManagerialReportMenuLinks() {
  document.querySelectorAll('[data-nav="managerial-report"]').forEach((link) => link.remove());
}

function injectDesLogbooksMenuLinks() {
  const prefix = getPagePrefix();
  const isDesLogbooksPage = /\/des-logbooks\/des-logbooks\.html$/i.test(window.location.pathname);

  document.querySelectorAll('.dropdown-menu').forEach((menu) => {
    if (menu.querySelector('[data-nav="des-logbooks"]')) return;
    const anchorLink = menu.querySelector('[data-nav="duties"]') || menu.querySelector('[data-nav="training-signup"]') || menu.querySelector('[data-nav="chem"]');
    if (!anchorLink) return;

    const link = document.createElement('a');
    link.href = isDesLogbooksPage ? 'des-logbooks.html' : `${prefix}des-logbooks/des-logbooks.html`;
    link.className = `dropdown-item attendant-supervisor-only${isDesLogbooksPage ? ' active-page' : ''}`;
    link.dataset.nav = 'des-logbooks';
    link.textContent = 'DES Logbook Report';
    anchorLink.insertAdjacentElement('afterend', link);
  });
}

function injectResourcesMenuLinks() {
  const prefix = getPagePrefix();
  const isResourcesPage = /\/resources\/resources\.html$/i.test(window.location.pathname);

  document.querySelectorAll('.dropdown-menu').forEach((menu) => {
    if (menu.querySelector('[data-nav="resources"]')) return;
    const anchorLink = menu.querySelector('[data-nav="operational-status"]') || menu.querySelector('[data-nav="duties"]');
    if (!anchorLink) return;

    const link = document.createElement('a');
    link.href = isResourcesPage ? 'resources.html' : `${prefix}resources/resources.html`;
    link.className = `dropdown-item${isResourcesPage ? ' active-page' : ''}`;
    link.dataset.nav = 'resources';
    link.textContent = 'Resources';
    anchorLink.insertAdjacentElement('afterend', link);
  });
}

function injectInventoryMenuLinks() {
  const prefix = getPagePrefix();
  const isInventoryPage = /\/inventory\/inventory\.html$/i.test(window.location.pathname);

  document.querySelectorAll('.dropdown-menu').forEach((menu) => {
    if (menu.querySelector('[data-nav="inventory"]')) return;
    const anchorLink = menu.querySelector('[data-nav="resources"]') || menu.querySelector('[data-nav="operational-status"]') || menu.querySelector('[data-nav="duties"]');
    if (!anchorLink) return;

    const link = document.createElement('a');
    link.href = isInventoryPage ? 'inventory.html' : `${prefix}inventory/inventory.html`;
    link.className = `dropdown-item${isInventoryPage ? ' active-page' : ''}`;
    link.dataset.nav = 'inventory';
    link.textContent = 'Inventory';
    anchorLink.insertAdjacentElement('afterend', link);
  });
}

function isSettingsPage() {
  return /\/settings\/settings\.html$/i.test(window.location.pathname);
}

function isAlertsRemindersPage() {
  return /\/alerts\/alerts\.html$/i.test(window.location.pathname);
}

// "Alerts and Reminders" (supervisor-only page), placed after To Do Lists in Supervisor Tools
function injectAlertsRemindersMenuLinks() {
  const prefix = getPagePrefix();
  const onPage = isAlertsRemindersPage();
  document.querySelectorAll('.dropdown-menu').forEach((menu) => {
    if (menu.querySelector('[data-nav="alerts-reminders"]')) return;
    const anchor = menu.querySelector('.supervisor-only[data-nav="settings"]');
    const link = document.createElement('a');
    link.href = onPage ? 'alerts.html' : `${prefix}alerts/alerts.html`;
    link.className = `dropdown-item supervisor-only${onPage ? ' active-page' : ''}`;
    link.dataset.nav = 'alerts-reminders';
    link.textContent = 'Alerts and Reminders';
    if (anchor) anchor.insertAdjacentElement('beforebegin', link);
    else menu.appendChild(link);
  });
}

// "Planning Journal" (Admin Tools, shown only to the admin account)
function isPlanningJournalPage() {
  return /\/planning\/planning\.html$/i.test(window.location.pathname);
}

function injectPlanningJournalMenuLinks() {
  const prefix = getPagePrefix();
  const onPage = isPlanningJournalPage();
  document.querySelectorAll('.dropdown-menu').forEach((menu) => {
    if (menu.querySelector('[data-nav="planning-journal"]')) return;
    const anchor = menu.querySelector('.supervisor-only[data-nav="settings"]') || menu.querySelector('.logout');
    const link = document.createElement('a');
    link.href = onPage ? 'planning.html' : `${prefix}planning/planning.html`;
    link.className = `dropdown-item admin-only${onPage ? ' active-page' : ''}`;
    link.dataset.nav = 'planning-journal';
    link.textContent = 'Planning Journal';
    link.style.display = 'none';
    if (anchor) anchor.insertAdjacentElement('beforebegin', link);
    else menu.appendChild(link);
  });
}

function injectTodoMenuLinks() {
  const prefix = getPagePrefix();
  const isTodoPage = /\/todo\/todo\.html$/i.test(window.location.pathname);

  document.querySelectorAll('.dropdown-menu').forEach((menu) => {
    if (menu.querySelector('[data-nav="todo-list"]')) return;
    const anchorLink = menu.querySelector('[data-nav="inventory"]') ||
      menu.querySelector('[data-nav="operational-status"]') ||
      menu.querySelector('[data-nav="duties"]');
    if (!anchorLink) return;

    const link = document.createElement('a');
    link.href = isTodoPage ? 'todo.html' : `${prefix}todo/todo.html`;
    link.className = `dropdown-item${isTodoPage ? ' active-page' : ''}`;
    link.dataset.nav = 'todo-list';
    link.textContent = 'To Do Lists';
    anchorLink.insertAdjacentElement('afterend', link);
  });
}

function injectDesPreInspectionMenuLinks() {
  const prefix = getPagePrefix();
  const isDesPage = /\/des\/des\.html$/i.test(window.location.pathname);

  document.querySelectorAll('.dropdown-menu').forEach((menu) => {
    if (menu.querySelector('[data-nav="des-pre-inspection"]')) return;
    const anchorLink = menu.querySelector('[data-nav="resources"]') || menu.querySelector('[data-nav="operational-status"]') || menu.querySelector('[data-nav="duties"]');
    if (!anchorLink) return;

    const link = document.createElement('a');
    link.href = isDesPage ? 'des.html' : `${prefix}des/des.html`;
    link.className = `dropdown-item${isDesPage ? ' active-page' : ''}`;
    link.dataset.nav = 'des-pre-inspection';
    link.textContent = 'DES Pre-Inspection';
    anchorLink.insertAdjacentElement('afterend', link);
  });
}

function injectLifeguardSettingsMenuLinks() {
  document.querySelectorAll('.dropdown-menu').forEach((menu) => {
    if (menu.querySelector('[data-nav="lifeguard-settings"]')) return;

    const link = document.createElement('a');
    link.href = '#';
    link.className = 'dropdown-item lifeguard-only';
    link.dataset.nav = 'lifeguard-settings';
    link.textContent = 'Settings';
    link.addEventListener('click', (event) => {
      event.preventDefault();
      window.openSettings();
    });

    const logoutLink = menu.querySelector('[data-nav="logout"]');
    const supervisorStart = menu.querySelector('.supervisor-only');
    const anchor = logoutLink || supervisorStart;
    if (anchor) anchor.insertAdjacentElement('beforebegin', link);
    else menu.appendChild(link);
  });
}

function normalizeSharedHeaderCopy() {
  document.querySelectorAll('.header-title-block p, .header-left > div:first-child > p').forEach((subtitle) => {
    if (!subtitle || subtitle.dataset.headerCopyReady === 'true') return;
    subtitle.textContent = '';
    subtitle.dataset.headerCopyReady = 'true';
  });
}

function createFloatingHeader(sourceHeader) {
  if (!sourceHeader || sourceHeader.dataset.floatingReady === 'true') return;
  const menuContainer = sourceHeader.querySelector('.menu-container');
  const logo = sourceHeader.querySelector('#logo, img[alt*="logo" i]');
  if (!menuContainer || !logo) return;

  const floating = document.createElement(sourceHeader.tagName.toLowerCase());
  floating.className = `${sourceHeader.className} floating-header`;

  const content = document.createElement('div');
  content.className = 'header-content';
  const left = document.createElement('div');
  left.className = sourceHeader.matches('.app-header')
    ? 'training-header-left header-left--compact'
    : 'header-left header-left--compact';

  const menuClone = menuContainer.cloneNode(true);
  const logoClone = logo.cloneNode(true);
  menuClone.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'));
  logoClone.removeAttribute('id');

  left.appendChild(menuClone);
  left.appendChild(logoClone);
  content.appendChild(left);
  floating.appendChild(content);
  document.body.appendChild(floating);

  // Cross-fade tied to scrolling: over the last stretch of the full header (as tall as the compact
  // header), the compact header fades in on top while the full header's contents fade out.
  floating.classList.add('scroll-linked');
  const updateFloatingHeader = () => {
    const rect = sourceHeader.getBoundingClientRect();
    const shown = sourceHeader.offsetParent !== null;
    const compactHeight = floating.offsetHeight || 60;
    const progress = shown ? Math.min(1, Math.max(0, (compactHeight - rect.bottom) / compactHeight)) : 0;
    const visible = progress > 0;
    if (visible && !floating.classList.contains('visible')) {
      closeDropdownMenus();
    }
    floating.classList.toggle('visible', visible);
    floating.classList.toggle('is-interactive', progress >= 0.5);
    floating.style.setProperty('--floating-progress', progress.toFixed(3));
    sourceHeader.style.setProperty('--full-header-fade', (1 - progress).toFixed(3));
    // Lets a page's sticky subheader sit just below the compact header
    document.documentElement.style.setProperty('--floating-header-offset', visible ? `${compactHeight}px` : '0px');
  };
  let floatingFrame = 0;
  const scheduleFloatingUpdate = () => {
    if (floatingFrame) return;
    floatingFrame = requestAnimationFrame(() => {
      floatingFrame = 0;
      updateFloatingHeader();
    });
  };

  window.addEventListener('scroll', scheduleFloatingUpdate, { passive: true });
  window.addEventListener('resize', scheduleFloatingUpdate, { passive: true });
  requestAnimationFrame(updateFloatingHeader);

  sourceHeader.dataset.floatingReady = 'true';
}

function setupFloatingHeaders() {
  document.querySelectorAll('.header, .app-header').forEach(createFloatingHeader);
}

function getResponsiveTableMinWidth(table) {
  if (table.matches('.dashboard-operational-table')) return '760px';
  if (table.matches('.dashboard-cleanliness-table')) return '520px';
  if (table.matches('.dashboard-detail-table')) return '760px';
  if (table.matches('.dashboard-pool-table, .pool-table')) return '1200px';
  if (table.matches('.dashboard-compliance-table')) return '760px';
  if (table.matches('.training-schedule-table')) return '760px';
  if (table.matches('.attendance-table, .test-rubric-table')) return '900px';
  if (table.matches('.resource-signees-table')) return '760px';
  if (table.matches('.roles-members-table')) return '640px';
  if (table.matches('.employee-unverified-table')) return '1260px';
  if (table.matches('.employee-table')) return '1520px';
  if (table.matches('.sanitation-table--settings')) return '420px';
  if (table.matches('.sanitation-table')) return '700px';
  if (table.matches('.resource-table-admin')) return '980px';
  if (table.matches('.resource-table')) return '760px';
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
      markStickyTableControls(existingWrapper);
      return;
    }
    if (table.closest('.rules-table')) return;

    const wrapper = document.createElement('div');
    wrapper.className = 'table-scroll-wrap';
    const shell = document.createElement('div');
    shell.className = 'table-scroll-shell';
    table.parentNode.insertBefore(shell, table);
    shell.appendChild(wrapper);
    wrapper.appendChild(table);
    bindTableScrollShadow(wrapper);
    markStickyTableControls(wrapper);
  });
}

function markStickyTableControls(wrapper) {
  const shell = ensureTableScrollShell(wrapper) || wrapper;
  let previous = shell.previousElementSibling;
  while (previous && previous.matches('script, style')) previous = previous.previousElementSibling;
  if (!previous) return;
  const hasControls = previous.matches('.settings-actions, .employee-actions, .sanitation-controls, .resource-actions') ||
    !!previous.querySelector?.('.editAndSave, .theme-toggle');
  if (hasControls) previous.classList.add('table-sticky-controls');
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
  setTimeout(refresh, 100);
  setTimeout(refresh, 500);
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(refresh).observe(wrapper);
  }
}

function updateHorizontalScrollShadow(wrapper) {
  if (!wrapper) return;
  const shell = wrapper.closest('.dashboard-metrics-scroll-shell') || wrapper.parentElement;
  const hasOverflow = wrapper.scrollWidth > wrapper.clientWidth + 2;
  const hasRight = hasOverflow && (wrapper.scrollLeft + wrapper.clientWidth) < (wrapper.scrollWidth - 2);
  const hasLeft = hasOverflow && wrapper.scrollLeft > 2;
  shell?.classList.toggle('has-overflow-right', hasRight);
  shell?.classList.toggle('has-overflow-left', hasLeft);
  shell?.classList.toggle('has-overflow', hasOverflow);
}

function bindHorizontalScrollShadow(wrapper) {
  if (!wrapper || wrapper.dataset.horizontalShadowBound === 'true') return;
  wrapper.dataset.horizontalShadowBound = 'true';
  const refresh = () => updateHorizontalScrollShadow(wrapper);
  wrapper.addEventListener('scroll', refresh, { passive: true });
  window.addEventListener('resize', refresh, { passive: true });
  requestAnimationFrame(refresh);
  setTimeout(refresh, 100);
  setTimeout(refresh, 500);
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(refresh).observe(wrapper);
  }
}

function observeResponsiveTables() {
  if (!document.body || document.body.dataset.tableObserverReady === 'true') return;
  document.body.dataset.tableObserverReady = 'true';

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

// ============================================================
// SETTINGS MODAL
// ============================================================

function showSharedModalOverlay() {
  const overlay = document.getElementById('settingsOverlay');
  if (!overlay) return;
  overlay.style.display = 'block';
  requestAnimationFrame(() => overlay.classList.add('visible'));
}

function hideSharedModalOverlayIfUnused() {
  const overlay = document.getElementById('settingsOverlay');
  if (!overlay) return;
  const settingsModal = document.getElementById('settingsModal');
  const feedbackModal = document.getElementById('feedbackModal');
  const settingsOpen = !isSettingsPage() && settingsModal?.classList.contains('visible');
  const feedbackOpen = feedbackModal?.classList.contains('visible');
  if (settingsOpen || feedbackOpen) return;
  overlay.classList.remove('visible');
  setTimeout(() => {
    if (!settingsModal?.classList.contains('visible') && !feedbackModal?.classList.contains('visible')) {
      overlay.style.display = 'none';
    }
  }, 320);
}

function resetOrphanedSharedModalOverlay() {
  const overlay = document.getElementById('settingsOverlay');
  if (!overlay) return;
  const settingsModal = document.getElementById('settingsModal');
  const feedbackModal = document.getElementById('feedbackModal');
  const settingsOpen = !isSettingsPage() && settingsModal?.classList.contains('visible');
  const feedbackOpen = feedbackModal?.classList.contains('visible');
  if (settingsOpen || feedbackOpen) return;
  overlay.classList.remove('visible');
  overlay.style.display = 'none';
}

window.addEventListener('load', resetOrphanedSharedModalOverlay);

// Settings lives on one page (settings/settings.html). Every Settings menu link opens it.
window.openSettings = function () {
  if (!isSettingsPage()) {
    closeDropdownMenus();
    window.location.href = `${getPagePrefix()}settings/settings.html`;
    return;
  }
  ensureStandardSettingsSections();
  ensureSettingsModalScrollBody();
  ensureAccountManagementSection();
  ensureDataStorageSettingsSection();
  ensureSiteAppearanceSettingsSection();
  setupSettingsAccordions();
  setupDataExport();
  setupClearData();
  updateSettingsModalForRole();
  // Employees: read account details for the first page of 10 now; other pages read when opened.
  settingsEmployeesActive = true;
  renderEmployeesTable();
  const modal = document.getElementById('settingsModal');
  closeDropdownMenus();
  if (modal) modal.classList.add('visible');
};

function getAgreementDocIdForContext(context) {
  const role = (context?.role || 'user').toString().trim().toLowerCase();
  const email = (context?.email || '').toString().trim().toLowerCase();
  const username = (context?.username || '').toString().trim().toLowerCase();
  const employeeId = (context?.employeeId || email || username || '').toString().trim();
  return email ? `email:${email}` : `${role}:${username || employeeId || 'unknown-user'}`;
}

function setAccountManagementMessage(text, isError = false) {
  const msg = document.getElementById('accountManagementMessage');
  if (!msg) return;
  msg.textContent = text || '';
  msg.classList.toggle('error', !!text && isError);
  msg.classList.toggle('success', !!text && !isError);
}

function ensureAccountManagementSection() {
  const modalContent = document.querySelector('#settingsModal .settings-modal-content');
  if (!modalContent || document.getElementById('accountManagementSection')) return;

  const section = document.createElement('section');
  section.className = 'settings-section settings-group account-management-section';
  section.id = 'accountManagementSection';
  section.innerHTML = `
    <h3>Account Management</h3>
    <p class="account-role-line" id="accountRoleLine" hidden>Your role: <strong id="accountRoleText"></strong></p>
    <p class="section-subtitle" id="accountManagementDescription">
      Change the email address or password for the currently signed-in PoolPro account, or permanently delete it.
    </p>
    <div class="account-action-row">
      <button type="button" class="submit-btn account-action-btn" id="changeAccountEmailBtn">Change Email Address</button>
      <button type="button" class="submit-btn account-action-btn" id="changeAccountPasswordBtn">Change Password</button>
    </div>
    <button type="button" class="submit-btn danger-button" id="deleteCurrentAccountBtn">Delete Account</button>
    <p class="form-message" id="accountManagementMessage"></p>
  `;

  const scrollBody = modalContent.querySelector(':scope > .settings-modal-scroll');
  if (scrollBody) scrollBody.prepend(section);
  else {
    const header = modalContent.querySelector('.modal-header');
    if (header) header.insertAdjacentElement('afterend', section);
    else modalContent.prepend(section);
  }
}

function updateSettingsModalForRole() {
  const modal = document.getElementById('settingsModal');
  if (!modal) return;

  const limitedUser = !isSupervisor() && hasActivePoolProSession();
  modal.classList.toggle('lifeguard-settings-view', limitedUser);
  modal.querySelectorAll('.settings-section').forEach((section) => {
    section.style.display = limitedUser && section.id !== 'accountManagementSection' ? 'none' : '';
  });
  if (limitedUser) {
    document.getElementById('accountManagementSection')?.classList.remove('collapsed');
  }

  updateAccountRoleLine();

  const description = document.getElementById('accountManagementDescription');
  if (description) {
    description.textContent = limitedUser
      ? 'Permanently delete your PoolPro account. This removes your login record and employee profile, then signs you out.'
      : 'Permanently delete the currently signed-in PoolPro account, then sign out.';
  }
}

function updateAccountRoleLine() {
  const line = document.getElementById('accountRoleLine');
  const text = document.getElementById('accountRoleText');
  if (!line || !text) return;
  const roleText = hasActivePoolProSession() || auth.currentUser ? getCurrentUserRoleText() : '';
  text.textContent = roleText;
  line.hidden = !roleText;
}

async function reauthenticateAccountForDeletion(email, password) {
  const normalizedEmail = (email || '').trim().toLowerCase();
  if (!normalizedEmail || !password) throw new Error('Email and password are required.');

  if (auth.currentUser && (auth.currentUser.email || '').trim().toLowerCase() === normalizedEmail) {
    const credential = EmailAuthProvider.credential(auth.currentUser.email, password);
    await reauthenticateWithCredential(auth.currentUser, credential);
    return auth.currentUser;
  }

  const credential = await signInWithEmailAndPassword(auth, normalizedEmail, password);
  return credential.user;
}

async function removeEmployeeRecordForAccount(email) {
  const normalizedEmail = (email || '').trim().toLowerCase();
  if (!normalizedEmail) return;

  await loadEmployees();
  const before = employeesData.length;
  employeesData = employeesData.filter((employee) => normalizeEmployeeRecord(employee).email !== normalizedEmail);
  if (employeesData.length !== before) {
    await saveEmployees();
    renderEmployeesTable();
  }
}

async function findLinkedLifeguardAccountsByEmail(email) {
  const normalizedEmail = (email || '').trim().toLowerCase();
  if (!normalizedEmail) return [];

  // Only the accounts tied to this email, instead of reading every account.
  const accounts = collection(db, 'lifeguardAccounts');
  const snaps = await Promise.all(['authEmail', 'employeeEmail', 'email', 'id']
    .map((field) => getDocs(query(accounts, where(field, '==', normalizedEmail), limit(5)))));
  const matches = [];
  const seen = new Set();
  snaps.forEach((snap) => snap.forEach((docSnap) => {
    if (seen.has(docSnap.id)) return;
    seen.add(docSnap.id);
    matches.push({ username: docSnap.id, data: docSnap.data() || {} });
  }));
  return matches;
}

async function deleteLinkedLifeguardAccessForEmployee(employee) {
  const normalizedEmployee = normalizeEmployeeRecord(employee || {});
  const email = (normalizedEmployee.email || normalizedEmployee.id || '').trim().toLowerCase();
  if (!email) return { authDeleteError: null, linkedAccounts: [] };

  const linkedAccounts = await findLinkedLifeguardAccountsByEmail(email);

  const authTarget = linkedAccounts.find((account) => account.username) || linkedAccounts[0];
  let authDeleteError = null;
  try {
    await deleteFirebaseAuthCredentialForAccount({
      email,
      username: authTarget?.username || '',
      role: 'lifeguard',
      preferRemoteDelete: true,
    });
  } catch (err) {
    authDeleteError = err;
    console.warn('[PoolPro] Firebase Auth credential could not be deleted; removing PoolPro login records anyway.', err);
  }

  await Promise.all(
    linkedAccounts.map((account) => deleteDoc(doc(db, 'lifeguardAccounts', account.username)))
  );
  // Keep the in-memory list (and the Unverified Account Attempts table) in step with Firestore
  const deletedUsernames = new Set(linkedAccounts.map((account) => normalizeIdentityKey(account.username)).filter(Boolean));
  if (deletedUsernames.size) {
    lifeguardAccountsData = lifeguardAccountsData.filter((account) => !deletedUsernames.has(normalizeIdentityKey(account.username || account.id || '')));
    if (document.getElementById('unverifiedAccountsTableBody')) renderUnverifiedAccountsTable();
  }
  return { authDeleteError, linkedAccounts };
}

function buildDeletedEmployeeAccountContext(employee, linkedAccounts = []) {
  const normalizedEmployee = normalizeEmployeeRecord(employee || {});
  const accounts = Array.isArray(linkedAccounts) ? linkedAccounts : [];
  const accountEmails = accounts.flatMap((account) => {
    const data = account?.data || {};
    return [data.authEmail, data.employeeEmail, data.email, data.id];
  });
  return {
    email: normalizedEmployee.email || normalizedEmployee.id || accountEmails.find(Boolean) || '',
    employeeId: normalizedEmployee.id || normalizedEmployee.email || '',
    emails: [normalizedEmployee.email, normalizedEmployee.id, ...accountEmails],
    usernames: accounts.map((account) => account?.username),
  };
}

function isDeletedAccountMatch(value, identifiers) {
  const normalized = (value || '').toString().trim().toLowerCase();
  return !!normalized && identifiers.has(normalized);
}

function redactedIdentityPatch() {
  return {
    firstName: 'Anonymous',
    lastName: '',
    employeeId: '',
    email: '',
    submitterEmail: '',
    respondentEmail: '',
    authEmail: '',
    employeeEmail: '',
    phone: '',
    username: '',
    respondentUsername: '',
    submitterUsername: '',
    submitterName: 'Anonymous',
    respondentName: 'Anonymous',
  };
}

async function commitBatchChunks(batchUpdates) {
  for (let i = 0; i < batchUpdates.length; i += 400) {
    const batch = writeBatch(db);
    batchUpdates.slice(i, i + 400).forEach(({ ref, data }) => {
      batch.update(ref, data);
    });
    await batch.commit();
  }
}

async function redactCollectionIdentity(collectionName, identifiers, fieldsToCheck) {
  const snap = await getDocs(collection(db, collectionName));
  const updates = [];
  snap.forEach((docSnap) => {
    const data = docSnap.data() || {};
    const matched = fieldsToCheck.some((field) => isDeletedAccountMatch(data[field], identifiers));
    if (matched) updates.push({ ref: docSnap.ref, data: redactedIdentityPatch() });
  });
  if (updates.length) await commitBatchChunks(updates);
}

async function redactTrainingScheduleIdentity(identifiers) {
  const scheduleRef = doc(db, 'settings', 'trainingSchedule');
  const snap = await getDoc(scheduleRef);
  if (!snap.exists()) return;

  const data = snap.data() || {};
  const sessions = Array.isArray(data.sessions) ? data.sessions : [];
  let changed = false;
  const redactedSessions = sessions.map((session) => {
    if (!Array.isArray(session.attendees)) return session;
    const attendees = session.attendees.map((attendee) => {
      const matched = ['employeeId', 'email', 'phone', 'firstName', 'lastName', 'name'].some((field) =>
        isDeletedAccountMatch(attendee?.[field], identifiers)
      );
      if (!matched) return attendee;
      changed = true;
      return {
        ...attendee,
        firstName: 'Anonymous',
        lastName: '',
        name: 'Anonymous',
        email: '',
        employeeId: '',
        phone: '',
      };
    });
    return { ...session, attendees };
  });

  if (changed) {
    await setDoc(scheduleRef, { sessions: redactedSessions }, { merge: true });
  }
}

async function redactDeletedAccountData(context) {
  const identifiers = new Set([
    context?.email,
    context?.username,
    context?.employeeId,
    ...(Array.isArray(context?.emails) ? context.emails : []),
    ...(Array.isArray(context?.usernames) ? context.usernames : []),
    ...(Array.isArray(context?.employeeIds) ? context.employeeIds : []),
  ].map((value) => String(value || '').trim().toLowerCase()).filter(Boolean));
  if (!identifiers.size) return;

  const submitterFields = ['employeeId', 'email', 'submitterEmail', 'respondentEmail', 'authEmail', 'employeeEmail', 'username', 'submitterUsername', 'respondentUsername'];
  await Promise.all([
    redactCollectionIdentity('poolSubmissions', identifiers, submitterFields),
    redactCollectionIdentity('dutySubmissions', identifiers, submitterFields),
    redactCollectionIdentity('managerialReports', identifiers, submitterFields),
    redactCollectionIdentity('trainingSignups', identifiers, submitterFields),
    redactCollectionIdentity('operationalStatusLogs', identifiers, submitterFields),
    redactCollectionIdentity('inventorySubmissions', identifiers, submitterFields),
    redactCollectionIdentity('desPreInspections', identifiers, submitterFields),
    redactCollectionIdentity('desLogbookSubmissions', identifiers, submitterFields),
    redactTrainingScheduleIdentity(identifiers),
  ]);
}

async function deleteFirebaseAuthCredentialForAccount(context, password = '') {
  const email = (context?.email || '').trim().toLowerCase();
  const username = (context?.username || '').trim().toLowerCase();
  if (!email) return;

  if (!context?.preferRemoteDelete && auth.currentUser && (auth.currentUser.email || '').trim().toLowerCase() === email) {
    if (password) {
      const credential = EmailAuthProvider.credential(auth.currentUser.email, password);
      await reauthenticateWithCredential(auth.currentUser, credential);
    }
    await deleteUser(auth.currentUser);
    return;
  }

  if (context?.role !== 'lifeguard') return;

  const headers = { 'Content-Type': 'application/json' };
  if (auth.currentUser) {
    headers.Authorization = `Bearer ${await auth.currentUser.getIdToken()}`;
  }
  const response = await fetch(DELETE_AUTH_USER_FUNCTION_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ email, username }),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail.error || 'Unable to delete Firebase Auth credentials.');
  }
}

async function handleDeleteCurrentAccount() {
  const btn = document.getElementById('deleteCurrentAccountBtn');
  const context = getCurrentAgreementContext();
  const role = context?.role || '';
  const email = (context?.email || '').trim().toLowerCase();
  const username = (context?.username || '').trim().toLowerCase();

  setAccountManagementMessage('');
  if (!context || !email) {
    setAccountManagementMessage('Sign in before deleting an account.', true);
    return;
  }

  const confirmation = await showPoolProPrompt({
    title: 'Delete Account',
    message: `Type DELETE to permanently delete the ${role} account for ${email}.`,
    confirmText: 'Delete Account',
    placeholder: 'DELETE',
  });
  if (confirmation !== 'DELETE') return;

  const passwordRequired = role !== 'lifeguard';
  const password = passwordRequired
    ? await showPoolProPrompt({
      title: 'Confirm Account Deletion',
      message: 'Enter your password to confirm account deletion.',
      confirmText: 'Confirm',
      inputType: 'password',
      autocomplete: 'current-password',
    })
    : '';
  if (passwordRequired && !password) return;

  if (role === 'lifeguard' && !username) {
    setAccountManagementMessage('This lifeguard session is missing its username. Sign out and sign in again before deleting the account.', true);
    return;
  }

  if (btn) btn.disabled = true;
  accountDeletionInProgress = true;
  setAccountManagementMessage('Deleting account...');

  try {
    if (passwordRequired) {
      await reauthenticateAccountForDeletion(email, password);
    }
    await redactDeletedAccountData(context);

    if (role === 'lifeguard') {
      await deleteDoc(doc(db, 'lifeguardAccounts', username));
      await removeEmployeeRecordForAccount(email);
    }

    await deleteDoc(doc(db, 'userAgreements', getAgreementDocIdForContext(context))).catch(() => {});
    await deleteFirebaseAuthCredentialForAccount(context, password);

    setAccountManagementMessage('Account deleted. Signing out...');
    setTimeout(() => {
      window.logout();
    }, 500);
  } catch (err) {
    console.error('[PoolPro] Unable to delete account:', err);
    accountDeletionInProgress = false;
    if (btn) btn.disabled = false;
    const code = err?.code || '';
    const friendly = code === 'auth/wrong-password' || code === 'auth/invalid-credential'
      ? 'Incorrect password. Account deletion cancelled.'
      : code === 'auth/requires-recent-login'
        ? 'Please sign out, sign back in, and try deleting the account again.'
        : (err?.message || 'Unable to delete this account right now.');
    setAccountManagementMessage(friendly, true);
  }
}

// ---- Change password: Firebase emails a password-reset link (its built-in template) ----
async function handleChangeAccountPassword() {
  const context = getCurrentAgreementContext();
  const email = normalizeIdentityKey(auth.currentUser?.email || context?.email);
  setAccountManagementMessage('');
  if (!email) {
    setAccountManagementMessage('Sign in before changing your password.', true);
    return;
  }
  const confirmed = await showPoolProConfirmation({
    title: 'Change Password',
    message: `We'll email a link to ${email}. Open it to choose a new password.`,
    confirmText: 'Send Link',
  });
  if (!confirmed) return;
  const btn = document.getElementById('changeAccountPasswordBtn');
  if (btn) btn.disabled = true;
  try {
    await sendPasswordResetEmail(auth, email);
    setAccountManagementMessage(`Password link sent to ${email}. Check your inbox (and spam folder).`);
  } catch (err) {
    console.error('[PoolPro] Unable to send password reset email:', err);
    const code = err?.code || '';
    setAccountManagementMessage(code === 'auth/too-many-requests'
      ? 'Too many requests. Wait a few minutes, then try again.'
      : 'Unable to send the password link right now.', true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ---- Change email: Firebase emails a confirmation link to the new address (its built-in template).
// PoolPro records are keyed by email, so the new address is added to this person's role lists and
// saved as pendingAuthEmail on their login account now; the home page finishes the switch on the
// first sign-in after the link is confirmed (see completePendingEmailChange in Main/home.js).
async function handleChangeAccountEmail() {
  const context = getCurrentAgreementContext();
  const user = auth.currentUser;
  const currentEmail = normalizeIdentityKey(user?.email);
  setAccountManagementMessage('');
  if (!user || !currentEmail) {
    setAccountManagementMessage('Sign out and sign back in, then try changing your email again.', true);
    return;
  }
  const newEmailRaw = await showPoolProPrompt({
    title: 'Change Email Address',
    message: `Your current email is ${currentEmail}. Enter the new email address.`,
    confirmText: 'Continue',
    placeholder: 'name@example.com',
    autocomplete: 'email',
  });
  if (newEmailRaw === null || newEmailRaw === undefined) return;
  const newEmail = normalizeIdentityKey(newEmailRaw);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
    setAccountManagementMessage('Enter a valid email address.', true);
    return;
  }
  if (newEmail === currentEmail) {
    setAccountManagementMessage('That is already your email address.', true);
    return;
  }
  const password = await showPoolProPrompt({
    title: 'Confirm Email Change',
    message: 'Enter your password to confirm.',
    confirmText: 'Send Confirmation',
    inputType: 'password',
    autocomplete: 'current-password',
  });
  if (!password) return;

  const btn = document.getElementById('changeAccountEmailBtn');
  if (btn) btn.disabled = true;
  setAccountManagementMessage('Sending confirmation email...');
  try {
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
    await prepareRecordsForEmailChange(context, currentEmail, newEmail);
    await verifyBeforeUpdateEmail(user, newEmail, { url: `${window.location.origin}/index.html` });
    setAccountManagementMessage(`Confirmation link sent to ${newEmail}. Open it to finish the change, then sign in with your new email address.`);
  } catch (err) {
    console.error('[PoolPro] Unable to start email change:', err);
    const code = err?.code || '';
    const friendly = code === 'auth/wrong-password' || code === 'auth/invalid-credential'
      ? 'Incorrect password. Email change cancelled.'
      : code === 'auth/email-already-in-use'
        ? 'That email address is already used by another PoolPro account.'
        : code === 'auth/invalid-email'
          ? 'Enter a valid email address.'
          : code === 'auth/too-many-requests'
            ? 'Too many requests. Wait a few minutes, then try again.'
            : 'Unable to change your email right now.';
    setAccountManagementMessage(friendly, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function prepareRecordsForEmailChange(context, oldEmail, newEmail) {
  // Role lists: give the new address the same roles and permission overrides as the old one.
  const rolesRef = doc(db, 'settings', ROLE_PERMISSIONS_DOC_ID);
  const rolesSnap = await getDoc(rolesRef);
  const next = normalizeRolesPermissionsData(rolesSnap.exists() ? rolesSnap.data() : {});
  let changed = false;
  Object.keys(next.roles).forEach((roleKey) => {
    const members = next.roles[roleKey];
    if (members.includes(oldEmail) && !members.includes(newEmail)) {
      members.push(newEmail);
      changed = true;
    }
  });
  if (next.individualPermissions[oldEmail] && !next.individualPermissions[newEmail]) {
    next.individualPermissions[newEmail] = { ...next.individualPermissions[oldEmail] };
    changed = true;
  }
  if (changed) {
    await setDoc(rolesRef, next, { merge: false });
    rolesPermissionsData = next;
  }

  // Login account (lifeguards, attendants, managers): remember the pending address.
  const username = normalizeIdentityKey(context?.role === 'lifeguard' ? context.username : '');
  if (username) {
    await setDoc(doc(db, 'lifeguardAccounts', username), { pendingAuthEmail: newEmail }, { merge: true });
  } else {
    const matches = await getDocs(query(collection(db, 'lifeguardAccounts'), where('authEmail', '==', oldEmail), limit(5)));
    await Promise.all(matches.docs.map((docSnap) => setDoc(docSnap.ref, { pendingAuthEmail: newEmail }, { merge: true })));
  }
}

function setupAccountManagement() {
  ensureAccountManagementSection();
  updateSettingsModalForRole();
  const emailBtn = document.getElementById('changeAccountEmailBtn');
  if (emailBtn && emailBtn.dataset.bound !== 'true') {
    emailBtn.dataset.bound = 'true';
    emailBtn.addEventListener('click', handleChangeAccountEmail);
  }
  const passwordBtn = document.getElementById('changeAccountPasswordBtn');
  if (passwordBtn && passwordBtn.dataset.bound !== 'true') {
    passwordBtn.dataset.bound = 'true';
    passwordBtn.addEventListener('click', handleChangeAccountPassword);
  }
  const btn = document.getElementById('deleteCurrentAccountBtn');
  if (!btn || btn.dataset.accountDeleteBound === 'true') return;
  btn.dataset.accountDeleteBound = 'true';
  btn.addEventListener('click', handleDeleteCurrentAccount);
}

window.closeSettings = function () {
  if (isSettingsPage()) {
    if (roleTableEditing.size) flushRoleTableEdits();
    return;
  }
  settingsEmployeesActive = false;
  if (roleTableEditing.size) flushRoleTableEdits();
  const modal = document.getElementById('settingsModal');
  if (modal) {
    closePoolProModal(modal);
  }
  setTimeout(hideSharedModalOverlayIfUnused, 320);
};

// Close settings modal when clicking the overlay
document.addEventListener('click', (e) => {
  if (e.target && e.target.id === 'settingsOverlay') {
    const feedbackModal = document.getElementById('feedbackModal');
    if (feedbackModal?.classList.contains('visible')) {
      window.closeModal();
      return;
    }
    window.closeSettings();
  }
});

// ============================================================
// SUPERVISOR DASHBOARD
// ============================================================

function applyDashboardAccessMode() {
  const dashboard = document.getElementById('supervisorDashboard');
  if (!dashboard) return;
  const fullAccess = isSupervisor();
  const canViewChemDashboard = canAccessPoolChemistryDashboard();
  const tabs = document.getElementById('supervisorDashTabs');
  const title = dashboard.querySelector('.page-content-title');
  const chemPanel = document.getElementById('dashboardContent');
  const jobPanel = document.getElementById('jobFormsContent');
  const managerialPanel = document.getElementById('managerialFormsContent');
  const suppliesPanel = document.getElementById('dashboardSuppliesContent');
  const metricsPanel = document.getElementById('dashboardMetricsContent');
  if (!canViewChemDashboard) return;
  if (tabs) tabs.style.display = fullAccess ? '' : 'none';
  if (title) title.textContent = fullAccess ? 'Operations Dashboard' : 'Pool Chemistry Dashboard';
  if (!fullAccess) {
    document.querySelectorAll('[data-dash-tab]').forEach((tab) => tab.classList.toggle('active', tab.dataset.dashTab === 'chemistry'));
    if (chemPanel) chemPanel.style.display = '';
    if (jobPanel) jobPanel.style.display = 'none';
    if (managerialPanel) managerialPanel.style.display = 'none';
    if (suppliesPanel) suppliesPanel.style.display = 'none';
    if (metricsPanel) metricsPanel.style.display = 'none';
  }
}

function getActiveDashboardTab() {
  return document.querySelector('[data-dash-tab].active')?.dataset.dashTab || 'chemistry';
}

function showDashboardTabPanel(which) {
  Object.entries(DASHBOARD_PANEL_IDS).forEach(([key, id]) => {
    const panel = document.getElementById(id);
    if (!panel) return;
    const active = key === which;
    panel.style.display = active ? '' : 'none';
    panel.classList.toggle('dashboard-main-panel-active', active);
  });
}

function renderDashboardTabContent(activeTab) {
  if (activeTab === 'chemistry') {
    renderDashboard(selectDashboardChemLogs());
    return;
  }

  if (activeTab === 'jobforms') {
    loadJobFormSubmissions();
    return;
  }

  if (activeTab === 'managerial') {
    loadManagerialFormSubmissions();
    return;
  }

  if (activeTab === 'supplies') {
    renderSuppliesDashboard();
    return;
  }

  if (activeTab === 'metrics') {
    renderDashboardMetrics();
  }
}

// Show the active tab: read its data only if it has never been read or is stale,
// otherwise redraw from what is already in memory (no reads).
async function renderActiveDashboardTab() {
  const activeTab = !isSupervisor() ? 'chemistry' : getActiveDashboardTab();
  showDashboardTabPanel(activeTab);

  if (dashboardTabNeedsLoad(activeTab)) {
    await loadDashboardData();
    return;
  }

  renderDashboardTabContent(activeTab);
}

function activateDashboardTab(which) {
  const requested = DASHBOARD_PANEL_IDS[which] ? which : 'chemistry';
  const target = !isSupervisor() ? 'chemistry' : requested;
  document.querySelectorAll('[data-dash-tab]').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.dashTab === target);
  });
  showDashboardTabPanel(target);
  renderActiveDashboardTab().catch((err) => {
    console.error('[PoolPro] Unable to render dashboard tab:', err);
  });
}

window.goToDashboard = function () {
  closeDropdownMenus();
  if (!canAccessPoolChemistryDashboard()) {
    alert('You do not have permission to view the Pool Chemistry Dashboard.');
    return;
  }
  const dashboard = document.getElementById('supervisorDashboard');
  if (dashboard) {
    const mainForm = document.getElementById('mainForm');
    if (mainForm) mainForm.style.display = 'none';
    dashboard.classList.add('show');
    applyDashboardAccessMode();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    loadDashboardData();
  } else {
    // Navigate from training.html or other pages
    window.location.href = '../chem/chem.html#supervisorDashboard';
  }
};

// ============================================================
// LOGOUT
// ============================================================

window.logout = async function () {
  poolproLoggingOut = true;
  closeDropdownMenus();
  try {
    await signOut(auth);
  } catch (_) { /* ignore */ }
  try {
    localStorage.removeItem('loginToken');
    localStorage.removeItem('ChemLogSupervisor');
    localStorage.removeItem('chemlogRole');
    clearRequestedAccessMode();
    localStorage.removeItem(ROLE_PERMISSIONS_STORAGE_KEY);
    localStorage.removeItem(LIFEGUARD_SESSION_KEY);
    localStorage.removeItem(LIFEGUARD_SESSION_EXPIRED_KEY);
    localStorage.removeItem('trainingSupervisorLoggedIn');
    localStorage.removeItem('training_supervisor_logged_in_v1');
    localStorage.removeItem('chemlogTrainingSupervisorLoggedIn');
    sessionStorage.clear();
  } catch (_) { /* ignore */ }
  const _parts = window.location.pathname.split('/').filter(Boolean);
  _parts.pop();
  const _subDirs = ['chem', 'Chem', 'training', 'Training', 'editor', 'Editor', 'main', 'Main', 'duties', 'Duties', 'managerial', 'Managerial', 'employees', 'Employees', 'testing', 'Testing', 'resources', 'Resources', 'operational', 'Operational', 'des', 'DES', 'inventory', 'Inventory', 'todo', 'Todo', 'ToDo', 'settings', 'Settings', 'alerts', 'Alerts'];
  const _last = _parts[_parts.length - 1] || '';
  window.location.href = (_subDirs.includes(_last) ? '../' : '') + 'index.html';
};

function clearSupervisorLoginState() {
  try {
    localStorage.removeItem('loginToken');
    localStorage.removeItem('ChemLogSupervisor');
    localStorage.removeItem('trainingSupervisorLoggedIn');
    localStorage.removeItem('training_supervisor_logged_in_v1');
    localStorage.removeItem('chemlogTrainingSupervisorLoggedIn');
    const hasLifeguardSession = !!getStoredLifeguardSession() || sessionStorage.getItem('chemlogRole') === 'lifeguard';
    if (!hasLifeguardSession) {
      localStorage.removeItem('chemlogRole');
      clearRequestedAccessMode();
      localStorage.removeItem(ROLE_PERMISSIONS_STORAGE_KEY);
    }
  } catch (_) { /* ignore */ }
}

function writeLifeguardSessionToSessionStorage(session) {
  if (!session) return;
  const accessMode = normalizeAccessMode(session.accessMode || localStorage.getItem(ACCESS_MODE_STORAGE_KEY)) || 'lifeguard';
  sessionStorage.setItem('chemlogRole', 'lifeguard');
  sessionStorage.setItem('chemlogEmployeeEmail', session.email || '');
  sessionStorage.setItem('chemlogEmployeeId', session.employeeId || session.email || '');
  sessionStorage.setItem('chemlogEmployeeUsername', session.username || '');
  sessionStorage.setItem('chemlogEmployeeFirstName', session.firstName || '');
  sessionStorage.setItem('chemlogEmployeeLastName', session.lastName || '');
  sessionStorage.setItem('chemlogEmployeeHomePool', session.homePool || '');
  sessionStorage.setItem('chemlogEmployeePhone', session.phone || '');
  persistRequestedAccessMode(accessMode);
}

function hasFreshSupervisorToken() {
  try {
    const token = JSON.parse(localStorage.getItem('loginToken') || 'null');
    const verified =
      token?.emailVerified === true &&
      Number(token?.verificationVersion || 0) >= SUPERVISOR_SESSION_VERIFICATION_VERSION;
    return !!(token?.expires && Date.now() < Number(token.expires) && verified);
  } catch (_) {
    return false;
  }
}

function getStoredLifeguardSession() {
  try {
    const raw = localStorage.getItem(LIFEGUARD_SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw);
    const expires = Number(session?.expires || 0);
    const hasIdentity = !!(session?.email || session?.employeeId || session?.username);
    const hasVerifiedMarker =
      session?.emailVerified === true &&
      Number(session?.verificationVersion || 0) >= LIFEGUARD_SESSION_VERIFICATION_VERSION &&
      !!session?.verifiedAt;
    const expired = !!expires && Date.now() >= expires;
    if (!hasIdentity || !hasVerifiedMarker || !expires || expired) {
      if (expired && hasIdentity) {
        localStorage.setItem(LIFEGUARD_SESSION_EXPIRED_KEY, JSON.stringify({
          email: session.email || session.employeeId || '',
          username: session.username || '',
          accessMode: session.accessMode || localStorage.getItem(ACCESS_MODE_STORAGE_KEY) || 'lifeguard',
          expiredAt: new Date().toISOString(),
          path: window.location.pathname + window.location.search + window.location.hash,
        }));
      }
      localStorage.removeItem(LIFEGUARD_SESSION_KEY);
      if (localStorage.getItem('chemlogRole') === 'lifeguard') localStorage.removeItem('chemlogRole');
      sessionStorage.removeItem('chemlogRole');
      sessionStorage.removeItem('chemlogEmployeeEmail');
      sessionStorage.removeItem('chemlogEmployeeId');
      sessionStorage.removeItem('chemlogEmployeeUsername');
      sessionStorage.removeItem('chemlogEmployeeFirstName');
      sessionStorage.removeItem('chemlogEmployeeLastName');
      sessionStorage.removeItem('chemlogEmployeeHomePool');
      sessionStorage.removeItem('chemlogEmployeePhone');
      sessionStorage.removeItem('chemlogSelectedFacilityName');
      if (!hasFreshSupervisorToken()) clearRequestedAccessMode();
      return null;
    }
    return session;
  } catch (_) {
    try {
      clearStoredLifeguardSession();
    } catch (err) { /* ignore */ }
    return null;
  }
}

function restoreLifeguardSessionFromLocalStorage() {
  if (hasFreshSupervisorToken()) return null;
  const session = getStoredLifeguardSession();
  if (!session) return null;
  try {
    writeLifeguardSessionToSessionStorage(session);
    localStorage.setItem('chemlogRole', 'lifeguard');
  } catch (_) { /* ignore */ }
  return session;
}

function clearStoredLifeguardSession() {
  try {
    sessionStorage.removeItem('chemlogRole');
    sessionStorage.removeItem('chemlogEmployeeEmail');
    sessionStorage.removeItem('chemlogEmployeeId');
    sessionStorage.removeItem('chemlogEmployeeUsername');
    sessionStorage.removeItem('chemlogEmployeeFirstName');
    sessionStorage.removeItem('chemlogEmployeeLastName');
    sessionStorage.removeItem('chemlogEmployeeHomePool');
    sessionStorage.removeItem('chemlogEmployeePhone');
    sessionStorage.removeItem('chemlogSelectedFacilityName');
    localStorage.removeItem(LIFEGUARD_SESSION_KEY);
    localStorage.removeItem(LIFEGUARD_SESSION_EXPIRED_KEY);
    if (localStorage.getItem('chemlogRole') === 'lifeguard') localStorage.removeItem('chemlogRole');
    if (!hasFreshSupervisorToken()) clearRequestedAccessMode();
  } catch (_) { /* ignore */ }
}

function getExpiredLifeguardSessionMarker() {
  try {
    return JSON.parse(localStorage.getItem(LIFEGUARD_SESSION_EXPIRED_KEY) || 'null') || null;
  } catch (_) {
    return null;
  }
}

function hasExpiredLifeguardSessionMarker() {
  return !!getExpiredLifeguardSessionMarker();
}

function accountHasEmailVerification(account = {}) {
  const normalized = normalizeLifeguardAccountRecord(account, account.username || '');
  return normalized.emailVerificationOverride === true ||
    normalized.emailVerified === true ||
    normalized.firebaseEmailVerified === true ||
    normalized.emailVerificationComplete === true ||
    !!normalized.lastVerifiedAt ||
    !!normalized.verifiedAt ||
    !!normalized.emailVerifiedAt;
}

function persistCurrentPageLifeguardSession(employee, account, accessMode = 'lifeguard') {
  const normalizedEmployee = normalizeEmployeeRecord(employee || {});
  const normalizedAccount = normalizeLifeguardAccountRecord(account || {}, account?.username || normalizedEmployee.username || '');
  const normalizedAccessMode = persistRequestedAccessMode(accessMode || normalizedAccount.role || normalizedEmployee.role || 'lifeguard');
  const session = {
    role: 'lifeguard',
    accessMode: normalizedAccessMode,
    emailVerified: true,
    verificationVersion: LIFEGUARD_SESSION_VERIFICATION_VERSION,
    verifiedAt: new Date().toISOString(),
    email: normalizedEmployee.email || normalizedAccount.employeeEmail || normalizedAccount.authEmail || '',
    employeeId: normalizedEmployee.id || normalizedEmployee.email || normalizedAccount.employeeEmail || normalizedAccount.authEmail || '',
    username: normalizedEmployee.username || normalizedAccount.username || '',
    firstName: normalizedEmployee.firstName || normalizedAccount.firstName || '',
    lastName: normalizedEmployee.lastName || normalizedAccount.lastName || '',
    homePool: normalizedEmployee.homePool || normalizedAccount.homePool || '',
    phone: normalizedEmployee.phone || normalizedAccount.phone || '',
    expires: Date.now() + SESSION_WINDOW_MS,
  };
  writeLifeguardSessionToSessionStorage(session);
  localStorage.setItem('chemlogRole', 'lifeguard');
  localStorage.setItem(LIFEGUARD_SESSION_KEY, JSON.stringify(session));
  localStorage.removeItem(LIFEGUARD_SESSION_EXPIRED_KEY);
  localStorage.removeItem('loginToken');
  localStorage.removeItem('ChemLogSupervisor');
  localStorage.removeItem('trainingSupervisorLoggedIn');
  localStorage.removeItem('training_supervisor_logged_in_v1');
  localStorage.removeItem('chemlogTrainingSupervisorLoggedIn');
  return session;
}

async function findLifeguardAccountForLogin(loginValue) {
  const login = normalizeIdentityKey(loginValue);
  if (!login) return null;
  const match = () => lifeguardAccountsData.find((account) => {
    const normalized = normalizeLifeguardAccountRecord(account, account.username || '');
    return getLifeguardAccountIdentityKeys(normalized).includes(login) ||
      normalizeIdentityKey(normalized.authEmail?.split('@')[0] || '') === login ||
      normalizeIdentityKey(normalized.employeeEmail?.split('@')[0] || '') === login;
  }) || null;
  // Look up just this person's account (email or username), not the whole collection.
  await fetchLifeguardAccountsForKeys([login]);
  if (match() || login.includes('@')) return match();
  await fetchLifeguardAccountsByEmailPrefix(login);
  return match();
}

// Same rule as the home page: a verified email, or a supervisor's manual verification of the account
async function isEmailVerificationAccepted(user = auth.currentUser) {
  if (!user) return false;
  if (user.emailVerified) return true;
  const account = await findLifeguardAccountForLogin(user.email).catch(() => null);
  return !!account && normalizeLifeguardAccountRecord(account, account.username || '').emailVerificationOverride === true;
}
window.poolProIsEmailVerificationAccepted = isEmailVerificationAccepted;

function findEmployeeForLifeguardAccount(account = {}) {
  const normalizedAccount = normalizeLifeguardAccountRecord(account, account.username || '');
  const accountKeys = new Set(getLifeguardAccountIdentityKeys(normalizedAccount).map(normalizeIdentityKey));
  return employeesData.map(normalizeEmployeeRecord).find((employee) => (
    getEmployeeIdentityKeys(employee).some((key) => accountKeys.has(key))
  )) || normalizeEmployeeRecord({
    email: normalizedAccount.employeeEmail || normalizedAccount.authEmail || '',
    id: normalizedAccount.employeeEmail || normalizedAccount.authEmail || normalizedAccount.username || '',
    username: normalizedAccount.username || '',
    firstName: normalizedAccount.firstName || '',
    lastName: normalizedAccount.lastName || '',
    homePool: normalizedAccount.homePool || '',
    phone: normalizedAccount.phone || '',
    role: normalizedAccount.role || '',
    roles: normalizedAccount.roles || [],
  });
}

const SESSION_LOGIN_ROLE_LABELS = {
  lifeguard: 'Lifeguard',
  attendant: 'Pool Attendant',
  coach: 'Swim Coach',
  manager: 'Pool Manager',
  supervisor: 'Supervisor',
};

function isPoolProHomePage() {
  const path = window.location.pathname;
  return path === '/' || /\/index\.html$/i.test(path) || /\/Main\/home\.html$/i.test(path) || path.endsWith('/');
}

// Remember who timed out and which login (role) they used, so the right sign-in modal can be shown.
function recordExpiredSessionMarker({ accessMode, email = '', username = '', reason = 'expired' } = {}) {
  try {
    localStorage.setItem(LIFEGUARD_SESSION_EXPIRED_KEY, JSON.stringify({
      email,
      username,
      accessMode: normalizeAccessMode(accessMode) || 'lifeguard',
      reason,
      expiredAt: new Date().toISOString(),
      path: window.location.pathname + window.location.search + window.location.hash,
    }));
  } catch (_) { /* ignore */ }
}

// Supervisor tokens are otherwise cleared silently when they expire; record who it was first.
function detectExpiredSupervisorToken() {
  try {
    const token = JSON.parse(localStorage.getItem('loginToken') || 'null');
    if (!token?.expires || Date.now() < Number(token.expires) || token.emailVerified !== true) return false;
    const storedMode = normalizeAccessMode(localStorage.getItem(ACCESS_MODE_STORAGE_KEY));
    recordExpiredSessionMarker({ accessMode: storedMode || 'supervisor', email: token.username || '' });
    clearSupervisorLoginState();
    return true;
  } catch (_) {
    return false;
  }
}

function notePageSessionState() {
  detectExpiredSupervisorToken();
  getStoredLifeguardSession(); // records the marker if a lifeguard-type session has expired
  if (pageLoadedWithSession === null) pageLoadedWithSession = hasActivePoolProSession();
}

function getCurrentSessionIdentity() {
  try {
    const token = JSON.parse(localStorage.getItem('loginToken') || 'null');
    if (hasFreshSupervisorToken()) {
      return {
        accessMode: normalizeAccessMode(localStorage.getItem(ACCESS_MODE_STORAGE_KEY)) || 'supervisor',
        email: token?.username || auth.currentUser?.email || '',
        username: '',
      };
    }
  } catch (_) { /* ignore */ }
  const session = getStoredLifeguardSession();
  return {
    accessMode: normalizeAccessMode(session?.accessMode || localStorage.getItem(ACCESS_MODE_STORAGE_KEY)) || 'lifeguard',
    email: session?.email || session?.employeeId || sessionStorage.getItem('chemlogEmployeeEmail') || '',
    username: session?.username || sessionStorage.getItem('chemlogEmployeeUsername') || '',
  };
}

let poolproLoggingOut = false;

// The database only answers signed-in accounts. If a PoolPro session is still open on this page
// but its Firebase sign-in is gone (for example, the password was changed elsewhere), ask the same
// person to sign in again instead of letting saves fail.
function expireSessionWithoutDatabaseSignIn() {
  if (isPoolProHomePage() || poolproLoggingOut || accountDeletionInProgress) return;
  if (!hasFreshSupervisorToken() && !isLifeguardSession()) return;
  const identity = getCurrentSessionIdentity();
  clearSupervisorLoginState();
  clearStoredLifeguardSession();
  recordExpiredSessionMarker({ ...identity, reason: 'signed-out' });
  if (pageLoadedWithSession === null) pageLoadedWithSession = true;
  showSessionLoginModal();
}

// Inactivity timeout: sign out but stay on the page, then ask the same person to sign back in.
async function expireSessionForInactivity() {
  const identity = getCurrentSessionIdentity();
  try { await signOut(auth); } catch (_) { /* ignore */ }
  clearSupervisorLoginState();
  clearStoredLifeguardSession();
  recordExpiredSessionMarker({ ...identity, reason: 'inactivity' });
  if (pageLoadedWithSession === null) pageLoadedWithSession = true;
  showSessionLoginModal();
}

function startSessionExpiryWatch() {
  if (sessionExpiryWatchStarted || isPoolProHomePage()) return;
  sessionExpiryWatchStarted = true;
  const check = () => {
    if (document.getElementById('poolproSessionLoginModal')?.classList.contains('hidden') === false) return;
    detectExpiredSupervisorToken();
    getStoredLifeguardSession();
    if (hasExpiredLifeguardSessionMarker() && !hasActivePoolProSession()) showSessionLoginModal();
  };
  window.setInterval(check, 30000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') check();
  });
  window.addEventListener('focus', check);
}

function ensureCurrentPageLoginModal() {
  let modal = document.getElementById('poolproSessionLoginModal');
  if (modal) return modal;
  modal = document.createElement('div');
  modal.id = 'poolproSessionLoginModal';
  modal.className = 'poolpro-session-login-modal hidden';
  modal.innerHTML = `
    <div class="poolpro-session-login-card" role="dialog" aria-modal="true" aria-labelledby="poolproSessionLoginTitle">
      <h2 id="poolproSessionLoginTitle">Sign In</h2>
      <p id="poolproSessionLoginIntro"></p>
      <form id="poolproSessionLoginForm" class="poolpro-session-login-form" novalidate>
        <label>
          <span id="poolproSessionLoginUserLabel">Username or Email</span>
          <input type="text" id="poolproSessionLoginUser" autocomplete="username" required>
        </label>
        <label>
          <span>Password</span>
          <input type="password" id="poolproSessionLoginPassword" autocomplete="current-password" required>
        </label>
        <p class="form-message" id="poolproSessionLoginMessage" role="alert"></p>
        <div class="poolpro-session-login-actions">
          <button type="button" class="submit-btn poolpro-session-login-home" id="poolproSessionLoginHome">Return to Home</button>
          <button type="submit" class="submit-btn" id="poolproSessionLoginSubmit">Sign In</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(modal);
  modal.querySelector('#poolproSessionLoginForm')?.addEventListener('submit', handleCurrentPageLoginSubmit);
  modal.querySelector('#poolproSessionLoginHome')?.addEventListener('click', () => window.logout());
  return modal;
}

function showSessionLoginModal() {
  if (isPoolProHomePage()) return;
  const marker = getExpiredLifeguardSessionMarker();
  if (!marker) return;
  const modal = ensureCurrentPageLoginModal();
  const mode = normalizeAccessMode(marker.accessMode) || 'lifeguard';
  const label = SESSION_LOGIN_ROLE_LABELS[mode];
  modal.dataset.accessMode = mode;
  modal.querySelector('#poolproSessionLoginTitle').textContent = `${label} Sign In`;
  modal.querySelector('#poolproSessionLoginIntro').textContent = marker.reason === 'inactivity'
    ? 'You were signed out after a period of inactivity. Sign in again to pick up where you left off.'
    : 'Your session expired. Sign in again to pick up where you left off.';
  const userLabel = modal.querySelector('#poolproSessionLoginUserLabel');
  const userInput = modal.querySelector('#poolproSessionLoginUser');
  if (userLabel) userLabel.textContent = mode === 'supervisor' ? 'Email' : 'Username or Email';
  if (userInput) {
    userInput.type = mode === 'supervisor' ? 'email' : 'text';
    if (!userInput.value) userInput.value = marker.email || marker.username || '';
  }
  const message = modal.querySelector('#poolproSessionLoginMessage');
  if (message) message.textContent = '';
  const wasHidden = modal.classList.contains('hidden');
  modal.classList.remove('hidden');
  document.body.classList.add('poolpro-session-login-open');
  if (wasHidden) {
    requestAnimationFrame(() => {
      (userInput?.value ? modal.querySelector('#poolproSessionLoginPassword') : userInput)?.focus();
    });
  }
}

function getFriendlySignInError(err) {
  const code = err?.code || '';
  if (code === 'auth/wrong-password' || code === 'auth/invalid-credential' || code === 'auth/invalid-login-credentials' || code === 'auth/user-not-found' || code === 'auth/invalid-email') {
    return 'Username/email or password is incorrect.';
  }
  if (code === 'auth/too-many-requests') return 'Too many attempts. Wait a few minutes, then try again.';
  if (code === 'auth/network-request-failed') return 'Network error. Check your connection and try again.';
  return err?.message || 'Unable to sign in right now.';
}

// Supervisor re-sign-in for the timeout modal. Same rules as the home page's Supervisor login:
// Firebase password, verified email (or a supervisor's manual verification), supervisor role.
async function signInSupervisorFromSessionModal(emailRaw, password) {
  const email = normalizeIdentityKey(emailRaw); // emails are not case sensitive
  await signInWithEmailAndPassword(auth, email, password);
  if (!auth.currentUser?.emailVerified) await auth.currentUser?.reload?.();
  if (!auth.currentUser?.emailVerified) {
    const account = await findLifeguardAccountForLogin(email).catch(() => null);
    if (!account || !accountHasEmailVerification(account)) {
      await signOut(auth).catch(() => {});
      throw new Error('Verify your email before opening PoolPro. Sign in from the home page to resend the verification email.');
    }
  }
  const keys = [email, auth.currentUser?.email];
  if (!isAccessModeAllowedForKeys('supervisor', keys)) {
    await signOut(auth).catch(() => {});
    throw new Error('This account does not have supervisor access.');
  }
  localStorage.setItem('loginToken', JSON.stringify({
    username: email,
    expires: Date.now() + SESSION_WINDOW_MS,
    emailVerified: true,
    verificationVersion: SUPERVISOR_SESSION_VERIFICATION_VERSION,
    verifiedAt: new Date().toISOString(),
  }));
  localStorage.setItem('ChemLogSupervisor', 'true');
  localStorage.setItem('trainingSupervisorLoggedIn', 'true');
  localStorage.setItem('training_supervisor_logged_in_v1', 'true');
  localStorage.setItem('chemlogTrainingSupervisorLoggedIn', 'true');
  localStorage.setItem('chemlogRole', 'supervisor');
  localStorage.removeItem(LIFEGUARD_SESSION_KEY);
  const accepted = await enforceAgreementForCurrentUser();
  if (!accepted) throw new Error('You must accept the user agreement before using PoolPro.');
  return keys;
}

async function refreshRolesPermissionsData() {
  const snap = await getDoc(doc(db, 'settings', ROLE_PERMISSIONS_DOC_ID));
  rolesPermissionsData = normalizeRolesPermissionsData(snap.exists() ? snap.data() : {});
  rolesPermissionsLoaded = true;
}

async function handleCurrentPageLoginSubmit(event) {
  event.preventDefault();
  const modal = document.getElementById('poolproSessionLoginModal');
  const loginInput = modal?.querySelector('#poolproSessionLoginUser');
  const passwordInput = modal?.querySelector('#poolproSessionLoginPassword');
  const submitButton = modal?.querySelector('#poolproSessionLoginSubmit');
  const message = modal?.querySelector('#poolproSessionLoginMessage');
  const login = (loginInput?.value || '').trim().toLowerCase(); // not case sensitive
  const password = passwordInput?.value || '';
  const marker = getExpiredLifeguardSessionMarker() || {};
  // The role comes from the previous session; signing in here can never raise it.
  const mode = normalizeAccessMode(modal?.dataset.accessMode || marker.accessMode) || 'lifeguard';
  const label = SESSION_LOGIN_ROLE_LABELS[mode];
  if (!login || !password) {
    if (message) message.textContent = mode === 'supervisor' ? 'Enter your email and password.' : 'Enter your username or email and password.';
    return;
  }
  try {
    if (submitButton) {
      submitButton.disabled = true;
      submitButton.textContent = 'Signing in...';
    }
    if (message) message.textContent = '';
    await refreshRolesPermissionsData();

    let newIdentityKeys = [];
    if (mode === 'supervisor') {
      newIdentityKeys = await signInSupervisorFromSessionModal(login, password);
      persistRequestedAccessMode('supervisor');
    } else {
      const account = await findLifeguardAccountForLogin(login);
      if (account) {
        const authEmail = account.authEmail || account.employeeEmail || '';
        if (!authEmail) throw new Error('This account is missing an email address. Please contact your supervisor.');
        await signInWithEmailAndPassword(auth, authEmail, password);
        await auth.currentUser?.reload?.();
        // The employee list is only readable once signed in
        if (!employeesData.length) await loadEmployees();
        if (!auth.currentUser?.emailVerified && !accountHasEmailVerification(account)) {
          await signOut(auth).catch(() => {});
          throw new Error('Verify your email before opening PoolPro.');
        }
        const normalizedAccount = normalizeLifeguardAccountRecord(account, account.username || '');
        newIdentityKeys = [...getLifeguardAccountIdentityKeys(normalizedAccount), auth.currentUser?.email, account.username];
        if (!isAccessModeAllowedForKeys(mode, newIdentityKeys)) {
          await signOut(auth).catch(() => {});
          throw new Error(`This account does not have ${label} access.`);
        }
        const employee = findEmployeeForLifeguardAccount(account);
        persistCurrentPageLifeguardSession(employee, account, mode);
        if (account.username) {
          // Bookkeeping only: don't make sign-in wait on it (a slow connection would stall the modal)
          setDoc(doc(db, 'lifeguardAccounts', account.username), {
            lastVerifiedAt: new Date().toISOString(),
            lastVerificationMethod: auth.currentUser?.emailVerified ? 'session-refresh' : 'supervisor-email-override',
          }, { merge: true }).catch(() => {});
        }
        const accepted = await enforceAgreementForCurrentUser();
        if (!accepted) throw new Error('You must accept the user agreement before using PoolPro.');
      } else if (login.includes('@')) {
        // Email-only sign-ins create a supervisor-level session, so only supervisors may use them.
        const keys = [login];
        if (!keys.map(normalizeIdentityKey).includes(SITE_DEVELOPER_EMAIL) && !hasRoleMembershipForKeys(keys, 'supervisor')) {
          throw new Error('PoolPro could not find an account for that sign-in.');
        }
        newIdentityKeys = await signInSupervisorFromSessionModal(login, password);
        persistRequestedAccessMode(mode);
      } else {
        throw new Error('PoolPro could not find an account for that sign-in.');
      }
    }

    const previousKeys = [marker.email, marker.username].map(normalizeIdentityKey).filter(Boolean);
    const sameUser = !previousKeys.length ||
      newIdentityKeys.map(normalizeIdentityKey).filter(Boolean).some((key) => previousKeys.includes(key));
    localStorage.removeItem(LIFEGUARD_SESSION_EXPIRED_KEY);
    if (passwordInput) passwordInput.value = '';

    // Page opened while signed out (content was locked) or a different person signed in: start fresh.
    if (!pageLoadedWithSession || !sameUser) {
      window.location.reload();
      return;
    }
    modal?.classList.add('hidden');
    document.body.classList.remove('poolpro-session-login-open');
    await loadRolesPermissions();
    window.setupDropdownVisibility?.();
    applySecuritySessionTimeout();
  } catch (err) {
    console.error('[PoolPro] Current-page sign-in failed:', err);
    if (message) message.textContent = getFriendlySignInError(err);
  } finally {
    if (submitButton) {
      submitButton.disabled = false;
      submitButton.textContent = 'Sign In';
    }
  }
}

function maybeShowCurrentPageLoginModal() {
  if (isPoolProHomePage()) return;
  notePageSessionState();
  startSessionExpiryWatch();
  if (!hasExpiredLifeguardSessionMarker() || hasActivePoolProSession()) return;
  showSessionLoginModal();
}

function getStoredSupervisorEmail() {
  try {
    const token = JSON.parse(localStorage.getItem('loginToken') || 'null');
    return (token?.username || '').toString().trim().toLowerCase();
  } catch (_) {
    return '';
  }
}

function getCurrentAgreementContext() {
  restoreLifeguardSessionFromLocalStorage();
  const storedRole = hasFreshSupervisorToken()
    ? 'supervisor'
    : (sessionStorage.getItem('chemlogRole') || localStorage.getItem('chemlogRole') || '').toLowerCase();

  if (storedRole === 'lifeguard') {
    const email = (sessionStorage.getItem('chemlogEmployeeEmail') || sessionStorage.getItem('chemlogEmployeeId') || '').trim().toLowerCase();
    const username = (sessionStorage.getItem('chemlogEmployeeUsername') || '').trim().toLowerCase();
    const firstName = (sessionStorage.getItem('chemlogEmployeeFirstName') || '').trim();
    const lastName = (sessionStorage.getItem('chemlogEmployeeLastName') || '').trim();
    if (!email && !username) return null;
    return {
      role: 'lifeguard',
      email,
      username,
      firstName,
      lastName,
      displayName: `${firstName} ${lastName}`.trim(),
      employeeId: email || username,
    };
  }

  const email = (auth.currentUser?.email || getStoredSupervisorEmail()).trim().toLowerCase();
  if (!email) return null;
  return {
    role: 'supervisor',
    email,
    username: email,
    displayName: (auth.currentUser?.displayName || '').trim(),
    employeeId: email,
  };
}

async function enforceAgreementForCurrentUser() {
  if (agreementGatePromise) return agreementGatePromise;
  const context = getCurrentAgreementContext();
  if (!context) return true;

  agreementGatePromise = requireUserAgreement(context, {
    onDecline: async () => {
      await window.logout();
    },
  });

  try {
    return await agreementGatePromise;
  } finally {
    agreementGatePromise = null;
  }
}

// Firebase Auth sign-in bridge — used by home.js and training.js
window.supervisorSignIn = async function (emailRaw, password) {
  const email = normalizeIdentityKey(emailRaw); // emails are not case sensitive
  const userCredential = await signInWithEmailAndPassword(auth, email, password);
  await userCredential.user?.reload?.();
  if (!auth.currentUser?.emailVerified) {
    const verifyUrl = new URL(window.location.href);
    verifyUrl.search = '';
    verifyUrl.hash = '';
    verifyUrl.searchParams.set('accessMode', 'supervisor');
    await sendEmailVerification(auth.currentUser, {
      url: verifyUrl.toString(),
      handleCodeInApp: false,
    }).catch((verifyErr) => {
      console.warn('[PoolPro] Could not send supervisor verification email:', verifyErr);
    });
    await signOut(auth).catch(() => {});
    clearSupervisorLoginState();
    throw new Error('Verify your email before opening PoolPro. A verification email has been sent if Firebase allowed it.');
  }
  const signedInEmail = normalizeIdentityKey(userCredential.user?.email || email);
  try {
    const snap = await getDoc(doc(db, 'settings', ROLE_PERMISSIONS_DOC_ID));
    rolesPermissionsData = normalizeRolesPermissionsData(snap.exists() ? snap.data() : {});
    const keys = [signedInEmail, normalizeIdentityKey(email)];
    const canUseSupervisorMode = keys.includes(SITE_DEVELOPER_EMAIL) || hasRoleMembershipForKeys(keys, 'supervisor');
    if (!canUseSupervisorMode) {
      await signOut(auth).catch(() => {});
      clearSupervisorLoginState();
      throw new Error('This account does not have supervisor access.');
    }
  } catch (err) {
    if ((err?.message || '').includes('supervisor access')) throw err;
    await signOut(auth).catch(() => {});
    clearSupervisorLoginState();
    throw err;
  }
  // Sync localStorage flags so isSupervisor() works synchronously
  const expires = Date.now() + SESSION_WINDOW_MS;
  localStorage.setItem('loginToken', JSON.stringify({
    username: email,
    expires,
    emailVerified: true,
    verificationVersion: SUPERVISOR_SESSION_VERIFICATION_VERSION,
    verifiedAt: new Date().toISOString(),
  }));
  localStorage.setItem('ChemLogSupervisor', 'true');
  localStorage.setItem('trainingSupervisorLoggedIn', 'true');
  localStorage.setItem('training_supervisor_logged_in_v1', 'true');
  localStorage.setItem('chemlogTrainingSupervisorLoggedIn', 'true');
  localStorage.setItem('chemlogRole', 'supervisor');
  persistRequestedAccessMode('supervisor');
  localStorage.removeItem(LIFEGUARD_SESSION_KEY);

  const accepted = await enforceAgreementForCurrentUser();
  if (!accepted) {
    const err = new Error('You must accept the user agreement before using PoolPro.');
    err.code = 'agreement/required';
    throw err;
  }
  return userCredential;
};

// ============================================================
// EDITOR NAVIGATION
// ============================================================

window.goToEditor = function () {
  closeDropdownMenus();
  if (!hasPermission('rulesEditor')) {
    alert('Only supervisors can open the Site Editor.');
    return;
  }
  // Build a path that works from any subdirectory (chem/, training/, editor/, root)
  const parts = window.location.pathname.split('/').filter(Boolean);
  // Remove the filename (last element)
  parts.pop();
  // Remove segments that are known subdirectories to find the project root depth
  const subDirs = ['chem', 'training', 'editor', 'main', 'employees', 'testing', 'duties', 'managerial', 'resources', 'operational', 'des', 'inventory', 'todo'];
  const lastPart = parts[parts.length - 1] || '';
  const stepsUp = subDirs.some(d => d.toLowerCase() === lastPart.toLowerCase()) ? 1 : 0;
  const prefix = stepsUp > 0 ? '../' : '';
  navigateWithPoolProFade(prefix + 'Editor/newRules.html');
};

// ============================================================
// TRAINING SETUP NAVIGATION
// ============================================================

window.goToTrainingSetup = function () {
  closeDropdownMenus();
  if (!hasPermission('trainingSetup')) {
    alert('You do not have permission to view Training Setup.');
    return;
  }

  if (window.showSupervisorView) {
    window.showSupervisorView();
  } else {
    // On a different page — flag the intent and navigate to training
    sessionStorage.setItem('trainingIntentAdmin', '1');
    const parts = window.location.pathname.split('/').filter(Boolean);
    parts.pop();
    const subDirs = ['chem', 'Chem', 'training', 'Training', 'editor', 'Editor', 'main', 'Main', 'duties', 'Duties', 'managerial', 'Managerial', 'employees', 'Employees', 'testing', 'Testing', 'resources', 'Resources', 'operational', 'Operational', 'des', 'DES', 'inventory', 'Inventory', 'todo', 'Todo', 'ToDo', 'settings', 'Settings', 'alerts', 'Alerts'];
    const lastPart = parts[parts.length - 1] || '';
    const prefix = subDirs.includes(lastPart) ? '../' : '';
    navigateWithPoolProFade(prefix + 'Training/training.html');
  }
};

// ============================================================
// FEEDBACK MODAL
// ============================================================

window.closeModal = function () {
  const modal = document.getElementById('feedbackModal');
  if (!modal) return;
  const checkboxes = modal.querySelectorAll('.modal-rule-checkbox');
  if (checkboxes.length > 0) {
    const allChecked = Array.from(checkboxes).every(cb => cb.checked);
    if (!allChecked) {
      alert('Please check off each item before closing.');
      return;
    }
  }
  closePoolProModal(modal);
  setTimeout(() => {
    hideSharedModalOverlayIfUnused();
  }, 320);
  const supSection = document.getElementById('supervisorNotifySection');
  if (supSection) supSection.style.display = 'none';
};

function forceCloseFeedbackModal() {
  const modal = document.getElementById('feedbackModal');
  if (!modal) return;
  closePoolProModal(modal, 0);
  delete modal.dataset.submitterName;
  delete modal.dataset.poolName;
  delete modal.dataset.entry;
  delete modal.dataset.majorItems;
  const modalContent = document.getElementById('modalContent');
  if (modalContent) modalContent.innerHTML = '';
  const supSection = document.getElementById('supervisorNotifySection');
  if (supSection) supSection.style.display = 'none';
  hideSharedModalOverlayIfUnused();
}

function resetChemistryFormFields() {
  ['mainPoolPH', 'mainPoolCl', 'secondaryPoolPH', 'secondaryPoolCl'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  ['3', '4', '5'].forEach(n => {
    const ph = document.getElementById(`pool${n}PH`);
    const cl = document.getElementById(`pool${n}Cl`);
    if (ph) ph.value = '';
    if (cl) cl.value = '';
  });
  const poolLocation = document.getElementById('poolLocation');
  if (poolLocation) poolLocation.value = '';
  updateVisiblePoolSections(2);
  updatePoolSectionTitles(null);
  syncChemComparators();
}

window.showSupervisorNotify = function () {
  const section = document.getElementById('supervisorNotifySection');
  if (!section) return;
  // Populate supervisor dropdown from employee data
  const select = document.getElementById('supervisorSelect');
  if (select && select.options.length <= 1) {
    select.innerHTML = '';
    const withPhone = employeesData.filter(e => e.phone);
    if (withPhone.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'No employees with phone numbers found';
      select.appendChild(opt);
    } else {
      withPhone.forEach(e => {
        const opt = document.createElement('option');
        opt.value = e.phone;
        opt.textContent = `${e.firstName || ''} ${e.lastName || ''}`.trim() || e.id;
        select.appendChild(opt);
      });
    }
  }
  section.style.display = 'block';
  // Scroll modal content to show the notify section
  const modal = document.getElementById('feedbackModal');
  if (modal) modal.scrollTop = modal.scrollHeight;
};

window.sendSupervisorNotification = function () {
  const select = document.getElementById('supervisorSelect');
  if (!select) return;
  const selected = Array.from(select.selectedOptions);
  if (selected.length === 0) { alert('Please select at least one supervisor.'); return; }

  const modal = document.getElementById('feedbackModal');
  const submitterName = modal?.dataset.submitterName || 'Unknown';
  const poolName = modal?.dataset.poolName || '';
  const entryStr = modal?.dataset.entry || '{}';
  const majorItems = modal?.dataset.majorItems || '';
  let entry = {};
  try { entry = JSON.parse(entryStr); } catch (_) {}

  // Build notification message
  let msg = `⚠️ POOL CHEMISTRY ALERT ⚠️\n`;
  msg += `Facility: ${poolName}\n`;
  msg += `Submitted by: ${submitterName}\n\n`;
  msg += `Pool readings:\n`;
  const poolFieldPairs = [
    { label: 'Main Pool', ph: 'mainPoolPH', cl: 'mainPoolCl' },
    { label: 'Secondary Pool', ph: 'secondaryPoolPH', cl: 'secondaryPoolCl' },
    { label: 'Pool 3', ph: 'pool3PH', cl: 'pool3Cl' },
    { label: 'Pool 4', ph: 'pool4PH', cl: 'pool4Cl' },
    { label: 'Pool 5', ph: 'pool5PH', cl: 'pool5Cl' },
  ];
  poolFieldPairs.forEach(p => {
    if (entry[p.ph] || entry[p.cl]) {
      msg += `  ${p.label} — pH: ${entry[p.ph] || '—'}, Cl: ${entry[p.cl] || '—'}\n`;
    }
  });
  if (majorItems) {
    msg += `\n⚠️ MAJOR CONCERNS:\n${majorItems}`;
  }

  const names = selected.map(o => o.textContent).join(', ');
  const phones = selected.map(o => o.value).join(', ');
  alert(`Message to ${names} (${phones}):\n\n${msg}\n\n(SMS delivery requires server-side integration.)`);
};

// ============================================================
// POOLS — populate all pool <select> dropdowns
// ============================================================

let poolsCache = [];      // facilities in the markets chosen under Settings > Market (what lists show)
let poolsCacheAll = [];   // every facility, for lookups by id or name

// Settings > Market controls which markets' facilities appear in lists across the site.
// A facility with no market is always shown. No saved choice (or none ticked) shows everything.
function getPoolMarketList(pool) {
  const markets = Array.isArray(pool?.markets) ? pool.markets : (pool?.market ? [pool.market] : []);
  return markets.map((market) => String(market || '').trim()).filter(Boolean);
}

function isPoolInSelectedMarkets(pool) {
  const selected = getSelectedDashboardMarkets();
  if (!selected) return true;
  const markets = getPoolMarketList(pool);
  return !markets.length || markets.some((market) => selected.includes(market));
}

function filterPoolsBySelectedMarkets(pools) {
  return (pools || []).filter(isPoolInSelectedMarkets);
}

// Re-applies Settings > Market to every facility list on the page (no new reads).
function applyMarketVisibilityChange() {
  if (poolsCacheAll.length) populatePoolSelects(poolsCacheAll);
  renderResourcesPageTable();
  window.dispatchEvent(new CustomEvent('poolpro:markets-changed'));
}

// Keeps a saved value selectable when its facility is in a hidden market, so editing a record never drops it.
function setSelectValueKeepingSaved(select, value) {
  if (!select) return;
  const saved = (value || '').toString();
  if (saved && !Array.from(select.options).some((option) => option.value === saved)) {
    const option = document.createElement('option');
    option.value = saved;
    option.textContent = saved;
    option.dataset.savedValue = 'true';
    select.appendChild(option);
  }
  select.value = saved;
}

window.poolproFilterPoolsByMarket = filterPoolsBySelectedMarkets;

// ---- Collapsible page sections (To Do List, Alerts and Reminders) ----
// Markup: .pp-panel or .pp-subpanel > .pp-panel-heading > button.pp-panel-toggle, then .pp-panel-body.
// The "is-collapsed" class folds the section; the arrow beside the title shows the state.
const POOLPRO_PANEL_SELECTOR = '.pp-panel, .pp-subpanel, .pp-section, .pp-card';

// Opens or folds a section; the contents fade at the dropdown menu's speed (0.3s)
function setPoolProPanelOpen(panel, open, { animate = true } = {}) {
  if (!panel) return;
  const toggle = panel.querySelector(':scope > .pp-panel-heading > .pp-panel-toggle, :scope > .pp-panel-toggle');
  const body = panel.querySelector(':scope > .pp-panel-body');
  toggle?.setAttribute('aria-expanded', open ? 'true' : 'false');
  clearTimeout(panel._poolproPanelTimer);
  if (open) {
    const wasClosed = panel.classList.contains('is-collapsed') || panel.classList.contains('is-collapsing');
    panel.classList.remove('is-collapsed', 'is-collapsing');
    if (body && animate && wasClosed) {
      body.classList.remove('pp-fade-out');
      body.classList.add('pp-fade-in');
      body.addEventListener('animationend', () => body.classList.remove('pp-fade-in'), { once: true });
    }
    return;
  }
  if (panel.classList.contains('is-collapsed')) return;
  if (!body || !animate) {
    panel.classList.add('is-collapsed');
    return;
  }
  body.classList.remove('pp-fade-in');
  body.classList.add('pp-fade-out');
  panel.classList.add('is-collapsing');
  panel._poolproPanelTimer = setTimeout(() => {
    panel.classList.remove('is-collapsing');
    panel.classList.add('is-collapsed');
    body.classList.remove('pp-fade-out');
  }, 300);
}
window.poolproSetPanelOpen = setPoolProPanelOpen;

// ---- Fade in / out for custom dropdowns, at the dropdown menu's speed (0.3s) ----
const POOLPRO_FADE_MS = 300;
function poolproFadeToggle(element, show) {
  if (!element) return;
  clearTimeout(element._poolproFadeTimer);
  if (show) {
    element.hidden = false;
    element.classList.remove('pp-fade-out');
    element.classList.add('pp-fade-in');
    element.addEventListener('animationend', () => element.classList.remove('pp-fade-in'), { once: true });
    return;
  }
  if (element.hidden) return;
  element.classList.remove('pp-fade-in');
  element.classList.add('pp-fade-out');
  element._poolproFadeTimer = setTimeout(() => {
    element.hidden = true;
    element.classList.remove('pp-fade-out');
  }, POOLPRO_FADE_MS);
}
window.poolproFadeToggle = poolproFadeToggle;

document.addEventListener('click', (event) => {
  const toggle = event.target.closest?.('.pp-panel-toggle');
  if (!toggle) return;
  const panel = toggle.closest(POOLPRO_PANEL_SELECTOR);
  if (!panel) return;
  event.preventDefault();
  setPoolProPanelOpen(panel, panel.classList.contains('is-collapsed') || panel.classList.contains('is-collapsing'));
});

// ---- Table paging: at most 10 listings per page, with back / page select / forward centered below ----
const POOLPRO_PAGE_SIZE = 10;

function getPoolProPage(items, page, pageSize = POOLPRO_PAGE_SIZE) {
  const list = Array.isArray(items) ? items : [];
  const totalPages = Math.max(1, Math.ceil(list.length / pageSize));
  const current = Math.min(Math.max(1, Number(page) || 1), totalPages);
  return { page: current, totalPages, items: list.slice((current - 1) * pageSize, current * pageSize) };
}

// Fills `host` with the page controls (or empties it when there is only one page)
function renderPoolProPagination(host, page, totalPages, onChange) {
  if (!host) return;
  host.innerHTML = '';
  if (totalPages <= 1) return;
  const row = document.createElement('div');
  row.className = 'emp-pagination-row pp-pagination-row';

  const makeArrow = (label, text, target, enabled) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'emp-pagination-arrow';
    button.textContent = text;
    button.setAttribute('aria-label', label);
    if (enabled) button.addEventListener('click', () => onChange(target));
    else {
      button.style.visibility = 'hidden';
      button.disabled = true;
    }
    return button;
  };

  row.appendChild(makeArrow('Previous page', '←', page - 1, page > 1));
  const select = document.createElement('select');
  select.className = 'training-filter-select emp-pagination-select';
  select.setAttribute('aria-label', 'Page');
  for (let p = 1; p <= totalPages; p++) {
    const option = document.createElement('option');
    option.value = String(p);
    option.textContent = `Page ${p}`;
    if (p === page) option.selected = true;
    select.appendChild(option);
  }
  select.addEventListener('change', () => onChange(Number(select.value)));
  row.appendChild(select);
  row.appendChild(makeArrow('Next page', '→', page + 1, page < totalPages));
  host.appendChild(row);
}

window.poolproGetPage = getPoolProPage;
window.poolproRenderPagination = renderPoolProPagination;

// Build market→pools map, sorted alphabetically within each market
function groupPoolsByMarket(pools) {
  const map = {};
  pools.forEach(pool => {
    // pools have a `markets` array or `market` string from the editor
    const rawMarkets = Array.isArray(pool.markets) ? pool.markets
      : (pool.market ? [pool.market] : []);
    const marketList = rawMarkets.length ? rawMarkets : ['Other'];
    // Use first market as primary grouping key
    const primary = marketList[0];
    if (!map[primary]) map[primary] = [];
    map[primary].push(pool);
  });
  // Sort pools alphabetically within each market
  Object.values(map).forEach(list =>
    list.sort((a, b) => (a.name || '').localeCompare(b.name || ''))
  );
  // Return markets sorted alphabetically
  return Object.keys(map).sort().map(m => ({ market: m, pools: map[m] }));
}

function getPreferredFacilityName() {
  return sessionStorage.getItem('chemlogSelectedFacilityName') || sessionStorage.getItem('chemlogEmployeeHomePool') || '';
}

function autoSelectFacility(select) {
  if (select.value) return;
  const preferred = getPreferredFacilityName();
  if (!preferred) return;
  const match = Array.from(select.options).find(o => o.textContent.trim() === preferred);
  if (match) select.value = match.value;
}

function wireFacilityPersist(select) {
  if (select.dataset.facilityPersistWired) return;
  select.dataset.facilityPersistWired = 'true';
  select.addEventListener('change', () => {
    const opt = select.options[select.selectedIndex];
    if (opt?.value) sessionStorage.setItem('chemlogSelectedFacilityName', opt.textContent.trim());
  });
}

function populatePoolSelects(pools) {
  poolsCacheAll = pools || [];
  pools = filterPoolsBySelectedMarkets(poolsCacheAll);
  poolsCache = pools;
  window._allPools = poolsCacheAll;
  window._poolsForDuties = pools; // expose for duties.js (market-filtered)
  window.dispatchEvent(new CustomEvent('poolpro:pools-ready', {
    detail: { pools: poolsCache },
  }));
  setupAlertReminderFacilityExclusionSelect?.();
  const groups = groupPoolsByMarket(pools);

  // Chemistry form pool select — grouped by market, value = pool.id
  const locationSelect = document.getElementById('poolLocation');
  if (locationSelect) {
    const current = locationSelect.value;
    // Keep only the first placeholder option
    while (locationSelect.options.length > 1) locationSelect.remove(1);
    // Remove any existing optgroups
    Array.from(locationSelect.querySelectorAll('optgroup')).forEach(g => g.remove());

    groups.forEach(({ market, pools: mPools }) => {
      const group = document.createElement('optgroup');
      group.label = market;
      mPools.forEach(pool => {
        const opt = document.createElement('option');
        opt.value = pool.id;
        opt.textContent = pool.name || pool.id;
        group.appendChild(opt);
      });
      locationSelect.appendChild(group);
    });
    if (current) locationSelect.value = current;
    autoSelectFacility(locationSelect);
    wireFacilityPersist(locationSelect);
  }

  // Dashboard pool filter — flat list, value = pool.name
  const poolFilter = document.getElementById('poolFilter');
  if (poolFilter) {
    const current = poolFilter.value;
    while (poolFilter.options.length > 1) poolFilter.remove(1);
    Array.from(poolFilter.querySelectorAll('optgroup')).forEach(g => g.remove());
    if (poolFilter.options.length === 0) {
      const allOpt = document.createElement('option');
      allOpt.value = '';
      allOpt.textContent = 'All Pools';
      poolFilter.appendChild(allOpt);
    } else {
      poolFilter.options[0].textContent = 'All Pools';
    }
    groups.forEach(({ market, pools: mPools }) => {
      const group = document.createElement('optgroup');
      group.label = market;
      mPools.forEach(pool => {
        const opt = document.createElement('option');
        opt.value = pool.name || pool.id;
        opt.textContent = pool.name || pool.id;
        group.appendChild(opt);
      });
      poolFilter.appendChild(group);
    });
    if (current) poolFilter.value = current;
  }

  // Training signup home pool — grouped by market, value = pool.name
  const guardPool = document.getElementById('guardPool');
  if (guardPool) {
    const current = guardPool.value;
    while (guardPool.options.length > 1) guardPool.remove(1);
    Array.from(guardPool.querySelectorAll('optgroup')).forEach(g => g.remove());
    groups.forEach(({ market, pools: mPools }) => {
      const group = document.createElement('optgroup');
      group.label = market;
      mPools.forEach(pool => {
        const opt = document.createElement('option');
        opt.value = pool.name || pool.id;
        opt.textContent = pool.name || pool.id;
        group.appendChild(opt);
      });
      guardPool.appendChild(group);
    });
    if (current) guardPool.value = current;
  }

  // Attendance roster Home Pool select — grouped by market, value = pool.name
  const attendanceHomePool = document.getElementById('attendanceAddHomePool');
  if (attendanceHomePool && attendanceHomePool.tagName === 'SELECT') {
    const current = attendanceHomePool.value;
    while (attendanceHomePool.options.length > 1) attendanceHomePool.remove(1);
    Array.from(attendanceHomePool.querySelectorAll('optgroup')).forEach(g => g.remove());
    groups.forEach(({ market, pools: mPools }) => {
      const group = document.createElement('optgroup');
      group.label = market;
      mPools.forEach(pool => {
        const opt = document.createElement('option');
        opt.value = pool.name || pool.id;
        opt.textContent = pool.name || pool.id;
        group.appendChild(opt);
      });
      attendanceHomePool.appendChild(group);
    });
    if (current) attendanceHomePool.value = current;
    // Placeholder styling: grey when no value selected
    function syncPlaceholder() {
      attendanceHomePool.classList.toggle('is-placeholder', !attendanceHomePool.value);
    }
    syncPlaceholder();
    attendanceHomePool.removeEventListener('change', syncPlaceholder);
    attendanceHomePool.addEventListener('change', syncPlaceholder);
  }

  // Employee home pool select — grouped by market, value = pool.name
  const employeeHomePoolSelect = document.getElementById('employeeHomePoolInput');
  if (employeeHomePoolSelect) {
    const current = employeeHomePoolSelect.value;
    while (employeeHomePoolSelect.options.length > 1) employeeHomePoolSelect.remove(1);
    Array.from(employeeHomePoolSelect.querySelectorAll('optgroup')).forEach(g => g.remove());
    groups.forEach(({ market, pools: mPools }) => {
      const group = document.createElement('optgroup');
      group.label = market;
      mPools.forEach(pool => {
        const opt = document.createElement('option');
        opt.value = pool.name || pool.id;
        opt.textContent = pool.name || pool.id;
        group.appendChild(opt);
      });
      employeeHomePoolSelect.appendChild(group);
    });
    if (current) employeeHomePoolSelect.value = current;
  }

  // Training admin pool select — grouped by market, value = pool.name
  const trainingPoolSelect = document.getElementById('trainingPoolSelect');
  if (trainingPoolSelect) {
    const current = trainingPoolSelect.value;
    while (trainingPoolSelect.options.length > 1) trainingPoolSelect.remove(1);
    Array.from(trainingPoolSelect.querySelectorAll('optgroup')).forEach(g => g.remove());
    groups.forEach(({ market, pools: mPools }) => {
      const group = document.createElement('optgroup');
      group.label = market;
      mPools.forEach(pool => {
        const opt = document.createElement('option');
        opt.value = pool.name || pool.id;
        opt.textContent = pool.name || pool.id;
        group.appendChild(opt);
      });
      trainingPoolSelect.appendChild(group);
    });
    if (current) trainingPoolSelect.value = current;
  }

  // Duties page pool select — grouped by market, value = pool.name
  const dutiesPool = document.getElementById('dutiesPool');
  if (dutiesPool) {
    const current = dutiesPool.value;
    while (dutiesPool.options.length > 1) dutiesPool.remove(1);
    Array.from(dutiesPool.querySelectorAll('optgroup')).forEach(g => g.remove());
    groups.forEach(({ market, pools: mPools }) => {
      const group = document.createElement('optgroup');
      group.label = market;
      mPools.forEach(pool => {
        const opt = document.createElement('option');
        opt.value = pool.name || pool.id;
        opt.textContent = pool.name || pool.id;
        group.appendChild(opt);
      });
      dutiesPool.appendChild(group);
    });
    if (current) dutiesPool.value = current;
    autoSelectFacility(dutiesPool);
    wireFacilityPersist(dutiesPool);
  }

  // DES Pre-Inspection facility select — grouped by market, value = pool.name
  const desPoolSelect = document.getElementById('desPoolSelect');
  if (desPoolSelect) {
    const current = desPoolSelect.value;
    while (desPoolSelect.options.length > 1) desPoolSelect.remove(1);
    Array.from(desPoolSelect.querySelectorAll('optgroup')).forEach(g => g.remove());
    groups.forEach(({ market, pools: mPools }) => {
      const group = document.createElement('optgroup');
      group.label = market;
      mPools.forEach(pool => {
        const opt = document.createElement('option');
        opt.value = pool.name || pool.id;
        opt.textContent = pool.name || pool.id;
        group.appendChild(opt);
      });
      desPoolSelect.appendChild(group);
    });
    if (current) desPoolSelect.value = current;
    autoSelectFacility(desPoolSelect);
    wireFacilityPersist(desPoolSelect);
  }

  // Operational Status page facility select — grouped by market, value = pool.id
  const operationalPool = document.getElementById('operationalPoolLocation');
  if (operationalPool) {
    const current = operationalPool.value;
    while (operationalPool.options.length > 1) operationalPool.remove(1);
    Array.from(operationalPool.querySelectorAll('optgroup')).forEach(g => g.remove());
    groups.forEach(({ market, pools: mPools }) => {
      const group = document.createElement('optgroup');
      group.label = market;
      mPools.forEach(pool => {
        const opt = document.createElement('option');
        opt.value = pool.id;
        opt.textContent = pool.name || pool.id;
        group.appendChild(opt);
      });
      operationalPool.appendChild(group);
    });
    if (current) operationalPool.value = current;
    autoSelectFacility(operationalPool);
    wireFacilityPersist(operationalPool);
    renderOperationalStatusLog();
  }

  // Refresh employee pool filter options when pools update
  populateEmployeePoolFilter(employeeMarketFilter);
  refreshResourceControls();
  renderResourcesPageTable();

  const dashboard = document.getElementById('supervisorDashboard');
  if (dashboard?.classList.contains('show') && canAccessPoolChemistryDashboard()) {
    renderActiveDashboardTab().catch((err) => {
      console.error('[PoolPro] Unable to render dashboard tab:', err);
    });
  }
}

// ============================================================
// AUTH HELPERS
// ============================================================

const SITE_DEVELOPER_EMAIL = 'samaharmon@icloud.com';
const ACCESS_MODE_STORAGE_KEY = 'poolproAccessMode';
const ROLE_PERMISSIONS_STORAGE_KEY = 'poolproRolePermissionsProfile';
const ROLE_PERMISSIONS_DOC_ID = 'rolesPermissions';
const DELETE_AUTH_USER_FUNCTION_URL = 'https://us-central1-chemlog-43c08.cloudfunctions.net/deleteAuthUserByEmail';
const ROLE_DEFINITIONS = [
  { key: 'lifeguard', label: 'Lifeguard' },
  { key: 'attendant', label: 'Pool Attendant' },
  { key: 'swimCoach', label: 'Swim Coach' },
  { key: 'poolManager', label: 'Pool Manager' },
  { key: 'supervisor', label: 'Supervisor' },
];
const ROLE_KEY_ALIASES = {
  lifeguard: 'lifeguard',
  'life guard': 'lifeguard',
  attendant: 'attendant',
  'gate attendant': 'attendant',
  gate: 'attendant',
  'pool attendant': 'attendant',
  swimcoach: 'swimCoach',
  'swim coach': 'swimCoach',
  coach: 'swimCoach',
  manager: 'poolManager',
  poolmanager: 'poolManager',
  'pool manager': 'poolManager',
  supervisor: 'supervisor',
};
const PERMISSION_DEFINITIONS = [
  { key: 'poolChemistryLog', label: 'Pool Chemistry Log' },
  { key: 'trainingSignup', label: 'Training Signup' },
  { key: 'cleanlinessReport', label: 'Opening and Closing Reports' },
  { key: 'desLogbooks', label: 'DES Logbook Report' },
  { key: 'managerialReport', label: 'Chemical Inventory Log' },
  { key: 'operationalStatusLog', label: 'Facility Maintenance Log' },
  { key: 'inventory', label: 'Inventory' },
  { key: 'todoList', label: 'To Do List' },
  { key: 'resources', label: 'Resources' },
  { key: 'desPreInspection', label: 'DES Pre-Inspection' },
  { key: 'poolChemistryDashboard', label: 'Pool Chemistry Dashboard' },
  { key: 'trainingSetup', label: 'Training Setup' },
  { key: 'performanceTracking', label: 'Performance Dashboard' },
  { key: 'auditingForms', label: 'Audits' },
  { key: 'rulesEditor', label: 'Site Editor' },
  { key: 'settings', label: 'Settings' },
];
const ROLE_DEFAULT_PERMISSIONS = {
  lifeguard: {
    poolChemistryLog: true,
    trainingSignup: true,
    cleanlinessReport: true,
    desLogbooks: false,
    managerialReport: false,
    operationalStatusLog: true,
    inventory: true,
    todoList: true,
    resources: true,
    desPreInspection: false,
    poolChemistryDashboard: false,
    trainingSetup: false,
    performanceTracking: false,
    auditingForms: false,
    rulesEditor: false,
    settings: true,
  },
  attendant: {
    poolChemistryLog: true,
    trainingSignup: false,
    cleanlinessReport: false,
    desLogbooks: true,
    managerialReport: false,
    operationalStatusLog: true,
    inventory: true,
    todoList: true,
    resources: true,
    desPreInspection: false,
    poolChemistryDashboard: false,
    trainingSetup: false,
    performanceTracking: false,
    auditingForms: false,
    rulesEditor: false,
    settings: true,
  },
  // Swim coaches: Training Signup and Settings (Account Management) only
  swimCoach: {
    poolChemistryLog: false,
    trainingSignup: true,
    cleanlinessReport: false,
    desLogbooks: false,
    managerialReport: false,
    operationalStatusLog: false,
    inventory: false,
    todoList: false,
    resources: false,
    desPreInspection: false,
    poolChemistryDashboard: false,
    trainingSetup: false,
    performanceTracking: false,
    auditingForms: false,
    rulesEditor: false,
    settings: true,
  },
  poolManager: {
    poolChemistryLog: true,
    trainingSignup: true,
    cleanlinessReport: true,
    desLogbooks: false,
    managerialReport: true,
    operationalStatusLog: true,
    inventory: true,
    todoList: true,
    resources: true,
    desPreInspection: true,
    poolChemistryDashboard: false,
    trainingSetup: false,
    performanceTracking: false,
    auditingForms: false,
    rulesEditor: false,
    settings: true,
  },
  supervisor: Object.fromEntries(PERMISSION_DEFINITIONS.map(({ key }) => [key, true])),
};
let rolesPermissionsData = {
  roles: Object.fromEntries(ROLE_DEFINITIONS.map(({ key }) => [key, []])),
  permissions: ROLE_DEFAULT_PERMISSIONS,
  individualPermissions: {},
};

function normalizeIdentityKey(value) {
  return (value || '').toString().trim().toLowerCase();
}

function timestampToMillis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.toDate === 'function') return value.toDate().getTime();
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

function normalizeAccessMode(value) {
  const mode = (value || '').toString().trim().toLowerCase();
  return ['attendant', 'lifeguard', 'coach', 'manager', 'supervisor'].includes(mode) ? mode : '';
}

function getRoleKeyForAccessMode(accessMode) {
  if (accessMode === 'manager') return 'poolManager';
  if (accessMode === 'attendant') return 'attendant';
  if (accessMode === 'coach') return 'swimCoach';
  if (accessMode === 'supervisor') return 'supervisor';
  return 'lifeguard';
}

function normalizeRoleKey(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const direct = ROLE_DEFINITIONS.find(({ key }) => key === raw)?.key;
  if (direct) return direct;
  const lookup = raw
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return ROLE_KEY_ALIASES[lookup] || '';
}

function normalizeEmployeeRoleKeys(source = {}) {
  const roles = [];
  const addRole = (roleValue) => {
    const roleKey = normalizeRoleKey(roleValue);
    if (roleKey && !roles.includes(roleKey)) roles.push(roleKey);
  };

  if (Array.isArray(source.roles)) {
    source.roles.forEach(addRole);
  } else if (typeof source.roles === 'string') {
    source.roles.split(',').forEach(addRole);
  }
  addRole(source.role);
  return roles;
}

function getRoleLabel(roleKey) {
  const normalized = normalizeRoleKey(roleKey);
  return ROLE_DEFINITIONS.find((entry) => entry.key === normalized)?.label || String(roleKey || '').trim();
}

function getRequestedAccessMode() {
  if (hasFreshSupervisorToken()) return 'supervisor';
  try {
    const storedMode = normalizeAccessMode(
      sessionStorage.getItem(ACCESS_MODE_STORAGE_KEY) ||
      localStorage.getItem(ACCESS_MODE_STORAGE_KEY)
    );
    if (storedMode && storedMode !== 'supervisor') return storedMode;
  } catch (_) { /* ignore */ }
  return 'lifeguard';
}

function persistRequestedAccessMode(mode) {
  const normalized = normalizeAccessMode(mode) || 'lifeguard';
  try {
    sessionStorage.setItem(ACCESS_MODE_STORAGE_KEY, normalized);
    localStorage.setItem(ACCESS_MODE_STORAGE_KEY, normalized);
  } catch (_) { /* ignore */ }
  return normalized;
}

function clearRequestedAccessMode() {
  try {
    sessionStorage.removeItem(ACCESS_MODE_STORAGE_KEY);
    localStorage.removeItem(ACCESS_MODE_STORAGE_KEY);
  } catch (_) { /* ignore */ }
}

function getEmployeeRoleKey(employee) {
  const normalized = normalizeEmployeeRecord(employee || {});
  return normalizeIdentityKey(normalized.email || normalized.id || normalized.username);
}

function getEmployeeIdentityKeys(employee = {}) {
  const normalized = normalizeEmployeeRecord(employee || {});
  return [
    normalized.email,
    normalized.id,
    normalized.username,
    normalized.employeeId,
  ].map(normalizeIdentityKey).filter(Boolean);
}

function getPermissionRoleKeysForEmployee(employee = {}) {
  const employeeKeys = new Set(getEmployeeIdentityKeys(employee));
  if (!employeeKeys.size) return [];
  return ROLE_DEFINITIONS
    .filter(({ key }) => (rolesPermissionsData.roles?.[key] || [])
      .map(normalizeIdentityKey)
      .some((memberKey) => employeeKeys.has(memberKey)))
    .map(({ key }) => key);
}

function getResolvedEmployeeRoleKeys(employee = {}) {
  return [
    ...getPermissionRoleKeysForEmployee(employee),
    ...normalizeEmployeeRoleKeys(employee),
  ].filter((roleKey, index, roleKeys) => roleKey && roleKeys.indexOf(roleKey) === index);
}

function formatEmployeeRoles(employee = {}) {
  if (isAdminIdentity(normalizeEmployeeRecord(employee))) return ADMIN_ROLE_LABEL;
  return getResolvedEmployeeRoleKeys(employee)
    .map(getRoleLabel)
    .filter(Boolean)
    .join(', ');
}

function getCurrentIdentityKeys() {
  restoreLifeguardSessionFromLocalStorage();
  const keys = [
    auth.currentUser?.email,
    getStoredSupervisorEmail(),
    sessionStorage.getItem('chemlogEmployeeEmail'),
    sessionStorage.getItem('chemlogEmployeeId'),
    sessionStorage.getItem('chemlogEmployeeUsername'),
  ].map(normalizeIdentityKey).filter(Boolean);
  return [...new Set(keys)];
}

function normalizeRolesPermissionsData(data = {}) {
  const roles = data.roles || {};
  const permissions = data.permissions || {};
  const individual = data.individualPermissions || {};
  const normalizedIndividual = Object.fromEntries(Object.entries(individual).map(([key, value]) => {
    const permissionOverrides = {};
    PERMISSION_DEFINITIONS.forEach(({ key: permissionKey }) => {
      if (Object.prototype.hasOwnProperty.call(value || {}, permissionKey)) {
        permissionOverrides[permissionKey] = !!value[permissionKey];
      }
    });
    return [normalizeIdentityKey(key), permissionOverrides];
  }));
  return {
    roles: Object.fromEntries(ROLE_DEFINITIONS.map(({ key }) => [
      key,
      Array.isArray(roles[key]) ? roles[key].map(normalizeIdentityKey).filter(Boolean) : [],
    ])),
    permissions: Object.fromEntries(ROLE_DEFINITIONS.map(({ key }) => [
      key,
      normalizePermissionMap(permissions[key], key),
    ])),
    individualPermissions: normalizedIndividual,
  };
}

// Permissions only a supervisor may ever hold (the Site Editor). Other roles can't be given them.
const SUPERVISOR_ONLY_PERMISSIONS = new Set(['rulesEditor']);

function isPermissionLockedForRole(roleKey, permissionKey) {
  return SUPERVISOR_ONLY_PERMISSIONS.has(permissionKey) && roleKey !== 'supervisor';
}

function normalizePermissionMap(source = {}, roleKey = '') {
  const defaults = ROLE_DEFAULT_PERMISSIONS[roleKey] || {};
  const legacyKeys = new Set(['poolChemistryDashboard', 'managerialReport', 'desPreInspection']);
  const hasExpandedPermissionShape = PERMISSION_DEFINITIONS.some(({ key }) =>
    !legacyKeys.has(key) && Object.prototype.hasOwnProperty.call(source || {}, key)
  );
  if (roleKey === 'supervisor' && !hasExpandedPermissionShape) {
    return { ...defaults };
  }
  return Object.fromEntries(PERMISSION_DEFINITIONS.map(({ key }) => [
    key,
    isPermissionLockedForRole(roleKey, key)
      ? false
      : (Object.prototype.hasOwnProperty.call(source || {}, key) ? !!source[key] : !!defaults[key]),
  ]));
}

function applyIndividualPermissionOverrides(permissions, keys) {
  const merged = { ...permissions };
  PERMISSION_DEFINITIONS.forEach(({ key: permissionKey }) => {
    const overrides = Array.from(keys || [])
      .map((identityKey) => rolesPermissionsData.individualPermissions?.[identityKey])
      .filter((individual) => Object.prototype.hasOwnProperty.call(individual || {}, permissionKey))
      .map((individual) => !!individual[permissionKey]);
    if (overrides.includes(false)) {
      merged[permissionKey] = false;
    } else if (overrides.includes(true)) {
      merged[permissionKey] = true;
    }
  });
  return merged;
}

// Mirrors the home page's sign-in rules: which access modes (logins) an identity may use.
function isAccessModeAllowedForKeys(mode, keys = []) {
  const requestedMode = normalizeAccessMode(mode) || 'lifeguard';
  const normalizedKeys = (keys || []).map(normalizeIdentityKey).filter(Boolean);
  if (normalizedKeys.includes(SITE_DEVELOPER_EMAIL)) return true;
  const supervisorMember = hasRoleMembershipForKeys(normalizedKeys, 'supervisor');
  const managerMember = hasRoleMembershipForKeys(normalizedKeys, 'poolManager');
  if (requestedMode === 'supervisor') return supervisorMember;
  if (requestedMode === 'manager') {
    const permissions = getEffectiveRolePermissionsForKeys(normalizedKeys);
    return supervisorMember || managerMember || !!(permissions.managerialReport || permissions.desPreInspection);
  }
  if (requestedMode === 'attendant') {
    return supervisorMember || managerMember || hasRoleMembershipForKeys(normalizedKeys, 'attendant');
  }
  if (requestedMode === 'coach') {
    return supervisorMember || hasRoleMembershipForKeys(normalizedKeys, 'swimCoach');
  }
  const explicitRole = ROLE_DEFINITIONS.some(({ key }) => hasRoleMembershipForKeys(normalizedKeys, key));
  return supervisorMember || managerMember || hasRoleMembershipForKeys(normalizedKeys, 'lifeguard') || !explicitRole;
}

const ACCESS_MODE_RANK = { supervisor: 3, manager: 2, lifeguard: 1, attendant: 1, coach: 1 };

// A stored access mode is only honored if this person actually holds that role;
// otherwise fall back to the highest mode they do hold (never a higher one).
function resolveAllowedAccessMode(accessMode, keys) {
  const requested = normalizeAccessMode(accessMode) || 'lifeguard';
  if (!rolesPermissionsLoaded || isAccessModeAllowedForKeys(requested, keys)) return requested;
  const fallback = ['manager', 'lifeguard', 'attendant', 'coach']
    .filter((mode) => mode !== requested && ACCESS_MODE_RANK[mode] <= ACCESS_MODE_RANK[requested])
    .find((mode) => isAccessModeAllowedForKeys(mode, keys));
  return fallback || null;
}

function getPermissionsForAccessMode(accessMode, keys = getCurrentIdentityKeys()) {
  const allowedMode = resolveAllowedAccessMode(accessMode, keys);
  if (!allowedMode) return Object.fromEntries(PERMISSION_DEFINITIONS.map(({ key }) => [key, false]));
  const roleKey = getRoleKeyForAccessMode(allowedMode);
  const base = normalizePermissionMap(rolesPermissionsData.permissions?.[roleKey], roleKey);
  const merged = applyIndividualPermissionOverrides(base, new Set((keys || []).map(normalizeIdentityKey).filter(Boolean)));
  SUPERVISOR_ONLY_PERMISSIONS.forEach((permissionKey) => {
    if (isPermissionLockedForRole(roleKey, permissionKey)) merged[permissionKey] = false;
  });
  return merged;
}

function getEffectiveRolePermissionsForKeys(keys) {
  const normalizedKeys = new Set((keys || []).map(normalizeIdentityKey).filter(Boolean));
  const effective = Object.fromEntries(PERMISSION_DEFINITIONS.map(({ key }) => [key, false]));
  ROLE_DEFINITIONS.forEach(({ key }) => {
    const members = rolesPermissionsData.roles[key] || [];
    if (!members.some((memberKey) => normalizedKeys.has(memberKey))) return;
    PERMISSION_DEFINITIONS.forEach(({ key: permissionKey }) => {
      if (rolesPermissionsData.permissions[key]?.[permissionKey]) {
        effective[permissionKey] = true;
      }
    });
  });
  PERMISSION_DEFINITIONS.forEach(({ key: permissionKey }) => {
    const overrides = Array.from(normalizedKeys)
      .map((identityKey) => rolesPermissionsData.individualPermissions?.[identityKey])
      .filter((individual) => Object.prototype.hasOwnProperty.call(individual || {}, permissionKey))
      .map((individual) => !!individual[permissionKey]);
    if (overrides.includes(false)) {
      effective[permissionKey] = false;
    } else if (overrides.includes(true)) {
      effective[permissionKey] = true;
    }
  });
  return effective;
}

function hasRoleMembershipForKeys(keys, roleKey) {
  const normalizedKeys = new Set((keys || []).map(normalizeIdentityKey).filter(Boolean));
  return (rolesPermissionsData.roles?.[roleKey] || []).some((memberKey) => normalizedKeys.has(memberKey));
}

function isDeveloperUser() {
  return getCurrentIdentityKeys().includes(SITE_DEVELOPER_EMAIL);
}

// The Admin role belongs only to the site developer's account (SITE_DEVELOPER_EMAIL). It is not
// one of the assignable roles, so no one else can be given it. The admin's sign-up/login details
// are left out of the Settings tables for everyone else.
const ADMIN_ROLE_LABEL = 'Admin';

function isAdminIdentity(record) {
  if (!record) return false;
  if (typeof record === 'string') return normalizeIdentityKey(record) === SITE_DEVELOPER_EMAIL;
  return [record.email, record.id, record.memberKey]
    .map(normalizeIdentityKey)
    .includes(SITE_DEVELOPER_EMAIL);
}

// Whether an employee/account row may be listed for the person viewing Settings
function isVisibleToCurrentViewer(record) {
  return !isAdminIdentity(record) || isDeveloperUser();
}

// The signed-in person's role names, for Account Management ("Your role: ...")
function getCurrentUserRoleText() {
  if (isDeveloperUser()) return ADMIN_ROLE_LABEL;
  const keys = getCurrentIdentityKeys();
  const roleKeys = ROLE_DEFINITIONS.filter(({ key }) => hasRoleMembershipForKeys(keys, key)).map(({ key }) => key);
  if (!roleKeys.length) {
    const employee = (employeesData || []).map(normalizeEmployeeRecord)
      .find((emp) => [emp.email, emp.id, emp.username].map(normalizeIdentityKey).some((k) => k && keys.includes(k)));
    if (employee) roleKeys.push(...getResolvedEmployeeRoleKeys(employee));
  }
  return [...new Set(roleKeys)].map(getRoleLabel).filter(Boolean).join(', ');
}

function getCurrentAccessProfile() {
  const keys = getCurrentIdentityKeys();
  const accessMode = getRequestedAccessMode();
  const permissions = getPermissionsForAccessMode(accessMode, keys);
  return {
    isDeveloper: isDeveloperUser(),
    accessMode,
    permissions,
  };
}

function cacheCurrentAccessProfile() {
  try {
    localStorage.setItem(ROLE_PERMISSIONS_STORAGE_KEY, JSON.stringify(getCurrentAccessProfile()));
  } catch (_) { /* ignore */ }
}

function readCachedAccessProfile() {
  try {
    return JSON.parse(localStorage.getItem(ROLE_PERMISSIONS_STORAGE_KEY) || 'null') || null;
  } catch (_) {
    return null;
  }
}

async function loadRolesPermissions() {
  try {
    const snap = await getDoc(doc(db, 'settings', ROLE_PERMISSIONS_DOC_ID));
    rolesPermissionsData = normalizeRolesPermissionsData(snap.exists() ? snap.data() : {});
    rolesPermissionsLoaded = true;
  } catch (err) {
    console.error('[PoolPro] Error loading roles and permissions:', err);
    rolesPermissionsData = normalizeRolesPermissionsData({});
  }
  cacheCurrentAccessProfile();
  window.setupDropdownVisibility?.();
  applyDashboardAccessMode();
  enforceDesPreInspectionAccess();
  enforceCurrentPageAccess();
  renderEmployeesTable();
  renderUnverifiedAccountsTable();
  renderRolesPermissionsSettings();
  ensureResourcesPageEditor();
  return rolesPermissionsData;
}

async function saveRolesPermissions() {
  rolesPermissionsData = normalizeRolesPermissionsData(rolesPermissionsData);
  await setDoc(doc(db, 'settings', ROLE_PERMISSIONS_DOC_ID), rolesPermissionsData, { merge: false });
  cacheCurrentAccessProfile();
  window.setupDropdownVisibility?.();
  applyDashboardAccessMode();
  enforceDesPreInspectionAccess();
  enforceCurrentPageAccess();
  renderEmployeesTable();
  renderUnverifiedAccountsTable();
}

function hasPermission(permissionKey) {
  // The Site Editor needs a current supervisor sign-in, whatever the saved permissions say
  if (SUPERVISOR_ONLY_PERMISSIONS.has(permissionKey) && !isSupervisor()) return false;
  const accessMode = getRequestedAccessMode();
  const live = getCurrentAccessProfile();
  if (Object.prototype.hasOwnProperty.call(live.permissions || {}, permissionKey)) {
    return !!live.permissions[permissionKey];
  }
  const cached = readCachedAccessProfile();
  return !!cached?.permissions?.[permissionKey];
}

window.poolProHasPermission = hasPermission;

function canAccessPoolChemistryDashboard() {
  return hasPermission('poolChemistryDashboard');
}

function canAccessManagerialReport() {
  return hasPermission('managerialReport');
}

function canAccessDesPreInspection() {
  return hasPermission('desPreInspection');
}

window.poolProCanAccessManagerialReport = canAccessManagerialReport;
window.poolProCanAccessDesPreInspection = canAccessDesPreInspection;

function canAccessPage(permissionKey) {
  return !permissionKey || hasPermission(permissionKey);
}

const NAV_PERMISSION_MAP = {
  chem: 'poolChemistryLog',
  'training-signup': 'trainingSignup',
  duties: 'cleanlinessReport',
  'des-logbooks': 'desLogbooks',
  'managerial-report': 'managerialReport',
  'operational-status': 'operationalStatusLog',
  inventory: 'inventory',
  'todo-list': 'todoList',
  resources: 'resources',
  'des-pre-inspection': 'desPreInspection',
  dashboard: 'poolChemistryDashboard',
  'training-setup': 'trainingSetup',
  employees: 'performanceTracking',
  testing: 'auditingForms',
  'site-editor': 'rulesEditor',
  settings: 'settings',
  'lifeguard-settings': 'settings',
};

function getCurrentPagePermissionKey() {
  const path = window.location.pathname;
  if (/\/chem\/chem\.html$/i.test(path)) {
    return window.location.hash === '#supervisorDashboard' ? 'poolChemistryDashboard' : 'poolChemistryLog';
  }
  if (/\/Training\/training\.html$/i.test(path) || /\/training\/training\.html$/i.test(path)) return 'trainingSignup';
  if (/\/duties\/duties\.html$/i.test(path)) return 'cleanlinessReport';
  if (/\/des-logbooks\/des-logbooks\.html$/i.test(path)) return 'desLogbooks';
  if (/\/managerial\/managerial\.html$/i.test(path)) return 'managerialReport';
  if (/\/operational\/operational\.html$/i.test(path)) return 'operationalStatusLog';
  if (/\/inventory\/inventory\.html$/i.test(path)) return 'inventory';
  if (/\/todo\/todo\.html$/i.test(path)) return 'todoList';
  if (/\/resources\/resources\.html$/i.test(path)) return 'resources';
  if (/\/des\/des\.html$/i.test(path)) return 'desPreInspection';
  if (/\/employees\/employees\.html$/i.test(path)) return 'performanceTracking';
  if (/\/testing\/testing\.html$/i.test(path)) return 'auditingForms';
  if (/\/Editor\/newRules\.html$/i.test(path) || /\/editor\/newRules\.html$/i.test(path)) return 'rulesEditor';
  if (/\/settings\/settings\.html$/i.test(path)) return 'settings';
  return '';
}

function pageTitleForPermission(permissionKey) {
  return PERMISSION_DEFINITIONS.find(({ key }) => key === permissionKey)?.label || 'This page';
}

function enforceCurrentPageAccess() {
  const permissionKey = getCurrentPagePermissionKey();
  if (permissionKey && hasExpiredLifeguardSessionMarker() && !hasActivePoolProSession()) {
    maybeShowCurrentPageLoginModal();
    return;
  }
  if (!permissionKey || canAccessPage(permissionKey)) return;
  const title = pageTitleForPermission(permissionKey);
  const container = document.querySelector('.container, .settings-page-body') || document.querySelector('main') || document.body;
  container.innerHTML = `
    <h2 class="page-content-title">${escapeHtml(title)}</h2>
    <div class="form-container">
      <div class="section">
        <h2>Access Required</h2>
        <p>You do not have permission to view ${escapeHtml(title)}.</p>
      </div>
    </div>
  `;
}

// The Alerts and Reminders page is for supervisors only.
function enforceAlertsRemindersPageAccess() {
  if (!isAlertsRemindersPage()) return;
  const host = document.getElementById('alertsRemindersPageHost');
  if (!host) return;
  if (isSupervisor()) {
    host.querySelector('.alerts-access-required')?.remove();
    if (!document.getElementById('alertsRemindersSettings')) {
      ensureAlertsRemindersSettingsSection();
      if (alertsRemindersLoaded) renderAlertsReminderLists();
    }
    return;
  }
  document.getElementById('alertsRemindersSettings')?.remove();
  if (host.querySelector('.alerts-access-required')) return;
  host.innerHTML = `
    <div class="section alerts-access-required">
      <h2>Access Required</h2>
      <p>Only supervisors can view Alerts and Reminders.</p>
    </div>
  `;
}

function isDesPreInspectionPage() {
  return /\/des\/des\.html$/i.test(window.location.pathname);
}

function enforceDesPreInspectionAccess() {
  if (!isDesPreInspectionPage()) return;
  const allowed = canAccessDesPreInspection();
  document.body.classList.toggle('des-access-denied', !allowed);
  const container = document.querySelector('.container');
  if (!container) return;
  if (!allowed) {
    container.innerHTML = `
      <h2 class="page-content-title">DES Pre-Inspection</h2>
      <div class="form-container">
        <div class="section">
          <h2>Access Required</h2>
          <p>You do not have permission to view the DES Pre-Inspection form.</p>
        </div>
      </div>
    `;
  }
}

function isLifeguardSession() {
  try {
    restoreLifeguardSessionFromLocalStorage();
    const role = sessionStorage.getItem('chemlogRole') || localStorage.getItem('chemlogRole');
    const email = sessionStorage.getItem('chemlogEmployeeEmail') || sessionStorage.getItem('chemlogEmployeeId');
    const username = sessionStorage.getItem('chemlogEmployeeUsername');
    return role === 'lifeguard' && !!(email || username);
  } catch (_) {
    return false;
  }
}

function isSupervisor() {
  return hasFreshSupervisorToken();
}

const IMPORTANT_UPDATES_NOTICE_CONFIG = {
  enabled: false,
  storageKey: 'poolproImportantUpdatesNoticeDismissed_v2',
  title: '',
  items: [],
  endAt: null,
};

function isImportantUpdatesNoticeActive() {
  const config = IMPORTANT_UPDATES_NOTICE_CONFIG;
  if (!config.enabled || !Array.isArray(config.items) || !config.items.length) return false;
  if (!config.endAt) return true;
  const endAt = config.endAt instanceof Date ? config.endAt : new Date(config.endAt);
  return !Number.isNaN(endAt.getTime()) && Date.now() < endAt.getTime();
}

function hasActivePoolProSession() {
  return hasFreshSupervisorToken() ||
    isLifeguardSession() ||
    !!(sessionStorage.getItem('chemlogRole') || localStorage.getItem('chemlogRole'));
}

function dismissImportantUpdatesNotice() {
  try {
    sessionStorage.setItem(IMPORTANT_UPDATES_NOTICE_CONFIG.storageKey, 'true');
  } catch (_) {
    // Ignore storage failures; the close button should still hide the notice.
  }
  document.getElementById('importantUpdatesNotice')?.remove();
}

function maybeShowImportantUpdatesNotice() {
  if (!isImportantUpdatesNoticeActive() || !hasActivePoolProSession()) return;
  const config = IMPORTANT_UPDATES_NOTICE_CONFIG;
  try {
    if (sessionStorage.getItem(config.storageKey) === 'true') return;
  } catch (_) {
    // Continue without persistence if sessionStorage is unavailable.
  }
  if (document.getElementById('importantUpdatesNotice')) return;

  const overlay = document.createElement('div');
  overlay.id = 'importantUpdatesNotice';
  overlay.className = 'important-updates-notice';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'importantUpdatesNoticeTitle');
  const listItems = config.items.map((item) => `<li>${escapeHtml(item)}</li>`).join('');
  overlay.innerHTML = `
    <button type="button" class="important-updates-close" aria-label="Close important updates">&times;</button>
    <div class="important-updates-card">
      <h2 id="importantUpdatesNoticeTitle">${escapeHtml(config.title || 'Important Updates')}</h2>
      <ol type="a">${listItems}</ol>
    </div>
  `;
  overlay.querySelector('.important-updates-close')?.addEventListener('click', dismissImportantUpdatesNotice);
  document.body.appendChild(overlay);
}

// Supervisor menu layout: a folded "Employee Tools" section holding every normal link first,
// then "Supervisor Tools" (with extra copies of a few everyday pages), then Settings and Logout,
// which share one gradient.
// Everyone else keeps the original order.
// Supervisor Tools starts unfolded at each login. Folding it is remembered for the rest of
// that login (tied to the login token's sign-in time), until it is unfolded again.
const SUPERVISOR_TOOLS_FOLD_KEY = 'poolproSupervisorToolsFolded';
function getSupervisorLoginSignature() {
  try {
    const token = JSON.parse(localStorage.getItem('loginToken') || 'null');
    return token ? String(token.verifiedAt || token.expires || '') : '';
  } catch {
    return '';
  }
}

function isSupervisorToolsFolded() {
  const signature = getSupervisorLoginSignature();
  return !!signature && localStorage.getItem(SUPERVISOR_TOOLS_FOLD_KEY) === signature;
}

function applySupervisorToolsFold(menu) {
  const folded = isSupervisorToolsFolded();
  menu.classList.toggle('supervisor-tools-collapsed', folded);
  menu.querySelector('.supervisor-tools-toggle')?.setAttribute('aria-expanded', String(!folded));
}

function setSupervisorToolsFolded(folded) {
  if (folded) localStorage.setItem(SUPERVISOR_TOOLS_FOLD_KEY, getSupervisorLoginSignature());
  else localStorage.removeItem(SUPERVISOR_TOOLS_FOLD_KEY);
  // Every copy of the menu (e.g. the floating header's) follows
  document.querySelectorAll('.dropdown-menu.supervisor-layout').forEach(applySupervisorToolsFold);
}

// Admin Tools (admin account only) folds the same way as Supervisor Tools
const ADMIN_TOOLS_FOLD_KEY = 'poolproAdminToolsFolded';
function isAdminToolsFolded() {
  const signature = getSupervisorLoginSignature();
  return !!signature && localStorage.getItem(ADMIN_TOOLS_FOLD_KEY) === signature;
}

function applyAdminToolsFold(menu) {
  const folded = isAdminToolsFolded();
  menu.classList.toggle('admin-tools-collapsed', folded);
  menu.querySelector('.admin-tools-toggle')?.setAttribute('aria-expanded', String(!folded));
}

function setAdminToolsFolded(folded) {
  if (folded) localStorage.setItem(ADMIN_TOOLS_FOLD_KEY, getSupervisorLoginSignature());
  else localStorage.removeItem(ADMIN_TOOLS_FOLD_KEY);
  document.querySelectorAll('.dropdown-menu.supervisor-layout').forEach(applyAdminToolsFold);
}

const SUPERVISOR_MENU_COPIES = ['operational-status', 'resources', 'todo-list'];
// Supervisor Tools order (copies are matched by their data-nav-copy value)
const SUPERVISOR_TOOLS_ORDER = ['dashboard', 'employees', 'operational-status', 'testing', 'training-setup', 'todo-list', 'alerts-reminders', 'resources', 'site-editor', 'settings'];

function arrangeSupervisorMenuLayout(menu, sup) {
  if (!menu) return;
  if (!menu._poolProOriginalOrder) {
    menu._poolProOriginalOrder = Array.from(menu.children).filter((el) => !el.matches('.supervisor-copy, .dropdown-group-toggle'));
  }
  // Links injected after the first run join the original order in their current position
  Array.from(menu.children).forEach((el) => {
    if (el.matches('.supervisor-copy, .dropdown-group-toggle') || menu._poolProOriginalOrder.includes(el)) return;
    const prevOriginal = el.previousElementSibling;
    const idx = menu._poolProOriginalOrder.indexOf(prevOriginal);
    menu._poolProOriginalOrder.splice(idx >= 0 ? idx + 1 : menu._poolProOriginalOrder.length, 0, el);
  });
  const original = menu._poolProOriginalOrder.filter((el) => el.parentElement === menu);

  if (!sup) {
    menu.querySelectorAll('.supervisor-copy, .dropdown-group-toggle').forEach((el) => el.remove());
    original.forEach((el) => { el.classList.remove('employee-tool', 'supervisor-tool', 'admin-tool', 'admin-group-end', 'menu-settings-gradient'); menu.appendChild(el); });
    menu.classList.remove('supervisor-layout', 'employee-tools-collapsed', 'supervisor-tools-collapsed', 'admin-tools-collapsed');
    return;
  }

  const logout = original.filter((el) => el.matches('.logout'));
  const supervisorItems = original.filter((el) => el.matches('.supervisor-only'));
  // Admin Tools: only the admin account sees this group
  const admin = isDeveloperUser();
  const adminItems = admin ? original.filter((el) => el.matches('.admin-only')) : [];
  original.filter((el) => el.matches('.admin-only')).forEach((el) => { if (!admin) menu.appendChild(el); });
  const employeeItems = original.filter((el) => !el.matches('.supervisor-only, .admin-only, .logout'));

  // Copies of Facility Maintenance Log, Resources and To Do List for the Supervisor Tools section
  const copies = SUPERVISOR_MENU_COPIES.map((nav) => {
    const source = employeeItems.find((el) => el.dataset.nav === nav);
    if (!source) return null;
    let copy = menu.querySelector(`.supervisor-copy[data-nav-copy="${nav}"]`);
    if (!copy) {
      copy = source.cloneNode(true);
      delete copy.dataset.nav;
      copy.dataset.navCopy = nav;
      copy.classList.remove('lifeguard-only', 'attendant-only', 'attendant-supervisor-only');
      copy.classList.add('supervisor-only', 'supervisor-copy');
    }
    copy.style.display = source.style.display;
    return copy;
  }).filter(Boolean);

  let toggle = menu.querySelector('.employee-tools-toggle');
  if (!toggle) {
    toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'dropdown-group-toggle employee-tools-toggle';
    toggle.innerHTML = '<span class="dropdown-group-label">Employee Tools</span><span class="dropdown-group-arrow" aria-hidden="true">▾</span>';
    // Clicks are handled by one document-level listener (below), so copies of this menu
    // (e.g. the floating header's cloned menu) fold and unfold too.
  }

  const toolKey = (el) => el.dataset.nav || el.dataset.navCopy || '';
  const rank = (el) => {
    const idx = SUPERVISOR_TOOLS_ORDER.indexOf(toolKey(el));
    // Unlisted supervisor links keep their order, just before Settings
    return idx >= 0 ? idx : SUPERVISOR_TOOLS_ORDER.indexOf('settings') - 0.5;
  };
  const settingsLinks = supervisorItems.filter((el) => el.dataset.nav === 'settings');
  const supervisorTools = [...supervisorItems.filter((el) => el.dataset.nav !== 'settings'), ...copies]
    .map((el, i) => ({ el, i }))
    .sort((a, b) => (rank(a.el) - rank(b.el)) || (a.i - b.i))
    .map(({ el }) => el);
  settingsLinks.forEach((el) => el.classList.add('menu-settings-gradient'));
  let supervisorToggle = menu.querySelector('.supervisor-tools-toggle');
  if (!supervisorToggle) {
    supervisorToggle = document.createElement('button');
    supervisorToggle.type = 'button';
    supervisorToggle.className = 'dropdown-group-toggle supervisor-tools-toggle';
    supervisorToggle.innerHTML = '<span class="dropdown-group-label">Supervisor Tools</span><span class="dropdown-group-arrow" aria-hidden="true">▾</span>';
  }
  let adminToggle = menu.querySelector('.admin-tools-toggle');
  if (adminItems.length && !adminToggle) {
    adminToggle = document.createElement('button');
    adminToggle.type = 'button';
    adminToggle.className = 'dropdown-group-toggle admin-tools-toggle';
    adminToggle.innerHTML = '<span class="dropdown-group-label">Admin Tools</span><span class="dropdown-group-arrow" aria-hidden="true">▾</span>';
  } else if (!adminItems.length && adminToggle) {
    adminToggle.remove();
    adminToggle = null;
  }
  const adminGroup = adminToggle ? [adminToggle, ...adminItems] : [];
  [toggle, ...employeeItems, supervisorToggle, ...supervisorTools, ...adminGroup, ...settingsLinks, ...logout].forEach((el) => menu.appendChild(el));
  employeeItems.forEach((el) => el.classList.add('employee-tool'));
  supervisorTools.forEach((el) => el.classList.add('supervisor-tool'));
  adminItems.forEach((el, i) => {
    el.classList.add('admin-tool');
    el.classList.toggle('admin-group-end', i === adminItems.length - 1);
  });
  applySupervisorToolsFold(menu);
  applyAdminToolsFold(menu);
  menu.classList.add('supervisor-layout');
  if (!menu.classList.contains('show')) menu.classList.add('employee-tools-collapsed');
  toggle.setAttribute('aria-expanded', String(!menu.classList.contains('employee-tools-collapsed')));
}

// Fold / unfold Employee Tools in any copy of the menu
document.addEventListener('click', (event) => {
  const toggle = event.target.closest?.('.dropdown-group-toggle');
  if (!toggle) return;
  const menu = toggle.closest('.dropdown-menu');
  if (!menu) return;
  event.preventDefault();
  if (toggle.classList.contains('supervisor-tools-toggle')) {
    setSupervisorToolsFolded(!menu.classList.contains('supervisor-tools-collapsed'));
    requestAnimationFrame(() => updateDropdownMenuBounds(menu));
    return;
  }
  if (toggle.classList.contains('admin-tools-toggle')) {
    setAdminToolsFolded(!menu.classList.contains('admin-tools-collapsed'));
    requestAnimationFrame(() => updateDropdownMenuBounds(menu));
    return;
  }
  const collapsed = menu.classList.toggle('employee-tools-collapsed');
  toggle.setAttribute('aria-expanded', String(!collapsed));
  requestAnimationFrame(() => updateDropdownMenuBounds(menu));
});

// Each time a supervisor opens the menu, Employee Tools starts folded
document.addEventListener('click', (event) => {
  const btn = event.target.closest?.('.menu-btn');
  if (!btn) return;
  const menu = btn.closest('.menu-container')?.querySelector('.dropdown-menu') || document.getElementById('dropdownMenu');
  if (!menu || menu.classList.contains('show') || !menu.classList.contains('supervisor-layout')) return;
  menu.classList.add('employee-tools-collapsed');
  menu.querySelector('.employee-tools-toggle')?.setAttribute('aria-expanded', 'false');
  applySupervisorToolsFold(menu);
  applyAdminToolsFold(menu);
}, true);

// Show/hide supervisor-only dropdown items based on login state.
// Called on DOMContentLoaded and exported so training.js can re-call after login.
window.setupDropdownVisibility = function () {
  const sup = isSupervisor();
  const accessMode = getRequestedAccessMode();
  const lifeguard = accessMode === 'lifeguard' && isLifeguardSession() && !sup;
  const attendant = accessMode === 'attendant' && isLifeguardSession() && !sup;
  const limitedSettings = !sup && hasActivePoolProSession() && hasPermission('settings');
  Object.entries(NAV_PERMISSION_MAP).forEach(([nav, permissionKey]) => {
    document.querySelectorAll(`[data-nav="${nav}"]`).forEach((el) => {
      const isSupervisorTool = el.classList.contains('supervisor-only');
      if (nav === 'settings' && isSupervisorTool && !sup) {
        el.style.display = 'none';
        return;
      }
      el.style.display = hasPermission(permissionKey) ? '' : 'none';
    });
  });
  document.querySelectorAll('[data-nav="dashboard"]').forEach((el) => {
    el.style.display = hasPermission('poolChemistryDashboard') ? '' : 'none';
    el.textContent = sup ? 'Operations Dashboard' : 'Pool Chemistry Dashboard';
  });
  document.querySelectorAll('[data-nav="lifeguard-settings"]').forEach((el) => {
    el.style.display = limitedSettings ? '' : 'none';
  });
  document.querySelectorAll('[data-nav="alerts-reminders"]').forEach((el) => {
    el.style.display = sup ? '' : 'none';
  });
  // Admin-only links (Planning Journal): the admin account, signed in as a supervisor
  document.querySelectorAll('.admin-only').forEach((el) => {
    el.style.display = sup && isDeveloperUser() ? '' : 'none';
  });
  enforceAlertsRemindersPageAccess();
  document.querySelectorAll('.lifeguard-only').forEach((item) => {
    if (item.dataset.nav === 'lifeguard-settings') return;
    item.style.display = lifeguard ? '' : 'none';
  });
  document.querySelectorAll('.attendant-only').forEach((item) => {
    item.style.display = attendant && hasPermission(item.dataset.nav === 'des-logbooks' ? 'desLogbooks' : 'settings') ? '' : 'none';
  });
  document.querySelectorAll('.attendant-supervisor-only').forEach((item) => {
    item.style.display = (attendant || sup) && hasPermission(item.dataset.nav === 'des-logbooks' ? 'desLogbooks' : 'settings') ? '' : 'none';
  });
  document.querySelectorAll('.dropdown-menu').forEach((m) => arrangeSupervisorMenuLayout(m, sup));
  document.querySelectorAll('.dropdown-menu').forEach((m) => {
    m.classList.toggle('lifeguard-active', lifeguard);
    m.classList.toggle('attendant-active', attendant);
    m.querySelectorAll('.supervisor-only').forEach((item) => {
      item.classList.remove('supervisor-group-start', 'supervisor-group-end');
    });
    const visibleSupervisorItems = Array.from(m.querySelectorAll('.supervisor-only'))
      .filter((item) => item.style.display !== 'none' && !item.classList.contains('menu-settings-gradient'));
    m.classList.toggle('supervisor-active', visibleSupervisorItems.length > 0);
    if (visibleSupervisorItems.length) {
      visibleSupervisorItems[0].classList.add('supervisor-group-start');
      visibleSupervisorItems[visibleSupervisorItems.length - 1].classList.add('supervisor-group-end');
    }
  });
  maybeShowImportantUpdatesNotice();
};

// Footers start below the bottom edge of the screen, even on short pages or while a page's
// content is still loading: if a footer's top would be on screen, push it down.
function keepFootersBelowFold() {
  const viewportHeight = Math.max(window.innerHeight || 0, document.documentElement.clientHeight || 0);
  document.querySelectorAll('.footer').forEach((footer) => {
    const parent = footer.parentElement;
    if (!parent) return;
    footer.style.marginTop = '';
    if (parent.dataset.footerFoldMinHeight) {
      parent.style.minHeight = '';
      delete parent.dataset.footerFoldMinHeight;
    }
    if (!footer.offsetParent) return;
    // Layout position (ignores the pages' slide-in fade transforms)
    let top = 0;
    for (let el = footer; el; el = el.offsetParent) top += el.offsetTop;
    if (top >= viewportHeight) return;
    const push = Math.ceil(viewportHeight - top);
    if (getComputedStyle(parent).display.includes('flex')) {
      // Flex column pages: the content area (or the footer's auto margin) fills the extra height
      parent.style.minHeight = `${parent.getBoundingClientRect().height + push}px`;
      parent.dataset.footerFoldMinHeight = 'true';
    } else {
      footer.style.marginTop = `${(parseFloat(getComputedStyle(footer).marginTop) || 0) + push}px`;
      // The footer's top margin can merge with the bottom margin above it; top up any shortfall
      let newTop = 0;
      for (let el = footer; el; el = el.offsetParent) newTop += el.offsetTop;
      if (newTop < viewportHeight) {
        footer.style.marginTop = `${parseFloat(footer.style.marginTop) + Math.ceil(viewportHeight - newTop)}px`;
      }
    }
  });
}

let footerFoldFrame = 0;
function scheduleKeepFootersBelowFold() {
  if (footerFoldFrame) return;
  footerFoldFrame = requestAnimationFrame(() => {
    footerFoldFrame = 0;
    keepFootersBelowFold();
  });
}

(function watchFooterPositions() {
  const start = () => {
    scheduleKeepFootersBelowFold();
    if (typeof ResizeObserver !== 'undefined') {
      // Content above the footer growing or shrinking (loading, tabs, folding sections)
      const observer = new ResizeObserver(scheduleKeepFootersBelowFold);
      document.querySelectorAll('body > *:not(.footer)').forEach((el) => observer.observe(el));
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
  window.addEventListener('load', scheduleKeepFootersBelowFold);
  window.addEventListener('resize', scheduleKeepFootersBelowFold, { passive: true });
  window.addEventListener('hashchange', scheduleKeepFootersBelowFold);
})();

function footerLogoPrefix() {
  const parts = window.location.pathname.split('/').filter(Boolean);
  const lastDir = parts.length > 1 ? parts[parts.length - 2] : '';
  const subDirs = ['chem', 'training', 'editor', 'employees', 'testing', 'main', 'duties', 'des-logbooks', 'managerial', 'resources', 'operational', 'des', 'inventory', 'todo', 'Chem', 'Training', 'Editor', 'Main', 'Duties', 'DES-Logbooks', 'Managerial', 'Employees', 'Testing', 'Resources', 'Operational', 'DES', 'Inventory', 'Todo', 'ToDo', 'settings', 'Settings', 'alerts', 'Alerts', 'planning', 'Planning'];
  return subDirs.includes(lastDir) ? '../' : '';
}

function mountUnifiedFooter() {
  const prefix = footerLogoPrefix();
  document.querySelectorAll('.footer').forEach((footer) => {
    if (footer.dataset.unifiedFooter === 'true') return;
    footer.innerHTML = `
      <div class="site-footer-shell">
        <div class="site-footer-meta">
          <img src="${prefix}Images/Logos/logo.png" alt="PoolPro logo" class="site-footer-logo">
          <span class="site-footer-divider" aria-hidden="true"></span>
          <div class="site-footer-copy">
            <div class="site-footer-title">PoolPro v3.1</div>
            <div class="site-footer-date">Published April 2026</div>
          </div>
        </div>
        <div class="site-footer-company-row">Capital City Aquatics &amp; Upstate Pool Management</div>
      </div>
    `;
    footer.dataset.unifiedFooter = 'true';
  });
}

function ensureSettingsModalScrollBody() {
  const modalContent = document.querySelector('#settingsModal .settings-modal-content');
  if (!modalContent || modalContent.querySelector(':scope > .settings-modal-scroll')) return;

  const header = modalContent.querySelector(':scope > .modal-header');
  const scrollBody = document.createElement('div');
  scrollBody.className = 'settings-modal-scroll';

  Array.from(modalContent.children).forEach((child) => {
    if (child !== header) scrollBody.appendChild(child);
  });

  modalContent.appendChild(scrollBody);
}

function ensureStandardSettingsSections() {
  const modalContent = document.querySelector('#settingsModal .settings-modal-content');
  if (!modalContent) return;

  // Remove any existing Website Setup sections
  Array.from(modalContent.querySelectorAll('.settings-section'))
    .filter((s) => (s.querySelector('h3')?.textContent || '').trim().toLowerCase() === 'website setup')
    .forEach((s) => s.remove());

  if (document.getElementById('marketSection')) return;

  const wrapper = document.createElement('div');
  wrapper.innerHTML = `
    <div class="settings-section">
      <h3>Market</h3>
      <p class="section-subtitle">Select which markets' facilities are visible to you across this site.</p>
      <div class="toggle-btn market-toggle-row">
        <div class="sanitation-controls">
          <button type="button" class="editAndSave active" id="marketEditBtn">Edit</button>
          <button type="button" class="editAndSave" id="marketSaveBtn" disabled>Save</button>
        </div>
      </div>
      <div id="marketSection" class="sanitation-section overlay-disabled">
        <div class="market-options">
          <label class="market-option"><input type="checkbox" class="market-filter-checkbox" name="marketFilter" value="Columbia"> Columbia</label>
          <label class="market-option"><input type="checkbox" class="market-filter-checkbox" name="marketFilter" value="Greenville"> Greenville</label>
          <label class="market-option"><input type="checkbox" class="market-filter-checkbox" name="marketFilter" value="Charlotte"> Charlotte</label>
          <label class="market-option"><input type="checkbox" class="market-filter-checkbox" name="marketFilter" value="Charleston"> Charleston</label>
        </div>
      </div>
    </div>
    <section class="settings-section settings-group" id="employeeSettings">
      <h3>Employees</h3>
      <p class="section-subtitle">Add employee information by uploading a master staffing file, or add employees individually.</p>
      <div class="settings-row employee-file-row" style="margin-top: 20px;">
        <input type="file" id="employeeFileInput" accept=".csv,.txt,.xlsx,.xls" />
      </div>
      <div class="settings-row employee-add-row">
        <div class="settings-field">
          <label for="employeeLegalFirstNameInput">Legal First Name</label>
          <input type="text" id="employeeLegalFirstNameInput" />
        </div>
        <div class="settings-field">
          <label for="employeeFirstNameInput">Preferred First Name</label>
          <input type="text" id="employeeFirstNameInput" />
        </div>
        <div class="settings-field">
          <label for="employeeLastNameInput">Last Name</label>
          <input type="text" id="employeeLastNameInput" />
        </div>
        <div class="settings-field">
          <label for="employeeIdInput">Email</label>
          <input type="email" id="employeeIdInput" />
        </div>
        <div class="settings-field">
          <label for="employeePhoneInput">Phone Number</label>
          <input type="tel" id="employeePhoneInput" />
        </div>
        <div class="settings-field">
          <label for="employeeHomePoolInput">Home Pool</label>
          <select id="employeeHomePoolInput"><option value="">Select pool</option></select>
        </div>
      </div>
      <div class="employee-add-btn-row">
        <button type="button" class="submit-btn button-shadow employee-action-btn" id="employeeAddBtn">Add</button>
      </div>
      <div class="training-filter-bar employee-filter-bar" id="employeeFilterBar" style="margin: 20px 0 4px;">
        <span class="filter-by-label">Filter By:</span>
        <div class="settings-field roles-search-field employee-search-field">
          <input type="text" id="employeeSettingsSearch" class="employee-search-input" autocomplete="off" placeholder="Search employees" aria-label="Search employees">
        </div>
        <select id="employeeMarketFilter" class="training-filter-select">
          <option value="all">Market</option>
          <option value="Charleston">Charleston</option>
          <option value="Charlotte">Charlotte</option>
          <option value="Columbia">Columbia</option>
          <option value="Greenville">Greenville</option>
        </select>
        <select id="employeePoolFilter" class="training-filter-select">
          <option value="all">Home Pool</option>
        </select>
      </div>
      <div id="employeeTableSection" class="sanitation-section overlay-disabled">
        <table class="employee-table">
          <thead>
            <tr>
              <th>Preferred First Name</th>
              <th>Last Name</th>
              <th>Email</th>
              <th>Phone Number</th>
              <th>Home Pool</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody id="employeesTableBody"></tbody>
        </table>
      </div>
      <div style="margin-top:10px;">
        <button type="button" id="employeeDeleteAllBtn" class="submit-btn danger-button">Delete All Employees</button>
      </div>
    </section>
    <div class="settings-section">
      <div id="sanitationMethodsSection">
        <h3>Sanitation Methods</h3>
        <p class="section-subtitle">Sanitation methods are managed per market. Only markets selected below are shown.</p>
        <div id="sanitationTablesContainer"></div>
      </div>
    </div>
    <div class="settings-section">
      <h3>Data Storage</h3>
      <button id="clearAllData" class="submit-btn">Clear All Chemistry Log Data</button>
      <br>
      <button id="exportCsvBtn" class="submit-btn">Export Data to CSV</button>
    </div>
    <div class="settings-section">
      <h3>Security</h3>
      <p class="section-subtitle">Control inactivity logout and confirmation requirements for destructive actions.</p>
      <div class="security-content-wrap">
        <div style="margin-top: 10px;">
          <label for="securityTimeoutSelect">Auto-logout after inactivity</label>
          <div style="margin-top: 4px;">
            <select id="securityTimeoutSelect">
              <option value="never">Never</option>
              <option value="15">15 minutes</option>
              <option value="30">30 minutes</option>
              <option value="60">60 minutes</option>
            </select>
          </div>
        </div>
        <div style="margin-top: 20px;">
          <label style="display:flex;align-items:center;gap:8px;">
            <input type="checkbox" id="securityRequirePassword" checked>
            Require password confirmation before destructive actions
          </label>
        </div>
      </div>
      <div class="security-controls-row">
        <button type="button" id="securitySaveBtn" class="editAndSave" style="margin-top: 4px;">Save</button>
      </div>
    </div>
  `;

  const scrollBody = modalContent.querySelector(':scope > .settings-modal-scroll');
  const header = modalContent.querySelector(':scope > .modal-header');
  let anchor = header || null;
  Array.from(wrapper.children).forEach((section) => {
    if (anchor) {
      anchor.insertAdjacentElement('afterend', section);
      anchor = section;
    } else if (scrollBody) {
      scrollBody.appendChild(section);
    } else {
      modalContent.appendChild(section);
    }
  });
}

// ============================================================
// SITE APPEARANCE (Settings): the two colors of the site gradient
// ============================================================

const SITE_THEME_DEFAULT = { start: '#69140e', end: '#202834' };

function siteThemeHexToRgb(hex) {
  const v = (window.poolproTheme?.normalizeHex(hex) || hex || '#000000').slice(1);
  return { r: parseInt(v.slice(0, 2), 16), g: parseInt(v.slice(2, 4), 16), b: parseInt(v.slice(4, 6), 16) };
}

function siteThemeRgbToHex({ r, g, b }) {
  return '#' + [r, g, b].map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('');
}

// h: 0–360, s and v: 0–1
function siteThemeHsvToRgb(h, s, v) {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
    : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

function siteThemeRgbToHsv({ r, g, b }) {
  const rn = r / 255; const gn = g / 255; const bn = b / 255;
  const max = Math.max(rn, gn, bn); const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === rn) h = 60 * (((gn - bn) / d) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / d + 2);
    else h = 60 * ((rn - gn) / d + 4);
  }
  return { h: (h + 360) % 360, s: max ? d / max : 0, v: max };
}

function ensureSiteAppearanceSettingsSection() {
  const modalContent = document.querySelector('#settingsModal .settings-modal-content');
  if (!modalContent || document.getElementById('siteAppearanceSettings')) return;

  const section = document.createElement('section');
  section.className = 'settings-section settings-group site-appearance-section';
  section.id = 'siteAppearanceSettings';
  section.innerHTML = `
    <h3>Site Appearance</h3>
    <p class="section-subtitle">Choose the two colors of the site's gradient (page headers, buttons and table headings). Click the left or right side of the preview, then pick its color on the wheel.</p>
    <div class="theme-editor">
      <div class="theme-preview" id="siteThemePreview">
        <button type="button" class="theme-side theme-side--left is-active" data-theme-side="start" aria-pressed="true">
          <span class="theme-side-swatch"></span>
          <span class="theme-side-text"><span class="theme-side-label">Left color</span><span class="theme-side-hex"></span></span>
        </button>
        <div class="theme-preview-sample" aria-hidden="true">
          <span class="theme-preview-title">PoolPro</span>
          <span class="theme-preview-button">Submit</span>
        </div>
        <button type="button" class="theme-side theme-side--right" data-theme-side="end" aria-pressed="false">
          <span class="theme-side-text"><span class="theme-side-label">Right color</span><span class="theme-side-hex"></span></span>
          <span class="theme-side-swatch"></span>
        </button>
      </div>
      <div class="theme-picker">
        <div class="theme-wheel-wrap">
          <canvas class="theme-wheel" width="440" height="440" aria-label="Color wheel"></canvas>
          <span class="theme-wheel-marker" aria-hidden="true"></span>
        </div>
        <div class="theme-picker-controls">
          <p class="theme-editing-label">Editing: <strong class="theme-editing-side">Left color</strong></p>
          <label class="theme-control-label" for="siteThemeBrightness">Brightness</label>
          <input type="range" id="siteThemeBrightness" class="theme-brightness" min="0" max="100" step="1" />
          <label class="theme-control-label" for="siteThemeHex">Hex code</label>
          <input type="text" id="siteThemeHex" class="theme-hex" maxlength="7" spellcheck="false" autocomplete="off" />
          <button type="button" class="theme-default-btn editAndSave" id="siteThemeDefaultBtn" title="Go back to the original red and blue colors">Revert to Original Colors</button>
        </div>
      </div>
      <div class="theme-actions">
        <button type="button" class="submit-btn theme-save-btn" id="siteThemeSaveBtn" hidden>Save</button>
        <p class="form-message theme-status" id="siteThemeStatus" role="status"></p>
      </div>
    </div>
  `;

  const securitySection = findSettingsSectionByTitle('Security');
  const scrollBody = modalContent.querySelector(':scope > .settings-modal-scroll');
  if (securitySection) securitySection.insertAdjacentElement('afterend', section);
  else if (scrollBody) scrollBody.appendChild(section);
  else modalContent.appendChild(section);

  setupSiteAppearanceEditor(section);
}

function setupSiteAppearanceEditor(section) {
  const preview = section.querySelector('#siteThemePreview');
  const canvas = section.querySelector('.theme-wheel');
  const marker = section.querySelector('.theme-wheel-marker');
  const brightness = section.querySelector('#siteThemeBrightness');
  const hexInput = section.querySelector('#siteThemeHex');
  const saveBtn = section.querySelector('#siteThemeSaveBtn');
  const status = section.querySelector('#siteThemeStatus');
  const editingLabel = section.querySelector('.theme-editing-side');
  const ctx = canvas.getContext('2d');

  const currentTheme = () => window.poolproTheme?.get() || { ...SITE_THEME_DEFAULT };
  let saved = currentTheme();
  let draft = { ...saved };
  let side = 'start';
  // Hue / saturation / brightness of the color being edited (kept separately so a hue survives
  // dragging the brightness to black and back)
  let hsv = siteThemeRgbToHsv(siteThemeHexToRgb(draft[side]));
  let wheelBrightness = -1;

  const isDirty = () => draft.start !== saved.start || draft.end !== saved.end;

  const drawWheel = () => {
    if (wheelBrightness === hsv.v) return;
    wheelBrightness = hsv.v;
    const size = canvas.width;
    const radius = size / 2;
    const image = ctx.createImageData(size, size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const dx = x - radius + 0.5;
        const dy = y - radius + 0.5;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const i = (y * size + x) * 4;
        if (dist > radius) { image.data[i + 3] = 0; continue; }
        const hue = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
        const { r, g, b } = siteThemeHsvToRgb(hue, Math.min(1, dist / radius), hsv.v);
        image.data[i] = r; image.data[i + 1] = g; image.data[i + 2] = b;
        image.data[i + 3] = dist > radius - 1.5 ? Math.round(255 * (radius - dist) / 1.5) : 255;
      }
    }
    ctx.putImageData(image, 0, 0);
  };

  const render = () => {
    preview.style.setProperty('--theme-preview-start', draft.start);
    preview.style.setProperty('--theme-preview-end', draft.end);
    preview.querySelectorAll('.theme-side').forEach((btn) => {
      const key = btn.dataset.themeSide;
      const active = key === side;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.querySelector('.theme-side-swatch').style.background = draft[key];
      btn.querySelector('.theme-side-hex').textContent = draft[key].toUpperCase();
    });
    editingLabel.textContent = side === 'start' ? 'Left color' : 'Right color';
    drawWheel();
    const angle = hsv.h * Math.PI / 180;
    marker.style.left = `${50 + Math.cos(angle) * hsv.s * 50}%`;
    marker.style.top = `${50 + Math.sin(angle) * hsv.s * 50}%`;
    marker.style.background = draft[side];
    brightness.value = String(Math.round(hsv.v * 100));
    const full = siteThemeRgbToHex(siteThemeHsvToRgb(hsv.h, hsv.s, 1));
    brightness.style.background = `linear-gradient(to right, #000, ${full})`;
    if (document.activeElement !== hexInput) hexInput.value = draft[side].toUpperCase();
    // Nothing to revert when the original colors are already chosen
    defaultBtn.disabled = draft.start === SITE_THEME_DEFAULT.start && draft.end === SITE_THEME_DEFAULT.end;
    // The Save button only shows when the colors differ from the saved ones
    const dirty = isDirty();
    if (saveBtn.hidden === dirty) poolproFadeToggle(saveBtn, dirty);
  };

  const setColorFromHsv = () => {
    draft[side] = siteThemeRgbToHex(siteThemeHsvToRgb(hsv.h, hsv.s, hsv.v));
    status.textContent = '';
    render();
  };

  const selectSide = (next) => {
    side = next;
    hsv = siteThemeRgbToHsv(siteThemeHexToRgb(draft[side]));
    render();
  };

  preview.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-theme-side]');
    if (btn) selectSide(btn.dataset.themeSide);
  });

  const pickFromPointer = (event) => {
    const rect = canvas.getBoundingClientRect();
    const dx = event.clientX - (rect.left + rect.width / 2);
    const dy = event.clientY - (rect.top + rect.height / 2);
    const radius = rect.width / 2;
    hsv.h = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
    hsv.s = Math.min(1, Math.sqrt(dx * dx + dy * dy) / radius);
    if (hsv.v === 0) hsv.v = 1; // picking on a black wheel would show nothing
    setColorFromHsv();
  };
  canvas.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    pickFromPointer(event);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (canvas.hasPointerCapture(event.pointerId)) pickFromPointer(event);
  });

  brightness.addEventListener('input', () => {
    hsv.v = Number(brightness.value) / 100;
    setColorFromHsv();
  });

  hexInput.addEventListener('input', () => {
    const value = hexInput.value.trim();
    const hex = window.poolproTheme?.normalizeHex(value.startsWith('#') ? value : `#${value}`);
    if (!hex || hex.length !== 7) return;
    draft[side] = hex;
    hsv = siteThemeRgbToHsv(siteThemeHexToRgb(hex));
    status.textContent = '';
    render();
  });
  hexInput.addEventListener('blur', () => { hexInput.value = draft[side].toUpperCase(); });

  // Revert to the original red and blue: shown in the preview, then Save applies it site-wide
  const defaultBtn = section.querySelector('#siteThemeDefaultBtn');
  defaultBtn.addEventListener('click', () => {
    draft = { ...SITE_THEME_DEFAULT };
    hsv = siteThemeRgbToHsv(siteThemeHexToRgb(draft[side]));
    status.classList.remove('error');
    status.textContent = isDirty() ? 'Original colors shown. Click Save to use them across the site.' : '';
    render();
  });

  saveBtn.addEventListener('click', async () => {
    const next = { ...draft };
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';
    status.classList.remove('error');
    try {
      await setDoc(doc(db, 'settings', 'siteTheme'), {
        start: next.start,
        end: next.end,
        updatedAt: new Date().toISOString(),
        updatedBy: auth.currentUser?.email || '',
      });
      saved = { ...next };
      // Fade the new colors in across this page (other open tabs follow)
      window.poolproTheme?.applySaved(next);
      status.textContent = 'Colors saved.';
    } catch (err) {
      console.error('[PoolPro] Could not save the site colors:', err);
      status.classList.add('error');
      status.textContent = 'Could not save the colors. Please try again.';
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save';
      render();
    }
  });

  // The saved colors arrived from Firestore (or another tab): follow them unless mid-edit
  window.addEventListener('poolpro-theme-change', (event) => {
    const wasDirty = isDirty();
    saved = { ...event.detail };
    if (!wasDirty) {
      draft = { ...saved };
      hsv = siteThemeRgbToHsv(siteThemeHexToRgb(draft[side]));
    }
    render();
  });

  render();
}

function getSettingsSectionTitle(section) {
  return (section?.querySelector(':scope > h3, :scope > .settings-section-toggle .settings-section-title, :scope > .settings-section-head > .settings-section-toggle .settings-section-title, :scope > #sanitationMethodsSection > h3, :scope > #sanitationMethodsSection > .settings-section-head > .settings-section-toggle .settings-section-title')?.textContent || '')
    .trim()
    .toLowerCase();
}

function findSettingsSectionByTitle(title) {
  const normalized = (title || '').trim().toLowerCase();
  return Array.from(document.querySelectorAll('#settingsModal .settings-section'))
    .find((section) => getSettingsSectionTitle(section) === normalized) || null;
}

function ensureDataStorageSettingsSection() {
  const modalContent = document.querySelector('#settingsModal .settings-modal-content');
  if (!modalContent) return;

  let section = document.getElementById('dataStorageSettings') || findSettingsSectionByTitle('Data Storage');
  const wasNew = !section;
  if (!section) {
    section = document.createElement('section');
    section.className = 'settings-section settings-group data-storage-section';
    section.id = 'dataStorageSettings';
    const securitySection = findSettingsSectionByTitle('Security');
    const scrollBody = modalContent.querySelector(':scope > .settings-modal-scroll');
    if (securitySection) securitySection.insertAdjacentElement('beforebegin', section);
    else if (scrollBody) scrollBody.appendChild(section);
    else modalContent.appendChild(section);
  }

  section.id = 'dataStorageSettings';
  section.classList.add('data-storage-section');
  if (section.dataset.dataStorageReady === 'true') return;

  section.innerHTML = `
    <h3>Data Storage</h3>
    <p class="section-subtitle">Export or delete stored PoolPro table data by category.</p>
    <div class="settings-row data-storage-row">
      <div class="settings-field">
        <label for="dataExportCategorySelect">Export Data</label>
        <select id="dataExportCategorySelect" class="training-filter-select"></select>
      </div>
      <button type="button" id="exportCsvBtn" class="submit-btn">Export Selected Data</button>
    </div>
    <div class="settings-row data-storage-row">
      <div class="settings-field">
        <label for="dataDeleteCategorySelect">Delete Data</label>
        <select id="dataDeleteCategorySelect" class="training-filter-select"></select>
      </div>
      <button type="button" id="clearAllData" class="submit-btn danger-button">Delete Selected Data</button>
    </div>
  `;
  section.dataset.dataStorageReady = 'true';
  populateDataStorageSelectors();
  if (!wasNew) return;
  section.dataset.accordionReady = '';
}

// ============================================================
// ALERTS AND REMINDERS
// ============================================================

function generateAlertReminderId() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `alert-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

const ALERT_REMINDER_ROLE_OPTIONS = [
  { key: 'lifeguard', label: 'Lifeguard' },
  { key: 'attendant', label: 'Pool Attendant' },
  { key: 'swimCoach', label: 'Swim Coach' },
  { key: 'poolManager', label: 'Pool Manager' },
  { key: 'supervisor', label: 'Supervisor' },
];
const ALERT_REMINDER_DEFAULT_ROLES = ALERT_REMINDER_ROLE_OPTIONS.map(({ key }) => key);
const ALERT_REMINDER_FONT_SIZE_OPTIONS = [
  { value: '', label: 'Default' },
  { value: '28', label: 'Small' },
  { value: '36', label: 'Normal' },
  { value: '44', label: 'Large' },
  { value: '56', label: 'Extra Large' },
  { value: '72', label: 'Huge' },
];
const ALERT_REMINDER_CANCEL_FORM_OPTIONS = [
  { key: '', label: 'Do not cancel', collection: '', facilityFields: [], timeFields: [] },
  {
    key: 'weeklyBackwashComplete',
    label: 'Weekly Backwashing',
    completionType: 'weeklyBackwash',
  },
  {
    key: 'cleanlinessReport',
    label: 'Opening and Closing Reports',
    collection: 'dutySubmissions',
    facilityFields: ['pool', 'facilityName', 'poolName', 'homePool'],
    timeFields: ['timestamp', 'submittedAt', 'createdAt'],
  },
  {
    key: 'poolChemistryLog',
    label: 'Pool Chemistry Log',
    collection: 'poolSubmissions',
    facilityFields: ['poolLocation', 'facilityName', 'pool', 'poolName'],
    timeFields: ['timestamp', 'submittedAt', 'createdAt'],
  },
  {
    key: 'desPreInspection',
    label: 'DES Pre-Inspection',
    collection: 'desPreInspections',
    facilityFields: ['pool', 'facilityName', 'poolLocation', 'poolName'],
    timeFields: ['timestamp', 'submittedAt', 'createdAt'],
  },
  {
    key: 'desLogbooks',
    label: 'DES Logbook Form',
    collection: 'desLogbookSubmissions',
    facilityFields: ['pool', 'facilityName', 'poolLocation', 'poolName'],
    timeFields: ['timestamp', 'reportDate', 'submittedAt', 'createdAt'],
  },
  {
    key: 'managerialReport',
    label: 'Chemical Inventory Log',
    collection: 'managerialReports',
    facilityFields: ['pool', 'facilityName', 'poolLocation', 'poolName', 'homePool'],
    timeFields: ['timestamp', 'submittedAt', 'createdAt'],
  },
  {
    key: 'trainingSignup',
    label: 'Training Signup',
    collection: 'trainingSignups',
    windowField: 'signedUpAt',
    windowFieldType: 'iso',
    facilityFields: ['homePool', 'pool', 'facilityName', 'poolLocation', 'poolName'],
    timeFields: ['signedUpAt', 'timestamp', 'submittedAt', 'createdAt'],
  },
];
// "Only consider these submissions:" choices. `hours` = rolling window ending now.
const ALERT_REMINDER_CANCEL_PERIOD_OPTIONS = [
  { key: 'since-posted', short: 'after this message is posted' },
  { key: 'past-1h', short: 'within the past hour', hours: 1 },
  { key: 'past-4h', short: 'within the past 4 hours', hours: 4 },
  { key: 'past-8h', short: 'within the past 8 hours', hours: 8 },
  { key: 'past-12h', short: 'within the past 12 hours', hours: 12 },
  { key: 'past-1d', short: 'within the past day', hours: 24 },
  { key: 'past-2d', short: 'within the past 2 days', hours: 48 },
  { key: 'past-3d', short: 'within the past 3 days', hours: 72 },
  { key: 'current-week', short: 'within the current calendar week' },
  { key: 'past-7d', short: 'within the past 7 days', hours: 7 * 24 },
  { key: 'current-or-recent-week', short: 'within the current or most recent calendar week' },
  { key: 'past-2w', short: 'within the past two weeks', hours: 14 * 24 },
  { key: 'current-month', short: 'within the current calendar month' },
  { key: 'past-30d', short: 'within the past 30 days', hours: 30 * 24 },
].map((option) => ({ ...option, label: `Items submitted ${option.short}` }));
const ALERT_REMINDER_DEFAULT_CANCEL_PERIOD = 'past-1d';
// Reminders saved before these choices existed keep the closest match
const ALERT_REMINDER_LEGACY_CANCEL_PERIODS = {
  hour: 'past-1h',
  'half-day': 'past-12h',
  day: 'past-1d',
  week: 'current-week',
  'two-weeks': 'past-2w',
  month: 'current-month',
};
const ALERT_REMINDER_REPEAT_OPTIONS = ['None', 'Hourly', 'Daily', 'Weekly', 'Biweekly', 'Monthly'];

function getAlertReminderRoleOptionsMarkup(selectedRoles = ALERT_REMINDER_DEFAULT_ROLES) {
  const selected = new Set(normalizeAlertReminderRoles(selectedRoles));
  return ALERT_REMINDER_ROLE_OPTIONS.map(({ key, label }) => `
    <label class="alerts-role-option">
      <input type="checkbox" class="market-filter-checkbox alert-reminder-role-checkbox" value="${escapeHtml(key)}" ${selected.has(key) ? 'checked' : ''}>
      <span>${escapeHtml(label)}</span>
    </label>
  `).join('');
}

function getAlertReminderFontSizeOptionsMarkup(selectedValue = '') {
  const selected = normalizeAlertReminderFontSize(selectedValue);
  return ALERT_REMINDER_FONT_SIZE_OPTIONS.map(({ value, label }) =>
    `<option value="${escapeHtml(value)}" ${selected === value ? 'selected' : ''}>${escapeHtml(label)}</option>`
  ).join('');
}

function getAlertReminderCancelFormOptionsMarkup(selectedValue = '') {
  const selected = normalizeAlertCancelFormKey(selectedValue);
  return ALERT_REMINDER_CANCEL_FORM_OPTIONS.map(({ key, label }) =>
    `<option value="${escapeHtml(key)}" ${selected === key ? 'selected' : ''}>${escapeHtml(label)}</option>`
  ).join('');
}

function getAlertReminderCancelPeriodOptionsMarkup(selectedValue = ALERT_REMINDER_DEFAULT_CANCEL_PERIOD) {
  const selected = normalizeAlertCancelPeriod(selectedValue);
  return ALERT_REMINDER_CANCEL_PERIOD_OPTIONS.map(({ key, label }) =>
    `<option value="${escapeHtml(key)}" ${selected === key ? 'selected' : ''}>${escapeHtml(label)}</option>`
  ).join('');
}

function getAlertReminderFacilityOptionsMarkup() {
  const groups = groupPoolsByMarket(poolsCache || []);
  const options = ['<option value="">Select a facility staff to exclude</option>'];
  groups.forEach(({ market, pools }) => {
    options.push(`<optgroup label="${escapeHtml(market)}">`);
    pools.forEach((pool) => {
      const poolName = getPoolName(pool);
      if (!poolName) return;
      options.push(`<option value="${escapeHtml(normalizeAlertFacilityKey(poolName))}">${escapeHtml(poolName)}</option>`);
    });
    options.push('</optgroup>');
  });
  return options.join('');
}

// Alerts and Reminders has its own supervisor-only page (alerts/alerts.html).
function ensureAlertsRemindersSettingsSection() {
  const host = document.getElementById('alertsRemindersPageHost');
  if (!host || !isSupervisor()) return;

  let section = document.getElementById('alertsRemindersSettings');
  const wasNew = !section;
  if (!section) {
    section = document.createElement('section');
    section.className = 'section alerts-reminders-section';
    section.id = 'alertsRemindersSettings';
    host.appendChild(section);
  }

  section.id = 'alertsRemindersSettings';
  section.classList.add('alerts-reminders-section');
  if (section.dataset.alertsRemindersReady === 'true') {
    setupAlertsRemindersUI();
    setupAlertReminderEmployeeExclusionSearch();
    setupAlertReminderFacilityExclusionSelect();
    renderAlertsReminderLists();
    applyPendingAlertReminderDraft();
    return;
  }

  section.innerHTML = `
    <div class="pp-panel is-collapsed alerts-panel" id="alertsGeneratorPanel">
      <h4 class="pp-panel-heading"><button type="button" class="pp-panel-toggle" aria-expanded="false"><span class="pp-panel-title">Alert and Reminder Generator</span><span class="pp-panel-arrow" aria-hidden="true"></span></button></h4>
      <div class="pp-panel-body">
    <div class="alerts-type-toggle" role="group" aria-label="Message type">
      <div class="alerts-type-choice">
        <button type="button" class="alerts-type-option active" data-alert-type="alert" aria-pressed="true">Alert</button>
        <span class="alerts-type-help" tabindex="0" role="img" aria-label="About alerts">?<span class="alerts-type-callout" role="tooltip">Alerts are messages delivered to communicate changes in policy or facility operation.</span></span>
      </div>
      <div class="alerts-type-choice">
        <button type="button" class="alerts-type-option" data-alert-type="reminder" aria-pressed="false">Reminder</button>
        <span class="alerts-type-help" tabindex="0" role="img" aria-label="About reminders">?<span class="alerts-type-callout" role="tooltip">Reminders are messages delivered to prompt employees to complete tasks, many of which repeat on specific intervals.</span></span>
      </div>
    </div>
    <div class="alerts-reminders-form sanitation-section">
      <h4>Message Display Settings</h4>
      <div class="settings-row alerts-reminders-grid">
        <div class="settings-field">
          <label for="alertReminderStartDateTime">Start Date and Time</label>
          <input type="datetime-local" id="alertReminderStartDateTime" class="training-filter-select">
        </div>
        <div class="settings-field">
          <label for="alertReminderEndDateTime">End Date and Time</label>
          <input type="datetime-local" id="alertReminderEndDateTime" class="training-filter-select">
        </div>
        <div class="settings-field">
          <label for="alertReminderRepeat">Repeat</label>
          <select id="alertReminderRepeat" class="training-filter-select">
            <option value="None">Not repeating</option>
            <option value="Hourly">Hourly</option>
            <option value="Daily" selected>Daily</option>
            <option value="Weekly">Weekly</option>
            <option value="Biweekly">Biweekly</option>
            <option value="Monthly">Monthly</option>
          </select>
        </div>
      </div>
      <fieldset class="alerts-reminder-fieldset">
        <legend>Show message to employees in these roles:</legend>
        <div class="alerts-role-checkboxes" id="alertReminderRoles">
          ${getAlertReminderRoleOptionsMarkup()}
        </div>
      </fieldset>
      <fieldset class="alerts-reminder-fieldset">
        <legend>Exclude these employees:</legend>
        <div class="settings-field roles-search-field alert-reminder-exclusion-search-field">
          <label for="alertReminderEmployeeExcludeSearch">Employee</label>
          <input type="text" id="alertReminderEmployeeExcludeSearch" autocomplete="off" placeholder="Type a name, email, or username">
          <div class="roles-search-results" id="alertReminderEmployeeExcludeResults"></div>
        </div>
        <div id="alertReminderExcludedEmployees" class="alerts-excluded-employees"></div>
        <div class="settings-field settings-field-full alert-reminder-facility-exclusion-field">
          <label for="alertReminderFacilityExcludeSelect">Entire Staff</label>
          <select id="alertReminderFacilityExcludeSelect" class="training-filter-select">
            ${getAlertReminderFacilityOptionsMarkup()}
          </select>
        </div>
        <div id="alertReminderExcludedFacilities" class="alerts-excluded-facilities"></div>
      </fieldset>
      <h4>Message Termination</h4>
      <div class="settings-row alerts-reminders-grid alerts-reminders-cancel-grid">
        <div class="settings-field settings-field-full">
          <label for="alertReminderCancelForm">Terminate the message if the following is completed:</label>
          <select id="alertReminderCancelForm" class="training-filter-select">
            ${getAlertReminderCancelFormOptionsMarkup()}
          </select>
        </div>
        <div class="settings-field settings-field-full">
          <label for="alertReminderCancelPeriod" class="alerts-label-with-help">Only consider these submissions: <span class="alerts-type-help" tabindex="0" role="img" aria-label="About this setting">?<span class="alerts-type-callout" role="tooltip">The message will only terminate if the selected completion requirement (e.g., submitting a Pool Chemistry Log) is completed within the period of time selected here. The message will display each time the user logs in, unless the requirements have already been completed for the current repetition of the message.</span></span></label>
          <select id="alertReminderCancelPeriod" class="training-filter-select">
            ${getAlertReminderCancelPeriodOptionsMarkup()}
          </select>
        </div>
        <div class="settings-field settings-field-full">
          <label for="alertReminderDisplayFrequency">Display Frequency</label>
          <select id="alertReminderDisplayFrequency" class="training-filter-select">
            <option value="untilComplete">Display message upon each login until all required conditions are met.</option>
            <option value="once" selected>Display message only once per repetition (on the user's first login).</option>
          </select>
        </div>
      </div>
      <h4>Message Content</h4>
      <div class="alerts-editor-toolbar" aria-label="Reminder formatting">
        <button type="button" data-alert-cmd="bold" aria-label="Bold"><strong>B</strong></button>
        <button type="button" data-alert-cmd="italic" aria-label="Italic"><em>I</em></button>
        <button type="button" data-alert-cmd="underline" aria-label="Underline"><u>U</u></button>
        <button type="button" data-alert-cmd="insertOrderedList" aria-label="Ordered list">1.</button>
        <button type="button" data-alert-cmd="insertUnorderedList" aria-label="Unordered list">•</button>
        <button type="button" data-alert-cmd="indent" aria-label="Indent">→</button>
        <button type="button" data-alert-cmd="outdent" aria-label="Unindent">←</button>
        <select id="alertReminderFontSize" class="alerts-toolbar-font-size" aria-label="Font size" title="Font size">
          ${getAlertReminderFontSizeOptionsMarkup().replace('>Default<', '>Font Size: Default<')}
        </select>
      </div>
      <div id="alertsReminderEditor" class="alerts-reminder-editor" contenteditable="true" role="textbox" aria-label="Reminder text"></div>
      <div class="alerts-reminders-actions">
        <button type="button" class="submit-btn button-shadow" id="alertReminderSaveBtn">Deploy Reminder</button>
        <button type="button" class="submit-btn" id="alertReminderClearBtn">Clear</button>
      </div>
      <p class="form-message" id="alertsReminderMessage"></p>
    </div>
      </div>
    </div>
    <div class="pp-panel alerts-panel" id="alertsExistingPanel">
      <h4 class="pp-panel-heading"><button type="button" class="pp-panel-toggle" aria-expanded="true"><span class="pp-panel-title">Existing Alerts and Reminders</span><span class="pp-panel-arrow" aria-hidden="true"></span></button></h4>
      <div class="pp-panel-body">
        <div class="todo-pool-pickers alerts-pool-pickers">
          <div class="form-group todo-multi-select" id="alertsMarketPicker">
            <span class="todo-multi-select-label" id="alertsMarketLabel">Market</span>
            <button type="button" class="todo-multi-select-btn" aria-haspopup="true" aria-expanded="false" aria-labelledby="alertsMarketLabel alertsMarketSummary">
              <span class="todo-multi-select-summary" id="alertsMarketSummary">Loading markets...</span>
              <span class="todo-multi-select-caret" aria-hidden="true">▾</span>
            </button>
            <div class="todo-multi-select-panel" role="group" aria-labelledby="alertsMarketLabel" hidden></div>
          </div>
          <div class="form-group todo-multi-select" id="alertsFacilityPicker">
            <span class="todo-multi-select-label" id="alertsFacilityLabel">Facility</span>
            <button type="button" class="todo-multi-select-btn" aria-haspopup="true" aria-expanded="false" aria-labelledby="alertsFacilityLabel alertsFacilitySummary">
              <span class="todo-multi-select-summary" id="alertsFacilitySummary">Loading pools...</span>
              <span class="todo-multi-select-caret" aria-hidden="true">▾</span>
            </button>
            <div class="todo-multi-select-panel" role="group" aria-labelledby="alertsFacilityLabel" hidden></div>
          </div>
        </div>
        <div class="pp-subpanel" id="alertsActivePanel">
          <h4 class="pp-panel-heading"><button type="button" class="pp-panel-toggle" aria-expanded="true"><span class="pp-panel-title">Active Deployments</span><span class="pp-panel-arrow" aria-hidden="true"></span></button></h4>
          <div class="pp-panel-body">
            <div id="activeAlertsRemindersList" class="todo-list alerts-reminders-list"></div>
            <div id="activeAlertsRemindersPager" class="pp-pagination-host"></div>
          </div>
        </div>
        <div class="pp-subpanel is-collapsed" id="alertsFuturePanel">
          <h4 class="pp-panel-heading"><button type="button" class="pp-panel-toggle" aria-expanded="false"><span class="pp-panel-title">Future Deployments</span><span class="pp-panel-arrow" aria-hidden="true"></span></button></h4>
          <div class="pp-panel-body">
            <div id="futureAlertsRemindersList" class="todo-list alerts-reminders-list"></div>
            <div id="futureAlertsRemindersPager" class="pp-pagination-host"></div>
          </div>
        </div>
      </div>
    </div>
    <div class="pp-panel is-collapsed alerts-panel" id="alertsFavoritesPanel">
      <h4 class="pp-panel-heading"><button type="button" class="pp-panel-toggle" aria-expanded="false"><span class="pp-panel-title">Favorites</span><span class="pp-panel-arrow" aria-hidden="true"></span></button></h4>
      <div class="pp-panel-body">
        <div id="alertsRemindersFavoritesTable" class="todo-table-host"></div>
      </div>
    </div>
    <div class="pp-panel is-collapsed alerts-panel" id="alertsHistoryPanel">
      <h4 class="pp-panel-heading"><button type="button" class="pp-panel-toggle" aria-expanded="false"><span class="pp-panel-title">History</span><span class="pp-panel-arrow" aria-hidden="true"></span></button></h4>
      <div class="pp-panel-body">
        <div id="alertsRemindersHistoryList" class="todo-table-host"></div>
      </div>
    </div>
  `;
  section.classList.add('alerts-panel-group');
  host.classList.add('pp-panel-stack');
  section.dataset.alertsRemindersReady = 'true';
  if (wasNew) section.dataset.accordionReady = '';
  setupAlertsRemindersUI();
  setupAlertReminderEmployeeExclusionSearch();
  setupAlertReminderFacilityExclusionSelect();
  renderAlertsReminderLists();
  applyPendingAlertReminderDraft();
}

// "Create Reminder" on the To Do List page leaves a draft in sessionStorage and opens this page.
const ALERT_REMINDER_DRAFT_KEY = 'poolproAlertReminderDraft';

function applyPendingAlertReminderDraft() {
  if (!document.getElementById('alertsReminderEditor')) return;
  let draft = null;
  try {
    draft = JSON.parse(sessionStorage.getItem(ALERT_REMINDER_DRAFT_KEY) || 'null');
    sessionStorage.removeItem(ALERT_REMINDER_DRAFT_KEY);
  } catch (_) {
    draft = null;
  }
  if (!draft || typeof draft !== 'object') return;
  populateAlertsReminderForm(draft, 'draft');
  // A draft is a brand-new reminder, not an edit of an existing one
  alertsReminderEditing = { id: '', source: '' };
  const saveBtn = document.getElementById('alertReminderSaveBtn');
  if (saveBtn) saveBtn.textContent = 'Deploy Reminder';
  setAlertsReminderMessage(draft.notice || 'Filled in from a To Do List item. Review the settings, then deploy.');
  openAlertsGeneratorPanel();
}

function sanitizeReminderHtml(rawHtml) {
  const allowedTags = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'OL', 'UL', 'LI', 'DIV', 'P', 'BR', 'SPAN']);
  const template = document.createElement('template');
  template.innerHTML = String(rawHtml || '');

  const cleanNode = (node) => {
    if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent || '');
    if (node.nodeType !== Node.ELEMENT_NODE) return document.createDocumentFragment();
    const tag = node.tagName;
    const fragment = document.createDocumentFragment();
    Array.from(node.childNodes).forEach((child) => fragment.appendChild(cleanNode(child)));
    if (!allowedTags.has(tag)) return fragment;
    const clean = document.createElement(tag.toLowerCase());
    clean.appendChild(fragment);
    return clean;
  };

  const output = document.createElement('div');
  Array.from(template.content.childNodes).forEach((node) => output.appendChild(cleanNode(node)));
  return output.innerHTML.trim();
}

function stripReminderText(html) {
  const div = document.createElement('div');
  div.innerHTML = sanitizeReminderHtml(html);
  return (div.textContent || '').replace(/\s+/g, ' ').trim();
}

function normalizeAlertReminderRoles(roles) {
  const valid = new Set(ALERT_REMINDER_ROLE_OPTIONS.map(({ key }) => key));
  const normalized = Array.isArray(roles)
    ? roles.map((role) => String(role || '').trim()).filter((role) => valid.has(role))
    : [];
  return normalized.length ? [...new Set(normalized)] : [...ALERT_REMINDER_DEFAULT_ROLES];
}

function normalizeAlertReminderFontSize(value) {
  const clean = String(value || '').trim();
  return ALERT_REMINDER_FONT_SIZE_OPTIONS.some((option) => option.value === clean) ? clean : '';
}

function normalizeAlertCancelFormKey(value) {
  const clean = String(value || '').trim();
  return ALERT_REMINDER_CANCEL_FORM_OPTIONS.some((option) => option.key === clean) ? clean : '';
}

function normalizeAlertCancelPeriod(value) {
  const raw = String(value || '').trim();
  const clean = ALERT_REMINDER_LEGACY_CANCEL_PERIODS[raw] || raw;
  return ALERT_REMINDER_CANCEL_PERIOD_OPTIONS.some((option) => option.key === clean) ? clean : ALERT_REMINDER_DEFAULT_CANCEL_PERIOD;
}

function getAlertReminderRepeatLabel(repeat) {
  return repeat === 'None' ? 'Not repeating' : repeat;
}

function getAlertReminderRoleLabels(roles) {
  const normalized = normalizeAlertReminderRoles(roles);
  return normalized.map((roleKey) =>
    ALERT_REMINDER_ROLE_OPTIONS.find((option) => option.key === roleKey)?.label || roleKey
  );
}

function getAlertCancelFormConfig(key) {
  const normalized = normalizeAlertCancelFormKey(key);
  return ALERT_REMINDER_CANCEL_FORM_OPTIONS.find((option) =>
    option.key === normalized && (option.collection || option.completionType)
  ) || null;
}

function getAlertCancelFormLabel(key) {
  return ALERT_REMINDER_CANCEL_FORM_OPTIONS.find((option) => option.key === normalizeAlertCancelFormKey(key))?.label || '';
}

function getAlertCancelPeriodLabel(key) {
  return ALERT_REMINDER_CANCEL_PERIOD_OPTIONS.find((option) => option.key === normalizeAlertCancelPeriod(key))?.short || '';
}

function getSelectedAlertReminderRoles() {
  const valid = new Set(ALERT_REMINDER_ROLE_OPTIONS.map(({ key }) => key));
  return [...new Set(Array.from(document.querySelectorAll('.alert-reminder-role-checkbox:checked'))
    .map((checkbox) => String(checkbox.value || '').trim())
    .filter((role) => valid.has(role)))];
}

function setAlertReminderRoleCheckboxes(roles) {
  const selected = new Set(normalizeAlertReminderRoles(roles));
  document.querySelectorAll('.alert-reminder-role-checkbox').forEach((checkbox) => {
    checkbox.checked = selected.has(checkbox.value);
  });
}

function normalizeAlertReminderExcludedEmployees(value) {
  const list = Array.isArray(value) ? value : [];
  return [...new Set(list.map((item) => {
    if (typeof item === 'string') return normalizeIdentityKey(item);
    return normalizeIdentityKey(
      item?.employeeKey ||
      item?.key ||
      item?.email ||
      item?.id ||
      item?.username ||
      getEmployeeRoleKey(item)
    );
  }).filter(Boolean))];
}

function normalizeAlertReminderExcludedFacilities(value) {
  const list = Array.isArray(value) ? value : [];
  return [...new Set(list.map((item) => {
    if (typeof item === 'string') return normalizeAlertFacilityKey(item);
    return normalizeAlertFacilityKey(
      item?.facilityKey ||
      item?.key ||
      item?.pool ||
      item?.poolName ||
      item?.facilityName ||
      item?.homePool ||
      getPoolName(item)
    );
  }).filter(Boolean))];
}

function getAlertReminderEmployeeLabel(employeeKey) {
  const employee = findEmployeeByRoleKey(employeeKey);
  if (!employee) return employeeKey;
  const normalized = normalizeEmployeeRecord(employee);
  const name = employeeDisplayName(normalized);
  return normalized.email ? `${name} - ${normalized.email}` : name;
}

function getAlertReminderFacilityLabel(facilityKey) {
  const normalizedKey = normalizeAlertFacilityKey(facilityKey);
  const pool = poolsCacheAll.find((poolDoc) => normalizeAlertFacilityKey(getPoolName(poolDoc)) === normalizedKey);
  return getPoolName(pool) || facilityKey;
}

function getSelectedAlertReminderExcludedEmployees() {
  return normalizeAlertReminderExcludedEmployees(
    Array.from(document.querySelectorAll('#alertReminderExcludedEmployees [data-excluded-employee-key]'))
      .map((chip) => chip.dataset.excludedEmployeeKey)
  );
}

function setAlertReminderExcludedEmployees(keys = []) {
  const container = document.getElementById('alertReminderExcludedEmployees');
  if (!container) return;
  const normalizedKeys = normalizeAlertReminderExcludedEmployees(keys);
  container.innerHTML = '';
  normalizedKeys.forEach((key) => {
    const chip = document.createElement('span');
    chip.className = 'alerts-excluded-chip';
    chip.dataset.excludedEmployeeKey = key;
    chip.innerHTML = `
      <span>${escapeHtml(getAlertReminderEmployeeLabel(key))}</span>
      <button type="button" class="alerts-excluded-remove" aria-label="Remove excluded employee">&times;</button>
    `;
    container.appendChild(chip);
  });
}

function getSelectedAlertReminderExcludedFacilities() {
  return normalizeAlertReminderExcludedFacilities(
    Array.from(document.querySelectorAll('#alertReminderExcludedFacilities [data-excluded-facility-key]'))
      .map((chip) => chip.dataset.excludedFacilityKey)
  );
}

function setAlertReminderExcludedFacilities(keys = []) {
  const container = document.getElementById('alertReminderExcludedFacilities');
  if (!container) return;
  const normalizedKeys = normalizeAlertReminderExcludedFacilities(keys);
  container.innerHTML = '';
  normalizedKeys.forEach((key) => {
    const chip = document.createElement('span');
    chip.className = 'alerts-excluded-chip';
    chip.dataset.excludedFacilityKey = key;
    chip.innerHTML = `
      <span>${escapeHtml(getAlertReminderFacilityLabel(key))}</span>
      <button type="button" class="alerts-excluded-remove" aria-label="Remove excluded staff">&times;</button>
    `;
    container.appendChild(chip);
  });
}

function addAlertReminderExcludedEmployee(employeeKey) {
  const keys = getSelectedAlertReminderExcludedEmployees();
  const normalized = normalizeIdentityKey(employeeKey);
  if (!normalized || keys.includes(normalized)) return;
  setAlertReminderExcludedEmployees([...keys, normalized]);
}

function addAlertReminderExcludedFacility(facilityKey) {
  const keys = getSelectedAlertReminderExcludedFacilities();
  const normalized = normalizeAlertFacilityKey(facilityKey);
  if (!normalized || keys.includes(normalized)) return;
  setAlertReminderExcludedFacilities([...keys, normalized]);
}

function setupAlertReminderEmployeeExclusionSearch() {
  const input = document.getElementById('alertReminderEmployeeExcludeSearch');
  const results = document.getElementById('alertReminderEmployeeExcludeResults');
  if (!input || !results || input.dataset.bound === 'true') return;
  input.dataset.bound = 'true';

  const renderResults = () => {
    const term = normalizeIdentityKey(input.value);
    const excluded = new Set(getSelectedAlertReminderExcludedEmployees());
    results.innerHTML = '';
    if (!term) {
      results.classList.remove('visible');
      return;
    }
    const matches = employeesData
      .map(normalizeEmployeeRecord)
      .filter((employee) => {
        const key = getEmployeeRoleKey(employee);
        if (!key || excluded.has(key)) return false;
        const haystack = [
          employeeDisplayName(employee),
          employee.email,
          employee.username,
          employee.id,
          employee.homePool,
        ].join(' ').toLowerCase();
        return haystack.includes(term);
      })
      .slice(0, 8);

    matches.forEach((employee) => {
      const key = getEmployeeRoleKey(employee);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'roles-search-option';
      button.textContent = getAlertReminderEmployeeLabel(key);
      button.addEventListener('click', () => {
        addAlertReminderExcludedEmployee(key);
        input.value = '';
        results.innerHTML = '';
        results.classList.remove('visible');
      });
      results.appendChild(button);
    });
    results.classList.toggle('visible', matches.length > 0);
  };

  input.addEventListener('input', renderResults);
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.alert-reminder-exclusion-search-field')) results.classList.remove('visible');
  });
}

function setupAlertReminderFacilityExclusionSelect() {
  const select = document.getElementById('alertReminderFacilityExcludeSelect');
  if (!select) return;
  select.innerHTML = getAlertReminderFacilityOptionsMarkup();
  if (select.dataset.bound === 'true') return;
  select.dataset.bound = 'true';
  select.addEventListener('change', () => {
    addAlertReminderExcludedFacility(select.value);
    select.value = '';
  });
}

function applyAlertReminderEditorFontSize(value) {
  const editor = document.getElementById('alertsReminderEditor');
  if (!editor) return;
  const fontSize = normalizeAlertReminderFontSize(value);
  editor.style.fontSize = fontSize ? `${fontSize}px` : '';
  editor.dataset.fontSize = fontSize;
}

// Alert / Reminder toggle at the top of the Alerts and Reminders page.
// Alerts show on the yellow popup; reminders on an orange one.
function getSelectedAlertReminderType() {
  const active = document.querySelector('.alerts-type-option.active');
  return active?.dataset.alertType === 'reminder' ? 'reminder' : 'alert';
}

function setAlertReminderType(type) {
  const value = type === 'reminder' ? 'reminder' : 'alert';
  document.querySelectorAll('.alerts-type-option').forEach((btn) => {
    const on = btn.dataset.alertType === value;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  document.getElementById('alertsRemindersSettings')?.setAttribute('data-alert-type', value);
}

function normalizeAlertReminder(item = {}) {
  return {
    id: String(item.id || generateAlertReminderId()),
    type: item.type === 'reminder' ? 'reminder' : 'alert',
    startDate: String(item.startDate || ''),
    endDate: String(item.endDate || ''),
    startTime: String(item.startTime || ''),
    endTime: String(item.endTime || ''),
    repeat: ALERT_REMINDER_REPEAT_OPTIONS.includes(item.repeat) ? item.repeat : 'Daily',
    fontSize: normalizeAlertReminderFontSize(item.fontSize),
    roles: normalizeAlertReminderRoles(item.roles),
    excludedEmployees: normalizeAlertReminderExcludedEmployees(item.excludedEmployees || item.excludedEmployeeKeys || item.employeeExclusions),
    excludedFacilities: normalizeAlertReminderExcludedFacilities(item.excludedFacilities || item.excludedFacilityKeys || item.facilityExclusions || item.excludedPools),
    cancelFormKey: normalizeAlertCancelFormKey(item.cancelFormKey || item.cancelForm || ''),
    cancelPeriod: normalizeAlertCancelPeriod(item.cancelPeriod),
    continueUntilComplete: item.continueUntilComplete === true || item.stayVisibleUntilComplete === true,
    html: sanitizeReminderHtml(item.html || item.messageHtml || item.text || ''),
    createdAt: item.createdAt || new Date().toISOString(),
    updatedAt: item.updatedAt || item.createdAt || new Date().toISOString(),
    deletedAt: item.deletedAt || '',
    redeployedAt: item.redeployedAt || '',
    favorite: item.favorite === true,
  };
}

function normalizeAlertsRemindersData(data = {}) {
  return {
    active: Array.isArray(data.active) ? data.active.map(normalizeAlertReminder).filter((item) => item.html) : [],
    history: Array.isArray(data.history) ? data.history.map(normalizeAlertReminder).filter((item) => item.html) : [],
  };
}

async function loadAlertsRemindersSettings() {
  try {
    const snap = await getDoc(doc(db, 'settings', 'alertsReminders'));
    alertsRemindersData = normalizeAlertsRemindersData(snap.exists() ? snap.data() : {});
  } catch (err) {
    console.error('[PoolPro] Error loading alerts and reminders:', err);
    alertsRemindersData = { active: [], history: [] };
  }
  alertsRemindersLoaded = true;
  renderAlertsReminderLists();
}

async function saveAlertsRemindersSettings() {
  await setDoc(doc(db, 'settings', 'alertsReminders'), {
    ...alertsRemindersData,
    updatedAt: serverTimestamp(),
  }, { merge: true });
}

function setAlertsReminderMessage(text, isError = false) {
  const msg = document.getElementById('alertsReminderMessage');
  if (!msg) return;
  msg.textContent = text || '';
  msg.classList.toggle('error', !!text && isError);
  msg.classList.toggle('success', !!text && !isError);
}

function clearAlertsReminderForm() {
  alertsReminderEditing = { id: '', source: '' };
  ['alertReminderStartDateTime', 'alertReminderEndDateTime'].forEach((id) => {
    const input = document.getElementById(id);
    if (input) input.value = '';
  });
  const repeat = document.getElementById('alertReminderRepeat');
  if (repeat) repeat.value = 'Daily';
  setAlertReminderType('alert');
  const fontSize = document.getElementById('alertReminderFontSize');
  if (fontSize) fontSize.value = '';
  const cancelForm = document.getElementById('alertReminderCancelForm');
  if (cancelForm) cancelForm.value = '';
  const cancelPeriod = document.getElementById('alertReminderCancelPeriod');
  if (cancelPeriod) cancelPeriod.value = ALERT_REMINDER_DEFAULT_CANCEL_PERIOD;
  const displayFrequency = document.getElementById('alertReminderDisplayFrequency');
  if (displayFrequency) displayFrequency.value = 'once';
  setAlertReminderRoleCheckboxes(ALERT_REMINDER_DEFAULT_ROLES);
  setAlertReminderExcludedEmployees([]);
  setAlertReminderExcludedFacilities([]);
  const excludeSearch = document.getElementById('alertReminderEmployeeExcludeSearch');
  if (excludeSearch) excludeSearch.value = '';
  const excludeResults = document.getElementById('alertReminderEmployeeExcludeResults');
  if (excludeResults) {
    excludeResults.innerHTML = '';
    excludeResults.classList.remove('visible');
  }
  const facilityExcludeSelect = document.getElementById('alertReminderFacilityExcludeSelect');
  if (facilityExcludeSelect) facilityExcludeSelect.value = '';
  applyAlertReminderEditorFontSize('');
  const editor = document.getElementById('alertsReminderEditor');
  if (editor) editor.innerHTML = '';
  const saveBtn = document.getElementById('alertReminderSaveBtn');
  if (saveBtn) saveBtn.textContent = 'Deploy Reminder';
  setAlertsReminderMessage('');
}

function populateAlertsReminderForm(reminder, source = 'active') {
  const normalized = normalizeAlertReminder(reminder);
  alertsReminderEditing = { id: normalized.id, source };
  const values = {
    alertReminderStartDateTime: joinAlertReminderDateTime(normalized.startDate, normalized.startTime),
    alertReminderEndDateTime: joinAlertReminderDateTime(normalized.endDate, normalized.endTime),
    alertReminderRepeat: normalized.repeat,
    alertReminderFontSize: normalized.fontSize,
    alertReminderCancelForm: normalized.cancelFormKey,
    alertReminderCancelPeriod: normalized.cancelPeriod,
  };
  Object.entries(values).forEach(([id, value]) => {
    const input = document.getElementById(id);
    if (input) input.value = value;
  });
  setAlertReminderType(normalized.type);
  setAlertReminderRoleCheckboxes(normalized.roles);
  setAlertReminderExcludedEmployees(normalized.excludedEmployees);
  setAlertReminderExcludedFacilities(normalized.excludedFacilities);
  const displayFrequency = document.getElementById('alertReminderDisplayFrequency');
  if (displayFrequency) displayFrequency.value = normalized.continueUntilComplete ? 'untilComplete' : 'once';
  applyAlertReminderEditorFontSize(normalized.fontSize);
  const editor = document.getElementById('alertsReminderEditor');
  if (editor) editor.innerHTML = normalized.html;
  const saveBtn = document.getElementById('alertReminderSaveBtn');
  if (saveBtn) saveBtn.textContent = source === 'active' ? 'Update Reminder' : 'Redeploy Reminder';
  setAlertsReminderMessage(source === 'active' ? 'Editing deployed reminder.' : 'History item loaded. Deploy to redeploy it.');
  if (source !== 'draft') openAlertsGeneratorPanel();
}

function joinAlertReminderDateTime(date, time) {
  if (!date) return '';
  return `${date}T${time || '00:00'}`;
}

function getAlertsReminderFormValues() {
  const editor = document.getElementById('alertsReminderEditor');
  // One "date and time" box each for start and end; still stored as separate date and time
  const [startDate = '', startTime = ''] = String(document.getElementById('alertReminderStartDateTime')?.value || '').split('T');
  const [endDate = '', endTime = ''] = String(document.getElementById('alertReminderEndDateTime')?.value || '').split('T');
  return {
    startDate,
    endDate,
    startTime: startTime.slice(0, 5),
    endTime: endTime.slice(0, 5),
    repeat: document.getElementById('alertReminderRepeat')?.value || 'Daily',
    type: getSelectedAlertReminderType(),
    fontSize: normalizeAlertReminderFontSize(document.getElementById('alertReminderFontSize')?.value || ''),
    roles: getSelectedAlertReminderRoles(),
    excludedEmployees: getSelectedAlertReminderExcludedEmployees(),
    excludedFacilities: getSelectedAlertReminderExcludedFacilities(),
    cancelFormKey: normalizeAlertCancelFormKey(document.getElementById('alertReminderCancelForm')?.value || ''),
    cancelPeriod: normalizeAlertCancelPeriod(document.getElementById('alertReminderCancelPeriod')?.value),
    continueUntilComplete: document.getElementById('alertReminderDisplayFrequency')?.value === 'untilComplete',
    html: sanitizeReminderHtml(editor?.innerHTML || ''),
  };
}

function parseDateOnly(value) {
  const [year, month, day] = String(value || '').split('-').map(Number);
  if (!year || !month || !day) return null;
  return new Date(year, month - 1, day, 0, 0, 0, 0);
}

function validateAlertsReminder(values) {
  if (!values.startDate || !values.endDate || !values.startTime || !values.endTime) return 'Start and end dates and times are required.';
  const startDate = parseDateOnly(values.startDate);
  const endDate = parseDateOnly(values.endDate);
  if (!startDate || !endDate || endDate < startDate) return 'End date must be on or after the start date.';
  if (!Array.isArray(values.roles) || !values.roles.length) return 'Select at least one role.';
  if (values.continueUntilComplete && !values.cancelFormKey) {
    return 'Choose what terminates the message before using "Display message upon each login until all required conditions are met."';
  }
  if (!stripReminderText(values.html)) return 'Reminder text is required.';
  return '';
}

async function handleSaveAlertReminder() {
  const values = getAlertsReminderFormValues();
  const validationError = validateAlertsReminder(values);
  if (validationError) {
    setAlertsReminderMessage(validationError, true);
    return;
  }

  const now = new Date().toISOString();
  const existing = alertsReminderEditing.source === 'active'
    ? alertsRemindersData.active.find((item) => item.id === alertsReminderEditing.id)
    : null;
  const reminder = normalizeAlertReminder({
    ...(existing || {}),
    ...values,
    id: existing?.id || generateAlertReminderId(),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    redeployedAt: alertsReminderEditing.source === 'history' ? now : existing?.redeployedAt || '',
  });

  if (existing) {
    alertsRemindersData.active = alertsRemindersData.active.map((item) => item.id === reminder.id ? reminder : item);
  } else {
    alertsRemindersData.active = [reminder, ...alertsRemindersData.active.filter((item) => item.id !== reminder.id)];
  }

  try {
    await saveAlertsRemindersSettings();
    renderAlertsReminderLists();
    clearAlertsReminderForm();
    setAlertsReminderMessage('Reminder deployed.');
  } catch (err) {
    console.error('[PoolPro] Error saving alert reminder:', err);
    setAlertsReminderMessage('Unable to save this reminder right now.', true);
  }
}

// ---- Alerts and Reminders page: Existing (Active / Future), Favorites and History ----
// Page and filter state lives on window so it is safe to use at any point during startup.
const ALERTS_FILTER_STORAGE_KEY = 'poolproAlertsFilterSelection';

function getAlertsListState() {
  if (!window.__poolproAlertsListState) {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(ALERTS_FILTER_STORAGE_KEY) || '{}') || {};
    } catch (_) {
      saved = {};
    }
    window.__poolproAlertsListState = {
      pages: { active: 1, future: 1, favorites: 1, history: 1 },
      openCards: new Set(),
      markets: Array.isArray(saved.markets) ? saved.markets : [],
      pools: Array.isArray(saved.pools) ? saved.pools : [],
    };
  }
  return window.__poolproAlertsListState;
}

function rememberAlertsFilterSelection() {
  const state = getAlertsListState();
  try {
    localStorage.setItem(ALERTS_FILTER_STORAGE_KEY, JSON.stringify({ markets: state.markets, pools: state.pools }));
  } catch (_) { /* storage unavailable */ }
}

function openAlertsGeneratorPanel() {
  const panel = document.getElementById('alertsGeneratorPanel');
  if (!panel) return;
  setPoolProPanelOpen(panel, true);
  panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function findAlertReminderEntry(id, source = '') {
  if (!id) return null;
  const lists = source === 'history'
    ? [alertsRemindersData.history, alertsRemindersData.active]
    : [alertsRemindersData.active, alertsRemindersData.history];
  for (const list of lists) {
    const match = (list || []).find((entry) => entry.id === id);
    if (match) return match;
  }
  return null;
}

function getAlertReminderStartAt(reminder) {
  const date = parseDateOnly(reminder?.startDate);
  return date ? setDateTimeFromTime(date, reminder.startTime) : null;
}

function getAlertReminderEndAt(reminder) {
  const date = parseDateOnly(reminder?.endDate);
  return date ? setDateTimeFromTime(date, reminder.endTime) : null;
}

// Future = deployed, but its start date and time have not arrived, so no employee has seen it yet
function isAlertReminderFuture(reminder, now = new Date()) {
  const start = getAlertReminderStartAt(reminder);
  return !!start && start > now;
}

function formatAlertReminderDateTime(date) {
  if (!date || Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString([], { month: 'numeric', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function getAlertReminderDetailText(reminder) {
  const parts = [];
  if (reminder.fontSize) parts.push(`Font ${reminder.fontSize}px`);
  const excludedCount = normalizeAlertReminderExcludedEmployees(reminder.excludedEmployees).length;
  if (excludedCount) parts.push(`Excludes ${excludedCount} employee${excludedCount === 1 ? '' : 's'}`);
  const excludedStaffCount = normalizeAlertReminderExcludedFacilities(reminder.excludedFacilities).length;
  if (excludedStaffCount) parts.push(`Excludes ${excludedStaffCount} staff${excludedStaffCount === 1 ? '' : 's'}`);
  const cancelConfig = getAlertCancelFormConfig(reminder.cancelFormKey);
  if (cancelConfig?.completionType === 'weeklyBackwash') parts.push('Cancels when weekly backwashing is complete');
  else if (reminder.cancelFormKey) parts.push(`Cancels when ${getAlertCancelFormLabel(reminder.cancelFormKey)} is submitted ${getAlertCancelPeriodLabel(reminder.cancelPeriod)}`);
  if (reminder.continueUntilComplete) parts.push('Displays at each login until completed');
  return parts.join(' • ');
}

function getAlertReminderTitle(reminder, max = 140) {
  const text = stripReminderText(reminder.html) || 'Untitled reminder';
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

// ---- Market / Facility pickers (same controls as the To Do List page) ----
function getAlertsPickerPools() {
  return Array.isArray(poolsCacheAll) ? poolsCacheAll : [];
}

function getAlertsPoolMarkets(pool) {
  const markets = Array.isArray(pool?.markets) ? pool.markets : (pool?.market ? [pool.market] : []);
  const clean = markets.map((market) => String(market || '').trim()).filter(Boolean);
  return clean.length ? clean : ['Other'];
}

function getAlertsAllMarkets() {
  return [...new Set(getAlertsPickerPools().flatMap(getAlertsPoolMarkets))].sort((a, b) => a.localeCompare(b));
}

function getAlertsMarketFilteredPools() {
  const state = getAlertsListState();
  const pools = getAlertsPickerPools();
  if (!state.markets.length) return pools;
  const markets = new Set(state.markets);
  return pools.filter((pool) => getAlertsPoolMarkets(pool).some((market) => markets.has(market)));
}

// The facilities chosen in the pickers; an empty list means "all facilities"
function getAlertsSelectedFacilityNames() {
  const state = getAlertsListState();
  const available = getAlertsMarketFilteredPools().map(getPoolName).filter(Boolean);
  if (state.pools.length) return state.pools.filter((name) => available.includes(name));
  if (state.markets.length) return available;
  return [];
}

function pruneAlertsFilterSelection() {
  const state = getAlertsListState();
  if (!getAlertsPickerPools().length) return;
  const markets = new Set(getAlertsAllMarkets());
  state.markets = state.markets.filter((market) => markets.has(market));
  const available = new Set(getAlertsMarketFilteredPools().map(getPoolName));
  state.pools = state.pools.filter((name) => available.has(name));
}

// Shown at a facility unless that facility's whole staff is excluded
function isAlertReminderShownForFilter(reminder) {
  const facilities = getAlertsSelectedFacilityNames();
  if (!facilities.length) return true;
  const excluded = new Set(normalizeAlertReminderExcludedFacilities(reminder.excludedFacilities));
  return facilities.some((name) => !excluded.has(normalizeAlertFacilityKey(name)));
}

function setAlertsPickerOpen(picker, open) {
  const panel = picker?.querySelector('.todo-multi-select-panel');
  const button = picker?.querySelector('.todo-multi-select-btn');
  if (!panel || !button) return;
  poolproFadeToggle(panel, open);
  picker.classList.toggle('is-open', open);
  button.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function renderAlertsPickers() {
  const marketPicker = document.getElementById('alertsMarketPicker');
  const facilityPicker = document.getElementById('alertsFacilityPicker');
  if (!marketPicker || !facilityPicker) return;
  setupAlertsPickers(marketPicker, facilityPicker);
  pruneAlertsFilterSelection();
  const state = getAlertsListState();
  const pools = getAlertsPickerPools();
  const markets = getAlertsAllMarkets();
  const selectedMarkets = new Set(state.markets);
  const selectedPools = new Set(state.pools);
  const optionMarkup = (value, checked) => `
    <label class="todo-multi-select-option">
      <input type="checkbox" class="market-filter-checkbox" value="${escapeHtml(value)}" ${checked ? 'checked' : ''}>
      <span>${escapeHtml(value)}</span>
    </label>`;

  marketPicker.querySelector('.todo-multi-select-panel').innerHTML = markets.length
    ? markets.map((market) => optionMarkup(market, selectedMarkets.has(market))).join('')
    : '<p class="todo-multi-select-empty">No markets found</p>';

  const groups = groupPoolsByMarket(getAlertsMarketFilteredPools());
  facilityPicker.querySelector('.todo-multi-select-panel').innerHTML = groups.length
    ? groups.map(({ market, pools: marketPools }) => `
      <div class="todo-multi-select-group">${escapeHtml(market)}</div>
      ${marketPools.map((pool) => getPoolName(pool)).filter(Boolean).map((name) => optionMarkup(name, selectedPools.has(name))).join('')}
    `).join('')
    : '<p class="todo-multi-select-empty">No pools found</p>';

  const marketSummary = document.getElementById('alertsMarketSummary');
  if (marketSummary) {
    marketSummary.textContent = !pools.length
      ? 'Loading markets...'
      : state.markets.length === 0
        ? 'All markets'
        : state.markets.length === 1
          ? state.markets[0]
          : `${state.markets.length} markets`;
  }
  const facilitySummary = document.getElementById('alertsFacilitySummary');
  if (facilitySummary) {
    const selectedCount = state.pools.length;
    facilitySummary.textContent = !pools.length
      ? 'Loading pools...'
      : selectedCount === 1
        ? state.pools[0]
        : selectedCount > 1
          ? `${selectedCount} facilities`
          : state.markets.length
            ? `All facilities in ${state.markets.length === 1 ? 'market' : 'markets'} (${getAlertsSelectedFacilityNames().length})`
            : 'All facilities';
  }
}

function setupAlertsPickers(marketPicker, facilityPicker) {
  [marketPicker, facilityPicker].forEach((picker) => {
    if (picker.dataset.bound === 'true') return;
    picker.dataset.bound = 'true';
    picker.querySelector('.todo-multi-select-btn')?.addEventListener('click', (event) => {
      event.preventDefault();
      setAlertsPickerOpen(picker, !picker.classList.contains('is-open'));
    });
    picker.querySelector('.todo-multi-select-panel')?.addEventListener('change', (event) => {
      const input = event.target.closest('input[type="checkbox"]');
      if (!input) return;
      const state = getAlertsListState();
      const key = picker === marketPicker ? 'markets' : 'pools';
      const next = new Set(state[key]);
      if (input.checked) next.add(input.value);
      else next.delete(input.value);
      state[key] = [...next];
      state.pages = { ...state.pages, active: 1, future: 1 };
      pruneAlertsFilterSelection();
      rememberAlertsFilterSelection();
      renderAlertsReminderLists();
    });
  });
  if (!window.__poolproAlertsPickerDocBound) {
    window.__poolproAlertsPickerDocBound = true;
    document.addEventListener('click', (event) => {
      ['alertsMarketPicker', 'alertsFacilityPicker'].forEach((id) => {
        const picker = document.getElementById(id);
        if (picker?.classList.contains('is-open') && !picker.contains(event.target)) setAlertsPickerOpen(picker, false);
      });
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      ['alertsMarketPicker', 'alertsFacilityPicker'].forEach((id) => {
        const picker = document.getElementById(id);
        if (picker?.classList.contains('is-open')) setAlertsPickerOpen(picker, false);
      });
    });
  }
}

window.addEventListener('poolpro:pools-ready', () => {
  if (document.getElementById('alertsMarketPicker')) renderAlertsReminderLists();
});

// ---- Rendering ----
function getAlertsPage(items, key) {
  const state = getAlertsListState();
  const result = getPoolProPage(items, state.pages[key]);
  state.pages[key] = result.page;
  return result;
}

function renderAlertsPager(host, key, totalPages) {
  renderPoolProPagination(host, getAlertsListState().pages[key], totalPages, (page) => {
    getAlertsListState().pages[key] = page;
    renderAlertsReminderLists();
  });
}

const ALERT_PREVIEW_EYE_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';

// Each listing folds; all start folded and stay as the user left them while the page is open
function isAlertReminderCardOpen(id) {
  return !!getAlertsListState().openCards?.has(id);
}

function renderAlertReminderCard(reminder, { future = false } = {}) {
  const typeLabel = reminder.type === 'reminder' ? 'Reminder' : 'Alert';
  const editing = alertsReminderEditing.source === 'active' && alertsReminderEditing.id === reminder.id;
  const details = getAlertReminderDetailText(reminder);
  const roles = getAlertReminderRoleLabels(reminder.roles).join(', ');
  const open = isAlertReminderCardOpen(reminder.id);
  return `
    <article class="todo-card pp-card alerts-reminder-card alerts-reminder-card--${reminder.type}${future ? ' is-future' : ''}${open ? '' : ' is-collapsed'}" data-alert-reminder-id="${escapeHtml(reminder.id)}" data-alert-reminder-source="active">
      <h3 class="pp-panel-heading alerts-reminder-card-heading">
        <button type="button" class="pp-panel-toggle alerts-reminder-card-toggle" aria-expanded="${open ? 'true' : 'false'}" data-alert-card-toggle="${escapeHtml(reminder.id)}">
          <span class="todo-chip alerts-reminder-type-chip alerts-reminder-type-chip--${reminder.type}">${typeLabel}</span>
          <span class="pp-panel-title todo-card-title">${escapeHtml(getAlertReminderTitle(reminder))}</span>
          <span class="pp-panel-arrow" aria-hidden="true"></span>
        </button>
      </h3>
      <div class="pp-panel-body alerts-reminder-card-body">
        <div class="todo-card-meta">
          <span class="todo-chip">${future ? 'Starts' : 'Started'} ${escapeHtml(formatAlertReminderDateTime(getAlertReminderStartAt(reminder)))}</span>
          <span class="todo-chip">Ends ${escapeHtml(formatAlertReminderDateTime(getAlertReminderEndAt(reminder)))}</span>
          <span class="todo-chip">${escapeHtml(getAlertReminderRepeatLabel(reminder.repeat))}</span>
          ${roles ? `<span class="todo-chip">${escapeHtml(roles)}</span>` : ''}
        </div>
        ${details ? `<p class="alerts-reminder-card-details">${escapeHtml(details)}</p>` : ''}
        <div class="todo-card-manage">
          <div class="todo-action-toggle" role="group" aria-label="Message actions">
            <button type="button" class="${editing ? 'is-editing' : ''}" data-alert-edit="${escapeHtml(reminder.id)}">Edit</button>
            <button type="button" data-todo-delete data-alert-delete="${escapeHtml(reminder.id)}">Delete</button>
          </div>
          <button type="button" class="todo-force-complete-btn alerts-reminder-preview-btn" data-alert-preview="${escapeHtml(reminder.id)}" data-alert-source="active" title="Preview what employees will see">${ALERT_PREVIEW_EYE_ICON}<span>Preview</span></button>
        </div>
      </div>
    </article>`;
}

function renderAlertsCardList(listId, pagerId, key, items, emptyText, future) {
  const list = document.getElementById(listId);
  if (!list) return;
  const pager = document.getElementById(pagerId);
  if (!items.length) {
    list.innerHTML = `<p class="todo-empty">${emptyText}</p>`;
    renderAlertsPager(pager, key, 1);
    return;
  }
  const { items: pageItems, totalPages } = getAlertsPage(items, key);
  list.innerHTML = pageItems.map((item) => renderAlertReminderCard(item, { future })).join('');
  renderAlertsPager(pager, key, totalPages);
}

function getAlertFavoriteHeartMarkup(reminder) {
  return `<button type="button" class="todo-heart-btn${reminder.favorite ? ' is-favorite' : ''}" data-alert-favorite="${escapeHtml(reminder.id)}" aria-label="${reminder.favorite ? 'Remove favorite' : 'Favorite this message'}">
    <span class="todo-heart-icon" aria-hidden="true">♥</span>
  </button>`;
}

function renderAlertsTable(hostId, key, rows, emptyText, columns, rowMarkup) {
  const host = document.getElementById(hostId);
  if (!host) return;
  if (!rows.length) {
    host.innerHTML = `<p class="todo-table-empty">${emptyText}</p>`;
    return;
  }
  const { items, totalPages } = getAlertsPage(rows, key);
  host.innerHTML = `
    <div class="todo-table-scroll">
      <table class="todo-table">
        <thead><tr>${columns.map((column) => `<th>${column}</th>`).join('')}</tr></thead>
        <tbody>${items.map(rowMarkup).join('')}</tbody>
      </table>
    </div>
    <div class="pp-pagination-host"></div>`;
  renderAlertsPager(host.querySelector('.pp-pagination-host'), key, totalPages);
}

function getAlertTableTitleCell(reminder, source, actions) {
  return `<td class="todo-table-title-cell">
    <div class="todo-table-title-text">${escapeHtml(getAlertReminderTitle(reminder, 90))}</div>
    <div class="todo-table-row-actions" aria-label="Message actions">
      ${actions.includes('edit') ? `<button type="button" data-alert-edit="${escapeHtml(reminder.id)}">Edit</button>` : ''}
      ${actions.includes('delete') ? `<button type="button" data-alert-delete="${escapeHtml(reminder.id)}">Delete</button>` : ''}
      <button type="button" data-alert-redeploy="${escapeHtml(reminder.id)}" data-alert-source="${source}">Redeploy</button>
      <button type="button" data-alert-preview="${escapeHtml(reminder.id)}" data-alert-source="${source}">Preview</button>
    </div>
  </td>`;
}

function renderAlertsReminderLists() {
  renderAlertsPickers();
  const now = new Date();
  const filtered = alertsRemindersData.active.filter(isAlertReminderShownForFilter);
  const active = filtered.filter((item) => !isAlertReminderFuture(item, now));
  const future = filtered
    .filter((item) => isAlertReminderFuture(item, now))
    .sort((a, b) => (getAlertReminderStartAt(a)?.getTime() || 0) - (getAlertReminderStartAt(b)?.getTime() || 0));
  const scope = getAlertsSelectedFacilityNames().length ? ' for the selected facilities' : '';
  renderAlertsCardList('activeAlertsRemindersList', 'activeAlertsRemindersPager', 'active', active,
    `No alerts or reminders are currently deployed${scope}.`, false);
  renderAlertsCardList('futureAlertsRemindersList', 'futureAlertsRemindersPager', 'future', future,
    `No alerts or reminders are scheduled to start later${scope}.`, true);

  // Favorites: every favorited message, deployed or in history
  const seen = new Set();
  const favorites = [
    ...alertsRemindersData.active.map((item) => ({ item, source: 'active' })),
    ...alertsRemindersData.history.map((item) => ({ item, source: 'history' })),
  ].filter(({ item }) => item.favorite && !seen.has(item.id) && seen.add(item.id))
    .sort((a, b) => String(b.item.updatedAt || '').localeCompare(String(a.item.updatedAt || '')));
  renderAlertsTable('alertsRemindersFavoritesTable', 'favorites', favorites, 'No favorite alerts or reminders yet.',
    ['Favorite', 'Message', 'Type', 'Starts', 'Ends', 'Repeat'],
    ({ item, source }) => `
      <tr class="todo-table-row" data-alert-reminder-id="${escapeHtml(item.id)}" data-alert-reminder-source="${source}">
        <td>${getAlertFavoriteHeartMarkup(item)}</td>
        ${getAlertTableTitleCell(item, source, source === 'active' ? ['edit', 'delete'] : [])}
        <td>${item.type === 'reminder' ? 'Reminder' : 'Alert'}</td>
        <td>${escapeHtml(formatAlertReminderDateTime(getAlertReminderStartAt(item)))}</td>
        <td>${escapeHtml(formatAlertReminderDateTime(getAlertReminderEndAt(item)))}</td>
        <td>${escapeHtml(getAlertReminderRepeatLabel(item.repeat))}</td>
      </tr>`);

  renderAlertsTable('alertsRemindersHistoryList', 'history', alertsRemindersData.history, 'No alert or reminder history yet.',
    ['Favorite', 'Message', 'Type', 'Starts', 'Ends', 'Repeat', 'Status'],
    (item) => `
      <tr class="todo-table-row" data-alert-reminder-id="${escapeHtml(item.id)}" data-alert-reminder-source="history">
        <td>${getAlertFavoriteHeartMarkup(item)}</td>
        ${getAlertTableTitleCell(item, 'history', [])}
        <td>${item.type === 'reminder' ? 'Reminder' : 'Alert'}</td>
        <td>${escapeHtml(formatAlertReminderDateTime(getAlertReminderStartAt(item)))}</td>
        <td>${escapeHtml(formatAlertReminderDateTime(getAlertReminderEndAt(item)))}</td>
        <td>${escapeHtml(getAlertReminderRepeatLabel(item.repeat))}</td>
        <td>${item.deletedAt ? `Deleted — ${escapeHtml(formatAlertReminderDateTime(new Date(item.deletedAt)))}` : 'Ended'}</td>
      </tr>`);
}

async function toggleAlertReminderFavorite(id) {
  let found = false;
  ['active', 'history'].forEach((key) => {
    alertsRemindersData[key] = alertsRemindersData[key].map((item) => {
      if (item.id !== id) return item;
      found = true;
      return { ...item, favorite: !item.favorite };
    });
  });
  if (!found) return;
  renderAlertsReminderLists();
  try {
    await saveAlertsRemindersSettings();
  } catch (err) {
    console.error('[PoolPro] Error saving favorite:', err);
    setAlertsReminderMessage('Unable to save this favorite right now.', true);
  }
}

function setupAlertsRemindersUI() {
  const section = document.getElementById('alertsRemindersSettings');
  if (!section || section.dataset.alertsRemindersBound === 'true') return;
  section.dataset.alertsRemindersBound = 'true';
  setupAlertReminderEmployeeExclusionSearch();
  setupAlertReminderFacilityExclusionSelect();

  section.addEventListener('click', async (event) => {
    const typeBtn = event.target.closest('.alerts-type-option');
    if (typeBtn) {
      setAlertReminderType(typeBtn.dataset.alertType);
      return;
    }
    const toolbarBtn = event.target.closest('[data-alert-cmd]');
    if (toolbarBtn) {
      event.preventDefault();
      const editor = document.getElementById('alertsReminderEditor');
      editor?.focus();
      document.execCommand(toolbarBtn.dataset.alertCmd, false, null);
      refreshRichTextToolbar(toolbarBtn.closest('.alerts-editor-toolbar'), editor);
      return;
    }

    if (event.target.closest('#alertReminderSaveBtn')) {
      event.preventDefault();
      await handleSaveAlertReminder();
      return;
    }

    if (event.target.closest('#alertReminderClearBtn')) {
      event.preventDefault();
      clearAlertsReminderForm();
      return;
    }

    const excludedRemove = event.target.closest('.alerts-excluded-remove');
    if (excludedRemove) {
      event.preventDefault();
      const chip = excludedRemove.closest('[data-excluded-employee-key], [data-excluded-facility-key]');
      if (chip) chip.remove();
      return;
    }

    const cardToggle = event.target.closest('[data-alert-card-toggle]');
    if (cardToggle) {
      // The shared section toggle folds it; remember the choice for re-renders
      const id = cardToggle.dataset.alertCardToggle;
      setTimeout(() => {
        const openCards = getAlertsListState().openCards;
        if (cardToggle.getAttribute('aria-expanded') === 'true') openCards.add(id);
        else openCards.delete(id);
      }, 0);
      return;
    }

    const favoriteBtn = event.target.closest('[data-alert-favorite]');
    if (favoriteBtn) {
      event.preventDefault();
      await toggleAlertReminderFavorite(favoriteBtn.dataset.alertFavorite);
      return;
    }

    const previewBtn = event.target.closest('[data-alert-preview]');
    if (previewBtn) {
      event.preventDefault();
      const reminder = findAlertReminderEntry(previewBtn.dataset.alertPreview, previewBtn.dataset.alertSource);
      if (reminder) {
        const normalized = normalizeAlertReminder(reminder);
        showActiveAlertReminderPopup([normalized], normalized.type === 'reminder' ? 'reminder' : 'alert');
      }
      return;
    }

    const deleteBtn = event.target.closest('[data-alert-delete]');
    if (deleteBtn) {
      event.preventDefault();
      await deleteAlertReminder(deleteBtn.dataset.alertDelete);
      return;
    }

    const editBtn = event.target.closest('[data-alert-edit]');
    if (editBtn) {
      event.preventDefault();
      const reminder = findAlertReminderEntry(editBtn.dataset.alertEdit, 'active');
      if (reminder) populateAlertsReminderForm(reminder, 'active');
      return;
    }

    const redeployBtn = event.target.closest('[data-alert-redeploy]');
    if (redeployBtn) {
      event.preventDefault();
      const reminder = findAlertReminderEntry(redeployBtn.dataset.alertRedeploy, redeployBtn.dataset.alertSource);
      // Loads a copy into the generator; deploying it creates a new alert or reminder
      if (reminder) populateAlertsReminderForm(reminder, 'history');
      return;
    }

    // Table rows: click to show that row's actions (same as the To Do List tables)
    const tableRow = event.target.closest('.todo-table-row');
    if (tableRow && !event.target.closest('button, a, input, select, textarea')) {
      const wasOpen = tableRow.classList.contains('is-actions-visible');
      tableRow.closest('tbody')?.querySelectorAll('.todo-table-row.is-actions-visible').forEach((row) => {
        if (row !== tableRow) row.classList.remove('is-actions-visible');
      });
      tableRow.classList.toggle('is-actions-visible', !wasOpen);
    }
  });

  const alertsToolbar = section.querySelector('.alerts-editor-toolbar');
  const alertsEditor = document.getElementById('alertsReminderEditor');
  alertsToolbar?.addEventListener('mousedown', (event) => {
    // Keep the editor's selection when a format button is pressed
    if (event.target.closest('[data-alert-cmd]')) event.preventDefault();
  });
  if (alertsToolbar && alertsEditor) bindRichTextToolbar(alertsToolbar, alertsEditor, '[data-alert-cmd]', 'alertCmd');

  section.addEventListener('change', (event) => {
    if (event.target?.id === 'alertReminderFontSize') {
      applyAlertReminderEditorFontSize(event.target.value);
    }
  });
}

// ---- Rich text toolbars: Bold / Italic / Underline stay red while that format is on
// at the cursor, or anywhere in the highlighted text ----
const RICH_TEXT_STATE_COMMANDS = ['bold', 'italic', 'underline'];

function getRichTextSelectionFormats(editor) {
  const formats = { bold: false, italic: false, underline: false };
  const selection = window.getSelection();
  if (!editor || !selection || !selection.rangeCount) return formats;
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.commonAncestorContainer)) return formats;

  const check = (node) => {
    let el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!el) return;
    const style = getComputedStyle(el);
    if (Number.parseInt(style.fontWeight, 10) >= 600) formats.bold = true;
    if (style.fontStyle === 'italic' || style.fontStyle === 'oblique') formats.italic = true;
    while (el && editor.contains(el)) {
      if (String(getComputedStyle(el).textDecorationLine || '').includes('underline')) { formats.underline = true; break; }
      if (el === editor) break;
      el = el.parentElement;
    }
  };

  if (range.collapsed) {
    // Typing: the browser's pending format (e.g. Bold pressed with nothing selected)
    RICH_TEXT_STATE_COMMANDS.forEach((cmd) => {
      try { if (document.queryCommandState(cmd)) formats[cmd] = true; } catch (_) { /* unsupported */ }
    });
    return formats;
  }

  // Highlighted text: on if any of the highlighted text carries the format
  const walker = document.createTreeWalker(range.commonAncestorContainer.nodeType === Node.TEXT_NODE
    ? range.commonAncestorContainer.parentNode
    : range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  let node = walker.currentNode.nodeType === Node.TEXT_NODE ? walker.currentNode : walker.nextNode();
  while (node) {
    if (node.textContent.trim() && range.intersectsNode(node)) check(node);
    node = walker.nextNode();
  }
  RICH_TEXT_STATE_COMMANDS.forEach((cmd) => {
    try { if (document.queryCommandState(cmd)) formats[cmd] = true; } catch (_) { /* unsupported */ }
  });
  return formats;
}

function refreshRichTextToolbar(toolbar, editor) {
  if (!toolbar || !editor) return;
  const formats = getRichTextSelectionFormats(editor);
  const selection = window.getSelection();
  const inEditor = !!(selection?.rangeCount && editor.contains(selection.getRangeAt(0).commonAncestorContainer));
  toolbar.querySelectorAll('button').forEach((button) => {
    const cmd = button.dataset.alertCmd || button.dataset.todoCmd || button.dataset.trainingFormat || '';
    if (!RICH_TEXT_STATE_COMMANDS.includes(cmd)) return;
    const active = inEditor && !!formats[cmd];
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

function bindRichTextToolbar(toolbar, editor) {
  if (!toolbar || !editor || toolbar.dataset.richTextBound === 'true') return;
  toolbar.dataset.richTextBound = 'true';
  const refresh = () => refreshRichTextToolbar(toolbar, editor);
  document.addEventListener('selectionchange', () => {
    const selection = window.getSelection();
    // Leave the buttons as they are while focus is on the toolbar itself
    if (selection?.rangeCount && !editor.contains(selection.getRangeAt(0).commonAncestorContainer) && toolbar.contains(document.activeElement)) return;
    refresh();
  });
  ['keyup', 'mouseup', 'input', 'focus', 'blur'].forEach((type) => editor.addEventListener(type, refresh));
}

window.poolproBindRichTextToolbar = bindRichTextToolbar;
window.poolproRefreshRichTextToolbar = refreshRichTextToolbar;

// ---- Rich text font size picker (To Do description, Training notes), styled like the Alerts and
// Reminders one. Applies to the highlighted text, or to the whole box when nothing is highlighted.
// Saved inside the text as <font size="2–6">, so it shows wherever the text is shown.
const RICH_TEXT_FONT_SIZE_OPTIONS = [
  { value: '', label: 'Font Size: Default' },
  { value: '2', label: 'Small' },
  { value: '3', label: 'Normal' },
  { value: '4', label: 'Large' },
  { value: '5', label: 'Extra Large' },
  { value: '6', label: 'Huge' },
];
const RICH_TEXT_FONT_SIZE_MARKER = '7'; // temporary marker size while applying (not offered as a choice)

function getRichTextFontSizeOptionsMarkup() {
  return RICH_TEXT_FONT_SIZE_OPTIONS.map(({ value, label }) => `<option value="${value}">${escapeHtml(label)}</option>`).join('');
}

function bindRichTextFontSize(select, editor) {
  if (!select || !editor || select.dataset.fontSizeBound === 'true') return;
  select.dataset.fontSizeBound = 'true';
  if (!select.options.length) select.innerHTML = getRichTextFontSizeOptionsMarkup();
  let savedRange = null;

  const rangeInEditor = () => {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return null;
    const range = selection.getRangeAt(0);
    return editor.contains(range.commonAncestorContainer) ? range : null;
  };
  // Show the size at the cursor
  const syncSelect = () => {
    const range = rangeInEditor();
    if (!range) return;
    savedRange = range.cloneRange();
    let node = range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer : range.startContainer.parentElement;
    const font = node?.closest?.('font[size]');
    const size = font && editor.contains(font) ? font.getAttribute('size') : '';
    select.value = RICH_TEXT_FONT_SIZE_OPTIONS.some((option) => option.value === size) ? size : '';
  };
  document.addEventListener('selectionchange', syncSelect);

  select.addEventListener('change', () => {
    const value = select.value;
    editor.focus();
    let range = savedRange && editor.contains(savedRange.commonAncestorContainer) ? savedRange : null;
    const wholeBox = !range || range.collapsed;
    if (wholeBox) {
      range = document.createRange();
      range.selectNodeContents(editor);
    }
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    try { document.execCommand('styleWithCSS', false, false); } catch (_) { /* unsupported */ }
    document.execCommand('fontSize', false, RICH_TEXT_FONT_SIZE_MARKER);
    let lastSized = null;
    editor.querySelectorAll(`font[size="${RICH_TEXT_FONT_SIZE_MARKER}"]`).forEach((marker) => {
      // The new size replaces any size already inside the selection
      marker.querySelectorAll('font[size]').forEach((inner) => inner.replaceWith(...inner.childNodes));
      if (value) {
        marker.setAttribute('size', value);
        lastSized = marker;
      } else {
        marker.replaceWith(...marker.childNodes);
      }
    });
    editor.normalize();
    if (wholeBox) {
      // Cursor at the end of the text, inside the new size, so typing continues in it
      const caret = document.createRange();
      caret.selectNodeContents(lastSized || editor);
      caret.collapse(false);
      selection.removeAllRanges();
      selection.addRange(caret);
    }
    select.value = value;
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

window.poolproBindRichTextFontSize = bindRichTextFontSize;
window.poolproRichTextFontSizeOptionsMarkup = getRichTextFontSizeOptionsMarkup;

window.showPoolProConfirmation = (options) => showPoolProConfirmation(options);

// Styled replacement for the browser's prompt(): resolves to the typed text, or null if cancelled.
function showPoolProPrompt({
  title = 'Confirm',
  message = '',
  confirmText = 'Confirm',
  inputType = 'text',
  placeholder = '',
  autocomplete = 'off',
} = {}) {
  return new Promise((resolve) => {
    let modal = document.getElementById('poolproPromptModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'poolproPromptModal';
      modal.className = 'poolpro-confirm-modal';
      document.body.appendChild(modal);
    }
    modal.innerHTML = `
      <form class="poolpro-confirm-card poolpro-prompt-card" role="dialog" aria-modal="true" aria-labelledby="poolproPromptTitle" novalidate>
        <h3 id="poolproPromptTitle">${escapeHtml(title)}</h3>
        <p>${escapeHtml(message)}</p>
        <input class="poolpro-prompt-input" type="${inputType === 'password' ? 'password' : 'text'}" placeholder="${escapeHtml(placeholder)}" autocomplete="${escapeHtml(autocomplete)}" aria-label="${escapeHtml(message || title)}">
        <div class="poolpro-confirm-actions">
          <button type="button" class="submit-btn" data-prompt-cancel>Cancel</button>
          <button type="submit" class="submit-btn danger-button" data-prompt-ok>${escapeHtml(confirmText)}</button>
        </div>
      </form>
    `;
    const form = modal.querySelector('form');
    const input = modal.querySelector('.poolpro-prompt-input');
    let settled = false;
    const close = (value) => {
      if (settled) return;
      settled = true;
      modal.removeEventListener('click', handleBackdropClick);
      document.removeEventListener('keydown', handleKeydown, true);
      closePoolProModal(modal);
      setTimeout(() => resolve(value), 320);
    };
    const handleBackdropClick = (event) => {
      if (event.target === modal) close(null);
    };
    const handleKeydown = (event) => {
      if (event.key === 'Escape') close(null);
    };
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      close(input.value);
    });
    modal.querySelector('[data-prompt-cancel]')?.addEventListener('click', () => close(null), { once: true });
    modal.addEventListener('click', handleBackdropClick);
    document.addEventListener('keydown', handleKeydown, true);
    openPoolProModal(modal);
    setTimeout(() => input.focus(), 60);
  });
}

window.showPoolProPrompt = (options) => showPoolProPrompt(options);

function showPoolProConfirmation({ title = 'Confirm Action', message = '', confirmText = 'Confirm' } = {}) {
  return new Promise((resolve) => {
    let modal = document.getElementById('poolproConfirmModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'poolproConfirmModal';
      modal.className = 'poolpro-confirm-modal';
      document.body.appendChild(modal);
    }
    modal.innerHTML = `
      <div class="poolpro-confirm-card">
        <h3>${escapeHtml(title)}</h3>
        <p>${escapeHtml(message)}</p>
        <div class="poolpro-confirm-actions">
          <button type="button" class="submit-btn" data-confirm-cancel>Cancel</button>
          <button type="button" class="submit-btn danger-button" data-confirm-ok>${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `;
    const handleBackdropClick = (event) => {
      if (event.target === modal) close(false);
    };
    const close = (result) => {
      modal.removeEventListener('click', handleBackdropClick);
      closePoolProModal(modal);
      setTimeout(() => {
        resolve(result);
      }, 320);
    };
    modal.querySelector('[data-confirm-cancel]')?.addEventListener('click', () => close(false), { once: true });
    modal.querySelector('[data-confirm-ok]')?.addEventListener('click', () => close(true), { once: true });
    modal.addEventListener('click', handleBackdropClick);
    openPoolProModal(modal);
  });
}

async function deleteAlertReminder(id) {
  const reminder = alertsRemindersData.active.find((item) => item.id === id);
  if (!reminder) return;
  const confirmed = await showPoolProConfirmation({
    title: 'Delete Reminder',
    message: 'Delete this deployed alert or reminder? It will move to history.',
    confirmText: 'Delete',
  });
  if (!confirmed) return;

  const deletedReminder = normalizeAlertReminder({
    ...reminder,
    deletedAt: new Date().toISOString(),
  });
  alertsRemindersData.active = alertsRemindersData.active.filter((item) => item.id !== id);
  alertsRemindersData.history = [deletedReminder, ...alertsRemindersData.history.filter((item) => item.id !== id)];

  try {
    await saveAlertsRemindersSettings();
    renderAlertsReminderLists();
    if (alertsReminderEditing.id === id) clearAlertsReminderForm();
    setAlertsReminderMessage('Reminder deleted and moved to history.');
  } catch (err) {
    console.error('[PoolPro] Error deleting alert reminder:', err);
    setAlertsReminderMessage('Unable to delete this reminder right now.', true);
  }
}

function isTimeWithinReminderWindow(now, startTime, endTime) {
  const [startH, startM] = String(startTime || '').split(':').map(Number);
  const [endH, endM] = String(endTime || '').split(':').map(Number);
  if (!Number.isFinite(startH) || !Number.isFinite(endH)) return false;
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const startMinutes = startH * 60 + (Number.isFinite(startM) ? startM : 0);
  const endMinutes = endH * 60 + (Number.isFinite(endM) ? endM : 0);
  if (startMinutes <= endMinutes) return nowMinutes >= startMinutes && nowMinutes <= endMinutes;
  return nowMinutes >= startMinutes || nowMinutes <= endMinutes;
}

function parseTimeParts(value) {
  const [hours, minutes] = String(value || '').split(':').map(Number);
  return {
    hours: Number.isFinite(hours) ? hours : 0,
    minutes: Number.isFinite(minutes) ? minutes : 0,
  };
}

function setDateTimeFromTime(date, timeValue) {
  const result = new Date(date);
  const { hours, minutes } = parseTimeParts(timeValue);
  result.setHours(hours, minutes, 0, 0);
  return result;
}

function endOfDate(date) {
  const result = new Date(date);
  result.setHours(23, 59, 59, 999);
  return result;
}

function addDays(date, days) {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

function addMonthsClamped(date, months) {
  const desiredDay = date.getDate();
  const result = new Date(date.getFullYear(), date.getMonth() + months, 1, 0, 0, 0, 0);
  const lastDay = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate();
  result.setDate(Math.min(desiredDay, lastDay));
  return result;
}

function getMonthlyRepeatOccurrenceStart(startDate, now, startTime) {
  const monthDiff = (now.getFullYear() - startDate.getFullYear()) * 12 + (now.getMonth() - startDate.getMonth());
  let candidate = addMonthsClamped(startDate, Math.max(0, monthDiff));
  if (candidate > new Date(now.getFullYear(), now.getMonth(), now.getDate())) {
    candidate = addMonthsClamped(startDate, Math.max(0, monthDiff - 1));
  }
  return setDateTimeFromTime(candidate, startTime);
}

function getAlertReminderRepeatWindow(reminder, now = new Date()) {
  const startDate = parseDateOnly(reminder.startDate);
  const endDate = parseDateOnly(reminder.endDate);
  if (!startDate || !endDate) return null;
  const finalEnd = endOfDate(endDate);
  if (now < startDate || now > finalEnd) return null;

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dayDiff = Math.floor((today - startDate) / (24 * 60 * 60 * 1000));
  if (dayDiff < 0) return null;

  let windowStart = null;
  let windowEnd = null;
  if (reminder.repeat === 'None') {
    // Not repeating: one window from the start date/time to the end date/time
    windowStart = setDateTimeFromTime(startDate, reminder.startTime);
    windowEnd = setDateTimeFromTime(endDate, reminder.endTime);
  } else if (reminder.repeat === 'Hourly') {
    const hourStart = new Date(now);
    hourStart.setMinutes(0, 0, 0);
    const scheduledStart = setDateTimeFromTime(today, reminder.startTime);
    const scheduledEnd = setDateTimeFromTime(today, reminder.endTime);
    windowEnd = new Date(hourStart);
    windowEnd.setMinutes(59, 59, 999);
    if (scheduledStart > scheduledEnd) {
      if (!isTimeWithinReminderWindow(hourStart, reminder.startTime, reminder.endTime)) return null;
      windowStart = hourStart;
    } else {
      if (hourStart > scheduledEnd || windowEnd < scheduledStart) return null;
      windowStart = hourStart > scheduledStart ? hourStart : scheduledStart;
    }
  } else if (reminder.repeat === 'Weekly' || reminder.repeat === 'Biweekly') {
    const intervalDays = reminder.repeat === 'Biweekly' ? 14 : 7;
    const periodIndex = Math.floor(dayDiff / intervalDays);
    const periodStartDate = addDays(startDate, periodIndex * intervalDays);
    windowStart = setDateTimeFromTime(periodStartDate, reminder.startTime);
    windowEnd = addDays(periodStartDate, intervalDays);
    windowEnd.setMilliseconds(-1);
  } else if (reminder.repeat === 'Monthly') {
    windowStart = getMonthlyRepeatOccurrenceStart(startDate, now, reminder.startTime);
    const nextOccurrence = addMonthsClamped(parseDateOnly(formatDateInputValue(windowStart)), 1);
    windowEnd = new Date(nextOccurrence);
    windowEnd.setMilliseconds(-1);
  } else {
    windowStart = setDateTimeFromTime(today, reminder.startTime);
    windowEnd = endOfDate(today);
  }

  if (!windowStart || !windowEnd) return null;
  if (windowEnd > finalEnd) windowEnd = finalEnd;
  if (now < windowStart || now > windowEnd) return null;
  return { start: windowStart, end: windowEnd };
}

function isAlertReminderDueNow(reminder, now = new Date()) {
  const startDate = parseDateOnly(reminder.startDate);
  const endDate = parseDateOnly(reminder.endDate);
  if (!startDate || !endDate) return false;
  endDate.setHours(23, 59, 59, 999);
  if (now < startDate || now > endDate) return false;
  if (reminder.continueUntilComplete && reminder.cancelFormKey) {
    return !!getAlertReminderRepeatWindow(reminder, now);
  }
  if (reminder.repeat === 'None') {
    return now >= setDateTimeFromTime(startDate, reminder.startTime) &&
      now <= setDateTimeFromTime(parseDateOnly(reminder.endDate), reminder.endTime);
  }
  if (!isTimeWithinReminderWindow(now, reminder.startTime, reminder.endTime)) return false;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dayDiff = Math.floor((today - startDate) / (24 * 60 * 60 * 1000));
  if (dayDiff < 0) return false;
  if (reminder.repeat === 'Weekly') return dayDiff % 7 === 0;
  if (reminder.repeat === 'Biweekly') return dayDiff % 14 === 0;
  if (reminder.repeat === 'Monthly') return now.getDate() === startDate.getDate();
  return true;
}

function canDisplayLoginAlertReminders() {
  return !!auth.currentUser?.emailVerified || hasFreshSupervisorToken() || hasActivePoolProSession();
}

function getAlertReminderShownKey(reminder, now = new Date()) {
  const dateKey = formatDateInputValue(now);
  const repeatKey = reminder.repeat === 'None'
    ? 'once'
    : reminder.repeat === 'Hourly'
      ? `${dateKey}:${String(now.getHours()).padStart(2, '0')}`
      : dateKey;
  return `poolproAlertReminderShown:${reminder.id}:${repeatKey}`;
}

function normalizeAlertFacilityKey(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^\w\s-]/g, '');
}

function getCurrentAlertReminderRoleKey() {
  if (isSupervisor()) return 'supervisor';
  return getRoleKeyForAccessMode(getRequestedAccessMode());
}

function isAlertReminderRoleAllowed(reminder) {
  const roles = normalizeAlertReminderRoles(reminder.roles);
  return roles.includes(getCurrentAlertReminderRoleKey());
}

function isAlertReminderEmployeeExcluded(reminder) {
  const excluded = new Set(normalizeAlertReminderExcludedEmployees(reminder.excludedEmployees));
  if (!excluded.size) return false;
  const currentKeys = getCurrentIdentityKeys();
  const currentRecord = typeof window.getCurrentEmployeeRecord === 'function'
    ? window.getCurrentEmployeeRecord()
    : null;
  if (currentRecord) {
    currentKeys.push(
      currentRecord.email,
      currentRecord.id,
      currentRecord.employeeId,
      currentRecord.username,
      getEmployeeRoleKey(currentRecord)
    );
  }
  return [...new Set(currentKeys.map(normalizeIdentityKey).filter(Boolean))]
    .some((key) => excluded.has(key));
}

function isAlertReminderFacilityExcluded(reminder) {
  const excluded = new Set(normalizeAlertReminderExcludedFacilities(reminder.excludedFacilities));
  if (!excluded.size) return false;
  const currentFacilityKey = getCurrentAlertReminderFacilityKey();
  return !!currentFacilityKey && excluded.has(currentFacilityKey);
}

function getCurrentAlertReminderFacilityKey() {
  const currentRecord = typeof window.getCurrentEmployeeRecord === 'function'
    ? window.getCurrentEmployeeRecord()
    : null;
  const values = [
    currentRecord?.homePool,
    currentRecord?.facilityName,
    currentRecord?.pool,
  ];
  try {
    values.push(
      sessionStorage.getItem('chemlogEmployeeHomePool'),
      localStorage.getItem('chemlogEmployeeHomePool')
    );
  } catch (_) { /* ignore */ }
  return normalizeAlertFacilityKey(values.find((value) => String(value || '').trim()));
}

function getAlertSubmissionFacilityKey(record = {}, config = {}) {
  const fields = Array.isArray(config.facilityFields) ? config.facilityFields : [];
  const direct = fields.map((field) => record?.[field]).find((value) => String(value || '').trim());
  return normalizeAlertFacilityKey(direct);
}

function getAlertSubmissionDate(record = {}, config = {}) {
  const fields = Array.isArray(config.timeFields) ? config.timeFields : [];
  for (const field of fields) {
    const date = toDateObject(record?.[field]);
    if (date) return date;
  }
  return null;
}

async function getAlertReminderFacilityPoolDoc(facilityKey) {
  if (!facilityKey) return null;
  const cached = poolsCacheAll.find((poolDoc) => normalizeAlertFacilityKey(getPoolName(poolDoc)) === facilityKey);
  if (cached) return cached;

  try {
    const snap = await getDocs(collection(db, 'pools'));
    const pools = snap.docs.map((docSnap) => ({
      id: docSnap.id,
      ...docSnap.data(),
    }));
    if (pools.length) {
      poolsCacheAll = pools;
      poolsCache = filterPoolsBySelectedMarkets(pools);
    }
    return pools.find((poolDoc) => normalizeAlertFacilityKey(getPoolName(poolDoc)) === facilityKey) || null;
  } catch (err) {
    console.warn('[PoolPro] Unable to load facility rules for alert reminder completion checks:', err);
    return null;
  }
}

async function hasFacilityWeeklyBackwashingCompleteForAlertReminder(facilityKey, now = new Date()) {
  const weekKey = getOperationalWeekKey(now);
  const cacheKey = ['weeklyBackwashComplete', facilityKey, weekKey].join(':');
  if (alertReminderCompletionCache.has(cacheKey)) return alertReminderCompletionCache.get(cacheKey);

  try {
    const poolDoc = await getAlertReminderFacilityPoolDoc(facilityKey);
    if (!poolDoc) {
      alertReminderCompletionCache.set(cacheKey, false);
      return false;
    }

    await loadOperationalStatusLogs();
    const facilityName = getPoolName(poolDoc);
    const poolCount = Math.max(1, Number(poolDoc.numPools || poolDoc.poolCount || 1));
    const requiredPoolIndexes = [];
    for (let idx = 0; idx < poolCount; idx += 1) {
      if (poolRequiresWeeklyBackwashing(poolDoc, idx)) requiredPoolIndexes.push(idx);
    }

    const complete = !requiredPoolIndexes.length || requiredPoolIndexes.every((idx) => {
      const latestBackwash = getLatestOperationalStatus(facilityName, idx, 'backwash');
      return getEffectiveWeeklyBackwashStatus(latestBackwash || {}, now) === 'Yes';
    });
    alertReminderCompletionCache.set(cacheKey, complete);
    return complete;
  } catch (err) {
    console.warn('[PoolPro] Unable to check weekly backwashing alert reminder status:', err);
    alertReminderCompletionCache.set(cacheKey, false);
    return false;
  }
}

function getAlertCompletionWindow(period, now = new Date(), reminder = {}) {
  const current = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const key = normalizeAlertCancelPeriod(period);
  const option = ALERT_REMINDER_CANCEL_PERIOD_OPTIONS.find((item) => item.key === key);
  const end = new Date(current);
  let start;

  // Calendar weeks run Sunday through Saturday
  const startOfWeek = (date) => {
    const result = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    result.setDate(result.getDate() - result.getDay());
    return result;
  };

  if (option?.hours) {
    start = new Date(current.getTime() - option.hours * 60 * 60 * 1000);
  } else if (key === 'since-posted') {
    // Posted = last deployed/redeployed (falls back to when it was created)
    start = new Date(reminder.redeployedAt || reminder.createdAt || current);
    if (Number.isNaN(start.getTime())) start = new Date(current);
  } else if (key === 'current-week') {
    start = startOfWeek(current);
  } else if (key === 'current-or-recent-week') {
    start = addDays(startOfWeek(current), -7);
  } else if (key === 'current-month') {
    start = new Date(current.getFullYear(), current.getMonth(), 1);
  } else {
    start = new Date(current.getTime() - 24 * 60 * 60 * 1000);
  }

  return { start, end };
}

async function hasFacilitySubmissionForAlertReminder(reminder, now = new Date()) {
  const config = getAlertCancelFormConfig(reminder.cancelFormKey);
  if (!config) return false;
  const facilityKey = getCurrentAlertReminderFacilityKey();
  if (!facilityKey) return false;
  if (config.completionType === 'weeklyBackwash') {
    return hasFacilityWeeklyBackwashingCompleteForAlertReminder(facilityKey, now);
  }
  if (!config.collection) return false;
  const { start, end } = getAlertCompletionWindow(reminder.cancelPeriod, now, reminder);
  const cacheKey = [
    config.key,
    facilityKey,
    normalizeAlertCancelPeriod(reminder.cancelPeriod),
    start.getTime(),
    end.getTime(),
  ].join(':');
  if (alertReminderCompletionCache.has(cacheKey)) return alertReminderCompletionCache.get(cacheKey);

  try {
    // Read only the submissions inside the reminder's time window, not the whole collection.
    const windowField = config.windowField || 'timestamp';
    const toValue = (date) => (config.windowFieldType === 'iso' ? date.toISOString() : Timestamp.fromDate(date));
    const snap = await getDocs(query(
      collection(db, config.collection),
      where(windowField, '>=', toValue(start)),
      where(windowField, '<=', toValue(end))
    ));
    const found = snap.docs.some((docSnap) => {
      const data = docSnap.data() || {};
      if (getAlertSubmissionFacilityKey(data, config) !== facilityKey) return false;
      const submittedAt = getAlertSubmissionDate(data, config);
      return !!submittedAt && submittedAt >= start && submittedAt <= end;
    });
    alertReminderCompletionCache.set(cacheKey, found);
    return found;
  } catch (err) {
    console.warn('[PoolPro] Unable to check alert reminder completion status:', err);
    alertReminderCompletionCache.set(cacheKey, false);
    return false;
  }
}

function getAlertReminderPopupStyle(reminder) {
  const fontSize = normalizeAlertReminderFontSize(reminder.fontSize);
  return fontSize ? `font-size: ${fontSize}px;` : '';
}

async function maybeShowActiveAlertRemindersOnPageLoad() {
  if (!alertsRemindersLoaded || alertsReminderPopupChecked || !canDisplayLoginAlertReminders()) return;
  alertsReminderPopupChecked = true;
  const now = new Date();
  const due = [];
  for (const rawItem of alertsRemindersData.active) {
    const item = normalizeAlertReminder(rawItem);
    if (!isAlertReminderDueNow(item, now)) continue;
    if (!isAlertReminderRoleAllowed(item)) continue;
    if (isAlertReminderEmployeeExcluded(item)) continue;
    if (isAlertReminderFacilityExcluded(item)) continue;
    // "Each login until complete": remembered for this login session only.
    // "Once per repetition": remembered across logins, for this user.
    const shownStore = item.continueUntilComplete ? sessionStorage : localStorage;
    const key = item.continueUntilComplete
      ? getAlertReminderShownKey(item, now)
      : `${getAlertReminderShownKey(item, now)}:${getCurrentIdentityKeys()[0] || 'user'}`;
    if (shownStore.getItem(key) === 'true') continue;
    if (await hasFacilitySubmissionForAlertReminder(item, now)) continue;
    shownStore.setItem(key, 'true');
    due.push(item);
  }
  if (!due.length) return;
  const alerts = due.filter((item) => item.type !== 'reminder');
  const reminders = due.filter((item) => item.type === 'reminder');
  if (alerts.length) {
    showActiveAlertReminderPopup(alerts, 'alert', reminders.length ? () => showActiveAlertReminderPopup(reminders, 'reminder') : null);
  } else {
    showActiveAlertReminderPopup(reminders, 'reminder');
  }
}

function showActiveAlertReminderPopup(reminders, type = 'alert', onClosed = null) {
  let modal = document.getElementById('poolproAlertReminderPopup');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'poolproAlertReminderPopup';
    modal.className = 'poolpro-alert-popup';
    document.body.appendChild(modal);
  }
  modal.classList.toggle('poolpro-alert-popup--reminder', type === 'reminder');
  modal.innerHTML = `
    <div class="poolpro-alert-popup-card">
      <button type="button" class="poolpro-alert-popup-close" aria-label="Close">&times;</button>
      <div class="poolpro-alert-popup-content">
        ${reminders.map((item) => {
          const style = getAlertReminderPopupStyle(item);
          return `<article class="poolpro-alert-popup-item"${style ? ` style="${escapeHtml(style)}"` : ''}>${sanitizeReminderHtml(item.html)}</article>`;
        }).join('')}
      </div>
    </div>
  `;
  const close = () => {
    closePoolProModal(modal);
    if (onClosed) setTimeout(onClosed, 450);
  };
  modal.querySelector('.poolpro-alert-popup-close')?.addEventListener('click', close);
  openPoolProModal(modal);
}

// ============================================================
// POOL SECTIONS — show/hide pools 3-5 based on pool config
// ============================================================

function updateVisiblePoolSections(numPools) {
  const count = numPools || 2;
  const secondary = document.getElementById('secondaryPoolSection');
  if (secondary) secondary.classList.toggle('hidden', count < 2);
  ['pool3Section', 'pool4Section', 'pool5Section'].forEach((id, i) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (i + 3 <= count) {
      el.classList.remove('hidden');
    } else {
      el.classList.add('hidden');
    }
  });
}

function updatePoolSectionTitles(pool) {
  const sectionIds = ['mainPoolSection', 'secondaryPoolSection', 'pool3Section', 'pool4Section', 'pool5Section'];
  const defaultNames = ['Pool 1 (Main Pool)', 'Pool 2', 'Pool 3', 'Pool 4', 'Pool 5'];
  const rulesForPools = pool?.rules?.pools;

  sectionIds.forEach((id, idx) => {
    const section = document.getElementById(id);
    if (!section) return;
    const h3 = section.querySelector('h3');
    if (!h3) return;
    const customName = Array.isArray(rulesForPools) && String(rulesForPools[idx]?.poolName || '').trim()
      ? String(rulesForPools[idx].poolName).trim()
      : null;
    // "Pool 1 (Family Pool)": the pool number with the name set in the Site Editor
    h3.textContent = customName ? `Pool ${idx + 1} (${customName})` : defaultNames[idx];
  });
}

// ---- Pool Chemistry Log: color comparator in place of the pH / Cl dropdowns ----
// Colors estimated from the physical test kit comparator, highest reading at the top.
const CHEM_COMPARATOR_SCALES = {
  cl: [
    { value: '> 10', label: '>10', color: '#b5146c' },
    { value: '10', label: '10', color: '#cf2580' },
    { value: '7.5', label: '7.5', color: '#d9398f' },
    { value: '5', label: '5', color: '#e1529f' },
    { value: '3', label: '3', color: '#e86db2' },
    { value: '2', label: '2', color: '#ee8dc6' },
    { value: '1', label: '1', color: '#e3b2d2' },
    { value: '0', label: '0', color: '#f1e7ee' },
  ],
  ph: [
    { value: '> 8.0', label: '>8.0', color: '#d4277d' },
    { value: '8.0', label: '8.0', color: '#e0559e' },
    { value: '7.8', label: '7.8', color: '#e66b8f' },
    { value: '7.6', label: '7.6', color: '#e5787c' },
    { value: '7.4', label: '7.4', color: '#e7856b' },
    { value: '7.2', label: '7.2', color: '#e3985b' },
    { value: '7.0', label: '7.0', color: '#dea35c' },
    { value: '< 7.0', label: '<7.0', color: '#e6b86c' },
  ],
};

// The top and bottom rows (>10 / >8.0 and 0 / <7.0) are not on the real test kit,
// so they sit apart from the rest behind a dashed line
function addChemComparatorSplitClass(el, row, rowCount) {
  if (row === 0) el.classList.add('chem-comparator-split-after');
  if (row === rowCount - 1) el.classList.add('chem-comparator-split-before');
}

function buildChemComparatorColumn(kind, select) {
  const scale = CHEM_COMPARATOR_SCALES[kind];
  const column = document.createElement('div');
  column.className = `chem-comparator-column chem-comparator-column--${kind}`;

  const swatches = document.createElement('div');
  swatches.className = 'chem-comparator-swatches';
  scale.forEach((step, row) => {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    swatch.className = 'chem-comparator-swatch';
    swatch.style.background = step.color;
    swatch.dataset.row = String(row);
    swatch.textContent = step.label;
    addChemComparatorSplitClass(swatch, row, scale.length);
    swatch.setAttribute('aria-label', `${kind === 'ph' ? 'pH' : 'Cl'} ${step.value}`);
    swatches.appendChild(swatch);
  });

  // The arrow lane runs beside the swatches: Cl's arrow on the left, pH's on the right
  const lane = document.createElement('div');
  lane.className = 'chem-comparator-lane';
  const thumb = document.createElement('span');
  thumb.className = 'chem-comparator-thumb';
  thumb.textContent = kind === 'cl' ? '▶' : '◀';
  thumb.tabIndex = 0;
  thumb.setAttribute('role', 'slider');
  thumb.setAttribute('aria-label', kind === 'ph' ? 'pH reading' : 'Cl reading');
  lane.appendChild(thumb);

  const sample = document.createElement('div');
  sample.className = 'chem-comparator-samples';
  scale.forEach((step, row) => {
    const cell = document.createElement('span');
    cell.className = 'chem-comparator-sample';
    addChemComparatorSplitClass(cell, row, scale.length);
    sample.appendChild(cell);
  });

  const swatchWrap = document.createElement('div');
  swatchWrap.className = 'chem-comparator-swatch-wrap';
  const head = document.createElement('span');
  head.className = 'chem-comparator-head';
  head.textContent = kind === 'ph' ? 'pH' : 'Cl';
  swatchWrap.appendChild(head);
  swatchWrap.appendChild(swatches);

  if (kind === 'cl') {
    column.appendChild(sample);
    column.appendChild(lane);
    column.appendChild(swatchWrap);
  } else {
    column.appendChild(swatchWrap);
    column.appendChild(lane);
    column.appendChild(sample);
  }

  const rowCount = scale.length;
  const sync = () => {
    const row = scale.findIndex((step) => step.value === select.value);
    column.classList.toggle('is-unset', row < 0);
    swatches.querySelectorAll('.chem-comparator-swatch').forEach((el, i) => el.classList.toggle('is-selected', i === row));
    // Every sample square in the column takes the selected color
    sample.querySelectorAll('.chem-comparator-sample').forEach((el) => {
      el.style.background = row < 0 ? '' : scale[row].color;
    });
    sample.classList.toggle('is-filled', row >= 0);
    // The CSS places the arrow beside row --row (allowing for the split-off top and bottom rows)
    thumb.style.setProperty('--row', String(row < 0 ? 0 : row));
    thumb.style.top = row < 0 ? '50%' : '';
    thumb.setAttribute('aria-valuetext', row < 0 ? 'Not set' : scale[row].value);
  };
  const choose = (row) => {
    const step = scale[Math.min(Math.max(0, row), rowCount - 1)];
    if (select.value !== step.value) {
      select.value = step.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    sync();
  };

  swatches.addEventListener('click', (event) => {
    const swatch = event.target.closest('.chem-comparator-swatch');
    if (swatch) choose(Number(swatch.dataset.row));
  });

  // The row whose swatch is closest to the pointer
  const rowFromEvent = (event) => {
    let best = 0;
    let bestDistance = Infinity;
    swatches.querySelectorAll('.chem-comparator-swatch').forEach((el, i) => {
      const rect = el.getBoundingClientRect();
      const distance = Math.abs(event.clientY - (rect.top + rect.height / 2));
      if (distance < bestDistance) { bestDistance = distance; best = i; }
    });
    return best;
  };
  let dragging = false;
  thumb.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    dragging = true;
    thumb.setPointerCapture?.(event.pointerId);
    column.classList.add('is-dragging');
  });
  thumb.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const rect = lane.getBoundingClientRect();
    const y = Math.min(rect.height, Math.max(0, event.clientY - rect.top));
    thumb.style.top = `${y}px`;
  });
  const release = (event) => {
    if (!dragging) return;
    dragging = false;
    column.classList.remove('is-dragging');
    choose(rowFromEvent(event));
  };
  thumb.addEventListener('pointerup', release);
  thumb.addEventListener('pointercancel', release);

  select.addEventListener('change', sync);
  column._chemComparatorSync = sync;
  sync();
  return column;
}

function ensureChemComparators() {
  getChemSectionIds().forEach((sectionId, idx) => {
    const section = document.getElementById(sectionId);
    if (!section || section.querySelector('.chem-comparator')) return;
    const fields = poolFieldNames(idx);
    const phSelect = document.getElementById(fields.ph);
    const clSelect = document.getElementById(fields.cl);
    const row = phSelect?.closest('.form-row');
    if (!phSelect || !clSelect || !row) return;

    // The dropdowns stay in the page (hidden) and keep holding the readings that are submitted
    row.classList.add('chem-reading-selects');
    const wrap = document.createElement('div');
    wrap.className = 'chem-comparator';
    wrap.innerHTML = `
      <div class="chem-comparator-body">
        <div class="chem-comparator-panel">
          <div class="chem-comparator-columns"></div>
        </div>
        <p class="chem-comparator-hint">Drag an arrow, or tap the matching color.</p>
      </div>
    `;
    const columns = wrap.querySelector('.chem-comparator-columns');
    columns.appendChild(buildChemComparatorColumn('cl', clSelect));
    columns.appendChild(buildChemComparatorColumn('ph', phSelect));
    row.insertAdjacentElement('afterend', wrap);
  });
  ensureChemPoolGrid();
}

// Pool sections sit two to a row (one per row on narrow screens)
function ensureChemPoolGrid() {
  const first = document.getElementById(getChemSectionIds()[0]);
  if (!first || first.parentElement?.classList.contains('chem-pool-grid')) return;
  const grid = document.createElement('div');
  grid.className = 'chem-pool-grid';
  first.insertAdjacentElement('beforebegin', grid);
  getChemSectionIds().forEach((id) => {
    const section = document.getElementById(id);
    if (section) grid.appendChild(section);
  });
}

function syncChemComparators() {
  document.querySelectorAll('.chem-comparator-column').forEach((column) => column._chemComparatorSync?.());
}

function getChemSectionIds() {
  return ['mainPoolSection', 'secondaryPoolSection', 'pool3Section', 'pool4Section', 'pool5Section'];
}

function getChemPoolOrdinalLabel(idx, fallbackTitle = '') {
  const title = String(fallbackTitle || '').trim();
  if (title) return title;
  if (idx === 0) return 'Pool 1';
  if (idx === 1) return 'Pool 2';
  return `Pool ${idx + 1}`;
}

function ensureChemAutoControllerUploadSections() {
  getChemSectionIds().forEach((sectionId, idx) => {
    const section = document.getElementById(sectionId);
    if (!section) return;
    const content = section.querySelector('.pool-section-content');
    if (!content || content.querySelector('.chem-auto-controller-group')) return;

    const group = document.createElement('div');
    group.className = 'chem-auto-controller-group hidden';
    group.dataset.poolIndex = String(idx);
    group.innerHTML = `
      <div class="chem-auto-controller-copy">
        <h4 class="chem-auto-controller-title">Auto Controller <span class="duties-req-badge">1 required</span></h4>
        <p class="chem-auto-controller-desc"></p>
        <p class="chem-auto-controller-note hidden"></p>
      </div>
      <div class="chem-auto-controller-slot">
        <div class="chem-auto-controller-upload-area" role="button" tabindex="0">
          <div class="chem-auto-controller-placeholder">
            <span class="chem-auto-controller-icon">&#128247;</span>
            <span>Tap to add</span>
          </div>
          <img class="chem-auto-controller-preview" alt="Auto controller preview" />
          <input type="file" class="chem-auto-controller-input" accept="image/*" hidden>
        </div>
        <button type="button" class="chem-auto-controller-remove duties-clear-btn">Remove</button>
      </div>
    `;

    const uploadArea = group.querySelector('.chem-auto-controller-upload-area');
    const fileInput = group.querySelector('.chem-auto-controller-input');
    const preview = group.querySelector('.chem-auto-controller-preview');
    const placeholder = group.querySelector('.chem-auto-controller-placeholder');
    const removeBtn = group.querySelector('.chem-auto-controller-remove');

    const clearFile = () => {
      if (fileInput) {
        fileInput.value = '';
        fileInput._selectedFile = null;
      }
      if (preview) {
        preview.removeAttribute('src');
        preview.style.display = 'none';
      }
      if (placeholder) placeholder.style.display = 'flex';
      if (removeBtn) removeBtn.style.display = 'none';
    };

    const setFile = (file) => {
      if (!fileInput || !preview || !placeholder || !removeBtn || !file) return;
      try {
        const transfer = new DataTransfer();
        transfer.items.add(file);
        fileInput.files = transfer.files;
      } catch (_) {
        fileInput._selectedFile = file;
      }
      const reader = new FileReader();
      reader.onload = (event) => {
        preview.src = event.target?.result || '';
        preview.style.display = 'block';
        placeholder.style.display = 'none';
        removeBtn.style.display = 'inline-flex';
      };
      reader.readAsDataURL(file);
    };

    uploadArea?.addEventListener('click', () => fileInput?.click());
    uploadArea?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        fileInput?.click();
      }
    });
    fileInput?.addEventListener('change', () => {
      const file = fileInput.files?.[0] || fileInput._selectedFile;
      if (file) setFile(file);
    });
    removeBtn?.addEventListener('click', () => clearFile());

    clearFile();
    content.appendChild(group);
  });
}

function getChemAutoControllerPhotoFile(poolIdx) {
  const input = document.querySelector(`.chem-auto-controller-group[data-pool-index="${poolIdx}"] .chem-auto-controller-input`);
  return input?.files?.[0] || input?._selectedFile || null;
}

function clearChemAutoControllerPhoto(poolIdx) {
  const group = document.querySelector(`.chem-auto-controller-group[data-pool-index="${poolIdx}"]`);
  if (!group) return;
  const input = group.querySelector('.chem-auto-controller-input');
  const preview = group.querySelector('.chem-auto-controller-preview');
  const placeholder = group.querySelector('.chem-auto-controller-placeholder');
  const removeBtn = group.querySelector('.chem-auto-controller-remove');
  if (input) {
    input.value = '';
    input._selectedFile = null;
  }
  if (preview) {
    preview.removeAttribute('src');
    preview.style.display = 'none';
  }
  if (placeholder) placeholder.style.display = 'flex';
  if (removeBtn) removeBtn.style.display = 'none';
}

async function hasRecentChemSubmissionForFacility(poolName) {
  if (!poolName) return false;
  try {
    const snap = await getDocs(query(collection(db, 'poolSubmissions'), orderBy('timestamp', 'desc'), limit(25)));
    const cutoff = Date.now() - CHEM_AUTO_CONTROLLER_REUSE_WINDOW_MS;
    return snap.docs.some((docSnap) => {
      const data = docSnap.data() || {};
      if (String(data.poolLocation || '').trim() !== String(poolName).trim()) return false;
      const ts = toDateObject(data.timestamp);
      return !!ts && ts.getTime() >= cutoff;
    });
  } catch (err) {
    console.warn('[ChemLog] Unable to check recent chemistry submissions for auto-controller reuse.', err);
    return false;
  }
}

async function updateChemAutoControllerSections(poolDoc) {
  ensureChemAutoControllerUploadSections();
  const poolName = getPoolName(poolDoc);
  const recentSubmission = await hasRecentChemSubmissionForFacility(poolName);

  getChemSectionIds().forEach((sectionId, idx) => {
    const section = document.getElementById(sectionId);
    const group = section?.querySelector('.chem-auto-controller-group');
    if (!section || !group) return;

    const sectionVisible = idx < Number(poolDoc?.numPools || poolDoc?.poolCount || 2);
    const rulesPool = poolDoc?.rules?.pools?.[idx];
    const enabled = !!rulesPool?.autoController && sectionVisible;
    group.classList.toggle('hidden', !enabled);
    if (!enabled) {
      clearChemAutoControllerPhoto(idx);
      return;
    }

    const titleText = section.querySelector('h3')?.textContent?.trim() || `Pool ${idx + 1}`;
    const poolDisplayName = rulesPool?.poolName || titleText;
    const desc = group.querySelector('.chem-auto-controller-desc');
    const note = group.querySelector('.chem-auto-controller-note');
    if (desc) {
      desc.textContent = `Upload an image of the ${getChemPoolOrdinalLabel(idx, poolDisplayName)} auto controller.`;
    }
    if (note) {
      note.textContent = recentSubmission
        ? 'A recent chemistry submission was made within the last 30 minutes, so this photo is optional right now.'
        : 'This image is required unless another chemistry submission was recorded for this facility within the last 30 minutes.';
      note.classList.toggle('hidden', false);
    }
  });
}

function getChemControllerPhotoRows(entry, poolDoc) {
  const rows = [];
  const poolCount = Math.max(1, Number(poolDoc?.numPools || poolDoc?.poolCount || 1));
  for (let idx = 0; idx < poolCount; idx += 1) {
    const fields = poolFieldNames(idx);
    const hasReading = !!(entry?.[fields.ph] || entry?.[fields.cl]);
    if (!hasReading) continue;
    if (!poolDoc?.rules?.pools?.[idx]?.autoController) continue;
    rows.push({
      poolIdx: idx,
      label: getFacilityPoolLabel(poolDoc, idx),
      file: getChemAutoControllerPhotoFile(idx),
    });
  }
  return rows;
}

function resetChemAutoControllerUploads() {
  getChemSectionIds().forEach((_, idx) => clearChemAutoControllerPhoto(idx));
}

// ---- Chem Log Photos (one photo per pool when requiresChemPhotos is enabled) ----

function ensureChemLogPhotoUploadSections() {
  getChemSectionIds().forEach((sectionId, idx) => {
    const section = document.getElementById(sectionId);
    if (!section) return;
    const content = section.querySelector('.pool-section-content');
    if (!content || content.querySelector('.chem-log-photo-group')) return;

    const group = document.createElement('div');
    group.className = 'chem-log-photo-group hidden';
    group.dataset.poolIndex = String(idx);
    group.innerHTML = `
      <div class="chem-auto-controller-copy">
        <h4 class="chem-auto-controller-title">Photo of Chemistry Levels <span class="duties-req-badge">1 required</span></h4>
        <p class="chem-auto-controller-desc"></p>
      </div>
      <div class="chem-auto-controller-slot">
        <div class="chem-log-photo-upload-area chem-auto-controller-upload-area" role="button" tabindex="0">
          <div class="chem-auto-controller-placeholder">
            <span class="chem-auto-controller-icon">&#128247;</span>
            <span>Tap to add</span>
          </div>
          <img class="chem-log-photo-preview chem-auto-controller-preview" alt="Pool photo preview" />
          <input type="file" class="chem-log-photo-input" accept="image/*" hidden>
        </div>
        <button type="button" class="chem-log-photo-remove duties-clear-btn">Remove</button>
      </div>
    `;

    const uploadArea = group.querySelector('.chem-log-photo-upload-area');
    const fileInput = group.querySelector('.chem-log-photo-input');
    const preview = group.querySelector('.chem-log-photo-preview');
    const placeholder = group.querySelector('.chem-auto-controller-placeholder');
    const removeBtn = group.querySelector('.chem-log-photo-remove');

    const clearFile = () => {
      if (fileInput) { fileInput.value = ''; fileInput._selectedFile = null; }
      if (preview) { preview.removeAttribute('src'); preview.style.display = 'none'; }
      if (placeholder) placeholder.style.display = 'flex';
      if (removeBtn) removeBtn.style.display = 'none';
    };

    const setFile = (file) => {
      if (!fileInput || !preview || !placeholder || !removeBtn || !file) return;
      try {
        const transfer = new DataTransfer();
        transfer.items.add(file);
        fileInput.files = transfer.files;
      } catch (_) {
        fileInput._selectedFile = file;
      }
      const reader = new FileReader();
      reader.onload = (event) => {
        preview.src = event.target?.result || '';
        preview.style.display = 'block';
        placeholder.style.display = 'none';
        removeBtn.style.display = 'inline-flex';
      };
      reader.readAsDataURL(file);
    };

    uploadArea?.addEventListener('click', () => fileInput?.click());
    uploadArea?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); fileInput?.click(); }
    });
    fileInput?.addEventListener('change', () => {
      const file = fileInput.files?.[0] || fileInput._selectedFile;
      if (file) setFile(file);
    });
    removeBtn?.addEventListener('click', () => clearFile());

    clearFile();
    content.appendChild(group);
  });
}

function getChemLogPhotoFile(poolIdx) {
  const input = document.querySelector(`.chem-log-photo-group[data-pool-index="${poolIdx}"] .chem-log-photo-input`);
  return input?.files?.[0] || input?._selectedFile || null;
}

function clearChemLogPhoto(poolIdx) {
  const group = document.querySelector(`.chem-log-photo-group[data-pool-index="${poolIdx}"]`);
  if (!group) return;
  const input = group.querySelector('.chem-log-photo-input');
  const preview = group.querySelector('.chem-log-photo-preview');
  const placeholder = group.querySelector('.chem-auto-controller-placeholder');
  const removeBtn = group.querySelector('.chem-log-photo-remove');
  if (input) { input.value = ''; input._selectedFile = null; }
  if (preview) { preview.removeAttribute('src'); preview.style.display = 'none'; }
  if (placeholder) placeholder.style.display = 'flex';
  if (removeBtn) removeBtn.style.display = 'none';
}

function resetChemLogPhotoUploads() {
  getChemSectionIds().forEach((_, idx) => clearChemLogPhoto(idx));
}

async function updateChemLogPhotoSections(poolDoc) {
  ensureChemLogPhotoUploadSections();
  getChemSectionIds().forEach((sectionId, idx) => {
    const section = document.getElementById(sectionId);
    const group = section?.querySelector('.chem-log-photo-group');
    if (!section || !group) return;

    const sectionVisible = idx < Number(poolDoc?.numPools || poolDoc?.poolCount || 2);
    const rulesPool = poolDoc?.rules?.pools?.[idx];
    const enabled = !!rulesPool?.requiresChemPhotos && sectionVisible;
    group.classList.toggle('hidden', !enabled);
    if (!enabled) {
      clearChemLogPhoto(idx);
      return;
    }

    const titleText = section.querySelector('h3')?.textContent?.trim() || `Pool ${idx + 1}`;
    const poolDisplayName = rulesPool?.poolName || titleText;
    const desc = group.querySelector('.chem-auto-controller-desc');
    if (desc) desc.textContent = `Upload a photo of the ${getChemPoolOrdinalLabel(idx, poolDisplayName)} pool.`;
  });
}

function getChemLogPhotoRows(entry, poolDoc) {
  const rows = [];
  const poolCount = Math.max(1, Number(poolDoc?.numPools || poolDoc?.poolCount || 1));
  for (let idx = 0; idx < poolCount; idx += 1) {
    const fields = poolFieldNames(idx);
    const hasReading = !!(entry?.[fields.ph] || entry?.[fields.cl]);
    if (!hasReading) continue;
    if (!poolDoc?.rules?.pools?.[idx]?.requiresChemPhotos) continue;
    rows.push({
      poolIdx: idx,
      label: getFacilityPoolLabel(poolDoc, idx),
      file: getChemLogPhotoFile(idx),
    });
  }
  return rows;
}

async function uploadChemLogPhoto({ submissionId, poolName, poolIdx, file }) {
  const safeName = String(file.name || 'pool-photo.jpg').replace(/[^a-zA-Z0-9._-]/g, '_');
  const uploadPayload = await prepareChemControllerPhotoForUpload(file);
  const photoId = `log_${Date.now()}_${poolIdx}_${safeName}`;
  const photoDoc = doc(db, 'chemSubmissionMedia', submissionId, 'photos', photoId);
  const dataUrl = await readFileAsDataURL(uploadPayload.body);
  const [prefix, encoded = ''] = String(dataUrl || '').split(',');
  if (!encoded) throw new Error(`Unable to encode ${file.name || 'pool photo'} for upload.`);

  const chunks = [];
  for (let i = 0; i < encoded.length; i += CHEM_CONTROLLER_CHUNK_SIZE) {
    chunks.push(encoded.slice(i, i + CHEM_CONTROLLER_CHUNK_SIZE));
  }

  await setDoc(photoDoc, {
    submissionId,
    poolName,
    poolIdx,
    fileName: file.name || safeName,
    contentType: uploadPayload.contentType,
    chunkCount: chunks.length,
    dataUrlPrefix: prefix,
    source: CHEM_LOG_PHOTO_STORAGE,
    storedAt: serverTimestamp(),
  });

  for (let i = 0; i < chunks.length; i += 400) {
    const batch = writeBatch(db);
    chunks.slice(i, i + 400).forEach((chunk, offset) => {
      const chunkIndex = i + offset;
      batch.set(doc(db, 'chemSubmissionMedia', submissionId, 'photos', photoId, 'chunks', String(chunkIndex).padStart(4, '0')), {
        index: chunkIndex,
        data: chunk,
      });
    });
    await batch.commit();
  }

  return {
    poolIdx,
    poolName,
    url: `${CHEM_LOG_PHOTO_STORAGE}:${submissionId}:${photoId}`,
    name: file.name || safeName,
    source: CHEM_LOG_PHOTO_STORAGE,
    contentType: uploadPayload.contentType,
    dataUrlPrefix: prefix,
    chunkCount: chunks.length,
    photoId,
    submissionId,
  };
}

async function uploadChemLogPhotos({ submissionId, poolName, photoRows, onProgress }) {
  const uploaded = {};
  for (let i = 0; i < photoRows.length; i += 1) {
    const row = photoRows[i];
    if (!row.file) continue;
    onProgress?.({
      completed: i,
      total: photoRows.length,
      label: row.label,
      fileName: row.file.name || `Photo ${i + 1}`,
    });
    uploaded[`pool${row.poolIdx + 1}`] = [await uploadChemLogPhoto({
      submissionId,
      poolName,
      poolIdx: row.poolIdx,
      file: row.file,
    })];
  }
  if (photoRows.length) onProgress?.({ completed: photoRows.length, total: photoRows.length, done: true });
  return uploaded;
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Unable to prepare image for upload.'));
    }, type, quality);
  });
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('Unable to read file.'));
    reader.readAsDataURL(file);
  });
}

async function prepareChemControllerPhotoForUpload(file) {
  if (!file || !(file.type || '').startsWith('image/')) {
    return { body: file, contentType: file?.type || 'application/octet-stream' };
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Unable to prepare auto controller preview.'));
      img.src = objectUrl;
    });

    const sourceWidth = image.naturalWidth || image.width || 1;
    const sourceHeight = image.naturalHeight || image.height || 1;
    const largestSide = Math.max(sourceWidth, sourceHeight);
    if (file.size <= CHEM_CONTROLLER_COMPRESS_THRESHOLD_BYTES && largestSide <= CHEM_CONTROLLER_IMAGE_MAX_SIDE) {
      return { body: file, contentType: file.type || 'image/jpeg' };
    }

    const scale = Math.min(1, CHEM_CONTROLLER_IMAGE_MAX_SIDE / largestSide);
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is unavailable for auto controller compression.');
    ctx.drawImage(image, 0, 0, width, height);
    const blob = await canvasToBlob(canvas, 'image/jpeg', CHEM_CONTROLLER_IMAGE_QUALITY);
    return { body: blob, contentType: 'image/jpeg' };
  } catch (err) {
    console.warn('[ChemLog] Auto controller compression failed; using original file.', err);
    return { body: file, contentType: file.type || 'application/octet-stream' };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function uploadChemControllerPhoto({ submissionId, poolName, poolIdx, file }) {
  const safeName = String(file.name || 'auto-controller.jpg').replace(/[^a-zA-Z0-9._-]/g, '_');
  const uploadPayload = await prepareChemControllerPhotoForUpload(file);
  const photoId = `${Date.now()}_${poolIdx}_${safeName}`;
  const photoDoc = doc(db, 'chemSubmissionMedia', submissionId, 'photos', photoId);
  const dataUrl = await readFileAsDataURL(uploadPayload.body);
  const [prefix, encoded = ''] = String(dataUrl || '').split(',');
  if (!encoded) throw new Error(`Unable to encode ${file.name || 'auto controller image'} for upload.`);

  const chunks = [];
  for (let i = 0; i < encoded.length; i += CHEM_CONTROLLER_CHUNK_SIZE) {
    chunks.push(encoded.slice(i, i + CHEM_CONTROLLER_CHUNK_SIZE));
  }

  await setDoc(photoDoc, {
    submissionId,
    poolName,
    poolIdx,
    fileName: file.name || safeName,
    contentType: uploadPayload.contentType,
    chunkCount: chunks.length,
    dataUrlPrefix: prefix,
    storedAt: serverTimestamp(),
  });

  for (let i = 0; i < chunks.length; i += 400) {
    const batch = writeBatch(db);
    chunks.slice(i, i + 400).forEach((chunk, offset) => {
      const chunkIndex = i + offset;
      batch.set(doc(db, 'chemSubmissionMedia', submissionId, 'photos', photoId, 'chunks', String(chunkIndex).padStart(4, '0')), {
        index: chunkIndex,
        data: chunk,
      });
    });
    await batch.commit();
  }

  return {
    poolIdx,
    poolName,
    url: `${CHEM_AUTO_CONTROLLER_STORAGE}:${submissionId}:${photoId}`,
    name: file.name || safeName,
    source: CHEM_AUTO_CONTROLLER_STORAGE,
    contentType: uploadPayload.contentType,
    dataUrlPrefix: prefix,
    chunkCount: chunks.length,
    photoId,
    submissionId,
  };
}

async function uploadChemControllerPhotos({ submissionId, poolName, photoRows, onProgress }) {
  const uploaded = {};
  for (let i = 0; i < photoRows.length; i += 1) {
    const row = photoRows[i];
    if (!row.file) continue;
    onProgress?.({
      completed: i,
      total: photoRows.length,
      label: row.label,
      fileName: row.file.name || `Photo ${i + 1}`,
    });
    uploaded[`pool${row.poolIdx + 1}`] = [await uploadChemControllerPhoto({
      submissionId,
      poolName,
      poolIdx: row.poolIdx,
      file: row.file,
    })];
  }
  if (photoRows.length) onProgress?.({ completed: photoRows.length, total: photoRows.length, done: true });
  return uploaded;
}

// ============================================================
// CHEMISTRY FORM — submit to Firestore
// ============================================================

function getLoggedInEmployeeName() {
  const currentRecord = typeof window.getCurrentEmployeeRecord === 'function'
    ? window.getCurrentEmployeeRecord()
    : null;
  if (currentRecord?.firstName || currentRecord?.lastName) {
    return { firstName: currentRecord.firstName || '', lastName: currentRecord.lastName || '' };
  }
  const empId = sessionStorage.getItem('chemlogEmployeeEmail') || sessionStorage.getItem('chemlogEmployeeId');
  if (empId && employeesData.length) {
    const emp = employeesData.find(e =>
      String(e.email || '').toLowerCase() === String(empId).toLowerCase() ||
      String(e.id || '').toLowerCase() === String(empId).toLowerCase()
    );
    if (emp) return { firstName: emp.firstName || '', lastName: emp.lastName || '' };
  }
  const sessionFirstName = sessionStorage.getItem('chemlogEmployeeFirstName') || '';
  const sessionLastName = sessionStorage.getItem('chemlogEmployeeLastName') || '';
  if (sessionFirstName || sessionLastName) {
    return { firstName: sessionFirstName, lastName: sessionLastName };
  }
  // Fallback: supervisor name from localStorage if set
  try {
    const token = localStorage.getItem('loginToken');
    if (token) {
      const parsed = JSON.parse(token);
      if (parsed.firstName || parsed.lastName) {
        return { firstName: parsed.firstName || '', lastName: parsed.lastName || '' };
      }
    }
  } catch (_) { /* ignore */ }
  return { firstName: '', lastName: '' };
}

function getLoggedInSubmissionIdentity() {
  const currentRecord = typeof window.getCurrentEmployeeRecord === 'function'
    ? window.getCurrentEmployeeRecord()
    : null;
  const { firstName, lastName } = getLoggedInEmployeeName();
  const cleanFirstName = String(currentRecord?.firstName || firstName || '').trim();
  const cleanLastName = String(currentRecord?.lastName || lastName || '').trim();
  const fullName = [cleanFirstName, cleanLastName].filter(Boolean).join(' ').trim();
  const sessionEmail = sessionStorage.getItem('chemlogEmployeeEmail') || '';
  const sessionId = sessionStorage.getItem('chemlogEmployeeId') || '';
  const sessionUsername = sessionStorage.getItem('chemlogEmployeeUsername') || '';
  const authEmail = typeof auth !== 'undefined' ? (auth.currentUser?.email || '') : '';
  const email = String(currentRecord?.email || sessionEmail || authEmail || '').trim().toLowerCase();
  const username = String(currentRecord?.username || sessionUsername || '').trim().toLowerCase();
  const employeeId = String(currentRecord?.employeeId || currentRecord?.id || sessionId || email || username || '').trim();

  return {
    firstName: cleanFirstName,
    lastName: cleanLastName,
    submitterName: fullName || 'Unknown',
    respondentName: fullName || 'Unknown',
    submitterEmail: email,
    respondentEmail: email,
    email,
    employeeId,
    username,
    submitterUsername: username,
    respondentUsername: username,
  };
}

function setupChemForm() {
  const submitBtn = document.getElementById('submitBtn');
  if (!submitBtn) return;
  ensureChemAutoControllerUploadSections();
  ensureChemLogPhotoUploadSections();
  ensureChemComparators();

  // Show/hide pool sections when location changes
  const locationSelect = document.getElementById('poolLocation');
  if (locationSelect) {
    locationSelect.addEventListener('change', async () => {
      const pool = poolsCacheAll.find(p => p.id === locationSelect.value);
      const latestPool = pool ? await getFreshPoolDoc(pool.id, pool) : null;
      updateVisiblePoolSections(latestPool ? (latestPool.numPools || 2) : 2);
      updatePoolSectionTitles(latestPool);
      await updateChemAutoControllerSections(latestPool || null);
      await updateChemLogPhotoSections(latestPool || null);
    });
    const initialPool = poolsCacheAll.find(p => p.id === locationSelect.value);
    updateVisiblePoolSections(initialPool ? (initialPool.numPools || 2) : 2);
    updatePoolSectionTitles(initialPool || null);
    updateChemAutoControllerSections(initialPool || null).catch((err) => {
      console.warn('[ChemLog] Unable to initialize auto-controller upload sections.', err);
    });
    updateChemLogPhotoSections(initialPool || null).catch((err) => {
      console.warn('[ChemLog] Unable to initialize chem log photo upload sections.', err);
    });
  }

  submitBtn.addEventListener('click', async (e) => {
    e.preventDefault();

    const submitter = getLoggedInSubmissionIdentity();
    const { firstName, lastName } = submitter;
    const poolId = document.getElementById('poolLocation')?.value || '';

    if (!poolId) {
      alert('Please select a pool.');
      return;
    }

    const pool = poolsCacheAll.find(p => p.id === poolId);
    let poolName = pool?.name || poolId;
    const submissionRef = doc(collection(db, 'poolSubmissions'));

    const entry = {
      timestamp: Timestamp.now(),
      firstName,
      lastName,
      submitterName: submitter.submitterName,
      respondentName: submitter.respondentName,
      submitterEmail: submitter.submitterEmail,
      respondentEmail: submitter.respondentEmail,
      email: submitter.email,
      employeeId: submitter.employeeId,
      username: submitter.username,
      submitterUsername: submitter.submitterUsername,
      respondentUsername: submitter.respondentUsername,
      poolLocation: poolName,
      mainPoolPH: document.getElementById('mainPoolPH')?.value || '',
      mainPoolCl: document.getElementById('mainPoolCl')?.value || '',
    };

    // Include Pool 2 only when its section is visible
    const secondarySection = document.getElementById('secondaryPoolSection');
    if (secondarySection && !secondarySection.classList.contains('hidden')) {
      entry.secondaryPoolPH = document.getElementById('secondaryPoolPH')?.value || '';
      entry.secondaryPoolCl = document.getElementById('secondaryPoolCl')?.value || '';
    }

    // Include optional pool sections if visible
    ['3', '4', '5'].forEach(n => {
      const section = document.getElementById(`pool${n}Section`);
      if (section && !section.classList.contains('hidden')) {
        entry[`pool${n}PH`] = document.getElementById(`pool${n}PH`)?.value || '';
        entry[`pool${n}Cl`] = document.getElementById(`pool${n}Cl`)?.value || '';
      }
    });

    try {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Submitting…';
      showFormLoading('Submitting…');
      const poolDocForSubmission = await getFreshPoolDoc(poolId, pool);
      poolName = getPoolName(poolDocForSubmission) || poolName;
      entry.poolLocation = poolName;
      const recentSubmission = await hasRecentChemSubmissionForFacility(poolName);
      const autoControllerRows = getChemControllerPhotoRows(entry, poolDocForSubmission || pool);
      const missingAutoControllerPhoto = !recentSubmission && autoControllerRows.some((row) => !row.file);
      if (missingAutoControllerPhoto) {
        alert('Please upload each required auto controller image before submitting.');
        return;
      }

      const chemLogPhotoRows = getChemLogPhotoRows(entry, poolDocForSubmission || pool);
      const missingChemLogPhoto = chemLogPhotoRows.some((row) => !row.file);
      if (missingChemLogPhoto) {
        alert('Please upload a pool photo for each required pool before submitting.');
        return;
      }

      let uploadedControllerPhotos = {};
      const controllerRowsToUpload = autoControllerRows.filter((row) => row.file);
      if (controllerRowsToUpload.length) {
        uploadedControllerPhotos = await uploadChemControllerPhotos({
          submissionId: submissionRef.id,
          poolName,
          photoRows: controllerRowsToUpload,
          onProgress: ({ completed, total, label, fileName, done }) => {
            submitBtn.textContent = done
              ? 'Saving…'
              : `Uploading ${label} (${completed + 1}/${total})`;
          },
        });
      }

      let uploadedChemLogPhotos = {};
      if (chemLogPhotoRows.length) {
        uploadedChemLogPhotos = await uploadChemLogPhotos({
          submissionId: submissionRef.id,
          poolName,
          photoRows: chemLogPhotoRows,
          onProgress: ({ completed, total, label, done }) => {
            submitBtn.textContent = done
              ? 'Saving…'
              : `Uploading pool photo (${completed + 1}/${total})`;
          },
        });
      }

      entry.autoControllerPhotos = uploadedControllerPhotos;
      entry.autoControllerPhotoWindowBypassed = recentSubmission;
      entry.chemLogPhotos = uploadedChemLogPhotos;
      await setDoc(submissionRef, entry);

      if (!FEEDBACK_RESPONSES_ENABLED) {
        forceCloseFeedbackModal();
        alert('Chemistry log submitted successfully!');
        resetChemistryFormFields();
        resetChemAutoControllerUploads();
        resetChemLogPhotoUploads();
        return;
      }

      await refreshSanitationSelections();
      const poolDoc = poolDocForSubmission || pool;
      const poolRules = poolDoc ? normalizePoolRules(poolDoc) : [];

      // Check concern levels for all submitted pools
      const numPools = poolDoc?.numPools || poolDoc?.poolCount || pool?.numPools || pool?.poolCount || 2;
      let allClear = true;
      for (let i = 0; i < numPools; i++) {
        const fields = poolFieldNames(i);
        const phVal = entry[fields.ph];
        const clVal = entry[fields.cl];
        const method = getSanitationMethodForPool(poolDoc || pool, i);
        const phRule = getRuleForReading(poolRules, i, method, 'ph', phVal);
        const clRule = getRuleForReading(poolRules, i, method, 'cl', clVal);
        if (phVal && getRuleConcernLevel(phRule) !== 'none') { allClear = false; break; }
        if (clVal && getRuleConcernLevel(clRule) !== 'none') { allClear = false; break; }
      }

      // Show feedback modal with rule responses
      const feedbackModal = document.getElementById('feedbackModal');
      const modalContent = document.getElementById('modalContent');
      if (feedbackModal && modalContent) {
        const submitterName = [firstName, lastName].filter(Boolean).join(' ') || 'Unknown';

        // Store submission data on modal for notify function
        feedbackModal.dataset.submitterName = submitterName;
        feedbackModal.dataset.poolName = poolName;
        feedbackModal.dataset.entry = JSON.stringify(entry);

        let html = `
          <div class="feedback-warning-callout">
            DO NOT HANDLE ANY POOL CHEMISTRY BALANCING SKILL UNTIL TAUGHT BY A MANAGER/SUPERVISOR AND GIVEN APPROVAL.
          </div>
          <h3 class="modal-facility-name">${poolName}</h3>
        `;
        let checkboxIdx = 0;
        let majorLines = [];

        for (let i = 0; i < numPools; i++) {
          const fields = poolFieldNames(i);
          const phVal = entry[fields.ph];
          const clVal = entry[fields.cl];
          if (!phVal && !clVal) continue;

          const method = getSanitationMethodForPool(poolDoc || pool, i);
          const methodLabel = getSanitationMethodLabel(method);
          const poolLabel = getFacilityPoolLabel(poolDoc || pool, i);
          const phRule = getRuleForReading(poolRules, i, method, 'ph', phVal);
          const clRule = getRuleForReading(poolRules, i, method, 'cl', clVal);
          const phResponse = getRuleResponse(phRule);
          const clResponse = getRuleResponse(clRule);
          const phVisible = phResponse && stripHtml(phResponse);
          const clVisible = clResponse && stripHtml(clResponse);

          if (phVisible || clVisible) {
            html += `<div class="modal-pool-section">`;
            html += `<h4 class="modal-pool-label">${escapeHtml(poolLabel)}</h4>`;

            if (phVisible) {
              const isMajor = getRuleConcernLevel(phRule) === 'major';
              checkboxIdx++;
              html += `<div class="modal-rule-item${isMajor ? ' modal-rule-major' : ''}">`;
              html += `<label class="checkbox-item">`;
              html += `<input type="checkbox" class="modal-rule-checkbox" id="rule_cb_${checkboxIdx}">`;
              html += `<span><strong>pH ${escapeHtml(phVal)}:</strong> ${phResponse}</span>`;
              html += `</label>`;
              if (isMajor) {
                html += `<button type="button" class="notify-supervisor-btn" onclick="showSupervisorNotify()">Notify Supervisor</button>`;
                majorLines.push(`${poolLabel} (${methodLabel}) pH ${phVal}: ${stripHtml(phResponse)}`);
              }
              html += `</div>`;
            }

            if (clVisible) {
              const isMajor = getRuleConcernLevel(clRule) === 'major';
              checkboxIdx++;
              html += `<div class="modal-rule-item${isMajor ? ' modal-rule-major' : ''}">`;
              html += `<label class="checkbox-item">`;
              html += `<input type="checkbox" class="modal-rule-checkbox" id="rule_cb_${checkboxIdx}">`;
              html += `<span><strong>Cl ${escapeHtml(clVal)}:</strong> ${clResponse}</span>`;
              html += `</label>`;
              if (isMajor) {
                html += `<button type="button" class="notify-supervisor-btn" onclick="showSupervisorNotify()">Notify Supervisor</button>`;
                majorLines.push(`${poolLabel} (${methodLabel}) Cl ${clVal}: ${stripHtml(clResponse)}`);
              }
              html += `</div>`;
            }

            html += `</div>`;
          }
        }

        if (checkboxIdx === 0) {
          // No feedback items — skip the modal entirely; show thank-you banner + confetti
          if (typeof confetti === 'function') {
            confetti({
              particleCount: 120,
              spread: 70,
              origin: { y: 0.6 },
              colors: [(window.poolproTheme?.get().start || '#69140e'), '#ffffff', '#c8a47e', '#ff6b6b', '#ffd700'],
            });
          }
          const banner = document.createElement('div');
          banner.className = 'chem-success-banner';
          banner.textContent = 'Thank you for your submission!';
          document.body.appendChild(banner);
          requestAnimationFrame(() => banner.classList.add('visible'));
          setTimeout(() => {
            banner.classList.remove('visible');
            setTimeout(() => banner.remove(), 400);
          }, 3500);
        } else {
          feedbackModal.dataset.majorItems = majorLines.join('\n');
          modalContent.innerHTML = html;
          showSharedModalOverlay();
          openPoolProModal(feedbackModal, 'block');
          if (allClear && typeof confetti === 'function') {
            confetti({
              particleCount: 120,
              spread: 70,
              origin: { y: 0.6 },
              colors: [(window.poolproTheme?.get().start || '#69140e'), '#ffffff', '#c8a47e', '#ff6b6b', '#ffd700'],
            });
          }
        }
      } else {
        alert('Chemistry log submitted successfully!');
      }

      // Reset form fields
      resetChemistryFormFields();
      resetChemAutoControllerUploads();
      resetChemLogPhotoUploads();
      await updateChemAutoControllerSections(null);
      await updateChemLogPhotoSections(null);

    } catch (err) {
      console.error('[ChemLog] Error submitting chemistry log:', err);
      alert('Error submitting log. Please try again.');
    } finally {
      hideFormLoading();
      submitBtn.disabled = false;
      submitBtn.textContent = 'Submit';
    }
  });
}

// ============================================================
// SUPERVISOR DASHBOARD — market/tab/most-recent structure
// ============================================================

let allLogs = [];
let sanitationSelections = {}; // poolId::poolIdx -> 'bleach' | 'granular' | 'tablet' | 'off'
const PH_RULE_METHODS = ['muriaticAcid', 'noChanges'];
let dashboardPoolFilter = 'all';
let dashboardDateFilter = getTodayDateValue();
let dashboardInspectionDateFilter = getTodayDateValue();
let dashboardChemPage = 1;
let dashboardChemPageByTable = {};
let dashboardJobPage = 1;
let dashboardManagerialPage = 1;
let dashboardCleanlinessShiftFilter = 'opening';
let dashboardOperationalPage = 1;
let dashboardDataLoaded = false;
const DASHBOARD_PAGE_SIZE = 10;
const DASHBOARD_PANEL_IDS = {
  chemistry: 'dashboardContent',
  jobforms: 'jobFormsContent',
  managerial: 'managerialFormsContent',
  supplies: 'dashboardSuppliesContent',
  metrics: 'dashboardMetricsContent',
};
const SUPPLY_STATUS_PRIORITY = { Out: 0, 'Critically Low': 1, Low: 2, Moderate: 3, High: 4 };
const SUPPLY_NEED_STATUSES = new Set(['Low', 'Critically Low', 'Out']);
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
let supplyNeededEditMode = false;
let supplyResolvedItems = {};
let supplyPendingResolvedItems = new Set();
let supplyUndoItem = null;
let dashboardSupplyFilters = { market: 'all', pool: 'all' };
const FILL_LINE_STATUS_OPTIONS = ['Off', 'On full blast', 'On halfway', 'On a trickle'];
const BLEACH_FEEDER_STATUS_OPTIONS = ['Not applicable', 'Off', '0 or L', '1', '1.5', '1.75', '2', '2.25', '2.5', '3', '4', '5', '6', '7', '8', '9', '10'];
const POOL_CLOSURE_OPTIONS = ['Open', 'Weather', 'Contamination', 'Chemical Imbalance', 'System Malfunction', 'Other'];
const WEEKLY_BACKWASH_COMPLETION_OPTIONS = [
  { value: 'No', label: 'Not Completed' },
  { value: 'Yes', label: 'Completed' },
];
const POOL_CLOSURE_TODOS = {
  Weather: ['Close and tie shut all umbrellas, then remove any equipment that may be damaged by the storm.'],
  Contamination: ['Do not make any changes until instructed by a supervisor.'],
  'Chemical Imbalance': ['Do not make any changes until instructed by a supervisor.'],
  'System Malfunction': ['Do not make any changes until instructed by a supervisor.'],
};
let operationalStatusLogs = [];
let operationalStatusLatestMap = {};
let operationalStatusPageReady = false;
let operationalAutosaveTimer = null;
let operationalAutosaveInProgress = false;
let operationalAutosaveQueued = false;
let dashboardMetricsFilters = {
  market: 'all',
  pool: 'all',
  time: 'This Calendar Year',
  // 'all' plots every reading (values on hover); 'means' plots one mean per x-axis date mark
  points: 'all',
};

async function refreshSanitationSelections() {
  try {
    const snap = await getDoc(doc(db, 'settings', 'sanitation'));
    sanitationSelections = snap.exists() ? (snap.data().pools || {}) : {};
  } catch (err) {
    console.warn('[ChemLog] Unable to refresh sanitation methods; using cached selections.', err);
  }
  return sanitationSelections;
}

async function getFreshPoolDoc(poolId, fallbackPool) {
  if (!poolId) return fallbackPool || null;
  try {
    const snap = await getDoc(doc(db, 'pools', poolId));
    if (!snap.exists()) return fallbackPool || null;
    const freshPool = { id: snap.id, ...snap.data() };
    [poolsCacheAll, poolsCache].forEach((list) => {
      const idx = list.findIndex((pool) => pool.id === freshPool.id);
      if (idx >= 0) list[idx] = freshPool;
      else if (list === poolsCacheAll || isPoolInSelectedMarkets(freshPool)) list.push(freshPool);
    });
    return freshPool;
  } catch (err) {
    console.warn('[ChemLog] Unable to fetch latest pool rules; using cached pool rules.', err);
    return fallbackPool || null;
  }
}

function getSanitationMethodForPool(poolDoc, poolIdx) {
  if (!poolDoc) return 'bleach';
  const poolId = poolDoc.id || '';
  const primaryName = (poolDoc.name || '').trim();
  return sanitationSelections[`${poolId}::${poolIdx}`] ||
    sanitationSelections[`${primaryName}::${poolIdx}`] ||
    sanitationSelections[poolId] ||
    sanitationSelections[primaryName] ||
    'bleach';
}

function getSanitationMethodLabel(method) {
  return {
    bleach: 'Bleach',
    granular: 'Granular',
    tablet: 'Tablet',
    off: 'No Changes',
  }[method] || 'Bleach';
}

function getPhRuleMethodForSanitation(method) {
  return method === 'off' ? 'noChanges' : 'muriaticAcid';
}

function getFacilityPoolLabel(poolDoc, poolIdx) {
  const rulesPool = poolDoc?.rules?.pools?.[poolIdx];
  const customName = (rulesPool?.poolName || '').trim();
  if (customName) return `Pool ${poolIdx + 1}: ${customName}`;
  if (poolIdx === 0) return 'Pool 1 (Main)';
  return `Pool ${poolIdx + 1}`;
}

function getFacilityPoolNameOnly(poolDoc, poolIdx) {
  const rulesPool = poolDoc?.rules?.pools?.[poolIdx];
  const customName = (rulesPool?.poolName || '').trim();
  if (customName) return customName;
  return poolIdx === 0 ? 'Main Pool' : `Pool ${poolIdx + 1}`;
}

function poolRequiresWeeklyBackwashing(poolDoc, poolIdx) {
  const rulesPool = poolDoc?.rules?.pools?.[poolIdx];
  return rulesPool?.requiresWeeklyBackwashing !== false;
}

function formatWeeklyBackwashStatus(status) {
  return status === 'Yes' ? 'Completed' : 'Not Completed';
}

// Map submitted pH select value → rule key used in pool docs
function phToRuleKey(val) {
  return { '< 7.0': 'lt_7_0', '7.0': '7_0', '7.2': '7_2', '7.4': '7_4',
           '7.6': '7_6', '7.8': '7_8', '8.0': '8_0', '> 8.0': 'gt_8_0' }[val] || null;
}

// Map submitted Cl select value → rule key used in pool docs
function clToRuleKey(val) {
  return { '0': '0', '1': '1', '2': '2', '3': '3',
           '5': '5', '7.5': '7_5', '10': '10', '> 10': 'gt_10' }[val] || null;
}

// Return CSS class for a concern level string
// Kept for backward compatibility with any external references
window.filterData = function () { loadDashboardData(); };

function concernClass(level) {
  if (level === 'minor' || level === 'yellow') return 'concern-minor';
  if (level === 'major' || level === 'red') return 'concern-major';
  return '';
}

// Normalize pool rules from either old flat format or new nested format.
// Returns an array where index 0 = pool 1, each entry has one object per sanitation method.
function normalizePoolRules(poolDoc) {
  // New format: poolDoc.rules.pools[i] = { bleach, granular, tablet, off }
  if (poolDoc.rules?.pools && Array.isArray(poolDoc.rules.pools) && poolDoc.rules.pools.length) {
    return poolDoc.rules.pools.map((poolRules = {}) => {
      const methods = ['bleach', 'granular', 'tablet', 'off'];
      const sharedPh = methods.reduce((acc, method) => ({
        ...acc,
        ...(poolRules[method]?.ph || {}),
      }), {});
      const phMethods = Object.fromEntries(
        PH_RULE_METHODS.map((method) => {
          const hasPhMethod = !!poolRules.phMethods?.[method];
          const directPh = poolRules.phMethods?.[method]?.ph || {};
          return [
            method,
            { ph: hasPhMethod ? directPh : sharedPh },
          ];
        })
      );
      const fallbackCl = methods
        .map(method => poolRules[method]?.cl || {})
        .find(cl => Object.keys(cl).length > 0) || {};

      return {
        ...poolRules,
        phMethods,
        bleach: poolRules.bleach || { ph: sharedPh, cl: fallbackCl },
        granular: poolRules.granular || { ph: sharedPh, cl: fallbackCl },
        tablet: poolRules.tablet || { ph: sharedPh, cl: fallbackCl },
        off: poolRules.off || { ph: sharedPh, cl: fallbackCl },
      };
    });
  }
  // Old flat format: pool1_ph_lt_7_0, pool1_ph_lt_7_0_level, pool1_cl_0, pool1_cl_0_level, etc.
  const maxPools = Math.max(2, Number(poolDoc.numPools || poolDoc.poolCount || 2));
  const pools = [];
  for (let i = 1; i <= maxPools; i++) {
    const ph = {}, cl = {};
    Object.keys(poolDoc).forEach(key => {
      const phPfx = `pool${i}_ph_`, clPfx = `pool${i}_cl_`;
      if (key.startsWith(phPfx) && !key.endsWith('_level')) {
        const rk = key.slice(phPfx.length);
        ph[rk] = { response: poolDoc[key], concernLevel: poolDoc[`${key}_level`] || 'none' };
      }
      if (key.startsWith(clPfx) && !key.endsWith('_level')) {
        const rk = key.slice(clPfx.length);
        cl[rk] = { response: poolDoc[key], concernLevel: poolDoc[`${key}_level`] || 'none' };
      }
    });
    pools.push({
      phMethods: {
        muriaticAcid: { ph },
        noChanges: { ph },
      },
      bleach: { ph, cl },
      granular: { ph, cl },
      tablet: { ph, cl },
      off: { ph, cl },
    });
  }
  return pools;
}

function getRuleForReading(poolRules, poolIdx, method, type, submittedValue) {
  if (!submittedValue) return null;
  const key = type === 'ph' ? phToRuleKey(submittedValue) : clToRuleKey(submittedValue);
  if (!key) return null;
  const poolRuleSet = poolRules?.[poolIdx] || {};
  if (type === 'ph' && poolRuleSet.phMethods) {
    const phMethod = getPhRuleMethodForSanitation(method);
    const phMethodRules = poolRuleSet.phMethods?.[phMethod];
    if (phMethodRules) return phMethodRules.ph?.[key] || null;
    return poolRuleSet.phMethods?.muriaticAcid?.ph?.[key] ||
      poolRuleSet[method]?.ph?.[key] ||
      null;
  }
  const selectedRules = poolRuleSet[method] || {};
  return selectedRules?.[type]?.[key] || null;
}

function getRuleResponse(rule) {
  return (rule?.response || '').toString().trim();
}

function getRuleConcernLevel(rule) {
  const raw = (rule?.concernLevel || rule?.concern || rule?.level || 'none').toString().toLowerCase();
  if (raw === 'major' || raw === 'red') return 'major';
  if (raw === 'minor' || raw === 'yellow') return 'minor';
  return 'none';
}

function stripHtml(html) {
  const div = document.createElement('div');
  div.innerHTML = String(html || '');
  return (div.textContent || div.innerText || '').trim();
}

// Look up concern level for a pH value at a given pool facility + pool index (0-based)
function getPhConcernLevel(poolName, poolIdx, phValue) {
  const poolDoc = poolsCacheAll.find(p => (p.name || p.id) === poolName);
  if (!poolDoc) return 'none';
  const method = getSanitationMethodForPool(poolDoc, poolIdx);
  const poolRules = normalizePoolRules(poolDoc);
  return getRuleConcernLevel(getRuleForReading(poolRules, poolIdx, method, 'ph', phValue));
}

// Look up concern level for a Cl value at a given pool facility + pool index (0-based)
function getClConcernLevel(poolName, poolIdx, clValue) {
  const poolDoc = poolsCacheAll.find(p => (p.name || p.id) === poolName);
  if (!poolDoc) return 'none';
  const method = getSanitationMethodForPool(poolDoc, poolIdx);
  const poolRules = normalizePoolRules(poolDoc);
  return getRuleConcernLevel(getRuleForReading(poolRules, poolIdx, method, 'cl', clValue));
}

// Pool submission field names for each pool index (0-based)
function poolFieldNames(idx) {
  if (idx === 0) return { ph: 'mainPoolPH', cl: 'mainPoolCl' };
  if (idx === 1) return { ph: 'secondaryPoolPH', cl: 'secondaryPoolCl' };
  return { ph: `pool${idx + 1}PH`, cl: `pool${idx + 1}Cl` };
}

function getTodayDateValue() {
  return formatDateInputValue(new Date());
}

function formatDateInputValue(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getOperationalWeekStart(date = new Date()) {
  const weekStart = date instanceof Date ? new Date(date) : new Date(date);
  if (Number.isNaN(weekStart.getTime())) return null;
  weekStart.setHours(0, 0, 0, 0);
  const daysSinceMonday = (weekStart.getDay() + 6) % 7;
  weekStart.setDate(weekStart.getDate() - daysSinceMonday);
  return weekStart;
}

function getOperationalWeekKey(date = new Date()) {
  const weekStart = getOperationalWeekStart(date);
  return weekStart ? formatDateInputValue(weekStart) : '';
}

function toDateObject(value) {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value.toDate === 'function') {
    const date = value.toDate();
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatTimestampDisplay(value) {
  const date = toDateObject(value);
  return date ? date.toLocaleString() : '—';
}

function formatElapsedSince(value) {
  const date = toDateObject(value);
  if (!date) return '—';
  const diffMs = Math.max(0, Date.now() - date.getTime());
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours < 24) return remainingMinutes ? `${hours} hr ${remainingMinutes} min` : `${hours} hr`;
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  return remainingHours ? `${days} day ${remainingHours} hr` : `${days} day`;
}

function getLogRespondentName(log) {
  return log ? getSubmissionRespondentName(log) : '—';
}

function getWeeklyBackwashRecordWeekKey(data = {}) {
  const explicitWeek = (data.weeklyBackwashWeek || data.weeklyBackwashWeekKey || '').toString().trim();
  if (explicitWeek) return explicitWeek;
  const recordDate = toDateObject(data.weeklyBackwashTimestamp || data.timestamp || data.updatedAt || data.createdAt);
  return recordDate ? getOperationalWeekKey(recordDate) : '';
}

function normalizeWeeklyBackwashStatus(data = {}) {
  const status = (data.weeklyBackwashStatus || data.backwashStatus || '').toString().trim();
  return status === 'Yes' || status === 'No' ? status : '';
}

function getEffectiveWeeklyBackwashStatus(data = {}, now = new Date()) {
  const status = normalizeWeeklyBackwashStatus(data);
  if (status !== 'Yes') return status;
  return getWeeklyBackwashRecordWeekKey(data) === getOperationalWeekKey(now) ? 'Yes' : 'No';
}

function normalizeOperationalStatusRecord(rawDoc, idOverride = '') {
  const data = rawDoc || {};
  const poolIndex = Number(data.poolIndex ?? data.poolIdx ?? 0);
  const closureReason = (data.closureReason || data.poolClosureReason || '').toString().trim();
  const closureStatus = (data.closureStatus || data.poolClosureStatus || '').toString().trim()
    || (closureReason && closureReason !== 'Open' ? 'Closed' : (closureReason === 'Open' ? 'Open' : ''));
  return {
    id: idOverride || data.id || '',
    facilityId: (data.facilityId || '').toString().trim(),
    facilityName: (data.facilityName || data.poolLocation || '').toString().trim(),
    market: (data.market || '').toString().trim(),
    poolIndex: Number.isFinite(poolIndex) ? poolIndex : 0,
    poolLabel: (data.poolLabel || '').toString().trim(),
    fillStatus: (data.fillStatus || '').toString().trim(),
    bleachStatus: (data.bleachStatus || '').toString().trim(),
    closureStatus,
    closureReason: closureReason || closureStatus,
    weeklyBackwashStatus: normalizeWeeklyBackwashStatus(data),
    weeklyBackwashWeek: getWeeklyBackwashRecordWeekKey(data),
    firstName: (data.firstName || '').toString().trim(),
    lastName: (data.lastName || '').toString().trim(),
    employeeId: (data.employeeId || '').toString().trim(),
    timestamp: data.timestamp || data.updatedAt || data.createdAt || null,
  };
}

function operationalStatusKey(facilityName, poolIdx, type) {
  return `${String(facilityName || '').trim()}::${Number(poolIdx || 0)}::${type}`;
}

function refreshOperationalStatusLatestMap() {
  const next = {};
  operationalStatusLogs.forEach((log) => {
    if (!log.facilityName) return;
    if (log.fillStatus) {
      const key = operationalStatusKey(log.facilityName, log.poolIndex, 'fill');
      if (!next[key]) next[key] = log;
    }
    if (log.bleachStatus) {
      const key = operationalStatusKey(log.facilityName, log.poolIndex, 'bleach');
      if (!next[key]) next[key] = log;
    }
    if (log.closureStatus || log.closureReason) {
      const key = operationalStatusKey(log.facilityName, log.poolIndex, 'closure');
      if (!next[key]) next[key] = log;
    }
    const effectiveBackwashStatus = getEffectiveWeeklyBackwashStatus(log);
    if (effectiveBackwashStatus) {
      const key = operationalStatusKey(log.facilityName, log.poolIndex, 'backwash');
      if (!next[key]) next[key] = { ...log, weeklyBackwashStatus: effectiveBackwashStatus };
    }
  });
  operationalStatusLatestMap = next;
}

async function loadOperationalStatusLogs() {
  try {
    const q = query(collection(db, 'operationalStatusLogs'), orderBy('timestamp', 'desc'), limit(200));
    const snap = await getDocs(q);
    operationalStatusLogs = snap.docs.map((docSnap) => normalizeOperationalStatusRecord(docSnap.data(), docSnap.id));
    refreshOperationalStatusLatestMap();
  } catch (err) {
    console.error('[PoolPro] Error loading operational status logs:', err);
    operationalStatusLogs = [];
    operationalStatusLatestMap = {};
  }
  return operationalStatusLogs;
}

function getLatestOperationalStatus(facilityName, poolIdx, type) {
  return operationalStatusLatestMap[operationalStatusKey(facilityName, poolIdx, type)] || null;
}

function getOperationalClosureDisplayValue(statusLog) {
  if (!statusLog) return '—';
  return statusLog.closureStatus === 'Closed' ? 'Closed' : 'Open';
}

function getOperationalClosureSummary(statusLog) {
  if (!statusLog) return 'Not recorded';
  if (statusLog.closureStatus === 'Closed') {
    return `Closed${statusLog.closureReason ? ` (${statusLog.closureReason})` : ''}`;
  }
  return 'Open';
}

function getPoolRuleName(poolDoc, poolIdx) {
  return (poolDoc?.rules?.pools?.[poolIdx]?.poolName || '').toString().trim();
}

function getPoolSimpleLabel(poolDoc, poolIdx) {
  return getPoolRuleName(poolDoc, poolIdx) || (poolIdx === 0 ? 'Pool 1 (Main)' : `Pool ${poolIdx + 1}`);
}

function isBabyPool(poolDoc, poolIdx) {
  const label = `${getPoolSimpleLabel(poolDoc, poolIdx)} ${poolIdx === 0 ? 'main' : ''}`.toLowerCase();
  return /\b(baby|wading|kiddie|tot|splash)\b/.test(label);
}

function getElapsedMs(log) {
  const date = toDateObject(log?.timestamp);
  return date ? Math.max(0, Date.now() - date.getTime()) : 0;
}

function getFillLineConcernLevel(poolDoc, poolIdx, statusLog) {
  const status = statusLog?.fillStatus || '';
  const elapsed = getElapsedMs(statusLog);
  const hour = 60 * 60 * 1000;
  const minute = 60 * 1000;
  if (status === 'On full blast') {
    if (isBabyPool(poolDoc, poolIdx)) {
      if (elapsed > 25 * minute) return 'major';
      if (elapsed > 15 * minute) return 'minor';
      return 'none';
    }
    if (elapsed > 2 * hour) return 'major';
    if (elapsed > hour) return 'minor';
  }
  if (status === 'On halfway' && !isBabyPool(poolDoc, poolIdx)) {
    if (elapsed > 3 * hour) return 'major';
    if (elapsed >= 2 * hour) return 'minor';
  }
  return 'none';
}

function bleachStatusToNumber(status) {
  if (status === '0 or L') return 0;
  const num = Number(status);
  return Number.isFinite(num) ? num : null;
}

function getBleachFeederConcernLevel(statusLog) {
  const status = statusLog?.bleachStatus || '';
  if (!status || status === 'Not applicable' || status === 'Off') return 'none';
  const value = bleachStatusToNumber(status);
  if (value === null) return 'none';
  const elapsed = getElapsedMs(statusLog);
  const hour = 60 * 60 * 1000;
  const outOfRange = value > 2 || value < 1.5;
  if (!outOfRange) return 'none';
  if (elapsed > 4 * hour) return 'major';
  if (elapsed > 2 * hour) return 'minor';
  return 'none';
}

function createDashboardValueControl({
  value,
  log,
  includeElapsed = false,
  elapsedPosition = 'end',
  extraRows = [],
} = {}) {
  const wrapper = document.createElement('span');
  wrapper.className = 'dash-value-cell';

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'dash-value-trigger';
  button.textContent = value || '—';
  wrapper.appendChild(button);

  const popover = document.createElement('div');
  popover.className = 'dash-value-popover';
  const rows = [
    ['Timestamp', formatTimestampDisplay(log?.timestamp)],
    ['Respondent', getLogRespondentName(log)],
  ];
  if (includeElapsed && elapsedPosition === 'second') {
    rows.splice(1, 0, ['Time Elapsed', formatElapsedSince(log?.timestamp)]);
  } else if (includeElapsed) {
    rows.push(['Time Elapsed', formatElapsedSince(log?.timestamp)]);
  }
  if (Array.isArray(extraRows) && extraRows.length) {
    rows.push(...extraRows);
  }
  popover.innerHTML = rows.map(([label, rowValue]) =>
    `<div><strong>${escapeHtml(label)}:</strong> ${escapeHtml(rowValue)}</div>`
  ).join('');
  wrapper.appendChild(popover);
  return wrapper;
}

function fillDashboardValueCell(cell, {
  value,
  log,
  concern = 'none',
  includeElapsed = false,
  elapsedPosition = 'end',
  extraRows = [],
} = {}) {
  if (!cell) return;
  cell.innerHTML = '';
  cell.className = concernClass(concern);
  cell.appendChild(createDashboardValueControl({
    value: value || '—',
    log,
    includeElapsed,
    elapsedPosition,
    extraRows,
  }));
}

function getChemAutoControllerPhotoList(log, poolIdx = null) {
  const groups = log?.autoControllerPhotos;
  if (!groups || typeof groups !== 'object') return [];
  if (poolIdx !== null && poolIdx !== undefined) {
    const key = `pool${Number(poolIdx) + 1}`;
    return Array.isArray(groups[key]) ? groups[key] : [];
  }
  return Object.values(groups).flatMap((items) => Array.isArray(items) ? items : []);
}

function getChemLogPhotoList(log, poolIdx = null) {
  const groups = log?.chemLogPhotos;
  if (!groups || typeof groups !== 'object') return [];
  if (poolIdx !== null && poolIdx !== undefined) {
    const key = `pool${Number(poolIdx) + 1}`;
    return Array.isArray(groups[key]) ? groups[key] : [];
  }
  return Object.values(groups).flatMap((items) => Array.isArray(items) ? items : []);
}

async function getFirestoreChemLogPhotoDataUrl(photo) {
  const submissionId = String(photo?.submissionId || '');
  const photoId = String(photo?.photoId || '');
  const cacheKey = `${CHEM_LOG_PHOTO_STORAGE}:${submissionId}:${photoId}`;
  if (chemLogPhotoDataUrlMap.has(cacheKey)) return chemLogPhotoDataUrlMap.get(cacheKey);
  if (!submissionId || !photoId) throw new Error('Chem log photo reference is incomplete.');

  const chunksSnap = await getDocs(collection(db, 'chemSubmissionMedia', submissionId, 'photos', photoId, 'chunks'));
  const chunks = chunksSnap.docs
    .map((docSnap) => ({ id: docSnap.id, ...(docSnap.data() || {}) }))
    .sort((a, b) => Number(a.index ?? a.id) - Number(b.index ?? b.id))
    .map((chunk) => chunk.data || '');
  if (!chunks.length) throw new Error('Chem log photo chunks were not found.');

  const prefix = photo.dataUrlPrefix || `data:${photo.contentType || 'image/jpeg'};base64`;
  const dataUrl = `${prefix},${chunks.join('')}`;
  chemLogPhotoDataUrlMap.set(cacheKey, dataUrl);
  return dataUrl;
}

async function hydrateChemLogPhotoImages(root) {
  const images = Array.from(root.querySelectorAll('[data-chem-log-photo-meta]'));
  await Promise.all(images.map(async (img) => {
    try {
      const meta = JSON.parse(decodeURIComponent(img.dataset.chemLogPhotoMeta || ''));
      img.src = await getFirestoreChemLogPhotoDataUrl(meta);
    } catch (err) {
      console.error('[ChemLog] Could not hydrate chem log photo:', err);
      img.alt = 'Unable to load pool chemistry photo';
      img.classList.add('duty-report-photo--error');
    }
  }));
}

function showChemLogPhotoModal(log, poolIdx = null) {
  const photos = getChemLogPhotoList(log, poolIdx);
  if (!photos.length) return;

  let modal = document.getElementById('chemLogPhotoModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'chemLogPhotoModal';
    modal.className = 'chem-controller-modal';
    modal.addEventListener('click', (event) => {
      if (event.target === modal) closePoolProModal(modal);
    });
    document.body.appendChild(modal);
  }

  const esc = escapeHtml;
  const poolDoc = getDashboardPoolDocByName(log?.poolLocation);
  const poolLabel = poolDoc ? getFacilityPoolLabel(poolDoc, poolIdx ?? 0) : `Pool ${(poolIdx ?? 0) + 1}`;
  const content = `
    <section class="chem-controller-photo-section">
      <h3>${esc(poolLabel)}</h3>
      <div class="chem-controller-photo-grid">
        ${photos.map((photo) => `
          <figure class="chem-controller-photo-card">
            <img src="${EMPTY_INLINE_IMAGE}" alt="${esc(photo?.name || 'Pool chemistry photo')}" data-chem-log-photo-meta="${encodeURIComponent(JSON.stringify(photo || {}))}">
            <figcaption>${esc(photo?.name || 'Pool chemistry photo')}</figcaption>
          </figure>
        `).join('')}
      </div>
    </section>
  `;

  modal.innerHTML = `
    <div class="chem-controller-modal-card">
      <div class="modal-header duty-report-modal-header">
        <h2>Photo of Chemistry Levels</h2>
        <button type="button" class="close" aria-label="Close photo">&times;</button>
      </div>
      <div class="chem-controller-modal-scroll">${content}</div>
    </div>
  `;
  modal.querySelector('.close')?.addEventListener('click', () => closePoolProModal(modal));
  openPoolProModal(modal);
  hydrateChemLogPhotoImages(modal).catch((err) => {
    console.error('[ChemLog] Could not load chem log photos:', err);
  });
}

function getChemControllerPhotoCacheKey(photo) {
  const url = String(photo?.url || '');
  if (url.startsWith(`${CHEM_AUTO_CONTROLLER_STORAGE}:`)) return url;
  if (photo?.submissionId && photo?.photoId) {
    return `${CHEM_AUTO_CONTROLLER_STORAGE}:${photo.submissionId}:${photo.photoId}`;
  }
  return `${photo?.submissionId || ''}:${photo?.photoId || ''}`;
}

async function getFirestoreChemControllerPhotoDataUrl(photo) {
  const cacheKey = getChemControllerPhotoCacheKey(photo);
  if (chemControllerPhotoDataUrlMap.has(cacheKey)) return chemControllerPhotoDataUrlMap.get(cacheKey);

  let submissionId = String(photo?.submissionId || '');
  let photoId = String(photo?.photoId || '');
  if ((!submissionId || !photoId) && cacheKey.startsWith(`${CHEM_AUTO_CONTROLLER_STORAGE}:`)) {
    const parts = cacheKey.split(':');
    submissionId = submissionId || parts[1] || '';
    photoId = photoId || parts[2] || '';
  }
  if (!submissionId || !photoId) throw new Error('Auto controller photo reference is incomplete.');

  const chunksSnap = await getDocs(collection(db, 'chemSubmissionMedia', submissionId, 'photos', photoId, 'chunks'));
  const chunks = chunksSnap.docs
    .map((docSnap) => ({ id: docSnap.id, ...(docSnap.data() || {}) }))
    .sort((a, b) => Number(a.index ?? a.id) - Number(b.index ?? b.id))
    .map((chunk) => chunk.data || '');
  if (!chunks.length) throw new Error('Auto controller photo chunks were not found.');

  const prefix = photo.dataUrlPrefix || `data:${photo.contentType || 'image/jpeg'};base64`;
  const dataUrl = `${prefix},${chunks.join('')}`;
  chemControllerPhotoDataUrlMap.set(cacheKey, dataUrl);
  return dataUrl;
}

function getAutoControllerPoolLabel(log, poolIdx, photo) {
  if (photo?.poolName) return photo.poolName;
  const poolDoc = getDashboardPoolDocByName(log?.poolLocation);
  return poolDoc ? getFacilityPoolLabel(poolDoc, poolIdx) : `Pool ${Number(poolIdx || 0) + 1}`;
}

function showChemAutoControllerPhotos(log, poolIdx = null) {
  const photosByPool = [];
  if (poolIdx !== null && poolIdx !== undefined) {
    const photos = getChemAutoControllerPhotoList(log, poolIdx);
    if (photos.length) photosByPool.push({ poolIdx, photos });
  } else {
    const groups = log?.autoControllerPhotos || {};
    Object.keys(groups).forEach((key) => {
      const idx = Math.max(0, Number(key.replace(/\D+/g, '')) - 1);
      const photos = Array.isArray(groups[key]) ? groups[key] : [];
      if (photos.length) photosByPool.push({ poolIdx: idx, photos });
    });
  }
  if (!photosByPool.length) return;

  let modal = document.getElementById('chemAutoControllerModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'chemAutoControllerModal';
    modal.className = 'chem-controller-modal';
    modal.addEventListener('click', (event) => {
      if (event.target === modal) closeChemAutoControllerModal();
    });
    document.body.appendChild(modal);
  }

  const esc = escapeHtml;
  const content = photosByPool.map(({ poolIdx: idx, photos }) => `
    <section class="chem-controller-photo-section">
      <h3>${esc(getAutoControllerPoolLabel(log, idx, photos[0]))}</h3>
      <div class="chem-controller-photo-grid">
        ${photos.map((photo) => `
          <figure class="chem-controller-photo-card">
            <img src="${EMPTY_INLINE_IMAGE}" alt="${esc(photo?.name || 'Auto controller photo')}" data-chem-controller-meta="${encodeURIComponent(JSON.stringify(photo || {}))}">
            <figcaption>${esc(photo?.name || 'Auto controller')}</figcaption>
          </figure>
        `).join('')}
      </div>
    </section>
  `).join('');

  modal.innerHTML = `
    <div class="chem-controller-modal-card">
      <div class="modal-header duty-report-modal-header">
        <h2>Auto Controller Photos</h2>
        <button type="button" class="close" aria-label="Close auto controller photos">&times;</button>
      </div>
      <div class="chem-controller-modal-scroll">${content}</div>
    </div>
  `;
  modal.querySelector('.close')?.addEventListener('click', closeChemAutoControllerModal);
  openPoolProModal(modal);
  hydrateChemAutoControllerImages(modal).catch((err) => {
    console.error('[ChemLog] Could not load auto controller photos:', err);
  });
}

function closeChemAutoControllerModal() {
  const modal = document.getElementById('chemAutoControllerModal');
  if (!modal) return;
  closePoolProModal(modal);
}

async function hydrateChemAutoControllerImages(root) {
  const images = Array.from(root.querySelectorAll('[data-chem-controller-meta]'));
  await Promise.all(images.map(async (img) => {
    try {
      const meta = JSON.parse(decodeURIComponent(img.dataset.chemControllerMeta || ''));
      const fullUrl = await getFirestoreChemControllerPhotoDataUrl(meta);
      img.src = fullUrl;
      img.dataset.fullUrl = fullUrl;
      img.addEventListener('click', () => window.openPhotoModal(fullUrl, images.map((node) => node.dataset.fullUrl).filter(Boolean)));
    } catch (err) {
      console.error('[ChemLog] Could not hydrate auto controller image:', err);
      img.alt = 'Unable to load auto controller photo';
      img.classList.add('duty-report-photo--error');
    }
  }));
}

function fillFacilityCellWithControllerFlag(cell, facilityName, log, poolIdx = null) {
  if (!cell) return;
  cell.innerHTML = '';
  cell.className = 'dashboard-facility-cell';
  const label = document.createElement('span');
  label.textContent = facilityName || '—';
  cell.appendChild(label);

  const controllerPhotos = getChemAutoControllerPhotoList(log, poolIdx);
  if (controllerPhotos.length) {
    const flag = document.createElement('button');
    flag.type = 'button';
    flag.className = 'dashboard-cell-flag';
    flag.title = 'View auto controller photos';
    flag.setAttribute('aria-label', 'View auto controller photos');
    flag.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      showChemAutoControllerPhotos(log, poolIdx);
    });
    cell.appendChild(flag);
  }

  const chemLogPhotos = getChemLogPhotoList(log, poolIdx);
  if (chemLogPhotos.length) {
    const flag = document.createElement('button');
    flag.type = 'button';
    flag.className = 'dashboard-cell-flag dashboard-cell-flag--chem-log';
    if (controllerPhotos.length) flag.style.right = '20px';
    flag.title = 'View pool chemistry photo';
    flag.setAttribute('aria-label', 'View pool chemistry photo');
    flag.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      showChemLogPhotoModal(log, poolIdx);
    });
    cell.appendChild(flag);
  }
}

function getLatestChemistryLogForPool(logs, facilityName, poolIdx) {
  const fields = poolFieldNames(poolIdx);
  return logs.find((log) => log.poolLocation === facilityName && (log?.[fields.ph] || log?.[fields.cl])) || null;
}

function isDashboardDate(value, dateFilter) {
  const date = toDateObject(value);
  if (!date || !dateFilter) return false;
  return formatDateInputValue(date) === dateFilter;
}

function getSelectedDashboardMarkets() {
  try {
    const saved = JSON.parse(localStorage.getItem('chemlogMarkets') || '[]');
    return saved.length ? saved : null;
  } catch (_) {
    return null;
  }
}

function getDashboardMarketMap({ docs = true } = {}) {
  const marketMap = {};
  poolsCache.forEach((pool) => {
    const markets = Array.isArray(pool.markets) ? pool.markets
      : (pool.market ? [pool.market] : ['Other']);
    const primary = markets[0] || 'Other';
    if (!marketMap[primary]) marketMap[primary] = [];
    marketMap[primary].push(docs ? pool : (pool.name || pool.id));
  });

  Object.values(marketMap).forEach((list) => {
    list.sort((a, b) => {
      const aName = docs ? (a.name || a.id || '') : String(a || '');
      const bName = docs ? (b.name || b.id || '') : String(b || '');
      return aName.localeCompare(bName);
    });
  });

  return marketMap;
}

function getVisibleDashboardMarkets(marketMap) {
  const selectedMarkets = getSelectedDashboardMarkets();
  return selectedMarkets
    ? selectedMarkets.filter((market) => marketMap[market])
    : Object.keys(marketMap).sort();
}

function getPoolName(poolDoc) {
  return (poolDoc?.name || poolDoc?.id || '').toString().trim();
}

function getDashboardPoolOptions() {
  return groupPoolsByMarket(poolsCache).map(({ market, pools }) => ({
    market,
    pools: pools.map((pool) => getPoolName(pool)).filter(Boolean),
  }));
}

function renderDashboardFilterBar(container, onChange, { includeDate = true } = {}) {
  const filterBar = document.createElement('div');
  filterBar.className = 'training-filter-bar dashboard-filter-bar';

  const label = document.createElement('span');
  label.className = 'filter-by-label';
  label.textContent = 'Filter By:';

  const poolField = document.createElement('label');
  poolField.className = 'dashboard-filter-field';
  const poolLabel = document.createElement('span');
  poolLabel.className = 'dashboard-filter-caption';
  poolLabel.textContent = 'Facility';
  const poolSelect = document.createElement('select');
  poolSelect.className = 'training-filter-select';
  poolSelect.setAttribute('aria-label', 'Filter dashboard by facility');
  const allOption = document.createElement('option');
  allOption.value = 'all';
  allOption.textContent = 'All Facilities';
  poolSelect.appendChild(allOption);

  getDashboardPoolOptions().forEach(({ market, pools }) => {
    const group = document.createElement('optgroup');
    group.label = market;
    pools.forEach((poolName) => {
      const option = document.createElement('option');
      option.value = poolName;
      option.textContent = poolName;
      group.appendChild(option);
    });
    poolSelect.appendChild(group);
  });
  poolSelect.value = dashboardPoolFilter;
  if (poolSelect.value !== dashboardPoolFilter) {
    dashboardPoolFilter = 'all';
    poolSelect.value = 'all';
  }

  const dateField = document.createElement('div');
  dateField.className = 'dashboard-filter-field';
  const dateLabel = document.createElement('span');
  dateLabel.className = 'dashboard-filter-caption';
  dateLabel.textContent = 'Date';
  const dateNav = document.createElement('div');
  dateNav.className = 'dashboard-date-nav';
  const prevDay = document.createElement('button');
  prevDay.type = 'button';
  prevDay.className = 'dashboard-date-arrow';
  prevDay.textContent = '←';
  prevDay.setAttribute('aria-label', 'Previous day');
  const dateInput = document.createElement('input');
  dateInput.type = 'date';
  dateInput.className = 'training-filter-select dashboard-date-input';
  dateInput.value = dashboardDateFilter || getTodayDateValue();
  dateInput.setAttribute('aria-label', 'Filter dashboard by date');
  const nextDay = document.createElement('button');
  nextDay.type = 'button';
  nextDay.className = 'dashboard-date-arrow';
  nextDay.textContent = '→';
  nextDay.setAttribute('aria-label', 'Next day');
  dateNav.appendChild(prevDay);
  dateNav.appendChild(dateInput);
  dateNav.appendChild(nextDay);

  poolField.appendChild(poolLabel);
  poolField.appendChild(poolSelect);
  dateField.appendChild(dateLabel);
  dateField.appendChild(dateNav);
  filterBar.appendChild(label);
  filterBar.appendChild(poolField);
  if (includeDate) filterBar.appendChild(dateField);
  container.appendChild(filterBar);

  const handleChange = () => {
    dashboardPoolFilter = poolSelect.value || 'all';
    if (includeDate) dashboardDateFilter = dateInput.value || getTodayDateValue();
    dashboardChemPage = 1;
    dashboardChemPageByTable = {};
    dashboardJobPage = 1;
    dashboardManagerialPage = 1;
    dashboardOperationalPage = 1;
    onChange?.();
  };

  const shiftDay = (delta) => {
    const d = new Date(dateInput.value);
    if (!isNaN(d.getTime())) {
      d.setDate(d.getDate() + delta);
      dateInput.value = d.toISOString().slice(0, 10);
      handleChange();
    }
  };

  prevDay.addEventListener('click', () => shiftDay(-1));
  nextDay.addEventListener('click', () => shiftDay(1));
  poolSelect.addEventListener('change', handleChange);
  if (includeDate) dateInput.addEventListener('change', handleChange);
}

function renderDashboardPagination(container, { page, totalRows, totalPages: suppliedTotalPages, onPageChange, alwaysRender = false }) {
  const totalPages = suppliedTotalPages || Math.max(1, Math.ceil(totalRows / DASHBOARD_PAGE_SIZE));
  if (!alwaysRender && totalPages <= 1) return;

  const pagination = document.createElement('div');
  pagination.className = 'emp-pagination-row dashboard-pagination';

  const prev = document.createElement('button');
  prev.type = 'button';
  prev.className = 'emp-pagination-arrow';
  prev.textContent = '←';
  if (page <= 1) {
    prev.disabled = true;
    prev.style.visibility = 'hidden';
  }

  const pageSelect = document.createElement('select');
  pageSelect.className = 'training-filter-select emp-pagination-select dashboard-page-select';
  for (let i = 1; i <= totalPages; i++) {
    const option = document.createElement('option');
    option.value = String(i);
    option.textContent = `Page ${i}`;
    pageSelect.appendChild(option);
  }
  pageSelect.value = String(page);

  const next = document.createElement('button');
  next.type = 'button';
  next.className = 'emp-pagination-arrow';
  next.textContent = '→';
  if (page >= totalPages) {
    next.disabled = true;
    next.style.visibility = 'hidden';
  }

  prev.addEventListener('click', () => onPageChange(Math.max(1, page - 1)));
  next.addEventListener('click', () => onPageChange(Math.min(totalPages, page + 1)));
  pageSelect.addEventListener('change', () => onPageChange(Number(pageSelect.value) || 1));

  pagination.appendChild(prev);
  pagination.appendChild(pageSelect);
  pagination.appendChild(next);
  container.appendChild(pagination);
}

// Each Operations Dashboard tab reads only the collections it shows. Results are
// cached per source, so switching back to a tab costs no reads until the data is
// more than DASHBOARD_REFRESH_MS old. The active tab auto-refreshes on that same
// interval while the dashboard is open and the browser tab is visible.
const DASHBOARD_REFRESH_MS = 5 * 60 * 1000;
// 'chemDay' becomes 'chemDay:YYYY-MM-DD' for the date picked on the Hourly Status Reports tab,
// so that tab reads only the chosen day's chemistry logs.
const DASHBOARD_TAB_SOURCES = {
  chemistry: ['sanitation', 'chemDay', 'opStatus'],
  jobforms: ['duty'],
  managerial: ['managerial', 'des', 'inventory'],
  supplies: ['inventory', 'resolvedSupply'],
  metrics: ['chemRecent', 'managerial'],
};
const dashboardSourceState = {};
const dashboardChemLogsByDate = new Map();
let metricsChemLogs = [];

function getDashboardChemDate() {
  return dashboardDateFilter || getTodayDateValue();
}

// Read every chemistry log submitted on one calendar day (local time).
async function loadDashboardChemLogsForDay(dateValue) {
  const [year, month, day] = String(dateValue).split('-').map(Number);
  const start = new Date(year, month - 1, day, 0, 0, 0, 0);
  const end = new Date(year, month - 1, day + 1, 0, 0, 0, 0);
  if (Number.isNaN(start.getTime())) {
    dashboardChemLogsByDate.set(dateValue, []);
    return;
  }
  const snap = await getDocs(query(
    collection(db, 'poolSubmissions'),
    where('timestamp', '>=', Timestamp.fromDate(start)),
    where('timestamp', '<', Timestamp.fromDate(end)),
    orderBy('timestamp', 'desc')
  ));
  dashboardChemLogsByDate.set(dateValue, mapDashboardDocs(snap));
  if (dateValue === getDashboardChemDate()) allLogs = dashboardChemLogsByDate.get(dateValue);
}

// Point allLogs at the chosen day's logs (already read) and return them.
function selectDashboardChemLogs() {
  allLogs = dashboardChemLogsByDate.get(getDashboardChemDate()) || [];
  return allLogs;
}

function mapDashboardDocs(snap) {
  return snap ? snap.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() })) : [];
}

async function optionalDashboardRead(label, read, fallback) {
  try {
    return await read();
  } catch (err) {
    console.warn(`[ChemLog] Unable to load optional dashboard data: ${label}`, err);
    return fallback();
  }
}

const DASHBOARD_SOURCE_LOADERS = {
  sanitation: async () => {
    const snap = await getDoc(doc(db, 'settings', 'sanitation'));
    sanitationSelections = snap.exists() ? (snap.data().pools || {}) : {};
  },
  // Metrics charts trends over time, so it keeps reading the newest 500 logs.
  chemRecent: async () => {
    const snap = await getDocs(query(collection(db, 'poolSubmissions'), orderBy('timestamp', 'desc'), limit(500)));
    metricsChemLogs = mapDashboardDocs(snap);
  },
  opStatus: () => loadOperationalStatusLogs(),
  duty: () => optionalDashboardRead('cleanliness reports', async () => {
    allDutyReports = mapDashboardDocs(await getDocs(query(collection(db, 'dutySubmissions'), orderBy('timestamp', 'desc'), limit(200))));
  }, () => { allDutyReports = []; }),
  managerial: () => optionalDashboardRead('chemical inventory logs', async () => {
    allManagerialReports = mapDashboardDocs(await getDocs(query(collection(db, 'managerialReports'), orderBy('timestamp', 'desc'), limit(200))));
  }, () => { allManagerialReports = []; }),
  des: () => optionalDashboardRead('DES pre-inspections', async () => {
    allDesPreInspections = mapDashboardDocs(await getDocs(query(collection(db, 'desPreInspections'), orderBy('timestamp', 'desc'), limit(200))));
  }, () => { allDesPreInspections = []; }),
  inventory: () => optionalDashboardRead('inventory reports', async () => {
    allInventoryReports = mapDashboardDocs(await getDocs(query(collection(db, 'inventorySubmissions'), orderBy('timestamp', 'desc'), limit(200))));
  }, () => { allInventoryReports = []; }),
  resolvedSupply: () => optionalDashboardRead('resolved supply needs', async () => {
    const snap = await getDoc(doc(db, 'settings', 'resolvedSupplyNeeds'));
    supplyResolvedItems = snap.exists() ? (snap.data().items || {}) : {};
    supplyPendingResolvedItems.clear();
  }, () => { supplyResolvedItems = {}; }),
};

function getDashboardTabSources(tab) {
  const keys = DASHBOARD_TAB_SOURCES[tab] || DASHBOARD_TAB_SOURCES.chemistry;
  return keys.map((key) => (key === 'chemDay' ? `chemDay:${getDashboardChemDate()}` : key));
}

function getDashboardSourceLoader(key) {
  if (key.startsWith('chemDay:')) return () => loadDashboardChemLogsForDay(key.slice('chemDay:'.length));
  return DASHBOARD_SOURCE_LOADERS[key];
}

function isDashboardSourceFresh(key) {
  const state = dashboardSourceState[key];
  if (!state?.loadedAt) return false;
  // A past day's logs no longer change, so they stay cached (the refresh button still re-reads).
  if (key.startsWith('chemDay:') && key.slice('chemDay:'.length) < getTodayDateValue()) return true;
  return (Date.now() - state.loadedAt) < DASHBOARD_REFRESH_MS;
}

function dashboardTabNeedsLoad(tab) {
  return getDashboardTabSources(tab).some((key) => !isDashboardSourceFresh(key));
}

function getDashboardTabLoadedAt(tab) {
  const times = getDashboardTabSources(tab).map((key) => dashboardSourceState[key]?.loadedAt || 0);
  return times.length ? Math.min(...times) : 0;
}

// Forget every cached source so the next view reads fresh data (used after data is cleared).
function invalidateDashboardSources() {
  Object.keys(dashboardSourceState).forEach((key) => { dashboardSourceState[key].loadedAt = 0; });
  dashboardDataLoaded = false;
}

// Read the given sources. Fresh ones are skipped unless forced; a source already being
// read is shared rather than read twice.
function ensureDashboardSources(keys, { force = false } = {}) {
  return Promise.all(keys.map((key) => {
    const state = dashboardSourceState[key] || (dashboardSourceState[key] = { loadedAt: 0, promise: null });
    if (state.promise) return state.promise;
    if (!force && isDashboardSourceFresh(key)) return null;
    state.promise = Promise.resolve()
      .then(() => getDashboardSourceLoader(key)())
      .then(() => { state.loadedAt = Date.now(); })
      .finally(() => { state.promise = null; });
    return state.promise;
  }));
}

async function loadDashboardData({ force = false, quiet = false } = {}) {
  const activeTab = !isSupervisor() ? 'chemistry' : getActiveDashboardTab();
  const chemDate = getDashboardChemDate();
  const container = document.getElementById(DASHBOARD_PANEL_IDS[activeTab] || 'dashboardContent');
  if (!container) return;
  if (!canAccessPoolChemistryDashboard()) {
    container.innerHTML = '<p style="padding:16px;color:#c0392b;">You do not have permission to view the Pool Chemistry Dashboard.</p>';
    return;
  }
  applyDashboardAccessMode();
  const needsRead = force || dashboardTabNeedsLoad(activeTab);
  if (needsRead && !quiet) container.innerHTML = '<p style="padding:16px;color:#666;">Loading…</p>';

  try {
    await ensureDashboardSources(getDashboardTabSources(activeTab), { force });
    dashboardDataLoaded = true;
    // Only draw if the user is still on this tab; the other tab draws itself when opened.
    // (and, on Hourly Status Reports, still on the same date; a newer load draws the new date).
    const stillActive = (!isSupervisor() ? 'chemistry' : getActiveDashboardTab()) === activeTab
      && (activeTab !== 'chemistry' || getDashboardChemDate() === chemDate);
    if (stillActive) renderDashboardTabContent(activeTab);
  } catch (err) {
    console.error('[ChemLog] Error loading dashboard data:', err);
    if (!quiet) container.innerHTML = '<p style="color:red;padding:16px;">Error loading data. Check console.</p>';
  }
}

function isDashboardShowing() {
  return !!document.getElementById('supervisorDashboard')?.classList.contains('show');
}

// Refresh the visible tab when its data is older than DASHBOARD_REFRESH_MS. Skipped while
// the browser tab is hidden, and while the user is typing or has unsaved supply checkmarks.
function maybeAutoRefreshDashboard() {
  if (!isDashboardShowing() || document.visibilityState !== 'visible') return;
  if (!canAccessPoolChemistryDashboard()) return;
  const activeTab = !isSupervisor() ? 'chemistry' : getActiveDashboardTab();
  if (!getDashboardTabLoadedAt(activeTab) || !dashboardTabNeedsLoad(activeTab)) return;
  if (activeTab === 'supplies' && supplyPendingResolvedItems.size) return;
  const focused = document.activeElement;
  if (focused && focused.closest?.('#supervisorDashboard') && /^(INPUT|TEXTAREA)$/.test(focused.tagName)) return;
  loadDashboardData({ quiet: true });
}

let dashboardAutoRefreshStarted = false;
function startDashboardAutoRefresh() {
  if (dashboardAutoRefreshStarted) return;
  dashboardAutoRefreshStarted = true;
  setInterval(maybeAutoRefreshDashboard, 60 * 1000);
  document.addEventListener('visibilitychange', maybeAutoRefreshDashboard);
}

function formatDashboardUpdatedTime(ms) {
  if (!ms) return '';
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

// Put a small refresh button to the right of every market subheader (e.g. "Columbia").
function decorateDashboardMarketHeadings(root) {
  if (!root) return;
  const activeTab = !isSupervisor() ? 'chemistry' : getActiveDashboardTab();
  const updated = formatDashboardUpdatedTime(getDashboardTabLoadedAt(activeTab));
  const label = updated ? `Refresh (last updated ${updated})` : 'Refresh';
  root.querySelectorAll('.dashboard-market-heading').forEach((heading) => {
    let btn = heading.querySelector(':scope > .dashboard-refresh-btn');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dashboard-refresh-btn';
      btn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path d="M4 12a8 8 0 1 0 2.34-5.66" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/><path d="M4 4v5h5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      btn.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        document.querySelectorAll('.dashboard-refresh-btn').forEach((b) => { b.disabled = true; b.classList.add('is-refreshing'); });
        try {
          await loadDashboardData({ force: true, quiet: true });
        } finally {
          document.querySelectorAll('.dashboard-refresh-btn').forEach((b) => { b.disabled = false; b.classList.remove('is-refreshing'); });
        }
      });
      heading.appendChild(btn);
    }
    btn.title = label;
    btn.setAttribute('aria-label', label);
  });
}

let dashboardHeadingObserverStarted = false;
function watchDashboardMarketHeadings() {
  const dashboard = document.getElementById('supervisorDashboard');
  if (!dashboard || dashboardHeadingObserverStarted || typeof MutationObserver === 'undefined') return;
  dashboardHeadingObserverStarted = true;
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    Promise.resolve().then(() => { queued = false; decorateDashboardMarketHeadings(dashboard); });
  }).observe(dashboard, { childList: true, subtree: true });
  decorateDashboardMarketHeadings(dashboard);
}

function fillDashboardRespondentCell(cell, log) {
  cell.innerHTML = '';
  const fullName = getSubmissionRespondentName(log);
  const empId = getSubmissionIdentityKeys(log)[0] || '';
  const empRecord = findEmployeeForSubmission(log);
  const rawPhone = empRecord?.phone || '';
  const homePool = empRecord?.homePool || '—';
  const phoneDigits = getTenDigitPhone(rawPhone);
  const displayPhone = phoneDigits ? formatPhoneDisplay(phoneDigits) : '—';
  const phoneHref = phoneDigits ? `+1${phoneDigits}` : '';

  const nameWrapper = document.createElement('span');
  nameWrapper.className = 'dash-respondent-cell';

  const nameSpan = document.createElement('span');
  nameSpan.className = 'dash-respondent-name';
  nameSpan.textContent = fullName;

  const tooltip = document.createElement('div');
  tooltip.className = 'dash-respondent-tooltip';
  const tooltipName = document.createElement('strong');
  tooltipName.textContent = fullName;
  const idLine = document.createElement('div');
  idLine.textContent = `ID: ${empId || '—'}`;
  const homePoolLine = document.createElement('div');
  homePoolLine.textContent = `Home Pool: ${homePool}`;
  const phoneLine = document.createElement('div');
  phoneLine.className = 'dash-phone-line';
  phoneLine.textContent = `Phone: ${displayPhone}`;

  tooltip.appendChild(tooltipName);
  tooltip.appendChild(idLine);
  tooltip.appendChild(homePoolLine);
  tooltip.appendChild(phoneLine);

  if (phoneHref) {
    const actions = document.createElement('div');
    actions.className = 'dash-phone-actions';

    const textLink = document.createElement('a');
    textLink.href = `sms:${phoneHref}`;
    textLink.textContent = 'Text';
    textLink.addEventListener('click', (event) => event.stopPropagation());

    const callLink = document.createElement('a');
    callLink.href = `tel:${phoneHref}`;
    callLink.textContent = 'Call';
    callLink.addEventListener('click', (event) => event.stopPropagation());

    actions.appendChild(textLink);
    actions.appendChild(callLink);
    tooltip.appendChild(actions);
  }

  nameWrapper.appendChild(nameSpan);
  nameWrapper.appendChild(tooltip);
  cell.appendChild(nameWrapper);
}

function getChemistryDetailRows(logs, facilityName, poolDoc) {
  const poolCount = Number(poolDoc?.numPools || poolDoc?.poolCount || 1);
  const rows = [];
  logs
    .filter((log) => log.poolLocation === facilityName && isDashboardDate(log.timestamp, dashboardDateFilter))
    .forEach((log) => {
      for (let i = 0; i < poolCount; i++) {
        const fields = poolFieldNames(i);
        const phVal = log?.[fields.ph] || '';
        const clVal = log?.[fields.cl] || '';
        if (!phVal && !clVal) continue;
        rows.push({ log, poolIdx: i, phVal, clVal });
      }
    });
  return rows;
}

function getChemistryLogsForPoolOnDate(logs, facilityName, poolIdx) {
  const fields = poolFieldNames(poolIdx);
  return logs
    .filter((log) => log.poolLocation === facilityName && isDashboardDate(log.timestamp, dashboardDateFilter))
    .filter((log) => log?.[fields.ph] || log?.[fields.cl]);
}

function getDashboardChemTablePageKey(market, poolIdx) {
  return `${market}::pool${poolIdx + 1}`;
}

function getDashboardChemTablePage(market, poolIdx, totalPages) {
  const key = getDashboardChemTablePageKey(market, poolIdx);
  const page = Math.min(Math.max(1, Number(dashboardChemPageByTable[key]) || 1), totalPages);
  dashboardChemPageByTable[key] = page;
  return page;
}

function renderChemistryPoolDetail(container, logs, poolDoc) {
  const facilityName = getPoolName(poolDoc);
  const rows = getChemistryDetailRows(logs, facilityName, poolDoc);
  const totalPages = Math.max(1, Math.ceil(rows.length / DASHBOARD_PAGE_SIZE));
  dashboardChemPage = Math.min(Math.max(1, dashboardChemPage), totalPages);
  const pageRows = rows.slice((dashboardChemPage - 1) * DASHBOARD_PAGE_SIZE, dashboardChemPage * DASHBOARD_PAGE_SIZE);

  const section = document.createElement('div');
  section.className = 'dashboard-market-section dashboard-single-pool-section';

  const heading = document.createElement('h2');
  heading.className = 'dashboard-market-heading';
  heading.textContent = facilityName || 'Selected Pool';
  section.appendChild(heading);

  const table = document.createElement('table');
  table.className = 'data-table dashboard-pool-table dashboard-detail-table dashboard-chemistry-table';
  table.innerHTML = `
    <thead><tr>
      <th>Facility Name</th>
      <th>Pool</th>
      <th>pH</th>
      <th>Cl</th>
      <th>Fill Line/Hose</th>
      <th>Bleach Feeder Rate</th>
      <th>Facility Open/Closed</th>
    </tr></thead>
  `;
  const tbody = document.createElement('tbody');

  if (!pageRows.length) {
    tbody.innerHTML = '<tr><td colspan="7">No pool chemistry submissions match the selected filters.</td></tr>';
  } else {
    pageRows.forEach(({ log, poolIdx, phVal, clVal }) => {
      const phConcern = phVal ? getPhConcernLevel(facilityName, poolIdx, phVal) : 'none';
      const clConcern = clVal ? getClConcernLevel(facilityName, poolIdx, clVal) : 'none';
      const fillLog = getLatestOperationalStatus(facilityName, poolIdx, 'fill');
      const bleachLog = getLatestOperationalStatus(facilityName, poolIdx, 'bleach');
      const closureLog = getLatestOperationalStatus(facilityName, poolIdx, 'closure');
      const fillConcern = getFillLineConcernLevel(poolDoc, poolIdx, fillLog);
      const bleachConcern = getBleachFeederConcernLevel(bleachLog);
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${escapeHtml(facilityName)}</td>
        <td>Pool ${poolIdx + 1}</td>
        <td></td>
        <td></td>
        <td></td>
        <td></td>
        <td></td>
      `;
      const cells = tr.querySelectorAll('td');
      fillFacilityCellWithControllerFlag(cells[0], facilityName, log, poolIdx);
      fillDashboardValueCell(cells[2], { value: phVal || '—', log, concern: phConcern });
      fillDashboardValueCell(cells[3], { value: clVal || '—', log, concern: clConcern });
      fillDashboardValueCell(cells[4], {
        value: fillLog?.fillStatus || '—',
        log: fillLog,
        concern: fillConcern,
        includeElapsed: true,
        elapsedPosition: 'second',
      });
      fillDashboardValueCell(cells[5], {
        value: bleachLog?.bleachStatus || '—',
        log: bleachLog,
        concern: bleachConcern,
        includeElapsed: true,
      });
      fillDashboardValueCell(cells[6], {
        value: getOperationalClosureDisplayValue(closureLog),
        log: closureLog,
        concern: closureLog?.closureStatus === 'Closed' ? 'major' : 'none',
        extraRows: [['Type', closureLog?.closureReason || '—']],
      });
      tbody.appendChild(tr);
    });
  }

  table.appendChild(tbody);
  section.appendChild(table);
  renderDashboardPagination(section, {
    page: dashboardChemPage,
    totalRows: rows.length,
    alwaysRender: true,
    onPageChange: (nextPage) => {
      dashboardChemPage = nextPage;
      renderDashboard(logs);
    },
  });
  container.appendChild(section);
}

function renderDashboard(logs) {
  const container = document.getElementById('dashboardContent');
  if (!container) return;
  container.innerHTML = '';

  renderDashboardFilterBar(container, () => {
    // A new date reads that day's logs only if they haven't been read yet.
    if (dashboardTabNeedsLoad('chemistry')) {
      [...container.children].forEach((el) => {
        if (!el.classList.contains('dashboard-filter-bar')) el.remove();
      });
      container.insertAdjacentHTML('beforeend', '<p style="padding:16px;color:#666;">Loading…</p>');
      loadDashboardData({ quiet: true });
      return;
    }
    renderDashboard(selectDashboardChemLogs());
  });

  const marketMap = getDashboardMarketMap({ docs: true });
  const marketsToShow = getVisibleDashboardMarkets(marketMap);

  if (!marketsToShow.length) {
    container.insertAdjacentHTML('beforeend', '<p style="padding:16px;color:#666;">No markets selected. Enable markets in Settings.</p>');
    return;
  }

  if (dashboardPoolFilter !== 'all') {
    const selectedPool = poolsCacheAll.find((pool) => getPoolName(pool) === dashboardPoolFilter);
    if (selectedPool) {
      renderChemistryPoolDetail(container, logs, selectedPool);
      wrapResponsiveTables(container);
    } else {
      container.insertAdjacentHTML('beforeend', '<p style="padding:16px;color:#666;">Selected pool was not found.</p>');
    }
    return;
  }

  marketsToShow.forEach(market => {
    const marketPools = marketMap[market] || [];
    if (!marketPools.length) return;

    // Max pools across all facilities in this market
    const maxPools = Math.max(...marketPools.map(p => p.numPools || p.poolCount || 2));

    // Create market section
    const section = document.createElement('div');
    section.className = 'dashboard-market-section';

    const heading = document.createElement('h2');
    heading.className = 'dashboard-market-heading';
    heading.textContent = market;
    section.appendChild(heading);

    // Tab bar
    const tabBar = document.createElement('div');
    tabBar.className = 'dashboard-tab-bar';
    const tabPanels = [];

    for (let i = 0; i < maxPools; i++) {
      const tabBtn = document.createElement('button');
      tabBtn.className = 'dashboard-tab-btn' + (i === 0 ? ' active' : '');
      tabBtn.textContent = `Pool ${i + 1}`;
      tabBtn.dataset.tabIdx = String(i);
      tabBar.appendChild(tabBtn);

      // Tab panel
      const panel = document.createElement('div');
      panel.className = 'dashboard-tab-panel' + (i === 0 ? ' active' : '');
      panel.dataset.tabIdx = String(i);

      const table = document.createElement('table');
      table.className = 'data-table dashboard-pool-table dashboard-chemistry-table';
      table.innerHTML = `
        <thead><tr>
          <th>Facility Name</th>
          <th>pH</th>
          <th>Cl</th>
          <th>Fill Line/Hose</th>
          <th>Bleach Feeder Rate</th>
          <th>Facility Open/Closed</th>
          <th style="text-align:center;">Weekly Backwash</th>
        </tr></thead>
      `;
      const tbody = document.createElement('tbody');

      // Sort facilities alphabetically, then render one same-day submission per facility on each page.
      const sortedPools = [...marketPools].sort((a, b) =>
        (a.name || '').localeCompare(b.name || ''));
      const eligiblePools = sortedPools
        .filter((poolDoc) => (poolDoc.numPools || poolDoc.poolCount || 1) > i)
        .map((poolDoc) => {
          const facilityName = poolDoc.name || poolDoc.id;
          return {
            poolDoc,
            facilityName,
            sameDayLogs: getChemistryLogsForPoolOnDate(logs, facilityName, i),
          };
        });
      const totalPages = Math.max(1, ...eligiblePools.map(({ sameDayLogs }) => sameDayLogs.length || 1));
      const currentPage = getDashboardChemTablePage(market, i, totalPages);
      const pageIndex = currentPage - 1;
      let renderedRows = 0;

      eligiblePools.forEach(({ poolDoc, facilityName, sameDayLogs }) => {
        const log = sameDayLogs[pageIndex] || null;
        if (currentPage > 1 && !log) return;
        const fields = poolFieldNames(i);
        const phVal = log?.[fields.ph] || '';
        const clVal = log?.[fields.cl] || '';
        const fillLog = getLatestOperationalStatus(facilityName, i, 'fill');
        const bleachLog = getLatestOperationalStatus(facilityName, i, 'bleach');
        const closureLog = getLatestOperationalStatus(facilityName, i, 'closure');

        const phConcern = phVal ? getPhConcernLevel(facilityName, i, phVal) : 'none';
        const clConcern = clVal ? getClConcernLevel(facilityName, i, clVal) : 'none';
        const fillConcern = getFillLineConcernLevel(poolDoc, i, fillLog);
        const bleachConcern = getBleachFeederConcernLevel(bleachLog);

        // Item 9: Consecutive major concern — check 2 most recent logs for this facility
        const facilityLogs = allLogs.filter(l => l.poolLocation === facilityName && (l?.[fields.ph] || l?.[fields.cl]));
        const recent2 = facilityLogs.slice(0, 2);
        const hasConsecutiveMajor = recent2.length >= 2 && ['ph', 'cl'].some(type => {
          const field = fields[type];
          return recent2.every(l => {
            const val = l[field] || '';
            if (!val) return false;
            const level = type === 'ph'
              ? getPhConcernLevel(facilityName, i, val)
              : getClConcernLevel(facilityName, i, val);
            return level === 'major';
          });
        });

        const backwashLog = getLatestOperationalStatus(facilityName, i, 'backwash');
        const backwashDone = backwashLog?.weeklyBackwashStatus === 'Yes';

        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td>${escapeHtml(facilityName)}</td>
          <td></td>
          <td></td>
          <td></td>
          <td></td>
          <td></td>
          <td style="text-align:center;font-size:1.2em;"></td>
        `;

        if (hasConsecutiveMajor) {
          tr.style.outline = '4px solid #8b0000';
        }

        const cells = tr.querySelectorAll('td');
        fillFacilityCellWithControllerFlag(cells[0], facilityName, log, i);
        fillDashboardValueCell(cells[1], { value: phVal || '—', log, concern: phConcern });
        fillDashboardValueCell(cells[2], { value: clVal || '—', log, concern: clConcern });
        fillDashboardValueCell(cells[3], {
          value: fillLog?.fillStatus || '—',
          log: fillLog,
          concern: fillConcern,
          includeElapsed: true,
          elapsedPosition: 'second',
        });
        fillDashboardValueCell(cells[4], {
          value: bleachLog?.bleachStatus || '—',
          log: bleachLog,
          concern: bleachConcern,
          includeElapsed: true,
        });
        fillDashboardValueCell(cells[5], {
          value: getOperationalClosureDisplayValue(closureLog),
          log: closureLog,
          concern: closureLog?.closureStatus === 'Closed' ? 'major' : 'none',
          extraRows: [['Type', closureLog?.closureReason || '—']],
        });
        // Blank until weekly backwashing is marked complete on the Facility Maintenance Log
        // (fixed-size box so the check glyph's taller fallback font can't stretch the row)
        cells[6].innerHTML = backwashDone ? '<span class="dashboard-backwash-check" aria-label="Complete">✓</span>' : '';
        cells[6].style.color = backwashDone ? '#2e7d32' : '';

        tbody.appendChild(tr);
        renderedRows += 1;
      });

      if (!renderedRows) {
        tbody.innerHTML = '<tr><td colspan="7">No previous same-day submissions for this page.</td></tr>';
      }

      table.appendChild(tbody);
      panel.appendChild(table);
      renderDashboardPagination(panel, {
        page: currentPage,
        totalPages,
        alwaysRender: true,
        onPageChange: (nextPage) => {
          dashboardChemPageByTable[getDashboardChemTablePageKey(market, i)] = nextPage;
          renderDashboard(logs);
        },
      });
      tabPanels.push(panel);
    }

    // Tab switching logic
    tabBar.addEventListener('click', e => {
      const btn = e.target.closest('.dashboard-tab-btn');
      if (!btn) return;
      const idx = btn.dataset.tabIdx;
      tabBar.querySelectorAll('.dashboard-tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      tabPanels.forEach(p => p.classList.toggle('active', p.dataset.tabIdx === idx));
    });

    section.appendChild(tabBar);
    tabPanels.forEach(p => section.appendChild(p));
    container.appendChild(section);
  });

  wrapResponsiveTables(container);
}

// ============================================================
// OPERATIONAL STATUS LOG
// ============================================================

function buildOperationalOptionGroup({ name, options, selected, variant = '', onChange = null, disabled = false }) {
  const group = document.createElement('div');
  group.className = `operational-switch-group${variant ? ` operational-switch-group--${variant}` : ''}`;
  if (disabled) group.classList.add('operational-switch-group--disabled');
  options.forEach((optionConfig) => {
    const option = typeof optionConfig === 'object' && optionConfig !== null
      ? String(optionConfig.value || '')
      : String(optionConfig || '');
    const labelText = typeof optionConfig === 'object' && optionConfig !== null
      ? String(optionConfig.label || option)
      : option;
    const label = document.createElement('label');
    label.className = 'operational-switch-option';
    if (variant === 'closure' && option === 'Open') {
      label.classList.add('operational-switch-option--open');
    }
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = name;
    input.value = option;
    input.checked = option === selected;
    input.disabled = disabled;
    input.id = `${name}_${option.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
    if (typeof onChange === 'function') {
      input.addEventListener('change', () => {
        if (input.checked) onChange(option);
      });
    }
    const text = document.createElement('span');
    text.textContent = labelText;
    label.appendChild(input);
    label.appendChild(text);
    group.appendChild(label);
  });
  return group;
}

// ---- Facility Maintenance Log: sliders and the "Closed for:" dropdown ----

// Fill Line / Hose: the set options in rising order, one minor hash between each pair.
// The arrow only rests on the set options.
// "On halfway" sits in the middle; three minor marks between it and "On full blast"
function getFillLineSliderConfig() {
  const stops = [
    { value: 'Off', label: 'Off', position: 0, major: true },
    { value: 'On a trickle', label: 'On a trickle', position: 0.25, major: true },
    { value: 'On halfway', label: 'On halfway', position: 0.5, major: true },
    { value: 'On full blast', label: 'On full blast', position: 1, major: true },
  ];
  const minorHashes = [0.125, 0.375, 0.625, 0.75, 0.875];
  return { stops, minorHashes, variant: 'fill' };
}

function formatBleachSliderValue(number) {
  return number === 0 ? '0 or L' : String(Number(number.toFixed(2)));
}

// Bleach Feeder Rate: "0 or L" to 10 in quarter steps; whole numbers are labelled
function getBleachFeederSliderConfig() {
  const stops = [];
  for (let q = 0; q <= 40; q++) {
    const number = q / 4;
    const whole = q % 4 === 0;
    stops.push({
      value: formatBleachSliderValue(number),
      label: whole ? (number === 0 ? '0 or L' : String(number)) : '',
      position: number / 10,
      major: whole,
    });
  }
  return { stops, minorHashes: [], variant: 'bleach' };
}

function getOperationalSliderValue(name) {
  const slider = document.querySelector(`.operational-slider[data-name="${name}"]`);
  if (!slider || slider.classList.contains('is-inactive')) return '';
  return slider.dataset.value || '';
}

// A slider that changes only when its pink arrow is held and dragged; on release the arrow
// drops into the nearest notch.
function buildOperationalSlider({ name, stops, minorHashes = [], variant = '', selected = '', active = true, onCommit = null, activateLabel = '' }) {
  const slider = document.createElement('div');
  slider.className = `operational-slider${variant ? ` operational-slider--${variant}` : ''}`;
  if (!active) slider.classList.add('is-inactive');
  slider.dataset.name = name;

  const rail = document.createElement('div');
  rail.className = 'operational-slider-rail';
  const labels = document.createElement('div');
  labels.className = 'operational-slider-labels';
  const lane = document.createElement('div');
  lane.className = 'operational-slider-lane';
  const track = document.createElement('div');
  track.className = 'operational-slider-track';

  const pct = (position) => `${(position * 100).toFixed(3)}%`;
  stops.forEach((stop) => {
    const hash = document.createElement('span');
    hash.className = `operational-slider-hash${stop.major ? ' operational-slider-hash--major' : ''}`;
    hash.style.left = pct(stop.position);
    track.appendChild(hash);
    if (stop.label) {
      const label = document.createElement('span');
      label.className = 'operational-slider-label';
      if (stop.position === 0) label.classList.add('operational-slider-label--first');
      if (stop.position === 1) label.classList.add('operational-slider-label--last');
      label.style.left = pct(stop.position);
      label.textContent = stop.label;
      labels.appendChild(label);
    }
  });
  minorHashes.forEach((position) => {
    const hash = document.createElement('span');
    hash.className = 'operational-slider-hash';
    hash.style.left = pct(position);
    track.appendChild(hash);
  });

  const thumb = document.createElement('span');
  thumb.className = 'operational-slider-thumb';
  thumb.textContent = '▼';
  thumb.tabIndex = 0;
  thumb.setAttribute('role', 'slider');
  thumb.setAttribute('aria-label', name.includes('bleach') ? 'Bleach feeder rate' : 'Fill line or hose');
  thumb.setAttribute('aria-valuemin', '0');
  thumb.setAttribute('aria-valuemax', String(stops.length - 1));
  lane.appendChild(thumb);

  rail.appendChild(labels);
  rail.appendChild(lane);
  rail.appendChild(track);
  slider.appendChild(rail);

  // While inactive, a "Click to activate" label covers the slider
  let activateBtn = null;
  if (activateLabel) {
    activateBtn = document.createElement('button');
    activateBtn.type = 'button';
    activateBtn.className = 'operational-slider-activate';
    activateBtn.textContent = activateLabel;
    slider.appendChild(activateBtn);
  }

  let index = Math.max(0, stops.findIndex((stop) => stop.value === selected));
  const place = (position) => { thumb.style.left = pct(position); };
  const setIndex = (i, commit) => {
    index = Math.min(Math.max(0, i), stops.length - 1);
    const stop = stops[index];
    slider.dataset.value = stop.value;
    thumb.setAttribute('aria-valuenow', String(index));
    thumb.setAttribute('aria-valuetext', stop.value);
    place(stop.position);
    if (commit) {
      slider.classList.remove('is-inactive');
      if (typeof onCommit === 'function') onCommit(stop.value);
    }
  };
  setIndex(index, false);
  activateBtn?.addEventListener('click', () => setIndex(index, true));

  const nearestIndex = (position) => stops.reduce((best, stop, i) =>
    (Math.abs(stop.position - position) < Math.abs(stops[best].position - position) ? i : best), 0);
  const positionFromEvent = (event) => {
    const rect = track.getBoundingClientRect();
    return rect.width ? Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) : 0;
  };

  let dragging = false;
  thumb.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    dragging = true;
    thumb.setPointerCapture?.(event.pointerId);
    slider.classList.add('is-dragging');
    slider.classList.remove('is-inactive');
  });
  thumb.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    // The arrow jumps from notch to notch; it never rests between them
    place(stops[nearestIndex(positionFromEvent(event))].position);
  });
  const release = (event) => {
    if (!dragging) return;
    dragging = false;
    slider.classList.remove('is-dragging');
    setIndex(nearestIndex(positionFromEvent(event)), true);
  };
  thumb.addEventListener('pointerup', release);
  thumb.addEventListener('pointercancel', release);
  return slider;
}

// Facility Open / Closed: an "Open" button and a "Closed for:" dropdown listing the closure reasons
function buildOperationalClosureControl({ name, selected = 'Open', onClosed = null }) {
  const group = document.createElement('div');
  group.className = 'operational-switch-group operational-switch-group--closure';
  group.dataset.name = name;
  const reasons = POOL_CLOSURE_OPTIONS.filter((option) => option !== 'Open');
  const isClosed = selected && selected !== 'Open';

  const openLabel = document.createElement('label');
  openLabel.className = 'operational-switch-option operational-switch-option--open';
  const openInput = document.createElement('input');
  openInput.type = 'radio';
  openInput.name = name;
  openInput.value = 'Open';
  openInput.id = `${name}_open`;
  openInput.checked = !isClosed;
  const openText = document.createElement('span');
  openText.textContent = 'Open';
  openLabel.appendChild(openInput);
  openLabel.appendChild(openText);

  const closedWrap = document.createElement('label');
  closedWrap.className = 'operational-closure-select-wrap';
  const select = document.createElement('select');
  select.className = 'operational-closure-select';
  select.name = `${name}_reason`;
  select.setAttribute('aria-label', 'Closed for');
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = 'Closed for:';
  placeholder.disabled = true;
  select.appendChild(placeholder);
  const reasonOptions = [...reasons, ...(isClosed && !reasons.includes(selected) ? [selected] : [])];
  reasonOptions.forEach((reason) => {
    const option = document.createElement('option');
    option.value = reason;
    option.dataset.reason = reason;
    option.textContent = reason;
    select.appendChild(option);
  });
  const caret = document.createElement('span');
  caret.className = 'operational-closure-caret';
  caret.setAttribute('aria-hidden', 'true');
  caret.textContent = '▾';
  closedWrap.appendChild(select);
  closedWrap.appendChild(caret);

  // The chosen reason reads "Closed for: Weather"; the list itself shows plain reasons
  const syncClosedLabel = () => {
    [...select.options].forEach((option) => {
      if (option.dataset.reason) option.textContent = option.selected ? `Closed for: ${option.dataset.reason}` : option.dataset.reason;
    });
    closedWrap.classList.toggle('is-selected', !!select.value);
  };
  select.value = isClosed ? selected : '';
  syncClosedLabel();

  openInput.addEventListener('change', () => {
    if (!openInput.checked) return;
    select.value = '';
    syncClosedLabel();
    scheduleOperationalStatusAutosave();
  });
  select.addEventListener('focus', () => {
    // Plain reason names while the list is open
    [...select.options].forEach((option) => { if (option.dataset.reason) option.textContent = option.dataset.reason; });
  });
  select.addEventListener('blur', syncClosedLabel);
  select.addEventListener('change', () => {
    if (!select.value) return;
    openInput.checked = false;
    syncClosedLabel();
    if (typeof onClosed === 'function') onClosed(select.value);
    scheduleOperationalStatusAutosave();
  });

  group.appendChild(openLabel);
  group.appendChild(closedWrap);
  return group;
}

function getOperationalClosureValue(name) {
  if (document.querySelector(`input[name="${name}"][value="Open"]:checked`)) return 'Open';
  return document.querySelector(`select[name="${name}_reason"]`)?.value || 'Open';
}

function setOperationalMessage(message, isError = false) {
  const el = document.getElementById('operationalStatusMessage');
  if (!el) return;
  el.textContent = message || '';
  el.classList.toggle('error', !!message && isError);
  el.classList.toggle('success', !!message && !isError);
}

function closeOperationalClosureModal() {
  const modal = document.getElementById('operationalClosureModal');
  const overlay = document.getElementById('operationalClosureOverlay');
  if (modal) {
    closePoolProModal(modal, 320);
    modal.setAttribute('aria-hidden', 'true');
  }
  if (overlay) {
    overlay.classList.remove('visible');
    setTimeout(() => {
      if (!overlay.classList.contains('visible')) overlay.style.display = 'none';
    }, 320);
  }
}

function openOperationalClosureModal(poolLabel, closureReason) {
  const modal = document.getElementById('operationalClosureModal');
  const overlay = document.getElementById('operationalClosureOverlay');
  const title = document.getElementById('operationalClosureTitle');
  const poolEl = document.getElementById('operationalClosurePool');
  const checklist = document.getElementById('operationalClosureChecklist');
  if (!modal || !overlay || !title || !poolEl || !checklist) return;

  title.textContent = closureReason === 'Open' ? 'Pool Status Updated' : 'Pool Closure Reminder';
  poolEl.textContent = poolLabel || 'Selected pool';
  checklist.innerHTML = '';

  const items = POOL_CLOSURE_TODOS[closureReason] || [];
  items.forEach((item, index) => {
    const row = document.createElement('label');
    row.className = 'checkbox-item';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.id = `operational_closure_check_${index}`;
    checkbox.name = `operational_closure_check_${index}`;
    const text = document.createElement('span');
    text.textContent = item;
    row.appendChild(checkbox);
    row.appendChild(text);
    checklist.appendChild(row);
  });

  overlay.style.display = 'block';
  openPoolProModal(modal, 'block');
  requestAnimationFrame(() => {
    overlay.classList.add('visible');
    modal.setAttribute('aria-hidden', 'false');
  });
}

function getOperationalSelectedFacility() {
  const select = document.getElementById('operationalPoolLocation');
  const poolId = select?.value || '';
  return poolsCacheAll.find((pool) => pool.id === poolId) || null;
}

function canEditWeeklyBackwashCompletion() {
  return isSupervisor() ||
    getRoleKeyForAccessMode(getRequestedAccessMode()) === 'poolManager' ||
    hasRoleMembershipForKeys(getCurrentIdentityKeys(), 'poolManager');
}

function renderOperationalStatusLog() {
  const cards = document.getElementById('operationalStatusCards');
  const panel = document.getElementById('operationalStatusPanel');
  if (!cards) return;

  const poolDoc = getOperationalSelectedFacility();
  cards.innerHTML = '';
  setOperationalMessage('');

  if (!poolDoc) {
    if (panel) panel.hidden = true;
    cards.innerHTML = '<p class="operational-empty-state">Select a facility to update fill line, hose, and bleach feeder statuses.</p>';
    return;
  }

  if (panel) panel.hidden = false;
  const facilityName = getPoolName(poolDoc);
  const poolCount = Math.max(1, Number(poolDoc.numPools || poolDoc.poolCount || 1));
  const canEditBackwash = canEditWeeklyBackwashCompletion();

  for (let idx = 0; idx < poolCount; idx++) {
    const fillLog = getLatestOperationalStatus(facilityName, idx, 'fill');
    const bleachLog = getLatestOperationalStatus(facilityName, idx, 'bleach');
    const closureLog = getLatestOperationalStatus(facilityName, idx, 'closure');
    const backwashLog = getLatestOperationalStatus(facilityName, idx, 'backwash');
    const backwashStatus = backwashLog?.weeklyBackwashStatus || 'No';
    const requiresBackwash = poolRequiresWeeklyBackwashing(poolDoc, idx);
    const poolLabel = getPoolSimpleLabel(poolDoc, idx);

    const card = document.createElement('section');
    card.className = 'operational-status-card';
    card.dataset.poolIndex = String(idx);

    const heading = document.createElement('h3');
    heading.textContent = poolLabel;
    card.appendChild(heading);

    const fillBlock = document.createElement('div');
    fillBlock.className = 'operational-control-block';
    fillBlock.innerHTML = `
      <div class="operational-control-heading">
        <span>Fill Line / Hose</span>
        <small>Current: ${escapeHtml(fillLog?.fillStatus || 'Not recorded')}</small>
      </div>
    `;
    fillBlock.appendChild(buildOperationalSlider({
      name: `operational_fill_${idx}`,
      ...getFillLineSliderConfig(),
      selected: fillLog?.fillStatus || 'Off',
      active: true,
      onCommit: scheduleOperationalStatusAutosave,
    }));

    const bleachBlock = document.createElement('div');
    bleachBlock.className = 'operational-control-block';
    bleachBlock.innerHTML = `
      <div class="operational-control-heading">
        <span>Bleach Feeder Rate</span>
        <small>Current: ${escapeHtml(bleachLog?.bleachStatus || 'Not recorded')}</small>
      </div>
    `;
    const bleachSelected = bleachLog?.bleachStatus || 'Not applicable';
    const bleachSliderValue = bleachStatusToNumber(bleachSelected);
    const bleachRow = document.createElement('div');
    bleachRow.className = 'operational-slider-row';
    const bleachButtons = buildOperationalOptionGroup({
      name: `operational_bleach_${idx}`,
      options: ['Not applicable', 'Off'],
      selected: bleachSliderValue === null ? bleachSelected : '',
    });
    const bleachSlider = buildOperationalSlider({
      name: `operational_bleach_${idx}`,
      ...getBleachFeederSliderConfig(),
      selected: bleachSliderValue === null ? '0 or L' : formatBleachSliderValue(bleachSliderValue),
      active: bleachSliderValue !== null,
      activateLabel: 'Click to activate',
      onCommit: () => {
        // Using the slider clears Not applicable / Off
        bleachButtons.querySelectorAll('input[type="radio"]').forEach((input) => { input.checked = false; });
        scheduleOperationalStatusAutosave();
      },
    });
    bleachButtons.querySelectorAll('input[type="radio"]').forEach((input) => {
      input.addEventListener('change', () => {
        if (input.checked) bleachSlider.classList.add('is-inactive');
      });
    });
    bleachRow.appendChild(bleachButtons);
    bleachRow.appendChild(bleachSlider);
    bleachBlock.appendChild(bleachRow);

    let backwashBlock = null;
    if (requiresBackwash) {
      backwashBlock = document.createElement('div');
      backwashBlock.className = 'operational-control-block';
      backwashBlock.innerHTML = `
        <div class="operational-control-heading">
          <span>Weekly Backwash Completion</span>
          <small>Current: ${escapeHtml(formatWeeklyBackwashStatus(backwashStatus))}</small>
        </div>
      `;
      backwashBlock.appendChild(buildOperationalOptionGroup({
        name: `operational_backwash_${idx}`,
        options: WEEKLY_BACKWASH_COMPLETION_OPTIONS,
        selected: backwashStatus,
        variant: 'backwash',
        disabled: !canEditBackwash,
      }));
      if (!canEditBackwash) {
        backwashBlock.insertAdjacentHTML('beforeend', '<p class="operational-control-note">Managers and supervisors only.</p>');
      }
    }

    const closureBlock = document.createElement('div');
    closureBlock.className = 'operational-control-block';
    closureBlock.innerHTML = `
      <div class="operational-control-heading">
        <span>Facility Open / Closed</span>
        <small>Current: ${escapeHtml(getOperationalClosureSummary(closureLog))}</small>
      </div>
    `;
    closureBlock.appendChild(buildOperationalClosureControl({
      name: `operational_closure_${idx}`,
      selected: closureLog?.closureReason || 'Open',
      onClosed: (reason) => openOperationalClosureModal(poolLabel, reason),
    }));

    card.appendChild(fillBlock);
    card.appendChild(bleachBlock);
    if (backwashBlock) card.appendChild(backwashBlock);
    card.appendChild(closureBlock);
    cards.appendChild(card);
  }

  bindOperationalAutosaveInputs();
}

function bindOperationalAutosaveInputs() {
  const cards = document.getElementById('operationalStatusCards');
  if (!cards) return;
  cards.querySelectorAll('input[type="radio"]').forEach((input) => {
    if (input.dataset.operationalAutosaveBound === 'true') return;
    input.dataset.operationalAutosaveBound = 'true';
    input.addEventListener('change', scheduleOperationalStatusAutosave);
  });
}

function scheduleOperationalStatusAutosave() {
  window.clearTimeout(operationalAutosaveTimer);
  operationalAutosaveTimer = window.setTimeout(() => {
    saveOperationalStatusLog();
  }, 250);
}

async function saveOperationalStatusLog() {
  if (operationalAutosaveInProgress) {
    operationalAutosaveQueued = true;
    return;
  }

  const poolDoc = getOperationalSelectedFacility();
  if (!poolDoc) {
    setOperationalMessage('Select a facility before saving operational status.', true);
    return;
  }

  const facilityName = getPoolName(poolDoc);
  const poolCount = Math.max(1, Number(poolDoc.numPools || poolDoc.poolCount || 1));
  const market = Array.isArray(poolDoc.markets) ? (poolDoc.markets[0] || '') : (poolDoc.market || '');
  const submitter = getLoggedInSubmissionIdentity();
  const { firstName, lastName } = submitter;
  const writes = [];

  try {
    operationalAutosaveInProgress = true;
    setOperationalMessage('Saving changes...');

    for (let idx = 0; idx < poolCount; idx++) {
      const fillStatus = getOperationalSliderValue(`operational_fill_${idx}`);
      const bleachStatus = document.querySelector(`input[name="operational_bleach_${idx}"]:checked`)?.value
        || getOperationalSliderValue(`operational_bleach_${idx}`);
      const requiresBackwash = poolRequiresWeeklyBackwashing(poolDoc, idx);
      const weeklyBackwashStatus = requiresBackwash
        ? document.querySelector(`input[name="operational_backwash_${idx}"]:checked`)?.value || 'No'
        : '';
      const closureReason = getOperationalClosureValue(`operational_closure_${idx}`);
      const latestFill = getLatestOperationalStatus(facilityName, idx, 'fill');
      const latestBleach = getLatestOperationalStatus(facilityName, idx, 'bleach');
      const latestBackwash = getLatestOperationalStatus(facilityName, idx, 'backwash');
      const latestClosure = getLatestOperationalStatus(facilityName, idx, 'closure');
      const fillChanged = fillStatus && fillStatus !== (latestFill?.fillStatus || '');
      const bleachChanged = bleachStatus && bleachStatus !== (latestBleach?.bleachStatus || '');
      const backwashChanged = requiresBackwash && canEditWeeklyBackwashCompletion() && weeklyBackwashStatus !== (latestBackwash?.weeklyBackwashStatus || 'No');
      const closureChanged = closureReason !== (latestClosure?.closureReason || '');
      if (!fillChanged && !bleachChanged && !backwashChanged && !closureChanged) continue;

      const payload = {
        timestamp: Timestamp.now(),
        facilityId: poolDoc.id || '',
        facilityName,
        market,
        poolIndex: idx,
        poolLabel: getPoolSimpleLabel(poolDoc, idx),
        firstName,
        lastName,
        submitterName: submitter.submitterName,
        respondentName: submitter.respondentName,
        submitterEmail: submitter.submitterEmail,
        respondentEmail: submitter.respondentEmail,
        email: submitter.email,
        employeeId: submitter.employeeId,
        username: submitter.username,
        submitterUsername: submitter.submitterUsername,
        respondentUsername: submitter.respondentUsername,
      };
      if (fillChanged) payload.fillStatus = fillStatus;
      if (bleachChanged) payload.bleachStatus = bleachStatus;
      if (backwashChanged) {
        payload.weeklyBackwashStatus = weeklyBackwashStatus;
        payload.weeklyBackwashWeek = getOperationalWeekKey();
      }
      if (closureChanged) {
        payload.closureReason = closureReason;
        payload.closureStatus = closureReason === 'Open' ? 'Open' : 'Closed';
      }
      writes.push(addDoc(collection(db, 'operationalStatusLogs'), payload));
    }

    if (!writes.length) {
      setOperationalMessage('All changes saved.');
      return;
    }

    await Promise.all(writes);
    await loadOperationalStatusLogs();
    renderOperationalStatusLog();
    if (isDashboardShowing()) {
      renderDashboard(selectDashboardChemLogs());
    }
    setOperationalMessage('Changes saved.');
  } catch (err) {
    console.error('[PoolPro] Unable to save operational status:', err);
    setOperationalMessage('Unable to save operational status right now.', true);
  } finally {
    operationalAutosaveInProgress = false;
    if (operationalAutosaveQueued) {
      operationalAutosaveQueued = false;
      scheduleOperationalStatusAutosave();
    }
  }
}

function setupOperationalStatusLog() {
  const select = document.getElementById('operationalPoolLocation');
  if (!select || operationalStatusPageReady) return;
  operationalStatusPageReady = true;
  document.getElementById('operationalClosureCloseBtn')?.addEventListener('click', closeOperationalClosureModal);
  document.getElementById('operationalClosureConfirmBtn')?.addEventListener('click', closeOperationalClosureModal);
  document.getElementById('operationalClosureOverlay')?.addEventListener('click', closeOperationalClosureModal);
  select.addEventListener('change', renderOperationalStatusLog);
  loadOperationalStatusLogs().then(renderOperationalStatusLog);
}

// ============================================================
// EMPLOYEE MANAGEMENT
// ============================================================

let employeesData = [];
// The employee list as last read from / written to Firestore. saveEmployees() compares the
// on-screen list against it so it only sends this page's own adds, edits, and removals.
let employeesBaseline = new Map();
let lifeguardAccountsData = [];
let lifeguardAccountsLoaded = false;
const LIFEGUARD_ACCOUNT_CACHE_MS = 5 * 60 * 1000;
const lifeguardAccountLookupAt = new Map();
let unverifiedAccountsLoadedAt = 0;
const UNVERIFIED_ACCOUNTS_PER_PAGE = 10;
let unverifiedAccountsPage = 1;
let settingsEmployeesActive = false;
let editingEmployeeIdx = -1;
let employeeMarketFilter = 'all';
let employeePoolFilter = 'all';
let employeeSearchTerm = '';
let employeePage = 1;
let employeeTableEditable = false;
let employeeUndoState = null;
const EMPLOYEES_PER_PAGE = 10;
const EMPLOYEE_TABLE_COLUMNS = [
  { key: 'legalFirstName', label: 'Legal First Name' },
  { key: 'firstName', label: 'Preferred First Name' },
  { key: 'lastName', label: 'Last Name' },
  { key: 'email', label: 'Email' },
  { key: 'username', label: 'Username' },
  { key: 'phone', label: 'Phone Number' },
  { key: 'homePool', label: 'Home Pool' },
  { key: 'role', label: 'Role(s)' },
  { key: 'createdAt', label: 'Account Created' },
  { key: 'lastVerifiedAt', label: 'Last Verified' },
  { key: 'emailVerificationOverride', label: 'Email Override' },
];
const UNVERIFIED_ACCOUNT_COLUMNS = [
  'Name',
  'Email',
  'Username',
  'Phone Number',
  'Home Pool',
  'Role',
  'Created',
  'Status',
];
let resolvePoolProEmployeesReady = null;
window.poolProEmployeesLoaded = false;
window.poolProEmployeesReady = new Promise((resolve) => {
  resolvePoolProEmployeesReady = resolve;
});

function ensureEmployeeSearchField() {
  const filterBar = document.getElementById('employeeFilterBar');
  if (!filterBar || document.getElementById('employeeSettingsSearch')) return;

  const searchField = document.createElement('div');
  searchField.className = 'settings-field roles-search-field employee-search-field';
  searchField.innerHTML = `
    <label for="employeeSettingsSearch">Search</label>
    <input type="text" id="employeeSettingsSearch" class="employee-search-input" autocomplete="off" placeholder="Search employees">
  `;

  const marketFilter = document.getElementById('employeeMarketFilter');
  if (marketFilter && marketFilter.parentElement === filterBar) {
    filterBar.insertBefore(searchField, marketFilter);
    return;
  }

  filterBar.appendChild(searchField);
}

function setEmployeeTableHeaders() {
  const headerRow = document.querySelector('#employeeTableSection .employee-table thead tr');
  if (!headerRow) return;
  headerRow.innerHTML = EMPLOYEE_TABLE_COLUMNS
    .map(({ label }) => `<th>${escapeHtml(label)}</th>`)
    .join('');
}

function ensureUnverifiedAccountsSection() {
  if (document.getElementById('unverifiedAccountsSection')) return;

  const tableSection = document.getElementById('employeeTableSection');
  if (!tableSection?.parentElement) return;

  const section = document.createElement('div');
  section.id = 'unverifiedAccountsSection';
  section.className = 'employee-unverified-section';
  section.innerHTML = `
    <h4 class="employee-unverified-toggle employee-unverified-heading">
      <span class="employee-unverified-title">Unverified Accounts</span>
    </h4>
    <div id="unverifiedAccountsBody" class="employee-unverified-body">
    <p class="section-subtitle">PoolPro signup records that have not completed app email verification.</p>
    <div id="unverifiedAccountsTableSection" class="sanitation-section">
      <table class="employee-table employee-unverified-table">
        <thead>
          <tr>
            ${UNVERIFIED_ACCOUNT_COLUMNS.map((label) => `<th>${escapeHtml(label)}</th>`).join('')}
          </tr>
        </thead>
        <tbody id="unverifiedAccountsTableBody"></tbody>
      </table>
    </div>
    </div>
  `;
  // Always shown. The full account list is read once, when the table first scrolls into view.
  const loadUnverifiedAccountsOnce = async () => {
    if (section.dataset.unverifiedLoadStarted === 'true') return;
    section.dataset.unverifiedLoadStarted = 'true';
    if (unverifiedAccountsLoadedAt && (Date.now() - unverifiedAccountsLoadedAt) < LIFEGUARD_ACCOUNT_CACHE_MS) {
      renderUnverifiedAccountsTable();
      return;
    }
    const tbody = document.getElementById('unverifiedAccountsTableBody');
    if (tbody) tbody.innerHTML = `<tr><td colspan="${UNVERIFIED_ACCOUNT_COLUMNS.length}">Loading…</td></tr>`;
    await loadLifeguardAccounts();
    renderUnverifiedAccountsTable();
    renderEmployeesTable();
  };
  if (typeof IntersectionObserver !== 'undefined') {
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      loadUnverifiedAccountsOnce();
    }, { rootMargin: '200px 0px' });
    observer.observe(section);
  } else {
    loadUnverifiedAccountsOnce();
  }

  const deleteAllWrap = document.getElementById('employeeDeleteAllBtn')?.parentElement;
  if (deleteAllWrap && deleteAllWrap.parentElement === tableSection.parentElement) {
    deleteAllWrap.insertAdjacentElement('beforebegin', section);
  } else {
    tableSection.insertAdjacentElement('afterend', section);
  }

  const table = section.querySelector('.employee-unverified-table');
  if (table) {
    wrapResponsiveTables(section);
    table.style.setProperty('--table-min-width', '1260px');
    const wrap = table.closest('.table-scroll-wrap');
    if (wrap) {
      wrap.style.setProperty('--table-min-width', '1260px');
      bindTableScrollShadow(wrap);
      updateTableScrollShadow(wrap);
    }
  }
}

function ensureEmployeeSettingsUi() {
  const tableSection = document.getElementById('employeeTableSection');
  if (!tableSection) return;

  ensureEmployeeSearchField();
  ensureUnverifiedAccountsSection();

  if (!document.getElementById('employeeControls')) {
    const controlsRow = document.createElement('div');
    controlsRow.className = 'toggle-btn employee-toggle-row';
    controlsRow.innerHTML = `
      <div id="employeeControls" class="sanitation-controls">
        <div class="sanitation-controls-thumb"></div>
        <button type="button" class="editAndSave active" id="employeeEditBtn">Edit</button>
        <button type="button" class="editAndSave" id="employeeSaveBtn" disabled>Save</button>
      </div>
    `;
    tableSection.parentElement?.insertBefore(controlsRow, tableSection);
  }

  const table = tableSection.querySelector('.employee-table');
  if (table && !table.closest('.table-scroll-wrap')) {
    const shell = document.createElement('div');
    shell.className = 'table-scroll-shell';
    const wrap = document.createElement('div');
    wrap.className = 'table-scroll-wrap';
    wrap.style.setProperty('--table-min-width', '1680px');
    tableSection.insertBefore(shell, table);
    shell.appendChild(wrap);
    wrap.appendChild(table);
    bindTableScrollShadow(wrap);
    updateTableScrollShadow(wrap);
  } else if (table) {
    table.style.setProperty('--table-min-width', '1680px');
    const wrap = table.closest('.table-scroll-wrap');
    if (wrap) {
      wrap.style.setProperty('--table-min-width', '1680px');
      bindTableScrollShadow(wrap);
      updateTableScrollShadow(wrap);
    }
  }

  setEmployeeTableHeaders();

  const addRow = document.querySelector('.employee-add-btn-row');
  if (addRow) {
    addRow.classList.add('employee-action-row');

    if (!document.getElementById('employeeDeleteBtn')) {
      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.id = 'employeeDeleteBtn';
      deleteBtn.className = 'submit-btn button-shadow employee-action-btn hidden';
      deleteBtn.textContent = 'Delete';
      addRow.appendChild(deleteBtn);
    }

    if (!document.getElementById('employeeUndoBtn')) {
      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.id = 'employeeUndoBtn';
      undoBtn.className = 'submit-btn button-shadow employee-action-btn hidden';
      undoBtn.textContent = 'Undo';
      addRow.appendChild(undoBtn);
    }

    // The Override Verification button was removed from this row at the owner's request
    document.getElementById('employeeOverrideVerifyBtn')?.remove();
  }
}

function populateEmployeeForm(employee) {
  const normalized = normalizeEmployeeRecord(employee || {});
  const emailField = document.getElementById('employeeIdInput');
  const legalFirstNameField = document.getElementById('employeeLegalFirstNameInput');
  const firstNameField = document.getElementById('employeeFirstNameInput');
  const lastNameField = document.getElementById('employeeLastNameInput');
  const phoneField = document.getElementById('employeePhoneInput');
  const homePoolField = document.getElementById('employeeHomePoolInput');
  if (emailField) emailField.value = normalized.email || normalized.id || '';
  if (legalFirstNameField) legalFirstNameField.value = normalized.legalFirstName || '';
  if (firstNameField) firstNameField.value = normalized.firstName || '';
  if (lastNameField) lastNameField.value = normalized.lastName || '';
  if (phoneField) phoneField.value = formatPhoneDisplay(normalized.phone || '');
  if (homePoolField) setSelectValueKeepingSaved(homePoolField, normalized.homePool || '');
}

function clearEmployeeForm() {
  ['employeeIdInput', 'employeeLegalFirstNameInput', 'employeeFirstNameInput', 'employeeLastNameInput', 'employeePhoneInput'].forEach((fieldId) => {
    const field = document.getElementById(fieldId);
    if (field) field.value = '';
  });
  const homePoolField = document.getElementById('employeeHomePoolInput');
  if (homePoolField) homePoolField.value = '';
}

function syncEmployeeActionButtons() {
  ensureEmployeeSettingsUi();
  const addBtn = document.getElementById('employeeAddBtn');
  const deleteBtn = document.getElementById('employeeDeleteBtn');
  const undoBtn = document.getElementById('employeeUndoBtn');
  const hasSelectedRow = employeeTableEditable && editingEmployeeIdx >= 0 && !!employeesData[editingEmployeeIdx];

  if (addBtn) addBtn.textContent = hasSelectedRow ? 'Save' : 'Add';
  if (deleteBtn) deleteBtn.classList.toggle('hidden', !hasSelectedRow);
  if (undoBtn) undoBtn.classList.toggle('hidden', !employeeUndoState);
}

function selectEmployeeRow(sourceIndex) {
  if (!employeeTableEditable) return;
  const employee = employeesData[sourceIndex];
  if (!employee) return;
  editingEmployeeIdx = sourceIndex;
  populateEmployeeForm(employee);
  syncEmployeeActionButtons();
  renderEmployeesTable();
}

function setEmployeeUndoAction(action) {
  employeeUndoState = action || null;
  syncEmployeeActionButtons();
}

async function undoLastEmployeeAction() {
  if (!employeeUndoState) return;
  const { type, employee, index } = employeeUndoState;
  const normalized = normalizeEmployeeRecord(employee);

  if (type === 'add') {
    const matchIndex = employeesData.findIndex((item, itemIndex) => itemIndex === index
      || normalizeEmployeeRecord(item).email === normalized.email);
    if (matchIndex >= 0) {
      employeesData.splice(matchIndex, 1);
      await saveEmployees();
    }
    editingEmployeeIdx = -1;
    populateEmployeeForm(normalized);
  } else if (type === 'delete') {
    if (!employeeTableEditable) setEmployeeTableEditable(true);
    editingEmployeeIdx = -1;
    populateEmployeeForm(normalized);
  }

  setEmployeeUndoAction(null);
  renderEmployeesTable();
}

function setEmployeeTableEditable(editable) {
  ensureEmployeeSettingsUi();
  employeeTableEditable = !!editable;
  const editBtn = document.getElementById('employeeEditBtn');
  const saveBtn = document.getElementById('employeeSaveBtn');
  const section = document.getElementById('employeeTableSection');
  const controls = document.getElementById('employeeControls');

  if (section) section.classList.toggle('overlay-disabled', !employeeTableEditable);
  if (editBtn) {
    editBtn.classList.toggle('active', employeeTableEditable);
    editBtn.disabled = employeeTableEditable;
  }
  if (saveBtn) {
    saveBtn.classList.toggle('active', !employeeTableEditable);
    saveBtn.disabled = !employeeTableEditable;
  }
  setSegmentedToggleThumb(controls, employeeTableEditable ? 'edit' : 'save');

  if (!employeeTableEditable) {
    editingEmployeeIdx = -1;
    clearEmployeeForm();
  }

  syncEmployeeActionButtons();
  renderEmployeesTable();
}

async function loadEmployees() {
  try {
    const ref = doc(db, 'settings', 'employees');
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data();
      employeesData = Array.isArray(data.employees) ? data.employees.map(normalizeEmployeeRecord) : [];
    } else {
      employeesData = [];
    }
    setEmployeesBaseline(employeesData);
    renderEmployeesTable();
    renderUnverifiedAccountsTable();
  } catch (err) {
    console.error('[ChemLog] Error loading employees:', err);
    renderEmployeesTable();
    renderUnverifiedAccountsTable();
  } finally {
    const normalizedEmployees = employeesData.map(normalizeEmployeeRecord);
    window.poolProEmployees = normalizedEmployees;
    window.poolProEmployeesData = normalizedEmployees;
    window.poolProEmployeesLoaded = true;
    updateAccountRoleLine();
    if (resolvePoolProEmployeesReady) {
      resolvePoolProEmployeesReady(normalizedEmployees);
      resolvePoolProEmployeesReady = null;
    }
    window.dispatchEvent(new CustomEvent('poolpro:employees-loaded', {
      detail: { employees: normalizedEmployees },
    }));
  }
}

// Reads EVERY lifeguard account. Only the "Unverified Account Attempts" fold-out in Settings
// needs this (unverified = verification fields missing, which Firestore can't query for).
async function loadLifeguardAccounts() {
  try {
    const snap = await getDocs(collection(db, 'lifeguardAccounts'));
    lifeguardAccountsData = snap.docs
      .map((docSnap) => normalizeLifeguardAccountRecord(docSnap.data(), docSnap.id));
    lifeguardAccountsLoaded = true;
    unverifiedAccountsLoadedAt = Date.now();
  } catch (err) {
    lifeguardAccountsLoaded = false;
    console.error('[ChemLog] Error loading lifeguard accounts:', err);
  }
}

// Everything else looks up only the accounts it needs and keeps them in lifeguardAccountsData.

function mergeLifeguardAccounts(records = []) {
  if (!records.length) return;
  const byUsername = new Map(lifeguardAccountsData.map((account) => [normalizeIdentityKey(account.username || account.id || ''), account]));
  records.forEach((record) => byUsername.set(normalizeIdentityKey(record.username || record.id || ''), record));
  lifeguardAccountsData = [...byUsername.values()];
}

function collectLifeguardAccountSnaps(results) {
  const records = [];
  results.forEach((result) => {
    if (!result) return;
    if (Array.isArray(result.docs)) {
      result.docs.forEach((docSnap) => records.push(normalizeLifeguardAccountRecord(docSnap.data(), docSnap.id)));
    } else if (typeof result.exists === 'function' && result.exists()) {
      records.push(normalizeLifeguardAccountRecord(result.data(), result.id));
    }
  });
  return records;
}

// Look up accounts by email (authEmail / employeeEmail / email fields) or username (doc id).
// Keys looked up in the last 5 minutes are skipped unless forced.
async function fetchLifeguardAccountsForKeys(rawKeys = [], { force = false } = {}) {
  const now = Date.now();
  const keys = [...new Set(rawKeys.map(normalizeEmployeeLookupKey).filter(Boolean))]
    .filter((key) => force || (now - (lifeguardAccountLookupAt.get(key) || 0)) >= LIFEGUARD_ACCOUNT_CACHE_MS);
  if (!keys.length) return [];
  const accounts = collection(db, 'lifeguardAccounts');
  const emails = keys.filter((key) => key.includes('@'));
  const usernames = keys.filter((key) => !key.includes('@') && !key.includes('/'));
  const reads = [];
  for (let i = 0; i < emails.length; i += 10) {
    const chunk = emails.slice(i, i + 10);
    ['authEmail', 'employeeEmail', 'email'].forEach((field) => {
      // Small lookups (one person) stay within the limit the database allows for non-supervisors
      reads.push(getDocs(query(accounts, where(field, 'in', chunk), limit(chunk.length === 1 ? 5 : 50))));
    });
  }
  usernames.forEach((username) => reads.push(getDoc(doc(db, 'lifeguardAccounts', username))));
  const results = await Promise.all(reads.map((read) => read.catch((err) => {
    console.warn('[PoolPro] Lifeguard account lookup failed:', err);
    return null;
  })));
  const records = collectLifeguardAccountSnaps(results);
  mergeLifeguardAccounts(records);
  keys.forEach((key) => lifeguardAccountLookupAt.set(key, now));
  return records;
}

// Login by the part of an email before "@" (e.g. "jdoe" for jdoe@example.com).
async function fetchLifeguardAccountsByEmailPrefix(prefix) {
  const login = normalizeIdentityKey(prefix);
  if (!login || login.includes('@')) return [];
  const accounts = collection(db, 'lifeguardAccounts');
  const results = await Promise.all(['authEmail', 'employeeEmail'].map((field) =>
    getDocs(query(accounts, where(field, '>=', `${login}@`), where(field, '<', `${login}@\uf8ff`), limit(5)))
      .catch((err) => { console.warn('[PoolPro] Lifeguard account prefix lookup failed:', err); return null; })
  ));
  const records = collectLifeguardAccountSnaps(results);
  mergeLifeguardAccounts(records);
  return records;
}

function getEmployeeAccountLookupKeys(employee = {}) {
  const normalized = normalizeEmployeeRecord(employee);
  const emailKeys = [normalized.email, normalized.id].map(normalizeEmployeeLookupKey).filter((key) => key.includes('@'));
  if (emailKeys.length) return [...new Set(emailKeys)];
  return [normalizeEmployeeLookupKey(normalized.username || normalized.id)].filter(Boolean);
}

// Settings > Employees: read the accounts for the 10 employees on the page being viewed.
async function ensureEmployeePageAccounts(pageEmployees = []) {
  const keys = pageEmployees.flatMap(({ emp }) => getEmployeeAccountLookupKeys(emp));
  const pending = keys.filter((key) => (Date.now() - (lifeguardAccountLookupAt.get(key) || 0)) >= LIFEGUARD_ACCOUNT_CACHE_MS);
  if (!pending.length) return;
  await fetchLifeguardAccountsForKeys(pending);
  renderEmployeesTable();
}

function getEmployeeMergeKey(employee) {
  const normalized = normalizeEmployeeRecord(employee);
  return normalized.id
    || (normalized.username ? `username:${normalized.username}` : '')
    || `name:${normalized.firstName.toLowerCase()}|${normalized.lastName.toLowerCase()}|${normalized.phone}`;
}

function setEmployeesBaseline(employees) {
  employeesBaseline = new Map(
    (employees || []).map((employee) => {
      const normalized = normalizeEmployeeRecord(employee);
      return [getEmployeeMergeKey(normalized), JSON.stringify(normalized)];
    })
  );
}

// Saves this page's employee changes without erasing anyone added elsewhere since the list was
// read (e.g. someone signing up on the home page while Settings is open). Inside a transaction it
// re-reads the latest list, then applies only the employees this page added, edited, or removed.
// replaceAll: write the on-screen list exactly as-is (used by Delete All Employees).
async function saveEmployees({ replaceAll = false } = {}) {
  try {
    const local = employeesData.map(normalizeEmployeeRecord);
    const ref = doc(db, 'settings', 'employees');
    const merged = await runTransaction(db, async (transaction) => {
      if (replaceAll) {
        transaction.set(ref, { employees: local }, { merge: true });
        return local;
      }
      const snap = await transaction.get(ref);
      const data = snap.exists() ? snap.data() : {};
      const latest = (Array.isArray(data.employees) ? data.employees : []).map(normalizeEmployeeRecord);

      const localByKey = new Map(local.map((employee) => [getEmployeeMergeKey(employee), employee]));
      const changedKeys = new Set();
      localByKey.forEach((employee, key) => {
        if (employeesBaseline.get(key) !== JSON.stringify(employee)) changedKeys.add(key);
      });
      const removedKeys = new Set([...employeesBaseline.keys()].filter((key) => !localByKey.has(key)));

      const latestKeys = new Set();
      const next = [];
      latest.forEach((employee) => {
        const key = getEmployeeMergeKey(employee);
        latestKeys.add(key);
        if (removedKeys.has(key)) return;
        next.push(changedKeys.has(key) ? localByKey.get(key) : employee);
      });
      local.forEach((employee) => {
        const key = getEmployeeMergeKey(employee);
        if (changedKeys.has(key) && !latestKeys.has(key)) {
          next.push(employee);
          latestKeys.add(key);
        }
      });

      transaction.set(ref, { employees: next }, { merge: true });
      return next;
    });
    employeesData = merged;
    setEmployeesBaseline(merged);
    window.poolProEmployees = employeesData;
    window.poolProEmployeesData = employeesData;
    renderRolesPermissionsSettings();
  } catch (err) {
    console.error('[ChemLog] Error saving employees:', err);
  }
}

async function loadSecuritySettings() {
  try {
    const snap = await getDoc(doc(db, 'settings', 'security'));
    if (snap.exists()) {
      const data = snap.data() || {};
      const savedTimeout = String(data.sessionTimeout || '360');
      const allowedTimeouts = new Set(Array.from({ length: 10 }, (_, i) => String((i + 1) * 60)));
      securitySettings = {
        sessionTimeout: allowedTimeouts.has(savedTimeout) ? savedTimeout : '360',
        requirePasswordConfirm: data.requirePasswordConfirm !== false,
      };
    } else {
      securitySettings = {
        sessionTimeout: '360',
        requirePasswordConfirm: true,
      };
    }
  } catch (err) {
    console.error('[ChemLog] Error loading security settings:', err);
  }
}

function clearSecurityIdleTimer() {
  if (securityIdleTimer) {
    clearTimeout(securityIdleTimer);
    securityIdleTimer = null;
  }
}

function applySecuritySessionTimeout() {
  clearSecurityIdleTimer();
  const timeoutMinutes = Number(securitySettings.sessionTimeout || 0);
  if (!isSupervisor() || !timeoutMinutes || Number.isNaN(timeoutMinutes)) return;

  const resetTimer = () => {
    clearSecurityIdleTimer();
    securityIdleTimer = setTimeout(() => {
      expireSessionForInactivity();
    }, timeoutMinutes * 60 * 1000);
  };

  if (!securityEventsBound) {
    ['mousemove', 'keydown', 'click', 'touchstart', 'scroll'].forEach((evt) => {
      window.addEventListener(evt, resetTimer, { passive: true });
    });
    securityEventsBound = true;
  }
  resetTimer();
}

function setupSecuritySettingsUI() {
  const timeoutSelect = document.getElementById('securityTimeoutSelect');
  const requirePassCb = document.getElementById('securityRequirePassword');
  let editBtn = document.getElementById('securityEditBtn');
  let saveBtn = document.getElementById('securitySaveBtn');
  if (!timeoutSelect || !requirePassCb || !saveBtn) return;

  // Apply the overlay only to the content wrapper (not the whole section with title/buttons)
  const contentWrap = document.querySelector('.security-content-wrap');
  if (!contentWrap) return;
  contentWrap.classList.add('sanitation-section', 'security-section');

  const securitySection = saveBtn.closest('.settings-section') || timeoutSelect.closest('.settings-section');
  if (securitySection) securitySection.id = 'securitySection';

  let controls = document.getElementById('securityControls');
  if (!controls) {
    const controlsRow = securitySection?.querySelector('.security-controls-row') || securitySection;
    const controlsWrap = document.createElement('div');
    controlsWrap.className = 'toggle-btn';
    controlsWrap.innerHTML = `
      <div id="securityControls" class="sanitation-controls">
        <div class="sanitation-controls-thumb"></div>
        <button type="button" class="editAndSave active" id="securityEditBtn">Edit</button>
      </div>
    `;
    controlsRow.appendChild(controlsWrap);
    controls = controlsWrap.querySelector('#securityControls');
    editBtn = controls.querySelector('#securityEditBtn');
    controls.appendChild(saveBtn);
  } else if (!editBtn) {
    editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'editAndSave active';
    editBtn.id = 'securityEditBtn';
    editBtn.textContent = 'Edit';
    controls.appendChild(editBtn);
  }

  saveBtn.classList.remove('submit-btn');
  saveBtn.classList.add('editAndSave');
  saveBtn.style.marginTop = '';

  // The Edit/Save toggle sits above the overlay's top border, not below the fields
  const toggleRow = controls.closest('.security-controls-row') || controls.closest('.toggle-btn');
  if (toggleRow && toggleRow.nextElementSibling !== contentWrap && toggleRow.parentElement === contentWrap.parentElement) {
    contentWrap.insertAdjacentElement('beforebegin', toggleRow);
  }

  const timeoutOptions = Array.from({ length: 10 }, (_, i) => {
    const hours = i + 1;
    return { value: String(hours * 60), label: `${hours} hour${hours === 1 ? '' : 's'}` };
  });
  timeoutSelect.innerHTML = '';
  timeoutOptions.forEach(({ value, label }) => {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    timeoutSelect.appendChild(opt);
  });
  requirePassCb.classList.add('market-filter-checkbox');
  requirePassCb.style.marginRight = '10px';

  timeoutSelect.value = timeoutOptions.some((option) => option.value === securitySettings.sessionTimeout)
    ? securitySettings.sessionTimeout
    : '360';
  requirePassCb.checked = securitySettings.requirePasswordConfirm !== false;

  const setEditable = (editable) => {
    contentWrap.classList.toggle('overlay-disabled', !editable);
    timeoutSelect.disabled = !editable;
    requirePassCb.disabled = !editable;
    editBtn.classList.toggle('active', editable);
    saveBtn.classList.toggle('active', !editable);
    editBtn.disabled = editable;
    saveBtn.disabled = !editable;
    const thumb = document.querySelector('#securityControls .sanitation-controls-thumb');
    if (thumb) thumb.style.transform = editable ? 'translateX(0%)' : 'translateX(100%)';
  };

  setEditable(false);

  if (!editBtn || !saveBtn || controls?.dataset.securityBound === 'true') return;
  controls.dataset.securityBound = 'true';

  editBtn.addEventListener('click', () => setEditable(true));

  saveBtn.addEventListener('click', async () => {
    securitySettings = {
      sessionTimeout: timeoutSelect.value || 'never',
      requirePasswordConfirm: !!requirePassCb.checked,
    };
    try {
      await setDoc(doc(db, 'settings', 'security'), securitySettings, { merge: true });
      applySecuritySessionTimeout();
      setEditable(false);
    } catch (err) {
      console.error('[ChemLog] Error saving security settings:', err);
      alert('Unable to save security settings.');
    }
  });
}

function formatPhoneDisplay(raw) {
  const digits = (raw || '').replace(/\D/g, '');
  if (digits.length === 10) return `(${digits.slice(0,3)}) ${digits.slice(3,6)}-${digits.slice(6)}`;
  if (digits.length === 11 && digits[0] === '1') return `(${digits.slice(1,4)}) ${digits.slice(4,7)}-${digits.slice(7)}`;
  return raw || '';
}

function getTenDigitPhone(raw) {
  const digits = (raw || '').replace(/\D/g, '');
  if (digits.length >= 10) return digits.slice(-10);
  return '';
}

function normalizePhoneDigits(raw) {
  return (raw || '').replace(/\D/g, '');
}

function normalizeEmployeeRecord(rawEmployee) {
  const employee = rawEmployee || {};
  const legacyId = (employee.id ?? '').toString().trim();
  const emailSource = employee.email ?? (legacyId.includes('@') ? legacyId : '');
  const email = emailSource.toString().trim().toLowerCase();
  const roleKeys = normalizeEmployeeRoleKeys(employee);
  return {
    ...employee,
    id: email || legacyId,
    email,
    username: (employee.username ?? '').toString().trim().toLowerCase(),
    legalFirstName: (employee.legalFirstName ?? '').toString().trim(),
    firstName: (employee.firstName ?? '').toString().trim(),
    lastName: (employee.lastName ?? '').toString().trim(),
    homePool: (employee.homePool ?? '').toString().trim(),
    phone: normalizePhoneDigits(employee.phone ?? ''),
    role: roleKeys[0] || '',
    roles: roleKeys,
  };
}

function normalizeLifeguardAccountRecord(rawAccount, docId = '') {
  const account = rawAccount || {};
  const username = normalizeEmployeeLookupKey(account.username || docId);
  const authEmail = (account.authEmail || account.employeeEmail || account.email || account.id || '')
    .toString()
    .trim()
    .toLowerCase();
  const employeeEmail = (account.employeeEmail || account.email || account.id || account.authEmail || '')
    .toString()
    .trim()
    .toLowerCase();
  return {
    ...account,
    id: (account.id || employeeEmail || authEmail || username).toString().trim(),
    username,
    authEmail,
    employeeEmail,
    email: (account.email || employeeEmail || authEmail).toString().trim().toLowerCase(),
    legalFirstName: (account.legalFirstName ?? '').toString().trim(),
    firstName: (account.firstName ?? '').toString().trim(),
    lastName: (account.lastName ?? '').toString().trim(),
    phone: normalizePhoneDigits(account.phone ?? ''),
    homePool: (account.homePool ?? '').toString().trim(),
    role: normalizeEmployeeRoleKeys(account)[0] || '',
    roles: normalizeEmployeeRoleKeys(account),
    createdAt: account.createdAt || '',
    lastVerifiedAt: account.lastVerifiedAt || '',
    lastVerificationMethod: account.lastVerificationMethod || '',
    emailVerificationOverride: account.emailVerificationOverride === true,
    emailVerificationOverrideAt: account.emailVerificationOverrideAt || '',
    emailVerificationOverrideBy: account.emailVerificationOverrideBy || '',
  };
}

function normalizeEmployeeLookupKey(value) {
  return String(value || '').trim().toLowerCase();
}

function getLifeguardAccountIdentityKeys(account = {}) {
  return [
    account.username,
    account.authEmail,
    account.employeeEmail,
    account.email,
    account.id,
  ].map(normalizeEmployeeLookupKey).filter(Boolean);
}

function findLifeguardAccountForEmployee(employee = {}) {
  const normalizedEmployee = normalizeEmployeeRecord(employee);
  const employeeKeys = new Set([
    normalizedEmployee.email,
    normalizedEmployee.id,
    normalizedEmployee.username,
  ].map(normalizeEmployeeLookupKey).filter(Boolean));
  if (!employeeKeys.size) return null;
  return lifeguardAccountsData.find((account) => (
    getLifeguardAccountIdentityKeys(account).some((key) => employeeKeys.has(key))
  )) || null;
}

function mergeEmployeeAndAccountData(employee = {}) {
  const normalizedEmployee = normalizeEmployeeRecord(employee);
  const account = findLifeguardAccountForEmployee(normalizedEmployee);
  if (!account) return normalizedEmployee;

  return normalizeEmployeeRecord({
    ...account,
    ...normalizedEmployee,
    id: normalizedEmployee.id || normalizedEmployee.email || account.employeeEmail || account.authEmail || account.username,
    email: normalizedEmployee.email || account.employeeEmail || account.authEmail || account.email,
    username: normalizedEmployee.username || account.username,
    legalFirstName: normalizedEmployee.legalFirstName || account.legalFirstName,
    firstName: normalizedEmployee.firstName || account.firstName,
    lastName: normalizedEmployee.lastName || account.lastName,
    phone: normalizedEmployee.phone || account.phone,
    homePool: normalizedEmployee.homePool || account.homePool,
    role: normalizedEmployee.role || account.role,
    roles: [
      ...normalizeEmployeeRoleKeys(normalizedEmployee),
      ...normalizeEmployeeRoleKeys(account),
    ].filter((roleKey, index, roleKeys) => roleKey && roleKeys.indexOf(roleKey) === index),
    createdAt: normalizedEmployee.createdAt || account.createdAt,
    lastVerifiedAt: normalizedEmployee.lastVerifiedAt || account.lastVerifiedAt,
    lastVerificationMethod: normalizedEmployee.lastVerificationMethod || account.lastVerificationMethod,
    emailVerificationOverride: normalizedEmployee.emailVerificationOverride === true || account.emailVerificationOverride === true,
    emailVerificationOverrideAt: normalizedEmployee.emailVerificationOverrideAt || account.emailVerificationOverrideAt,
    emailVerificationOverrideBy: normalizedEmployee.emailVerificationOverrideBy || account.emailVerificationOverrideBy,
  });
}

function formatEmployeeDateTime(value) {
  const millis = timestampToMillis(value);
  if (!millis) return '';
  return new Date(millis).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatEmployeeRole(value) {
  return getRoleLabel(value) || '';
}

// Swim coaches only use Training Signup and Settings, so they never have a home facility
function isSwimCoachOnlyRecord(record) {
  const roles = normalizeEmployeeRoleKeys(record || {});
  return roles.length > 0 && roles.every((roleKey) => roleKey === 'swimCoach');
}

function formatEmployeeHomePool(record) {
  return isSwimCoachOnlyRecord(record) ? 'N/A' : (record?.homePool || '');
}

function formatEmployeeCell(record, columnKey) {
  switch (columnKey) {
    case 'homePool':
      return formatEmployeeHomePool(record);
    case 'phone':
      return formatPhoneDisplay(record.phone);
    case 'role':
      return formatEmployeeRoles(record);
    case 'createdAt':
    case 'lastVerifiedAt':
      return formatEmployeeDateTime(record[columnKey]);
    case 'emailVerificationOverride':
      return record.emailVerificationOverride === true
        ? `Yes${record.emailVerificationOverrideAt ? ` (${formatEmployeeDateTime(record.emailVerificationOverrideAt)})` : ''}`
        : 'No';
    default:
      return record[columnKey] || '';
  }
}

function getSubmissionIdentityKeys(record = {}) {
  const source = record || {};
  return [
    source.employeeId,
    source.respondentEmail,
    source.submitterEmail,
    source.email,
    source.username,
    source.respondentUsername,
    source.submitterUsername,
    source.id,
  ].map(normalizeEmployeeLookupKey).filter(Boolean);
}

function isOpaqueSubmissionDisplayName(value, record = {}) {
  const raw = String(value || '').trim();
  if (!raw) return true;
  const normalized = normalizeEmployeeLookupKey(raw);
  if (['unknown', 'unnamed', 'n/a', 'na', 'null', 'undefined', '-', '—'].includes(normalized)) return true;
  if (/^_+$/.test(raw)) return true;
  if (normalized.includes('@')) return true;
  if (getSubmissionIdentityKeys(record).includes(normalized)) return true;
  return !/\s/.test(raw) && /[0-9]/.test(raw) && /^[a-z0-9_-]{10,}$/i.test(raw);
}

function getStoredSubmissionName(record = {}) {
  const source = record || {};
  return [
    source.respondentName,
    source.submitterName,
    source.displayName,
  ].map((value) => String(value || '').trim())
    .find((value) => value && !isOpaqueSubmissionDisplayName(value, source)) || '';
}

function findEmployeeForSubmission(record = {}) {
  const source = record || {};
  const keys = new Set(getSubmissionIdentityKeys(source));
  if (!keys.size || !Array.isArray(employeesData)) return null;
  return employeesData
    .map(normalizeEmployeeRecord)
    .find((employee) => [
      employee.email,
      employee.id,
      employee.username,
      employee.employeeId,
    ].map(normalizeEmployeeLookupKey).some((key) => key && keys.has(key))) || null;
}

function getSubmissionRespondentName(record = {}) {
  const source = record || {};
  const employee = findEmployeeForSubmission(source);
  const recordName = [
    source.firstName,
    source.lastName,
  ].map((value) => String(value || '').trim()).filter(Boolean).join(' ');
  const employeeName = [
    employee?.firstName,
    employee?.lastName,
  ].map((value) => String(value || '').trim()).filter(Boolean).join(' ');
  const storedName = getStoredSubmissionName(source);
  return (!isOpaqueSubmissionDisplayName(recordName, source) ? recordName : '')
    || employeeName
    || storedName
    || '—';
}

function getSubmissionRespondentEmail(record = {}) {
  const source = record || {};
  const employee = findEmployeeForSubmission(source);
  return String(source.respondentEmail || source.submitterEmail || source.email || employee?.email || '').trim();
}

function renderEmployeesTable() {
  ensureEmployeeSettingsUi();
  const tbody = document.getElementById('employeesTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  // Determine which employees to show based on active filters
  let filteredEmployees = employeesData.map((emp, index) => ({
    emp: mergeEmployeeAndAccountData(emp),
    index,
  })).filter(({ emp }) => isVisibleToCurrentViewer(normalizeEmployeeRecord(emp)));
  if (employeePoolFilter !== 'all') {
    filteredEmployees = filteredEmployees.filter(({ emp }) => emp.homePool === employeePoolFilter);
  } else if (employeeMarketFilter !== 'all') {
    const marketPoolNames = poolsCache
      .filter(p => {
        const markets = Array.isArray(p.markets) ? p.markets : (p.market ? [p.market] : []);
        return markets.includes(employeeMarketFilter);
      })
      .map(p => p.name || p.id);
    filteredEmployees = filteredEmployees.filter(({ emp }) => marketPoolNames.includes(emp.homePool));
  }
  const normalizedSearch = employeeSearchTerm.trim().toLowerCase();
  if (normalizedSearch) {
    filteredEmployees = filteredEmployees.filter(({ emp }) => {
      const normalized = normalizeEmployeeRecord(emp);
      const haystack = [
        employeeDisplayName(normalized),
        normalized.firstName,
        normalized.lastName,
        normalized.email,
        normalized.id,
        normalized.username,
        normalized.phone,
        formatPhoneDisplay(normalized.phone),
        normalized.homePool,
        formatEmployeeRoles(normalized),
        formatEmployeeDateTime(normalized.createdAt),
        formatEmployeeDateTime(normalized.lastVerifiedAt),
        normalized.emailVerificationOverride === true ? 'email override yes' : 'email override no',
      ].join(' ').toLowerCase();
      return haystack.includes(normalizedSearch);
    });
  }
  filteredEmployees.sort((a, b) => {
    const aLast = String(a.emp.lastName || '').toLowerCase();
    const bLast = String(b.emp.lastName || '').toLowerCase();
    if (aLast !== bLast) return aLast.localeCompare(bLast);
    const aFirst = String(a.emp.firstName || '').toLowerCase();
    const bFirst = String(b.emp.firstName || '').toLowerCase();
    if (aFirst !== bFirst) return aFirst.localeCompare(bFirst);
    return String(a.emp.email || a.emp.id || '').localeCompare(String(b.emp.email || b.emp.id || ''));
  });

  // Pagination: show 10 rows per page
  const totalPages = Math.max(1, Math.ceil(filteredEmployees.length / EMPLOYEES_PER_PAGE));
  if (employeePage > totalPages) employeePage = totalPages;
  const pageStart = (employeePage - 1) * EMPLOYEES_PER_PAGE;
  const pageEmployees = filteredEmployees.slice(pageStart, pageStart + EMPLOYEES_PER_PAGE);

  if (!pageEmployees.length) {
    tbody.innerHTML = `<tr><td colspan="${EMPLOYEE_TABLE_COLUMNS.length}">No employees match the current filters.</td></tr>`;
  }

  pageEmployees.forEach(({ emp, index: sourceIndex }) => {
    const displayRecord = mergeEmployeeAndAccountData(emp);
    const tr = document.createElement('tr');
    tr.dataset.employeeIndex = String(sourceIndex);
    if (employeeTableEditable) tr.classList.add('employee-row-clickable');
    if (employeeTableEditable && sourceIndex === editingEmployeeIdx) {
      tr.classList.add('employee-row-selected');
    }
    tr.innerHTML = EMPLOYEE_TABLE_COLUMNS
      .map(({ key }) => `<td>${escapeHtml(formatEmployeeCell(displayRecord, key))}</td>`)
      .join('');
    tr.addEventListener('click', () => selectEmployeeRow(sourceIndex));
    tbody.appendChild(tr);
  });

  syncEmployeeActionButtons();
  renderEmployeePagination(totalPages);
  if (settingsEmployeesActive) {
    ensureEmployeePageAccounts(pageEmployees).catch((err) => console.warn('[PoolPro] Unable to load employee accounts:', err));
  }
}

function isUnverifiedAccountAttempt(account = {}) {
  const normalized = normalizeLifeguardAccountRecord(account, account.username || '');
  return !accountHasEmailVerification(normalized);
}

function getUnverifiedAccountRows() {
  return lifeguardAccountsData
    .map((account) => normalizeLifeguardAccountRecord(account, account.username || ''))
    .filter(isUnverifiedAccountAttempt)
    .filter((account) => isVisibleToCurrentViewer(account))
    .sort((a, b) => {
      const bTime = timestampToMillis(b.createdAt);
      const aTime = timestampToMillis(a.createdAt);
      if (aTime !== bTime) return bTime - aTime;
      return employeeDisplayName(a).localeCompare(employeeDisplayName(b));
    });
}

function renderUnverifiedAccountsTable() {
  ensureEmployeeSettingsUi();
  const tbody = document.getElementById('unverifiedAccountsTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  if (!unverifiedAccountsLoadedAt) {
    // Not read yet (the table has not scrolled into view), or the read failed.
    document.getElementById('unverifiedAccountsPagination')?.remove();
    if (!lifeguardAccountsLoaded && document.getElementById('unverifiedAccountsSection')?.dataset.unverifiedLoadStarted === 'true') {
      tbody.innerHTML = `<tr><td colspan="${UNVERIFIED_ACCOUNT_COLUMNS.length}">Unable to load account attempts right now.</td></tr>`;
    }
    return;
  }

  const allRows = getUnverifiedAccountRows();
  if (!allRows.length) {
    document.getElementById('unverifiedAccountsPagination')?.remove();
    tbody.innerHTML = `<tr><td colspan="${UNVERIFIED_ACCOUNT_COLUMNS.length}">No unverified account attempts found.</td></tr>`;
    return;
  }

  // 10 per page
  const totalPages = Math.max(1, Math.ceil(allRows.length / UNVERIFIED_ACCOUNTS_PER_PAGE));
  unverifiedAccountsPage = Math.min(Math.max(1, unverifiedAccountsPage), totalPages);
  const pageStart = (unverifiedAccountsPage - 1) * UNVERIFIED_ACCOUNTS_PER_PAGE;
  const rows = allRows.slice(pageStart, pageStart + UNVERIFIED_ACCOUNTS_PER_PAGE);
  renderUnverifiedAccountsPagination(totalPages);

  rows.forEach((account) => {
    const tr = document.createElement('tr');
    tr.className = 'employee-unverified-row';
    tr.tabIndex = 0;
    tr.dataset.accountUsername = account.username || '';
    const name = employeeDisplayName(account);
    const email = account.employeeEmail || account.authEmail || account.email || '';
    tr.innerHTML = `
      <td>${escapeHtml(name)}</td>
      <td>${escapeHtml(email)}</td>
      <td>${escapeHtml(account.username || '')}</td>
      <td>${escapeHtml(formatPhoneDisplay(account.phone))}</td>
      <td>${escapeHtml(formatEmployeeHomePool(account))}</td>
      <td>${escapeHtml(formatEmployeeRoles(account))}</td>
      <td>${escapeHtml(formatEmployeeDateTime(account.createdAt))}</td>
      <td><span class="employee-unverified-status">Awaiting verification</span></td>
    `;
    const openOverrideModal = () => openEmailVerificationOverrideModal(account);
    tr.addEventListener('click', openOverrideModal);
    tr.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openOverrideModal();
      }
    });
    tbody.appendChild(tr);
  });

  const wrap = document.querySelector('#unverifiedAccountsTableSection .table-scroll-wrap');
  if (wrap) updateTableScrollShadow(wrap);
}

function closeEmailVerificationOverrideModal() {
  const modal = document.getElementById('emailVerificationOverrideModal');
  if (!modal) return;
  closePoolProModal(modal);
}

function ensureEmailVerificationOverrideModal() {
  let modal = document.getElementById('emailVerificationOverrideModal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'emailVerificationOverrideModal';
  modal.className = 'poolpro-confirm-modal email-override-modal';
  document.body.appendChild(modal);
  return modal;
}

function openEmailVerificationOverrideModal(account = {}) {
  const normalized = normalizeLifeguardAccountRecord(account, account.username || '');
  const modal = ensureEmailVerificationOverrideModal();
  const email = normalized.employeeEmail || normalized.authEmail || normalized.email || '';
  modal.innerHTML = `
    <div class="poolpro-confirm-card email-override-card" role="dialog" aria-modal="true" aria-labelledby="emailOverrideTitle">
      <h3 id="emailOverrideTitle">Override Email Verification</h3>
      <p>Allow this PoolPro account to continue without Firebase email verification.</p>
      <div class="email-override-summary">
        <div><strong>Name</strong><span>${escapeHtml(employeeDisplayName(normalized))}</span></div>
        <div><strong>Email</strong><span>${escapeHtml(email || '—')}</span></div>
        <div><strong>Username</strong><span>${escapeHtml(normalized.username || '—')}</span></div>
        <div><strong>Home Pool</strong><span>${escapeHtml(normalized.homePool || '—')}</span></div>
      </div>
      <div class="poolpro-confirm-actions">
        <button type="button" class="submit-btn" data-override-cancel>Cancel</button>
        <button type="button" class="submit-btn danger-button" data-override-confirm>Override Email Verification</button>
      </div>
    </div>
  `;

  modal.onclick = (event) => {
    if (event.target === modal) closeEmailVerificationOverrideModal();
  };
  const cancelButton = modal.querySelector('[data-override-cancel]');
  const confirmButton = modal.querySelector('[data-override-confirm]');
  if (cancelButton) cancelButton.onclick = closeEmailVerificationOverrideModal;
  if (confirmButton) confirmButton.onclick = async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = 'Saving...';
    try {
      await overrideEmailVerificationForAccount(normalized);
      closeEmailVerificationOverrideModal();
    } catch (err) {
      console.error('[ChemLog] Error overriding email verification:', err);
      button.disabled = false;
      button.textContent = 'Override Email Verification';
      alert(err.message || 'Unable to override email verification right now.');
    }
  };

  openPoolProModal(modal);
}

async function overrideEmailVerificationForAccount(account = {}) {
  const normalized = normalizeLifeguardAccountRecord(account, account.username || '');
  if (!normalized.username) throw new Error('This account is missing a username.');
  const supervisor = (auth.currentUser?.email || getStoredSupervisorEmail() || '').trim().toLowerCase();
  const overrideAt = new Date().toISOString();
  await setDoc(doc(db, 'lifeguardAccounts', normalized.username), {
    emailVerificationOverride: true,
    emailVerificationOverrideAt: overrideAt,
    emailVerificationOverrideBy: supervisor,
  }, { merge: true });
  await fetchLifeguardAccountsForKeys([normalized.username], { force: true });
  renderEmployeesTable();
  renderUnverifiedAccountsTable();
}

// Page arrows and a page picker under Unverified Account Attempts (only when there are more than 10)
function renderUnverifiedAccountsPagination(totalPages) {
  document.getElementById('unverifiedAccountsPagination')?.remove();
  const tableSection = document.getElementById('unverifiedAccountsTableSection');
  if (!tableSection || totalPages <= 1) return;

  const container = document.createElement('div');
  container.id = 'unverifiedAccountsPagination';
  container.className = 'emp-pagination-row';
  const goTo = (page) => { unverifiedAccountsPage = page; renderUnverifiedAccountsTable(); };

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'emp-pagination-arrow';
  backBtn.textContent = '←';
  backBtn.setAttribute('aria-label', 'Previous page');
  if (unverifiedAccountsPage > 1) {
    backBtn.addEventListener('click', () => goTo(unverifiedAccountsPage - 1));
  } else {
    backBtn.style.visibility = 'hidden';
    backBtn.disabled = true;
  }
  container.appendChild(backBtn);

  const sel = document.createElement('select');
  sel.className = 'training-filter-select emp-pagination-select';
  sel.setAttribute('aria-label', 'Page');
  for (let p = 1; p <= totalPages; p++) {
    const opt = document.createElement('option');
    opt.value = String(p);
    opt.textContent = `Page ${p}`;
    if (p === unverifiedAccountsPage) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.addEventListener('change', () => goTo(Number(sel.value)));
  container.appendChild(sel);

  const fwdBtn = document.createElement('button');
  fwdBtn.type = 'button';
  fwdBtn.className = 'emp-pagination-arrow';
  fwdBtn.textContent = '→';
  fwdBtn.setAttribute('aria-label', 'Next page');
  if (unverifiedAccountsPage < totalPages) {
    fwdBtn.addEventListener('click', () => goTo(unverifiedAccountsPage + 1));
  } else {
    fwdBtn.style.visibility = 'hidden';
    fwdBtn.disabled = true;
  }
  container.appendChild(fwdBtn);

  tableSection.insertAdjacentElement('afterend', container);
}

function renderEmployeePagination(totalPages) {
  // Remove existing pagination
  document.getElementById('employeePagination')?.remove();
  const tableSection = document.getElementById('employeeTableSection');
  if (!tableSection || totalPages <= 1) return;

  const container = document.createElement('div');
  container.id = 'employeePagination';
  container.className = 'emp-pagination-row';

  const backBtn = document.createElement('button');
  backBtn.className = 'emp-pagination-arrow';
  backBtn.textContent = '←';
  if (employeePage > 1) {
    backBtn.addEventListener('click', () => { employeePage--; renderEmployeesTable(); });
  } else {
    backBtn.style.visibility = 'hidden';
    backBtn.disabled = true;
  }
  container.appendChild(backBtn);

  const sel = document.createElement('select');
  sel.className = 'training-filter-select emp-pagination-select';
  for (let p = 1; p <= totalPages; p++) {
    const opt = document.createElement('option');
    opt.value = String(p);
    opt.textContent = `Page ${p}`;
    if (p === employeePage) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.addEventListener('change', () => { employeePage = Number(sel.value); renderEmployeesTable(); });
  container.appendChild(sel);

  const fwdBtn = document.createElement('button');
  fwdBtn.className = 'emp-pagination-arrow';
  fwdBtn.textContent = '→';
  if (employeePage < totalPages) {
    fwdBtn.addEventListener('click', () => { employeePage++; renderEmployeesTable(); });
  } else {
    fwdBtn.style.visibility = 'hidden';
    fwdBtn.disabled = true;
  }
  container.appendChild(fwdBtn);

  tableSection.insertAdjacentElement('afterend', container);
}

function setupEmployeeManagement() {
  ensureEmployeeSettingsUi();
  // Add single employee
  const addBtn = document.getElementById('employeeAddBtn');
  if (addBtn && !addBtn.dataset.bound) {
    addBtn.dataset.bound = 'true';
    addBtn.addEventListener('click', async () => {
      const email = (document.getElementById('employeeIdInput')?.value.trim() || '').toLowerCase();
      const legalFirstName = document.getElementById('employeeLegalFirstNameInput')?.value.trim() || '';
      const firstName = document.getElementById('employeeFirstNameInput')?.value.trim() || '';
      const lastName = document.getElementById('employeeLastNameInput')?.value.trim();
      const homePool = document.getElementById('employeeHomePoolInput')?.value || '';
      const phone = normalizePhoneDigits(document.getElementById('employeePhoneInput')?.value);
      const editingCoach = editingEmployeeIdx >= 0 && isSwimCoachOnlyRecord(employeesData[editingEmployeeIdx]);
      if (!email || !email.includes('@') || !firstName || !lastName || (!homePool && !editingCoach)) {
        alert('Preferred First Name, Last Name, Email, and Home Pool are required.');
        return;
      }
      const wasEditing = editingEmployeeIdx >= 0;
      const nextEmployee = normalizeEmployeeRecord({
        ...(wasEditing ? employeesData[editingEmployeeIdx] : {}),
        email,
        id: email,
        legalFirstName,
        firstName,
        lastName,
        homePool: editingCoach ? '' : homePool,
        phone
      });
      if (wasEditing) {
        employeesData[editingEmployeeIdx] = nextEmployee;
      } else {
        const insertIndex = employeesData.length;
        employeesData.push(nextEmployee);
        setEmployeeUndoAction({
          type: 'add',
          employee: nextEmployee,
          index: insertIndex,
        });
      }
      await saveEmployees();
      if (wasEditing) {
        editingEmployeeIdx = employeesData.findIndex((employee) => normalizeEmployeeRecord(employee).email === nextEmployee.email);
        populateEmployeeForm(nextEmployee);
      } else {
        editingEmployeeIdx = -1;
        clearEmployeeForm();
      }
      renderEmployeesTable();
    });
  }

  const deleteBtn = document.getElementById('employeeDeleteBtn');
  if (deleteBtn && !deleteBtn.dataset.bound) {
    deleteBtn.dataset.bound = 'true';
    deleteBtn.addEventListener('click', async () => {
      if (editingEmployeeIdx < 0 || !employeesData[editingEmployeeIdx]) return;
      const removed = normalizeEmployeeRecord(employeesData[editingEmployeeIdx]);
      const removedIndex = editingEmployeeIdx;
      let linkedAccessResult = { authDeleteError: null };
      try {
        linkedAccessResult = await deleteLinkedLifeguardAccessForEmployee(removed);
        await redactDeletedAccountData(buildDeletedEmployeeAccountContext(removed, linkedAccessResult?.linkedAccounts));
      } catch (err) {
        console.error('[ChemLog] Could not delete linked lifeguard access or anonymize employee submissions:', err);
        alert('Unable to delete the linked PoolPro login or anonymize this employee\'s submissions right now. The employee record was not removed.');
        return;
      }
      employeesData.splice(removedIndex, 1);
      editingEmployeeIdx = -1;
      clearEmployeeForm();
      setEmployeeUndoAction({
        type: 'delete',
        employee: removed,
        index: removedIndex,
      });
      await saveEmployees();
      renderEmployeesTable();
      if (linkedAccessResult?.authDeleteError) {
        alert('Employee removed from PoolPro. Their Firebase Authentication entry was not deleted automatically — this requires the Cloud Functions to be deployed. Enable billing in the Firebase/GCP console and run "firebase deploy --only functions" to activate automatic Auth cleanup.');
      }
    });
  }

  const undoBtn = document.getElementById('employeeUndoBtn');
  if (undoBtn && !undoBtn.dataset.bound) {
    undoBtn.dataset.bound = 'true';
    undoBtn.addEventListener('click', async () => {
      await undoLastEmployeeAction();
    });
  }

  // Import from Excel/CSV — auto-import on file selection
  const fileInput = document.getElementById('employeeFileInput');
  if (fileInput && !fileInput.dataset.bound) {
    fileInput.dataset.bound = 'true';
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async (evt) => {
        try {
          const XLSX = window.XLSX;
          if (!XLSX) { alert('XLSX library not loaded.'); return; }
          const wb = XLSX.read(evt.target.result, { type: 'binary' });
          const ws = wb.Sheets[wb.SheetNames[0]];
          const rows = XLSX.utils.sheet_to_json(ws, { defval: '' });
          const newEmps = rows
            .map((row) => {
              const data = Object.fromEntries(
                Object.entries(row).map(([key, value]) => [String(key || '').trim().toLowerCase(), value])
              );
              const email = String(
                data.email ||
                data['email address'] ||
                data['employee email'] ||
                ''
              ).trim().toLowerCase();
              const firstName = String(
                data['preferred first name'] ||
                data['first name'] ||
                data.firstname ||
                ''
              ).trim();
              const lastName = String(data['last name'] || data.lastname || '').trim();
              const phone = String(data['phone number'] || data.phone || '').trim();
              const homePool = String(
                data['home pool'] ||
                data['home facility'] ||
                data.facility ||
                ''
              ).trim();
              if (!email) return null;
              return normalizeEmployeeRecord({
                email,
                id: email,
                firstName,
                lastName,
                phone,
                homePool
              });
            })
            .filter(Boolean);
          employeesData = [...employeesData, ...newEmps];
          await saveEmployees();
          renderEmployeesTable();
          alert(`Imported ${newEmps.length} employee(s).`);
        } catch (err) {
          console.error('[ChemLog] Import error:', err);
          alert('Failed to import. Use Excel (.xlsx) or CSV format.');
        }
        fileInput.value = '';
      };
      reader.readAsBinaryString(file);
    });
  }
}

function setupDeleteAllEmployees() {
  const deleteAllBtn = document.getElementById('employeeDeleteAllBtn');
  if (!deleteAllBtn) return;
  const fileRow = document.querySelector('.employee-file-row');
  if (fileRow && deleteAllBtn.parentElement !== fileRow) {
    deleteAllBtn.classList.add('employee-delete-inline-btn');
    fileRow.appendChild(deleteAllBtn);
  }

  deleteAllBtn.addEventListener('click', async () => {
    if (!auth.currentUser) {
      alert('You must be logged in to perform this action.');
      return;
    }
    if (!(await showPoolProConfirmation({ title: 'Delete All Employees', message: 'Delete ALL employees? This cannot be undone.', confirmText: 'Delete All' }))) return;

    if (securitySettings.requirePasswordConfirm !== false) {
      const password = await showPoolProPrompt({
        title: 'Confirm Deletion',
        message: 'Enter your password to confirm.',
        confirmText: 'Confirm',
        inputType: 'password',
        autocomplete: 'current-password',
      });
      if (!password) return;

      try {
        const credential = EmailAuthProvider.credential(auth.currentUser.email, password);
        await reauthenticateWithCredential(auth.currentUser, credential);
      } catch (err) {
        alert('Incorrect password. Deletion cancelled.');
        return;
      }
    }

    employeesData = [];
    await saveEmployees({ replaceAll: true });
    renderEmployeesTable();
  });
}

function populateEmployeePoolFilter(market) {
  const poolFilter = document.getElementById('employeePoolFilter');
  if (!poolFilter) return;
  const current = poolFilter.value;
  poolFilter.innerHTML = '<option value="all">Home Pool</option>';
  let pools = market === 'all' ? poolsCache : poolsCache.filter(p => {
    const markets = Array.isArray(p.markets) ? p.markets : (p.market ? [p.market] : []);
    return markets.includes(market);
  });
  pools.sort((a, b) => (a.name || '').localeCompare(b.name || '')).forEach(p => {
    const opt = document.createElement('option');
    opt.value = p.name || p.id;
    opt.textContent = p.name || p.id;
    poolFilter.appendChild(opt);
  });
  if (current && current !== 'all') poolFilter.value = current;
}

function setupEmployeeFilters() {
  const searchInput = document.getElementById('employeeSettingsSearch');
  const marketFilter = document.getElementById('employeeMarketFilter');
  const poolFilter = document.getElementById('employeePoolFilter');
  if (!marketFilter || !poolFilter) return;

  // Populate pool filter options initially with all pools
  populateEmployeePoolFilter('all');

  if (searchInput && searchInput.dataset.bound !== 'true') {
    searchInput.dataset.bound = 'true';
    searchInput.value = employeeSearchTerm;
    searchInput.addEventListener('input', () => {
      employeeSearchTerm = searchInput.value || '';
      employeePage = 1;
      renderEmployeesTable();
    });
  }

  marketFilter.addEventListener('change', () => {
    employeeMarketFilter = marketFilter.value;
    employeePoolFilter = 'all';
    employeePage = 1;
    poolFilter.value = 'all';
    populateEmployeePoolFilter(marketFilter.value);
    renderEmployeesTable();
  });

  poolFilter.addEventListener('change', () => {
    employeePoolFilter = poolFilter.value;
    employeePage = 1;
    renderEmployeesTable();
  });
}

// ============================================================
// ROLES AND PERMISSIONS
// ============================================================

function employeeDisplayName(employee) {
  const normalized = normalizeEmployeeRecord(employee || {});
  const name = [normalized.firstName, normalized.lastName].filter(Boolean).join(' ').trim();
  return name || normalized.email || normalized.username || normalized.id || 'Unnamed employee';
}

function findEmployeeByRoleKey(roleKey) {
  const key = normalizeIdentityKey(roleKey);
  return employeesData.find((employee) => getEmployeeIdentityKeys(employee).includes(key)) || null;
}

const ROLE_MEMBERS_PER_PAGE = 10;
let roleTablePage = 1;
let roleTableSearchTerm = '';
let roleTableMarketFilter = 'all';
let roleTablePoolFilter = 'all';
let roleTableRoleFilter = 'all';
const roleTableExpandedRows = new Set();
// Rows in "Edit Permissions" mode: rowKey -> { roleKey, memberKey, overrides, dirty }
const roleTableEditing = new Map();

function normalizeOverridesForCompare(overrides = {}) {
  return JSON.stringify(Object.keys(overrides).sort().map((key) => [key, !!overrides[key]]));
}

function isRoleEditDirty(entry) {
  return !!entry && normalizeOverridesForCompare(entry.overrides) !== normalizeOverridesForCompare(entry.original);
}

// "Saved" banner pinned to the top of the Settings window
function showSettingsSavedMessage(text = 'Saved') {
  const scroll = document.querySelector('#settingsModal .settings-modal-scroll')
    || document.querySelector('#settingsModal .modal-content');
  if (!scroll) return;
  let toast = document.getElementById('settingsSavedToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'settingsSavedToast';
    toast.className = 'settings-saved-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
  }
  if (toast.parentElement !== scroll) scroll.prepend(toast);
  toast.textContent = `✓ ${text}`;
  toast.classList.add('visible');
  clearTimeout(showSettingsSavedMessage.timer);
  showSettingsSavedMessage.timer = setTimeout(() => toast.classList.remove('visible'), 2600);
}

function getRoleEditValue(entry, permissionKey) {
  return Object.prototype.hasOwnProperty.call(entry.overrides, permissionKey)
    ? entry.overrides[permissionKey]
    : getRoleDefaultPermission(entry.roleKey, permissionKey);
}

async function saveRoleTableEdit(rowKey) {
  const entry = roleTableEditing.get(rowKey);
  if (!entry) return;
  if (isRoleEditDirty(entry)) {
    await prefetchLifeguardAccountsForMember(entry.memberKey);
    getPermissionStorageKeysForMember(entry.memberKey).forEach((identityKey) => {
      if (!identityKey) return;
      if (!rolesPermissionsData.individualPermissions) rolesPermissionsData.individualPermissions = {};
      rolesPermissionsData.individualPermissions[identityKey] = { ...entry.overrides };
      cleanupIndividualPermissionOverrides(identityKey);
    });
    await saveRolesPermissionsAndSyncEmployeeRole(entry.memberKey);
  }
  roleTableEditing.delete(rowKey);
}

// Saves every row still in edit mode. Runs automatically before changing pages, filters or closing Settings.
async function flushRoleTableEdits() {
  const keys = [...roleTableEditing.keys()];
  let savedAny = false;
  for (const rowKey of keys) {
    try {
      if (isRoleEditDirty(roleTableEditing.get(rowKey))) savedAny = true;
      await saveRoleTableEdit(rowKey);
    } catch (err) {
      console.error('[PoolPro] Unable to auto-save permissions:', err);
      alert('Unable to save permission changes. Please try again.');
      return false;
    }
  }
  if (savedAny) showSettingsSavedMessage('Permissions saved');
  return true;
}

// Leaving the site page with unsaved permission changes: ask first.
window.addEventListener('beforeunload', (event) => {
  const hasUnsaved = [...roleTableEditing.values()].some(isRoleEditDirty);
  if (!hasUnsaved) return;
  event.preventDefault();
  event.returnValue = '';
});

function ensureRolesPermissionsSettingsSection() {
  if (document.getElementById('rolesPermissionsSettings')) {
    setupSettingsAccordions();
    setupRolePermissionModalEvents();
    renderRolesPermissionsSettings();
    return;
  }
  const employeeSection = document.getElementById('employeeSettings');
  if (!employeeSection) return;

  const section = document.createElement('section');
  section.className = 'settings-section settings-group roles-permissions-section';
  section.id = 'rolesPermissionsSettings';
  section.innerHTML = `
    <h3>Roles and Permissions</h3>
    <p class="section-subtitle">Assign limited site access to existing employees.</p>
    <div class="roles-add-row">
      <div class="settings-field">
        <label for="roleAssignmentSelect">Role</label>
        <select id="roleAssignmentSelect">
          <option value="lifeguard">Lifeguard</option>
          <option value="attendant">Pool Attendant</option>
          <option value="swimCoach">Swim Coach</option>
          <option value="poolManager">Pool Manager</option>
          <option value="supervisor">Supervisor</option>
        </select>
      </div>
      <div class="settings-field roles-search-field">
        <label for="roleEmployeeSearch">Employee</label>
        <input type="text" id="roleEmployeeSearch" autocomplete="off" placeholder="Type a name, email, or username">
        <div class="roles-search-results" id="roleEmployeeSearchResults"></div>
      </div>
      <button type="button" class="submit-btn roles-assign-btn" id="roleAssignBtn">Assign</button>
    </div>
    <div class="training-filter-bar employee-filter-bar roles-filter-bar" id="roleFilterBar">
      <span class="filter-by-label">Filter By:</span>
      <div class="settings-field employee-search-field">
        <input type="text" id="roleTableSearch" class="employee-search-input" autocomplete="off" placeholder="Search employees" aria-label="Search employees with roles">
      </div>
      <select id="roleMarketFilter" class="training-filter-select" aria-label="Filter by market">
        <option value="all">Market</option>
        <option value="Charleston">Charleston</option>
        <option value="Charlotte">Charlotte</option>
        <option value="Columbia">Columbia</option>
        <option value="Greenville">Greenville</option>
      </select>
      <select id="rolePoolFilter" class="training-filter-select" aria-label="Filter by home pool">
        <option value="all">Home Pool</option>
      </select>
      <select id="roleRoleFilter" class="training-filter-select" aria-label="Filter by role">
        <option value="all">Role</option>
        ${ROLE_DEFINITIONS.map(({ key, label }) => `<option value="${key}">${escapeHtml(label)}</option>`).join('')}
      </select>
    </div>
    <div id="roleMembersTableSection" class="roles-members-table-section">
      <table class="employee-table roles-members-table">
        <thead><tr><th>Name</th><th>Permissions</th></tr></thead>
        <tbody id="roleMembersBody"></tbody>
      </table>
    </div>
    <div class="permissions-table-wrap">
      <h4>Permissions</h4>
      <div class="table-scroll-wrap">
        <table class="employee-table roles-permissions-table">
          <thead><tr><th>Role</th>${PERMISSION_DEFINITIONS.map(({ label }) => `<th>${escapeHtml(label)}</th>`).join('')}</tr></thead>
          <tbody id="rolePermissionsBody"></tbody>
        </table>
      </div>
    </div>
    <div class="roles-permission-modal hidden" id="rolePermissionModal" aria-hidden="true">
      <div class="roles-permission-modal-card" role="dialog" aria-modal="true" aria-labelledby="rolePermissionModalTitle">
        <div class="roles-permission-modal-header">
          <div>
            <h4 id="rolePermissionModalTitle">Permissions</h4>
            <p class="section-subtitle" id="rolePermissionModalSubtitle"></p>
          </div>
          <div class="roles-permission-modal-actions">
            <button type="button" class="submit-btn roles-permission-modal-save" id="rolePermissionModalSave">Save</button>
            <button type="button" class="roles-permission-modal-close" id="rolePermissionModalClose" aria-label="Close permissions">&times;</button>
          </div>
        </div>
        <div class="roles-permission-modal-checks" id="rolePermissionModalChecks"></div>
        <p class="roles-permission-modal-message" id="rolePermissionModalMessage"></p>
        <div class="roles-permission-modal-footer">
          <button type="button" class="submit-btn danger-button roles-remove-btn" id="rolePermissionModalRemove">Remove from Role</button>
        </div>
      </div>
    </div>
  `;
  employeeSection.insertAdjacentElement('afterend', section);
  const permissionModal = section.querySelector('#rolePermissionModal');
  const settingsModal = document.getElementById('settingsModal');
  if (permissionModal && settingsModal) settingsModal.appendChild(permissionModal);
  setupRolesPermissionsSearch();
  setupRoleTableFilters();
  setupRolePermissionModalEvents();
  renderRolesPermissionsSettings();
  setupSettingsAccordions();
}

function setupRolesPermissionsSearch() {
  const input = document.getElementById('roleEmployeeSearch');
  const results = document.getElementById('roleEmployeeSearchResults');
  const roleSelect = document.getElementById('roleAssignmentSelect');
  if (!input || !results || !roleSelect || input.dataset.bound === 'true') return;
  input.dataset.bound = 'true';

  // Picking a search result selects the employee; the Assign button gives them the chosen role.
  let selectedKey = '';
  const findMatches = (term) => employeesData
    .filter((employee) => {
      const normalized = normalizeEmployeeRecord(employee);
      const haystack = [
        employeeDisplayName(normalized),
        normalized.email,
        normalized.username,
        normalized.id,
        normalized.homePool,
      ].join(' ').toLowerCase();
      return haystack.includes(term);
    });

  const renderResults = () => {
    selectedKey = '';
    const term = normalizeIdentityKey(input.value);
    results.innerHTML = '';
    if (!term) {
      results.classList.remove('visible');
      return;
    }
    const matches = employeesData
      .filter((employee) => {
        const normalized = normalizeEmployeeRecord(employee);
        const haystack = [
          employeeDisplayName(normalized),
          normalized.email,
          normalized.username,
          normalized.id,
          normalized.homePool,
        ].join(' ').toLowerCase();
        return haystack.includes(term);
      })
      .slice(0, 8);
    matches.forEach((employee) => {
      const normalized = normalizeEmployeeRecord(employee);
      const key = getEmployeeRoleKey(normalized);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'roles-search-option';
      button.textContent = `${employeeDisplayName(normalized)}${normalized.email ? ` - ${normalized.email}` : ''}`;
      button.addEventListener('click', () => {
        input.value = button.textContent;
        selectedKey = key;
        results.innerHTML = '';
        results.classList.remove('visible');
        document.getElementById('roleAssignBtn')?.focus();
      });
      results.appendChild(button);
    });
    results.classList.toggle('visible', matches.length > 0);
  };

  input.addEventListener('input', renderResults);
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.roles-search-field')) results.classList.remove('visible');
  });

  const assignBtn = document.getElementById('roleAssignBtn');
  if (assignBtn && assignBtn.dataset.bound !== 'true') {
    assignBtn.dataset.bound = 'true';
    assignBtn.addEventListener('click', async () => {
      let key = selectedKey;
      if (!key) {
        // Typed without picking: assign only when the text matches exactly one employee
        const term = normalizeIdentityKey(input.value);
        const matches = term ? findMatches(term) : [];
        if (matches.length === 1) key = getEmployeeRoleKey(normalizeEmployeeRecord(matches[0]));
      }
      if (!key) {
        input.focus();
        if (input.value.trim()) renderResults();
        input.placeholder = 'Pick an employee from the list first';
        return;
      }
      assignBtn.disabled = true;
      try {
        assignEmployeeToRole(key, roleSelect.value || 'lifeguard');
        await saveRolesPermissionsAndSyncEmployeeRole(key);
        renderRolesPermissionsSettings();
        input.value = '';
        input.placeholder = 'Type a name, email, or username';
        selectedKey = '';
      } finally {
        assignBtn.disabled = false;
      }
    });
  }
}

function assignEmployeeToRole(memberKey, roleKey) {
  const normalizedMemberKey = normalizeIdentityKey(memberKey);
  const normalizedRoleKey = normalizeRoleKey(roleKey);
  if (!normalizedMemberKey || !normalizedRoleKey) return;
  if (!rolesPermissionsData.roles[normalizedRoleKey]) rolesPermissionsData.roles[normalizedRoleKey] = [];
  if (!rolesPermissionsData.roles[normalizedRoleKey].includes(normalizedMemberKey)) {
    rolesPermissionsData.roles[normalizedRoleKey].push(normalizedMemberKey);
  }
}

function removeEmployeeFromRole(memberKey, roleKey) {
  const normalizedMemberKey = normalizeIdentityKey(memberKey);
  const normalizedRoleKey = normalizeRoleKey(roleKey);
  if (!normalizedMemberKey || !normalizedRoleKey || !rolesPermissionsData.roles[normalizedRoleKey]) return;
  rolesPermissionsData.roles[normalizedRoleKey] = rolesPermissionsData.roles[normalizedRoleKey]
    .filter((existingKey) => normalizeIdentityKey(existingKey) !== normalizedMemberKey);
}

function syncEmployeeRoleFieldsForMember(memberKey) {
  const normalizedMemberKey = normalizeIdentityKey(memberKey);
  if (!normalizedMemberKey) return false;
  let changed = false;
  employeesData = employeesData.map((employee) => {
    const normalized = normalizeEmployeeRecord(employee);
    if (!getEmployeeIdentityKeys(normalized).includes(normalizedMemberKey)) return normalized;
    const nextRoles = getPermissionRoleKeysForEmployee(normalized);
    const next = normalizeEmployeeRecord({
      ...normalized,
      role: nextRoles[0] || '',
      roles: nextRoles,
    });
    const existingRoles = normalizeEmployeeRoleKeys(normalized).join('|');
    const syncedRoles = nextRoles.join('|');
    if (normalized.role !== next.role || existingRoles !== syncedRoles) changed = true;
    return next;
  });
  return changed;
}

async function syncLifeguardAccountRoleFieldsForMember(memberKey) {
  const normalizedMemberKey = normalizeIdentityKey(memberKey);
  await prefetchLifeguardAccountsForMember(normalizedMemberKey);
  if (!normalizedMemberKey || !Array.isArray(lifeguardAccountsData) || !lifeguardAccountsData.length) return false;
  let changed = false;
  const writes = [];

  lifeguardAccountsData = lifeguardAccountsData.map((account) => {
    const normalized = normalizeLifeguardAccountRecord(account, account.username || '');
    const matches = getLifeguardAccountIdentityKeys(normalized).includes(normalizedMemberKey);
    if (!matches) return normalized;

    const nextRoles = getPermissionRoleKeysForEmployee(normalized);
    const existingRoles = normalizeEmployeeRoleKeys(normalized).join('|');
    const syncedRoles = nextRoles.join('|');
    if (normalized.role !== (nextRoles[0] || '') || existingRoles !== syncedRoles) {
      changed = true;
      if (normalized.username) {
        writes.push(setDoc(doc(db, 'lifeguardAccounts', normalized.username), {
          role: nextRoles[0] || '',
          roles: nextRoles,
        }, { merge: true }));
      }
    }

    return normalizeLifeguardAccountRecord({
      ...normalized,
      role: nextRoles[0] || '',
      roles: nextRoles,
    }, normalized.username);
  });

  if (writes.length) await Promise.all(writes);
  return changed;
}

async function saveRolesPermissionsAndSyncEmployeeRole(memberKey) {
  await saveRolesPermissions();
  const employeeChanged = syncEmployeeRoleFieldsForMember(memberKey);
  const accountChanged = await syncLifeguardAccountRoleFieldsForMember(memberKey);
  if (employeeChanged) {
    await saveEmployees();
  }
  if (accountChanged) renderRolesPermissionsSettings();
  renderEmployeesTable();
  renderUnverifiedAccountsTable();
}

function getRoleDefaultPermission(roleKey, permissionKey) {
  return !!rolesPermissionsData.permissions?.[roleKey]?.[permissionKey];
}

function getIndividualPermissionOverride(memberKey, permissionKey) {
  const individual = rolesPermissionsData.individualPermissions?.[memberKey] || {};
  if (!Object.prototype.hasOwnProperty.call(individual, permissionKey)) return undefined;
  return !!individual[permissionKey];
}

async function prefetchLifeguardAccountsForMember(memberKey) {
  const normalizedMemberKey = normalizeIdentityKey(memberKey);
  if (!normalizedMemberKey) return;
  const employee = findEmployeeByRoleKey(normalizedMemberKey);
  const keys = [normalizedMemberKey, ...(employee ? getEmployeeAccountLookupKeys(employee) : [])];
  try {
    await fetchLifeguardAccountsForKeys(keys);
  } catch (err) {
    console.warn('[PoolPro] Unable to look up accounts for role member:', err);
  }
}

function getPermissionStorageKeysForMember(memberKey) {
  const normalizedMemberKey = normalizeIdentityKey(memberKey);
  const keys = new Set([normalizedMemberKey]);
  const employee = findEmployeeByRoleKey(normalizedMemberKey);
  if (employee) getEmployeeIdentityKeys(employee).forEach((key) => keys.add(normalizeIdentityKey(key)));
  const account = lifeguardAccountsData.find((item) =>
    getLifeguardAccountIdentityKeys(normalizeLifeguardAccountRecord(item, item.username || '')).includes(normalizedMemberKey)
  );
  if (account) {
    getLifeguardAccountIdentityKeys(normalizeLifeguardAccountRecord(account, account.username || ''))
      .forEach((key) => keys.add(normalizeIdentityKey(key)));
  }
  return [...keys].filter(Boolean);
}

function getMergedIndividualPermissionOverride(memberKey, permissionKey) {
  const values = getPermissionStorageKeysForMember(memberKey)
    .map((key) => getIndividualPermissionOverride(key, permissionKey))
    .filter((value) => value !== undefined);
  if (values.includes(false)) return false;
  if (values.includes(true)) return true;
  return undefined;
}

function getMemberPermissionValue(roleKey, memberKey, permissionKey) {
  const override = getMergedIndividualPermissionOverride(memberKey, permissionKey);
  return override === undefined ? getRoleDefaultPermission(roleKey, permissionKey) : override;
}

function cleanupIndividualPermissionOverrides(memberKey) {
  const individual = rolesPermissionsData.individualPermissions?.[memberKey];
  if (!individual) return;
  PERMISSION_DEFINITIONS.forEach(({ key }) => {
    if (individual[key] === undefined) delete individual[key];
  });
  if (!Object.keys(individual).length) {
    delete rolesPermissionsData.individualPermissions[memberKey];
  }
}

function setupRolePermissionModalEvents() {
  const modal = document.getElementById('rolePermissionModal');
  if (!modal || modal.dataset.bound === 'true') return;
  modal.dataset.bound = 'true';
  const close = () => {
    modal.classList.remove('visible');
    modal.setAttribute('aria-hidden', 'true');
    window.setTimeout(() => {
      if (!modal.classList.contains('visible')) {
        modal.classList.add('hidden');
      }
    }, 320);
  };
  modal.addEventListener('click', (event) => {
    if (event.target === modal) close();
  });
  document.getElementById('rolePermissionModalClose')?.addEventListener('click', close);
}

function openRolePermissionModal(roleKey, memberKey) {
  const modal = document.getElementById('rolePermissionModal');
  const title = document.getElementById('rolePermissionModalTitle');
  const subtitle = document.getElementById('rolePermissionModalSubtitle');
  const checks = document.getElementById('rolePermissionModalChecks');
  const message = document.getElementById('rolePermissionModalMessage');
  const saveButton = document.getElementById('rolePermissionModalSave');
  if (!modal || !title || !subtitle || !checks) return;

  const employee = findEmployeeByRoleKey(memberKey);
  const roleLabel = ROLE_DEFINITIONS.find((role) => role.key === roleKey)?.label || 'Role';
  const displayName = employee ? employeeDisplayName(employee) : memberKey;
  title.textContent = `${displayName} Permissions`;
  subtitle.textContent = `Checked boxes inherit the ${roleLabel} defaults unless you change them here. Unchecking a default permission removes it for this person only.`;
  if (message) message.textContent = '';
  checks.innerHTML = '';
  const storageKeys = getPermissionStorageKeysForMember(memberKey);
  const draftOverrides = {};
  PERMISSION_DEFINITIONS.forEach(({ key }) => {
    const override = getMergedIndividualPermissionOverride(memberKey, key);
    if (override !== undefined) draftOverrides[key] = override;
  });

  PERMISSION_DEFINITIONS.forEach(({ key, label }) => {
    const roleDefault = getRoleDefaultPermission(roleKey, key);
    const override = Object.prototype.hasOwnProperty.call(draftOverrides, key) ? draftOverrides[key] : undefined;
    const row = document.createElement('label');
    row.className = 'roles-modal-check';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'market-filter-checkbox';
    checkbox.checked = override === undefined ? roleDefault : override;
    if (isPermissionLockedForRole(roleKey, key)) {
      checkbox.checked = false;
      checkbox.disabled = true;
      row.title = 'Supervisors only';
    }
    checkbox.addEventListener('change', () => {
      if (checkbox.checked === roleDefault) {
        delete draftOverrides[key];
      } else {
        draftOverrides[key] = checkbox.checked;
      }
      if (message) message.textContent = 'Unsaved changes.';
    });

    const text = document.createElement('span');
    text.textContent = label;
    const inherited = document.createElement('small');
    inherited.textContent = roleDefault ? 'Role default: on' : 'Role default: off';
    row.appendChild(checkbox);
    row.appendChild(text);
    row.appendChild(inherited);
    checks.appendChild(row);
  });

  if (saveButton) {
    saveButton.disabled = false;
    saveButton.textContent = 'Save';
    saveButton.onclick = async () => {
      saveButton.disabled = true;
      saveButton.textContent = 'Saving...';
      try {
        await prefetchLifeguardAccountsForMember(memberKey);
        [...new Set([...storageKeys, ...getPermissionStorageKeysForMember(memberKey)])].forEach((identityKey) => {
          if (!identityKey) return;
          rolesPermissionsData.individualPermissions[identityKey] = { ...draftOverrides };
          cleanupIndividualPermissionOverrides(identityKey);
        });
        await saveRolesPermissionsAndSyncEmployeeRole(memberKey);
        if (message) message.textContent = 'Saved.';
      } catch (err) {
        console.error('[PoolPro] Unable to save individual permissions:', err);
        if (message) message.textContent = 'Unable to save. Try again.';
      } finally {
        saveButton.disabled = false;
        saveButton.textContent = 'Save';
      }
    };
  }

  const removeButton = document.getElementById('rolePermissionModalRemove');
  if (removeButton) {
    removeButton.textContent = `Remove from ${roleLabel} Role`;
    removeButton.disabled = false;
    removeButton.onclick = async () => {
      const confirmed = await showPoolProConfirmation({
        title: 'Remove from Role',
        message: `Remove ${displayName} from the ${roleLabel} role?`,
        confirmText: 'Remove',
      });
      if (!confirmed) return;
      removeButton.disabled = true;
      try {
        removeEmployeeFromRole(memberKey, roleKey);
        await saveRolesPermissionsAndSyncEmployeeRole(memberKey);
        document.getElementById('rolePermissionModalClose')?.click();
        renderRolesPermissionsSettings();
      } catch (err) {
        console.error('[PoolPro] Unable to remove role:', err);
        if (message) message.textContent = 'Unable to remove. Try again.';
        removeButton.disabled = false;
      }
    };
  }

  modal.classList.remove('hidden');
  modal.setAttribute('aria-hidden', 'false');
  requestAnimationFrame(() => modal.classList.add('visible'));
}

// One row per person per role. Collects people assigned in Roles & Permissions plus
// employees whose own record names a role.
function getRoleMemberRows() {
  const rows = [];
  ROLE_DEFINITIONS.forEach(({ key: roleKey, label: roleLabel }) => {
    const baseMembers = employeesData
      .filter((employee) => {
        const normalized = normalizeEmployeeRecord(employee);
        if (getPermissionRoleKeysForEmployee(normalized).length) return false;
        return normalizeEmployeeRoleKeys(normalized).includes(roleKey);
      })
      .map((employee) => getEmployeeRoleKey(employee))
      .filter(Boolean);
    const members = [...new Set(baseMembers.concat(rolesPermissionsData.roles[roleKey] || []))];
    members.forEach((memberKey) => {
      const employee = findEmployeeByRoleKey(memberKey);
      const normalized = normalizeEmployeeRecord(employee || { email: memberKey });
      if (!isVisibleToCurrentViewer(memberKey) || !isVisibleToCurrentViewer(normalized)) return;
      rows.push({
        roleKey,
        roleLabel,
        memberKey,
        displayName: employee ? employeeDisplayName(employee) : memberKey,
        firstName: normalized.firstName || '',
        lastName: normalized.lastName || '',
        email: normalized.email || memberKey,
        username: normalized.username || '',
        homePool: normalized.homePool || '',
      });
    });
  });
  return rows;
}

function getPoolNamesForMarket(market) {
  return poolsCache
    .filter((pool) => {
      const markets = Array.isArray(pool.markets) ? pool.markets : (pool.market ? [pool.market] : []);
      return markets.includes(market);
    })
    .map((pool) => pool.name || pool.id);
}

function populateRolePoolFilter() {
  const poolFilter = document.getElementById('rolePoolFilter');
  if (!poolFilter) return;
  const pools = roleTableMarketFilter === 'all'
    ? poolsCache.map((pool) => pool.name || pool.id)
    : getPoolNamesForMarket(roleTableMarketFilter);
  const names = [...new Set(pools.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  poolFilter.innerHTML = '<option value="all">Home Pool</option>';
  names.forEach((name) => {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = name;
    poolFilter.appendChild(option);
  });
  if (roleTablePoolFilter !== 'all' && !names.includes(roleTablePoolFilter)) roleTablePoolFilter = 'all';
  poolFilter.value = roleTablePoolFilter;
}

function setupRoleTableFilters() {
  const searchInput = document.getElementById('roleTableSearch');
  const marketFilter = document.getElementById('roleMarketFilter');
  const poolFilter = document.getElementById('rolePoolFilter');
  const roleFilter = document.getElementById('roleRoleFilter');
  if (!searchInput || searchInput.dataset.bound === 'true') return;
  searchInput.dataset.bound = 'true';

  searchInput.addEventListener('input', async () => {
    await flushRoleTableEdits();
    roleTableSearchTerm = searchInput.value || '';
    roleTablePage = 1;
    renderRoleMembersTable();
  });
  marketFilter?.addEventListener('change', async () => {
    await flushRoleTableEdits();
    roleTableMarketFilter = marketFilter.value || 'all';
    roleTablePoolFilter = 'all';
    roleTablePage = 1;
    renderRoleMembersTable();
  });
  poolFilter?.addEventListener('change', async () => {
    await flushRoleTableEdits();
    roleTablePoolFilter = poolFilter.value || 'all';
    roleTablePage = 1;
    renderRoleMembersTable();
  });
  roleFilter?.addEventListener('change', async () => {
    await flushRoleTableEdits();
    roleTableRoleFilter = roleFilter.value || 'all';
    roleTablePage = 1;
    renderRoleMembersTable();
  });
}

function renderRoleMembersTable() {
  const tbody = document.getElementById('roleMembersBody');
  if (!tbody) return;
  populateRolePoolFilter();
  tbody.innerHTML = '';

  let rows = getRoleMemberRows();
  if (roleTableRoleFilter !== 'all') rows = rows.filter((row) => row.roleKey === roleTableRoleFilter);
  if (roleTablePoolFilter !== 'all') {
    rows = rows.filter((row) => row.homePool === roleTablePoolFilter);
  } else if (roleTableMarketFilter !== 'all') {
    const marketPools = getPoolNamesForMarket(roleTableMarketFilter);
    rows = rows.filter((row) => marketPools.includes(row.homePool));
  }
  const term = roleTableSearchTerm.trim().toLowerCase();
  if (term) {
    rows = rows.filter((row) => [row.displayName, row.email, row.username, row.homePool, row.roleLabel]
      .join(' ').toLowerCase().includes(term));
  }
  rows.sort((a, b) => {
    const aLast = (a.lastName || a.displayName).toLowerCase();
    const bLast = (b.lastName || b.displayName).toLowerCase();
    if (aLast !== bLast) return aLast.localeCompare(bLast);
    const aFirst = a.firstName.toLowerCase();
    const bFirst = b.firstName.toLowerCase();
    if (aFirst !== bFirst) return aFirst.localeCompare(bFirst);
    return ROLE_DEFINITIONS.findIndex((r) => r.key === a.roleKey) - ROLE_DEFINITIONS.findIndex((r) => r.key === b.roleKey);
  });

  const totalPages = Math.max(1, Math.ceil(rows.length / ROLE_MEMBERS_PER_PAGE));
  if (roleTablePage > totalPages) roleTablePage = totalPages;
  if (roleTablePage < 1) roleTablePage = 1;
  const pageStart = (roleTablePage - 1) * ROLE_MEMBERS_PER_PAGE;
  const pageRows = rows.slice(pageStart, pageStart + ROLE_MEMBERS_PER_PAGE);

  if (!pageRows.length) {
    tbody.innerHTML = `<tr><td colspan="2">${rows.length || term || roleTableRoleFilter !== 'all' || roleTableMarketFilter !== 'all' || roleTablePoolFilter !== 'all' ? 'No employees match the current filters.' : 'No users assigned.'}</td></tr>`;
  }

  pageRows.forEach((row) => {
    const rowKey = `${row.roleKey}|${row.memberKey}`;
    const editEntry = roleTableEditing.get(rowKey);
    const editing = !!editEntry;
    const expanded = editing || roleTableExpandedRows.has(rowKey);
    const tr = document.createElement('tr');
    if (editing) tr.classList.add('roles-row-editing');
    tr.innerHTML = `
      <td class="roles-member-name-cell">
        <div class="roles-member-name">${escapeHtml(row.displayName)}</div>
        <div class="roles-member-role">${escapeHtml(row.roleLabel)}</div>
      </td>
      <td class="roles-row-permissions"></td>
    `;
    const cell = tr.querySelector('.roles-row-permissions');

    const controls = document.createElement('div');
    controls.className = 'roles-permissions-controls';
    const editButton = document.createElement('button');
    editButton.type = 'button';
    editButton.className = `submit-btn roles-permissions-btn${editing ? ' editing' : ''}`;
    editButton.textContent = editing ? 'Save Permissions' : 'Edit Permissions';
    editButton.addEventListener('click', async () => {
      if (!roleTableEditing.has(rowKey)) {
        const overrides = {};
        PERMISSION_DEFINITIONS.forEach(({ key }) => {
          const override = getMergedIndividualPermissionOverride(row.memberKey, key);
          if (override !== undefined) overrides[key] = override;
        });
        roleTableEditing.set(rowKey, { roleKey: row.roleKey, memberKey: row.memberKey, overrides, original: { ...overrides } });
        renderRoleMembersTable();
        return;
      }
      const entry = roleTableEditing.get(rowKey);
      if (!isRoleEditDirty(entry)) {
        // Nothing to save: the greyed-out button just ends editing.
        roleTableEditing.delete(rowKey);
        renderRoleMembersTable();
        return;
      }
      editButton.disabled = true;
      editButton.textContent = 'Saving...';
      try {
        await saveRoleTableEdit(rowKey);
        showSettingsSavedMessage('Permissions saved');
      } catch (err) {
        console.error('[PoolPro] Unable to save individual permissions:', err);
        alert('Unable to save permission changes. Please try again.');
      }
      renderRoleMembersTable();
    });

    // Save button with "Reset to Role Default" underneath it while editing
    let resetButton = null;
    if (editing) {
      const actionStack = document.createElement('div');
      actionStack.className = 'roles-edit-actions';
      actionStack.appendChild(editButton);
      resetButton = document.createElement('button');
      resetButton.type = 'button';
      resetButton.className = 'submit-btn roles-reset-btn';
      resetButton.textContent = 'Reset to Role Default';
      resetButton.title = `Use the ${row.roleLabel} role's default permissions for this person`;
      actionStack.appendChild(resetButton);
      controls.appendChild(actionStack);
    } else {
      controls.appendChild(editButton);
    }

    const pillPainters = [];
    const refreshEditButtons = () => {
      if (!editing) return;
      const dirty = isRoleEditDirty(editEntry);
      editButton.classList.toggle('roles-save-idle', !dirty);
      editButton.setAttribute('aria-disabled', dirty ? 'false' : 'true');
      editButton.title = dirty ? 'Save permission changes' : 'No changes to save (click to stop editing)';
      if (resetButton) {
        const atDefaults = Object.keys(editEntry.overrides).length === 0;
        resetButton.disabled = atDefaults;
        resetButton.title = atDefaults
          ? `Already using the ${row.roleLabel} role defaults`
          : `Use the ${row.roleLabel} role's default permissions for this person`;
      }
    };
    if (resetButton) {
      resetButton.addEventListener('click', () => {
        editEntry.overrides = {};
        pillPainters.forEach((repaint) => repaint());
        refreshEditButtons();
      });
    }

    const expandButton = document.createElement('button');
    expandButton.type = 'button';
    expandButton.className = `roles-permissions-expand${expanded ? ' expanded' : ''}`;
    expandButton.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    expandButton.setAttribute('aria-label', expanded ? 'Show fewer permissions' : 'Show all permissions');
    expandButton.title = expanded ? 'Show fewer permissions' : 'Show all permissions';
    expandButton.innerHTML = '<span aria-hidden="true">▾</span>';
    if (editing) expandButton.hidden = true; // all permissions show while editing
    controls.appendChild(expandButton);

    if (editing) {
      const hint = document.createElement('span');
      hint.className = 'roles-edit-hint';
      hint.textContent = 'Click a permission to turn it on or off.';
      controls.appendChild(hint);

      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.className = 'submit-btn danger-button roles-remove-btn';
      removeButton.textContent = `Remove from ${row.roleLabel} Role`;
      removeButton.addEventListener('click', async () => {
        const confirmed = await showPoolProConfirmation({
          title: 'Remove from Role',
          message: `Remove ${row.displayName} from the ${row.roleLabel} role?`,
          confirmText: 'Remove',
        });
        if (!confirmed) return;
        removeButton.disabled = true;
        try {
          roleTableEditing.delete(rowKey);
          removeEmployeeFromRole(row.memberKey, row.roleKey);
          await saveRolesPermissionsAndSyncEmployeeRole(row.memberKey);
        } catch (err) {
          console.error('[PoolPro] Unable to remove role:', err);
          alert('Unable to remove this role. Please try again.');
        }
        renderRolesPermissionsSettings();
      });
      controls.appendChild(removeButton);
    }
    cell.appendChild(controls);

    const summary = document.createElement('div');
    summary.className = `roles-permission-summary${expanded ? '' : ' roles-permission-summary--collapsed'}`;
    PERMISSION_DEFINITIONS.forEach(({ key, label }) => {
      const value = editing ? getRoleEditValue(editEntry, key) : getMemberPermissionValue(row.roleKey, row.memberKey, key);
      const status = document.createElement(editing ? 'button' : 'span');
      const paint = (on) => {
        status.className = `roles-permission-pill ${on ? 'enabled' : 'disabled'}${editing ? ' editable' : ''}`;
        status.textContent = `${label}: ${on ? 'On' : 'Off'}`;
        if (editing) status.setAttribute('aria-pressed', on ? 'true' : 'false');
      };
      const locked = isPermissionLockedForRole(row.roleKey, key);
      paint(value && !locked);
      if (locked) status.title = 'Supervisors only';
      if (editing && !locked) {
        status.type = 'button';
        pillPainters.push(() => paint(getRoleEditValue(editEntry, key)));
        status.addEventListener('click', () => {
          const next = !getRoleEditValue(editEntry, key);
          if (next === getRoleDefaultPermission(row.roleKey, key)) delete editEntry.overrides[key];
          else editEntry.overrides[key] = next;
          paint(next);
          refreshEditButtons();
        });
      }
      summary.appendChild(status);
    });
    cell.appendChild(summary);
    refreshEditButtons();

    expandButton.addEventListener('click', () => {
      const nowExpanded = !roleTableExpandedRows.has(rowKey);
      if (nowExpanded) roleTableExpandedRows.add(rowKey);
      else roleTableExpandedRows.delete(rowKey);
      summary.classList.toggle('roles-permission-summary--collapsed', !nowExpanded);
      expandButton.classList.toggle('expanded', nowExpanded);
      expandButton.setAttribute('aria-expanded', nowExpanded ? 'true' : 'false');
      expandButton.setAttribute('aria-label', nowExpanded ? 'Show fewer permissions' : 'Show all permissions');
      expandButton.title = nowExpanded ? 'Show fewer permissions' : 'Show all permissions';
    });

    tbody.appendChild(tr);
  });

  renderRoleMembersPagination(totalPages);
}

// Page selector centered below the table: back arrow, page dropdown, forward arrow.
function renderRoleMembersPagination(totalPages) {
  document.getElementById('roleMembersPagination')?.remove();
  const tableSection = document.getElementById('roleMembersTableSection');
  if (!tableSection) return;

  const container = document.createElement('div');
  container.id = 'roleMembersPagination';
  container.className = 'emp-pagination-row roles-pagination-row';

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'emp-pagination-arrow';
  backBtn.textContent = '←';
  backBtn.setAttribute('aria-label', 'Previous page');
  if (roleTablePage > 1) {
    backBtn.addEventListener('click', async () => { await flushRoleTableEdits(); roleTablePage -= 1; renderRoleMembersTable(); });
  } else {
    backBtn.style.visibility = 'hidden';
    backBtn.disabled = true;
  }

  const select = document.createElement('select');
  select.className = 'training-filter-select emp-pagination-select';
  select.setAttribute('aria-label', 'Page');
  for (let page = 1; page <= totalPages; page++) {
    const option = document.createElement('option');
    option.value = String(page);
    option.textContent = `Page ${page}`;
    if (page === roleTablePage) option.selected = true;
    select.appendChild(option);
  }
  select.addEventListener('change', async () => {
    const nextPage = Number(select.value) || 1;
    await flushRoleTableEdits();
    roleTablePage = nextPage;
    renderRoleMembersTable();
  });

  const fwdBtn = document.createElement('button');
  fwdBtn.type = 'button';
  fwdBtn.className = 'emp-pagination-arrow';
  fwdBtn.textContent = '→';
  fwdBtn.setAttribute('aria-label', 'Next page');
  if (roleTablePage < totalPages) {
    fwdBtn.addEventListener('click', async () => { await flushRoleTableEdits(); roleTablePage += 1; renderRoleMembersTable(); });
  } else {
    fwdBtn.style.visibility = 'hidden';
    fwdBtn.disabled = true;
  }

  container.append(backBtn, select, fwdBtn);
  tableSection.insertAdjacentElement('afterend', container);
}

function renderRolePermissionsTable() {
  const tbody = document.getElementById('rolePermissionsBody');
  if (!tbody) return;
  tbody.innerHTML = '';
  ROLE_DEFINITIONS.forEach(({ key: roleKey, label }) => {
    const tr = document.createElement('tr');
    const roleTd = document.createElement('td');
    roleTd.textContent = label;
    tr.appendChild(roleTd);
    PERMISSION_DEFINITIONS.forEach(({ key: permissionKey }) => {
      const td = document.createElement('td');
      td.style.textAlign = 'center';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'market-filter-checkbox';
      checkbox.checked = !!rolesPermissionsData.permissions[roleKey]?.[permissionKey];
      if (isPermissionLockedForRole(roleKey, permissionKey)) {
        checkbox.checked = false;
        checkbox.disabled = true;
        checkbox.title = 'Supervisors only';
      }
      checkbox.addEventListener('change', async () => {
        if (!rolesPermissionsData.permissions[roleKey]) rolesPermissionsData.permissions[roleKey] = {};
        rolesPermissionsData.permissions[roleKey][permissionKey] = checkbox.checked;
        await saveRolesPermissions();
      });
      td.appendChild(checkbox);
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
}

function renderRolesPermissionsSettings() {
  updateAccountRoleLine();
  const section = document.getElementById('rolesPermissionsSettings');
  if (!section) return;
  const canManageRoles = isSupervisor() || isDeveloperUser();
  section.style.display = canManageRoles ? '' : 'none';
  if (!canManageRoles) return;
  setupRoleTableFilters();
  renderRoleMembersTable();
  renderRolePermissionsTable();
  wrapResponsiveTables(section);
  section.querySelectorAll('.table-scroll-wrap').forEach(updateTableScrollShadow);
}

// ============================================================
// RESOURCES
// ============================================================

let resourcesData = [];
let resourceEditingId = '';
let resourceTableEditable = false;
let pendingResourceFile = null;
let resourceSourceType = 'file';
let resourcePageMarketFilter = 'all';
let resourcePagePoolFilter = 'all';
let resourcesDocumentsLoading = true;
let resourcesDocumentsLoadError = '';
let resourcesDocumentsLoadPromise = null;
const resourceDataUrlMap = new Map();
const dutyPhotoDataUrlMap = new Map();
const chemControllerPhotoDataUrlMap = new Map();
const chemLogPhotoDataUrlMap = new Map();
const desInspectionPhotoDataUrlMap = new Map();
const RESOURCE_FILTER_ALL_VALUE = 'all';
const RESOURCE_ALL_FACILITIES_VALUE = 'All';
const RESOURCE_TYPE_FILE = 'file';
const RESOURCE_TYPE_LINK = 'link';
const RESOURCE_TYPE_ESIGN_PDF = 'esign-pdf';
const FIRESTORE_RESOURCE_STORAGE = 'firestoreChunks';
const FIRESTORE_DUTY_PHOTO_STORAGE = 'firestoreDutyPhoto';
const FIRESTORE_DES_PRE_INSPECTION_PHOTO_STORAGE = 'firestoreDesPreInspectionPhoto';
const EMPTY_INLINE_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=';
const RESOURCE_FIRESTORE_CHUNK_SIZE = 650000;
const RESOURCE_FIRESTORE_MAX_FILE_SIZE = 20 * 1024 * 1024;
const RESOURCE_STORAGE_UPLOAD_TIMEOUT_MS = 12000;
const RESOURCE_STORAGE_URL_TIMEOUT_MS = 10000;
const RESOURCE_STORAGE_BLOCKED_SESSION_KEY = 'poolproResourceStorageBlocked';
const RESOURCE_USE_FIRESTORE_UPLOADS = true;
const RESOURCE_DOCUMENTS_CACHE_KEY = 'poolproResourcesDocumentsCache';
const RESOURCE_DOCUMENTS_LOAD_TIMEOUT_MS = 12000;
const PDFJS_VERSION = '3.11.174';
const PDFJS_SCRIPT_URL = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDFJS_VERSION}/pdf.min.js`;
const PDFJS_WORKER_URL = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDFJS_VERSION}/pdf.worker.min.js`;
let resourcePdfJsPromise = null;
let resourceESignRenderToken = 0;
let resourcePdfFullscreenRenderToken = 0;
let currentResourceESignObjectUrl = '';
let currentResourceESignPdfBlob = null;

function getResourceStorage() {
  return getStorage(getApp());
}

// Supervisor-only check for the Resources editor. Requires a fresh supervisor session, a signed-in
// Firebase account, and supervisor membership in settings/rolesPermissions (or the site developer).
// Firestore rules enforce the same check on the server, so this only decides what the page shows.
function canManageResources() {
  if (!isSupervisor() || !rolesPermissionsLoaded) return false;
  const email = normalizeIdentityKey(auth.currentUser?.email);
  if (!email || !auth.currentUser?.emailVerified) return false;
  return email === SITE_DEVELOPER_EMAIL || hasRoleMembershipForKeys([email], 'supervisor');
}

function isResourceEditorActive() {
  return !!document.getElementById('resourceSettings') && canManageResources();
}

// Builds (or removes) the "Edit Resources" section on the Resources page, directly above the Documents table.
function ensureResourcesPageEditor() {
  const pageTableBody = document.getElementById('resourcesTableBody');
  if (!pageTableBody) return;
  const documentsSection = pageTableBody.closest('.section');
  const documentsWrap = documentsSection?.closest('.form-container');
  const existing = document.getElementById('resourceSettings');

  if (!canManageResources()) {
    existing?.closest('.resource-editor-wrap')?.remove();
    existing?.remove();
    document.getElementById('resourceTableToolbar')?.remove();
    const tableSection = document.getElementById('resourceTableSection');
    if (tableSection) {
      tableSection.classList.remove('resource-page-table-section', 'overlay-disabled', 'resource-table-section');
      tableSection.removeAttribute('id');
    }
    resourceTableEditable = false;
    resourceEditingId = '';
    renderResourcesPageTable();
    return;
  }
  if (existing || !documentsWrap) return;

  // The table itself carries the edit-mode state (no extra wrapper, so its scroll container is unchanged).
  const table = pageTableBody.closest('table');
  if (table) {
    table.id = 'resourceTableSection';
    table.classList.add('resource-page-table-section', 'overlay-disabled', 'resource-table-section');
  }

  const wrap = document.createElement('div');
  wrap.className = 'form-container resource-table-page-wrap resource-editor-wrap';
  wrap.innerHTML = `
    <div class="section" id="resourceSettings">
      <div class="resource-editor-header">
        <h2>Edit Resources</h2>
      </div>
      <p class="section-subtitle">Upload and manage the documents, videos, and website links available on the Resources page. Turn on Edit, then select a row in the table below to change or remove it.</p>
      <div class="settings-row resource-type-row" style="margin-top: 20px;">
        <label for="resourceSourceTypeSelect" class="settings-field-label">Resource Type</label>
        <select id="resourceSourceTypeSelect" class="training-filter-select" aria-label="Resource type">
          <option value="file">File Upload</option>
          <option value="esign-pdf">E-Sign PDF</option>
          <option value="link">Website Link</option>
        </select>
      </div>
      <div class="settings-row resource-file-row" style="margin-top: 20px;">
        <label for="resourceFileInput" class="settings-field-label" id="resourceFileLabel">Resource File</label>
        <input type="file" id="resourceFileInput" aria-label="Resource file" accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.ppt,.pptx,.jpg,.jpeg,.png,.mp4,.mov,.webm,.avi,.mkv,.m4v" />
        <input type="url" id="resourceLinkInput" class="resource-link-input hidden" aria-label="Resource link" placeholder="https://example.com/resource" />
      </div>
      <div class="settings-row resource-add-row">
        <div class="settings-field">
          <label for="resourceDocumentNameInput">Document Name</label>
          <input type="text" id="resourceDocumentNameInput" />
        </div>
        <div class="settings-field">
          <label for="resourceDescriptionInput">Description</label>
          <input type="text" id="resourceDescriptionInput" />
        </div>
        <div class="settings-field">
          <label for="resourcePoolInput">Facility</label>
          <select id="resourcePoolInput">
            <option value="">Select facility</option>
          </select>
        </div>
      </div>
      <div class="employee-add-btn-row">
        <button type="button" class="submit-btn button-shadow employee-action-btn" id="resourceAddBtn">Add</button>
        <button type="button" class="submit-btn button-shadow employee-action-btn resource-signees-btn hidden" id="resourceSigneesBtn">List of Signees</button>
        <button type="button" class="submit-btn button-shadow employee-action-btn hidden" id="resourceDeleteBtn">Delete</button>
      </div>
    </div>
  `;
  documentsWrap.parentElement.insertBefore(wrap, documentsWrap);

  // Edit/Save toggle (left) and Delete All Resources (right) sit directly above the Documents table.
  const toolbar = document.createElement('div');
  toolbar.className = 'resource-table-toolbar';
  toolbar.id = 'resourceTableToolbar';
  toolbar.innerHTML = `
    <div class="resource-editor-toggle-slot" id="resourceEditorToggleSlot"></div>
    <button type="button" id="resourceDeleteAllBtn" class="submit-btn danger-button resource-delete-all-btn">Delete All Resources</button>
  `;
  const tableBlock = getResourcesTableBlock();
  tableBlock?.parentElement?.insertBefore(toolbar, tableBlock);
  setupResourcesSettingsUI();
  refreshResourceControls();
  renderResourcesPageTable();
}

function ensureResourceSettingsUi() {
  const slot = document.getElementById('resourceEditorToggleSlot');
  if (!slot || !canManageResources()) return;

  if (!document.getElementById('resourceControls')) {
    const controlsRow = document.createElement('div');
    controlsRow.className = 'toggle-btn employee-toggle-row';
    controlsRow.innerHTML = `
      <div id="resourceControls" class="sanitation-controls">
        <div class="sanitation-controls-thumb"></div>
        <button type="button" class="editAndSave" id="resourceEditBtn">Edit</button>
        <button type="button" class="editAndSave active" id="resourceSaveBtn" disabled>Save</button>
      </div>
    `;
    slot.appendChild(controlsRow);
  }
}

function populateResourceForm(item) {
  const normalized = normalizeResourceRecord(item || {});
  resourceEditingId = normalized.id || '';
  pendingResourceFile = null;
  setResourceSourceType(isResourceESignPdf(normalized)
    ? RESOURCE_TYPE_ESIGN_PDF
    : normalized.resourceType === RESOURCE_TYPE_LINK
      ? RESOURCE_TYPE_LINK
      : RESOURCE_TYPE_FILE);
  const fileInput = document.getElementById('resourceFileInput');
  if (fileInput) fileInput.value = '';
  const linkInput = document.getElementById('resourceLinkInput');
  if (linkInput) linkInput.value = normalized.resourceType === RESOURCE_TYPE_LINK ? (normalized.fileUrl || '') : '';
  const nameInput = document.getElementById('resourceDocumentNameInput');
  const descriptionInput = document.getElementById('resourceDescriptionInput');
  const poolInput = document.getElementById('resourcePoolInput');
  if (nameInput) nameInput.value = normalized.documentName || '';
  if (descriptionInput) descriptionInput.value = normalized.description || '';
  populateResourcePoolOptions(poolInput, 'all', false);
  setSelectValueKeepingSaved(poolInput, normalized.pool || '');
}

function syncResourceActionButtons() {
  ensureResourceSettingsUi();
  const addBtn = document.getElementById('resourceAddBtn');
  const deleteBtn = document.getElementById('resourceDeleteBtn');
  const signeesBtn = document.getElementById('resourceSigneesBtn');
  const hasSelectedRow = resourceTableEditable && !!resourceEditingId && resourcesData.some((item) => item.id === resourceEditingId);
  const selectedResource = hasSelectedRow ? resourcesData.find((item) => item.id === resourceEditingId) : null;
  const canShowSignees = !!selectedResource && isResourceESignPdf(selectedResource) && isSupervisor();

  if (addBtn) addBtn.textContent = hasSelectedRow ? 'Save' : 'Add';
  if (deleteBtn) deleteBtn.classList.toggle('hidden', !hasSelectedRow);
  if (signeesBtn) signeesBtn.classList.toggle('hidden', !canShowSignees);
}

function selectResourceRow(resourceId) {
  if (!resourceTableEditable || !resourceId || !canManageResources()) return;
  const resource = resourcesData.find((item) => item.id === resourceId);
  if (!resource) return;
  populateResourceForm(resource);
  syncResourceActionButtons();
  renderResourcesPageTable();
}

function setResourceTableEditable(editable) {
  ensureResourceSettingsUi();
  resourceTableEditable = !!editable && canManageResources();
  const editBtn = document.getElementById('resourceEditBtn');
  const saveBtn = document.getElementById('resourceSaveBtn');
  const controls = document.getElementById('resourceControls');
  const section = document.getElementById('resourceTableSection');

  if (section) section.classList.toggle('overlay-disabled', !resourceTableEditable);
  if (editBtn) {
    editBtn.classList.toggle('active', resourceTableEditable);
    editBtn.disabled = resourceTableEditable;
  }
  if (saveBtn) {
    saveBtn.classList.toggle('active', !resourceTableEditable);
    saveBtn.disabled = !resourceTableEditable;
  }
  setSegmentedToggleThumb(controls, resourceTableEditable ? 'edit' : 'save');

  if (!resourceTableEditable) {
    resourceEditingId = '';
    clearResourceForm();
  }

  syncResourceActionButtons();
  renderResourcesPageTable();
}

function setupResourceOverlay() {
  ensureResourceSettingsUi();
  const editBtn = document.getElementById('resourceEditBtn');
  const saveBtn = document.getElementById('resourceSaveBtn');
  if (!editBtn || !saveBtn) return;
  if (!editBtn.dataset.bound) {
    editBtn.dataset.bound = 'true';
    editBtn.addEventListener('click', () => setResourceTableEditable(true));
  }
  if (!saveBtn.dataset.bound) {
    saveBtn.dataset.bound = 'true';
    saveBtn.addEventListener('click', () => setResourceTableEditable(false));
  }
  if (!resourceTableEditable) {
    document.getElementById('resourceTableSection')?.classList.add('overlay-disabled');
  }
  setResourceTableEditable(resourceTableEditable);
}

function getPoolMarket(poolName) {
  if (isResourceAllFacilities(poolName)) return RESOURCE_ALL_FACILITIES_VALUE;
  const match = poolsCacheAll.find((pool) => getPoolName(pool) === poolName);
  if (!match) return '';
  const markets = Array.isArray(match.markets) ? match.markets : (match.market ? [match.market] : []);
  return markets[0] || '';
}

function getResourceMarket(item) {
  if (isResourceAllFacilities(item?.pool)) return RESOURCE_ALL_FACILITIES_VALUE;
  return (item?.market || getPoolMarket(item?.pool || '') || '').toString().trim();
}

function isResourceAllFacilities(value) {
  const normalized = (value || '').toString().trim().toLowerCase();
  return normalized === 'all' || normalized === 'all facilities';
}

function normalizeResourcePoolValue(value) {
  const trimmed = (value || '').toString().trim();
  return isResourceAllFacilities(trimmed) ? RESOURCE_ALL_FACILITIES_VALUE : trimmed;
}

function isResourceESignPdf(item = {}) {
  return (item?.resourceType || item?.type || '').toString().trim() === RESOURCE_TYPE_ESIGN_PDF;
}

function isPdfResourceFile(fileLike = {}) {
  const type = (fileLike?.type || fileLike?.contentType || '').toString().toLowerCase();
  const name = (fileLike?.name || fileLike?.fileName || '').toString().toLowerCase();
  return type === 'application/pdf' || name.endsWith('.pdf');
}

function getAllMarkets() {
  return Array.from(new Set(
    poolsCache
      .flatMap((pool) => {
        const markets = Array.isArray(pool.markets) ? pool.markets : (pool.market ? [pool.market] : []);
        return markets.length ? markets : ['Other'];
      })
      .filter(Boolean)
  )).sort((a, b) => a.localeCompare(b));
}

function normalizeResourceRecord(rawDoc, idOverride = '') {
  const docData = rawDoc || {};
  const uploadDate = (docData.uploadDate || '').toString().trim();
  const parsedDate = uploadDate ? new Date(`${uploadDate}T00:00:00`) : null;
  const fallbackDate = docData.uploadedAt?.toDate ? docData.uploadedAt.toDate() : null;
  const sortDate = Number.isFinite(docData.sortDate)
    ? docData.sortDate
    : parsedDate && !Number.isNaN(parsedDate.getTime())
      ? parsedDate.getTime()
      : fallbackDate
        ? fallbackDate.getTime()
        : 0;

  return {
    id: idOverride || docData.id || '',
    documentName: (docData.documentName || '').toString().trim(),
    uploadDate,
    description: (docData.description || '').toString().trim(),
    market: (docData.market || '').toString().trim(),
    pool: normalizeResourcePoolValue(docData.pool),
    fileUrl: (docData.fileUrl || '').toString().trim(),
    fileName: (docData.fileName || '').toString().trim(),
    storagePath: (docData.storagePath || '').toString().trim(),
    storageType: (docData.storageType || '').toString().trim(),
    contentType: (docData.contentType || '').toString().trim(),
    fileSize: Number(docData.fileSize || 0),
    chunkCount: Number(docData.chunkCount || 0),
    dataUrlPrefix: (docData.dataUrlPrefix || '').toString().trim(),
    resourceType: (docData.resourceType || docData.type || '').toString().trim() || 'file',
    sortDate,
    uploadedAt: docData.uploadedAt || null,
  };
}

function sortResourcesDescending(a, b) {
  if (b.sortDate !== a.sortDate) return b.sortDate - a.sortDate;
  return (a.documentName || '').localeCompare(b.documentName || '');
}

function formatResourceDate(uploadDate, uploadedAt) {
  if (uploadDate) {
    const parsed = new Date(`${uploadDate}T00:00:00`);
    if (!Number.isNaN(parsed.getTime())) return parsed.toLocaleDateString();
  }
  const fallback = uploadedAt?.toDate ? uploadedAt.toDate() : null;
  return fallback ? fallback.toLocaleDateString() : '—';
}

function getFilteredResources({ market = 'all', pool = 'all' } = {}) {
  const selectedMarkets = getSelectedDashboardMarkets();
  return resourcesData
    .filter((item) => {
      if (!selectedMarkets || isResourceAllFacilities(item.pool)) return true;
      const itemMarket = getResourceMarket(item);
      return !itemMarket || selectedMarkets.includes(itemMarket);
    })
    .filter((item) => (market === RESOURCE_FILTER_ALL_VALUE ? true : getResourceMarket(item) === market || isResourceAllFacilities(item.pool)))
    .filter((item) => (pool === RESOURCE_FILTER_ALL_VALUE ? true : item.pool === pool || isResourceAllFacilities(item.pool)))
    .sort(sortResourcesDescending);
}

function populateResourcePoolOptions(selectEl, market = 'all', includeAll = false) {
  if (!selectEl) return;
  const current = selectEl.value;
  const defaultValue = includeAll ? RESOURCE_FILTER_ALL_VALUE : '';
  const defaultLabel = includeAll ? 'All Facilities' : 'Select facility';
  selectEl.innerHTML = `<option value="${defaultValue}">${defaultLabel}</option>`;

  if (!includeAll) {
    const allOption = document.createElement('option');
    allOption.value = RESOURCE_ALL_FACILITIES_VALUE;
    allOption.textContent = RESOURCE_ALL_FACILITIES_VALUE;
    selectEl.appendChild(allOption);
  }

  const pools = (market === 'all' || !market)
    ? [...poolsCache]
    : poolsCache.filter((pool) => {
      const markets = Array.isArray(pool.markets) ? pool.markets : (pool.market ? [pool.market] : []);
      return markets.includes(market);
    });

  const groups = {};
  pools.forEach((pool) => {
    const poolName = getPoolName(pool);
    if (!poolName) return;
    const markets = Array.isArray(pool.markets) ? pool.markets : (pool.market ? [pool.market] : []);
    const groupName = markets[0] || 'Other';
    if (!groups[groupName]) groups[groupName] = [];
    groups[groupName].push(poolName);
  });

  Object.keys(groups).sort((a, b) => a.localeCompare(b)).forEach((marketName) => {
    const group = document.createElement('optgroup');
    group.label = marketName;
    groups[marketName]
      .sort((a, b) => a.localeCompare(b))
      .forEach((poolName) => {
        const option = document.createElement('option');
        option.value = poolName;
        option.textContent = poolName;
        group.appendChild(option);
      });
    selectEl.appendChild(group);
  });

  if (current && Array.from(selectEl.options).some((option) => option.value === current)) {
    selectEl.value = current;
  }
}

function populateResourceMarketOptions(selectEl, includeAll = false) {
  if (!selectEl) return;
  const current = selectEl.value;
  const label = includeAll ? 'All Markets' : 'Select market';
  selectEl.innerHTML = `<option value="${includeAll ? 'all' : ''}">${label}</option>`;
  getAllMarkets().forEach((market) => {
    const option = document.createElement('option');
    option.value = market;
    option.textContent = market;
    selectEl.appendChild(option);
  });
  if (current && Array.from(selectEl.options).some((option) => option.value === current)) {
    selectEl.value = current;
  }
}

function refreshResourceControls() {
  populateResourceMarketOptions(document.getElementById('resourcesMarketFilter'), true);

  populateResourcePoolOptions(document.getElementById('resourcePoolInput'), 'all', false);
  populateResourcePoolOptions(document.getElementById('resourcesPoolFilter'), document.getElementById('resourcesMarketFilter')?.value || 'all', true);
}

function normalizeResourceLink(rawValue) {
  const value = (rawValue || '').trim();
  if (!value) return '';
  try {
    const withProtocol = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    const url = new URL(withProtocol);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return url.toString();
  } catch (_) {
    return '';
  }
}

function setResourceSourceType(type) {
  resourceSourceType = type === RESOURCE_TYPE_LINK
    ? RESOURCE_TYPE_LINK
    : type === RESOURCE_TYPE_ESIGN_PDF
      ? RESOURCE_TYPE_ESIGN_PDF
      : RESOURCE_TYPE_FILE;
  const sourceSelect = document.getElementById('resourceSourceTypeSelect');
  const fileInput = document.getElementById('resourceFileInput');
  const linkInput = document.getElementById('resourceLinkInput');
  const fileLabel = document.getElementById('resourceFileLabel');

  if (sourceSelect) sourceSelect.value = resourceSourceType;
  if (fileLabel) {
    fileLabel.textContent = resourceSourceType === RESOURCE_TYPE_LINK
      ? 'Resource Link'
      : resourceSourceType === RESOURCE_TYPE_ESIGN_PDF
        ? 'E-Sign PDF'
        : 'Resource File';
  }
  if (fileInput) {
    fileInput.classList.toggle('hidden', resourceSourceType === RESOURCE_TYPE_LINK);
    fileInput.accept = resourceSourceType === RESOURCE_TYPE_ESIGN_PDF
      ? '.pdf,application/pdf'
      : '.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.ppt,.pptx,.jpg,.jpeg,.png,.mp4,.mov,.webm,.avi,.mkv,.m4v';
  }
  linkInput?.classList.toggle('hidden', resourceSourceType !== RESOURCE_TYPE_LINK);
  if (resourceSourceType === RESOURCE_TYPE_LINK) {
    pendingResourceFile = null;
    if (fileInput) fileInput.value = '';
  } else if (linkInput) {
    linkInput.value = '';
  }
}

function isVideoUrl(url) {
  if (!url) return false;
  const lower = url.toLowerCase();
  if (lower.startsWith('data:video/')) return true;
  return /\.(mp4|mov|webm|avi|mkv|m4v)(\?|$)/i.test(lower);
}

function buildResourceRowCells(item, includeActions = false) {
  const nameText = item.documentName || item.fileName || 'Untitled document';
  let nameHtml;
  if (item.fileUrl) {
    if (isResourceESignPdf(item)) {
      resourceDataUrlMap.set(item.id, item.fileUrl);
      nameHtml = `<a href="#" class="resource-doc-link resource-esign-link" data-resource-key="${item.id}" rel="noopener">${nameText}</a>`;
    } else if (item.fileUrl.startsWith('data:')) {
      resourceDataUrlMap.set(item.id, item.fileUrl);
      nameHtml = `<a href="#" class="resource-doc-link" data-resource-key="${item.id}" rel="noopener">${nameText}</a>`;
    } else if (item.storageType === FIRESTORE_RESOURCE_STORAGE || item.fileUrl.startsWith(`${FIRESTORE_RESOURCE_STORAGE}:`)) {
      resourceDataUrlMap.set(item.id, item.fileUrl);
      nameHtml = `<a href="#" class="resource-doc-link" data-resource-key="${item.id}" rel="noopener">${nameText}</a>`;
    } else {
      nameHtml = `<a href="${item.fileUrl}" target="_blank" rel="noopener">${nameText}</a>`;
    }
  } else {
    nameHtml = nameText;
  }

  if (!includeActions) {
    return `
      <td>${nameHtml}</td>
      <td>${item.pool || '—'}</td>
      <td class="resource-description-cell">${item.description || '—'}</td>
      <td>${formatResourceDate(item.uploadDate, item.uploadedAt)}</td>
    `;
  }

  return `
    <td>${nameHtml}</td>
    <td>${formatResourceDate(item.uploadDate, item.uploadedAt)}</td>
    <td class="resource-description-cell">${item.description || '—'}</td>
    <td>${getResourceMarket(item) || '—'}</td>
    <td>${item.pool || '—'}</td>
  `;
}

const RESOURCES_PAGE_SIZE = 10;
let resourcePageNumber = 1;
let resourcePageSortOrder = 'recent'; // 'recent' (newest first) or 'oldest'

// The table plus any scroll wrapper added around it (toolbar goes above, pagination below).
function getResourcesTableBlock() {
  const table = document.getElementById('resourcesTableBody')?.closest('table');
  return table?.closest('.table-scroll-shell') || table?.closest('.table-scroll-wrap') || table || null;
}

function renderResourcesPagination(totalPages) {
  document.getElementById('resourcesPagination')?.remove();
  const tableBlock = getResourcesTableBlock();
  if (!tableBlock || totalPages < 1) return;

  const container = document.createElement('div');
  container.id = 'resourcesPagination';
  container.className = 'emp-pagination-row resources-pagination-row';
  const goTo = (page) => { resourcePageNumber = page; renderResourcesPageTable(); };

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'emp-pagination-arrow';
  backBtn.textContent = '←';
  backBtn.setAttribute('aria-label', 'Previous page');
  backBtn.disabled = resourcePageNumber <= 1;
  backBtn.addEventListener('click', () => goTo(resourcePageNumber - 1));

  const select = document.createElement('select');
  select.className = 'training-filter-select emp-pagination-select';
  select.setAttribute('aria-label', 'Resources page');
  for (let page = 1; page <= totalPages; page++) {
    const option = document.createElement('option');
    option.value = String(page);
    option.textContent = `Page ${page}`;
    option.selected = page === resourcePageNumber;
    select.appendChild(option);
  }
  select.addEventListener('change', () => goTo(Number(select.value) || 1));

  const fwdBtn = document.createElement('button');
  fwdBtn.type = 'button';
  fwdBtn.className = 'emp-pagination-arrow';
  fwdBtn.textContent = '→';
  fwdBtn.setAttribute('aria-label', 'Next page');
  fwdBtn.disabled = resourcePageNumber >= totalPages;
  fwdBtn.addEventListener('click', () => goTo(resourcePageNumber + 1));

  container.append(backBtn, select, fwdBtn);
  tableBlock.insertAdjacentElement('afterend', container);
}

function renderResourcesPageTable() {
  const tbody = document.getElementById('resourcesTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  if (resourcesDocumentsLoading && !resourcesData.length) {
    tbody.innerHTML = getResourceLoadingRowHtml(4);
    renderResourcesPagination(0);
    return;
  }

  const filtered = getFilteredResources({
    market: resourcePageMarketFilter,
    pool: resourcePagePoolFilter,
  });
  if (resourcePageSortOrder === 'oldest') filtered.reverse();
  const totalPages = Math.max(1, Math.ceil(filtered.length / RESOURCES_PAGE_SIZE));
  resourcePageNumber = Math.min(Math.max(1, resourcePageNumber), totalPages);
  const rows = filtered.slice((resourcePageNumber - 1) * RESOURCES_PAGE_SIZE, resourcePageNumber * RESOURCES_PAGE_SIZE);
  renderResourcesPagination(filtered.length ? totalPages : 0);

  if (!rows.length) {
    tbody.innerHTML = resourcesDocumentsLoadError
      ? `<tr><td colspan="4" style="text-align:center;font-style:italic;">${escapeHtml(resourcesDocumentsLoadError)}</td></tr>`
      : '<tr><td colspan="4" style="text-align:center;font-style:italic;">No resources found.</td></tr>';
    return;
  }

  const editorActive = isResourceEditorActive();
  rows.forEach((item) => {
    const tr = document.createElement('tr');
    tr.innerHTML = buildResourceRowCells(item, false);
    if (editorActive) {
      tr.dataset.resourceId = item.id;
      if (resourceTableEditable) tr.classList.add('resource-row-clickable');
      if (resourceTableEditable && item.id === resourceEditingId) tr.classList.add('resource-row-selected');
      tr.addEventListener('click', (event) => {
        if (!resourceTableEditable) return;
        event.preventDefault();
        event.stopPropagation();
        selectResourceRow(item.id);
      }, true);
    }
    tbody.appendChild(tr);
  });
  if (editorActive) syncResourceActionButtons();
}

function getResourceLoadingRowHtml(colspan) {
  return `
    <tr class="resource-loading-row">
      <td colspan="${colspan}">
        <div class="resource-table-loading">
          <div class="poolpro-loading-spinner" role="status" aria-label="Loading resources"></div>
        </div>
      </td>
    </tr>
  `;
}

function clearResourceForm() {
  resourceEditingId = '';
  pendingResourceFile = null;
  const ids = ['resourceDocumentNameInput', 'resourceDescriptionInput'];
  ids.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  const fileInput = document.getElementById('resourceFileInput');
  if (fileInput) fileInput.value = '';
  const linkInput = document.getElementById('resourceLinkInput');
  if (linkInput) linkInput.value = '';
  setResourceSourceType('file');
  const poolInput = document.getElementById('resourcePoolInput');
  if (poolInput) poolInput.value = '';
  const actionBtn = document.getElementById('resourceAddBtn');
  if (actionBtn) actionBtn.textContent = 'Add';
  syncResourceActionButtons();
}

function timeoutAfter(ms, label) {
  return new Promise((_, reject) => {
    setTimeout(() => reject(new Error(`${label} timed out`)), ms);
  });
}

function openResourceDataUrl(dataUrl) {
  if (!dataUrl || !dataUrl.startsWith('data:')) throw new Error('Invalid resource data.');
  const blob = dataUrlToBlob(dataUrl);
  const blobUrl = URL.createObjectURL(blob);
  const win = window.open(blobUrl, '_blank');
  if (!win) URL.revokeObjectURL(blobUrl);
  else setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
}

function dataUrlToBlob(dataUrl) {
  const [header = '', b64 = ''] = String(dataUrl || '').split(',');
  const mime = header.split(':')[1]?.split(';')[0] || 'application/octet-stream';
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  return new Blob([bytes], { type: mime });
}

async function getResourceBlob(resource, resolvedUrl) {
  const url = resolvedUrl || resource?.fileUrl || '';
  if (!url) throw new Error('Resource file was not found.');
  if (url.startsWith('data:')) return dataUrlToBlob(url);
  const response = await fetch(url);
  if (!response.ok) throw new Error('Resource file could not be downloaded.');
  return response.blob();
}

function loadResourcePdfJs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (resourcePdfJsPromise) return resourcePdfJsPromise;

  resourcePdfJsPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = PDFJS_SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      if (!window.pdfjsLib) {
        reject(new Error('PDF viewer could not be initialized.'));
        return;
      }
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
      resolve(window.pdfjsLib);
    };
    script.onerror = () => reject(new Error('PDF viewer could not be loaded.'));
    document.head.appendChild(script);
  });

  return resourcePdfJsPromise;
}

function getResourceESignModal() {
  let modal = document.getElementById('resourceESignModal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'resourceESignModal';
  modal.className = 'resource-esign-modal';
  modal.setAttribute('aria-hidden', 'true');
  modal.innerHTML = `
    <div class="resource-esign-dialog" role="dialog" aria-modal="true" aria-labelledby="resourceESignTitle">
      <div class="resource-esign-header">
        <div>
          <h2 id="resourceESignTitle">E-Sign PDF</h2>
          <p id="resourceESignSubtitle">Review the full document before signing.</p>
          <p class="resource-esign-enlarge-note">Click document to enlarge.</p>
        </div>
        <div class="resource-esign-header-actions">
          <button type="button" class="resource-esign-close" aria-label="Close">&times;</button>
          <button type="button" class="resource-esign-download-icon" id="resourceESignDownloadBtn" disabled aria-label="Download PDF">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          </button>
        </div>
      </div>
      <div class="resource-esign-body">
        <div class="resource-esign-pdf-scroll" id="resourceESignPdfScroll">
          <div class="resource-esign-pages" id="resourceESignPages"></div>
        </div>
        <form class="resource-esign-actions" id="resourceESignForm">
          <label class="resource-esign-checkbox">
            <input id="resourceESignCheckbox" type="checkbox" disabled />
            <span>I have read and understand the policies listed in this document.</span>
          </label>
          <div class="resource-esign-gate" id="resourceESignGateMessage">Scroll until the top of the last page is visible to enable acknowledgment.</div>
          <div class="resource-esign-field">
            <div class="resource-esign-account-name" id="resourceESignAccountName"></div>
            <label for="resourceESignSignatureInput">Type your name as it appears on your account</label>
            <input id="resourceESignSignatureInput" type="text" autocomplete="name" />
            <div class="resource-esign-hint" id="resourceESignSignatureHint"></div>
          </div>
          <div class="resource-esign-button-row">
            <button type="button" class="agreement-btn resource-esign-signees-btn hidden" id="resourceESignSigneesBtn">List of Signees</button>
            <button type="submit" class="agreement-btn primary" id="resourceESignSubmitBtn" disabled>Sign Document</button>
          </div>
          <div class="resource-esign-message" id="resourceESignMessage" aria-live="polite"></div>
        </form>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  modal.addEventListener('click', (event) => {
    if (event.target === modal) closeResourceESignModal();
  });
  modal.querySelector('.resource-esign-close')?.addEventListener('click', closeResourceESignModal);
  modal.querySelector('#resourceESignForm')?.addEventListener('submit', handleResourceESignSubmit);
  modal.querySelector('#resourceESignSignatureInput')?.addEventListener('input', () => syncResourceESignSubmitState(modal));
  modal.querySelector('#resourceESignSignatureInput')?.addEventListener('focus', () => {
    updatePoolProViewportMetrics();
    setTimeout(() => {
      modal.querySelector('.resource-esign-button-row')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, 260);
  });
  modal.querySelector('#resourceESignCheckbox')?.addEventListener('change', () => syncResourceESignSubmitState(modal));
  modal.querySelector('#resourceESignPdfScroll')?.addEventListener('scroll', () => requestAnimationFrame(() => updateResourceESignScrollGate(modal)));
  modal.querySelector('#resourceESignPages')?.addEventListener('click', (event) => {
    if (event.target.closest('.resource-esign-page')) openResourceESignFullscreenViewer();
  });
  modal.querySelector('#resourceESignDownloadBtn')?.addEventListener('click', () => downloadCurrentResourceESignPdf());
  modal.querySelector('#resourceESignSigneesBtn')?.addEventListener('click', () => {
    const resource = resourcesData.find((item) => item.id === modal.dataset.resourceId);
    if (resource) openResourceSigneesModal(resource);
  });

  return modal;
}

function setResourceESignMessage(modal, text, isError = false) {
  const message = modal?.querySelector('#resourceESignMessage');
  if (!message) return;
  message.textContent = text || '';
  message.classList.toggle('success', !!text && !isError);
}

function getResourceESignContext() {
  const record = typeof window.getCurrentEmployeeRecord === 'function'
    ? window.getCurrentEmployeeRecord()
    : null;
  const normalized = normalizeEmployeeRecord(record || {});
  const agreementContext = getCurrentAgreementContext();
  const recordName = [normalized.firstName, normalized.lastName].filter(Boolean).join(' ').trim();
  const agreementName = !String(agreementContext?.displayName || '').includes('@')
    ? String(agreementContext?.displayName || '').trim()
    : '';
  const displayName = recordName || agreementName;
  const email = normalized.email || agreementContext?.email || auth.currentUser?.email || '';
  const username = normalized.username || agreementContext?.username || '';
  const employeeId = normalized.employeeId || normalized.id || agreementContext?.employeeId || email || username || '';

  return {
    firstName: normalized.firstName || agreementContext?.firstName || '',
    lastName: normalized.lastName || agreementContext?.lastName || '',
    displayName,
    email,
    username,
    employeeId,
    role: agreementContext?.role || '',
  };
}

function normalizeESignText(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function getResourceESignSignatureId(context) {
  const raw = context.email || context.username || context.employeeId || 'unknown-user';
  return String(raw).trim().toLowerCase()
    .replace(/[\/\\#?[\]]/g, '_')
    .replace(/[^a-z0-9._@-]/g, '_')
    .slice(0, 140) || 'unknown-user';
}

function getResourceSigneesModal() {
  let modal = document.getElementById('resourceSigneesModal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'resourceSigneesModal';
  modal.className = 'resource-signees-modal';
  modal.setAttribute('aria-hidden', 'true');
  modal.innerHTML = `
    <div class="resource-signees-dialog" role="dialog" aria-modal="true" aria-labelledby="resourceSigneesTitle">
      <div class="resource-signees-header">
        <div>
          <h2 id="resourceSigneesTitle">List of Signees</h2>
          <p id="resourceSigneesSubtitle"></p>
        </div>
        <button type="button" class="resource-signees-close" aria-label="Close">&times;</button>
      </div>
      <div class="resource-signees-body" id="resourceSigneesBody"></div>
    </div>
  `;
  document.body.appendChild(modal);
  modal.addEventListener('click', (event) => {
    if (event.target === modal) closeResourceSigneesModal();
  });
  modal.querySelector('.resource-signees-close')?.addEventListener('click', closeResourceSigneesModal);
  return modal;
}

function closeResourceSigneesModal() {
  const modal = document.getElementById('resourceSigneesModal');
  if (!modal) return;
  closePoolProModal(modal);
  modal.setAttribute('aria-hidden', 'true');
}

function getResourceTargetFacilities(resource = {}) {
  if (!isResourceAllFacilities(resource.pool)) return resource.pool ? [resource.pool] : [];
  const poolNames = [
    ...poolsCache.map(getPoolName),
    ...employeesData.map((employee) => normalizeEmployeeRecord(employee).homePool),
  ].map((name) => String(name || '').trim()).filter(Boolean);
  return Array.from(new Set(poolNames)).sort((a, b) => a.localeCompare(b));
}

function getResourceSignatureKeys(signature = {}) {
  const signerName = [signature.firstName, signature.lastName].filter(Boolean).join(' ');
  return [
    signature.id,
    signature.email,
    signature.username,
    signature.employeeId,
    signature.displayName,
    signature.signatureName,
    signerName,
  ].map(normalizeESignText).filter(Boolean);
}

function getEmployeeESignKeys(employee = {}) {
  const normalized = normalizeEmployeeRecord(employee);
  const displayName = employeeDisplayName(normalized);
  const firstLast = [normalized.firstName, normalized.lastName].filter(Boolean).join(' ');
  return [
    ...getEmployeeIdentityKeys(normalized),
    displayName,
    firstLast,
  ].map(normalizeESignText).filter(Boolean);
}

function getResourceSignatureLookup(signatures = []) {
  const lookup = new Set();
  signatures.forEach((signature) => {
    getResourceSignatureKeys(signature).forEach((key) => lookup.add(key));
  });
  return lookup;
}

function hasEmployeeSignedResource(employee, signatureLookup) {
  return getEmployeeESignKeys(employee).some((key) => signatureLookup.has(key));
}

function getSmsPhoneRecipient(employee = {}) {
  const digits = getTenDigitPhone(normalizeEmployeeRecord(employee).phone || '');
  return digits ? `+1${digits}` : '';
}

function openSmsForResourceNonSignees(resource, facilityName, nonSignees = []) {
  const recipients = Array.from(new Set(nonSignees.map(getSmsPhoneRecipient).filter(Boolean)));
  if (!recipients.length) {
    alert('No phone numbers are available for the non-signees at this facility.');
    return;
  }
  const documentName = resource.documentName || resource.fileName || 'this PoolPro document';
  const body = `Please log in to PoolPro and sign "${documentName}" in Resources.`;
  const href = `sms:${recipients.join(',')}?&body=${encodeURIComponent(body)}`;
  const link = document.createElement('a');
  link.href = href;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function renderResourceSigneesRoster(modal, resource, signatures) {
  const body = modal.querySelector('#resourceSigneesBody');
  if (!body) return;
  const signatureLookup = getResourceSignatureLookup(signatures);
  const facilities = getResourceTargetFacilities(resource);

  if (!facilities.length) {
    body.innerHTML = '<p class="resource-signees-empty">No facilities are attached to this e-sign document.</p>';
    return;
  }

  body.innerHTML = facilities.map((facilityName) => {
    const staff = employeesData
      .map(normalizeEmployeeRecord)
      .filter((employee) => employee.homePool === facilityName)
      .sort((a, b) => employeeDisplayName(a).localeCompare(employeeDisplayName(b)));
    const rows = staff.map((employee) => {
      const signed = hasEmployeeSignedResource(employee, signatureLookup);
      return `
        <tr class="resource-signee-row ${signed ? 'signed' : 'unsigned'}">
          <td>${escapeHtml(employeeDisplayName(employee))}</td>
          <td>${escapeHtml(formatEmployeeRoles(employee) || '—')}</td>
          <td>${escapeHtml(employee.email || employee.username || '—')}</td>
          <td>${escapeHtml(formatPhoneDisplay(employee.phone) || '—')}</td>
          <td><span class="resource-signee-status">${signed ? 'Signed' : 'Not Signed'}</span></td>
        </tr>
      `;
    }).join('');
    const unsignedCount = staff.filter((employee) => !hasEmployeeSignedResource(employee, signatureLookup)).length;
    const phoneCount = staff
      .filter((employee) => !hasEmployeeSignedResource(employee, signatureLookup))
      .map(getSmsPhoneRecipient)
      .filter(Boolean).length;
    return `
      <section class="resource-signees-facility" data-facility="${escapeHtml(facilityName)}">
        <div class="resource-signees-facility-header">
          <h3>${escapeHtml(facilityName)}</h3>
          <span>${staff.length} staff • ${unsignedCount} unsigned</span>
        </div>
        <div class="table-scroll-shell">
          <div class="table-scroll-wrap">
            <table class="employee-table resource-signees-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Role</th>
                  <th>Email / Username</th>
                  <th>Phone</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                ${rows || '<tr><td colspan="5">No employees are assigned to this facility.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
        <button type="button" class="submit-btn button-shadow resource-notify-btn" data-facility="${escapeHtml(facilityName)}" ${phoneCount ? '' : 'disabled'}>
          Notify Non-Signees
        </button>
      </section>
    `;
  }).join('');

  body.querySelectorAll('.resource-notify-btn').forEach((button) => {
    button.addEventListener('click', () => {
      const facilityName = button.dataset.facility || '';
      const nonSignees = employeesData
        .map(normalizeEmployeeRecord)
        .filter((employee) => employee.homePool === facilityName && !hasEmployeeSignedResource(employee, signatureLookup));
      openSmsForResourceNonSignees(resource, facilityName, nonSignees);
    });
  });
  wrapResponsiveTables(body);
}

async function openResourceSigneesModal(resource) {
  if (!canManageResources() || !resource?.id || !isResourceESignPdf(resource)) return;
  const modal = getResourceSigneesModal();
  const title = modal.querySelector('#resourceSigneesTitle');
  const subtitle = modal.querySelector('#resourceSigneesSubtitle');
  const body = modal.querySelector('#resourceSigneesBody');
  if (title) title.textContent = 'List of Signees';
  if (subtitle) subtitle.textContent = resource.documentName || resource.fileName || 'E-Sign PDF';
  if (body) {
    body.innerHTML = `
      <div class="resource-signees-loading">
        <div class="poolpro-loading-spinner" role="status" aria-label="Loading signees"></div>
      </div>
    `;
  }
  openPoolProModal(modal);
  modal.setAttribute('aria-hidden', 'false');

  try {
    if (!employeesData.length) await loadEmployees();
    const snap = await getDocs(collection(db, 'resourcesDocuments', resource.id, 'eSignatures'));
    const signatures = snap.docs.map((docSnap) => ({ id: docSnap.id, ...(docSnap.data() || {}) }));
    renderResourceSigneesRoster(modal, resource, signatures);
  } catch (err) {
    console.error('[PoolPro] Unable to load resource signees:', err);
    if (body) body.innerHTML = '<p class="resource-signees-empty error">Unable to load the list of signees right now.</p>';
  }
}

function resetResourceESignModal(modal, resource, options = {}) {
  const title = modal.querySelector('#resourceESignTitle');
  const subtitle = modal.querySelector('#resourceESignSubtitle');
  const pages = modal.querySelector('#resourceESignPages');
  const scroll = modal.querySelector('#resourceESignPdfScroll');
  const checkbox = modal.querySelector('#resourceESignCheckbox');
  const accountName = modal.querySelector('#resourceESignAccountName');
  const signatureInput = modal.querySelector('#resourceESignSignatureInput');
  const signatureHint = modal.querySelector('#resourceESignSignatureHint');
  const gate = modal.querySelector('#resourceESignGateMessage');
  const downloadBtn = modal.querySelector('#resourceESignDownloadBtn');
  const signeesBtn = modal.querySelector('#resourceESignSigneesBtn');
  const submitBtn = modal.querySelector('#resourceESignSubmitBtn');
  const context = getResourceESignContext();
  const showSignees = isSupervisor() && isResourceESignPdf(resource);

  modal.dataset.resourceId = resource?.id || '';
  modal.dataset.scrollUnlocked = 'false';
  if (title) title.textContent = resource?.documentName || resource?.fileName || 'E-Sign PDF';
  if (subtitle) subtitle.textContent = 'Review the full document before signing.';
  if (pages) pages.innerHTML = '<div class="resource-esign-loading">Loading PDF...</div>';
  if (scroll) scroll.scrollTop = 0;
  if (checkbox) {
    checkbox.checked = false;
    checkbox.disabled = true;
  }
  if (accountName) {
    accountName.textContent = context.displayName
      ? `Account name: ${context.displayName}`
      : 'Account name: not found';
  }
  if (signatureInput) signatureInput.value = '';
  if (signatureHint) {
    signatureHint.textContent = context.displayName
      ? `Signature must match this account name. Capitalization does not matter.`
      : 'Use your full account name as your electronic signature.';
  }
  if (gate) {
    gate.textContent = 'Scroll until the top of the last page is visible to enable acknowledgment.';
    gate.classList.remove('ready');
  }
  if (downloadBtn) downloadBtn.disabled = true;
  if (signeesBtn) signeesBtn.classList.toggle('hidden', !showSignees);
  if (submitBtn) submitBtn.disabled = true;
  setResourceESignMessage(modal, '');
}

function syncResourceESignSubmitState(modal) {
  const checkbox = modal?.querySelector('#resourceESignCheckbox');
  const signatureInput = modal?.querySelector('#resourceESignSignatureInput');
  const submitBtn = modal?.querySelector('#resourceESignSubmitBtn');
  if (!submitBtn || !checkbox || !signatureInput) return;
  const shouldEnable = modal.dataset.scrollUnlocked === 'true' && checkbox.checked && signatureInput.value.trim();
  submitBtn.disabled = !shouldEnable;
  if (shouldEnable && document.activeElement === signatureInput) {
    requestAnimationFrame(() => {
      modal.querySelector('.resource-esign-button-row')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }
}

function updateResourceESignScrollGate(modal) {
  if (!modal || modal.dataset.scrollUnlocked === 'true') return;
  const scroll = modal.querySelector('#resourceESignPdfScroll');
  const lastPage = modal.querySelector('.resource-esign-page[data-last-page="true"]');
  if (!scroll || !lastPage) return;
  const scrollRect = scroll.getBoundingClientRect();
  const lastRect = lastPage.getBoundingClientRect();
  const topBorderVisible = lastRect.top >= scrollRect.top && lastRect.top <= scrollRect.bottom;
  if (!topBorderVisible) return;

  modal.dataset.scrollUnlocked = 'true';
  const checkbox = modal.querySelector('#resourceESignCheckbox');
  const gate = modal.querySelector('#resourceESignGateMessage');
  if (checkbox) checkbox.disabled = false;
  if (gate) {
    gate.textContent = 'Acknowledgment enabled.';
    gate.classList.add('ready');
  }
  syncResourceESignSubmitState(modal);
}

async function renderResourceESignPdf(modal, blob, token) {
  const pages = modal.querySelector('#resourceESignPages');
  if (!pages) return;
  const pdfjsLib = await loadResourcePdfJs();
  const pdf = await pdfjsLib.getDocument({ data: await blob.arrayBuffer() }).promise;
  if (token !== resourceESignRenderToken) return;
  pages.innerHTML = '';

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    if (token !== resourceESignRenderToken) return;
    const page = await pdf.getPage(pageNumber);
    const baseViewport = page.getViewport({ scale: 1 });
    const availableWidth = Math.max(280, (pages.clientWidth || 760) - 28);
    const scale = Math.min(2, availableWidth / baseViewport.width);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.floor(viewport.width * ratio);
    canvas.height = Math.floor(viewport.height * ratio);
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    const context = canvas.getContext('2d');
    context.setTransform(ratio, 0, 0, ratio, 0, 0);

    const pageWrap = document.createElement('div');
    pageWrap.className = 'resource-esign-page';
    pageWrap.dataset.pageNumber = String(pageNumber);
    if (pageNumber === pdf.numPages) pageWrap.dataset.lastPage = 'true';
    const pageLabel = document.createElement('div');
    pageLabel.className = 'resource-esign-page-label';
    pageLabel.textContent = `Page ${pageNumber} of ${pdf.numPages}`;
    pageWrap.append(pageLabel, canvas);
    pages.appendChild(pageWrap);

    await page.render({ canvasContext: context, viewport }).promise;
  }

  requestAnimationFrame(() => updateResourceESignScrollGate(modal));
}

function getResourceDownloadName(resource = {}) {
  const rawName = resource.fileName || resource.documentName || 'PoolPro_E-Sign_Document.pdf';
  return rawName.toLowerCase().endsWith('.pdf') ? rawName : `${rawName}.pdf`;
}

function downloadCurrentResourceESignPdf() {
  const modal = document.getElementById('resourceESignModal');
  const resource = resourcesData.find((item) => item.id === modal?.dataset.resourceId) || {};
  if (!currentResourceESignObjectUrl) return;
  const link = document.createElement('a');
  link.href = currentResourceESignObjectUrl;
  link.download = getResourceDownloadName(resource);
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function getResourcePdfFullscreenModal() {
  let modal = document.getElementById('resourcePdfFullscreenModal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'resourcePdfFullscreenModal';
  modal.className = 'resource-pdf-fullscreen-modal';
  modal.setAttribute('aria-hidden', 'true');
  modal.innerHTML = `
    <div class="resource-pdf-fullscreen-dialog" role="dialog" aria-modal="true" aria-labelledby="resourcePdfFullscreenTitle">
      <div class="resource-pdf-fullscreen-header">
        <h2 id="resourcePdfFullscreenTitle">Document</h2>
        <button type="button" class="resource-pdf-fullscreen-close" aria-label="Close">&times;</button>
      </div>
      <div class="resource-pdf-fullscreen-scroll">
        <div id="resourcePdfFullscreenPages" class="resource-pdf-fullscreen-pages"></div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  modal.addEventListener('click', (event) => {
    if (event.target === modal) closeResourcePdfFullscreenViewer();
  });
  modal.querySelector('.resource-pdf-fullscreen-close')?.addEventListener('click', closeResourcePdfFullscreenViewer);
  return modal;
}

async function renderResourcePdfFullscreen(modal, blob, token) {
  const pages = modal.querySelector('#resourcePdfFullscreenPages');
  if (!pages || !blob) return;
  const pdfjsLib = await loadResourcePdfJs();
  const pdf = await pdfjsLib.getDocument({ data: await blob.arrayBuffer() }).promise;
  if (token !== resourcePdfFullscreenRenderToken) return;
  pages.innerHTML = '';

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    if (token !== resourcePdfFullscreenRenderToken) return;
    const page = await pdf.getPage(pageNumber);
    const baseViewport = page.getViewport({ scale: 1 });
    const availableWidth = Math.max(260, (pages.clientWidth || window.innerWidth || 760) - 24);
    const scale = Math.min(3, availableWidth / baseViewport.width);
    const viewport = page.getViewport({ scale });
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width * ratio);
    canvas.height = Math.floor(viewport.height * ratio);
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    const context = canvas.getContext('2d');
    context.setTransform(ratio, 0, 0, ratio, 0, 0);

    const pageWrap = document.createElement('div');
    pageWrap.className = 'resource-pdf-fullscreen-page';
    const pageLabel = document.createElement('div');
    pageLabel.className = 'resource-pdf-fullscreen-page-label';
    pageLabel.textContent = `Page ${pageNumber} of ${pdf.numPages}`;
    pageWrap.append(pageLabel, canvas);
    pages.appendChild(pageWrap);

    await page.render({ canvasContext: context, viewport }).promise;
  }
}

async function openResourceESignFullscreenViewer() {
  if (!currentResourceESignPdfBlob) return;
  const signModal = document.getElementById('resourceESignModal');
  const resource = resourcesData.find((item) => item.id === signModal?.dataset.resourceId) || {};
  const modal = getResourcePdfFullscreenModal();
  const title = modal.querySelector('#resourcePdfFullscreenTitle');
  const pages = modal.querySelector('#resourcePdfFullscreenPages');
  if (title) title.textContent = resource.documentName || resource.fileName || 'Document';
  if (pages) pages.innerHTML = '<div class="resource-esign-loading">Loading enlarged PDF...</div>';
  openPoolProModal(modal);
  modal.setAttribute('aria-hidden', 'false');
  document.body.classList.add('resource-pdf-fullscreen-open');
  const token = resourcePdfFullscreenRenderToken + 1;
  resourcePdfFullscreenRenderToken = token;
  try {
    await renderResourcePdfFullscreen(modal, currentResourceESignPdfBlob, token);
  } catch (err) {
    console.error('[PoolPro] Unable to render enlarged E-Sign PDF:', err);
    if (pages) pages.innerHTML = '<div class="resource-esign-loading error">Unable to enlarge this PDF.</div>';
  }
}

function closeResourcePdfFullscreenViewer() {
  const modal = document.getElementById('resourcePdfFullscreenModal');
  if (!modal) return;
  resourcePdfFullscreenRenderToken += 1;
  closePoolProModal(modal);
  modal.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('resource-pdf-fullscreen-open');
  setTimeout(() => {
    if (!modal.classList.contains('visible')) {
      const pages = modal.querySelector('#resourcePdfFullscreenPages');
      if (pages) pages.innerHTML = '';
      document.getElementById('resourceESignModal')?.focus?.();
    }
  }, 300);
}

async function openResourceESignModal(resource, resolvedUrl, options = {}) {
  const modal = getResourceESignModal();
  const token = resourceESignRenderToken + 1;
  resourceESignRenderToken = token;
  resetResourceESignModal(modal, resource, options);
  openPoolProModal(modal);
  modal.setAttribute('aria-hidden', 'false');
  document.body.classList.add('resource-esign-open');

  if (currentResourceESignObjectUrl) {
    URL.revokeObjectURL(currentResourceESignObjectUrl);
    currentResourceESignObjectUrl = '';
  }
  currentResourceESignPdfBlob = null;

  try {
    const blob = await getResourceBlob(resource, resolvedUrl);
    const pdfBlob = blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
    if (token !== resourceESignRenderToken) return;
    currentResourceESignPdfBlob = pdfBlob;
    currentResourceESignObjectUrl = URL.createObjectURL(pdfBlob);
    const downloadBtn = modal.querySelector('#resourceESignDownloadBtn');
    if (downloadBtn) downloadBtn.disabled = false;
    await renderResourceESignPdf(modal, pdfBlob, token);
  } catch (err) {
    console.error('[PoolPro] Unable to render E-Sign PDF:', err);
    const pages = modal.querySelector('#resourceESignPages');
    if (pages) pages.innerHTML = '<div class="resource-esign-loading error">Unable to load this PDF for signing.</div>';
    setResourceESignMessage(modal, err?.message || 'Unable to load this PDF for signing.', true);
  }
}

function closeResourceESignModal() {
  const modal = document.getElementById('resourceESignModal');
  if (!modal) return;
  closeResourcePdfFullscreenViewer();
  resourceESignRenderToken += 1;
  closePoolProModal(modal);
  modal.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('resource-esign-open');
  if (currentResourceESignObjectUrl) {
    URL.revokeObjectURL(currentResourceESignObjectUrl);
    currentResourceESignObjectUrl = '';
  }
  currentResourceESignPdfBlob = null;
}

async function handleResourceESignSubmit(event) {
  event.preventDefault();
  const modal = document.getElementById('resourceESignModal');
  const resource = resourcesData.find((item) => item.id === modal?.dataset.resourceId);
  const checkbox = modal?.querySelector('#resourceESignCheckbox');
  const signatureInput = modal?.querySelector('#resourceESignSignatureInput');
  const signatureName = signatureInput?.value.trim() || '';
  const context = getResourceESignContext();
  if (!modal || !resource) return;
  if (modal.dataset.scrollUnlocked !== 'true') {
    setResourceESignMessage(modal, 'Scroll to the top of the last page before acknowledging this policy.', true);
    return;
  }
  if (!checkbox?.checked) {
    setResourceESignMessage(modal, 'Check the acknowledgment box to sign this document.', true);
    return;
  }
  if (!signatureName) {
    setResourceESignMessage(modal, 'Type your account name to sign this document.', true);
    return;
  }
  if (context.displayName && normalizeESignText(signatureName) !== normalizeESignText(context.displayName)) {
    setResourceESignMessage(modal, `Your signature must match "${context.displayName}". Capitalization does not matter.`, true);
    return;
  }

  const submitBtn = modal.querySelector('#resourceESignSubmitBtn');
  try {
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';
    }
    setResourceESignMessage(modal, 'Saving your signed acknowledgment...');
    await setDoc(doc(db, 'resourcesDocuments', resource.id, 'eSignatures', getResourceESignSignatureId(context)), {
      resourceId: resource.id,
      resourceName: resource.documentName || resource.fileName || '',
      resourceFileName: resource.fileName || '',
      resourceUploadDate: resource.uploadDate || '',
      signatureName,
      displayName: context.displayName || '',
      firstName: context.firstName || '',
      lastName: context.lastName || '',
      email: context.email || '',
      username: context.username || '',
      employeeId: context.employeeId || '',
      role: context.role || '',
      acceptanceMethod: 'typed-signature-checkbox',
      acknowledged: true,
      signedAt: serverTimestamp(),
      signedAtIso: new Date().toISOString(),
      signedPath: window.location.pathname,
      signedUrl: window.location.href,
      userAgent: navigator.userAgent,
    }, { merge: true });
    setResourceESignMessage(modal, 'Signed acknowledgment saved.', false);
    setTimeout(closeResourceESignModal, 650);
  } catch (err) {
    console.error('[PoolPro] Unable to save E-Sign signature:', err);
    setResourceESignMessage(modal, err?.message || 'Unable to save your signature. Please try again.', true);
  } finally {
    if (submitBtn) {
      submitBtn.textContent = 'Sign Document';
      syncResourceESignSubmitState(modal);
    }
  }
}

function isFirebaseStorageCorsError(err) {
  const message = `${err?.code || ''} ${err?.message || ''}`.toLowerCase();
  return message.includes('cors')
    || message.includes('xmlhttprequest')
    || message.includes('preflight')
    || message.includes('net::err_failed')
    || message.includes('firebase storage upload timed out');
}

function isResourceStorageMarkedBlocked() {
  try {
    return sessionStorage.getItem(RESOURCE_STORAGE_BLOCKED_SESSION_KEY) === 'true';
  } catch (err) {
    return false;
  }
}

function markResourceStorageBlocked() {
  try {
    sessionStorage.setItem(RESOURCE_STORAGE_BLOCKED_SESSION_KEY, 'true');
  } catch (err) {
    // Non-critical: uploads can still fall back for this request.
  }
}

function shouldAttemptResourceStorageRequest() {
  return !RESOURCE_USE_FIRESTORE_UPLOADS && !isResourceStorageMarkedBlocked();
}

async function deleteResourceFileChunks(resourceId) {
  if (!resourceId) return;
  const chunksSnap = await getDocs(collection(db, 'resourcesDocuments', resourceId, 'fileChunks'));
  const chunkRefs = chunksSnap.docs.map((docSnap) => docSnap.ref);
  for (let i = 0; i < chunkRefs.length; i += 400) {
    const batch = writeBatch(db);
    chunkRefs.slice(i, i + 400).forEach((chunkRef) => batch.delete(chunkRef));
    await batch.commit();
  }
}

async function storeResourceFileInFirestoreChunks(file, resourceId, safeName) {
  if (!resourceId) throw new Error('Resource upload could not be prepared. Try again.');
  if (file.size > RESOURCE_FIRESTORE_MAX_FILE_SIZE) {
    throw new Error('This file is too large for PoolPro resource uploads. Use a website link, or apply Firebase Storage CORS and try again.');
  }

  const dataUrl = await readFileAsDataURL(file);
  const [prefix, encoded = ''] = dataUrl.split(',');
  const chunks = [];
  for (let i = 0; i < encoded.length; i += RESOURCE_FIRESTORE_CHUNK_SIZE) {
    chunks.push(encoded.slice(i, i + RESOURCE_FIRESTORE_CHUNK_SIZE));
  }

  await deleteResourceFileChunks(resourceId);
  for (let i = 0; i < chunks.length; i += 400) {
    const batch = writeBatch(db);
    chunks.slice(i, i + 400).forEach((chunk, offset) => {
      const index = i + offset;
      const chunkId = String(index).padStart(4, '0');
      batch.set(doc(db, 'resourcesDocuments', resourceId, 'fileChunks', chunkId), {
        index,
        data: chunk,
      });
    });
    await batch.commit();
  }

  return {
    storagePath: '',
    fileUrl: `${FIRESTORE_RESOURCE_STORAGE}:${resourceId}`,
    fileName: file.name || safeName,
    storageType: FIRESTORE_RESOURCE_STORAGE,
    contentType: file.type || 'application/octet-stream',
    fileSize: file.size || 0,
    chunkCount: chunks.length,
    dataUrlPrefix: prefix,
  };
}

async function getFirestoreResourceDataUrl(resourceId) {
  const resource = resourcesData.find((item) => item.id === resourceId);
  if (!resource) throw new Error('Resource metadata was not found.');
  const chunksSnap = await getDocs(collection(db, 'resourcesDocuments', resourceId, 'fileChunks'));
  const chunks = chunksSnap.docs
    .map((docSnap) => ({ id: docSnap.id, ...(docSnap.data() || {}) }))
    .sort((a, b) => Number(a.index ?? a.id) - Number(b.index ?? b.id))
    .map((chunk) => chunk.data || '');
  if (!chunks.length) throw new Error('Resource file chunks were not found.');
  const prefix = resource.dataUrlPrefix || `data:${resource.contentType || 'application/octet-stream'};base64`;
  return `${prefix},${chunks.join('')}`;
}

async function uploadResourceFile(file, resourceId) {
  const safeName = `${Date.now()}_${String(file.name || 'resource').replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  if (!shouldAttemptResourceStorageRequest()) {
    return storeResourceFileInFirestoreChunks(file, resourceId, safeName);
  }

  const path = `resources/${safeName}`;
  const storage = getResourceStorage();
  const refObj = storageRef(storage, path);
  try {
    await Promise.race([
      uploadBytes(refObj, file, { contentType: file.type || 'application/octet-stream' }),
      timeoutAfter(RESOURCE_STORAGE_UPLOAD_TIMEOUT_MS, 'Firebase Storage upload'),
    ]);
    const fileUrl = await Promise.race([
      getDownloadURL(refObj),
      timeoutAfter(RESOURCE_STORAGE_URL_TIMEOUT_MS, 'Firebase Storage download URL'),
    ]);
    return {
      storagePath: path,
      fileUrl,
      fileName: file.name || safeName,
      storageType: 'storage',
      contentType: file.type || 'application/octet-stream',
      fileSize: file.size || 0,
      chunkCount: 0,
      dataUrlPrefix: '',
    };
  } catch (err) {
    console.warn('[PoolPro] Storage upload failed for resource.', err);
    const isCorsBlocked = isFirebaseStorageCorsError(err);
    if (isCorsBlocked) markResourceStorageBlocked();
    const corsHint = isCorsBlocked
      ? ' Storage CORS is still blocked, so PoolPro saved this file through its Firestore fallback.'
      : ' Firebase Storage failed, so PoolPro saved this file through its Firestore fallback.';
    console.warn(`[PoolPro]${corsHint}`);
    return storeResourceFileInFirestoreChunks(file, resourceId, safeName);
  }
}

async function deleteResourceRecord(item) {
  if (!canManageResources() || !item?.id) return;
  try {
    await deleteResourceBackingFile(item);
    await deleteDoc(doc(db, 'resourcesDocuments', item.id));
    await loadResourcesDocuments();
    if (resourceEditingId === item.id) clearResourceForm();
  } catch (err) {
    console.error('[PoolPro] Unable to remove resource:', err);
    alert('Unable to remove this document right now.');
  }
}

async function deleteResourceBackingFile(item) {
  if (!item) return;
  if (item.storagePath && shouldAttemptResourceStorageRequest()) {
    await deleteObject(storageRef(getResourceStorage(), item.storagePath)).catch(() => {});
  }
  if (item.storageType === FIRESTORE_RESOURCE_STORAGE || item.fileUrl?.startsWith(`${FIRESTORE_RESOURCE_STORAGE}:`)) {
    await deleteResourceFileChunks(item.id).catch(() => {});
  }
}

function withResourceLoadTimeout(promise) {
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      window.setTimeout(() => reject(new Error('Resource list request timed out.')), RESOURCE_DOCUMENTS_LOAD_TIMEOUT_MS);
    }),
  ]);
}

function getCacheableResourceRecord(item = {}) {
  const normalized = normalizeResourceRecord(item, item.id || '');
  return {
    id: normalized.id,
    documentName: normalized.documentName,
    uploadDate: normalized.uploadDate,
    description: normalized.description,
    market: normalized.market,
    pool: normalized.pool,
    fileUrl: normalized.fileUrl.startsWith('data:') ? '' : normalized.fileUrl,
    fileName: normalized.fileName,
    storagePath: normalized.storagePath,
    storageType: normalized.storageType,
    contentType: normalized.contentType,
    fileSize: normalized.fileSize,
    chunkCount: normalized.chunkCount,
    dataUrlPrefix: normalized.dataUrlPrefix,
    resourceType: normalized.resourceType,
    sortDate: normalized.sortDate,
  };
}

function cacheResourcesDocuments(records = resourcesData) {
  const cacheable = (records || []).map(getCacheableResourceRecord).filter((item) => item.id || item.documentName);
  if (!cacheable.length) return;
  try {
    localStorage.setItem(RESOURCE_DOCUMENTS_CACHE_KEY, JSON.stringify(cacheable));
  } catch (err) {
    console.warn('[PoolPro] Resource cache could not be saved:', err);
  }
}

function loadCachedResourcesDocuments() {
  try {
    const cached = JSON.parse(localStorage.getItem(RESOURCE_DOCUMENTS_CACHE_KEY) || '[]');
    if (!Array.isArray(cached)) return [];
    return cached
      .map((item) => normalizeResourceRecord(item, item.id || ''))
      .filter((item) => item.id || item.documentName);
  } catch (_) {
    return [];
  }
}

async function loadResourcesDocuments({ force = false } = {}) {
  if (resourcesDocumentsLoadPromise && !force) return resourcesDocumentsLoadPromise;

  resourcesDocumentsLoadPromise = (async () => {
    resourcesDocumentsLoading = true;
    resourcesDocumentsLoadError = '';

    const cached = loadCachedResourcesDocuments();
    if (cached.length && !resourcesData.length) {
      resourcesData = cached;
    }

    renderResourcesPageTable();
    try {
      const snap = await withResourceLoadTimeout(getDocs(collection(db, 'resourcesDocuments')));
      resourcesData = snap.docs.map((docSnap) => normalizeResourceRecord(docSnap.data(), docSnap.id));
      cacheResourcesDocuments(resourcesData);
    } catch (err) {
      console.error('[PoolPro] Error loading resources:', err);
      resourcesDocumentsLoadError = cached.length
        ? 'Unable to refresh resources right now. Showing saved resources when available.'
        : 'Unable to load resources right now. Check the connection and refresh this page.';
      if (!resourcesData.length) {
        resourcesData = cached;
      }
    } finally {
      resourcesDocumentsLoading = false;
      renderResourcesPageTable();
      resourcesDocumentsLoadPromise = null;
    }
  })();

  return resourcesDocumentsLoadPromise;
}

function setupResourcesPageFilters() {
  const marketFilter = document.getElementById('resourcesMarketFilter');
  const poolFilter = document.getElementById('resourcesPoolFilter');
  if (!marketFilter || !poolFilter) return;

  marketFilter.value = 'all';
  poolFilter.value = 'all';
  resourcePageMarketFilter = 'all';
  resourcePagePoolFilter = 'all';

  const sortSelect = document.getElementById('resourcesSortOrder');
  if (sortSelect) {
    sortSelect.value = 'recent';
    resourcePageSortOrder = 'recent';
    sortSelect.addEventListener('change', () => {
      resourcePageSortOrder = sortSelect.value === 'oldest' ? 'oldest' : 'recent';
      resourcePageNumber = 1;
      renderResourcesPageTable();
    });
  }

  marketFilter.addEventListener('change', () => {
    resourcePageMarketFilter = marketFilter.value || 'all';
    resourcePagePoolFilter = 'all';
    resourcePageNumber = 1;
    populateResourcePoolOptions(poolFilter, resourcePageMarketFilter, true);
    poolFilter.value = 'all';
    renderResourcesPageTable();
  });

  poolFilter.addEventListener('change', () => {
    resourcePagePoolFilter = poolFilter.value || 'all';
    resourcePageNumber = 1;
    renderResourcesPageTable();
  });
}

function setupResourcesSettingsUI() {
  ensureResourceSettingsUi();
  const sourceSelect = document.getElementById('resourceSourceTypeSelect');
  const fileInput = document.getElementById('resourceFileInput');
  const linkInput = document.getElementById('resourceLinkInput');
  const poolInput = document.getElementById('resourcePoolInput');
  const addBtn = document.getElementById('resourceAddBtn');
  const signeesBtn = document.getElementById('resourceSigneesBtn');
  const deleteBtn = document.getElementById('resourceDeleteBtn');
  const deleteAllBtn = document.getElementById('resourceDeleteAllBtn');

  if (!sourceSelect || !fileInput || !linkInput || !poolInput || !addBtn || !signeesBtn || !deleteBtn || !deleteAllBtn) return;
  if (!canManageResources()) return;
  if (addBtn.dataset.bound === 'true') return;
  addBtn.dataset.bound = 'true';

  setResourceSourceType(resourceSourceType);
  sourceSelect.addEventListener('change', () => {
    setResourceSourceType(sourceSelect.value);
  });

  fileInput.addEventListener('change', () => {
    pendingResourceFile = fileInput.files?.[0] || null;
  });

  setupResourceOverlay();

  signeesBtn.addEventListener('click', () => {
    if (!canManageResources()) return;
    const resource = resourcesData.find((item) => item.id === resourceEditingId);
    if (resource) openResourceSigneesModal(resource);
  });

  addBtn.addEventListener('click', async () => {
    if (!canManageResources()) {
      alert('Only supervisors can add or change resources.');
      return;
    }
    const documentName = document.getElementById('resourceDocumentNameInput')?.value.trim() || '';
    const description = document.getElementById('resourceDescriptionInput')?.value.trim() || '';
    const pool = poolInput.value || '';
    const market = getPoolMarket(pool);
    const mode = sourceSelect.value === RESOURCE_TYPE_LINK
      ? RESOURCE_TYPE_LINK
      : sourceSelect.value === RESOURCE_TYPE_ESIGN_PDF
        ? RESOURCE_TYPE_ESIGN_PDF
        : RESOURCE_TYPE_FILE;
    const normalizedLink = normalizeResourceLink(linkInput.value);

    if (!documentName || !description || !pool) {
      alert('Document Name, Description, and Facility are required.');
      return;
    }

    const existing = resourceEditingId
      ? resourcesData.find((item) => item.id === resourceEditingId)
      : null;
    const switchingLinkToFile = existing?.resourceType === RESOURCE_TYPE_LINK && mode !== RESOURCE_TYPE_LINK;
    const existingIsCompatibleESignPdf = mode === RESOURCE_TYPE_ESIGN_PDF && existing && isPdfResourceFile(existing);
    if (mode !== RESOURCE_TYPE_LINK && (!existing || switchingLinkToFile) && !pendingResourceFile) {
      alert('Choose a file before adding a resource.');
      return;
    }
    if (mode === RESOURCE_TYPE_LINK && !normalizedLink) {
      alert('Enter a valid website link before adding a resource.');
      return;
    }
    if (mode === RESOURCE_TYPE_ESIGN_PDF && pendingResourceFile && !isPdfResourceFile(pendingResourceFile)) {
      alert('E-Sign PDF resources must use a PDF file.');
      return;
    }
    if (mode === RESOURCE_TYPE_ESIGN_PDF && !pendingResourceFile && !existingIsCompatibleESignPdf) {
      alert('Choose a PDF file before saving an E-Sign PDF resource.');
      return;
    }

    try {
      addBtn.disabled = true;
      addBtn.textContent = resourceEditingId ? 'Saving...' : 'Adding...';
      const targetRef = resourceEditingId
        ? doc(db, 'resourcesDocuments', resourceEditingId)
        : doc(collection(db, 'resourcesDocuments'));
      const targetId = targetRef.id;
      let fileMeta = existing ? {
        fileUrl: existing.fileUrl,
        fileName: existing.fileName,
        storagePath: existing.storagePath,
        storageType: existing.storageType,
        contentType: existing.contentType,
        fileSize: existing.fileSize,
        chunkCount: existing.chunkCount,
        dataUrlPrefix: existing.dataUrlPrefix,
      } : null;

      if (mode === RESOURCE_TYPE_LINK) {
        if (existing) await deleteResourceBackingFile(existing);
        fileMeta = {
          fileUrl: normalizedLink,
          fileName: '',
          storagePath: '',
          storageType: 'link',
          contentType: '',
          fileSize: 0,
          chunkCount: 0,
          dataUrlPrefix: '',
        };
      } else if (pendingResourceFile) {
        const oldStoragePath = existing?.storagePath || '';
        const hadChunkedFile = !!existing
          && (existing.storageType === FIRESTORE_RESOURCE_STORAGE
            || existing.fileUrl?.startsWith(`${FIRESTORE_RESOURCE_STORAGE}:`));
        if (hadChunkedFile) {
          await deleteResourceFileChunks(existing.id).catch(() => {});
        }
        fileMeta = await uploadResourceFile(pendingResourceFile, targetId);
        if (oldStoragePath && oldStoragePath !== fileMeta.storagePath && shouldAttemptResourceStorageRequest()) {
          await deleteObject(storageRef(getResourceStorage(), oldStoragePath)).catch(() => {});
        }
      }

      const uploadTimestampMs = Date.now();
      const isNewResourceValue = mode === RESOURCE_TYPE_LINK
        ? normalizedLink !== existing?.fileUrl
        : !!pendingResourceFile || !existing;
      const uploadDate = isNewResourceValue
        ? new Date(uploadTimestampMs).toISOString().slice(0, 10)
        : existing?.uploadDate
          || (existing?.uploadedAt?.toDate ? existing.uploadedAt.toDate().toISOString().slice(0, 10) : '')
          || new Date(uploadTimestampMs).toISOString().slice(0, 10);
      const sortDate = isNewResourceValue
        ? uploadTimestampMs
        : existing?.sortDate || uploadTimestampMs;

      const payload = normalizeResourceRecord({
        documentName,
        uploadDate,
        description,
        market,
        pool,
        fileUrl: fileMeta?.fileUrl || '',
        fileName: fileMeta?.fileName || '',
        storagePath: fileMeta?.storagePath || '',
        storageType: fileMeta?.storageType || '',
        contentType: fileMeta?.contentType || '',
        fileSize: fileMeta?.fileSize || 0,
        chunkCount: fileMeta?.chunkCount || 0,
        dataUrlPrefix: fileMeta?.dataUrlPrefix || '',
        resourceType: mode,
        sortDate,
        uploadedAt: isNewResourceValue ? null : existing?.uploadedAt || null,
      }, resourceEditingId);

      await setDoc(targetRef, {
        documentName: payload.documentName,
        description: payload.description,
        market: payload.market,
        pool: payload.pool,
        fileUrl: payload.fileUrl,
        fileName: payload.fileName,
        storagePath: payload.storagePath,
        storageType: payload.storageType,
        contentType: payload.contentType,
        fileSize: payload.fileSize,
        chunkCount: payload.chunkCount,
        dataUrlPrefix: payload.dataUrlPrefix,
        resourceType: payload.resourceType,
        sortDate: payload.sortDate,
        uploadDate: payload.uploadDate,
        uploadedAt: isNewResourceValue ? serverTimestamp() : existing?.uploadedAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      }, { merge: true });

      await loadResourcesDocuments();
      if (resourceTableEditable && resourceEditingId) {
        const savedId = targetId;
        resourceEditingId = savedId;
        const savedResource = resourcesData.find((item) => item.id === savedId);
        if (savedResource) populateResourceForm(savedResource);
      } else {
        clearResourceForm();
      }
    } catch (err) {
      console.error('[PoolPro] Unable to save resource:', err);
      alert(err?.message || 'Unable to save this document right now.');
    } finally {
      addBtn.disabled = false;
      syncResourceActionButtons();
    }
  });

  deleteBtn.addEventListener('click', async () => {
    if (!canManageResources() || !resourceEditingId) return;
    const selected = resourcesData.find((item) => item.id === resourceEditingId);
    if (!selected) return;
    if (!(await showPoolProConfirmation({ title: 'Remove Document', message: `Remove "${selected.documentName || selected.fileName || 'this document'}"?`, confirmText: 'Remove' }))) return;
    await deleteResourceRecord(selected);
    clearResourceForm();
  });

  deleteAllBtn.addEventListener('click', async () => {
    if (!canManageResources()) return;
    if (!resourcesData.length) {
      alert('There are no files to delete.');
      return;
    }
    if (!(await showPoolProConfirmation({ title: 'Delete All Resources', message: 'Delete all uploaded files and resource records? This cannot be undone.', confirmText: 'Delete All' }))) return;

    try {
      const removals = resourcesData.map(async (item) => {
        await deleteResourceBackingFile(item);
        await deleteDoc(doc(db, 'resourcesDocuments', item.id));
      });
      await Promise.all(removals);
      clearResourceForm();
      await loadResourcesDocuments();
    } catch (err) {
      console.error('[PoolPro] Unable to delete all resource files:', err);
      alert('Unable to delete all files right now.');
    }
  });
}

function setupSettingsAccordions() {
  normalizeNestedSettingsSections();
  const sections = Array.from(document.querySelectorAll('#settingsModal .settings-section'));

  sections.forEach((section) => {
    const title = section.querySelector(':scope > h3, :scope > #sanitationMethodsSection > h3');
    if (!title || section.dataset.accordionReady === 'true') return;
    const titleContainer = title.parentElement === section ? section : title.parentElement;

    const content = document.createElement('div');
    content.className = 'settings-section-body';
    const contentInner = document.createElement('div');
    contentInner.className = 'settings-section-body-inner';

    Array.from(titleContainer.children).forEach((child) => {
      if (child !== title) contentInner.appendChild(child);
    });

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'settings-section-toggle';
    button.innerHTML = `<span class="settings-section-title">${title.textContent}</span><span class="settings-section-caret">▾</span>`;

    // Title (and the description right under it) float at the top while the section scrolls by
    const head = document.createElement('div');
    head.className = 'settings-section-head';
    head.appendChild(button);
    const description = contentInner.firstElementChild;
    if (description?.matches('p.section-subtitle')) head.appendChild(description);

    title.replaceWith(head);
    content.appendChild(contentInner);
    titleContainer.appendChild(content);
    section.classList.add('collapsed');
    section.dataset.accordionReady = 'true';

    button.addEventListener('click', () => {
      const isCollapsed = section.classList.contains('collapsed');
      section.classList.toggle('collapsed', !isCollapsed);
    });
  });
}

function normalizeNestedSettingsSections() {
  const modalContent = document.querySelector('#settingsModal .settings-modal-content');
  if (!modalContent) return;

  let moved = true;
  while (moved) {
    moved = false;
    const nestedSections = Array.from(modalContent.querySelectorAll('.settings-section .settings-section'));
    nestedSections.reverse().forEach((nested) => {
      const parent = nested.parentElement?.closest('.settings-section');
      if (!parent) return;
      parent.insertAdjacentElement('afterend', nested);
      moved = true;
    });
  }
}

// ============================================================
// SANITATION METHODS
// ============================================================

// Saved selections: poolId → 'bleach' | 'granular'
let sanitationData = {};

async function loadSanitationMethods() {
  const container = document.getElementById('sanitationTablesContainer');
  if (!container) return;

  if (!poolsCacheAll.length) {
    setTimeout(loadSanitationMethods, 300);
    return;
  }

  try {
    const snap = await getDoc(doc(db, 'settings', 'sanitation'));
    sanitationData = snap.exists() ? (snap.data().pools || {}) : {};
  } catch (err) {
    console.error('[ChemLog] Error loading sanitation methods:', err);
    sanitationData = {};
  }

  renderSanitationTables(container);
}

function renderSanitationTables(container) {
  container.innerHTML = '';
  const groups = groupPoolsByMarket(poolsCache);
  if (!groups.length) {
    container.innerHTML = '<p style="color:#888;font-size:0.9rem;">No pools configured yet. Add pools in the Site Editor.</p>';
    return;
  }

  const rows = groups.flatMap(({ market, pools: mPools }) =>
    mPools.map((pool) => ({ market, pool }))
  );

  // Facility list matches the Pool Chemistry Log's facility selector (grouped by market),
  // narrowed to the chosen market
  const facilityGroups = groups.filter(({ market }) => sanitationMarketFilter === 'all' || market === sanitationMarketFilter);
  if (sanitationFacilityFilter !== 'all' &&
    !facilityGroups.some(({ pools: mPools }) => mPools.some((pool) => String(pool.id) === sanitationFacilityFilter))) {
    sanitationFacilityFilter = 'all';
  }

  const filterBar = document.createElement('div');
  filterBar.className = 'training-filter-bar sanitation-filter-bar';
  filterBar.innerHTML = `
    <span class="filter-by-label">Filter By:</span>
    <select id="sanitationMarketFilter" class="training-filter-select" aria-label="Filter sanitation methods by market">
      <option value="all">All Markets</option>
      ${groups.map(({ market }) => `<option value="${escapeHtml(market)}">${escapeHtml(market)}</option>`).join('')}
    </select>
    <select id="sanitationFacilityFilter" class="training-filter-select" aria-label="Filter sanitation methods by facility">
      <option value="all">All Facilities</option>
      ${facilityGroups.map(({ market, pools: mPools }) => `<optgroup label="${escapeHtml(market)}">${mPools.map((pool) => `<option value="${escapeHtml(String(pool.id))}">${escapeHtml(pool.name || pool.id)}</option>`).join('')}</optgroup>`).join('')}
    </select>
  `;
  container.appendChild(filterBar);

  const marketFilter = filterBar.querySelector('#sanitationMarketFilter');
  marketFilter.value = sanitationMarketFilter;
  marketFilter.addEventListener('change', () => {
    sanitationMarketFilter = marketFilter.value || 'all';
    renderSanitationTables(container);
  });
  const facilityFilter = filterBar.querySelector('#sanitationFacilityFilter');
  facilityFilter.value = sanitationFacilityFilter;
  facilityFilter.addEventListener('change', () => {
    sanitationFacilityFilter = facilityFilter.value || 'all';
    renderSanitationTables(container);
  });

  const controlsWrap = document.createElement('div');
  controlsWrap.className = 'toggle-btn sanitation-market-controls';
  controlsWrap.innerHTML = `
    <div class="sanitation-controls">
      <div class="sanitation-controls-thumb" style="transform:${sanitationEditing ? 'translateX(0%)' : 'translateX(100%)'}"></div>
      <button type="button" class="editAndSave${sanitationEditing ? ' active' : ''}" ${sanitationEditing ? 'disabled' : ''}>Edit</button>
      <button type="button" class="editAndSave${sanitationEditing ? '' : ' active'}" ${sanitationEditing ? '' : 'disabled'}>Save</button>
    </div>
  `;
  container.appendChild(controlsWrap);

  const tableWrap = document.createElement('div');
  tableWrap.className = 'sanitation-market-table-wrap sanitation-section';
  if (!sanitationEditing) tableWrap.classList.add('overlay-disabled');

  const table = document.createElement('table');
  table.className = 'sanitation-table sanitation-table--settings';
  table.innerHTML = '<thead><tr><th>Facility</th><th>Pool</th><th>Bleach</th><th>Granular</th><th>Tablet</th><th>No Changes</th></tr></thead>';
  const tbody = document.createElement('tbody');

  const filteredRows = rows.filter(({ market, pool }) =>
    (sanitationMarketFilter === 'all' || market === sanitationMarketFilter) &&
    (sanitationFacilityFilter === 'all' || String(pool.id) === sanitationFacilityFilter));

  filteredRows.forEach(({ market, pool }) => {
    const numPools = Math.max(1, Number(pool.numPools || pool.poolCount || 1));
    const poolLabels = Array.from({ length: numPools }, (_, i) =>
      i === 0 ? 'Pool 1 (Main)' : i === 1 ? 'Pool 2' : `Pool ${i + 1}`
    );

    poolLabels.forEach((poolLabel, poolIdx) => {
      const key = `${pool.id}::${poolIdx}`;
      const saved = sanitationData[key] || sanitationData[pool.id] || 'bleach';
      const tr = document.createElement('tr');

      if (poolIdx === 0) {
        const facilityTd = document.createElement('td');
        facilityTd.textContent = pool.name || pool.id;
        if (numPools > 1) facilityTd.rowSpan = numPools;
        tr.appendChild(facilityTd);
      }

      const poolTd = document.createElement('td');
      poolTd.textContent = poolLabel;
      tr.appendChild(poolTd);

      const methods = ['bleach', 'granular', 'tablet', 'off'];
      const cbs = methods.map((method) => {
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'market-filter-checkbox';
        cb.checked = saved === method;
        cb.disabled = !sanitationEditing;
        return cb;
      });

      const updateSelection = (method) => {
        sanitationData[key] = method;
        cbs.forEach((cb, i) => { cb.checked = methods[i] === method; });
      };

      cbs.forEach((cb, i) => {
        cb.addEventListener('change', () => { if (cb.checked) updateSelection(methods[i]); });
        const td = document.createElement('td');
        td.style.textAlign = 'center';
        td.appendChild(cb);
        tr.appendChild(td);
      });

      tbody.appendChild(tr);
    });
  });

  table.appendChild(tbody);
  tableWrap.appendChild(table);
  container.appendChild(tableWrap);
  wrapResponsiveTables(container);
  table.closest('.table-scroll-wrap')?.classList.add('sanitation-settings-scroll');

  const [editBtn, saveBtn] = controlsWrap.querySelectorAll('.editAndSave');
  editBtn?.addEventListener('click', () => {
    sanitationEditing = true;
    renderSanitationTables(container);
  });
  saveBtn?.addEventListener('click', async () => {
    try {
      await setDoc(doc(db, 'settings', 'sanitation'), { pools: sanitationData }, { merge: true });
    } catch (err) {
      console.error('[ChemLog] Error saving sanitation methods:', err);
    }
    sanitationEditing = false;
    renderSanitationTables(container);
  });
}

// Legacy stub — no longer needed but kept to avoid reference errors
function setupSanitationControls() {}

// ============================================================
// ============================================================
// EMPLOYEE TABLE — Section-level overlay with Edit/Save toggle
// ============================================================

// The Employees overlay starts below the table's header row, so only the employee rows are covered
function syncEmployeeOverlayTop() {
  const section = document.getElementById('employeeTableSection');
  const thead = section?.querySelector('table thead');
  if (!section || !thead || !section.getClientRects().length) return;
  const top = Math.max(0, thead.getBoundingClientRect().bottom - section.getBoundingClientRect().top);
  section.style.setProperty('--employee-overlay-top', `${Math.round(top)}px`);
}

function watchEmployeeOverlayTop() {
  const section = document.getElementById('employeeTableSection');
  if (!section || section.dataset.overlayTopWatched === 'true') return;
  section.dataset.overlayTopWatched = 'true';
  if (window.ResizeObserver) {
    const observer = new ResizeObserver(() => syncEmployeeOverlayTop());
    observer.observe(section);
    const thead = section.querySelector('table thead');
    if (thead) observer.observe(thead);
  }
  window.addEventListener('resize', syncEmployeeOverlayTop, { passive: true });
  syncEmployeeOverlayTop();
}

function setupEmployeeOverlay() {
  watchEmployeeOverlayTop();
  ensureEmployeeSettingsUi();
  const editBtn = document.getElementById('employeeEditBtn');
  const saveBtn = document.getElementById('employeeSaveBtn');
  if (!editBtn || !saveBtn) return;
  if (!editBtn.dataset.bound) {
    editBtn.dataset.bound = 'true';
    editBtn.addEventListener('click', () => setEmployeeTableEditable(true));
  }
  if (!saveBtn.dataset.bound) {
    saveBtn.dataset.bound = 'true';
    saveBtn.addEventListener('click', () => setEmployeeTableEditable(false));
  }
  if (!employeeTableEditable) {
    const section = document.getElementById('employeeTableSection');
    section?.classList.add('overlay-disabled');
  }
  setEmployeeTableEditable(employeeTableEditable);
}

function setSegmentedToggleThumb(container, activeSide) {
  if (!container) return;
  let thumb = container.querySelector('.sanitation-controls-thumb');
  if (!thumb) {
    thumb = document.createElement('div');
    thumb.className = 'sanitation-controls-thumb';
    container.prepend(thumb);
  }
  thumb.style.transform = activeSide === 'edit' ? 'translateX(0%)' : 'translateX(100%)';
}

// MARKET SECTION — Edit/Save toggle with overlay
// ============================================================

function setupMarketEditSave() {
  const editBtn = document.getElementById('marketEditBtn');
  const saveBtn = document.getElementById('marketSaveBtn');
  const section = document.getElementById('marketSection');
  if (!editBtn || !saveBtn || !section) return;
  const controls = editBtn.closest('.sanitation-controls');

  // Start in read-only mode
  section.classList.add('overlay-disabled');
  editBtn.classList.remove('active');
  saveBtn.classList.add('active');
  editBtn.disabled = false;
  saveBtn.disabled = true;
  setSegmentedToggleThumb(controls, 'save');

  editBtn.addEventListener('click', () => {
    section.classList.remove('overlay-disabled');
    editBtn.classList.add('active');
    saveBtn.classList.remove('active');
    editBtn.disabled = true;
    saveBtn.disabled = false;
    setSegmentedToggleThumb(controls, 'edit');
    section.querySelectorAll('.market-filter-checkbox').forEach(cb => { cb.disabled = false; });
  });

  saveBtn.addEventListener('click', () => {
    const selected = Array.from(section.querySelectorAll('.market-filter-checkbox:checked')).map(c => c.value);
    localStorage.setItem('chemlogMarkets', JSON.stringify(selected));
    applyMarketVisibilityChange();
    section.classList.add('overlay-disabled');
    saveBtn.classList.add('active');
    editBtn.classList.remove('active');
    saveBtn.disabled = true;
    editBtn.disabled = false;
    setSegmentedToggleThumb(controls, 'save');
    section.querySelectorAll('.market-filter-checkbox').forEach(cb => { cb.disabled = true; });
  });

  // Disable checkboxes initially
  section.querySelectorAll('.market-filter-checkbox').forEach(cb => { cb.disabled = true; });
}

// ============================================================
// DATA STORAGE — category export/delete
// ============================================================

const DATA_STORAGE_CATEGORIES = [
  { key: 'all', label: 'All' },
  { key: 'poolChemistry', label: 'Pool Chemistry Dashboard' },
  { key: 'operationalStatus', label: 'Operational Status' },
  { key: 'inventory', label: 'Inventory' },
  { key: 'cleanlinessReports', label: 'Opening and Closing Reports' },
  { key: 'inspectionReports', label: 'Inspection Reports' },
  { key: 'setPerformance', label: 'Audit Performance' },
  { key: 'auditingForms', label: 'Audits' },
  { key: 'trainingSchedule', label: 'Training Schedule' },
  { key: 'trainingCompletion', label: 'Training Completion' },
  { key: 'employees', label: 'Employees' },
  { key: 'resources', label: 'Resources' },
];

function populateDataStorageSelectors() {
  const options = DATA_STORAGE_CATEGORIES
    .map((category) => `<option value="${category.key}">${escapeHtml(category.label)}</option>`)
    .join('');
  ['dataExportCategorySelect', 'dataDeleteCategorySelect'].forEach((id) => {
    const select = document.getElementById(id);
    if (select && select.dataset.populated !== 'true') {
      select.innerHTML = options;
      select.dataset.populated = 'true';
    }
  });
}

function getDataStorageCategory(key) {
  return DATA_STORAGE_CATEGORIES.find((category) => category.key === key) || DATA_STORAGE_CATEGORIES[0];
}

function exportDateString(value) {
  const date = toDateObject(value);
  return date ? date.toISOString() : '';
}

function sanitizeExportValue(value) {
  if (value === undefined || value === null) return '';
  const date = toDateObject(value);
  if (date && (value instanceof Date || typeof value?.toDate === 'function')) return date.toISOString();
  if (Array.isArray(value)) return value.map(sanitizeNestedExportValue);
  if (typeof value === 'object') return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [key, formatExportPhoneField(key, sanitizeNestedExportValue(nested))])
  );
  return value;
}

function formatExportPhoneField(key, value) {
  return /phone/i.test(key) && (typeof value === 'string' || typeof value === 'number')
    ? formatPhoneDisplay(String(value))
    : value;
}

function sanitizeNestedExportValue(value) {
  if (value === undefined || value === null) return '';
  const date = toDateObject(value);
  if (date && (value instanceof Date || typeof value?.toDate === 'function')) return date.toISOString();
  if (Array.isArray(value)) return value.map(sanitizeNestedExportValue);
  if (typeof value === 'object') return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [key, formatExportPhoneField(key, sanitizeNestedExportValue(nested))])
  );
  return value;
}

function normalizeExportRecord(data = {}, id = '') {
  const record = id ? { id } : {};
  Object.entries(data || {}).forEach(([key, value]) => {
    if (key === 'id' && record.id) return;
    let safeValue = sanitizeExportValue(value);
    // Spreadsheet phone numbers read (XXX) XXX-XXXX
    if (/phone/i.test(key) && (typeof safeValue === 'string' || typeof safeValue === 'number')) {
      safeValue = formatPhoneDisplay(String(safeValue));
    }
    record[key] = (Array.isArray(safeValue) || (safeValue && typeof safeValue === 'object'))
      ? JSON.stringify(safeValue)
      : safeValue;
  });
  return record;
}

function summarizeReportRecord(data = {}, id = '') {
  return {
    id,
    timestamp: exportDateString(data.timestamp || data.submittedAtIso || data.createdAt),
    facility: data.pool || data.facilityName || data.poolName || data.poolLocation || '',
    respondent: getSubmissionRespondentName(data),
    email: getSubmissionRespondentEmail(data) || data.employeeId || '',
    type: data.type || data.formType || '',
  };
}

async function getCollectionExportRows(collectionName, projector = normalizeExportRecord) {
  const snap = await getDocs(collection(db, collectionName));
  return snap.docs
    .map((docSnap) => projector(docSnap.data() || {}, docSnap.id))
    .sort((a, b) => String(b.timestamp || b.signedUpAt || '').localeCompare(String(a.timestamp || a.signedUpAt || '')));
}

async function getSettingsArrayExportRows(docId, fieldName) {
  const snap = await getDoc(doc(db, 'settings', docId));
  if (!snap.exists()) return [];
  const rows = snap.data()?.[fieldName];
  if (!Array.isArray(rows)) return [];
  return rows.map((row, index) => normalizeExportRecord({ rowNumber: index + 1, ...(row || {}) }));
}

async function getSettingsDocExportRows(docId) {
  const snap = await getDoc(doc(db, 'settings', docId));
  return snap.exists() ? [normalizeExportRecord(snap.data() || {}, docId)] : [];
}

async function getDataStorageExportSheets(categoryKey) {
  const selectedKeys = categoryKey === 'all'
    ? DATA_STORAGE_CATEGORIES.filter((category) => category.key !== 'all').map((category) => category.key)
    : [categoryKey];
  const sheets = [];

  for (const key of selectedKeys) {
    if (key === 'poolChemistry') {
      sheets.push({ name: 'Pool Chemistry', rows: await getCollectionExportRows('poolSubmissions') });
    } else if (key === 'operationalStatus') {
      sheets.push({ name: 'Operational Status', rows: await getCollectionExportRows('operationalStatusLogs') });
    } else if (key === 'inventory') {
      sheets.push({ name: 'Inventory', rows: await getCollectionExportRows('inventorySubmissions') });
    } else if (key === 'cleanlinessReports') {
      sheets.push({ name: 'Opening and Closing Reports', rows: await getCollectionExportRows('dutySubmissions', summarizeReportRecord) });
    } else if (key === 'inspectionReports') {
      sheets.push({ name: 'Chemical Inventory Logs', rows: await getCollectionExportRows('managerialReports', summarizeReportRecord) });
      sheets.push({ name: 'DES Pre-Inspections', rows: await getCollectionExportRows('desPreInspections', summarizeReportRecord) });
    } else if (key === 'setPerformance') {
      sheets.push({ name: 'Audit Performance', rows: await getSettingsDocExportRows('employeePerformance') });
    } else if (key === 'auditingForms') {
      sheets.push({ name: 'Audits', rows: await getCollectionExportRows('testingResults') });
    } else if (key === 'trainingSchedule') {
      sheets.push({ name: 'Training Schedule', rows: await getSettingsArrayExportRows('trainingSchedule', 'sessions') });
    } else if (key === 'trainingCompletion') {
      sheets.push({ name: 'Training Completion', rows: await getCollectionExportRows('trainingSignups') });
    } else if (key === 'employees') {
      sheets.push({ name: 'Employees', rows: await getSettingsArrayExportRows('employees', 'employees') });
    } else if (key === 'resources') {
      sheets.push({ name: 'Resources', rows: await getCollectionExportRows('resourcesDocuments', (data, id) => normalizeExportRecord({
        documentName: data.documentName,
        uploadDate: data.uploadDate,
        description: data.description,
        market: data.market,
        pool: data.pool,
        resourceType: data.resourceType,
        fileName: data.fileName,
        fileUrl: data.resourceType === 'link' ? data.fileUrl : '',
      }, id)) });
    }
  }

  return sheets;
}

function getSheetColumns(rows) {
  const columns = [];
  rows.forEach((row) => {
    Object.keys(row || {}).forEach((key) => {
      if (!columns.includes(key)) columns.push(key);
    });
  });
  return columns.length ? columns : ['No Data'];
}

function safeExcelSheetName(name, used = new Set()) {
  let base = (name || 'Sheet').replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Sheet';
  let candidate = base;
  let index = 2;
  while (used.has(candidate)) {
    const suffix = ` ${index}`;
    candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    index += 1;
  }
  used.add(candidate);
  return candidate;
}

function buildExcelWorkbook(sheets) {
  const usedNames = new Set();
  const prepared = sheets.map((sheet) => ({
    name: safeExcelSheetName(sheet.name, usedNames),
    rows: Array.isArray(sheet.rows) ? sheet.rows : [],
  }));
  const worksheets = prepared.map((sheet) => {
    const columns = getSheetColumns(sheet.rows);
    const bodyRows = sheet.rows.length ? sheet.rows : [{ 'No Data': 'No records found' }];
    const header = columns.map((column) => `<Cell><Data ss:Type="String">${escapeHtml(column)}</Data></Cell>`).join('');
    const body = bodyRows.map((row) => {
      const cells = columns.map((column) => `<Cell><Data ss:Type="String">${escapeHtml(row[column] ?? '')}</Data></Cell>`).join('');
      return `<Row>${cells}</Row>`;
    }).join('');
    return `
      <Worksheet ss:Name="${escapeHtml(sheet.name)}">
        <Table>
          <Row>${header}</Row>
          ${body}
        </Table>
      </Worksheet>
    `;
  }).join('');

  return `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  ${worksheets}
</Workbook>`;
}

function downloadDataWorkbook(sheets, categoryKey) {
  const workbook = buildExcelWorkbook(sheets);
  const blob = new Blob([workbook], { type: 'application/vnd.ms-excel;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `poolpro_${categoryKey}_${new Date().toISOString().slice(0, 10)}.xls`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function deleteCollectionDocs(collectionName, beforeDeleteDoc) {
  const snap = await getDocs(collection(db, collectionName));
  for (const docSnap of snap.docs) {
    if (typeof beforeDeleteDoc === 'function') {
      await beforeDeleteDoc(docSnap).catch((err) => console.warn(`[PoolPro] Could not clean related data for ${collectionName}/${docSnap.id}`, err));
    }
  }
  for (let i = 0; i < snap.docs.length; i += 400) {
    const batch = writeBatch(db);
    snap.docs.slice(i, i + 400).forEach((docSnap) => batch.delete(docSnap.ref));
    await batch.commit();
  }
}

async function deleteDataStorageCategory(categoryKey) {
  if (categoryKey === 'all') {
    for (const category of DATA_STORAGE_CATEGORIES.filter((item) => item.key !== 'all')) {
      await deleteDataStorageCategory(category.key);
    }
    return;
  }
  if (categoryKey === 'poolChemistry') await deleteCollectionDocs('poolSubmissions');
  else if (categoryKey === 'operationalStatus') await deleteCollectionDocs('operationalStatusLogs');
  else if (categoryKey === 'inventory') await deleteCollectionDocs('inventorySubmissions');
  else if (categoryKey === 'cleanlinessReports') await deleteCollectionDocs('dutySubmissions');
  else if (categoryKey === 'inspectionReports') {
    await deleteCollectionDocs('managerialReports');
    await deleteCollectionDocs('desPreInspections');
  } else if (categoryKey === 'setPerformance') await deleteDoc(doc(db, 'settings', 'employeePerformance'));
  else if (categoryKey === 'auditingForms') await deleteCollectionDocs('testingResults');
  else if (categoryKey === 'trainingSchedule') await setDoc(doc(db, 'settings', 'trainingSchedule'), { sessions: [] }, { merge: false });
  else if (categoryKey === 'trainingCompletion') await deleteCollectionDocs('trainingSignups');
  else if (categoryKey === 'employees') await setDoc(doc(db, 'settings', 'employees'), { employees: [] }, { merge: false });
  else if (categoryKey === 'resources') {
    await deleteCollectionDocs('resourcesDocuments', async (docSnap) => {
      await deleteResourceBackingFile({ id: docSnap.id, ...(docSnap.data() || {}) });
    });
  }
}

async function refreshAfterDataStorageDelete(categoryKey) {
  const affected = new Set(categoryKey === 'all'
    ? DATA_STORAGE_CATEGORIES.map((item) => item.key)
    : [categoryKey]);
  if (affected.has('employees') || affected.has('all')) await loadEmployees();
  if (affected.has('resources') || affected.has('all')) await loadResourcesDocuments();
  if (affected.has('operationalStatus') || affected.has('all')) operationalStatusLogs = [];
  if (affected.has('poolChemistry') || affected.has('all')) {
    allLogs = [];
    metricsChemLogs = [];
    dashboardChemLogsByDate.clear();
  }
  if (affected.has('cleanlinessReports') || affected.has('all')) allDutyReports = [];
  if (affected.has('inspectionReports') || affected.has('all')) {
    allManagerialReports = [];
    allDesPreInspections = [];
  }
  if (affected.has('inventory') || affected.has('all')) allInventoryReports = [];
  invalidateDashboardSources();
  if (document.getElementById('supervisorDashboard')?.classList.contains('show')) {
    await loadDashboardData();
  }
  loadPublicTrainingSessions();
}

function setupDataExport() {
  populateDataStorageSelectors();
  const exportBtn = document.getElementById('exportCsvBtn');
  if (!exportBtn || exportBtn.dataset.bound === 'true') return;
  exportBtn.dataset.bound = 'true';
  exportBtn.addEventListener('click', async () => {
    const categoryKey = document.getElementById('dataExportCategorySelect')?.value || 'all';
    const category = getDataStorageCategory(categoryKey);
    try {
      exportBtn.disabled = true;
      exportBtn.textContent = 'Exporting...';
      const sheets = await getDataStorageExportSheets(categoryKey);
      const hasRows = sheets.some((sheet) => Array.isArray(sheet.rows) && sheet.rows.length);
      if (!hasRows) {
        alert(`No ${category.label} data to export.`);
        return;
      }
      downloadDataWorkbook(sheets, categoryKey);
    } catch (err) {
      console.error('[PoolPro] Error exporting data:', err);
      alert('Error exporting data. Please try again.');
    } finally {
      exportBtn.disabled = false;
      exportBtn.textContent = 'Export Selected Data';
    }
  });
}

function setupClearData() {
  populateDataStorageSelectors();
  const clearBtn = document.getElementById('clearAllData');
  if (!clearBtn || clearBtn.dataset.bound === 'true') return;
  clearBtn.dataset.bound = 'true';
  clearBtn.addEventListener('click', async () => {
    const categoryKey = document.getElementById('dataDeleteCategorySelect')?.value || 'all';
    const category = getDataStorageCategory(categoryKey);
    const label = categoryKey === 'all' ? 'ALL exported PoolPro table data' : `${category.label} data`;
    if (!(await showPoolProConfirmation({ title: 'Delete Data', message: `Delete ${label}? This cannot be undone.`, confirmText: 'Delete' }))) return;
    try {
      clearBtn.disabled = true;
      clearBtn.textContent = 'Deleting...';
      await deleteDataStorageCategory(categoryKey);
      await refreshAfterDataStorageDelete(categoryKey);
      alert(`${category.label} data has been deleted.`);
    } catch (err) {
      console.error('[PoolPro] Error deleting data:', err);
      alert('Error deleting data. Please try again.');
    } finally {
      clearBtn.disabled = false;
      clearBtn.textContent = 'Delete Selected Data';
    }
  });
}

// ============================================================
// DARK MODE
// ============================================================

function setupDarkMode() {
  document.body.classList.add('dark-mode');
  localStorage.setItem('chemlogDarkMode', 'true');
  // Dark mode is always on, so the 'dark-mode-transition' class is no longer added: its
  // !important rule replaced every element's transition and stopped the menu, modal and
  // overlay fades from animating.
}

// ============================================================
// MARKET FILTER CHECKBOXES (settings modal)
// ============================================================

function setupMarketFilters() {
  // Only the Market section's boxes (other checkboxes borrow the .market-filter-checkbox look)
  const checkboxes = document.querySelectorAll('input.market-filter-checkbox[name="marketFilter"]');
  if (!checkboxes.length) return;
  try {
    const saved = JSON.parse(localStorage.getItem('chemlogMarkets') || '[]');
    if (saved.length) {
      checkboxes.forEach(cb => { cb.checked = saved.includes(cb.value); });
    } else {
      // Default: all selected
      checkboxes.forEach(cb => { cb.checked = true; });
    }
  } catch (_) { /* ignore */ }
  checkboxes.forEach(cb => {
    cb.addEventListener('change', () => {
      const selected = Array.from(checkboxes).filter(c => c.checked).map(c => c.value);
      localStorage.setItem('chemlogMarkets', JSON.stringify(selected));
      applyMarketVisibilityChange();
    });
  });
}

// ============================================================
// TRAINING SESSIONS — public tables (fetched from Firestore)
// ============================================================

function getMonthKey(dateStr) {
  if (!dateStr) return null;
  // Add T12:00:00 to avoid timezone shifting the date
  const d = new Date(dateStr + 'T12:00:00');
  const m = d.getMonth(); // 0-based
  if (m === 4) return 'may';
  if (m === 5) return 'june';
  if (m === 6) return 'july';
  return null;
}

function formatDateNice(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr + 'T12:00:00');
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

async function loadPublicTrainingSessions() {
  const mayBody = document.getElementById('publicTrainingSessionsMayBody');
  const juneBody = document.getElementById('publicTrainingSessionsJuneBody');
  const julyBody = document.getElementById('publicTrainingSessionsJulyBody');
  if (!mayBody && !juneBody && !julyBody) return; // Not on training page

  try {
    // Sessions are stored in the settings collection at settings/trainingSchedule
    const snap = await getDoc(doc(db, 'settings', 'trainingSchedule'));
    const sessions = snap.exists() ?
      (Array.isArray(snap.data().sessions) ? snap.data().sessions : []) :
      [];

    // Clear existing rows
    [mayBody, juneBody, julyBody].filter(Boolean).forEach(tb => { tb.innerHTML = ''; });

    sessions.forEach(session => {
      const monthKey = getMonthKey(session.date);
      let tbody = null;
      if (monthKey === 'may') tbody = mayBody;
      else if (monthKey === 'june') tbody = juneBody;
      else if (monthKey === 'july') tbody = julyBody;
      if (!tbody) return;

      const taken = Array.isArray(session.attendees) ? session.attendees.length : 0;
      const capacity = session.capacity || 0;
      const spotsText = capacity ? `${taken} / ${capacity}` : `${taken} signed up`;

      const locationLines = [session.pool, session.address].filter(Boolean).join('<br>');
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${session.trainingType || ''}</td>
        <td>${formatDateNice(session.date)}<br>${session.time || ''}</td>
        <td>${locationLines}</td>
        <td>${session.notes || ''}</td>
        <td>${spotsText}</td>
      `;
      tbody.appendChild(tr);
    });

    // Show empty-state row if no sessions for a month
    [mayBody, juneBody, julyBody].filter(Boolean).forEach(tbody => {
      if (!tbody.querySelector('tr')) {
        const tr = document.createElement('tr');
        tr.innerHTML = '<td colspan="5" style="text-align:center;color:grey;padding:12px;">No sessions scheduled yet.</td>';
        tbody.appendChild(tr);
      }
    });

  } catch (err) {
    console.error('[ChemLog] Error loading training sessions:', err);
    [mayBody, juneBody, julyBody].filter(Boolean).forEach(tbody => {
      tbody.innerHTML = '<tr><td colspan="5" style="color:red;padding:8px;">Error loading sessions. Check console.</td></tr>';
    });
  }
}

// Called by training.js when a lifeguard submits the signup form
// Writes to the trainingSignups collection (allow read, write: if true)
// Where each training session sits in the live Google Sheet (written by the training-sheet Cloud Function)
window.loadTrainingSheetLinksFromFirestore = async function () {
  try {
    const snap = await getDoc(doc(db, 'settings', 'trainingSheet'));
    return snap.exists() ? snap.data() : null;
  } catch (err) {
    console.error('[ChemLog] Error loading training sheet links from Firestore:', err);
    return null;
  }
};

// Returns the saved sessions ([] when there are none), or null when the read failed.
window.loadTrainingSessionsFromFirestore = async function () {
  try {
    const snap = await getDoc(doc(db, 'settings', 'trainingSchedule'));
    if (snap.exists()) {
      const data = snap.data();
      if (Array.isArray(data.sessions)) return data.sessions;
    }
    return [];
  } catch (err) {
    console.error('[ChemLog] Error loading training sessions from Firestore:', err);
  }
  return null;
};

// Signup changes (sign up / delete signup / change request) for one session. Re-reads the latest
// schedule inside a transaction so other people's signups and supervisor edits made since this
// page loaded are never overwritten. mutate(sessions) edits the fresh array in place and returns
// { ok: true } or { ok: false, error }; nothing is written unless ok.
// Resolves to { ok, error, sessions } (sessions = the latest schedule).
window.updateTrainingScheduleInFirestore = async function (mutate) {
  const ref = doc(db, 'settings', 'trainingSchedule');
  return runTransaction(db, async (transaction) => {
    const snap = await transaction.get(ref);
    const data = snap.exists() ? snap.data() : {};
    const sessions = Array.isArray(data.sessions) ? JSON.parse(JSON.stringify(data.sessions)) : [];
    const result = (await mutate(sessions)) || { ok: false };
    if (result.ok) transaction.set(ref, { ...data, sessions });
    return { ...result, sessions };
  });
};

window.syncTrainingSessionsToFirestore = async function (sessions) {
  if (!Array.isArray(sessions)) return;
  try {
    await setDoc(doc(db, 'settings', 'trainingSchedule'), { sessions }, { merge: false });
    return true;
  } catch (err) {
    console.error('[ChemLog] Error syncing training sessions to Firestore:', err);
    return false;
  }
};

// Expose employee lookup so training.js can resolve phone numbers by employee ID or email
window.getEmployeeByID = function (idOrEmail) {
  if (!idOrEmail) return null;
  const val = String(idOrEmail).toLowerCase();
  return employeesData.find(e =>
    String(e.email || '').toLowerCase() === val ||
    String(e.id || '').toLowerCase() === val ||
    String(e.username || '').toLowerCase() === val
  ) || null;
};
window.getEmployeeByEmail = window.getEmployeeByID;

window.getCurrentEmployeeRecord = function () {
  let tokenIdentity = {};
  try {
    tokenIdentity = JSON.parse(localStorage.getItem('loginToken') || 'null') || {};
  } catch (_) {
    tokenIdentity = {};
  }
  const sessionEmail = (sessionStorage.getItem('chemlogEmployeeEmail') || '').trim().toLowerCase();
  const sessionId = (sessionStorage.getItem('chemlogEmployeeId') || '').trim().toLowerCase();
  const sessionUsername = (sessionStorage.getItem('chemlogEmployeeUsername') || tokenIdentity.username || '').trim().toLowerCase();
  const tokenEmail = String(tokenIdentity.email || (String(tokenIdentity.username || '').includes('@') ? tokenIdentity.username : '') || '').trim().toLowerCase();
  const supervisorEmail = (auth.currentUser?.email || getStoredSupervisorEmail() || tokenEmail || '').trim().toLowerCase();
  const keys = [sessionEmail, sessionId, sessionUsername, supervisorEmail].filter(Boolean);
  const matched = employeesData
    .map(normalizeEmployeeRecord)
    .find((employee) => keys.some((key) =>
      employee.email === key ||
      String(employee.id || '').toLowerCase() === key ||
      employee.username === key
    ));
  const fallback = normalizeEmployeeRecord({
    email: sessionEmail || supervisorEmail || '',
    id: sessionId || sessionEmail || supervisorEmail || '',
    username: sessionUsername || '',
    firstName: sessionStorage.getItem('chemlogEmployeeFirstName') || tokenIdentity.firstName || '',
    lastName: sessionStorage.getItem('chemlogEmployeeLastName') || tokenIdentity.lastName || '',
    homePool: sessionStorage.getItem('chemlogEmployeeHomePool') || '',
    phone: sessionStorage.getItem('chemlogEmployeePhone') || '',
  });
  return matched ? normalizeEmployeeRecord({ ...fallback, ...matched }) : fallback;
};

window.getPoolMarketByName = function (poolName) {
  return getPoolMarket(poolName || '');
};

window.addTrainingSignupToSchedule = async function ({ sessionId, firstName, lastName, homePool, email, employeeId, username, phone }) {
  if (!sessionId) return;
  try {
    await addDoc(collection(db, 'trainingSignups'), {
      sessionId,
      firstName: firstName || '',
      lastName: lastName || '',
      homePool: homePool || '',
      email: email || '',
      employeeId: employeeId || email || '',
      username: username || '',
      phone: phone || '',
      signedUpAt: new Date().toISOString()
    });
  } catch (err) {
    console.error('[ChemLog] Error saving training signup to Firestore:', err);
  }
};

window.addEventListener('pageshow', (event) => {
  if (event.persisted) window.location.reload();
});

document.addEventListener('click', (event) => {
  const link = event.target.closest('a[href]');
  if (!link) return;
  const navKey = link.dataset.nav || '';
  const navPermission = NAV_PERMISSION_MAP[navKey];
  if (navPermission && !canAccessPage(navPermission)) {
    event.preventDefault();
    closeDropdownMenus();
    alert(`You do not have permission to view ${pageTitleForPermission(navPermission)}.`);
    return;
  }
  const href = link.getAttribute('href') || '';
  if (!href || href.startsWith('#') || href.startsWith('javascript:') || href.startsWith('mailto:') || href.startsWith('tel:')) return;
  if (link.target && link.target !== '_self') return;
  if (link.hasAttribute('download')) return;
  try {
    const url = new URL(href, window.location.href);
    if (url.origin !== window.location.origin) return;
    event.preventDefault();
    url.searchParams.set('_reload', String(Date.now()));
    navigateWithPoolProFade(url.pathname + url.search + url.hash);
  } catch (_) {
    // Ignore malformed URLs
  }
}, true);

// ============================================================
// SUPERVISOR DASHBOARD ANCHOR — handle #supervisorDashboard
// in the URL when redirecting from training.html
// ============================================================

function checkDashboardAnchor(options = {}) {
  if (window.location.hash === '#supervisorDashboard') {
    const dashboard = document.getElementById('supervisorDashboard');
    if (dashboard) {
      if (!canAccessPoolChemistryDashboard()) {
        document.documentElement.classList.remove('dashboard-hash-pending');
        return;
      }
      const mainForm = document.getElementById('mainForm');
      if (mainForm) mainForm.style.display = 'none';
      dashboard.classList.add('show');
      document.documentElement.classList.remove('dashboard-hash-pending');
      applyDashboardAccessMode();
      if (options.loadData !== false) loadDashboardData();
    }
  }
}

// ============================================================
// BOOT — wire everything up on DOMContentLoaded
// ============================================================

document.addEventListener('DOMContentLoaded', async () => {
  notePageSessionState();
  restoreLifeguardSessionFromLocalStorage();
  // Site Editor: lock non-supervisors out right away (no wait for the permissions download)
  if (getCurrentPagePermissionKey() === 'rulesEditor') enforceCurrentPageAccess();
  checkDashboardAnchor({ loadData: false });
  await loadRolesPermissions();
  mountUnifiedFooter();
  normalizeSharedHeaderCopy();
  injectOperationalStatusMenuLinks();
  injectManagerialReportMenuLinks();
  injectDesLogbooksMenuLinks();
  injectResourcesMenuLinks();
  injectInventoryMenuLinks();
  injectTodoMenuLinks();
  injectAlertsRemindersMenuLinks();
  injectPlanningJournalMenuLinks();
  injectDesPreInspectionMenuLinks();
  injectLifeguardSettingsMenuLinks();
  window.setupDropdownVisibility();
  ensureStandardSettingsSections();
  ensureDataStorageSettingsSection();
  ensureSiteAppearanceSettingsSection();
  ensureAlertsRemindersSettingsSection();
  ensureSettingsModalScrollBody();
  resetOrphanedSharedModalOverlay();
  setupAccountManagement();
  setupSettingsAccordions();
  wrapResponsiveTables();
  observeResponsiveTables();
  const feedbackModal = document.getElementById('feedbackModal');
  if (feedbackModal) {
    feedbackModal.addEventListener('click', (event) => {
      if (event.target === feedbackModal) {
        window.closeModal();
      }
    });
  }
  // Firebase Auth state listener — keeps localStorage flags in sync and updates nav
  onAuthStateChanged(auth, async (user) => {
    if (accountDeletionInProgress) return;
    ensureResourcesPageEditor();
    const role = hasFreshSupervisorToken()
      ? 'supervisor'
      : (sessionStorage.getItem('chemlogRole') || localStorage.getItem('chemlogRole'));
    if (user) {
      if (role === 'lifeguard') {
        await user.reload().catch(() => {});
        if (!auth.currentUser?.emailVerified) {
          // Accounts a supervisor verified by hand stay signed in (the database needs the sign-in)
          const account = await findLifeguardAccountForLogin(user.email).catch(() => null);
          if (!account || !accountHasEmailVerification(account)) {
            signOut(auth).catch(() => {});
            window.setupDropdownVisibility();
            return;
          }
        }
        localStorage.removeItem('loginToken');
        localStorage.removeItem('ChemLogSupervisor');
        localStorage.removeItem('trainingSupervisorLoggedIn');
        localStorage.removeItem('training_supervisor_logged_in_v1');
        localStorage.removeItem('chemlogTrainingSupervisorLoggedIn');
        window.setupDropdownVisibility();
        return;
      }
      // Enforce fresh email auth every 6 hours.
      const stillFresh = hasFreshSupervisorToken();
      if (!stillFresh) {
        if (detectExpiredSupervisorToken()) showSessionLoginModal();
        signOut(auth).catch(() => {});
        localStorage.removeItem('loginToken');
        localStorage.removeItem('ChemLogSupervisor');
        localStorage.removeItem('trainingSupervisorLoggedIn');
        localStorage.removeItem('training_supervisor_logged_in_v1');
        localStorage.removeItem('chemlogTrainingSupervisorLoggedIn');
      } else {
        localStorage.setItem('ChemLogSupervisor', 'true');
        localStorage.setItem('chemlogTrainingSupervisorLoggedIn', 'true');
        await enforceAgreementForCurrentUser();
      }
    } else {
      // Signed out: clear supervisor flags (but don't redirect — may be lifeguard session)
      if (detectExpiredSupervisorToken()) showSessionLoginModal();
      else expireSessionWithoutDatabaseSignIn();
      if (!hasFreshSupervisorToken()) clearSupervisorLoginState();
    }
    window.setupDropdownVisibility();
    enforceDesPreInspectionAccess();
    maybeShowActiveAlertRemindersOnPageLoad();
  });

  normalizeSharedHeaderCopy();
  setupFloatingHeaders();
  // Settings page: lay out the sections now; they fill in as their data loads
  if (isSettingsPage() && hasActivePoolProSession() && canAccessPage('settings')) {
    window.openSettings();
  } else if (isSettingsPage() && !hasActivePoolProSession()) {
    const body = document.querySelector('.settings-page-body');
    if (body) {
      body.innerHTML = `
        <div class="container">
          <div class="form-container">
            <div class="section">
              <h2>Sign In Required</h2>
              <p>Please log in to PoolPro to view Settings.</p>
            </div>
          </div>
        </div>
      `;
    }
  }

  // Show/hide supervisor-only dropdown items (initial render before auth resolves)
  window.setupDropdownVisibility();

  // Dark mode (toggle state sync — already applied before load)
  setupDarkMode();

  // Market filter checkboxes in settings
  setupMarketFilters();
  setupResourcesPageFilters();
  ensureResourcesPageEditor();
  renderResourcesPageTable();
  loadResourcesDocuments().catch((err) => {
    console.error('[PoolPro] Error loading resources during startup:', err);
  });

  // Load pools from Firestore and populate all dropdowns
  listenPools(populatePoolSelects);
  setupOperationalStatusLog();

  // Chemistry form submission
  setupChemForm();

  // Employee management
  await loadSecuritySettings();
  await loadAlertsRemindersSettings();
  await loadEmployees();
  maybeShowCurrentPageLoginModal();
  ensureRolesPermissionsSettingsSection();
  setupEmployeeManagement();
  setupEmployeeOverlay();
  await enforceAgreementForCurrentUser();
  setupDeleteAllEmployees();
  setupEmployeeFilters();
  setupSecuritySettingsUI();
  applySecuritySessionTimeout();
  maybeShowActiveAlertRemindersOnPageLoad();
  // Settings page: build and show every section the signed-in user may see
  if (isSettingsPage() && hasActivePoolProSession() && canAccessPage('settings')) window.openSettings();

  // Market section edit/save toggle
  setupMarketEditSave();

  // Sanitation methods
  loadSanitationMethods();

  // Data export + clear data
  setupDataExport();
  setupClearData();

  // Training session public tables
  loadPublicTrainingSessions();

  // Handle #supervisorDashboard anchor (redirect from training page)
  checkDashboardAnchor();

  // Dashboard: refresh buttons on market subheaders + 5-minute refresh of the visible tab
  watchDashboardMarketHeadings();
  startDashboardAutoRefresh();

  // Load dashboard data if already on the dashboard and supervisor
  const dashboard = document.getElementById('supervisorDashboard');
  if (dashboard && dashboard.classList.contains('show') && canAccessPoolChemistryDashboard()) {
    loadDashboardData();
  }

  // Operations Dashboard tab switching
  const dashTabs = document.querySelectorAll('[data-dash-tab]');
  dashTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      if (!isSupervisor() && tab.dataset.dashTab !== 'chemistry') return;
      activateDashboardTab(tab.dataset.dashTab);
    });
  });
});

// ============================================================
// DASHBOARD REPORTS + METRICS
// ============================================================

function getDashboardPoolDocByName(poolName) {
  return poolsCacheAll.find((pool) => getPoolName(pool) === poolName) || null;
}

function getPrimaryMarketName(poolDoc) {
  const markets = Array.isArray(poolDoc?.markets) ? poolDoc.markets
    : (poolDoc?.market ? [poolDoc.market] : []);
  return String(markets[0] || 'Other').trim() || 'Other';
}

function getDashboardReportPage(kind) {
  return kind === 'managerial' ? dashboardManagerialPage : dashboardJobPage;
}

function setDashboardReportPage(kind, value) {
  if (kind === 'managerial') dashboardManagerialPage = value;
  else dashboardJobPage = value;
}

function getDutyReportTitle(sub) {
  if (sub?.reportType === 'desLogbooks') return 'DES Logbook Form';
  return sub?.reportType === 'managerial' ? 'Chemical Inventory Log' : 'Opening and Closing Reports';
}

function getDashboardCleanlinessShift(sub) {
  const raw = String(sub?.shift || sub?.shiftKey || sub?.reportShift || sub?.shiftLabel || '').trim().toLowerCase();
  if (raw.includes('closing')) return 'closing';
  if (raw.includes('opening')) return 'opening';
  return 'opening';
}

function renderDashboardCleanlinessShiftTabs(container, rerender) {
  const tabBar = document.createElement('div');
  tabBar.className = 'dashboard-tab-bar dashboard-report-shift-tabs';
  tabBar.setAttribute('role', 'tablist');
  tabBar.setAttribute('aria-label', 'Cleanliness report shift');

  [
    { key: 'opening', label: 'Opening' },
    { key: 'closing', label: 'Closing' },
  ].forEach(({ key, label }) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `dashboard-tab-btn${dashboardCleanlinessShiftFilter === key ? ' active' : ''}`;
    button.dataset.cleanlinessShift = key;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', dashboardCleanlinessShiftFilter === key ? 'true' : 'false');
    button.textContent = label;
    button.addEventListener('click', () => {
      if (dashboardCleanlinessShiftFilter === key) return;
      dashboardCleanlinessShiftFilter = key;
      dashboardJobPage = 1;
      rerender();
    });
    tabBar.appendChild(button);
  });

  container.appendChild(tabBar);
}

function createDutyFormLink(sub, label = getDutyReportTitle(sub)) {
  const formLink = document.createElement('a');
  formLink.href = '#';
  formLink.className = 'dashboard-form-link';
  formLink.textContent = label;
  formLink.addEventListener('click', (event) => {
    event.preventDefault();
    openDutyFormModal(sub);
  });
  return formLink;
}

function renderReportSubmissions(submissions, container, {
  kind = 'cleanliness',
  emptyMessage = 'No reports match the selected filters.',
} = {}) {
  container.innerHTML = '';

  renderDashboardFilterBar(container, () => renderReportSubmissions(submissions, container, { kind, emptyMessage }));
  if (kind === 'cleanliness') {
    renderDashboardCleanlinessShiftTabs(
      container,
      () => renderReportSubmissions(submissions, container, { kind, emptyMessage })
    );
  }

  const reportLabel = kind === 'managerial' ? 'Chemical Inventory Log' : 'Opening and Closing Reports';
  const marketMap = getDashboardMarketMap({ docs: false });
  const marketsToShow = getVisibleDashboardMarkets(marketMap);
  let submissionsForDate = submissions.filter((sub) => isDashboardDate(sub.timestamp, dashboardDateFilter));
  if (kind === 'cleanliness') {
    submissionsForDate = submissionsForDate.filter((sub) => getDashboardCleanlinessShift(sub) === dashboardCleanlinessShiftFilter);
  }

  if (!marketsToShow.length) {
    container.insertAdjacentHTML('beforeend', '<p style="padding:16px;color:#666;">No markets selected. Enable markets in Settings.</p>');
    return;
  }

  if (dashboardPoolFilter !== 'all') {
    const poolSubs = submissionsForDate.filter((sub) => sub.pool === dashboardPoolFilter);
    const totalPages = Math.max(1, Math.ceil(poolSubs.length / DASHBOARD_PAGE_SIZE));
    const currentPage = Math.min(Math.max(1, getDashboardReportPage(kind)), totalPages);
    const pageSubs = poolSubs.slice((currentPage - 1) * DASHBOARD_PAGE_SIZE, currentPage * DASHBOARD_PAGE_SIZE);

    const section = document.createElement('div');
    section.className = 'dashboard-market-section dashboard-single-pool-section';
    const heading = document.createElement('h2');
    heading.className = 'dashboard-market-heading';
    heading.textContent = dashboardPoolFilter;
    section.appendChild(heading);

    const table = document.createElement('table');
    table.className = 'data-table dashboard-pool-table dashboard-detail-table dashboard-cleanliness-table';
    table.innerHTML = '<thead><tr><th>Form</th><th>Facility Name</th><th>Respondent</th><th>Timestamp</th></tr></thead>';
    const tbody = document.createElement('tbody');

    if (!pageSubs.length) {
      tbody.innerHTML = `<tr><td colspan="4">${escapeHtml(emptyMessage)}</td></tr>`;
    } else {
      pageSubs.forEach((sub) => {
        const ts = toDateObject(sub.timestamp);
        const tr = document.createElement('tr');
        const formCell = document.createElement('td');
        formCell.appendChild(createDutyFormLink(sub, reportLabel));
        tr.appendChild(formCell);
        tr.insertAdjacentHTML('beforeend', `
          <td>${escapeHtml(sub.pool || '—')}</td>
          <td>${escapeHtml(getSubmissionRespondentName(sub))}</td>
          <td>${ts ? ts.toLocaleString() : '—'}</td>
        `);
        tbody.appendChild(tr);
      });
    }

    table.appendChild(tbody);
    section.appendChild(table);
    renderDashboardPagination(section, {
      page: currentPage,
      totalRows: poolSubs.length,
      onPageChange: (nextPage) => {
        setDashboardReportPage(kind, nextPage);
        renderReportSubmissions(submissions, container, { kind, emptyMessage });
      },
    });
    container.appendChild(section);
    wrapResponsiveTables(container);
    return;
  }

  let renderedAny = false;
  marketsToShow.forEach((market) => {
    const poolNames = marketMap[market] || [];
    if (!poolNames.length) return;

    const section = document.createElement('div');
    section.className = 'dashboard-market-section';
    const heading = document.createElement('h2');
    heading.className = 'dashboard-market-heading';
    heading.textContent = market;
    section.appendChild(heading);

    const table = document.createElement('table');
    table.className = 'data-table dashboard-pool-table dashboard-cleanliness-table';
    table.innerHTML = '<thead><tr><th>Facility Name</th><th>Form</th><th>Respondent</th><th>Timestamp</th></tr></thead>';
    const tbody = document.createElement('tbody');

    poolNames.forEach((poolName) => {
      const mostRecent = submissionsForDate.find((sub) => sub.pool === poolName);
      const ts = toDateObject(mostRecent?.timestamp);
      const tr = document.createElement('tr');
      const facilityCell = document.createElement('td');
      facilityCell.textContent = poolName;
      const formCell = document.createElement('td');
      if (mostRecent) formCell.appendChild(createDutyFormLink(mostRecent, reportLabel));
      else formCell.textContent = 'No report';

      tr.appendChild(facilityCell);
      tr.appendChild(formCell);
      tr.insertAdjacentHTML('beforeend', `
        <td>${escapeHtml(mostRecent ? getSubmissionRespondentName(mostRecent) : '—')}</td>
        <td>${ts ? ts.toLocaleString() : '—'}</td>
      `);
      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    section.appendChild(table);
    container.appendChild(section);
    renderedAny = true;
  });

  if (!renderedAny) {
    container.insertAdjacentHTML('beforeend', `<p style="padding:8px 0;color:#666;">${escapeHtml(emptyMessage)}</p>`);
  }

  wrapResponsiveTables(container);
}

function loadJobFormSubmissions() {
  const container = document.getElementById('jobFormsContent');
  if (!container) return;
  if (!isSupervisor()) {
    container.innerHTML = '<p style="padding:16px;color:#c0392b;">You do not have permission to view opening and closing report submissions.</p>';
    return;
  }
  renderReportSubmissions(allDutyReports, container, {
    kind: 'cleanliness',
    emptyMessage: 'No cleanliness reports match the selected filters.',
  });
}

function getReportMetaRows(sub) {
  return [
    ['Facility', sub?.pool || '—'],
    ['Respondent', getSubmissionRespondentName(sub)],
    ['Submitted', formatTimestampDisplay(sub?.timestamp)],
  ];
}

function openInspectionMetaPopup(sub, title) {
  let modal = document.getElementById('inspectionMetaModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'inspectionMetaModal';
    modal.className = 'dashboard-info-modal';
    modal.addEventListener('click', (event) => {
      if (event.target === modal) closeInspectionMetaPopup();
    });
    document.body.appendChild(modal);
  }

  modal.innerHTML = `
    <div class="dashboard-info-card">
      <button type="button" class="dashboard-info-close" aria-label="Close">&times;</button>
      <h3>${escapeHtml(title)}</h3>
      ${getReportMetaRows(sub).map(([label, value]) => `
        <div class="dashboard-info-row"><strong>${escapeHtml(label)}:</strong><span>${escapeHtml(value)}</span></div>
      `).join('')}
    </div>
  `;
  modal.querySelector('.dashboard-info-close')?.addEventListener('click', closeInspectionMetaPopup);
  openPoolProModal(modal);
}

function closeInspectionMetaPopup() {
  const modal = document.getElementById('inspectionMetaModal');
  if (!modal) return;
  closePoolProModal(modal);
}

function createInspectionInfoFlag(sub, title) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'dashboard-cell-flag dashboard-info-flag';
  button.title = 'Submission details';
  button.setAttribute('aria-label', 'Submission details');
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    openInspectionMetaPopup(sub, title);
  });
  return button;
}

function createInspectionReportCell(sub, type) {
  const cell = document.createElement('td');
  cell.className = 'dashboard-report-cell';
  if (!sub) {
    cell.textContent = 'No report';
    return cell;
  }
  if (type === 'des') {
    const link = document.createElement('a');
    link.href = '#';
    link.className = 'dashboard-form-link';
    link.textContent = 'DES Pre-Inspection';
    link.addEventListener('click', (event) => {
      event.preventDefault();
      openDesPreInspectionModal(sub);
    });
    cell.appendChild(link);
    cell.appendChild(createInspectionInfoFlag(sub, 'DES Pre-Inspection Details'));
    return cell;
  }
  if (type === 'signage') {
    const link = document.createElement('a');
    link.href = '#';
    link.className = 'dashboard-form-link';
    link.textContent = 'Signage Photos';
    link.addEventListener('click', (event) => {
      event.preventDefault();
      openSignageModal(sub);
    });
    cell.appendChild(link);
    cell.appendChild(createInspectionInfoFlag(sub, 'Signage Details'));
    return cell;
  }
  cell.appendChild(createDutyFormLink(sub, 'Chemical Inventory Log'));
  cell.appendChild(createInspectionInfoFlag(sub, 'Chemical Inventory Log Details'));
  return cell;
}

function getCurrentManagerialInspectionPeriod(now = new Date()) {
  const start = new Date(now);
  const daysSinceFriday = (start.getDay() - 5 + 7) % 7;
  start.setDate(start.getDate() - daysSinceFriday);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(start.getDate() + 7);
  end.setMilliseconds(end.getMilliseconds() - 1);
  return { start, end };
}

function getCurrentDesInspectionPeriod(now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), 24, 0, 0, 0, 0);
  if (now.getDate() < 24) start.setMonth(start.getMonth() - 1);
  const end = new Date(start);
  end.setMonth(start.getMonth() + 1);
  end.setMilliseconds(end.getMilliseconds() - 1);
  return { start, end };
}

function formatInspectionPeriodDate(date) {
  return date.toLocaleDateString(undefined, { month: '2-digit', day: '2-digit', year: 'numeric' });
}

function getInspectionAnchorDate() {
  return parseDateOnly(dashboardInspectionDateFilter) || new Date();
}

function shiftInspectionDate(days) {
  const anchor = getInspectionAnchorDate();
  anchor.setDate(anchor.getDate() + days);
  dashboardInspectionDateFilter = formatDateInputValue(anchor);
  dashboardManagerialPage = 1;
  renderInspectionReports();
}

function isReportInPeriod(report, period) {
  const date = toDateObject(report?.timestamp);
  return !!date && date >= period.start && date <= period.end;
}

function formatShortDate(date) {
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function renderInspectionDateFilter(container, managerialPeriod) {
  const filter = document.createElement('div');
  filter.className = 'dashboard-date-filter dashboard-inspection-date-filter';

  const label = document.createElement('span');
  label.className = 'filter-by-label';
  label.textContent = 'Date Filter:';

  const prevButton = document.createElement('button');
  prevButton.type = 'button';
  prevButton.className = 'emp-pagination-arrow dashboard-inspection-date-arrow';
  prevButton.textContent = '←';
  prevButton.title = 'Previous week';
  prevButton.setAttribute('aria-label', 'Previous inspection week');
  prevButton.addEventListener('click', () => shiftInspectionDate(-7));

  const weekDisplay = document.createElement('span');
  weekDisplay.className = 'training-filter-select dashboard-date-input dashboard-inspection-week-display';
  weekDisplay.textContent = `${formatShortDate(managerialPeriod.start)} – ${formatShortDate(managerialPeriod.end)}`;

  const nextButton = document.createElement('button');
  nextButton.type = 'button';
  nextButton.className = 'emp-pagination-arrow dashboard-inspection-date-arrow';
  nextButton.textContent = '→';
  nextButton.title = 'Next week';
  nextButton.setAttribute('aria-label', 'Next inspection week');
  nextButton.addEventListener('click', () => shiftInspectionDate(7));

  filter.appendChild(label);
  filter.appendChild(prevButton);
  filter.appendChild(weekDisplay);
  filter.appendChild(nextButton);
  container.appendChild(filter);
}

function findLatestReportForPool(submissions, poolName, period = null) {
  return submissions
    .filter((sub) => sub.pool === poolName && (!period || isReportInPeriod(sub, period)))
    .sort((a, b) => (toDateObject(b.timestamp)?.getTime?.() || 0) - (toDateObject(a.timestamp)?.getTime?.() || 0))[0] || null;
}

function findLatestSignageReport(poolName, period = null) {
  return allInventoryReports
    .filter((sub) => {
      const pool = sub.pool || sub.facilityName || '';
      const hasSignage = sub.signagePhotos && Object.keys(sub.signagePhotos).some((k) => Array.isArray(sub.signagePhotos[k]) && sub.signagePhotos[k].length);
      return pool === poolName && hasSignage && (!period || isReportInPeriod(sub, period));
    })
    .sort((a, b) => (toDateObject(b.timestamp)?.getTime?.() || 0) - (toDateObject(a.timestamp)?.getTime?.() || 0))[0] || null;
}

function isInspectionReportRowStale(...reports) {
  const latestTime = reports
    .map((report) => toDateObject(report?.timestamp)?.getTime?.() || 0)
    .filter(Boolean)
    .sort((a, b) => b - a)[0] || 0;
  if (!latestTime) return true;
  return Date.now() - latestTime > 7 * 24 * 60 * 60 * 1000;
}

function renderInspectionReports() {
  const container = document.getElementById('managerialFormsContent');
  if (!container) return;
  container.innerHTML = '';

  renderDashboardFilterBar(container, renderInspectionReports, { includeDate: false });
  const selectedDate = getInspectionAnchorDate();
  const managerialPeriod = getCurrentManagerialInspectionPeriod(selectedDate);
  const desPeriod = getCurrentDesInspectionPeriod(selectedDate);

  const marketMap = getDashboardMarketMap({ docs: false });
  const marketsToShow = getVisibleDashboardMarkets(marketMap);
  if (!marketsToShow.length) {
    container.insertAdjacentHTML('beforeend', '<p style="padding:16px;color:#666;">No markets selected. Enable markets in Settings.</p>');
    return;
  }

  const renderRowsForPools = (poolNames, tbody) => {
    poolNames.forEach((poolName) => {
      const managerial = findLatestReportForPool(allManagerialReports, poolName, managerialPeriod);
      const signage = findLatestSignageReport(poolName, managerialPeriod);
      const des = findLatestReportForPool(allDesPreInspections, poolName, desPeriod);
      const tr = document.createElement('tr');
      tr.classList.toggle('dashboard-stale-report-row', isInspectionReportRowStale(managerial, des, signage));
      const facilityCell = document.createElement('td');
      facilityCell.textContent = poolName;
      tr.appendChild(facilityCell);
      tr.appendChild(createInspectionReportCell(managerial, 'managerial'));
      tr.appendChild(createInspectionReportCell(signage, 'signage'));
      tr.appendChild(createInspectionReportCell(des, 'des'));
      tbody.appendChild(tr);
    });
  };

  if (dashboardPoolFilter !== 'all') {
    const section = document.createElement('div');
    section.className = 'dashboard-market-section dashboard-single-pool-section';
    const heading = document.createElement('h2');
    heading.className = 'dashboard-market-heading';
    heading.textContent = dashboardPoolFilter;
    section.appendChild(heading);
    const table = document.createElement('table');
    table.className = 'data-table dashboard-pool-table dashboard-detail-table dashboard-cleanliness-table dashboard-inspection-table';
    table.innerHTML = '<thead><tr><th>Facility Name</th><th>Chemical Inventory Log</th><th>Signage</th><th>DES Pre-Inspection</th></tr></thead>';
    const tbody = document.createElement('tbody');
    renderRowsForPools([dashboardPoolFilter], tbody);
    table.appendChild(tbody);
    section.appendChild(table);
    renderInspectionDateFilter(section, managerialPeriod);
    container.appendChild(section);
    wrapResponsiveTables(container);
    return;
  }

  let renderedAny = false;
  marketsToShow.forEach((market) => {
    const poolNames = marketMap[market] || [];
    if (!poolNames.length) return;

    const section = document.createElement('div');
    section.className = 'dashboard-market-section';
    const heading = document.createElement('h2');
    heading.className = 'dashboard-market-heading';
    heading.textContent = market;
    section.appendChild(heading);

    const table = document.createElement('table');
    table.className = 'data-table dashboard-pool-table dashboard-cleanliness-table dashboard-inspection-table';
    table.innerHTML = '<thead><tr><th>Facility Name</th><th>Chemical Inventory Log</th><th>Signage</th><th>DES Pre-Inspection</th></tr></thead>';
    const tbody = document.createElement('tbody');
    renderRowsForPools(poolNames, tbody);
    table.appendChild(tbody);
    section.appendChild(table);
    renderInspectionDateFilter(section, managerialPeriod);
    container.appendChild(section);
    renderedAny = true;
  });

  if (!renderedAny) {
    container.insertAdjacentHTML('beforeend', '<p style="padding:8px 0;color:#666;">No inspection reports match the selected filters.</p>');
  }

  wrapResponsiveTables(container);
}

function loadManagerialFormSubmissions() {
  const container = document.getElementById('managerialFormsContent');
  if (!container) return;
  if (!isSupervisor()) {
    container.innerHTML = '<p style="padding:16px;color:#c0392b;">You do not have permission to view inspection reports.</p>';
    return;
  }
  renderInspectionReports();
}

function getAllSupplyItems() {
  return SUPPLY_SECTIONS.flatMap((section) =>
    section.items.map((item) => ({ ...item, section: section.label }))
  );
}

function getSupplySettingForPool(poolDoc, itemId) {
  const setting = poolDoc?.supplyInfo?.[itemId] || {};
  return {
    enabled: setting.enabled !== false,
    type: (setting.type || '').toString().trim(),
  };
}

function getSupplyNeedKey(row) {
  return [row.facilityId || row.facilityName, row.itemId].map((value) => String(value || '').trim()).join('::');
}

function getSupplyNeedGroupKey(row) {
  return [
    row.itemId || row.item,
    row.item,
  ].map((value) => String(value || '').trim().toLowerCase()).join('::');
}

function getSupplyNeedGroupStatus(rows) {
  const statuses = [...new Set(rows.map((row) => row.status).filter(Boolean))]
    .sort((a, b) => (SUPPLY_STATUS_PRIORITY[a] ?? 99) - (SUPPLY_STATUS_PRIORITY[b] ?? 99));
  return statuses.join(', ');
}

function getSupplyNeedGroupPriority(rows) {
  return Math.min(...rows.map((row) => SUPPLY_STATUS_PRIORITY[row.status] ?? 99));
}

function getSupplyNeedGroupType(rows) {
  const types = [...new Set(rows.map((row) => String(row.type || '').trim()).filter(Boolean))];
  if (!types.length) return '—';
  return types.join(', ');
}

function getGroupedNeededSupplyRows(rows) {
  const groups = new Map();
  rows
    .filter((row) => SUPPLY_NEED_STATUSES.has(row.status) && !supplyResolvedItems[getSupplyNeedKey(row)])
    .forEach((row) => {
      const key = getSupplyNeedGroupKey(row);
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          item: row.item,
          rows: [],
        });
      }
      groups.get(key).rows.push(row);
    });

  return Array.from(groups.values())
    .map((group) => ({
      ...group,
      keys: group.rows.map(getSupplyNeedKey),
      type: getSupplyNeedGroupType(group.rows),
      status: getSupplyNeedGroupStatus(group.rows),
      priority: getSupplyNeedGroupPriority(group.rows),
    }))
    .sort((a, b) =>
      a.priority - b.priority
      || a.item.localeCompare(b.item)
      || a.rows[0].facilityName.localeCompare(b.rows[0].facilityName)
    );
}

function getLatestInventoryRows() {
  const latest = new Map();
  allInventoryReports.forEach((report) => {
    const timestamp = toDateObject(report.timestamp) || toDateObject(report.submittedAtIso) || new Date(0);
    (Array.isArray(report.items) ? report.items : []).forEach((item) => {
      const key = `${report.facilityId || report.facilityName || report.pool || ''}::${item.id || item.item || ''}`;
      if (!key.includes('::') || latest.has(key)) return;
      latest.set(key, {
        report,
        facilityId: report.facilityId || report.facilityName || report.pool || '',
        facilityName: report.facilityName || report.pool || '—',
        market: report.market || getPrimaryMarketName(getDashboardPoolDocByName(report.facilityName || report.pool)),
        itemId: item.id || item.item || '',
        item: item.item || item.label || item.id || '—',
        section: item.section || '',
        type: item.type || '',
        status: item.status || '',
        timestamp,
      });
    });
  });
  return Array.from(latest.values());
}

function renderSupplyNeedActions(container) {
  const row = document.createElement('div');
  row.className = 'supply-dashboard-actions';
  // Edit | Save sliding toggle, the same control used in the Site Editor
  const toggleWrap = document.createElement('div');
  toggleWrap.className = 'toggle-btn supply-edit-toggle';
  const controls = document.createElement('div');
  controls.className = 'sanitation-controls';
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = `editAndSave${supplyNeededEditMode ? ' active' : ''}`;
  edit.textContent = 'Edit';
  const save = document.createElement('button');
  save.type = 'button';
  save.className = `editAndSave${!supplyNeededEditMode ? ' active' : ''}`;
  save.textContent = 'Save';
  save.disabled = !supplyNeededEditMode;
  controls.append(edit, save);
  toggleWrap.appendChild(controls);
  setSegmentedToggleThumb(controls, supplyNeededEditMode ? 'edit' : 'save');
  const undo = document.createElement('button');
  undo.type = 'button';
  undo.className = 'editAndSave supply-undo-btn';
  undo.textContent = 'Undo';
  undo.disabled = !supplyUndoItem;
  edit.addEventListener('click', () => {
    supplyNeededEditMode = true;
    renderSuppliesDashboard();
  });
  save.addEventListener('click', async () => {
    const pendingKeys = Array.from(supplyPendingResolvedItems);
    if (pendingKeys.length) {
      const previousResolvedItems = { ...supplyResolvedItems };
      pendingKeys.forEach((key) => { supplyResolvedItems[key] = true; });
      try {
        await setDoc(doc(db, 'settings', 'resolvedSupplyNeeds'), { items: supplyResolvedItems }, { merge: true });
        supplyUndoItem = pendingKeys;
      } catch (err) {
        supplyResolvedItems = previousResolvedItems;
        console.error('[ChemLog] Unable to save resolved supply needs:', err);
        return;
      }
      supplyPendingResolvedItems.clear();
    }
    supplyNeededEditMode = false;
    renderSuppliesDashboard();
  });
  undo.addEventListener('click', async () => {
    if (!supplyUndoItem) return;
    const undoKeys = Array.isArray(supplyUndoItem) ? supplyUndoItem : [supplyUndoItem];
    undoKeys.forEach((key) => { delete supplyResolvedItems[key]; });
    supplyUndoItem = null;
    supplyPendingResolvedItems.clear();
    await setDoc(doc(db, 'settings', 'resolvedSupplyNeeds'), { items: supplyResolvedItems }, { merge: true }).catch(() => {});
    renderSuppliesDashboard();
  });
  row.append(toggleWrap, undo);
  container.appendChild(row);
}

function renderNeededSuppliesSection(container, rows) {
  const section = document.createElement('div');
  section.className = 'dashboard-market-section supply-dashboard-section';
  section.innerHTML = '<h2 class="dashboard-market-heading">Urgent Supply Needs</h2>';
  renderSupplyNeedActions(section);

  const tableWrap = document.createElement('div');
  tableWrap.className = `supply-needed-table-wrap${supplyNeededEditMode ? '' : ' overlay-disabled'}`;
  const table = document.createElement('table');
  table.className = 'data-table dashboard-pool-table dashboard-supplies-table';
  table.innerHTML = '<thead><tr><th>Resolve By Pool</th><th>Item</th><th>Type</th><th>Status</th></tr></thead>';
  const tbody = document.createElement('tbody');
  const neededGroups = getGroupedNeededSupplyRows(rows);

  if (!neededGroups.length) {
    tbody.innerHTML = '<tr><td colspan="4">No needed supplies are currently listed.</td></tr>';
  } else {
    neededGroups.forEach((group) => {
      const tr = document.createElement('tr');
      if (group.rows.some((r) => r.report?.formType === 'urgent')) {
        tr.classList.add('supply-urgent-need-row');
      }
      const checkCell = document.createElement('td');
      const facilityList = document.createElement('div');
      facilityList.className = 'supply-needed-facility-checklist';
      const showFacilityStatuses = new Set(group.rows.map((row) => row.status)).size > 1;
      group.rows
        .sort((a, b) => a.facilityName.localeCompare(b.facilityName))
        .forEach((row) => {
          const rowKey = getSupplyNeedKey(row);
          const facilityItem = document.createElement('div');
          facilityItem.className = 'supply-needed-facility-check';
          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.className = 'market-filter-checkbox';
          checkbox.disabled = !supplyNeededEditMode;
          checkbox.checked = supplyPendingResolvedItems.has(rowKey);
          checkbox.addEventListener('change', () => {
            if (checkbox.checked) {
              supplyPendingResolvedItems.add(rowKey);
            } else {
              supplyPendingResolvedItems.delete(rowKey);
            }
          });
          const facilityBtn = document.createElement('button');
          facilityBtn.type = 'button';
          facilityBtn.className = 'dashboard-link-button supply-needed-facility-button';
          facilityBtn.textContent = showFacilityStatuses
            ? `${row.facilityName || '—'} (${row.status})`
            : (row.facilityName || '—');
          facilityBtn.addEventListener('click', () => openInspectionMetaPopup({
            ...row.report,
            pool: row.facilityName,
            respondentName: getSubmissionRespondentName(row.report),
            submitterEmail: getSubmissionRespondentEmail(row.report),
            timestamp: row.report?.timestamp || row.report?.submittedAtIso,
          }, 'Inventory Details'));
          facilityItem.append(checkbox, facilityBtn);
          facilityList.appendChild(facilityItem);
        });
      checkCell.appendChild(facilityList);
      tr.appendChild(checkCell);
      tr.insertAdjacentHTML('beforeend', `
        <td>${escapeHtml(group.item)}</td>
        <td>${escapeHtml(group.type || '—')}</td>
        <td>${escapeHtml(group.status)}</td>
      `);
      tbody.appendChild(tr);
    });
  }

  table.appendChild(tbody);
  tableWrap.appendChild(table);
  if (!supplyNeededEditMode) {
    // Dim exactly the table body (not the header, never past the table) while not editing
    const overlay = document.createElement('div');
    overlay.className = 'supply-needed-overlay';
    overlay.setAttribute('aria-hidden', 'true');
    tableWrap.appendChild(overlay);
    const sync = () => {
      const wrapRect = tableWrap.getBoundingClientRect();
      const bodyRect = tbody.getBoundingClientRect();
      if (!bodyRect.height) return;
      overlay.style.top = `${bodyRect.top - wrapRect.top}px`;
      overlay.style.left = `${bodyRect.left - wrapRect.left}px`;
      overlay.style.width = `${bodyRect.width}px`;
      overlay.style.height = `${bodyRect.height}px`;
    };
    requestAnimationFrame(sync);
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(sync).observe(table);
    window.addEventListener('resize', sync, { passive: true });
  }
  section.appendChild(tableWrap);
  container.appendChild(section);
}

function renderSupplyFilterBar(container, onChange) {
  const filterBar = document.createElement('div');
  filterBar.className = 'training-filter-bar dashboard-filter-bar supply-filter-bar';
  filterBar.innerHTML = '<span class="filter-by-label">Filter By:</span>';
  const marketSelect = document.createElement('select');
  marketSelect.className = 'training-filter-select';
  marketSelect.innerHTML = '<option value="all">All Markets</option>';
  const poolSelect = document.createElement('select');
  poolSelect.className = 'training-filter-select';
  poolSelect.innerHTML = '<option value="all">All Pools</option>';

  const groups = getDashboardPoolOptions();
  groups.forEach(({ market }) => {
    const option = document.createElement('option');
    option.value = market;
    option.textContent = market;
    marketSelect.appendChild(option);
  });

  const poolsForFilter = dashboardSupplyFilters.market === 'all'
    ? groups
    : groups.filter(({ market }) => market === dashboardSupplyFilters.market);
  poolsForFilter.forEach(({ market, pools }) => {
    const group = document.createElement('optgroup');
    group.label = market;
    pools.forEach((poolName) => {
      const option = document.createElement('option');
      option.value = poolName;
      option.textContent = poolName;
      group.appendChild(option);
    });
    poolSelect.appendChild(group);
  });

  marketSelect.value = dashboardSupplyFilters.market;
  poolSelect.value = dashboardSupplyFilters.pool;
  if (poolSelect.value !== dashboardSupplyFilters.pool) {
    dashboardSupplyFilters.pool = 'all';
    poolSelect.value = 'all';
  }
  marketSelect.addEventListener('change', () => {
    dashboardSupplyFilters.market = marketSelect.value || 'all';
    dashboardSupplyFilters.pool = 'all';
    onChange();
  });
  poolSelect.addEventListener('change', () => {
    dashboardSupplyFilters.pool = poolSelect.value || 'all';
    onChange();
  });
  filterBar.append(marketSelect, poolSelect);
  container.appendChild(filterBar);
}

function getLatestReportForFacility(rows, facilityName) {
  return rows
    .filter((row) => row.facilityName === facilityName)
    .sort((a, b) => (b.timestamp?.getTime?.() || 0) - (a.timestamp?.getTime?.() || 0))[0]?.report || null;
}

function renderFullInventorySection(container, rows) {
  const section = document.createElement('div');
  section.className = 'dashboard-market-section supply-dashboard-section';
  section.innerHTML = '<h2 class="dashboard-market-heading">Full Inventory</h2>';
  renderSupplyFilterBar(section, renderSuppliesDashboard);

  const filteredRows = rows.filter((row) => {
    if (dashboardSupplyFilters.market !== 'all' && row.market !== dashboardSupplyFilters.market) return false;
    if (dashboardSupplyFilters.pool !== 'all' && row.facilityName !== dashboardSupplyFilters.pool) return false;
    return true;
  });
  const byFacility = new Map();
  filteredRows.forEach((row) => {
    if (!byFacility.has(row.facilityName)) byFacility.set(row.facilityName, []);
    byFacility.get(row.facilityName).push(row);
  });

  const table = document.createElement('table');
  table.className = 'data-table dashboard-pool-table dashboard-supplies-table dashboard-full-inventory-table';
  table.innerHTML = '<thead><tr><th>Facility</th><th>Items</th></tr></thead>';
  const tbody = document.createElement('tbody');
  if (!byFacility.size) {
    tbody.innerHTML = '<tr><td colspan="2">No inventory reports match the selected filters.</td></tr>';
  } else {
    Array.from(byFacility.entries()).sort(([a], [b]) => a.localeCompare(b)).forEach(([facilityName, facilityRows]) => {
      const tr = document.createElement('tr');
      tr.className = 'supply-facility-row';
      const detailId = `supply-detail-${facilityName.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
      const latestReport = getLatestReportForFacility(facilityRows, facilityName) || {};
      tr.innerHTML = `
        <td>
          <button type="button" class="supply-expand-btn" aria-expanded="false" aria-controls="${escapeHtml(detailId)}">▸</button>
          <button type="button" class="dashboard-link-button supply-facility-meta-btn">${escapeHtml(facilityName)}</button>
        </td>
        <td>${facilityRows.length} item${facilityRows.length === 1 ? '' : 's'}</td>
      `;
      const detail = document.createElement('tr');
      detail.className = 'supply-facility-detail hidden';
      detail.id = detailId;
      detail.innerHTML = `<td colspan="2"><div class="supply-detail-grid">${
        facilityRows
          .sort((a, b) => (SUPPLY_STATUS_PRIORITY[a.status] ?? 99) - (SUPPLY_STATUS_PRIORITY[b.status] ?? 99) || a.item.localeCompare(b.item))
          .map((row) => `<div><strong>${escapeHtml(row.item)}</strong>${row.type ? ` (${escapeHtml(row.type)})` : ''}: ${escapeHtml(row.status || '—')}</div>`)
          .join('')
      }</div></td>`;
      tr.querySelector('.supply-facility-meta-btn')?.addEventListener('click', () => openInspectionMetaPopup({
        ...latestReport,
        pool: facilityName,
        respondentName: getSubmissionRespondentName(latestReport),
        submitterEmail: getSubmissionRespondentEmail(latestReport),
        timestamp: latestReport.timestamp || latestReport.submittedAtIso,
      }, 'Inventory Submission Details'));
      tr.querySelector('.supply-expand-btn')?.addEventListener('click', (event) => {
        const expanded = event.currentTarget.getAttribute('aria-expanded') === 'true';
        event.currentTarget.setAttribute('aria-expanded', expanded ? 'false' : 'true');
        event.currentTarget.textContent = expanded ? '▸' : '▾';
        detail.classList.toggle('hidden', expanded);
      });
      tbody.append(tr, detail);
    });
  }

  table.appendChild(tbody);
  section.appendChild(table);
  container.appendChild(section);
}

function renderSuppliesDashboard() {
  const container = document.getElementById('dashboardSuppliesContent');
  if (!container) return;
  if (!isSupervisor()) {
    container.innerHTML = '<p style="padding:16px;color:#c0392b;">You do not have permission to view supply reports.</p>';
    return;
  }

  container.innerHTML = '';
  const latestRows = getLatestInventoryRows();
  renderNeededSuppliesSection(container, latestRows);
  renderFullInventorySection(container, latestRows);
  wrapResponsiveTables(container);
}

function getOperationalLogsForPoolOnDate(facilityName, poolIdx) {
  return operationalStatusLogs.filter((log) =>
    log.facilityName === facilityName
    && Number(log.poolIndex || 0) === Number(poolIdx || 0)
    && isDashboardDate(log.timestamp, dashboardDateFilter));
}

function renderOperationalDashboard() {
  const container = document.getElementById('operationalDashboardContent');
  if (!container) return;
  if (!isSupervisor()) {
    container.innerHTML = '<p style="padding:16px;color:#c0392b;">You do not have permission to view operational status reports.</p>';
    return;
  }

  container.innerHTML = '';
  renderDashboardFilterBar(container, () => renderOperationalDashboard());

  const marketMap = getDashboardMarketMap({ docs: true });
  const marketsToShow = getVisibleDashboardMarkets(marketMap);
  if (!marketsToShow.length) {
    container.insertAdjacentHTML('beforeend', '<p style="padding:16px;color:#666;">No markets selected. Enable markets in Settings.</p>');
    return;
  }

  if (dashboardPoolFilter !== 'all') {
    const selectedPoolDoc = getDashboardPoolDocByName(dashboardPoolFilter);
    const poolCount = Math.max(1, Number(selectedPoolDoc?.numPools || selectedPoolDoc?.poolCount || 1));
    const section = document.createElement('div');
    section.className = 'dashboard-market-section dashboard-single-pool-section';
    const heading = document.createElement('h2');
    heading.className = 'dashboard-market-heading';
    heading.textContent = dashboardPoolFilter;
    section.appendChild(heading);

    const tabBar = document.createElement('div');
    tabBar.className = 'dashboard-tab-bar';
    const tabPanels = [];

    for (let poolIdx = 0; poolIdx < poolCount; poolIdx += 1) {
      const tabBtn = document.createElement('button');
      tabBtn.type = 'button';
      tabBtn.className = 'dashboard-tab-btn' + (poolIdx === 0 ? ' active' : '');
      tabBtn.textContent = selectedPoolDoc ? getFacilityPoolLabel(selectedPoolDoc, poolIdx) : `Pool ${poolIdx + 1}`;
      tabBtn.dataset.tabIdx = String(poolIdx);
      tabBar.appendChild(tabBtn);

      const panel = document.createElement('div');
      panel.className = 'dashboard-tab-panel' + (poolIdx === 0 ? ' active' : '');
      panel.dataset.tabIdx = String(poolIdx);

      const table = document.createElement('table');
      table.className = 'data-table dashboard-pool-table dashboard-detail-table dashboard-operational-table';
      table.innerHTML = '<thead><tr><th>Facility Name</th><th>Pool</th><th>Fill Line/Hose</th><th>Bleach Feeder Rate</th><th>Weekly Backwash</th><th>Facility Open/Closed</th><th>Respondent</th><th>Timestamp</th></tr></thead>';
      const tbody = document.createElement('tbody');
      const rows = getOperationalLogsForPoolOnDate(dashboardPoolFilter, poolIdx);

      if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="8">No operational status entries match the selected filters.</td></tr>';
      } else {
        rows.forEach((log) => {
          const tr = document.createElement('tr');
          tr.innerHTML = `
            <td>${escapeHtml(log.facilityName || '—')}</td>
            <td>${escapeHtml(getFacilityPoolNameOnly(selectedPoolDoc, Number(log.poolIndex || 0)))}</td>
            <td>${escapeHtml(log.fillStatus || '—')}</td>
            <td>${escapeHtml(log.bleachStatus || '—')}</td>
            <td>${escapeHtml(log.weeklyBackwashStatus ? formatWeeklyBackwashStatus(log.weeklyBackwashStatus) : '—')}</td>
            <td>${escapeHtml((log.closureStatus || log.closureReason) ? getOperationalClosureSummary(log) : '—')}</td>
            <td>${escapeHtml(getLogRespondentName(log))}</td>
            <td>${escapeHtml(formatTimestampDisplay(log.timestamp))}</td>
          `;
          tbody.appendChild(tr);
        });
      }

      table.appendChild(tbody);
      panel.appendChild(table);
      tabPanels.push(panel);
    }

    tabBar.addEventListener('click', (event) => {
      const btn = event.target.closest('.dashboard-tab-btn');
      if (!btn) return;
      const idx = btn.dataset.tabIdx;
      tabBar.querySelectorAll('.dashboard-tab-btn').forEach((tab) => tab.classList.toggle('active', tab === btn));
      tabPanels.forEach((panel) => panel.classList.toggle('active', panel.dataset.tabIdx === idx));
    });

    section.appendChild(tabBar);
    tabPanels.forEach((panel) => section.appendChild(panel));
    container.appendChild(section);
    wrapResponsiveTables(container);
    return;
  }

  let renderedAny = false;
  marketsToShow.forEach((market) => {
    const marketPools = marketMap[market] || [];
    if (!marketPools.length) return;

    const maxPools = Math.max(...marketPools.map((poolDoc) => Number(poolDoc?.numPools || poolDoc?.poolCount || 1)));
    const section = document.createElement('div');
    section.className = 'dashboard-market-section';
    const heading = document.createElement('h2');
    heading.className = 'dashboard-market-heading';
    heading.textContent = market;
    section.appendChild(heading);

    const tabBar = document.createElement('div');
    tabBar.className = 'dashboard-tab-bar';
    const tabPanels = [];

    for (let poolIdx = 0; poolIdx < maxPools; poolIdx += 1) {
      const tabBtn = document.createElement('button');
      tabBtn.type = 'button';
      tabBtn.className = 'dashboard-tab-btn' + (poolIdx === 0 ? ' active' : '');
      tabBtn.textContent = `Pool ${poolIdx + 1}`;
      tabBtn.dataset.tabIdx = String(poolIdx);
      tabBar.appendChild(tabBtn);

      const panel = document.createElement('div');
      panel.className = 'dashboard-tab-panel' + (poolIdx === 0 ? ' active' : '');
      panel.dataset.tabIdx = String(poolIdx);

      const table = document.createElement('table');
      table.className = 'data-table dashboard-pool-table dashboard-operational-table';
      table.innerHTML = '<thead><tr><th>Facility Name</th><th>Pool</th><th>Fill Line/Hose</th><th>Bleach Feeder Rate</th><th>Weekly Backwash</th><th>Facility Open/Closed</th><th>Respondent</th><th>Timestamp</th></tr></thead>';
      const tbody = document.createElement('tbody');
      let renderedRows = 0;

      marketPools.forEach((poolDoc) => {
        const facilityName = getPoolName(poolDoc);
        const poolCount = Math.max(1, Number(poolDoc?.numPools || poolDoc?.poolCount || 1));
        if (poolIdx >= poolCount) return;
        const poolLogs = getOperationalLogsForPoolOnDate(facilityName, poolIdx);
        const latestFillLog = poolLogs.find((log) => log.fillStatus);
        const latestBleachLog = poolLogs.find((log) => log.bleachStatus);
        const latestBackwashLog = poolLogs.find((log) => log.weeklyBackwashStatus);
        const latestClosureLog = poolLogs.find((log) => log.closureStatus || log.closureReason);
        const latestLog = poolLogs[0] || null;
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td>${escapeHtml(facilityName)}</td>
          <td>${escapeHtml(getFacilityPoolNameOnly(poolDoc, poolIdx))}</td>
          <td>${escapeHtml(latestFillLog?.fillStatus || '—')}</td>
          <td>${escapeHtml(latestBleachLog?.bleachStatus || '—')}</td>
          <td>${escapeHtml(latestBackwashLog?.weeklyBackwashStatus ? formatWeeklyBackwashStatus(latestBackwashLog.weeklyBackwashStatus) : '—')}</td>
          <td>${escapeHtml(latestClosureLog ? getOperationalClosureSummary(latestClosureLog) : '—')}</td>
          <td>${escapeHtml(latestLog ? getLogRespondentName(latestLog) : '—')}</td>
          <td>${escapeHtml(latestLog ? formatTimestampDisplay(latestLog.timestamp) : '—')}</td>
        `;
        tbody.appendChild(tr);
        renderedRows += 1;
        renderedAny = true;
      });

      if (!renderedRows) {
        tbody.innerHTML = '<tr><td colspan="8">No facilities have this pool.</td></tr>';
      }

      table.appendChild(tbody);
      panel.appendChild(table);
      tabPanels.push(panel);
    }

    tabBar.addEventListener('click', (event) => {
      const btn = event.target.closest('.dashboard-tab-btn');
      if (!btn) return;
      const idx = btn.dataset.tabIdx;
      tabBar.querySelectorAll('.dashboard-tab-btn').forEach((tab) => tab.classList.toggle('active', tab === btn));
      tabPanels.forEach((panel) => panel.classList.toggle('active', panel.dataset.tabIdx === idx));
    });

    section.appendChild(tabBar);
    tabPanels.forEach((panel) => section.appendChild(panel));
    container.appendChild(section);
  });

  if (!renderedAny) {
    container.insertAdjacentHTML('beforeend', '<p style="padding:8px 0;color:#666;">No operational status entries match the selected filters.</p>');
  }

  wrapResponsiveTables(container);
}

function formatMetricsDate(date) {
  const d = toDateObject(date);
  if (!d) return '';
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
}

function metricsWeekStart(date) {
  const d = new Date(date);
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

function metricsWeekLabel(date) {
  const start = metricsWeekStart(date);
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  return `${formatMetricsDate(start)} - ${formatMetricsDate(end)}`;
}

function filterDashboardRecordsByTime(records, timeLabel) {
  const now = new Date();
  const start = new Date(now);
  if (timeLabel === 'Past Week') start.setDate(now.getDate() - 7);
  else if (timeLabel === 'Past 2 Weeks') start.setDate(now.getDate() - 14);
  else if (timeLabel === 'Past Month') start.setMonth(now.getMonth() - 1);
  else if (timeLabel === 'Past 3 Months') start.setMonth(now.getMonth() - 3);
  else if (timeLabel === 'This Calendar Year') start.setMonth(0, 1);
  else return records;
  start.setHours(0, 0, 0, 0);
  return records.filter((record) => {
    const date = toDateObject(record.timestamp);
    return date && date >= start && date <= now;
  });
}

function dashboardMetricsBucketMode() {
  if (dashboardMetricsFilters.time === 'Past Week' || dashboardMetricsFilters.time === 'Past 2 Weeks') return 'day';
  if (dashboardMetricsFilters.time === 'Past Month' || dashboardMetricsFilters.time === 'Past 3 Months') return 'week';
  return 'month';
}

function dashboardMetricsBucketStart(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  const mode = dashboardMetricsBucketMode();
  if (mode === 'week') return metricsWeekStart(d);
  if (mode === 'month') return new Date(d.getFullYear(), d.getMonth(), 1);
  return d;
}

function dashboardMetricsBucketLabel(date) {
  const mode = dashboardMetricsBucketMode();
  if (mode === 'day') return formatMetricsDate(date);
  if (mode === 'week') return metricsWeekLabel(date);
  return `${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()}`;
}

function parseChemMetricValue(type, rawValue) {
  const raw = String(rawValue || '').trim();
  if (!raw) return null;
  if (type === 'ph') {
    if (raw === '< 7.0') return 6.9;
    if (raw === '> 8.0') return 8.1;
  }
  if (type === 'cl' && raw === '> 10') return 10.5;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function getVisibleMetricsMarketsSet() {
  const marketMap = Object.fromEntries(groupPoolsByMarket(poolsCache).map(({ market, pools }) => [market, pools]));
  return new Set(getVisibleDashboardMarkets(marketMap));
}

function metricsRecordMatchesFilters(record) {
  const visibleMarkets = getVisibleMetricsMarketsSet();
  if (!visibleMarkets.has(record.market)) return false;
  if (dashboardMetricsFilters.market !== 'all' && record.market !== dashboardMetricsFilters.market) return false;
  if (dashboardMetricsFilters.pool !== 'all' && record.facilityName !== dashboardMetricsFilters.pool) return false;
  return true;
}

function buildChemMetricSamples(metricType) {
  const samples = [];
  metricsChemLogs.forEach((log) => {
    const facilityName = String(log.poolLocation || '').trim();
    if (!facilityName) return;
    const poolDoc = getDashboardPoolDocByName(facilityName);
    if (!poolDoc) return;
    const market = getPrimaryMarketName(poolDoc);
    const poolCount = Math.max(1, Number(poolDoc?.numPools || poolDoc?.poolCount || 1));
    for (let poolIdx = 0; poolIdx < poolCount; poolIdx += 1) {
      const fields = poolFieldNames(poolIdx);
      const rawValue = metricType === 'ph' ? log?.[fields.ph] : log?.[fields.cl];
      const value = parseChemMetricValue(metricType, rawValue);
      if (value === null) continue;
      samples.push({
        market,
        facilityName,
        poolIdx,
        poolLabel: getFacilityPoolLabel(poolDoc, poolIdx),
        value,
        timestamp: log.timestamp,
      });
    }
  });
  return filterDashboardRecordsByTime(samples, dashboardMetricsFilters.time).filter(metricsRecordMatchesFilters);
}

function buildCyaMetricSamples() {
  const samples = [];
  allManagerialReports.forEach((report) => {
    const facilityName = String(report.pool || '').trim();
    if (!facilityName || !report.cyaReadings) return;
    const poolDoc = getDashboardPoolDocByName(facilityName);
    if (!poolDoc) return;
    const market = getPrimaryMarketName(poolDoc);
    Object.entries(report.cyaReadings || {}).forEach(([key, rawValue]) => {
      const poolIdx = Math.max(0, Number(String(key).replace('pool', '')) - 1);
      const value = Number(rawValue);
      if (!Number.isFinite(value)) return;
      samples.push({
        market,
        facilityName,
        poolIdx,
        poolLabel: getFacilityPoolLabel(poolDoc, poolIdx),
        value,
        timestamp: report.timestamp,
      });
    });
  });
  return filterDashboardRecordsByTime(samples, dashboardMetricsFilters.time).filter(metricsRecordMatchesFilters);
}

function buildAverageMetricSeries(records) {
  const grouped = new Map();
  records.forEach((record) => {
    const date = toDateObject(record.timestamp);
    if (!date) return;
    const start = dashboardMetricsBucketStart(date);
    const key = start.toISOString();
    if (!grouped.has(key)) grouped.set(key, {
      date: start,
      total: 0,
      count: 0,
    });
    const bucket = grouped.get(key);
    bucket.total += record.value;
    bucket.count += 1;
  });

  return [...grouped.values()]
    .filter((bucket) => bucket.count > 0)
    .sort((a, b) => a.date - b.date)
    .map((bucket) => ({
      label: dashboardMetricsBucketLabel(bucket.date),
      value: bucket.total / bucket.count,
      count: bucket.count,
    }));
}

function buildDailyClVarianceVsCyaPoints() {
  const clRecords = buildChemMetricSamples('cl');
  const cyaRecords = buildCyaMetricSamples();

  const clByDay = new Map();
  clRecords.forEach((record) => {
    const date = toDateObject(record.timestamp);
    if (!date) return;
    const dayKey = formatDateInputValue(date);
    const key = `${record.facilityName}::${record.poolIdx}::${dayKey}`;
    if (!clByDay.has(key)) {
      clByDay.set(key, {
        facilityName: record.facilityName,
        poolIdx: record.poolIdx,
        poolLabel: record.poolLabel,
        date,
        values: [],
      });
    }
    clByDay.get(key).values.push(record.value);
  });

  const cyaByDay = new Map();
  cyaRecords.forEach((record) => {
    const date = toDateObject(record.timestamp);
    if (!date) return;
    const dayKey = formatDateInputValue(date);
    const key = `${record.facilityName}::${record.poolIdx}::${dayKey}`;
    if (!cyaByDay.has(key)) {
      cyaByDay.set(key, {
        total: 0,
        count: 0,
      });
    }
    const bucket = cyaByDay.get(key);
    bucket.total += record.value;
    bucket.count += 1;
  });

  return [...clByDay.entries()].map(([key, entry]) => {
    const cyaEntry = cyaByDay.get(key);
    if (!cyaEntry || !entry.values.length) return null;
    const clAverage = entry.values.reduce((sum, value) => sum + value, 0) / entry.values.length;
    const variance = entry.values.reduce((sum, value) => sum + ((value - clAverage) ** 2), 0) / entry.values.length;
    return {
      x: cyaEntry.total / cyaEntry.count,
      y: variance,
      label: `${formatMetricsDate(entry.date)} • ${entry.facilityName} • ${entry.poolLabel}`,
    };
  }).filter(Boolean);
}

function getGraphDomain(values, { includeZero = false, minSpan = 1 } = {}) {
  if (!values.length) return { min: 0, max: 1 };
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (includeZero) min = Math.min(0, min);
  if (min === max) {
    const half = minSpan / 2;
    return { min: min - half, max: max + half };
  }
  const span = Math.max(max - min, minSpan);
  const padding = span * 0.12;
  return {
    min: min - padding,
    max: max + padding,
  };
}

function buildBestFitPath(points, xAccessor, yAccessor, toX, toY) {
  const n = points.length;
  if (n < 2) return '';
  const sumX = points.reduce((sum, point) => sum + xAccessor(point), 0);
  const sumY = points.reduce((sum, point) => sum + yAccessor(point), 0);
  const sumXY = points.reduce((sum, point) => sum + xAccessor(point) * yAccessor(point), 0);
  const sumXX = points.reduce((sum, point) => sum + xAccessor(point) * xAccessor(point), 0);
  const denom = (n * sumXX - sumX * sumX) || 1;
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  const startX = xAccessor(points[0]);
  const endX = xAccessor(points[n - 1]);
  const startY = slope * startX + intercept;
  const endY = slope * endX + intercept;
  return `M ${toX(startX)} ${toY(startY)} L ${toX(endX)} ${toY(endY)}`;
}

function formatMetricsDateTime(date) {
  const d = toDateObject(date);
  if (!d) return '';
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return `${formatMetricsDate(d)} ${time}`;
}

// Hover (or tap) a point marked with data-tip-* attributes to see its values in a small box.
function bindMetricsPointTooltip(card) {
  const wrap = card.querySelector('.dashboard-metrics-scroll-shell');
  if (!wrap) return;
  const tip = document.createElement('div');
  tip.className = 'dashboard-metrics-tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  card.appendChild(tip);
  let current = null;
  const hide = () => {
    if (current) current.classList.remove('is-hovered');
    current = null;
    tip.hidden = true;
  };
  const show = (point) => {
    if (current === point) return;
    hide();
    current = point;
    point.classList.add('is-hovered');
    tip.replaceChildren();
    ['tipTitle', 'tipX', 'tipY'].forEach((key) => {
      const text = point.dataset[key];
      if (!text) return;
      const line = document.createElement('div');
      line.className = key === 'tipTitle' ? 'dashboard-metrics-tooltip-title' : 'dashboard-metrics-tooltip-line';
      line.textContent = text;
      tip.appendChild(line);
    });
    tip.hidden = false;
    const cardRect = card.getBoundingClientRect();
    const pointRect = point.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();
    let left = pointRect.left + pointRect.width / 2 - cardRect.left - tipRect.width / 2;
    left = Math.max(4, Math.min(left, cardRect.width - tipRect.width - 4));
    let top = pointRect.top - cardRect.top - tipRect.height - 8;
    if (top < 4) top = pointRect.bottom - cardRect.top + 8;
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  };
  const pointFrom = (event) => event.target.closest?.('[data-tip-y]');
  wrap.addEventListener('mouseover', (event) => {
    const point = pointFrom(event);
    if (point) show(point);
  });
  wrap.addEventListener('mouseout', (event) => {
    const point = pointFrom(event);
    if (point && !point.contains(event.relatedTarget)) hide();
  });
  wrap.addEventListener('click', (event) => {
    const point = pointFrom(event);
    if (point) show(point);
    else hide();
  });
  wrap.addEventListener('scroll', hide, { passive: true, capture: true });
}

// "Show All Data Points": every reading at its actual time; the x-axis keeps the same
// date marks as the means view, and values appear only on hover.
function renderMetricsAllPointsChart(card, {
  title,
  samples,
  yLabel,
  valueName,
  valueFormatter,
  includeZero,
  minSpan,
}) {
  const width = 1040;
  const height = 360;
  const margin = { top: 22, right: 88, bottom: 92, left: 70 };
  const innerW = width - margin.left - margin.right;
  const innerH = height - margin.top - margin.bottom;
  const dated = samples
    .map((sample) => ({ ...sample, date: toDateObject(sample.timestamp) }))
    .filter((sample) => sample.date)
    .sort((a, b) => a.date - b.date);
  const bucketTimes = [...new Set(dated.map((sample) => dashboardMetricsBucketStart(sample.date).getTime()))].sort((a, b) => a - b);
  let minT = Math.min(bucketTimes[0], dated[0].date.getTime());
  let maxT = Math.max(bucketTimes[bucketTimes.length - 1], dated[dated.length - 1].date.getTime());
  if (maxT === minT) {
    minT -= 12 * 60 * 60 * 1000;
    maxT += 12 * 60 * 60 * 1000;
  }
  const domain = getGraphDomain(dated.map((sample) => sample.value), { includeZero, minSpan });
  const toX = (t) => margin.left + ((t - minT) / (maxT - minT)) * innerW;
  const toY = (value) => margin.top + (domain.max - value) * (innerH / (domain.max - domain.min || 1));
  const points = dated.map((sample) => ({ ...sample, t: sample.date.getTime() }));
  const bestFitPath = buildBestFitPath(points, (point) => point.t, (point) => point.value, toX, toY);
  const tickValues = Array.from({ length: 5 }, (_, idx) => domain.min + ((domain.max - domain.min) * idx) / 4);

  const yTicks = tickValues.map((value) => {
    const y = toY(value);
    return `
      <line x1="${margin.left}" y1="${y}" x2="${width - margin.right}" y2="${y}" class="emp-graph-grid"/>
      <text x="${margin.left - 10}" y="${y + 4}" text-anchor="end" class="emp-graph-axis-text">${escapeHtml(valueFormatter(value))}</text>
    `;
  }).join('');

  const xTicks = bucketTimes.map((t) => {
    const x = toX(t);
    return `
      <line x1="${x}" y1="${height - margin.bottom}" x2="${x}" y2="${height - margin.bottom + 6}" class="emp-graph-axis"/>
      <text x="${x}" y="${height - margin.bottom + 22}" text-anchor="end" transform="rotate(-60 ${x} ${height - margin.bottom + 22})" class="emp-graph-axis-text emp-graph-xlabel">${escapeHtml(dashboardMetricsBucketLabel(new Date(t)))}</text>
    `;
  }).join('');

  const circles = points.map((point) => {
    const where = [point.facilityName, point.poolLabel].filter(Boolean).join(' • ');
    return `<circle cx="${toX(point.t)}" cy="${toY(point.value)}" r="4.2" class="emp-graph-point emp-graph-point--all"
      data-tip-title="${escapeHtml(where)}"
      data-tip-x="${escapeHtml(`Time: ${formatMetricsDateTime(point.date)}`)}"
      data-tip-y="${escapeHtml(`${valueName}: ${valueFormatter(point.value)}`)}"></circle>`;
  }).join('');

  card.insertAdjacentHTML('beforeend', `
    <div class="dashboard-metrics-scroll-shell">
      <div class="emp-graph-wrap">
        <svg viewBox="0 0 ${width} ${height}" class="emp-line-graph" role="img" aria-label="${escapeHtml(title || 'Metrics graph')}">
          ${yTicks}
          <line x1="${margin.left}" y1="${margin.top}" x2="${margin.left}" y2="${height - margin.bottom}" class="emp-graph-axis"/>
          <line x1="${margin.left}" y1="${height - margin.bottom}" x2="${width - margin.right}" y2="${height - margin.bottom}" class="emp-graph-axis"/>
          ${bestFitPath ? `<path d="${bestFitPath}" class="emp-graph-bestfit"/>` : ''}
          ${circles}
          ${xTicks}
          <text x="${width / 2}" y="${height - 8}" text-anchor="middle" class="emp-graph-label">Time</text>
          <text x="18" y="${height / 2}" text-anchor="middle" transform="rotate(-90 18 ${height / 2})" class="emp-graph-label">${escapeHtml(yLabel || '')}</text>
        </svg>
      </div>
    </div>
  `);
  bindMetricsPointTooltip(card);
}

function renderMetricsLineChart(container, {
  title,
  emptyMessage,
  series,
  samples = null,
  yLabel,
  valueName = 'Value',
  valueFormatter = (value) => value.toFixed(2),
  includeZero = false,
  minSpan = 1,
} = {}) {
  const card = document.createElement('section');
  card.className = 'dashboard-metrics-chart-card';
  card.innerHTML = `<h3>${escapeHtml(title || '')}</h3>`;

  if (samples) {
    if (!samples.some((sample) => toDateObject(sample.timestamp))) {
      card.insertAdjacentHTML('beforeend', `<p class="dashboard-metrics-empty">${escapeHtml(emptyMessage || 'No data available for the selected filters.')}</p>`);
      container.appendChild(card);
      return;
    }
    container.appendChild(card);
    renderMetricsAllPointsChart(card, { title, samples, yLabel, valueName, valueFormatter, includeZero, minSpan });
    bindHorizontalScrollShadow(card.querySelector('.emp-graph-wrap'));
    return;
  }

  if (!series.length) {
    card.insertAdjacentHTML('beforeend', `<p class="dashboard-metrics-empty">${escapeHtml(emptyMessage || 'No data available for the selected filters.')}</p>`);
    container.appendChild(card);
    return;
  }

  const width = 1040;
  const height = 360;
  const margin = { top: 22, right: 88, bottom: 92, left: 70 };
  const innerW = width - margin.left - margin.right;
  const innerH = height - margin.top - margin.bottom;
  const xStep = series.length > 1 ? innerW / (series.length - 1) : 0;
  const domain = getGraphDomain(series.map((point) => point.value), { includeZero, minSpan });
  const toX = (idx) => margin.left + idx * xStep;
  const toY = (value) => margin.top + (domain.max - value) * (innerH / (domain.max - domain.min || 1));
  const points = series.map((point, idx) => ({ ...point, idx, x: toX(idx), y: toY(point.value) }));
  const linePath = points.map((point, idx) => `${idx === 0 ? 'M' : 'L'} ${point.x} ${point.y}`).join(' ');
  const bestFitPath = buildBestFitPath(points, (point) => point.idx, (point) => point.value, toX, toY);
  const tickValues = Array.from({ length: 5 }, (_, idx) => domain.min + ((domain.max - domain.min) * idx) / 4);

  const yTicks = tickValues.map((value) => {
    const y = toY(value);
    return `
      <line x1="${margin.left}" y1="${y}" x2="${width - margin.right}" y2="${y}" class="emp-graph-grid"/>
      <text x="${margin.left - 10}" y="${y + 4}" text-anchor="end" class="emp-graph-axis-text">${escapeHtml(valueFormatter(value))}</text>
    `;
  }).join('');

  const xTicks = points.map((point) => `
    <line x1="${point.x}" y1="${height - margin.bottom}" x2="${point.x}" y2="${height - margin.bottom + 6}" class="emp-graph-axis"/>
    <text x="${point.x}" y="${height - margin.bottom + 22}" text-anchor="end" transform="rotate(-60 ${point.x} ${height - margin.bottom + 22})" class="emp-graph-axis-text emp-graph-xlabel">${escapeHtml(point.label)}</text>
  `).join('');

  const circles = points.map((point) => `
    <circle cx="${point.x}" cy="${point.y}" r="5.5" style="fill: var(--poolpro-accent-start, #69140e)" stroke="#f0c9b6" stroke-width="1.4">
      <title>${escapeHtml(`${point.label}: ${valueFormatter(point.value)}`)}</title>
    </circle>
    <text x="${point.x}" y="${point.y - 10}" text-anchor="middle" class="emp-graph-point-label">${escapeHtml(valueFormatter(point.value))}</text>
  `).join('');

  card.insertAdjacentHTML('beforeend', `
    <div class="dashboard-metrics-scroll-shell">
      <div class="emp-graph-wrap">
        <svg viewBox="0 0 ${width} ${height}" class="emp-line-graph" role="img" aria-label="${escapeHtml(title || 'Metrics graph')}">
          ${yTicks}
          <line x1="${margin.left}" y1="${margin.top}" x2="${margin.left}" y2="${height - margin.bottom}" class="emp-graph-axis"/>
          <line x1="${margin.left}" y1="${height - margin.bottom}" x2="${width - margin.right}" y2="${height - margin.bottom}" class="emp-graph-axis"/>
          <path d="${linePath}" class="emp-graph-line"/>
          ${bestFitPath ? `<path d="${bestFitPath}" class="emp-graph-bestfit"/>` : ''}
          ${circles}
          ${xTicks}
          <text x="${width / 2}" y="${height - 8}" text-anchor="middle" class="emp-graph-label">Time</text>
          <text x="18" y="${height / 2}" text-anchor="middle" transform="rotate(-90 18 ${height / 2})" class="emp-graph-label">${escapeHtml(yLabel || '')}</text>
        </svg>
      </div>
    </div>
  `);
  container.appendChild(card);
  bindHorizontalScrollShadow(card.querySelector('.emp-graph-wrap'));
}

function renderMetricsScatterChart(container, {
  title,
  emptyMessage,
  points,
  xLabel,
  yLabel,
  xFormatter = (value) => value.toFixed(1),
  yFormatter = (value) => value.toFixed(2),
} = {}) {
  const card = document.createElement('section');
  card.className = 'dashboard-metrics-chart-card';
  card.innerHTML = `<h3>${escapeHtml(title || '')}</h3>`;

  if (!points.length) {
    card.insertAdjacentHTML('beforeend', `<p class="dashboard-metrics-empty">${escapeHtml(emptyMessage || 'No data available for the selected filters.')}</p>`);
    container.appendChild(card);
    return;
  }

  const width = 1040;
  const height = 360;
  const margin = { top: 24, right: 54, bottom: 72, left: 70 };
  const innerW = width - margin.left - margin.right;
  const innerH = height - margin.top - margin.bottom;
  const xDomain = getGraphDomain(points.map((point) => point.x), { includeZero: true, minSpan: 1 });
  const yDomain = getGraphDomain(points.map((point) => point.y), { includeZero: true, minSpan: 0.2 });
  const toX = (value) => margin.left + ((value - xDomain.min) / (xDomain.max - xDomain.min || 1)) * innerW;
  const toY = (value) => margin.top + ((yDomain.max - value) / (yDomain.max - yDomain.min || 1)) * innerH;
  const circles = points.map((point) => `
    <circle cx="${toX(point.x)}" cy="${toY(point.y)}" r="5.2" class="emp-graph-point emp-graph-point--scatter"
      data-tip-title="${escapeHtml(point.label)}"
      data-tip-x="${escapeHtml(`CYA: ${xFormatter(point.x)}`)}"
      data-tip-y="${escapeHtml(`Cl variance: ${yFormatter(point.y)}`)}"></circle>
  `).join('');

  const xTicks = Array.from({ length: 5 }, (_, idx) => xDomain.min + ((xDomain.max - xDomain.min) * idx) / 4)
    .map((value) => `
      <line x1="${toX(value)}" y1="${height - margin.bottom}" x2="${toX(value)}" y2="${height - margin.bottom + 6}" class="emp-graph-axis"/>
      <text x="${toX(value)}" y="${height - margin.bottom + 22}" text-anchor="middle" class="emp-graph-axis-text">${escapeHtml(xFormatter(value))}</text>
    `).join('');

  const yTicks = Array.from({ length: 5 }, (_, idx) => yDomain.min + ((yDomain.max - yDomain.min) * idx) / 4)
    .map((value) => `
      <line x1="${margin.left}" y1="${toY(value)}" x2="${width - margin.right}" y2="${toY(value)}" class="emp-graph-grid"/>
      <text x="${margin.left - 10}" y="${toY(value) + 4}" text-anchor="end" class="emp-graph-axis-text">${escapeHtml(yFormatter(value))}</text>
    `).join('');

  card.insertAdjacentHTML('beforeend', `
    <div class="dashboard-metrics-scroll-shell">
      <div class="emp-graph-wrap">
        <svg viewBox="0 0 ${width} ${height}" class="emp-line-graph" role="img" aria-label="${escapeHtml(title || 'Metrics scatter graph')}">
          ${yTicks}
          <line x1="${margin.left}" y1="${margin.top}" x2="${margin.left}" y2="${height - margin.bottom}" class="emp-graph-axis"/>
          <line x1="${margin.left}" y1="${height - margin.bottom}" x2="${width - margin.right}" y2="${height - margin.bottom}" class="emp-graph-axis"/>
          ${circles}
          ${xTicks}
          <text x="${width / 2}" y="${height - 8}" text-anchor="middle" class="emp-graph-label">${escapeHtml(xLabel || '')}</text>
          <text x="18" y="${height / 2}" text-anchor="middle" transform="rotate(-90 18 ${height / 2})" class="emp-graph-label">${escapeHtml(yLabel || '')}</text>
        </svg>
      </div>
    </div>
  `);
  container.appendChild(card);
  bindMetricsPointTooltip(card);
  bindHorizontalScrollShadow(card.querySelector('.emp-graph-wrap'));
}

function renderDashboardMetrics() {
  const container = document.getElementById('dashboardMetricsContent');
  if (!container) return;
  if (!isSupervisor()) {
    container.innerHTML = '<p style="padding:16px;color:#c0392b;">You do not have permission to view dashboard metrics.</p>';
    return;
  }

  const groupedMarkets = groupPoolsByMarket(poolsCache);
  const visibleMarkets = getVisibleDashboardMarkets(
    Object.fromEntries(groupedMarkets.map(({ market, pools }) => [market, pools]))
  );
  if (!visibleMarkets.length) {
    container.innerHTML = '<p style="padding:16px;color:#666;">No markets selected. Enable markets in Settings.</p>';
    return;
  }
  if (dashboardMetricsFilters.market !== 'all' && !visibleMarkets.includes(dashboardMetricsFilters.market)) {
    dashboardMetricsFilters.market = 'all';
  }
  if (dashboardMetricsFilters.pool !== 'all') {
    const selectedPool = getDashboardPoolDocByName(dashboardMetricsFilters.pool);
    const selectedPoolMarket = selectedPool ? getPrimaryMarketName(selectedPool) : null;
    if (!selectedPool || (dashboardMetricsFilters.market !== 'all' && selectedPoolMarket !== dashboardMetricsFilters.market)) {
      dashboardMetricsFilters.pool = 'all';
    }
  }

  container.innerHTML = '';
  const filterBar = document.createElement('div');
  filterBar.className = 'emp-global-filter-bar dashboard-metrics-filter-bar';
  filterBar.innerHTML = `
    <span class="filter-by-label">Filter By:</span>
    <select id="dashboardMetricsMarketFilter" class="training-filter-select">
      <option value="all">All Markets</option>
    </select>
    <select id="dashboardMetricsPoolFilter" class="training-filter-select">
      <option value="all">All Pools</option>
    </select>
    <select id="dashboardMetricsTimeFilter" class="training-filter-select">
      <option value="This Calendar Year">This Calendar Year</option>
      <option value="Past Week">Past Week</option>
      <option value="Past 2 Weeks">Past 2 Weeks</option>
      <option value="Past Month">Past Month</option>
      <option value="Past 3 Months">Past 3 Months</option>
      <option value="All Time">All Time</option>
    </select>
    <select id="dashboardMetricsPointsFilter" class="training-filter-select" aria-label="Data points">
      <option value="all">Show All Data Points</option>
      <option value="means">Only show means at x-axis benchmark values</option>
    </select>
  `;
  container.appendChild(filterBar);

  const marketSelect = filterBar.querySelector('#dashboardMetricsMarketFilter');
  const poolSelect = filterBar.querySelector('#dashboardMetricsPoolFilter');
  const timeSelect = filterBar.querySelector('#dashboardMetricsTimeFilter');
  const pointsSelect = filterBar.querySelector('#dashboardMetricsPointsFilter');

  visibleMarkets.forEach((market) => {
    const option = document.createElement('option');
    option.value = market;
    option.textContent = market;
    marketSelect.appendChild(option);
  });
  marketSelect.value = dashboardMetricsFilters.market;
  if (marketSelect.value !== dashboardMetricsFilters.market) {
    dashboardMetricsFilters.market = 'all';
    marketSelect.value = 'all';
  }

  const visibleMarketSet = new Set(visibleMarkets);
  const eligiblePools = groupedMarkets
    .filter(({ market }) => visibleMarketSet.has(market) && (dashboardMetricsFilters.market === 'all' || market === dashboardMetricsFilters.market))
    .flatMap(({ market, pools }) => pools.map((pool) => ({ market, pool })));
  eligiblePools.forEach(({ market, pool }) => {
    const option = document.createElement('option');
    option.value = getPoolName(pool);
    option.textContent = getPoolName(pool);
    option.dataset.market = market;
    poolSelect.appendChild(option);
  });
  poolSelect.value = dashboardMetricsFilters.pool;
  if (poolSelect.value !== dashboardMetricsFilters.pool) {
    dashboardMetricsFilters.pool = 'all';
    poolSelect.value = 'all';
  }

  timeSelect.value = dashboardMetricsFilters.time;
  if (dashboardMetricsFilters.points !== 'means') dashboardMetricsFilters.points = 'all';
  pointsSelect.value = dashboardMetricsFilters.points;

  marketSelect.addEventListener('change', () => {
    dashboardMetricsFilters.market = marketSelect.value || 'all';
    dashboardMetricsFilters.pool = 'all';
    renderDashboardMetrics();
  });
  poolSelect.addEventListener('change', () => {
    dashboardMetricsFilters.pool = poolSelect.value || 'all';
    renderDashboardMetrics();
  });
  timeSelect.addEventListener('change', () => {
    dashboardMetricsFilters.time = timeSelect.value || 'All Time';
    renderDashboardMetrics();
  });
  pointsSelect.addEventListener('change', () => {
    dashboardMetricsFilters.points = pointsSelect.value === 'means' ? 'means' : 'all';
    renderDashboardMetrics();
  });

  const grid = document.createElement('div');
  grid.className = 'dashboard-metrics-grid';
  container.appendChild(grid);

  const showAllPoints = dashboardMetricsFilters.points !== 'means';
  const phSamples = buildChemMetricSamples('ph');
  const clSamples = buildChemMetricSamples('cl');
  const cyaSamples = buildCyaMetricSamples();
  const phSeries = buildAverageMetricSeries(phSamples);
  const clSeries = buildAverageMetricSeries(clSamples);
  const cyaSeries = buildAverageMetricSeries(cyaSamples);
  const clVariancePoints = buildDailyClVarianceVsCyaPoints();

  renderMetricsLineChart(grid, {
    title: 'pH vs Time',
    emptyMessage: 'No pH readings match the selected filters.',
    series: phSeries,
    samples: showAllPoints ? phSamples : null,
    yLabel: showAllPoints ? 'pH' : 'Average pH',
    valueName: 'pH',
    valueFormatter: (value) => value.toFixed(2),
    minSpan: 0.2,
  });
  renderMetricsLineChart(grid, {
    title: 'Cl Level vs Time',
    emptyMessage: 'No chlorine readings match the selected filters.',
    series: clSeries,
    samples: showAllPoints ? clSamples : null,
    yLabel: showAllPoints ? 'Cl' : 'Average Cl',
    valueName: 'Cl',
    valueFormatter: (value) => value.toFixed(2),
    includeZero: true,
    minSpan: 1,
  });
  renderMetricsLineChart(grid, {
    title: 'CYA Level vs Time',
    emptyMessage: 'No CYA readings match the selected filters.',
    series: cyaSeries,
    samples: showAllPoints ? cyaSamples : null,
    yLabel: showAllPoints ? 'CYA' : 'Average CYA',
    valueName: 'CYA',
    valueFormatter: (value) => value.toFixed(1),
    includeZero: true,
    minSpan: 5,
  });
  renderMetricsScatterChart(grid, {
    title: 'Daily Cl Variance vs CYA Level',
    emptyMessage: 'You need same-day Cl and CYA readings to draw this graph.',
    points: clVariancePoints,
    xLabel: 'Average CYA',
    yLabel: 'Daily Cl Variance',
    xFormatter: (value) => value.toFixed(1),
    yFormatter: (value) => value.toFixed(2),
  });
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function parseScaleNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function mixColor(startHex, endHex, amount) {
  const parse = (hex) => {
    const clean = hex.replace('#', '');
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  };
  const [sr, sg, sb] = parse(startHex);
  const [er, eg, eb] = parse(endHex);
  const t = clampNumber(amount, 0, 1);
  const toHex = (n) => Math.round(n).toString(16).padStart(2, '0');
  return `#${toHex(sr + (er - sr) * t)}${toHex(sg + (eg - sg) * t)}${toHex(sb + (eb - sb) * t)}`;
}

function colorFromStops(value, stops) {
  const v = clampNumber(value, stops[0].value, stops[stops.length - 1].value);
  for (let i = 0; i < stops.length - 1; i++) {
    const current = stops[i];
    const next = stops[i + 1];
    if (v >= current.value && v <= next.value) {
      const span = next.value - current.value || 1;
      return mixColor(current.color, next.color, (v - current.value) / span);
    }
  }
  return stops[stops.length - 1].color;
}

const DUTY_SCALE_RED = '#a40000';
const DUTY_SCALE_YELLOW = '#d4a900';
const DUTY_SCALE_GREEN = '#18873b';

function getDutyScaleConfig(type, rawValue) {
  const value = parseScaleNumber(rawValue);
  if (value === null) return null;

  if (type === 'cya') {
    return {
      percent: clampNumber(value, 0, 100),
      color: colorFromStops(value, [
        { value: 0, color: DUTY_SCALE_RED },
        { value: 10, color: DUTY_SCALE_RED },
        { value: 30, color: DUTY_SCALE_YELLOW },
        { value: 50, color: DUTY_SCALE_GREEN },
        { value: 60, color: DUTY_SCALE_YELLOW },
        { value: 70, color: DUTY_SCALE_RED },
        { value: 100, color: DUTY_SCALE_RED },
      ]),
      trackClass: 'duty-scale-track-cya',
    };
  }

  if (type === 'acid') {
    return {
      percent: clampNumber((value / 30) * 100, 0, 100),
      color: colorFromStops(value, [
        { value: 0, color: DUTY_SCALE_RED },
        { value: 15, color: DUTY_SCALE_YELLOW },
        { value: 30, color: DUTY_SCALE_GREEN },
      ]),
      trackClass: 'duty-scale-track-acid',
    };
  }

  return {
    percent: clampNumber(value, 0, 100),
    color: colorFromStops(value, [
      { value: 0, color: DUTY_SCALE_RED },
      { value: 50, color: DUTY_SCALE_YELLOW },
      { value: 100, color: DUTY_SCALE_GREEN },
    ]),
    trackClass: 'duty-scale-track-linear',
  };
}

function dutyScaleHtml(label, value, unit, type) {
  const config = getDutyScaleConfig(type, value);
  if (!config) return '';
  const displayValue = `${escapeHtml(value)}${escapeHtml(unit || '')}`;
  return `
    <div class="duty-scale-row">
      <div class="duty-scale-label-row">
        <span>${escapeHtml(label)}</span>
        <strong>${displayValue}</strong>
      </div>
      <div class="duty-scale-track ${config.trackClass}">
        <span class="duty-scale-marker" style="left:${config.percent}%;background:${config.color};"></span>
      </div>
    </div>
  `;
}

// DES Logbook Form photos are stored the same way as duty photos, in their own collection
const FIRESTORE_DES_LOGBOOK_PHOTO_STORAGE = 'firestoreDesLogbookPhoto';

function isDesLogbookPhoto(photo) {
  const url = String(photo?.url || '');
  return photo?.source === FIRESTORE_DES_LOGBOOK_PHOTO_STORAGE || url.startsWith(`${FIRESTORE_DES_LOGBOOK_PHOTO_STORAGE}:`);
}

function isFirestoreDutyPhoto(photo) {
  const url = String(photo?.url || '');
  return photo?.source === FIRESTORE_DUTY_PHOTO_STORAGE || url.startsWith(`${FIRESTORE_DUTY_PHOTO_STORAGE}:`) || isDesLogbookPhoto(photo);
}

function getDutyPhotoCacheKey(photo) {
  const url = String(photo?.url || '');
  if (url.startsWith(`${FIRESTORE_DUTY_PHOTO_STORAGE}:`)) return url;
  if (photo?.submissionId && photo?.photoId) {
    return `${FIRESTORE_DUTY_PHOTO_STORAGE}:${photo.submissionId}:${photo.photoId}`;
  }
  return url || `${photo?.submissionId || ''}:${photo?.photoId || ''}`;
}

async function getFirestoreDutyPhotoDataUrl(photo) {
  const cacheKey = getDutyPhotoCacheKey(photo);
  if (dutyPhotoDataUrlMap.has(cacheKey)) return dutyPhotoDataUrlMap.get(cacheKey);

  let submissionId = String(photo?.submissionId || '');
  let photoId = String(photo?.photoId || '');
  if ((!submissionId || !photoId) && (cacheKey.startsWith(`${FIRESTORE_DUTY_PHOTO_STORAGE}:`) || cacheKey.startsWith(`${FIRESTORE_DES_LOGBOOK_PHOTO_STORAGE}:`))) {
    const parts = cacheKey.split(':');
    submissionId = submissionId || parts[1] || '';
    photoId = photoId || parts[2] || '';
  }
  if (!submissionId || !photoId) throw new Error('Duty photo reference is incomplete.');

  const mediaCollection = isDesLogbookPhoto(photo) ? 'desLogbookSubmissionMedia' : 'dutySubmissionMedia';
  const chunksSnap = await getDocs(collection(db, mediaCollection, submissionId, 'photos', photoId, 'chunks'));
  const chunks = chunksSnap.docs
    .map((docSnap) => ({ id: docSnap.id, ...(docSnap.data() || {}) }))
    .sort((a, b) => Number(a.index ?? a.id) - Number(b.index ?? b.id))
    .map((chunk) => chunk.data || '');

  if (!chunks.length) throw new Error('Duty photo chunks were not found.');

  const prefix = photo.dataUrlPrefix || `data:${photo.contentType || 'image/jpeg'};base64`;
  const dataUrl = `${prefix},${chunks.join('')}`;
  dutyPhotoDataUrlMap.set(cacheKey, dataUrl);
  return dataUrl;
}

function getDesInspectionPhotoCacheKey(photo) {
  const url = String(photo?.url || '');
  if (url.startsWith(`${FIRESTORE_DES_PRE_INSPECTION_PHOTO_STORAGE}:`)) return url;
  if (photo?.submissionId && photo?.photoId) {
    return `${FIRESTORE_DES_PRE_INSPECTION_PHOTO_STORAGE}:${photo.submissionId}:${photo.photoId}`;
  }
  return url || `${photo?.submissionId || ''}:${photo?.photoId || ''}`;
}

async function getFirestoreDesInspectionPhotoDataUrl(photo) {
  const cacheKey = getDesInspectionPhotoCacheKey(photo);
  if (desInspectionPhotoDataUrlMap.has(cacheKey)) return desInspectionPhotoDataUrlMap.get(cacheKey);

  let submissionId = String(photo?.submissionId || '');
  let photoId = String(photo?.photoId || '');
  if ((!submissionId || !photoId) && cacheKey.startsWith(`${FIRESTORE_DES_PRE_INSPECTION_PHOTO_STORAGE}:`)) {
    const parts = cacheKey.split(':');
    submissionId = submissionId || parts[1] || '';
    photoId = photoId || parts[2] || '';
  }
  if (!submissionId || !photoId) throw new Error('DES pre-inspection photo reference is incomplete.');

  const chunksSnap = await getDocs(collection(db, 'desPreInspectionMedia', submissionId, 'photos', photoId, 'chunks'));
  const chunks = chunksSnap.docs
    .map((docSnap) => ({ id: docSnap.id, ...(docSnap.data() || {}) }))
    .sort((a, b) => Number(a.index ?? a.id) - Number(b.index ?? b.id))
    .map((chunk) => chunk.data || '');
  if (!chunks.length) throw new Error('DES pre-inspection photo chunks were not found.');

  const prefix = photo.dataUrlPrefix || `data:${photo.contentType || 'image/jpeg'};base64`;
  const dataUrl = `${prefix},${chunks.join('')}`;
  desInspectionPhotoDataUrlMap.set(cacheKey, dataUrl);
  return dataUrl;
}

function getDesInspectionItems(sub) {
  if (Array.isArray(sub?.inspectionItems)) return sub.inspectionItems;
  if (sub?.answers && typeof sub.answers === 'object') {
    return Object.entries(sub.answers).map(([id, item]) => ({
      id,
      label: item?.label || id,
      answer: item?.answer || '',
      notes: item?.notes || '',
      photos: item?.photos || [],
    }));
  }
  return [];
}

async function hydrateDesInspectionPhotos(root) {
  const images = Array.from(root.querySelectorAll('[data-des-photo-meta]'));
  await Promise.all(images.map(async (img) => {
    try {
      const meta = JSON.parse(decodeURIComponent(img.dataset.desPhotoMeta || ''));
      const fullUrl = await getFirestoreDesInspectionPhotoDataUrl(meta);
      img.src = fullUrl;
      img.dataset.fullUrl = fullUrl;
      img.classList.remove('duty-report-photo--loading');
      img.addEventListener('click', () => window.openPhotoModal(fullUrl, images.map((node) => node.dataset.fullUrl).filter(Boolean)));
    } catch (err) {
      console.error('[DES] Could not load submitted photo:', err);
      img.classList.remove('duty-report-photo--loading');
      img.classList.add('duty-report-photo--error');
    }
  }));
}

function openDesPreInspectionModal(sub) {
  let modal = document.getElementById('desInspectionModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'desInspectionModal';
    modal.className = 'duty-report-modal des-inspection-modal';
    modal.addEventListener('click', (event) => {
      if (event.target === modal) window.closeDesPreInspectionModal();
    });
    document.body.appendChild(modal);
  }

  const esc = escapeHtml;
  const ts = toDateObject(sub.timestamp);
  const photoHtml = (photos) => {
    if (!Array.isArray(photos) || !photos.length) return '';
    return `<div class="duty-report-photo-grid des-inspection-photo-grid">
      ${photos.map((photo) => {
        const meta = encodeURIComponent(JSON.stringify(photo || {}));
        return `<img src="${EMPTY_INLINE_IMAGE}" alt="${esc(photo?.name || 'DES photo')}" class="duty-report-photo duty-report-photo--loading" data-des-photo-meta="${meta}">`;
      }).join('')}
    </div>`;
  };
  const items = getDesInspectionItems(sub);
  modal.innerHTML = `
    <div class="duty-report-modal-card des-inspection-modal-card">
      <div class="modal-header duty-report-modal-header">
        <h2>DES Pre-Inspection</h2>
        <button type="button" class="close" onclick="window.closeDesPreInspectionModal()">&times;</button>
      </div>
      <div class="duty-report-modal-scroll">
        <div class="duty-report-meta">
          <p><strong>Pool:</strong> ${esc(sub.pool || '—')}</p>
          <p><strong>Respondent:</strong> ${esc(getSubmissionRespondentName(sub))}</p>
          <p><strong>Submitted:</strong> ${ts ? ts.toLocaleString() : '—'}</p>
        </div>
        <section class="des-inspection-item-list">
          ${items.length ? items.map((item) => {
            const answerLower = (item.answer || '').trim().toLowerCase();
            const isYes = answerLower === 'yes';
            return `
              <article class="des-inspection-review-item">
                <p class="des-inspection-question">${esc(item.label || item.id || 'Inspection item')}</p>
                <p class="des-inspection-answer${isYes ? '' : ' des-inspection-answer--fail'}">
                  <strong>Answer:</strong> ${esc(item.answer || '—')}
                </p>
                ${item.notes ? `<p class="des-inspection-notes"><strong>Notes:</strong> ${esc(item.notes)}</p>` : ''}
                ${photoHtml(item.photos)}
              </article>`;
          }).join('') : '<p>No inspection item details were recorded.</p>'}
        </section>
      </div>
    </div>`;

  openPoolProModal(modal);
  hydrateDesInspectionPhotos(modal).catch((err) => {
    console.error('[DES] Could not hydrate submitted photos:', err);
  });
}

window.closeDesPreInspectionModal = function closeDesPreInspectionModal() {
  const modal = document.getElementById('desInspectionModal');
  if (!modal) return;
  closePoolProModal(modal);
};

function openSignageModal(sub) {
  let modal = document.getElementById('signageReportModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'signageReportModal';
    modal.className = 'duty-report-modal des-inspection-modal';
    modal.addEventListener('click', (event) => {
      if (event.target === modal) closeSignageModal();
    });
    document.body.appendChild(modal);
  }

  const esc = escapeHtml;
  const ts = toDateObject(sub.timestamp);
  const signagePhotos = sub.signagePhotos || {};

  const SIGNAGE_CANONICAL_ORDER = ['poolRulesSign', 'shallowWaterNoDiving', 'noLifeguardOnDuty'];
  const SIGNAGE_CANONICAL_LABELS = {
    poolRulesSign: 'Pool Rules Sign',
    shallowWaterNoDiving: 'Shallow Water, No Diving Signs',
    noLifeguardOnDuty: 'No Lifeguard On Duty Signs',
  };
  const signageSortKey = (cat) => {
    for (let i = 0; i < SIGNAGE_CANONICAL_ORDER.length; i++) {
      if (cat === SIGNAGE_CANONICAL_ORDER[i] || cat.endsWith(`_${SIGNAGE_CANONICAL_ORDER[i]}`)) {
        const poolNum = (cat.match(/^pool(\d+)_/) || [])[1];
        return (poolNum ? parseInt(poolNum, 10) : 0) * 100 + i;
      }
    }
    return 999;
  };

  const photoSectionHtml = (label, photos) => {
    if (!photos?.length) return '';
    const imgs = photos.map((p) => {
      const meta = encodeURIComponent(JSON.stringify({
        url: p.url || '',
        name: p.name || '',
        source: p.source || '',
        contentType: p.contentType || '',
        dataUrlPrefix: p.dataUrlPrefix || '',
        photoId: p.photoId || '',
        submissionId: p.submissionId || sub.id || '',
      }));
      return `<img src="${EMPTY_INLINE_IMAGE}" alt="${esc(p.name || 'photo')}" class="duty-report-photo duty-report-photo--loading" data-duty-photo-meta="${meta}">`;
    }).join('');
    return `<section class="duty-report-photo-section"><h4>${esc(label)}</h4><div class="duty-report-photo-grid">${imgs}</div></section>`;
  };

  const signageSectionsHtml = Object.entries(signagePhotos)
    .filter(([, list]) => Array.isArray(list) && list.length)
    .sort(([a], [b]) => signageSortKey(a) - signageSortKey(b))
    .map(([category, list]) => {
      const first = list[0] || {};
      const baseCategory = category.replace(/^pool\d+_/, '');
      const poolMatch = category.match(/^(pool\d+)_/);
      const poolPrefix = poolMatch ? `${poolMatch[1].replace('pool', 'Pool ')} — ` : '';
      const label = first.groupTitle || (poolPrefix + (SIGNAGE_CANONICAL_LABELS[baseCategory] || baseCategory.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())));
      return photoSectionHtml(label, list);
    }).join('');

  modal.innerHTML = `
    <div class="duty-report-modal-card des-inspection-modal-card">
      <div class="modal-header duty-report-modal-header">
        <h2>Pool Area Signage</h2>
        <button type="button" class="close" onclick="closeSignageModal()">&times;</button>
      </div>
      <div class="duty-report-modal-scroll">
        <div class="duty-report-meta">
          <p><strong>Pool:</strong> ${esc(sub.pool || sub.facilityName || '—')}</p>
          <p><strong>Submitted by:</strong> ${esc(getSubmissionRespondentName(sub))}</p>
          <p><strong>Submitted:</strong> ${ts ? ts.toLocaleString() : '—'}</p>
        </div>
        ${signageSectionsHtml || '<p style="padding:16px;color:#aaa;">No signage photos found.</p>'}
      </div>
    </div>`;

  openPoolProModal(modal);
  hydrateDutyReportPhotos(modal).catch((err) => {
    console.error('[Signage] Could not hydrate photos:', err);
  });
}

window.closeSignageModal = function closeSignageModal() {
  const modal = document.getElementById('signageReportModal');
  if (!modal) return;
  closePoolProModal(modal);
};

async function hydrateDutyReportPhotos(root) {
  if (!root) return;
  const images = Array.from(root.querySelectorAll('[data-duty-photo-meta]'));
  await Promise.all(images.map(async (img) => {
    try {
      const meta = JSON.parse(decodeURIComponent(img.dataset.dutyPhotoMeta || ''));
      const fullUrl = isFirestoreDutyPhoto(meta)
        ? await getFirestoreDutyPhotoDataUrl(meta)
        : (meta.url || img.getAttribute('src') || '');
      if (!fullUrl) throw new Error('Duty photo URL is missing.');
      img.src = fullUrl;
      img.dataset.fullUrl = fullUrl;
      img.title = meta.name || 'photo';
      img.classList.remove('duty-report-photo--loading', 'duty-report-photo--error');
      img.onclick = () => window.openPhotoModal(
        fullUrl,
        images.map((node) => node.dataset.fullUrl).filter(Boolean)
      );
    } catch (err) {
      console.error('[Duties] Could not load submitted photo:', err);
      img.classList.remove('duty-report-photo--loading');
      img.classList.add('duty-report-photo--error');
      img.removeAttribute('onclick');
      img.title = 'Unable to load photo';
    }
  }));
}

function openDutyFormModal(sub) {
  let modal = document.getElementById('dutyFormModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'dutyFormModal';
    modal.addEventListener('click', (e) => { if (e.target === modal) window.closeDutyFormModal(); });
    document.body.appendChild(modal);
  }
  modal.className = 'duty-report-modal';
  modal.style.cssText = '';

  const ts = toDateObject(sub.timestamp);
  const esc = escapeHtml;
  const reportTitle = getDutyReportTitle(sub);
  const managerPanelTitle = sub?.reportType === 'managerial' ? 'Chemical Inventory Log Details' : 'Managers Only';

  const photoSectionHtml = (label, photos) => {
    if (!photos?.length) return '';
    const imgs = photos.map((p) => {
      const meta = encodeURIComponent(JSON.stringify({
        url: p.url || '',
        name: p.name || '',
        source: p.source || '',
        contentType: p.contentType || '',
        dataUrlPrefix: p.dataUrlPrefix || '',
        photoId: p.photoId || '',
        submissionId: p.submissionId || sub.id || '',
      }));
      const initialSrc = isFirestoreDutyPhoto(p) ? EMPTY_INLINE_IMAGE : esc(p.url || EMPTY_INLINE_IMAGE);
      const loadingClass = isFirestoreDutyPhoto(p) ? ' duty-report-photo--loading' : '';
      return `<img src="${initialSrc}" alt="photo" class="duty-report-photo${loadingClass}"
           data-duty-photo-meta="${meta}" />`;
    }).join('');
    return `<section class="duty-report-photo-section">
      <h4>${esc(label)}</h4>
      <div class="duty-report-photo-grid">${imgs}</div>
    </section>`;
  };

  const photos = sub.photos || {};

  // Canonical signage category display order
  const SIGNAGE_CANONICAL_ORDER = ['poolRulesSign', 'shallowWaterNoDiving', 'noLifeguardOnDuty'];
  const SIGNAGE_CANONICAL_LABELS = {
    poolRulesSign: 'Pool Rules Sign',
    shallowWaterNoDiving: 'Shallow Water, No Diving Signs',
    noLifeguardOnDuty: 'No Lifeguard On Duty Signs',
  };
  const signageSortKey = (cat) => {
    for (let i = 0; i < SIGNAGE_CANONICAL_ORDER.length; i++) {
      if (cat === SIGNAGE_CANONICAL_ORDER[i] || cat.endsWith(`_${SIGNAGE_CANONICAL_ORDER[i]}`)) {
        const poolNum = (cat.match(/^pool(\d+)_/) || [])[1];
        return (poolNum ? parseInt(poolNum, 10) : 0) * 100 + i;
      }
    }
    return 999;
  };
  const rawSignagePhotos = photos.signage || sub.signagePhotos || {};
  const signagePhotoSectionsHtml = Object.entries(rawSignagePhotos)
    .filter(([, list]) => Array.isArray(list) && list.length)
    .sort(([a], [b]) => signageSortKey(a) - signageSortKey(b))
    .map(([category, list]) => {
      const first = list[0] || {};
      const baseCategory = category.replace(/^pool\d+_/, '');
      const poolMatch = category.match(/^(pool\d+)_/);
      const poolPrefix = poolMatch ? `${poolMatch[1].replace('pool', 'Pool ')} — ` : '';
      const label = first.groupTitle || (poolPrefix + (SIGNAGE_CANONICAL_LABELS[baseCategory] || baseCategory.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())));
      return photoSectionHtml(label, list);
    }).join('');
  const hasSignagePhotos = !!signagePhotoSectionsHtml;
  const hasValue = (value) => value !== null && value !== undefined && value !== '';
  const hasManagerData = hasValue(sub.bleachVolume) || hasValue(sub.muriaticAcid) ||
    hasValue(sub.shockGranular) || (sub.cyaReadings && Object.keys(sub.cyaReadings).length > 0) ||
    photos.bleach?.length || hasSignagePhotos;

  let cyaHtml = '';
  if (sub.cyaReadings && Object.keys(sub.cyaReadings).length) {
    const rows = Object.entries(sub.cyaReadings).map(([k, v]) => {
      const label = sub.cyaReadingLabels?.[k] || k.replace(/^pool(\d+)$/i, 'Pool $1').replace('pool', 'Pool ');
      return dutyScaleHtml(`${label} CYA`, v, '', 'cya');
    }).join('');
    cyaHtml = `<div class="duty-scale-group"><h4>CYA Levels</h4>${rows}</div>`;
  }

  modal.innerHTML = `
    <div class="duty-report-modal-card">
      <div class="modal-header duty-report-modal-header">
        <h2>${esc(reportTitle)}</h2>
        <button type="button" class="close" onclick="window.closeDutyFormModal()">&times;</button>
      </div>
      <div class="duty-report-modal-scroll">
        <div class="duty-report-meta">
          <p><strong>Pool:</strong> ${esc(sub.pool)}</p>
          <p><strong>Submitted by:</strong> ${esc(getSubmissionRespondentName(sub))}</p>
          <p><strong>Submitted:</strong> ${ts ? ts.toLocaleString() : '—'}</p>
        </div>

        ${photoSectionHtml('Deck', photos.deck)}
        ${photoSectionHtml('Pool', photos.pool)}
        ${photoSectionHtml('Skimmers', photos.skimmers)}
        ${photoSectionHtml('Bathrooms', photos.bathrooms)}
        ${photoSectionHtml('Damaged Equipment', photos.damaged)}
        ${photoSectionHtml('Bleach Feeders', photos.bleachFeeders)}
        ${photoSectionHtml('DES Logbooks', photos.desLogbooks)}
        ${photoSectionHtml('Fill Lines', photos.fillLines)}

        ${sub.damagedNotes ? `<div class="duty-report-notes"><strong>Damaged Equipment Notes:</strong><span>${esc(sub.damagedNotes)}</span></div>` : ''}
        ${sub.otherNotes ? `<div class="duty-report-notes"><strong>Other Notes:</strong><span>${esc(sub.otherNotes)}</span></div>` : ''}

        ${hasManagerData ? `
        <section class="duty-report-manager-panel">
          <h3>${esc(managerPanelTitle)}</h3>
          ${photoSectionHtml('Bleach Barrels', photos.bleach)}
          ${dutyScaleHtml('Bleach Volume', sub.bleachVolume, '%', 'linear')}
          ${dutyScaleHtml('Muriatic Acid', sub.muriaticAcid, ' gal', 'acid')}
          ${dutyScaleHtml('Shock / Granular', sub.shockGranular, '%', 'linear')}
          ${cyaHtml}
          ${hasSignagePhotos ? `<h4 style="margin:16px 0 8px;color:#eef1f6;">Pool Area Signage</h4>${signagePhotoSectionsHtml}` : ''}
        </section>` : ''}
      </div>
    </div>`;

  openPoolProModal(modal);
  hydrateDutyReportPhotos(modal).catch((err) => {
    console.error('[Duties] Could not hydrate submitted photos:', err);
  });
}

window.closeDutyFormModal = function closeDutyFormModal() {
  const modal = document.getElementById('dutyFormModal');
  if (!modal) return;
  closePoolProModal(modal);
};

// ---- Submitted-form viewer for the To Do List's Task History proof links: each form opens the
// same way it is shown elsewhere on the site (Operations Dashboard rows and report windows). ----

// A report window (same frame as Opening and Closing Reports) holding a dashboard-style table
function openSubmissionTableModal(sub, title, buildTable, extraHtml = '') {
  // Shares the Opening and Closing Reports window (and its styling); each viewer rewrites its contents
  let modal = document.getElementById('dutyFormModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'dutyFormModal';
    modal.addEventListener('click', (event) => { if (event.target === modal) window.closeDutyFormModal(); });
    document.body.appendChild(modal);
  }
  modal.className = 'duty-report-modal';
  modal.style.cssText = '';
  const ts = toDateObject(sub.timestamp) || toDateObject(sub.submittedAtIso);
  modal.innerHTML = `
    <div class="duty-report-modal-card">
      <div class="modal-header duty-report-modal-header">
        <h2>${escapeHtml(title)}</h2>
        <button type="button" class="close" aria-label="Close">&times;</button>
      </div>
      <div class="duty-report-modal-scroll">
        <div class="duty-report-meta">
          <p><strong>Pool:</strong> ${escapeHtml(sub.pool || sub.poolLocation || sub.facilityName || '—')}</p>
          <p><strong>Submitted by:</strong> ${escapeHtml(getSubmissionRespondentName(sub))}</p>
          <p><strong>Submitted:</strong> ${ts ? ts.toLocaleString() : '—'}</p>
        </div>
        <div class="submission-table-host"></div>
        ${extraHtml}
      </div>
    </div>`;
  modal.querySelector('.close')?.addEventListener('click', () => closePoolProModal(modal));
  const host = modal.querySelector('.submission-table-host');
  host.appendChild(buildTable());
  wrapResponsiveTables(host);
  openPoolProModal(modal);
  return modal;
}

// Pool Chemistry Log: one row per pool, exactly like the Hourly Status Reports rows
// (photo flags on the facility, pop-up details and concern colours on pH / Cl)
function openChemistrySubmissionModal(log) {
  const facilityName = log.poolLocation || log.pool || log.facilityName || '';
  const poolDoc = poolsCacheAll.find((pool) => getPoolName(pool) === facilityName) || null;
  const poolCount = Math.max(1, Number(poolDoc?.numPools || poolDoc?.poolCount || 0), ...Object.keys(log)
    .map((key) => (key.startsWith('secondaryPool') ? 2 : Number((key.match(/^pool(\d+)(PH|Cl)$/) || [])[1] || 1))));
  openSubmissionTableModal(log, 'Pool Chemistry Log', () => {
    const table = document.createElement('table');
    table.className = 'data-table dashboard-pool-table dashboard-detail-table dashboard-chemistry-table';
    table.innerHTML = '<thead><tr><th>Facility Name</th><th>Pool</th><th>pH</th><th>Cl</th></tr></thead>';
    const tbody = document.createElement('tbody');
    for (let poolIdx = 0; poolIdx < poolCount; poolIdx++) {
      const fields = poolFieldNames(poolIdx);
      const phVal = log?.[fields.ph] || '';
      const clVal = log?.[fields.cl] || '';
      if (!phVal && !clVal) continue;
      const tr = document.createElement('tr');
      tr.innerHTML = '<td></td><td></td><td></td><td></td>';
      const cells = tr.querySelectorAll('td');
      fillFacilityCellWithControllerFlag(cells[0], facilityName, log, poolIdx);
      cells[1].textContent = `Pool ${poolIdx + 1}`;
      fillDashboardValueCell(cells[2], { value: phVal || '—', log, concern: phVal ? getPhConcernLevel(facilityName, poolIdx, phVal) : 'none' });
      fillDashboardValueCell(cells[3], { value: clVal || '—', log, concern: clVal ? getClConcernLevel(facilityName, poolIdx, clVal) : 'none' });
      tbody.appendChild(tr);
    }
    if (!tbody.children.length) tbody.innerHTML = '<tr><td colspan="4">No readings were recorded.</td></tr>';
    table.appendChild(tbody);
    return table;
  });
}

// Facility Maintenance Log: the statuses it recorded, in the Hourly Status Reports columns
function openOperationalSubmissionModal(raw) {
  const statusLog = normalizeOperationalStatusRecord(raw, raw.id);
  const poolDoc = poolsCacheAll.find((pool) => getPoolName(pool) === statusLog.facilityName) || null;
  const poolIdx = statusLog.poolIndex;
  openSubmissionTableModal({ ...raw, pool: statusLog.facilityName }, 'Facility Maintenance Log', () => {
    const table = document.createElement('table');
    table.className = 'data-table dashboard-pool-table dashboard-detail-table dashboard-chemistry-table';
    table.innerHTML = '<thead><tr><th>Facility Name</th><th>Pool</th><th>Fill Line/Hose</th><th>Bleach Feeder Rate</th><th>Facility Open/Closed</th></tr></thead>';
    const tbody = document.createElement('tbody');
    const tr = document.createElement('tr');
    tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td>';
    const cells = tr.querySelectorAll('td');
    cells[0].textContent = statusLog.facilityName || '—';
    cells[1].textContent = `Pool ${poolIdx + 1}`;
    fillDashboardValueCell(cells[2], {
      value: statusLog.fillStatus || '—',
      log: statusLog,
      concern: statusLog.fillStatus ? getFillLineConcernLevel(poolDoc, poolIdx, statusLog) : 'none',
      includeElapsed: true,
      elapsedPosition: 'second',
    });
    fillDashboardValueCell(cells[3], {
      value: statusLog.bleachStatus || '—',
      log: statusLog,
      concern: statusLog.bleachStatus ? getBleachFeederConcernLevel(statusLog) : 'none',
      includeElapsed: true,
    });
    fillDashboardValueCell(cells[4], {
      value: statusLog.closureStatus ? getOperationalClosureDisplayValue(statusLog) : '—',
      log: statusLog,
      concern: statusLog.closureStatus === 'Closed' ? 'major' : 'none',
      extraRows: [['Type', statusLog.closureReason || '—']],
    });
    tbody.appendChild(tr);
    table.appendChild(tbody);
    return table;
  }, statusLog.weeklyBackwashStatus && raw.weeklyBackwashStatus !== undefined
    ? `<div class="duty-report-notes"><strong>Weekly Backwash Complete:</strong><span>${escapeHtml(statusLog.weeklyBackwashStatus)}</span></div>`
    : '');
}

// Inventory Form: the items and levels submitted (like the Supplies tab), plus its signage photos
function openInventorySubmissionModal(sub) {
  const hasSignage = sub.signagePhotos && Object.values(sub.signagePhotos).some((list) => Array.isArray(list) && list.length);
  const modal = openSubmissionTableModal(sub, sub.formType === 'urgent' ? 'Urgent Inventory Needs' : 'Inventory Form', () => {
    const table = document.createElement('table');
    table.className = 'data-table dashboard-pool-table dashboard-detail-table';
    table.innerHTML = '<thead><tr><th>Section</th><th>Item</th><th>Level</th></tr></thead>';
    const tbody = document.createElement('tbody');
    const items = Array.isArray(sub.items) ? sub.items : [];
    items.forEach((item) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${escapeHtml(item.section || '—')}</td><td>${escapeHtml(item.item || item.label || item.id || '—')}</td><td>${escapeHtml(item.status || '—')}</td>`;
      tbody.appendChild(tr);
    });
    if (!items.length) tbody.innerHTML = '<tr><td colspan="3">No items were recorded.</td></tr>';
    table.appendChild(tbody);
    return table;
  }, hasSignage ? '<p style="margin-top:14px;"><a href="#" class="dashboard-form-link" data-open-signage>Signage Photos</a></p>' : '');
  modal.querySelector('[data-open-signage]')?.addEventListener('click', (event) => {
    event.preventDefault();
    closePoolProModal(modal);
    openSignageModal(sub);
  });
}

function openPoolProSubmissionViewer(formKey, sub) {
  if (!sub) return false;
  switch (formKey) {
    case 'cleanlinessOpening':
    case 'cleanlinessClosing':
    case 'chemicalInventory':
    case 'desLogbooks':
      openDutyFormModal(sub);
      return true;
    case 'desPreInspection':
      openDesPreInspectionModal(sub);
      return true;
    case 'poolChemistry':
      openChemistrySubmissionModal(sub);
      return true;
    case 'operationalStatus':
      openOperationalSubmissionModal(sub);
      return true;
    case 'inventory':
      openInventorySubmissionModal(sub);
      return true;
    default:
      return false;
  }
}

window.poolproOpenSubmissionViewer = openPoolProSubmissionViewer;

// Photo modal for submitted report images
function closePhotoViewOverlay() {
  const overlay = document.getElementById('photoViewOverlay');
  if (!overlay) return;
  overlay.classList.remove('visible');
  setTimeout(() => {
    if (!overlay.classList.contains('visible')) overlay.style.display = 'none';
  }, 320);
}

window.openPhotoModal = function(url, gallery = []) {
  const urls = Array.isArray(gallery) && gallery.length ? gallery.filter(Boolean) : [url].filter(Boolean);
  let currentIndex = Math.max(0, urls.indexOf(url));
  let overlay = document.getElementById('photoViewOverlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'photoViewOverlay';
    overlay.className = 'photo-view-overlay';
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) closePhotoViewOverlay();
    });
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'photo-view-close';
    close.setAttribute('aria-label', 'Close photo');
    close.textContent = '×';
    close.addEventListener('click', (event) => {
      event.stopPropagation();
      closePhotoViewOverlay();
    });
    const prev = document.createElement('button');
    prev.type = 'button';
    prev.className = 'photo-view-nav photo-view-nav--prev';
    prev.setAttribute('aria-label', 'Previous photo');
    prev.textContent = '‹';
    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'photo-view-nav photo-view-nav--next';
    next.setAttribute('aria-label', 'Next photo');
    next.textContent = '›';
    const img = document.createElement('img');
    img.id = 'photoViewImg';
    img.className = 'photo-view-img';
    [prev, next].forEach((btn) => {
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        const activeUrls = overlay._poolProPhotoGallery || [];
        if (activeUrls.length <= 1) return;
        const delta = btn === prev ? -1 : 1;
        const nextIndex = (Number(overlay.dataset.index || 0) + delta + activeUrls.length) % activeUrls.length;
        overlay.dataset.index = String(nextIndex);
        img.src = activeUrls[nextIndex];
      });
    });
    overlay.appendChild(close);
    overlay.appendChild(prev);
    overlay.appendChild(img);
    overlay.appendChild(next);
    document.body.appendChild(overlay);
  }
  overlay._poolProPhotoGallery = urls;
  overlay.dataset.index = String(currentIndex);
  const img = document.getElementById('photoViewImg');
  if (img) img.src = urls[currentIndex] || url;
  overlay.querySelectorAll('.photo-view-nav').forEach((btn) => {
    btn.hidden = urls.length <= 1;
  });
  overlay.style.display = 'flex';
  requestAnimationFrame(() => overlay.classList.add('visible'));
};

// ============================================================
// Translucent table overlays: fade in / fade out on every Edit / Save toggle
// ============================================================
// Overlays are drawn several ways (a ::before/::after layer on an .overlay-disabled element, a
// separate overlay element, or tinted cells), and many tables are rebuilt when Edit/Save is
// pressed, which would make them pop. So when an Edit/Save button is clicked we note where the
// overlays are, and after the page updates we fade new ones in and fade a copy of removed ones out.
const POOLPRO_OVERLAY_FADE_MS = 260;

function getPoolProOverlayEntries() {
  const entries = [];
  const viewportH = window.innerHeight;
  const addEntry = (key, rect, background, kind) => {
    if (!rect || rect.width < 4 || rect.height < 4) return;
    if (rect.bottom < 0 || rect.top > viewportH) return;
    entries.push({ key, kind, rect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height }, background });
  };
  const hasTint = (color) => {
    const match = /rgba?\(([^)]+)\)/.exec(color || '');
    if (!match) return false;
    const parts = match[1].split(',').map((part) => part.trim());
    return parts.length < 4 || Number(parts[3]) > 0;
  };

  document.querySelectorAll('.overlay-disabled').forEach((el) => {
    if (!el.getClientRects().length) return;
    const box = el.getBoundingClientRect();
    ['::before', '::after'].forEach((pseudo) => {
      const cs = getComputedStyle(el, pseudo);
      if (!cs || cs.content === 'none' || cs.display === 'none') return;
      if (cs.position !== 'absolute' && cs.position !== 'fixed') return;
      if (Number(cs.opacity) === 0 || !hasTint(cs.backgroundColor)) return;
      const top = parseFloat(cs.top) || 0;
      const left = parseFloat(cs.left) || 0;
      const width = parseFloat(cs.width) || box.width;
      const height = parseFloat(cs.height) || box.height;
      addEntry({ el, pseudo }, { top: box.top + top, left: box.left + left, width, height }, cs.backgroundColor, 'pseudo');
    });
  });

  document.querySelectorAll('.training-table-body-overlay, .supply-needed-overlay').forEach((el) => {
    const cs = getComputedStyle(el);
    if (!el.getClientRects().length || Number(cs.opacity) === 0 || cs.display === 'none') return;
    addEntry({ el }, el.getBoundingClientRect(), cs.backgroundColor, 'element');
  });

  document.querySelectorAll('.resource-page-table-section.overlay-disabled tbody').forEach((el) => {
    addEntry({ el }, el.getBoundingClientRect(), 'rgba(0, 0, 0, 0.28)', 'tint');
  });
  return entries;
}

function overlayEntryId(entry) {
  return entry.key.el;
}

function fadeOutPoolProOverlayCopy(entry) {
  const ghost = document.createElement('div');
  ghost.className = 'poolpro-overlay-ghost';
  Object.assign(ghost.style, {
    top: `${entry.rect.top}px`,
    left: `${entry.rect.left}px`,
    width: `${entry.rect.width}px`,
    height: `${entry.rect.height}px`,
    background: entry.background,
  });
  document.body.appendChild(ghost);
  setTimeout(() => ghost.remove(), POOLPRO_OVERLAY_FADE_MS + 60);
}

function fadeInPoolProOverlay(el) {
  el.classList.remove('poolpro-overlay-fade-in');
  void el.offsetWidth;
  el.classList.add('poolpro-overlay-fade-in');
  setTimeout(() => el.classList.remove('poolpro-overlay-fade-in'), POOLPRO_OVERLAY_FADE_MS + 60);
}

function samePoolProOverlayPlace(a, b) {
  return Math.abs(a.rect.top - b.rect.top) < 2 && Math.abs(a.rect.left - b.rect.left) < 2
    && Math.abs(a.rect.width - b.rect.width) < 2 && Math.abs(a.rect.height - b.rect.height) < 2;
}

let poolproOverlayWatchUntil = 0;
let poolproOverlayWatchFrame = 0;

// Compares overlays frame by frame for a short time after an Edit/Save click, so a table that is
// rebuilt only after a save finishes still fades.
function watchPoolProOverlayChanges(previous) {
  cancelAnimationFrame(poolproOverlayWatchFrame);
  const step = () => {
    const current = getPoolProOverlayEntries();
    const currentEls = new Set(current.map(overlayEntryId));
    const previousEls = new Set(previous.map(overlayEntryId));
    previous.forEach((entry) => {
      if (currentEls.has(overlayEntryId(entry)) || current.some((next) => samePoolProOverlayPlace(next, entry))) return;
      // An overlay layer still on the page and fading by its own CSS transition needs no copy.
      const { el: sourceEl, pseudo } = entry.key;
      const fadingItself = entry.kind !== 'tint' && sourceEl.isConnected
        && Number(getComputedStyle(sourceEl, pseudo || null).opacity) > 0.05
        && (!pseudo || getComputedStyle(sourceEl, pseudo).content !== 'none');
      if (!fadingItself) fadeOutPoolProOverlayCopy(entry);
    });
    current.forEach((entry) => {
      if (previousEls.has(overlayEntryId(entry)) || previous.some((prev) => samePoolProOverlayPlace(prev, entry))) return;
      fadeInPoolProOverlay(overlayEntryId(entry));
    });
    previous = current;
    if (Date.now() < poolproOverlayWatchUntil) poolproOverlayWatchFrame = requestAnimationFrame(step);
  };
  poolproOverlayWatchFrame = requestAnimationFrame(step);
}

document.addEventListener('click', (event) => {
  const toggle = event.target.closest?.('.editAndSave');
  if (!toggle || toggle.disabled) return;
  const before = getPoolProOverlayEntries();
  poolproOverlayWatchUntil = Date.now() + 1500;
  // Let the page's own Edit/Save handlers run first, then watch for overlays appearing or leaving.
  setTimeout(() => watchPoolProOverlayChanges(before), 0);
}, true);
