// aquarium-sync.js
// Keeps the WebGL iframe visuals and the aquarium container styling in sync with Firestore.
// Also provides a staff-facing summary modal that aggregates recent feedbackClicks and supports
// client-side paging (Load more) and simple sorting (Most votes / Newest / Oldest).
// Requires ./firebase.js to export `db` (same as your other scripts).

import { db } from "./firebase.js";
import {
  doc,
  getDoc,
  onSnapshot,
  collection,
  getDocs,
  query,
  orderBy,
  limit,
} from "https://www.gstatic.com/firebasejs/9.22.1/firebase-firestore.js";

const ADD_PER_RIGHT = 6;
const REMOVE_PER_TWO_LEFT = 4;
const feedbackSummaryDoc = doc(db, "counters", "feedbackSummary");
const feedbackClicksCol = collection(db, "feedbackClicks");

// cached state
let cached = { right: 0, left: 0, updatedAt: 0 };

// helper: compute fish count from counters (same logic as display.js)
function computeNetFish(right, left) {
  const positive = (right || 0) * ADD_PER_RIGHT;
  const negative = Math.floor((left || 0) / 2) * REMOVE_PER_TWO_LEFT;
  return Math.max(1, Math.floor(positive - negative));
}

// helper: apply visual filter to this page's nested iframe element
function applyFilterFromCounts(right, left) {
  const iframe = document.getElementById("aquarium-webgl");
  if (!iframe) return;
  iframe.style.transition = "filter 1.8s ease";

  const total = (right || 0) + (left || 0);
  const balance = total > 0 ? ((right || 0) - (left || 0)) / total : 0;

  // same mood thresholds and filters as display.js
  if (balance > 0.25) {
    iframe.style.filter = `brightness(1.25) saturate(1.35) hue-rotate(10deg) contrast(1.05)`;
  } else if (balance < -0.25) {
    iframe.style.filter = `brightness(0.75) saturate(0.7) hue-rotate(220deg) contrast(0.95)`;
  } else {
    iframe.style.filter = `brightness(1) saturate(1) hue-rotate(0deg) contrast(1)`;
  }
}

// helper: forward messages to nested WebGL iframe
function postToWebgl(payload) {
  const iframe = document.getElementById("aquarium-webgl");
  if (!iframe || !iframe.contentWindow) return;
  iframe.contentWindow.postMessage(payload, "*");
}

// Apply snapshot -> update cache, apply filter, and forward messages to webgl iframe
function applySnapshot(snap) {
  if (!snap || !snap.exists()) {
    cached = { right: 0, left: 0, updatedAt: Date.now() };
  } else {
    const d = snap.data() || {};
    cached = { right: Number(d.right || 0), left: Number(d.left || 0), updatedAt: Date.now() };
  }

  const right = cached.right || 0;
  const left = cached.left || 0;
  const net = computeNetFish(right, left);

  // Apply CSS filter style on this aquarium page's iframe
  applyFilterFromCounts(right, left);

  // Forward the numeric fish count and inferred mood to the nested WebGL iframe
  const total = right + left;
  const balance = total > 0 ? (right - left) / total : 0;
  const mood = balance < -0.25 ? "negative" : "positive";

  postToWebgl({ type: "setFishCount", count: net });
  postToWebgl({ type: "setMood", mood });
}

// Initial read so page shows immediate current state without waiting for snapshot
getDoc(feedbackSummaryDoc)
  .then(snap => applySnapshot(snap))
  .catch(err => {
    console.warn("aquarium-sync: initial getDoc failed:", err);
  });

// Real-time updates
onSnapshot(feedbackSummaryDoc, (snap) => {
  try { applySnapshot(snap); } catch (e) { console.error("aquarium-sync: onSnapshot apply failed:", e); }
});

// Also accept forwarded postMessage from parent (optional) and forward to nested webgl iframe.
// This allows index.html (if ever used) to send setFishCount / setMood and have aquarium.html forward and also apply styling.
window.addEventListener("message", (ev) => {
  if (!ev.data || typeof ev.data !== "object") return;
  const { type } = ev.data;
  if (type === "setFishCount") {
    // forward numeric count to webgl
    postToWebgl(ev.data);
    return;
  }
  if (type === "setMood") {
    // if parent sends an explicit mood, apply a matching filter and forward to webgl
    const mood = ev.data.mood;
    const iframe = document.getElementById("aquarium-webgl");
    if (iframe) {
      iframe.style.transition = "filter 1.8s ease";
      if (mood === "negative") iframe.style.filter = `brightness(0.75) saturate(0.7) hue-rotate(220deg) contrast(0.95)`;
      else if (mood === "positive") iframe.style.filter = `brightness(1.25) saturate(1.35) hue-rotate(10deg) contrast(1.05)`;
      else iframe.style.filter = `brightness(1) saturate(1) hue-rotate(0deg) contrast(1)`;
    }
    postToWebgl(ev.data);
    return;
  }
});

// ---------- Staff summary modal & logic with paging and sorting ----------

// Build and display a modal by cloning the <template> in the HTML (no large HTML strings in JS)
function showSummaryModal(statsHtml, topFull, rawData) {
  // Remove existing modal if present
  const existing = document.getElementById("feedback-summary-overlay");
  if (existing) existing.remove();

  const overlay = document.createElement("div");
  overlay.id = "feedback-summary-overlay";
  overlay.className = "feedback-summary-overlay";

  const modalWrapper = document.createElement("div");
  modalWrapper.className = "feedback-summary-modal";

  // Clone template markup into modalWrapper
  const template = document.getElementById("feedback-summary-template");
  if (template && template.content) {
    const clone = template.content.cloneNode(true);
    modalWrapper.appendChild(clone);
  } else {
    // As a last-resort fallback, create a minimal structure (no large HTML)
    const fallback = document.createElement("div");
    fallback.className = "modal-top";
    fallback.innerHTML = `<div style="padding:12px;">Summary template missing. Please add #feedback-summary-template in HTML.</div>`;
    modalWrapper.appendChild(fallback);
  }

  overlay.appendChild(modalWrapper);
  document.body.appendChild(overlay);

  // attach raw topFull to overlay so AI and export can access the same data
  overlay.rawData = overlay.rawData || {};
  overlay.rawData.topFull = topFull || [];
  overlay.rawData.summary = rawData && rawData.summary ? rawData.summary : null;

  // STATE
  let pageSize = 8;
  let currentCount = pageSize;
  let sortMode = "votes"; // votes | newest | oldest

  // Scoped selectors inside overlay
  const qs = (sel) => overlay.querySelector(sel);

  // helper: compute timestamp ISO for an item (we preserved lastTsIso in generateSummaryData)
  function parseIsoSafe(iso) {
    if (!iso) return null;
    const t = Date.parse(iso);
    return Number.isNaN(t) ? null : t;
  }

  function getSortedTop() {
    const top = (overlay.rawData && overlay.rawData.topFull) ? overlay.rawData.topFull.slice() : [];
    if (sortMode === "votes") {
      top.sort((a,b) => b.total - a.total);
    } else if (sortMode === "newest") {
      top.sort((a,b) => {
        const ta = parseIsoSafe(a.lastTsIso) || 0;
        const tb = parseIsoSafe(b.lastTsIso) || 0;
        return tb - ta;
      });
    } else if (sortMode === "oldest") {
      top.sort((a,b) => {
        const ta = parseIsoSafe(a.lastTsIso) || 0;
        const tb = parseIsoSafe(b.lastTsIso) || 0;
        return ta - tb;
      });
    }
    return top;
  }

  // Render list slice of topSorted up to count items
  function renderList(count) {
    const body = qs("#fs-list-body");
    const loadArea = qs("#fs-load-area");
    if (!body || !loadArea) return;

    const topSorted = getSortedTop();
    const totalAvailable = topSorted.length;
    const toShow = (count === Infinity) ? totalAvailable : Math.min(count, totalAvailable);
    // build markup
    if (!totalAvailable) {
      body.innerHTML = `<div class="no-feedback">No statements found.</div>`;
      loadArea.innerHTML = "";
      return;
    }

    let html = "";
    for (let i = 0; i < toShow; i++) {
      const item = topSorted[i];
      const pctAgree = item.total > 0 ? Math.round((item.right / item.total) * 100) : 0;
      const recentSamplesHtml = (item.recentSamples || []).slice(0,3).map(s => `<span style="display:inline-block;margin-left:8px;padding:6px;border-radius:6px;background:#fff;border:1px solid #eee;">${escapeHtml(s.direction || "?")} • ${escapeHtml(s.ts || "")}</span>`).join("");
      html += `
        <div class="summary-statement">
          <h4>${escapeHtml(item.text)}</h4>
          <div style="display:flex; gap:12px; flex-wrap:wrap;">
            <div><strong>${item.total}</strong> votes</div>
            <div>Agree: <strong>${item.right}</strong></div>
            <div>Disagree: <strong>${item.left}</strong></div>
            <div>Agree %: <strong>${pctAgree}%</strong></div>
          </div>
          <div style="margin-top:8px; font-size:13px; color:#666;">
            Recent samples:
            ${recentSamplesHtml}
          </div>
        </div>
      `;
    }
    body.innerHTML = html;

    // render Load more or hide if done
    if (toShow < totalAvailable) {
      loadArea.innerHTML = `
        <div style="display:flex; align-items:center; justify-content:center; gap:12px; flex-wrap:wrap;">
          <div style="color:#666;">Showing ${toShow} of ${totalAvailable}</div>
          <button id="fs-load-more" style="padding:8px 14px; border-radius:8px; border:1px solid #ddd; background:#f7f7f7; cursor:pointer;">Load more</button>
        </div>
      `;
      const lm = qs("#fs-load-more");
      if (lm) {
        lm.onclick = () => {
          if (pageSize === Infinity) return; // all
          currentCount = Math.min(totalAvailable, currentCount + pageSize);
          renderList(currentCount);
        };
      }
    } else {
      loadArea.innerHTML = `<div style="color:#666; text-align:center; padding:8px 0;">All ${totalAvailable} shown</div>`;
    }
  }

  // Wire up controls (scoped)
  const pageSizeSelect = qs("#fs-page-size");
  const sortSelect = qs("#fs-sort");

  function updatePageSizeFromSelect() {
    if (!pageSizeSelect) return;
    const v = pageSizeSelect.value;
    if (v === "all") {
      pageSize = Infinity;
      currentCount = Infinity;
    } else {
      pageSize = Number(v) || 8;
      currentCount = pageSize;
    }
    renderList(currentCount);
  }

  function updateSortFromSelect() {
    if (!sortSelect) return;
    sortMode = sortSelect.value || "votes";
    currentCount = (pageSize === Infinity) ? Infinity : pageSize;
    renderList(currentCount);
  }

  if (pageSizeSelect) {
    pageSizeSelect.onchange = () => updatePageSizeFromSelect();
    pageSizeSelect.value = "8";
  }
  if (sortSelect) {
    sortSelect.onchange = () => updateSortFromSelect();
    sortSelect.value = "votes";
  }

  // initial stats injection
  const summaryTopEl = qs("#summary-top");
  if (summaryTopEl && statsHtml) summaryTopEl.innerHTML = statsHtml;

  // initial render (first page)
  overlay.rawData.topFull = topFull || [];
  currentCount = pageSize;
  renderList(currentCount);

  // wire up other modal buttons (scoped)
  const closeBtn = qs("#fs-close-btn");
  if (closeBtn) closeBtn.onclick = () => { overlay.remove(); };

  const refreshBtn = qs("#fs-refresh-btn");
  if (refreshBtn) {
    refreshBtn.onclick = async () => {
      const bodyEl = qs("#fs-list-body");
      if (bodyEl) bodyEl.innerHTML = "<em>Refreshing...</em>";
      try {
        const { statsHtml: s, topForRaw: newTop, raw } = await generateSummaryData();
        const topEl = qs("#summary-top");
        if (topEl) topEl.innerHTML = s;
        overlay.rawData.topFull = newTop || [];
        overlay.rawData.summary = raw;
        // reset controls to defaults: pageSize 8, sort votes, show initial page
        if (pageSizeSelect) pageSizeSelect.value = "8";
        if (sortSelect) sortSelect.value = "votes";
        pageSize = 8; sortMode = "votes"; currentCount = pageSize;
        renderList(currentCount);
        // reset AI area placeholder (use DOM text, not huge markup)
        const aiArea = qs("#ai-summary-area");
        if (aiArea) {
          aiArea.innerHTML = "";
          const p = document.createElement("div");
          p.className = "ai-summary-box";
          p.id = "ai-summary-box-placeholder";
          p.innerHTML = `<div style="color:#666; font-style:italic;">AI summary not generated yet. Click "Generate AI Summary" to run.</div>`;
          aiArea.appendChild(p);
        }
        // remove collapsed state if present
        modalWrapper.classList.remove("ai-collapsed");
      } catch (err) {
        const bodyEl2 = qs("#fs-list-body");
        if (bodyEl2) bodyEl2.innerHTML = `<div class="no-feedback">Refresh failed: ${escapeHtml(err?.message || String(err))}</div>`;
      }
    };
  }

  // AI generation: inject AI box with collapse icon when content arrives
  const aiBtn = qs("#fs-ai-btn");
  if (aiBtn) {
    aiBtn.onclick = async () => {
      aiBtn.disabled = true;
      const aiArea = qs("#ai-summary-area");
      if (aiArea) {
        aiArea.innerHTML = "";
        const p = document.createElement("div");
        p.className = "ai-summary-box";
        p.innerHTML = `<span>Generating AI summary</span><span class="spinner" id="ai-spinner"></span>`;
        aiArea.appendChild(p);
      }

      try {
        const raw = overlay.rawData && overlay.rawData.summary ? overlay.rawData.summary : null;
        let summaryPayload = raw;
        if (!summaryPayload) {
          const topForSend = (overlay.rawData && overlay.rawData.topFull) ? overlay.rawData.topFull.slice(0, 20).map(t => ({ text: t.text, total: t.total, right: t.right, left: t.left })) : [];
          summaryPayload = { agg: { right: cached.right || 0, left: cached.left || 0 }, top: topForSend };
        }
        const ai = await generateAISummary(summaryPayload);
        const aiAreaNow = qs("#ai-summary-area");
        if (!aiAreaNow) return;

        aiAreaNow.innerHTML = ""; // clear spinner
        const box = document.createElement("div");
        box.className = "ai-summary-box";
        box.id = "ai-summary-box";

        // collapse button
        const collapseBtn = document.createElement("button");
        collapseBtn.className = "ai-collapse-btn";
        collapseBtn.id = "ai-collapse-btn";
        collapseBtn.setAttribute("aria-pressed", "false");
        collapseBtn.title = "Collapse AI summary";
        collapseBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>`;
        collapseBtn.onclick = () => {
          const isPressed = collapseBtn.getAttribute("aria-pressed") === "true";
          const collapse = !isPressed;
          if (collapse) {
            box.classList.add("collapsed");
            modalWrapper.classList.add("ai-collapsed");
          } else {
            box.classList.remove("collapsed");
            modalWrapper.classList.remove("ai-collapsed");
          }
          collapseBtn.setAttribute("aria-pressed", collapse ? "true" : "false");
        };

        const strong = document.createElement("strong");
        strong.textContent = "AI Summary";

        const pSummary = document.createElement("p");
        pSummary.style.marginTop = "8px";
        pSummary.textContent = ai.summary || "";

        box.appendChild(collapseBtn);
        box.appendChild(strong);
        box.appendChild(pSummary);

        if (Array.isArray(ai.recommendations) && ai.recommendations.length) {
          const recWrap = document.createElement("div");
          recWrap.style.marginTop = "8px";
          const recStrong = document.createElement("strong");
          recStrong.textContent = "Recommendations:";
          recWrap.appendChild(recStrong);
          const ul = document.createElement("ul");
          ai.recommendations.forEach(r => {
            const li = document.createElement("li");
            li.textContent = r;
            ul.appendChild(li);
          });
          recWrap.appendChild(ul);
          box.appendChild(recWrap);
        }

        aiAreaNow.appendChild(box);
        // ensure initial state un-collapsed
        collapseBtn.setAttribute("aria-pressed", "false");
        modalWrapper.classList.remove("ai-collapsed");
      } catch (err) {
        const aiAreaErr = qs("#ai-summary-area");
        if (aiAreaErr) {
          aiAreaErr.innerHTML = "";
          const box = document.createElement("div");
          box.className = "ai-summary-box";
          box.innerHTML = `<div class="no-feedback">AI generation failed: ${escapeHtml(err?.message || String(err))}</div>`;
          aiAreaErr.appendChild(box);
        }
      } finally {
        aiBtn.disabled = false;
      }
    };
  }

  // Export
  const exportBtn = qs("#fs-export-btn");
  if (exportBtn) {
    exportBtn.onclick = () => {
      try {
        const raw = overlay.rawData ? overlay.rawData.summary : (rawData ? rawData.summary : null);
        const json = JSON.stringify(raw || {}, null, 2);
        navigator.clipboard?.writeText(json).then(() => {
          alert("Summary JSON copied to clipboard");
        }, () => {
          const blob = new Blob([json], { type: "application/json" });
          const url = URL.createObjectURL(blob);
          window.open(url, "_blank");
        });
      } catch (err) {
        console.error("Export JSON failed:", err);
        alert("Export failed: " + (err?.message || "unknown"));
      }
    };
  }
}

// Helper: format timestamp nicely
function fmtTs(ts) {
  try {
    if (!ts) return "";
    // Firestore serverTimestamp may be a Timestamp object with toDate()
    if (typeof ts.toDate === "function") {
      return new Date(ts.toDate()).toLocaleString();
    }
    // If it's an ISO string already, return locale form
    const parsed = Date.parse(ts);
    if (!Number.isNaN(parsed)) return new Date(parsed).toLocaleString();
    return String(ts);
  } catch (e) { return String(ts); }
}

// Generate summary data (aggregates) and return statsHtml + full top array (topForRaw)
async function generateSummaryData() {
  // Read aggregated counters
  let agg = { right: 0, left: 0 };
  try {
    const snap = await getDoc(feedbackSummaryDoc);
    if (snap && snap.exists()) {
      const d = snap.data() || {};
      agg.right = Number(d.right || 0);
      agg.left = Number(d.left || 0);
    }
  } catch (e) {
    console.warn("Failed to read feedbackSummary doc:", e);
  }

  // Read recent raw clicks - try to get up to 1000 most recent
  const maxFetch = 1000;
  const clicksQuery = query(feedbackClicksCol, orderBy("createdAt", "desc"), limit(maxFetch));
  let clicks = [];
  try {
    const snap = await getDocs(clicksQuery);
    snap.forEach(d => {
      const data = d.data() || {};
      clicks.push({
        id: d.id,
        statement: (data.statement || "").trim(),
        statementId: data.statementId || null,
        direction: data.direction || null,
        createdAt: data.createdAt || null,
      });
    });
  } catch (e) {
    console.warn("Failed to read feedbackClicks:", e);
  }

  if (!clicks.length) {
    const topForRaw = [];
    const statsHtml = `
      <div class="summary-kv"><div>Agree</div><strong>${agg.right}</strong></div>
      <div class="summary-kv"><div>Disagree</div><strong>${agg.left}</strong></div>
      <div class="summary-kv"><div>Total votes (clicks read)</div><strong>${clicks.length}</strong></div>
      <div class="summary-kv"><div>Top statements shown</div><strong>0</strong></div>
    `;
    const raw = { agg, clicksCount: clicks.length, top: topForRaw };
    return { statsHtml, topForRaw, raw };
  }

  // Aggregate by statement text (case-sensitive as-is), keep last samples per statement
  const map = new Map();
  for (const c of clicks) {
    const text = (c.statement || "").slice(0, 1000) || "(empty)";
    const bucket = map.get(text) || { text, total: 0, right: 0, left: 0, samples: [] };
    bucket.total++;
    if (c.direction === "right") bucket.right++;
    else if (c.direction === "left") bucket.left++;
    bucket.samples.push({ id: c.id, direction: c.direction, ts: c.createdAt });
    map.set(text, bucket);
  }

  // Convert to array and sort by total votes desc
  const arr = Array.from(map.values());
  arr.sort((a,b) => b.total - a.total);

  // Prepare topForRaw with sanitized timestamps and a lastTsIso field for sorting
  const topForRaw = arr.map((a) => {
    // derive last sample ISO (use the newest sample timestamp if possible)
    let lastIso = null;
    if (a.samples && a.samples.length) {
      let best = null;
      for (const s of a.samples) {
        if (!s || !s.ts) continue;
        if (typeof s.ts.toDate === "function") {
          const iso = s.ts.toDate().toISOString();
          const num = Date.parse(iso);
          if (!best || num > best.num) best = { num, iso };
        } else {
          const parsed = Date.parse(s.ts);
          if (!Number.isNaN(parsed)) {
            const iso = new Date(parsed).toISOString();
            if (!best || parsed > best.num) best = { num: parsed, iso };
          }
        }
      }
      if (best) lastIso = best.iso;
    }
    // prepare recentSamples in readable form
    const recentSamples = (a.samples || []).slice(0,5).map(s => ({ id: s.id, direction: s.direction, ts: fmtTs(s.ts) }));
    return {
      text: a.text,
      total: a.total,
      right: a.right,
      left: a.left,
      recentSamples,
      lastTsIso: lastIso, // may be null
    };
  });

  const statsHtml = `
    <div class="summary-kv"><div>Agree</div><strong>${agg.right}</strong></div>
    <div class="summary-kv"><div>Disagree</div><strong>${agg.left}</strong></div>
    <div class="summary-kv"><div>Total votes (clicks read)</div><strong>${clicks.length}</strong></div>
    <div class="summary-kv"><div>Top statements total</div><strong>${topForRaw.length}</strong></div>
  `;

  const raw = { agg, clicksCount: clicks.length, top: topForRaw };
  return { statsHtml, topForRaw, raw };
}

// small helper to escape HTML
function escapeHtml(s) {
  if (!s) return "";
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// ---------- generateAISummary ----------
async function generateAISummary(raw) {
  try {
    const origin = (typeof window !== "undefined" && window.location && window.location.origin) ? window.location.origin : "";
    const url = `${origin}/api/admin/summarize-feedback`;
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agg: raw.agg,
        top: (raw.top || []).slice(0, 12).map(t => ({ text: t.text, total: t.total, right: t.right, left: t.left })),
      }),
    });
    if (!response.ok) {
      let bodyText = "";
      try { bodyText = await response.text(); } catch (e) {}
      throw new Error(`Server returned ${response.status}${bodyText ? `: ${bodyText}` : ""}`);
    }
    const data = await response.json();
    return { summary: data.summary || "", recommendations: data.recommendations || [] };
  } catch (err) {
    console.error("generateAISummary failed:", err);
    throw err;
  }
}

// attach button behavior (modal trigger)
function attachSummaryButton() {
  const btn = document.getElementById("staff-summary-btn");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    // show modal placeholder with loading indicator (no structural HTML in JS)
    const placeholderStats = `<div class="summary-kv"><div>Agree</div><strong>—</strong></div>`;
    showSummaryModal(placeholderStats, [], { summary: null });
    try {
      const { statsHtml, topForRaw, raw } = await generateSummaryData();
      // update the top stats area and list
      const overlay = document.getElementById("feedback-summary-overlay");
      if (overlay) {
        const topEl = overlay.querySelector("#summary-top");
        if (topEl) topEl.innerHTML = statsHtml;
        overlay.rawData = overlay.rawData || {};
        overlay.rawData.topFull = topForRaw;
        overlay.rawData.summary = raw;
        // ensure controls are set and render initial page
        const pageSizeSelect = overlay.querySelector("#fs-page-size");
        const sortSelect = overlay.querySelector("#fs-sort");
        if (pageSizeSelect) pageSizeSelect.value = "8";
        if (sortSelect) sortSelect.value = "votes";
        // trigger the change handler if present by dispatching change
        if (pageSizeSelect) pageSizeSelect.dispatchEvent(new Event("change"));
      }
    } catch (err) {
      const overlay = document.getElementById("feedback-summary-overlay");
      const bodyEl = overlay ? overlay.querySelector("#fs-list-body") : null;
      if (bodyEl) bodyEl.innerHTML = `<div class="no-feedback">Failed to generate summary: ${escapeHtml(err?.message || String(err))}</div>`;
    } finally {
      btn.disabled = false;
    }
  });
}

// initialize
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", attachSummaryButton);
} else attachSummaryButton();
setTimeout(attachSummaryButton, 800);

// end of aquarium-sync.js