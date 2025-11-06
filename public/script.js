// display.js (cleaned — aquarium visuals removed; aquarium-sync now handles visuals)
import { db } from "./firebase.js";
import {
  collection,
  getDocs,
  onSnapshot,
  doc,
  getDoc,
  query,
  where,
  orderBy,
  setDoc,
  updateDoc,
  increment,
  addDoc,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/9.22.1/firebase-firestore.js";

const ADD_PER_RIGHT = 6;
const REMOVE_PER_TWO_LEFT = 4;

let currentStatement = "";
let currentStatementId = null;
let activeStatements = [];
let displayPlaying = false;

let rotationMode = "interval";
let rotationEnabled = false;
let rotationIntervalMs = 30000;
let rotationPerCount = 3;
let submissionCounter = 0;

let rotationTimer = null;
let currentIndex = 0;

/* AI control states */
const aiControlDoc = doc(db, "settings", "ai_full_control");
let aiFullControlRemote = false;
let aiFullControlApplied = false;

let aiPollTimer = null;
let aiPollIntervalMs = 30000;

/* feedback summary doc (we still update it in saveSwipe) */
const feedbackSummaryDoc = doc(db, "counters", "feedbackSummary");
/* raw feedback clicks collection (stores each swipe + statement) */
const feedbackClicksColRef = collection(db, "feedbackClicks");

/* rotation settings doc (canonical) */
const rotationDoc = doc(db, "settings", "rotation");
let rotationRemote = null;

/* --- NOTE ---
  Visual updates (fish count / mood / CSS filter) are now handled by aquarium-sync.js
  running inside aquarium.html. That means this file should not try to manipulate the
  aquarium iframe or apply filters directly. This file remains responsible for:
    - statement rotation
    - AI polling & control
    - persisting swipe counts (aggregated) and raw swipe records
    - user interactions (bubble swipes)
*/

/* Display bubble */
function showInBubble(text, id = null) {
  currentStatement = text;
  currentStatementId = id;
  const b = document.getElementById("mood-bubble");
  if (b) b.innerHTML = `<span>${text}</span>`;
}

/* Fetch active statements (robust) */
const statementsCol = collection(db, "statements");
const activeStatementsQuery = query(statementsCol, where("active", "==", true), orderBy("createdAt", "desc"));
async function fetchActiveStatementsFromServer() {
  try {
    const snap = await getDocs(activeStatementsQuery);
    const docs = [];
    snap.forEach(d => docs.push({ id: d.id, data: d.data() }));
    if (docs.length) return docs.map(d => ({ id: d.id, text: d.data.text || "" }));
  } catch (err) { console.warn("Active query failed; falling back to full scan:", err?.message || err); }
  try {
    const snapAll = await getDocs(statementsCol);
    const docsAll = [];
    snapAll.forEach(d => { const data = d.data() || {}; if (data.active) docsAll.push({ id: d.id, text: data.text || "", createdAt: data.createdAt }); });
    docsAll.sort((a,b) => ((b.createdAt?.seconds||0) - (a.createdAt?.seconds||0)));
    return docsAll.map(d => ({ id: d.id, text: d.text || "" }));
  } catch (err) { console.error("Fallback fetchActiveStatementsFromServer failed:", err); return []; }
}

/* Rotation control */
function startRotation() {
  stopRotation();
  if (!displayPlaying) return;
  if (!activeStatements.length) {
    fetchActiveStatementsFromServer().then((fetched) => {
      activeStatements = fetched || [];
      if (!activeStatements.length) { showInBubble("No active statements", null); return; }
      startRotation();
    }).catch((err) => { console.error("Error fetching active statements before startRotation:", err); showInBubble("No active statements", null); });
    return;
  }
  if (rotationMode === "interval") {
    if (!rotationEnabled || activeStatements.length === 1) {
      currentIndex = 0; showInBubble(activeStatements[0].text, activeStatements[0].id); return;
    }
    currentIndex = currentIndex % activeStatements.length;
    showInBubble(activeStatements[currentIndex].text, activeStatements[currentIndex].id);
    rotationTimer = setInterval(() => {
      currentIndex = (currentIndex + 1) % activeStatements.length;
      showInBubble(activeStatements[currentIndex].text, activeStatements[currentIndex].id);
    }, rotationIntervalMs);
  } else {
    currentIndex = currentIndex % Math.max(1, activeStatements.length);
    if (activeStatements[currentIndex]) showInBubble(activeStatements[currentIndex].text, activeStatements[currentIndex].id);
  }
}
function stopRotation() { if (rotationTimer) { clearInterval(rotationTimer); rotationTimer = null; } }

/* --- AI polling --- */
async function fetchAIStatementOnce() {
  try {
    const res = await fetch("/api/statement");
    if (!res.ok) throw new Error(`Status ${res.status}`);
    const data = await res.json();
    if (data && typeof data.statement === "string" && data.statement.length) { showInBubble(data.statement, null); return data.statement; }
  } catch (err) { console.error("Failed to fetch AI statement:", err); }
  if (activeStatements[0]) { showInBubble(activeStatements[0].text, activeStatements[0].id); return activeStatements[0].text; }
  return null;
}
function startAIPolling() {
  stopAIPolling();
  aiPollIntervalMs = rotationIntervalMs || 30000;
  fetchAIStatementOnce();
  if (displayPlaying && rotationMode === "interval") aiPollTimer = setInterval(() => fetchAIStatementOnce(), aiPollIntervalMs);
}
function stopAIPolling() { if (aiPollTimer) { clearInterval(aiPollTimer); aiPollTimer = null; } }

/* Apply AI/manual to display (called only from display doc snapshot)
   Use appliedRotation if present (display doc), otherwise fall back to rotationRemote (settings/rotation). */
function applyAIControlToDisplay(applyAI, appliedRotation) {
  aiFullControlApplied = !!applyAI;

  // Determine rotation source: appliedRotation preferred, else rotationRemote
  const ar = (appliedRotation && typeof appliedRotation === "object") ? appliedRotation : (rotationRemote && typeof rotationRemote === "object" ? rotationRemote : null);

  if (ar) {
    rotationMode = ar.mode || rotationMode;
    // Interpret interval as seconds in config -> convert to ms
    if (typeof ar.interval !== "undefined" && ar.interval !== null) {
      const val = Number(ar.interval);
      if (!Number.isNaN(val) && isFinite(val)) rotationIntervalMs = Math.max(1000, Math.floor(val * 1000));
    }
    if (typeof ar.perCount !== "undefined" && ar.perCount !== null) {
      const pc = Number(ar.perCount);
      if (!Number.isNaN(pc) && isFinite(pc) && pc > 0) rotationPerCount = Math.max(1, Math.floor(pc));
    }
    // If appliedRotation contains an explicit enabled flag, use it; otherwise compute sensible default
    if (typeof ar.enabled !== "undefined") {
      rotationEnabled = !!ar.enabled;
    } else {
      // sensible defaults: interval requires >=2 active statements, others require >=1
      if (rotationMode === "interval") rotationEnabled = activeStatements.length > 1;
      else rotationEnabled = activeStatements.length > 0;
    }
  }

  // If AI applied, switch to AI-driven flow
  if (aiFullControlApplied) {
    // stop the statement rotation and start whichever AI mechanism fits the selected rotationMode
    stopRotation();
    // If mode is interval, use polling at rotationIntervalMs
    if (rotationMode === "interval") {
      aiPollIntervalMs = rotationIntervalMs || 30000;
      startAIPolling();
    } else {
      // per_count & on_submit rely on submissions to trigger AI fetches
      stopAIPolling();
      // optionally fetch an initial AI statement immediately to show something
      if (displayPlaying) {
        fetchAIStatementOnce();
      }
    }
  } else {
    // Manual mode: stop AI polling and resume statement rotation if playing
    stopAIPolling();
    if (displayPlaying) startRotation();
  }
}

/* Active statements listener (keeps list updated) */
onSnapshot(activeStatementsQuery, (snapshot) => {
  const docs = [];
  snapshot.forEach(d => docs.push({ id: d.id, data: d.data() }));
  activeStatements = docs.map(d => ({ id: d.id, text: d.data.text || "" }));
  if (aiFullControlApplied) return; // don't change AI flow while AI applied
  if (displayPlaying) { if (currentIndex >= activeStatements.length) currentIndex = 0; startRotation(); } else { if (!activeStatements.length) showInBubble("No active statements", null); }
});

/* rotation doc read-only (admin may edit but bubble only follows display doc snapshot) */
onSnapshot(rotationDoc, (snap) => { if (!snap.exists()) { rotationRemote = null; return; } rotationRemote = snap.data() || {}; });

/* display doc is the single source of truth for live behaviour */
const displayDoc = doc(db, "settings", "display");
onSnapshot(displayDoc, async (snap) => {
  if (!snap.exists()) return;
  const d = snap.data() || {};
  const shouldPlay = !!d.playing;
  // use explicit flag if present (display doc), else preserve current aiFullControlApplied
  const aiAppliedFromDisplayDoc = (typeof d.ai_full_control_applied !== "undefined") ? !!d.ai_full_control_applied : aiFullControlApplied;
  // Use applied_rotation if present in display doc (backwards-compatible); otherwise null -> applyAIControlToDisplay will fallback to rotationRemote
  const appliedRotation = (typeof d.applied_rotation !== "undefined") ? d.applied_rotation : null;

  if (shouldPlay && !displayPlaying) {
    displayPlaying = true; currentIndex = 0;
    applyAIControlToDisplay(aiAppliedFromDisplayDoc, appliedRotation);
    if (aiFullControlApplied) return;
    try { if (!activeStatements.length) activeStatements = await fetchActiveStatementsFromServer(); } catch (err) { console.error("Error fetching active statements at display start:", err); activeStatements = []; }
    if (!activeStatements.length) { showInBubble("No active statements", null); return; }
    startRotation();
  } else if (!shouldPlay && displayPlaying) {
    displayPlaying = false; stopRotation(); stopAIPolling();
  } else {
    if (displayPlaying) {
      // if AI state changed or rotation info present, re-apply controls
      if (aiFullControlApplied !== aiAppliedFromDisplayDoc || (appliedRotation !== null)) {
        applyAIControlToDisplay(aiAppliedFromDisplayDoc, appliedRotation);
      }
    }
  }
});

/* ai control doc listener (read-only here) */
onSnapshot(aiControlDoc, (snap) => {
  if (!snap.exists()) aiFullControlRemote = false;
  else {
    const d = snap.data() || {};
    aiFullControlRemote = !!d.enabled;
  }
});

/* init on load */
window.onload = async () => {
  try { const rSnap = await getDoc(rotationDoc); if (rSnap.exists()) rotationRemote = rSnap.data() || {}; } catch (e) { console.error("Failed to read rotation doc:", e); }
  try {
    const dispSnap = await getDoc(displayDoc);
    if (dispSnap.exists()) {
      const d = dispSnap.data() || {};
      displayPlaying = !!d.playing;
      if (typeof d.ai_full_control_applied !== "undefined") aiFullControlApplied = !!d.ai_full_control_applied;
      if (typeof d.applied_rotation !== "undefined" && d.applied_rotation) {
        // Backwards-compatible if applied_rotation present in display doc; otherwise rotationRemote will be used above
        const ar = d.applied_rotation;
        rotationMode = ar.mode || rotationMode;
        rotationEnabled = !!ar.enabled;
        if (typeof ar.interval !== "undefined" && ar.interval !== null) {
          const v = Number(ar.interval);
          if (!Number.isNaN(v) && isFinite(v)) rotationIntervalMs = Math.max(1000, Math.floor(v * 1000));
        }
        if (typeof ar.perCount !== "undefined" && ar.perCount !== null) {
          const pc = Number(ar.perCount);
          if (!Number.isNaN(pc) && isFinite(pc) && pc > 0) rotationPerCount = Math.max(1, Math.floor(pc));
        }
      } else if (rotationRemote) {
        // If display hasn't stored applied_rotation, populate from rotationRemote
        if (rotationRemote.mode) rotationMode = rotationRemote.mode;
        if (typeof rotationRemote.interval !== "undefined" && rotationRemote.interval !== null) {
          const v = Number(rotationRemote.interval);
          if (!Number.isNaN(v) && isFinite(v)) rotationIntervalMs = Math.max(1000, Math.floor(v * 1000));
        }
        if (typeof rotationRemote.perCount !== "undefined" && rotationRemote.perCount !== null) {
          const pc = Number(rotationRemote.perCount);
          if (!Number.isNaN(pc) && isFinite(pc) && pc > 0) rotationPerCount = Math.max(1, Math.floor(pc));
        }
      }
    } else displayPlaying = false;
  } catch (e) { console.error("Failed to read display doc:", e); }

  try { const aiSnap = await getDoc(aiControlDoc); if (aiSnap.exists()) aiFullControlRemote = !!aiSnap.data()?.enabled; } catch (e) { console.error("Failed to read ai_full_control doc on load:", e); aiFullControlRemote = false; }

  if (aiFullControlApplied && displayPlaying) { aiPollIntervalMs = rotationIntervalMs || aiPollIntervalMs; startAIPolling(); }
  else if (displayPlaying) {
    try { if (!activeStatements.length) activeStatements = await fetchActiveStatementsFromServer(); } catch (err) { console.error("Failed to fetch active statements on init:", err); activeStatements = []; }
    if (!activeStatements.length) showInBubble("Loading workplace statement...", null); else startRotation();
  } else { if (!activeStatements.length) showInBubble("Loading workplace statement...", null); }
};

/* Persist swipe (summary-only) + raw feedback click record */
export async function saveSwipe(statement, direction, statementId = null) {
  // We atomically increment the aggregated counters doc (feedbackSummary).
  try {
    if (direction === "right") {
      await updateDoc(feedbackSummaryDoc, { right: increment(1) });
    } else {
      await updateDoc(feedbackSummaryDoc, { left: increment(1) });
    }
  } catch (err) {
    // If the summary doc doesn't exist yet, create it with initial values.
    try {
      if (direction === "right") {
        await setDoc(feedbackSummaryDoc, { right: 1, left: 0 }, { merge: true });
      } else {
        await setDoc(feedbackSummaryDoc, { right: 0, left: 1 }, { merge: true });
      }
    } catch (e) {
      console.error("Failed to create/update feedback summary doc:", e);
    }
  }

  // Also record the raw swipe event (statement text + optional statementId).
  // This is helpful for auditing, analysis, or rebuilding aggregates in future.
  try {
    // Use navigator if available for a bit of client metadata
    const ua = (typeof navigator !== "undefined" && navigator.userAgent) ? navigator.userAgent : null;
    await addDoc(feedbackClicksColRef, {
      statement: (statement || "").slice(0, 10000), // limit length defensively
      statementId: statementId || null,
      direction,
      createdAt: serverTimestamp(),
      userAgent: ua,
    });
  } catch (e) {
    console.error("Failed to write raw feedback click:", e);
  }

  // If AI full control is active, trigger AI rotation behavior for submission-driven modes
  try {
    if (aiFullControlApplied) {
      if (rotationMode === "on_submit") {
        // Immediately fetch an AI statement to respond to this submission
        await fetchAIStatementOnce();
      } else if (rotationMode === "per_count") {
        submissionCounter++;
        if (submissionCounter >= (rotationPerCount || 1)) {
          submissionCounter = 0;
          await fetchAIStatementOnce();
        }
      }
    }
  } catch (err) {
    console.error("Error triggering AI fetch after swipe:", err);
  }
}

/* Swipe handling & Toast (improved smoothing on release/fling) */
function setupMoodBubbleSwipe() {
  const bubble = document.getElementById("mood-bubble");
  if (!bubble) return;
  let dragging = false, startX = 0, currentX = 0, swipeHandled = false, pausedByInteraction = false;
  // track last move for basic velocity estimate
  let lastMoveX = 0, lastMoveTime = 0;

  // initial centered transform
  bubble.style.transform = "translate(-50%, -50%) scale(1.12) rotate(0deg)";
  bubble.style.transition = "transform 0.55s cubic-bezier(.25,1,.5,1), opacity 0.55s";

  bubble.onpointerdown = function(e) {
    dragging = true; startX = e.clientX; currentX = 0; swipeHandled = false; bubble.setPointerCapture(e.pointerId);
    // remove transition while dragging so movement is direct-follow
    bubble.style.transition = "none"; bubble.style.cursor = "grabbing";
    if (rotationTimer) { stopRotation(); pausedByInteraction = true; } else pausedByInteraction = false;
    lastMoveX = 0; lastMoveTime = Date.now();
  };

  bubble.onpointermove = function(e) {
    if (!dragging) return;
    const now = Date.now();
    currentX = e.clientX - startX;
    // store last move for velocity calculation (use last sample only)
    lastMoveX = currentX;
    lastMoveTime = now;

    const rotate = currentX / 12;
    bubble.style.transform = `translate(calc(-50% + ${currentX}px), -50%) scale(1.08) rotate(${rotate}deg)`;
    if (currentX > 0) { bubble.classList.add("positive-shadow"); bubble.classList.remove("negative-shadow"); }
    else if (currentX < 0) { bubble.classList.add("negative-shadow"); bubble.classList.remove("positive-shadow"); }
    else bubble.classList.remove("positive-shadow", "negative-shadow");
  };

  bubble.onpointerup = function(e) {
    if (!dragging || swipeHandled) return;
    dragging = false; bubble.releasePointerCapture(e.pointerId); bubble.style.cursor = "grab"; swipeHandled = true; bubble.classList.remove("positive-shadow", "negative-shadow");

    // compute a simple velocity estimate (px per ms)
    const now = Date.now();
    const dt = Math.max(1, now - lastMoveTime);
    const velocity = (currentX - lastMoveX) / dt; // px per ms, may be small
    // determine swipe direction and threshold
    const swipeRight = currentX > window.innerWidth / 4;
    const swipeLeft = currentX < -window.innerWidth / 4;

    async function handleSwipe(direction) {
      // After the off-screen animation completes, fade out quickly and perform save/reset.
      bubble.style.opacity = "0";
      setTimeout(async () => {
        const statementToSave = currentStatement || (activeStatements[0] && activeStatements[0].text) || "";
        const statementIdToSave = currentStatementId || (activeStatements[0] && activeStatements[0].id) || null;
        await saveSwipe(statementToSave, direction, statementIdToSave);

        // Reset bubble to centered position with transition
        bubble.style.transition = "transform 0.55s cubic-bezier(.25,1,.5,1), opacity 0.55s";
        bubble.style.transform = "translate(-50%, -50%) scale(1.12) rotate(0deg)";
        bubble.style.opacity = "1";

        showToast("Feedback recorded — thank you!");

        if (displayPlaying && rotationMode === "interval" && pausedByInteraction && !aiFullControlApplied) setTimeout(() => startRotation(), 700);
      }, 160);
    }

    // If not past threshold, snap back
    if (!swipeRight && !swipeLeft) {
      bubble.style.transition = "transform 0.55s cubic-bezier(.25,1,.5,1), opacity 0.55s";
      bubble.style.transform = "translate(-50%, -50%) scale(1.12) rotate(0deg)";
      setTimeout(() => { if (displayPlaying && rotationMode === "interval" && pausedByInteraction && !aiFullControlApplied) startRotation(); }, 200);
      return;
    }
    // Compute current translate X value in px (we're already using the same number currentX).
    const sign = currentX >= 0 ? 1 : -1;
    // Target offscreen in px: just beyond the viewport edge
    const offscreenEdgePx = sign > 0 ? (window.innerWidth + 120) : -(window.innerWidth + 120);
    // Distance from current position to offscreen
    const distance = Math.abs(offscreenEdgePx - currentX);
    // Base duration: proportional to distance, then clamped to [450ms, 1200ms] to keep it smooth but not too slow
    let durationMs = Math.min(1200, Math.max(450, Math.floor(distance * 0.6)));
    // If user flung quickly, slightly shorten the duration; if slow release, lengthen a bit for smoothness
    const flingFactor = Math.max(-0.6, Math.min(0.6, velocity * 200)); // tweak factor
    durationMs = Math.max(350, Math.min(1600, Math.round(durationMs * (1 - flingFactor))));

    // Choose rotation that feels natural during the fling
    const rotateDeg = sign * 18;

    // Re-enable transition with computed duration
    bubble.style.transition = `transform ${durationMs/1000}s cubic-bezier(.22,.9,.36,1), opacity 0.45s`;
    // Animate to the offscreen edge (use px so interpolation is consistent)
    bubble.style.transform = `translate(calc(-50% + ${offscreenEdgePx}px), -50%) scale(1.06) rotate(${rotateDeg}deg)`;

    // After the animation completes, perform save/reset
    setTimeout(() => {
      handleSwipe(sign > 0 ? "right" : "left");
    }, durationMs + 30);
  };
}
setupMoodBubbleSwipe();

function showToast(message) {
  let t = document.getElementById("toast-notif");
  if (!t) { t = document.createElement("div"); t.id = "toast-notif"; document.body.appendChild(t); }
  t.textContent = message; t.classList.add("show"); setTimeout(() => t.classList.remove("show"), 3000);
}