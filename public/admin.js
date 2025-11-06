import { db } from "./firebase.js";
import {
  collection,
  addDoc,
  onSnapshot,
  serverTimestamp,
  doc,
  updateDoc,
  deleteDoc,
  setDoc,
  getDoc
} from "https://www.gstatic.com/firebasejs/9.22.1/firebase-firestore.js";

/* --- Tiny helpers --- */
const $ = s => document.querySelector(s);
const show = (el, txt) => { if (!el) return; el.textContent = txt || ""; el.style.display = "block"; };
const hide = el => { if (!el) return; el.textContent = ""; el.style.display = "none"; };
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

/* --- Elements (cached) --- */
const modeManual = $("#mode-manual");
const modeAI = $("#mode-ai");
const aiArea = $("#ai-area");
const aiPromptWrapper = $("#ai-prompt-wrapper");
const aiPromptInput = $("#ai-prompt");
const aiSuggestionsContainer = $("#ai-suggestions");
const generateBtn = $("#generate-suggestions");
const clearBtn = $("#clear-suggestions");
const statementTextarea = $("#statement-textarea");
const createBtn = $("#create-btn");
const selectedPreview = $("#selected-suggestion-preview");

const activeList = $("#active-statements-list"); // loading will be attached to this element directly
const rotateSelect = $("#rotate-interval");
const rotateCustomInput = $("#rotate-custom-minutes");
const rotateNote = $("#rotate-note");
const pushBtn = $("#push-to-display");

const aiFullControlToggle = $("#ai-full-control-toggle");
const addError = $("#add-error");
const activateError = $("#activate-error");

const rotateMode = $("#rotate-mode");
const perCountInput = $("#per-count-input");

/* Loading / UI elements */
const manageLoading = $("#manage-loading");           // overlay spinner for Manage Statements card
const toastContainer = $("#toast-container");         // container for toast messages

/* --- Firestore refs --- */
// settings/rotation is the canonical place for rotation configuration (mode + relevant param).
// settings/display will receive only control flags (playing, startedAt, ai_full_control_applied, updatedAt).
const rotationDocRef = doc(db, "settings", "rotation");
const displayDocRef = doc(db, "settings", "display");
const colRef = collection(db, "statements");

/* --- Local UI state (no writes until Push) --- */
let selectedSuggestions = new Set();
let aiFullControlEnabled = false; // UI-only until push

/* Loading state flags */
let rotationLoaded = false;
let statementsLoaded = false;
let _initialLoadingMinTimer = null;

/* --- Unsaved / needs-push tracking --- */
let needsPush = false;
function beforeUnloadHandler(e) {
  e.preventDefault();
  e.returnValue = '';
  return '';
}
function updateBeforeUnloadListener() {
  if (needsPush) {
    window.addEventListener('beforeunload', beforeUnloadHandler);
    if (!document.title.includes('• Unsaved')) document.title = `${document.title} • Unsaved`;
  } else {
    window.removeEventListener('beforeunload', beforeUnloadHandler);
    // remove any "• Unsaved" marker(s) if present
    document.title = document.title.replace(/ • Unsaved/g, '');
  }
}
function setNeedsPush(flag) {
  needsPush = !!flag;
  updateBeforeUnloadListener();
}

/* --- Utilities --- */
function toMillis(ts) {
  if (!ts) return 0;
  if (typeof ts.toMillis === "function") return ts.toMillis();
  if (ts.seconds) return ts.seconds * 1000 + (ts.nanoseconds ? Math.floor(ts.nanoseconds / 1e6) : 0);
  return 0;
}

/* --- Toast helpers --- */
function createToastContainerIfMissing() {
  if (toastContainer) return toastContainer;
  const c = document.createElement('div');
  c.id = 'toast-container';
  c.setAttribute('aria-live', 'polite');
  c.setAttribute('aria-atomic', 'true');
  c.style.position = 'fixed';
  c.style.right = '16px';
  c.style.bottom = '16px';
  c.style.zIndex = 9999;
  document.body.appendChild(c);
  return c;
}
function showToast(message, type = 'success', opts = {}) {
  const container = toastContainer || createToastContainerIfMissing();
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.setAttribute('role', 'status');
  toast.innerHTML = `
    <div class="toast-body">${escapeHtml(message)}</div>
    <button class="toast-close" aria-label="Dismiss">&times;</button>
  `;
  const remove = () => {
    toast.classList.remove('toast-enter');
    toast.classList.add('toast-leave');
    setTimeout(() => { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 220);
  };

  container.appendChild(toast);
  requestAnimationFrame(() => { toast.classList.add('toast-enter'); });

  const closeBtn = toast.querySelector('.toast-close');
  closeBtn.addEventListener('click', remove);

  const timeout = (opts.duration && Number(opts.duration)) ? Number(opts.duration) : 4000;
  const t = setTimeout(remove, timeout);
  toast.addEventListener('remove', () => clearTimeout(t));
  return { remove };
}

/* --- Loading / animation helpers --- */
function showManageLoading() {
  if (manageLoading) manageLoading.style.display = "flex";
  try { const bannerLoader = document.getElementById('manage-loading-banner'); if (bannerLoader) bannerLoader.style.display = "flex"; } catch (e) {}
  try { const rotateLoader = document.getElementById('manage-loading-rotate'); if (rotateLoader) rotateLoader.style.display = "flex"; } catch (e) {}
  showStatementsSkeleton();
  if (_initialLoadingMinTimer) clearTimeout(_initialLoadingMinTimer);
  _initialLoadingMinTimer = setTimeout(() => { _initialLoadingMinTimer = null; hideInitialLoadingIfReady(); }, 400);
}
function hideManageLoadingNow() {
  if (manageLoading) manageLoading.style.display = "none";
  try { const bannerLoader = document.getElementById('manage-loading-banner'); if (bannerLoader) bannerLoader.style.display = "none"; } catch (e) {}
  try { const rotateLoader = document.getElementById('manage-loading-rotate'); if (rotateLoader) rotateLoader.style.display = "none"; } catch (e) {}
  if (activeList) { activeList.removeAttribute('aria-busy'); activeList.classList.remove('loading'); }
}
function hideInitialLoadingIfReady() {
  if (!rotationLoaded || !statementsLoaded) return;
  if (_initialLoadingMinTimer) return;
  hideManageLoadingNow();
}
function showStatementsSkeleton(count = 3) {
  if (!activeList) return;
  activeList.classList.add('loading');
  activeList.setAttribute('aria-busy', 'true');
  const frag = document.createDocumentFragment();
  for (let i = 0; i < count; i++) {
    const s = document.createElement('div');
    s.className = 'skeleton-row';
    s.innerHTML = `<div class="skeleton-text"></div><div class="skeleton-control"></div>`;
    frag.appendChild(s);
  }
  activeList.innerHTML = "";
  activeList.appendChild(frag);
}

/* --- AI suggestion UI --- */
function setModeUI() {
  const ai = modeAI && modeAI.checked;
  if (aiPromptWrapper) aiPromptWrapper.style.display = ai ? "block" : "none";
  if (aiArea) aiArea.style.display = ai ? "block" : "none";
  if (aiSuggestionsContainer) aiSuggestionsContainer.style.display = ai ? "flex" : "none";
  if (statementTextarea) statementTextarea.style.display = ai ? "none" : "block";
  if (!ai) clearSuggestions();
}
function updateAddButtonState() {
  if (!createBtn) return;
  if (modeAI && modeAI.checked) createBtn.disabled = selectedSuggestions.size === 0;
  else {
    const hasText = (statementTextarea && (statementTextarea.value || "").trim().length > 0);
    createBtn.disabled = !hasText;
  }
}
function renderSuggestions(list) {
  if (!aiSuggestionsContainer) return;
  aiSuggestionsContainer.innerHTML = "";
  const tpl = document.getElementById('template-ai-suggestion');
  list.forEach((s) => {
    const node = tpl.content.cloneNode(true);
    const row = node.querySelector('.ai-suggestion-row');
    row.dataset.value = s;
    const checkbox = node.querySelector('input[type="checkbox"]');
    checkbox.id = `chk-${Math.random().toString(36).slice(2,9)}`;
    const textDiv = node.querySelector('.ai-suggestion-text');
    textDiv.textContent = s;
    aiSuggestionsContainer.appendChild(node);
  });
  updateAddButtonState();
}
function toggleSuggestionSelection(text, checked) {
  if (checked) selectedSuggestions.add(text); else selectedSuggestions.delete(text);
  if (!selectedPreview) return;
  if (selectedSuggestions.size === 1) {
    selectedPreview.textContent = Array.from(selectedSuggestions)[0];
    selectedPreview.style.display = "block";
  } else if (selectedSuggestions.size === 0) {
    selectedPreview.textContent = "";
    selectedPreview.style.display = "none";
  } else {
    selectedPreview.textContent = `${selectedSuggestions.size} selected`;
    selectedPreview.style.display = "block";
  }
  updateAddButtonState();
}
function clearSuggestions() {
  if (aiSuggestionsContainer) aiSuggestionsContainer.innerHTML = "";
  selectedSuggestions.clear();
  if (selectedPreview) { selectedPreview.style.display = "none"; selectedPreview.textContent = ""; }
  if (generateBtn) { generateBtn.disabled = false; generateBtn.textContent = "Generate 3 Suggestions"; }
  updateAddButtonState();
}
async function fetchAISuggestions(prompt) {
  if (generateBtn) { generateBtn.disabled = true; generateBtn.textContent = "Generating..."; }
  try {
    const res = await fetch("/api/admin/suggestions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt }) });
    const data = await res.json();
    if (data.suggestions && Array.isArray(data.suggestions)) renderSuggestions(data.suggestions);
    else throw new Error("Invalid response");
  } catch (err) {
    console.error("AI generation failed", err);
    renderSuggestions([
      "Employees feel supported with flexible working options.",
      "Team communication helps us achieve our daily goals.",
      "The workplace provides the tools needed for efficient work."
    ]);
  } finally {
    if (generateBtn) { generateBtn.disabled = false; generateBtn.textContent = "Generate 3 Suggestions"; }
  }
}

/* --- Firestore helpers (statements only) --- */
async function createStatementInFirestore(text) {
  return addDoc(collection(db, "statements"), { text, createdAt: serverTimestamp(), active: true });
}
async function deleteStatementInFirestore(id) {
  return deleteDoc(doc(db, "statements", id));
}
async function updateStatementActive(id, active) {
  return updateDoc(doc(db, "statements", id), { active });
}

/* --- load rotation settings once (read-only) --- */
async function loadRotationSettingsOnce() {
  try {
    const snap = await getDoc(rotationDocRef);
    if (!snap.exists()) { rotationLoaded = true; hideInitialLoadingIfReady(); return; }
    const data = snap.data() || {};
    if (typeof data.interval !== 'undefined') {
      const interval = Number(data.interval);
      const standard = [300, 600, 1800];
      if (standard.includes(interval) && rotateSelect) {
        rotateSelect.value = String(interval);
        if (rotateCustomInput) rotateCustomInput.style.display = "none";
      } else if (rotateSelect) {
        rotateSelect.value = "custom";
        if (rotateCustomInput) { rotateCustomInput.value = Math.max(1, Math.round(interval / 60)); rotateCustomInput.style.display = "inline-block"; }
      }
    }
    if (data.mode && rotateMode) rotateMode.value = data.mode;
    if (data.perCount && perCountInput) perCountInput.value = String(data.perCount);
    if (rotateMode) setRotateControlsVisibility(rotateMode.value);
    rotationLoaded = true;
    hideInitialLoadingIfReady();
  } catch (err) {
    console.error("Failed to load rotation settings", err);
    rotationLoaded = true;
    hideInitialLoadingIfReady();
  }
}

/* --- load display settings once so UI reflects saved AI toggle on refresh --- */
async function loadDisplaySettingsOnce() {
  try {
    const snap = await getDoc(displayDocRef);
    if (!snap.exists()) return;
    const data = snap.data() || {};
    if (typeof data.ai_full_control_applied !== 'undefined') {
      const applied = !!data.ai_full_control_applied;
      aiFullControlEnabled = applied;
      if (aiFullControlToggle) aiFullControlToggle.checked = applied;
      applyAIDisabledVisuals(applied);
      updateRotateUI(countActiveInDOM());
    }
  } catch (err) {
    console.error("Failed to load display settings", err);
  }
}

/* --- Statement row template & rendering via delegation --- */
function createStatementRowElement(id, text, active) {
  const tpl = document.getElementById('template-statement-row');
  const node = tpl.content.cloneNode(true);
  const item = node.querySelector('.statement-item');
  item.dataset.id = id;
  const textDiv = item.querySelector('.statement-text');
  textDiv.textContent = text;
  textDiv.title = text;
  const checkbox = item.querySelector('input[type="checkbox"]');
  checkbox.checked = !!active;
  const tag = document.createElement('span');
  tag.className = 'suppressed-tag';
  tag.setAttribute('aria-hidden', 'true');
  tag.textContent = 'Inactive';
  const controls = item.querySelector('.statement-controls') || item;
  controls.appendChild(tag);
  return item;
}

/* --- Rendering & helpers --- */
function renderStatementsFromDocs(docs) {
  if (!activeList) return;
  const sorted = docs.slice().sort((a,b) => toMillis(b.data.createdAt) - toMillis(a.data.createdAt));
  activeList.classList.remove('loading');
  activeList.removeAttribute('aria-busy');
  const existingIds = new Set(Array.from(activeList.querySelectorAll('.statement-item')).map(n => n.dataset.id));
  activeList.innerHTML = "";
  sorted.forEach((d, idx) => {
    const el = createStatementRowElement(d.id, d.data.text || "", !!d.data.active);
    if (!existingIds.has(d.id)) {
      el.classList.add('will-appear');
      setTimeout(() => { el.classList.add('appear'); el.classList.remove('will-appear'); }, 60 * idx + 40);
    }
    activeList.appendChild(el);
  });
  updateRotateUI(docs.filter(d => d.data && d.data.active).length);
  applyAIDisabledVisuals(aiFullControlEnabled);
}

function markStatementsLoaded() {
  if (!statementsLoaded) {
    statementsLoaded = true;
    hideInitialLoadingIfReady();
  }
}
function countActiveInDOM() {
  if (!activeList) return 0;
  return Array.from(activeList.querySelectorAll('input[type="checkbox"]')).filter(i => i.checked).length;
}

/* --- Rotate controls UI-only behavior --- */
function setRotateControlsVisibility(mode) {
  if (rotateSelect) rotateSelect.style.display = (mode === "interval") ? "inline-block" : "none";
  if (rotateCustomInput) rotateCustomInput.style.display = (mode === "interval" && rotateSelect && rotateSelect.value === "custom") ? "inline-block" : "none";
  if (perCountInput) perCountInput.style.display = (mode === "per_count") ? "inline-block" : "none";
  if (rotateNote) {
    if (mode === "on_submit") rotateNote.textContent = "Statements advance on each submission";
    else if (mode === "per_count") rotateNote.textContent = `Statements advance after ${perCountInput ? perCountInput.value || "N" : "N"} submissions`;
    else rotateNote.textContent = "";
  }
}

/* --- Improved rotate UI messaging and behavior --- */
function updateRotateUI(activeCount) {
  const mode = rotateMode ? rotateMode.value : "interval";
  setRotateControlsVisibility(mode);
  if (addError) hide(addError);
  if (activateError) hide(activateError);

  if (aiFullControlEnabled) {
    if (rotateMode) rotateMode.disabled = false;
    if (rotateSelect) rotateSelect.disabled = false;
    if (perCountInput) perCountInput.disabled = false;
    if (rotateCustomInput) rotateCustomInput.disabled = false;
    if (rotateNote) rotateNote.textContent = "AI will automatically rotate statements based on your selected interval.";
    return;
  }

  if (activeCount === 0) {
    if (rotateMode) rotateMode.disabled = true;
    if (rotateSelect) rotateSelect.disabled = true;
    if (perCountInput) perCountInput.disabled = true;
    if (rotateCustomInput) rotateCustomInput.disabled = true;
    if (rotateNote) rotateNote.textContent = "No active statements — create or activate a statement to enable rotation.";
    return;
  }

  if (activeCount === 1) {
    if (rotateMode) rotateMode.disabled = true;
    if (rotateSelect) rotateSelect.disabled = true;
    if (perCountInput) perCountInput.disabled = true;
    if (rotateCustomInput) rotateCustomInput.disabled = true;
    if (rotateNote) rotateNote.textContent = "Rotation is disabled with only one active statement. Activate another statement to enable rotation.";
    return;
  }

  if (activeCount === 2) {
    if (rotateMode) rotateMode.disabled = false;
    if (mode === "interval") {
      if (rotateSelect) rotateSelect.disabled = false;
      if (perCountInput) perCountInput.disabled = true;
      if (rotateCustomInput) rotateCustomInput.disabled = false;
      if (rotateNote) rotateNote.textContent = "Active statements will rotate based on the selected interval.";
    } else if (mode === "per_count") {
      if (rotateSelect) rotateSelect.disabled = true;
      if (perCountInput) perCountInput.disabled = false;
      if (rotateCustomInput) rotateCustomInput.disabled = true;
      if (rotateNote) rotateNote.textContent = `Two active statements — rotation will switch after every ${perCountInput ? perCountInput.value || "N" : "N"} submissions.`;
    } else {
      if (rotateSelect) rotateSelect.disabled = true;
      if (perCountInput) perCountInput.disabled = true;
      if (rotateCustomInput) rotateCustomInput.disabled = true;
      if (rotateNote) rotateNote.textContent = "Statements advance on each submission.";
    }
    return;
  }

  if (activeCount >= 3) {
    if (rotateMode) rotateMode.disabled = false;
    if (mode === "interval") {
      if (rotateSelect) rotateSelect.disabled = false;
      if (perCountInput) perCountInput.disabled = true;
      if (rotateCustomInput) rotateCustomInput.disabled = false;
      if (rotateNote) rotateNote.textContent = `Rotation will cycle through ${activeCount} active statements using the selected interval.`;
    } else if (mode === "per_count") {
      if (rotateSelect) rotateSelect.disabled = true;
      if (perCountInput) perCountInput.disabled = false;
      if (rotateCustomInput) rotateCustomInput.disabled = true;
      if (rotateNote) rotateNote.textContent = `Rotation will cycle through ${activeCount} active statements after every ${perCountInput ? perCountInput.value || "N" : "N"} submissions.`;
    } else {
      if (rotateSelect) rotateSelect.disabled = true;
      if (perCountInput) perCountInput.disabled = true;
      if (rotateCustomInput) rotateCustomInput.disabled = true;
      if (rotateNote) rotateNote.textContent = `Statements will advance through the ${activeCount} active statements on each submission.`;
    }
    return;
  }
}

/* --- UI: banner + per-row tag. Banner lives in HTML. --- */
const BANNER_ON_TEXT = "AI is rotating statements automatically. Manual statements are inactive but can still be edited or deleted.";
const BANNER_OFF_TEXT = "Only manually activated statements will appear in the aquarium.";
function ensureSuppressedBanner() { if (!activeList) return null; return document.getElementById('ai-suppressed-banner'); }
function applyAIDisabledVisuals(enabled) {
  if (!activeList) return;
  const banner = ensureSuppressedBanner();
  if (enabled) activeList.classList.add('ai-paused'); else activeList.classList.remove('ai-paused');
  if (banner) {
    const titleEl = banner.querySelector('.ai-suppressed-banner-title');
    const subEl = banner.querySelector('.ai-suppressed-banner-sub');
    if (enabled) {
      banner.classList.remove('off'); banner.classList.add('on');
      titleEl.textContent = "Auto Display Mode is ON";
      subEl.textContent = BANNER_ON_TEXT;
      banner.setAttribute('aria-hidden', 'false');
    } else {
      banner.classList.remove('on'); banner.classList.add('off');
      titleEl.textContent = "Manual Mode";
      subEl.textContent = BANNER_OFF_TEXT;
      banner.setAttribute('aria-hidden', 'false');
    }
    banner.style.display = 'flex';
  }
  aiFullControlEnabled = !!enabled;
}

/* --- Load / live updates for statements only --- */
loadDisplaySettingsOnce();
loadRotationSettingsOnce();
showManageLoading();

let _pendingSnapshot = null;
let _snapshotDebounceTimer = null;
function processPendingSnapshot(snap) {
  const docs = [];
  snap.forEach(d => docs.push({ id: d.id, data: d.data() }));
  renderStatementsFromDocs(docs);
  markStatementsLoaded();
}
if (colRef) {
  onSnapshot(colRef, (snapshot) => {
    _pendingSnapshot = snapshot;
    if (_snapshotDebounceTimer) clearTimeout(_snapshotDebounceTimer);
    _snapshotDebounceTimer = setTimeout(() => {
      if (_pendingSnapshot) { processPendingSnapshot(_pendingSnapshot); _pendingSnapshot = null; }
      _snapshotDebounceTimer = null;
    }, 200);
  });
}

/* reflect remote rotation doc changes to initialize UI (read-only) */
if (rotationDocRef) {
  onSnapshot(rotationDocRef, (snap) => {
    if (!snap.exists()) return;
    const data = snap.data() || {};
    if (typeof data.interval !== 'undefined' && rotateSelect) {
      const interval = Number(data.interval);
      const standard = [300, 600, 1800];
      if (standard.includes(interval)) {
        rotateSelect.value = String(interval);
        if (rotateCustomInput) rotateCustomInput.style.display = "none";
      } else {
        rotateSelect.value = "custom";
        if (rotateCustomInput) {
          rotateCustomInput.value = Math.max(1, Math.round(interval / 60));
          rotateCustomInput.style.display = "inline-block";
        }
      }
    }
    if (data.mode && rotateMode && rotateMode.value !== data.mode) { rotateMode.value = data.mode; setRotateControlsVisibility(rotateMode.value); }
    if (data.perCount && perCountInput) perCountInput.value = String(data.perCount);
  });
}

/* keep display doc in sync for ai_full_control_applied and other control flags */
if (displayDocRef) {
  onSnapshot(displayDocRef, (snap) => {
    if (!snap.exists()) return;
    const data = snap.data() || {};
    if (typeof data.ai_full_control_applied !== 'undefined') {
      const applied = !!data.ai_full_control_applied;
      if (aiFullControlToggle) aiFullControlToggle.checked = applied;
      applyAIDisabledVisuals(applied);
      updateRotateUI(countActiveInDOM());
    }
  });
}

/* --- Event wiring --- */
if (aiSuggestionsContainer) {
  aiSuggestionsContainer.addEventListener("click", (e) => {
    const row = e.target.closest(".ai-suggestion-row");
    if (!row) return;
    const val = row.dataset.value;
    const checkbox = row.querySelector('input[type="checkbox"]');
    if (e.target === checkbox) { toggleSuggestionSelection(val, checkbox.checked); return; }
    checkbox.checked = !checkbox.checked;
    toggleSuggestionSelection(val, checkbox.checked);
  });
}

/* Statements list delegation (checkbox + remove) */
if (activeList) {
  activeList.addEventListener("click", async (e) => {
    const item = e.target.closest(".statement-item");
    if (!item) return;
    const id = item.dataset.id;
    if (e.target.matches("input[type=\"checkbox\"]")) {
      const checked = e.target.checked;
      e.target.disabled = true;
      try {
        await updateStatementActive(id, checked);
        // activation still requires a push to apply to display
        setNeedsPush(true);
        updateRotateUI(countActiveInDOM());
      } catch (err) {
        e.target.checked = !checked;
        alert("Failed to update state.");
      } finally { e.target.disabled = false; }
      return;
    }
    const rem = e.target.closest(".remove-btn");
    if (rem) {
      const ok = confirm("Remove this statement? This action cannot be undone.");
      if (!ok) return;
      try {
        await deleteStatementInFirestore(id);
        const removed = activeList.querySelector(`.statement-item[data-id="${id}"]`);
        if (removed && removed.parentNode) removed.parentNode.removeChild(removed);
        // deletion is saved immediately; do NOT mark needsPush (per request)
        updateRotateUI(countActiveInDOM());
      } catch (err) { alert("Failed to remove statement."); }
      return;
    }
  });
}

/* UI controls */
if (generateBtn) generateBtn.addEventListener("click", () => fetchAISuggestions((aiPromptInput ? aiPromptInput.value : "").trim()));
if (clearBtn) clearBtn.addEventListener("click", () => { if (aiPromptInput) aiPromptInput.value = ""; clearSuggestions(); });
if (modeManual) modeManual.addEventListener("change", () => { setModeUI(); updateAddButtonState(); });
if (modeAI) modeAI.addEventListener("change", () => { setModeUI(); updateAddButtonState(); });
setModeUI(); updateAddButtonState();

if (createBtn) {
  createBtn.addEventListener("click", async () => {
    if (addError) hide(addError);
    if (modeAI && modeAI.checked) {
      if (selectedSuggestions.size === 0) { alert("Please select one or more AI suggestions to add."); return; }
      const items = Array.from(selectedSuggestions);
      createBtn.disabled = true; createBtn.textContent = `Adding ${items.length}...`;
      try {
        const refs = await Promise.all(items.map(text => createStatementInFirestore(text)));
        refs.forEach((ref,i) => {
          if (activeList) {
            const el = createStatementRowElement(ref.id, items[i], true);
            el.classList.add('will-appear');
            activeList.insertBefore(el, activeList.firstChild);
            setTimeout(() => { el.classList.add('appear'); el.classList.remove('will-appear'); }, 40);
          }
        });
        // adding statements is saved immediately; do NOT mark needsPush (per request)
        createBtn.textContent = `Added ${items.length} ✓`;
        clearSuggestions();
        if (aiPromptInput) aiPromptInput.value = "";
        updateRotateUI(countActiveInDOM());
      } catch (err) {
        console.error("Failed to add suggestions:", err);
        alert("Failed to add suggestions.");
      } finally {
        setTimeout(() => { if (createBtn) { createBtn.textContent = "Add"; createBtn.disabled = false; } updateAddButtonState(); }, 1200);
      }
    } else {
      const text = (statementTextarea ? statementTextarea.value : "").trim();
      if (!text) { alert("Please type a statement before adding."); return; }
      createBtn.disabled = true; createBtn.textContent = "Adding...";
      try {
        const ref = await createStatementInFirestore(text);
        if (activeList) {
          const el = createStatementRowElement(ref.id, text, true);
          el.classList.add('will-appear');
          activeList.insertBefore(el, activeList.firstChild);
          setTimeout(() => { el.classList.add('appear'); el.classList.remove('will-appear'); }, 40);
        }
        // adding statements is saved immediately; do NOT mark needsPush (per request)
        createBtn.textContent = "Added ✓";
        if (statementTextarea) statementTextarea.value = "";
        updateRotateUI(countActiveInDOM());
      } catch (err) {
        console.error("Failed to create statement:", err);
        alert("Failed to add statement.");
      } finally {
        setTimeout(() => { if (createBtn) { createBtn.textContent = "Add"; createBtn.disabled = false; } updateAddButtonState(); }, 1200);
      }
    }
  });
}

/* rotate controls (UI only) */
if (rotateSelect) {
  rotateSelect.addEventListener("change", () => {
    if (rotateCustomInput) rotateCustomInput.style.display = (rotateSelect.value === "custom" && rotateMode && rotateMode.value === "interval") ? "inline-block" : "none";
    setNeedsPush(true);
    updateRotateUI(countActiveInDOM());
  });
}
if (rotateMode) rotateMode.addEventListener("change", () => { setRotateControlsVisibility(rotateMode.value); setNeedsPush(true); updateRotateUI(countActiveInDOM()); });
if (perCountInput) perCountInput.addEventListener("change", () => { setNeedsPush(true); });
if (rotateCustomInput) rotateCustomInput.addEventListener("input", () => { setNeedsPush(true); });

/* Updated push button handler */
if (pushBtn) {
  pushBtn.addEventListener("click", async (e) => {
    e.preventDefault();
    if (addError) hide(addError);
    if (activateError) hide(activateError);

    const total = activeList ? activeList.children.length : 0;
    const active = countActiveInDOM();

    if (total === 0) {
      if (statementTextarea) { statementTextarea.focus(); statementTextarea.scrollIntoView({ behavior: "smooth", block: "center" }); }
      if (addError) { show(addError, "No statements found. Create a statement here to push to the display."); addError.classList.add('error'); }
      return;
    }
    if (active === 0 && !aiFullControlEnabled) {
      if (activateError) { show(activateError, "Cannot push: no active statements. Enable at least one statement above to push."); activateError.classList.add('error'); }
      if (activeList) activeList.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }

    try {
      const mode = rotateMode ? rotateMode.value : "interval";
      const rotationToSave = { mode };

      if (mode === "interval") {
        let intervalVal = 300;
        if (rotateSelect) {
          if (rotateSelect.value === "custom") {
            const mins = (rotateCustomInput && rotateCustomInput.value) ? Number(rotateCustomInput.value) : 5;
            intervalVal = Math.max(1, Math.round(mins)) * 60;
          } else {
            intervalVal = Number(rotateSelect.value) || 300;
          }
        }
        rotationToSave.interval = intervalVal;
      } else if (mode === "per_count") {
        const perCountVal = perCountInput && perCountInput.value ? Number(perCountInput.value) : 1;
        rotationToSave.perCount = perCountVal;
      }

      await setDoc(rotationDocRef, rotationToSave, { merge: true });

      await setDoc(displayDocRef, {
        playing: true,
        startedAt: serverTimestamp(),
        ai_full_control_applied: !!aiFullControlEnabled,
        updatedAt: serverTimestamp()
      }, { merge: true });

      setNeedsPush(false);

      if (aiFullControlEnabled) {
        showToast("Pushed: Auto Display Mode active — display will use the configured rotation settings.", "success");
      } else {
        let firstText = "";
        if (activeList) {
          const firstActiveCheckbox = Array.from(activeList.querySelectorAll('input[type="checkbox"]')).find(i => i.checked);
          firstText = firstActiveCheckbox ? firstActiveCheckbox.closest(".statement-item")?.querySelector(".statement-text")?.textContent : "";
        }
        showToast(`Pushed: "${firstText || "Active statement ready to push."}"`, "success");
      }
    } catch (err) {
      console.error("Failed to push to display:", err);
      showToast("Failed to push to display. See console for details.", "error");
      alert("Failed to push to display. See console for details.");
    }
  });
}

/* AI toggle UI-only */
if (aiFullControlToggle) {
  aiFullControlToggle.addEventListener("change", () => {
    aiFullControlEnabled = !!aiFullControlToggle.checked;
    setNeedsPush(true);
    applyAIDisabledVisuals(aiFullControlEnabled);
    updateRotateUI(countActiveInDOM());
  });
}

/* Clear messages when user interacts */
if (statementTextarea) statementTextarea.addEventListener("input", () => { if (addError) hide(addError); if (activateError) hide(activateError); if (selectedPreview) { selectedPreview.style.display = "none"; selectedPreview.textContent = ""; } updateAddButtonState(); });
if (aiPromptInput) aiPromptInput.addEventListener("input", () => { if (addError) hide(addError); if (activateError) hide(activateError); if (selectedPreview) { selectedPreview.style.display = "none"; selectedPreview.textContent = ""; } updateAddButtonState(); });
if (activeList) activeList.addEventListener("click", () => { if (addError) hide(addError); if (activateError) hide(activateError); if (selectedPreview) { selectedPreview.style.display = "none"; selectedPreview.textContent = ""; } });

/* Initialize banner and visuals on load */
(function initBannerAndState() {
  aiFullControlEnabled = !!(aiFullControlToggle && aiFullControlToggle.checked);
  ensureSuppressedBanner();
  applyAIDisabledVisuals(aiFullControlEnabled);
  updateRotateUI(countActiveInDOM());
  setNeedsPush(false);
})();

export {
  applyAIDisabledVisuals,
  ensureSuppressedBanner
};