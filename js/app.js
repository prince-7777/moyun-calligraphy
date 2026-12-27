/**
 * MoYun Calligraphy Frontend Controller v2
 * - Sharded on-demand glyph loading & Service Worker offline cache
 * - Mobile-first spacious layout (1-line editor bar + Bottom Sheet + fixed bottom tab bar)
 * - IntersectionObserver viewport lazy rendering + skeleton pulse + fallback retry
 * - Async render race tokens (mount, print preview, picker, search)
 * - Batch multi-couplet parser + Homograph (一简对多繁) scholarship tips
 * - Static GitHub Issues wishlist snapshot (campus shared-IP friendly)
 */

(() => {
  const E = window.MoYunEngine;
  const S = window.MoYunStore;
  const $ = (id) => document.getElementById(id);

  const ALL_MODAL_IDS = [
    "workModal",
    "pickerModal",
    "switchMasterModal",
    "shareModal",
    "zoomGlyphModal",
    "saveImageModal",
    "mobileToolsModal",
    "easterEggModal",
  ];

  const app = {
    works: [],
    customMap: {},
    printSettings: {},
    activeTab: "editor",
    activeWorkId: null,
    // Editor view
    editorLayout: "traditional", // traditional | grid | compare | mount
    editorShowGrid: true,
    compareMasters: ["ds:0", "ds:9", "ds:10"], // default trio: 赵孟頫 + 王羲之 + 米芾
    mountPaper: "red_gold",
    lastMountCanvas: null,
    mountToken: 0,
    stageRenderId: 0,
    stageSlots: [],
    stageRuntimeFallbacks: new Map(), // slotKey -> fallbackLabel (Codex #4 truthful coverage!)
    // Gallery filters
    masterScriptFilter: "全部",
    mwCatFilter: "全部",
    mwSearchText: "",
    // Search dictionary
    searchChars: [],
    activeSearchCharIdx: 0,
    searchScriptFilter: "全部",
    searchToken: 0,
    zoomGlyphDataUrl: "",
    zoomGlyphName: "",
    // Practice mode
    practiceWork: null,
    practiceMode: "single", // single | triple | strip
    practiceGrid: "mi",
    practiceIndex: 0,
    wakeLock: null,
    // Photo overlay in practice mode
    overlayImgUrl: null,
    overlayCfg: { opacity: 72, scale: 100, x: 0, y: 0, rot: 0 },
    // Work creation/edit modal
    editingWorkId: null,
    modalFormat: "couplet", // couplet | batch | poem
    modalScriptFilter: "全部",
    modalSelectedMasterId: "ds:0",
    // Glyph picker modal
    pickerWork: null,
    pickerSlotKey: null,
    pickerChar: "",
    pickerVariants: null,
    pickerTab: "primary",
    pickerToken: 0,
    // Print preview
    printPlan: null,
    currentPage: 0,
    printTimer: null,
    printPreviewToken: 0,
    pdfCancelRequested: false,
    // Wishlist
    githubIssues: [],
    issuesSnapshotUpdatedAt: null,
    issuesSource: "snapshot", // snapshot | live
    issuesInFlight: null,
    wishFilter: "all",
    eggInFlight: null,
  };

  function showToast(msg, durationMs = 2900) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), durationMs);
  }

  function persistWorks() {
    const ok = S.saveWorks(app.works);
    if (!ok) {
      showToast("⚠️ 浏览器本地存储空间已满，本次作品修改未能持久保存！请先点「导出」备份并删除多余自定义图片", 5200);
    }
    return ok;
  }

  function persistPrintSettings() {
    const ok = S.savePrintSettings(app.printSettings);
    if (!ok) {
      showToast("⚠️ 浏览器本地存储空间已满，打印设置未能持久保存", 4200);
    }
    return ok;
  }

  function persistLocalWishes(list) {
    const ok = S.saveLocalWishes(list);
    if (!ok) {
      showToast("⚠️ 浏览器本地存储空间已满，本地心愿未能持久保存", 4200);
    }
    return ok;
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, (m) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[m]));
  }

  function closeModal(id) {
    $(id)?.classList.add("hidden");
  }

  function getActiveWork() {
    return app.works.find((w) => w.id === app.activeWorkId) || app.works[0] || null;
  }

  function getCustomList() {
    return Object.values(app.customMap);
  }

  function currentInkWeight() {
    return app.printSettings.ink_weight || "normal";
  }

  function isWeChatOrMobile() {
    return /MicroMessenger|iPhone|iPad|iPod|Android/i.test(navigator.userAgent || "");
  }

  // ==================== Viewport-Lazy Glyph Image Binding ====================
  const lazyTasks = new WeakMap();
  const lazyObserver =
    typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              const imgEl = entry.target;
              lazyObserver.unobserve(imgEl);
              const fn = lazyTasks.get(imgEl);
              if (fn) {
                lazyTasks.delete(imgEl);
                fn();
              }
            }
          },
          { rootMargin: "260px 0px" }
        )
      : null;

  function loadGlyphIntoImg(imgEl, gid, size, weight, token, onResult = null, highPriority = false) {
    const box = imgEl.parentElement;
    E.renderGlyphDataUrl(gid, size, weight, app.customMap, showToast, highPriority)
      .then(({ url, fallback, fallbackLabel }) => {
        if (imgEl.dataset.token !== token) return;
        imgEl.src = url;
        box?.classList.remove("is-loading", "is-switching");
        const tile = imgEl.closest(".glyph-tile, .compare-card, .trio-cell");
        if (fallback) {
          imgEl.dataset.fallback = "1";
          tile?.classList.add("is-fallback");
          const pill = tile?.querySelector(".source-pill");
          if (pill) {
            pill.textContent = fallbackLabel || "兜底补齐";
            pill.className = "source-pill font";
          }
        } else {
          delete imgEl.dataset.fallback;
          tile?.classList.remove("is-fallback");
        }
        if (onResult) onResult({ fallback, fallbackLabel });
      })
      .catch(() => {
        if (imgEl.dataset.token === token) box?.classList.remove("is-loading", "is-switching");
      });
  }

  function bindAsyncGlyphImg(imgEl, gid, size = 220, weight = null, eager = false, onResult = null, highPriority = false) {
    const w = weight || currentInkWeight();
    const token = `${gid}|${size}|${w}|${Math.random()}`;
    imgEl.dataset.token = token;
    // Always unobserve first so re-observing an already-observed img NEVER silently no-ops!
    if (lazyObserver) {
      lazyObserver.unobserve(imgEl);
      lazyTasks.delete(imgEl);
    }
    const box = imgEl.parentElement;
    const hasPrev = Boolean(imgEl.getAttribute("src"));
    box?.classList.remove("is-loading", "is-switching");
    box?.classList.add(hasPrev ? "is-switching" : "is-loading");

    if (eager || !lazyObserver) {
      loadGlyphIntoImg(imgEl, gid, size, w, token, onResult, highPriority);
      return;
    }

    lazyTasks.set(imgEl, () => {
      if (imgEl.dataset.token === token) {
        loadGlyphIntoImg(imgEl, gid, size, w, token, onResult, highPriority);
      }
    });
    lazyObserver.observe(imgEl);
  }

  // ==================== TAB SWITCHING ====================
  async function switchTab(tab) {
    app.activeTab = tab;
    document.querySelectorAll(".tab-btn").forEach((b) => {
      const isActive = b.dataset.tab === tab;
      b.classList.toggle("active", isActive);
      b.setAttribute("aria-selected", isActive ? "true" : "false");
    });
    const map = {
      editor: "viewEditor",
      gallery: "viewGallery",
      search: "viewSearch",
      practice: "viewPractice",
      print: "viewPrint",
      wishlist: "viewWishlist",
    };
    Object.entries(map).forEach(([k, id]) => $(id).classList.toggle("active", k === tab));

    if (tab === "editor") {
      renderWorkList();
      await renderWorkStage();
    } else if (tab === "gallery") {
      renderMastersGallery();
      $("masterworksGrid").innerHTML = `<div class="empty-state" style="grid-column:1/-1;">正在加载碑帖名作馆…</div>`;
      await E.ensureMasterworks().catch(() => []);
      renderMasterworksGrid();
    } else if (tab === "search") {
      if (!$("globalSearchInput").value.trim()) {
        runGlobalSearch("永");
      }
    } else if (tab === "practice") {
      if (!app.practiceWork) app.practiceWork = getActiveWork();
      await renderPracticeView();
    } else if (tab === "print") {
      syncPrintControls();
      await refreshPrintPlan();
    } else if (tab === "wishlist") {
      await openWishlistTab();
    }
  }

  // ==================== TAB 1: 创作集字 & 装裱效果 & Mobile Sheet ====================
  function syncMobileBarAndSheet() {
    const sel = $("mobileWorkSelect");
    if (sel) {
      sel.innerHTML = "";
      if (!app.works.length) {
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = "暂无作品（点右侧 + 新建）";
        sel.appendChild(opt);
      } else {
        app.works.forEach((w) => {
          const opt = document.createElement("option");
          opt.value = w.id;
          opt.textContent = w.title;
          if (w.id === app.activeWorkId) opt.selected = true;
          sel.appendChild(opt);
        });
      }
    }

    const cmpBtn = $("btnMobileToggleCompare");
    if (cmpBtn) {
      const isCmp = app.editorLayout === "compare";
      cmpBtn.textContent = isCmp ? "✍ 集字" : "⚖ 三家";
      cmpBtn.classList.toggle("btn-primary", isCmp);
      cmpBtn.classList.toggle("btn-secondary", !isCmp);
    }

    const mountBtn = $("btnMobileToggleMount");
    if (mountBtn) {
      const isMount = app.editorLayout === "mount";
      mountBtn.classList.toggle("btn-primary", isMount);
      mountBtn.classList.toggle("btn-secondary", !isMount);
    }

    const w = getActiveWork();
    if ($("sheetWorkTitle")) {
      $("sheetWorkTitle").textContent = w ? w.title : "作品工具";
    }
    if ($("sheetMasterTag")) {
      const m = w ? E.getMasterById(w.masterId) : null;
      $("sheetMasterTag").textContent = m ? `${m.label}（${m.script}）` : "—";
    }

    document.querySelectorAll("#editorLayoutToggle .seg-btn, #sheetLayoutToggle .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.layout === app.editorLayout);
    });
    $("sheetMountSection")?.classList.toggle("hidden", app.editorLayout !== "mount");

    if ($("sheetMountPaper")) $("sheetMountPaper").value = app.mountPaper;
    if ($("mountPaperSelect")) $("mountPaperSelect").value = app.mountPaper;
    if ($("sheetMountSign")) $("sheetMountSign").value = w?.signature || "";
    if ($("mountSignInput")) $("mountSignInput").value = w?.signature || "";
    if ($("sheetWeightSelect")) $("sheetWeightSelect").value = currentInkWeight();
    if ($("sheetToggleGrid")) $("sheetToggleGrid").checked = app.editorShowGrid;
    if ($("toggleEditorGrid")) $("toggleEditorGrid").checked = app.editorShowGrid;
  }

  function renderWorkList() {
    const list = $("workList");
    $("workCount").textContent = String(app.works.length);
    list.innerHTML = "";

    app.works.forEach((w) => {
      const m = E.getMasterById(w.masterId);
      const preview = w.format === "couplet"
        ? `${w.upper || ""} / ${w.lower || ""}`
        : (w.lines?.[0] || w.text || "").slice(0, 18);
      const div = document.createElement("div");
      div.className = "work-item" + (w.id === app.activeWorkId ? " active" : "");
      div.innerHTML = `
        <div class="work-item-top">
          <span class="work-item-title">${escapeHtml(w.title)}</span>
          <span class="mini-tag">${escapeHtml(m.name)}·${escapeHtml(m.script)}</span>
        </div>
        <div class="work-item-sub">${escapeHtml(preview)}</div>
      `;
      div.addEventListener("click", () => {
        app.activeWorkId = w.id;
        app.practiceWork = w;
        app.practiceIndex = 0;
        renderWorkList();
        renderWorkStage();
      });
      list.appendChild(div);
    });
    syncMobileBarAndSheet();
  }

  function updateCoverageBar(work, slots) {
    const covBar = $("coverageBar");
    if (!work || !slots || !slots.length) {
      covBar.classList.add("hidden");
      return;
    }
    const cov = E.computeWorkCoverage(work, slots);
    const primaryId = work.masterId || "ds:0";
    // Codex #4 fix: subtract slots that fell back at runtime from their exact bucket!
    let rtPrimaryFail = 0;
    let rtOtherFail = 0;
    for (const s of slots) {
      if (!app.stageRuntimeFallbacks.has(s.slotKey)) continue;
      const gid = s.gid || "";
      const isPrimary =
        (gid.startsWith("wf:") && gid.split("|")[0] === primaryId) ||
        (gid.startsWith("ds:") && ("ds:" + gid.slice(3).split("|")[0]) === primaryId);
      if (isPrimary) rtPrimaryFail++;
      else rtOtherFail++;
    }
    const effectivePrimary = Math.max(0, cov.primaryCount - rtPrimaryFail);
    const totalFallback = cov.fallbackCount + rtPrimaryFail + rtOtherFail;
    const effectivePct = cov.total ? Number(((effectivePrimary / cov.total) * 100).toFixed(1)) : 100;

    const parts = [`共 ${cov.total} 字`, `${cov.primaryName}原迹/主字库 ${effectivePrimary} 字`];
    if (cov.lineageCount > 0) parts.push(`同脉补字 ${cov.lineageCount} 字`);
    if (cov.otherAuthCount > 0) parts.push(`他家真迹 ${cov.otherAuthCount} 字`);
    if (cov.webfontCount > 0) parts.push(`开源字库补字 ${cov.webfontCount} 字`);
    if (cov.customCount > 0) parts.push(`自定义图 ${cov.customCount} 字`);
    if (totalFallback > 0) parts.push(`缺字/网络兜底 ${totalFallback} 字`);

    const hasMixed = effectivePrimary < cov.total;
    covBar.className = "coverage-bar" + (hasMixed ? " has-fallback" : "");
    covBar.innerHTML = `
      <span>${escapeHtml(parts.join(" · "))}</span>
      <span class="coverage-pct">主书体占比 ${effectivePct}%${hasMixed ? "（点任意单字可自选替换）" : ""}</span>
    `;
    covBar.classList.remove("hidden");
  }

  function makeEditorTile(slot, work, renderId) {
    const desc = E.describeGlyph(slot.gid);
    const tile = document.createElement("div");
    tile.className = "glyph-tile" + (desc.cls === "font" ? " is-fallback" : "");
    tile.title = `点击切换「${slot.char}」字字形（当前：${desc.fullLabel}）`;
    const gridCls = app.editorShowGrid ? "grid-overlay grid-mi" : "grid-overlay grid-box";
    tile.innerHTML = `
      <div class="glyph-img-box ${gridCls}">
        <img alt="${escapeHtml(slot.char)}" />
      </div>
      <div class="glyph-meta">
        <span class="glyph-char">${escapeHtml(slot.char)}</span>
        <span class="source-pill ${desc.cls}">${escapeHtml(desc.label)}</span>
      </div>
    `;
    bindAsyncGlyphImg(tile.querySelector("img"), slot.gid, 220, null, false, ({ fallback, fallbackLabel }) => {
      if (renderId !== app.stageRenderId) return;
      if (fallback) {
        app.stageRuntimeFallbacks.set(slot.slotKey, fallbackLabel || "兜底");
        updateCoverageBar(work, app.stageSlots);
      } else if (app.stageRuntimeFallbacks.delete(slot.slotKey)) {
        updateCoverageBar(work, app.stageSlots);
      }
    });
    tile.addEventListener("click", () => {
      openPicker(slot.slotKey, slot.char, `${slot.partName}${slot.partPos}`, getActiveWork());
    });
    return tile;
  }

  function populateCompareMasterSelects() {
    [0, 1, 2].forEach((idx) => {
      const sel = $(`compareMaster${idx}`);
      if (!sel) return;
      sel.innerHTML = "";
      E.state.masters.forEach((m) => {
        const opt = document.createElement("option");
        opt.value = m.id;
        opt.textContent = `${m.name} · ${m.script}`;
        if (m.id === app.compareMasters[idx]) opt.selected = true;
        sel.appendChild(opt);
      });
    });
  }

  async function renderCompareTrioStage(work, slots, renderId) {
    const stage = $("workStage");
    stage.innerHTML = `<div class="empty-state">正在并行加载三位名家字库索引…</div>`;

    // Preload all 3 comparison masters' shards in parallel
    await Promise.all(
      app.compareMasters.map((mid) => {
        const m = E.getMasterById(mid);
        if (m && m.sourceType === "authentic") {
          return E.ensureMasterShard(m.styleIndex).catch(() => {});
        }
        return Promise.resolve();
      })
    );

    if (renderId !== app.stageRenderId || app.editorLayout !== "compare" || getActiveWork()?.id !== work.id) {
      return;
    }

    stage.innerHTML = "";
    const gridCls = app.editorShowGrid ? "grid-overlay grid-mi" : "grid-overlay grid-box";
    const groups = new Map();
    slots.forEach((s) => {
      const label = work.format === "couplet"
        ? ({ upper: "上联", lower: "下联", banner: "横批" }[s.part] || s.partName)
        : s.partName;
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(s);
    });

    const charOcc = {};
    for (const [label, gSlots] of groups) {
      const sec = document.createElement("div");
      sec.className = "trio-section";
      sec.innerHTML = `<div class="part-caption">${escapeHtml(label)}（点击任意名家字形即可直接选用，点 ↻ 换该家其他写法）</div>`;
      const list = document.createElement("div");
      list.className = "trio-list";

      gSlots.forEach((slot) => {
        const occ = charOcc[slot.char] || 0;
        charOcc[slot.char] = occ + 1;

        const rowCard = document.createElement("div");
        rowCard.className = "trio-row-card";
        const curDesc = E.describeGlyph(slot.gid);
        rowCard.innerHTML = `
          <div class="trio-row-head">
            <div class="trio-row-title">
              <span class="trio-char-badge">${escapeHtml(slot.char)}</span>
              <span>${escapeHtml(slot.partName)}${slot.partPos}</span>
              <span class="source-pill ${curDesc.cls}" data-role="cur-pill">当前：${escapeHtml(curDesc.label)}</span>
            </div>
            <button class="link-btn" data-act="more">更多字形…</button>
          </div>
          <div class="trio-cells"></div>
        `;
        rowCard.querySelector('[data-act="more"]').addEventListener("click", () => {
          openPicker(slot.slotKey, slot.char, `${slot.partName}${slot.partPos}`, work);
        });

        const curPill = rowCard.querySelector('[data-role="cur-pill"]');
        const cellsWrap = rowCard.querySelector(".trio-cells");
        const cellRefs = [];
        const isLatin = /^[A-Za-z]$/.test(slot.char);

        // Check whether current slot.gid belongs to any of the 3 comparison columns
        let matchedAnyColumn = false;
        const colEntries = app.compareMasters.map((mid, colIdx) => {
          const master = E.getMasterById(mid);
          if (isLatin) {
            const latinAll = E.getVariantsForMaster(slot.char, mid);
            const single = latinAll[colIdx] || latinAll[0];
            const variants = single ? [single] : [];
            if (single && single.id === slot.gid) matchedAnyColumn = true;
            return { master, variants, colLabel: single ? single.shortLabel : master.name };
          }
          const variants = E.getVariantsForMaster(slot.char, mid);
          if (variants.some((v) => v.id === slot.gid)) matchedAnyColumn = true;
          return { master, variants, colLabel: master.name };
        });

        // If user switched this character via 「更多字形…」 to a 4th master / WebFont / custom upload,
        // display an explicit 4th highlighted card right inside this row so the chosen glyph is ALWAYS visible!
        let extraCell = null;
        if (!matchedAnyColumn && slot.gid) {
          cellsWrap.classList.add("has-extra");
          extraCell = document.createElement("div");
          extraCell.className = "trio-cell is-extra-picked selected";
          extraCell.innerHTML = `
            <span class="trio-check-tag">✓ 已选</span>
            <div class="glyph-img-box ${gridCls}">
              <img alt="${escapeHtml(slot.char)}" />
            </div>
            <div class="trio-cell-foot">
              <span class="trio-master-lbl">${escapeHtml(curDesc.label)}</span>
            </div>
          `;
          bindAsyncGlyphImg(extraCell.querySelector("img"), slot.gid, 200, null, true, ({ fallback, fallbackLabel }) => {
            if (renderId !== app.stageRenderId) return;
            if (fallback) {
              app.stageRuntimeFallbacks.set(slot.slotKey, fallbackLabel || "兜底");
              updateCoverageBar(work, app.stageSlots);
            } else if (app.stageRuntimeFallbacks.delete(slot.slotKey)) {
              updateCoverageBar(work, app.stageSlots);
            }
          }, true);
          extraCell.addEventListener("click", () => {
            openPicker(slot.slotKey, slot.char, `${slot.partName}${slot.partPos}`, work);
          });
          cellRefs.push(extraCell);
          cellsWrap.appendChild(extraCell);
        }

        colEntries.forEach(({ master, variants, colLabel }) => {
          const cell = document.createElement("div");

          if (!variants.length) {
            cell.className = "trio-cell is-missing";
            cell.innerHTML = `
              <div class="trio-missing-box">未收录</div>
              <div class="trio-cell-foot">
                <span class="trio-master-lbl">${escapeHtml(colLabel)}</span>
              </div>
            `;
            cellsWrap.appendChild(cell);
            return;
          }

          // Start on the exact currently selected variant if this master is active for this slot
          let vIdx = variants.findIndex((v) => v.id === slot.gid);
          const isInitiallySelected = vIdx >= 0;
          if (vIdx < 0) vIdx = occ % variants.length;

          cell.className = "trio-cell" + (isInitiallySelected ? " selected" : "");
          cell.innerHTML = `
            <span class="trio-check-tag">✓ 已选</span>
            <div class="glyph-img-box ${gridCls}">
              <img alt="${escapeHtml(slot.char)}" />
            </div>
            <div class="trio-cell-foot">
              <span class="trio-master-lbl">${escapeHtml(colLabel)}</span>
              ${variants.length > 1 ? `<button class="trio-cycle-btn" title="换该名家另一版写法">↻ ${vIdx + 1}/${variants.length}</button>` : ""}
            </div>
          `;

          const imgEl = cell.querySelector("img");
          const cycleBtn = cell.querySelector(".trio-cycle-btn");

          const bindVariantImg = (urgent = false) => {
            const v = variants[vIdx];
            bindAsyncGlyphImg(imgEl, v.id, 200, null, urgent, ({ fallback, fallbackLabel }) => {
              if (renderId !== app.stageRenderId) return;
              if (slot.gid === v.id) {
                if (fallback) {
                  app.stageRuntimeFallbacks.set(slot.slotKey, fallbackLabel || "兜底");
                  updateCoverageBar(work, app.stageSlots);
                } else if (app.stageRuntimeFallbacks.delete(slot.slotKey)) {
                  updateCoverageBar(work, app.stageSlots);
                }
              }
            }, urgent);
          };
          bindVariantImg(false);

          const selectThisCell = (urgentReload = false) => {
            const chosen = variants[vIdx];
            work.selections = work.selections || {};
            work.selections[slot.slotKey] = chosen.id;
            slot.gid = chosen.id;
            S.markWorkUserOwned(work);
            const savedOk = persistWorks();

            // Update ONLY this row in-place — zero scroll jump, zero DOM flicker!
            if (extraCell) {
              extraCell.remove();
              extraCell = null;
              cellsWrap.classList.remove("has-extra");
            }
            cellRefs.forEach((c) => c.classList.toggle("selected", c === cell));
            const nd = E.describeGlyph(chosen.id);
            curPill.className = `source-pill ${nd.cls}`;
            curPill.textContent = `当前：${nd.label}`;
            app.stageRuntimeFallbacks.delete(slot.slotKey);
            updateCoverageBar(work, app.stageSlots);

            // Immediately load/promote image in high-priority lane if switching variant or not yet shown
            if (urgentReload || !imgEl.getAttribute("src") || imgEl.dataset.fallback === "1") {
              bindVariantImg(true);
            }
            if (savedOk) showToast(`「${slot.char}」已选：${colLabel}`);
          };

          cell.addEventListener("click", () => selectThisCell(false));

          if (cycleBtn) {
            cycleBtn.addEventListener("click", (e) => {
              e.stopPropagation();
              vIdx = (vIdx + 1) % variants.length;
              cycleBtn.textContent = `↻ ${vIdx + 1}/${variants.length}`;
              selectThisCell(true);
            });
          }

          cellRefs.push(cell);
          cellsWrap.appendChild(cell);
        });

        list.appendChild(rowCard);
      });

      sec.appendChild(list);
      stage.appendChild(sec);
    }
  }

  async function renderWorkStage() {
    const w = getActiveWork();
    const stage = $("workStage");
    $("mountToolbar").classList.toggle("hidden", app.editorLayout !== "mount");
    $("compareToolbar").classList.toggle("hidden", app.editorLayout !== "compare");
    $("editorGridWrap").classList.toggle("hidden", app.editorLayout === "mount");
    syncMobileBarAndSheet();

    if (!w) {
      $("currentWorkTitle").textContent = "暂无作品";
      $("currentWorkMasterTag").textContent = "—";
      $("coverageBar").classList.add("hidden");
      stage.innerHTML = `<div class="empty-state">点击「+ 新建」开始五体集字，或去「碑帖名作」挑一篇经典作品导入！</div>`;
      return;
    }

    const m = E.getMasterById(w.masterId);
    $("currentWorkTitle").textContent = w.title;
    $("currentWorkMasterTag").textContent = `${m.label}（${m.script}）`;

    try {
      await E.ensureWorkShards(w);
    } catch (_) {
      showToast("名家字库索引分片加载失败，请检查网络后重试");
    }

    // Re-check if active work changed while awaiting shard
    if (getActiveWork()?.id !== w.id) return;

    const slots = E.extractWorkSlots(w, getCustomList());
    const renderId = ++app.stageRenderId;
    app.stageSlots = slots;
    app.stageRuntimeFallbacks = new Map();
    updateCoverageBar(w, slots);
    stage.innerHTML = "";

    if (app.editorLayout === "mount") {
      renderMountPreview(w, slots);
      return;
    }

    if (app.editorLayout === "compare") {
      await renderCompareTrioStage(w, slots, renderId);
      return;
    }

    if (app.editorLayout === "traditional" && w.format === "couplet") {
      const upperSlots = slots.filter((s) => s.part === "upper");
      const lowerSlots = slots.filter((s) => s.part === "lower");
      const bannerSlots = slots.filter((s) => s.part === "banner");

      if (bannerSlots.length) {
        const wrap = document.createElement("div");
        wrap.className = "stage-banner-wrap";
        wrap.innerHTML = `<div class="part-caption">横批（点击任意单字切换字形）</div>`;
        const row = document.createElement("div");
        row.className = "banner-row";
        bannerSlots.forEach((s) => row.appendChild(makeEditorTile(s, w, renderId)));
        wrap.appendChild(row);
        stage.appendChild(wrap);
      }

      const cols = document.createElement("div");
      cols.className = "couplet-columns";

      const colL = document.createElement("div");
      colL.className = "couplet-col";
      colL.innerHTML = `<div class="part-caption">下联（左）</div>`;
      lowerSlots.forEach((s) => colL.appendChild(makeEditorTile(s, w, renderId)));

      const colU = document.createElement("div");
      colU.className = "couplet-col";
      colU.innerHTML = `<div class="part-caption">上联（右）</div>`;
      upperSlots.forEach((s) => colU.appendChild(makeEditorTile(s, w, renderId)));

      cols.appendChild(colL);
      cols.appendChild(colU);
      stage.appendChild(cols);
    } else if (app.editorLayout === "traditional") {
      const groups = new Map();
      slots.forEach((s) => {
        if (!groups.has(s.part)) groups.set(s.part, []);
        groups.get(s.part).push(s);
      });
      const wrap = document.createElement("div");
      wrap.innerHTML = `<div class="part-caption" style="text-align:center;">传统竖排自右向左（点击任意单字切换字形）</div>`;
      const rtl = document.createElement("div");
      rtl.className = "poem-rtl-wrap";
      for (const [, lineSlots] of groups) {
        const col = document.createElement("div");
        col.className = "poem-col";
        lineSlots.forEach((s) => col.appendChild(makeEditorTile(s, w, renderId)));
        rtl.appendChild(col);
      }
      wrap.appendChild(rtl);
      stage.appendChild(wrap);
    } else {
      const groups = new Map();
      slots.forEach((s) => {
        const label = w.format === "couplet"
          ? ({ upper: "上联", lower: "下联", banner: "横批" }[s.part] || s.partName)
          : s.partName;
        if (!groups.has(label)) groups.set(label, []);
        groups.get(label).push(s);
      });
      for (const [label, gSlots] of groups) {
        const sec = document.createElement("div");
        sec.className = "flat-section";
        sec.innerHTML = `<div class="part-caption">${escapeHtml(label)}（${gSlots.length}字）</div>`;
        const row = document.createElement("div");
        row.className = "flat-row";
        gSlots.forEach((s) => row.appendChild(makeEditorTile(s, w, renderId)));
        sec.appendChild(row);
        stage.appendChild(sec);
      }
    }
  }

  // ==================== 装裱效果图渲染（带并发竞态保护 mountToken） ====================
  async function renderMountPreview(work, slots) {
    const token = ++app.mountToken;
    const stage = $("workStage");
    stage.innerHTML = `<div class="empty-state">正在渲染装裱效果图…</div>`;

    const paper = app.mountPaper;
    const signText = (work.signature || "").trim();
    const sealText = ($("mountSealInput")?.value || $("sheetMountSeal")?.value || "墨韵印").trim();
    const weight = currentInkWeight();

    const palettes = {
      red_gold: { outer: "#2c1e18", paper: "#b9241b", border: "#d8a84e", ink: "#120d0a", flecks: true },
      xuan_warm: { outer: "#d8cdb9", paper: "#f4ebd7", border: "#9c8b6e", ink: "#141210", flecks: false },
      xuan_white: { outer: "#d8d6d0", paper: "#faf9f5", border: "#aaa49a", ink: "#111111", flecks: false },
    };
    const pal = palettes[paper] || palettes.red_gold;

    const cellPx = 150;
    const glyphCanvases = await Promise.all(
      slots.map((s) => E.renderGlyphToCanvas(s.gid, cellPx, weight, app.customMap, showToast))
    );

    // Abort stale render if user switched mode/paper/work mid-flight
    if (token !== app.mountToken || app.editorLayout !== "mount") {
      glyphCanvases.forEach((c) => { if (c) { c.width = 0; c.height = 0; } });
      return;
    }

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");

    const drawPaperRect = (x, y, w, h) => {
      ctx.save();
      ctx.fillStyle = pal.paper;
      ctx.fillRect(x, y, w, h);
      if (pal.flecks) {
        ctx.fillStyle = "rgba(235, 194, 96, 0.28)";
        let seed = 1337;
        const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
        const cnt = Math.min(260, Math.floor((w * h) / 2400));
        for (let i = 0; i < cnt; i++) {
          ctx.fillRect(x + rand() * w, y + rand() * h, 2 + rand() * 5, 1.5 + rand() * 4);
        }
      }
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 3;
      ctx.strokeRect(x + 8, y + 8, w - 16, h - 16);
      ctx.restore();
    };

    const drawSeal = (cx, cy, size, text) => {
      if (!text) return;
      ctx.save();
      ctx.fillStyle = "#b5281c";
      ctx.fillRect(cx, cy, size, size);
      ctx.strokeStyle = "rgba(255,255,255,0.45)";
      ctx.lineWidth = 2;
      ctx.strokeRect(cx + 3, cy + 3, size - 6, size - 6);
      ctx.fillStyle = "#fff5eb";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const chars = [...text].slice(0, 4);
      if (chars.length <= 2) {
        ctx.font = `700 ${Math.round(size * 0.44)}px "KaiTi","STKaiti",serif`;
        chars.forEach((c, i) => ctx.fillText(c, cx + size / 2, cy + size * (chars.length === 1 ? 0.52 : i === 0 ? 0.3 : 0.74)));
      } else {
        ctx.font = `700 ${Math.round(size * 0.42)}px "KaiTi","STKaiti",serif`;
        const pos = [[0.72, 0.29], [0.72, 0.73], [0.28, 0.29], [0.28, 0.73]];
        chars.forEach((c, i) => ctx.fillText(c, cx + size * pos[i][0], cy + size * pos[i][1]));
      }
      ctx.restore();
    };

    const drawInkGlyph = (gCanvas, x, y, size) => {
      if (!gCanvas) return;
      ctx.save();
      ctx.globalCompositeOperation = "multiply";
      ctx.drawImage(gCanvas, x, y, size, size);
      ctx.restore();
    };

    if (work.format === "couplet") {
      const upperIdx = slots.map((s, i) => (s.part === "upper" ? i : -1)).filter((i) => i >= 0);
      const lowerIdx = slots.map((s, i) => (s.part === "lower" ? i : -1)).filter((i) => i >= 0);
      const bannerIdx = slots.map((s, i) => (s.part === "banner" ? i : -1)).filter((i) => i >= 0);

      const maxLen = Math.max(upperIdx.length, lowerIdx.length, 4);
      const chSize = 112;
      const stripW = 168;
      const stripH = maxLen * (chSize + 14) + 90;
      const bannerH = bannerIdx.length ? 156 : 0;
      const bannerW = Math.max(540, bannerIdx.length * (chSize + 16) + 70);

      canvas.width = Math.max(bannerW + 120, 860);
      canvas.height = (bannerH ? bannerH + 64 : 0) + stripH + 100;

      ctx.fillStyle = pal.outer;
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      let topY = 46;
      if (bannerIdx.length) {
        const bx = (canvas.width - bannerW) / 2;
        drawPaperRect(bx, topY, bannerW, bannerH);
        const totalBW = bannerIdx.length * chSize + (bannerIdx.length - 1) * 16;
        let curX = bx + (bannerW - totalBW) / 2;
        bannerIdx.forEach((idx) => {
          drawInkGlyph(glyphCanvases[idx], curX, topY + (bannerH - chSize) / 2, chSize);
          curX += chSize + 16;
        });
        topY += bannerH + 46;
      }

      const leftX = canvas.width * 0.22 - stripW / 2;
      const rightX = canvas.width * 0.78 - stripW / 2;
      drawPaperRect(leftX, topY, stripW, stripH);
      drawPaperRect(rightX, topY, stripW, stripH);

      const drawStrip = (indices, sx) => {
        const totalH = indices.length * chSize + Math.max(0, indices.length - 1) * 14;
        let cy = topY + (stripH - totalH) / 2;
        indices.forEach((idx) => {
          drawInkGlyph(glyphCanvases[idx], sx + (stripW - chSize) / 2, cy, chSize);
          cy += chSize + 14;
        });
      };
      drawStrip(lowerIdx, leftX);
      drawStrip(upperIdx, rightX);

      if (signText || sealText) {
        const midX = canvas.width / 2;
        const midY = topY + stripH * 0.45;
        if (signText) {
          ctx.save();
          ctx.fillStyle = paper === "red_gold" ? "rgba(245, 224, 180, 0.78)" : "rgba(60, 50, 40, 0.72)";
          ctx.font = `500 22px "KaiTi","STKaiti",serif`;
          ctx.textAlign = "center";
          [...signText].slice(0, 14).forEach((ch, i) => ctx.fillText(ch, midX, midY - 120 + i * 28));
          ctx.restore();
        }
        if (sealText) drawSeal(midX - 24, midY + 120, 48, sealText);
      }
    } else {
      const rawGroups = [];
      let curPart = null;
      slots.forEach((s, i) => {
        if (s.part !== curPart) {
          curPart = s.part;
          rawGroups.push([]);
        }
        rawGroups[rawGroups.length - 1].push(i);
      });
      // Codex #7 fix: adapt rows-per-column & glyph size so even huge multi-thousand-char poems NEVER clip past 3200px!
      const MAX_PER_COL = Math.max(16, Math.ceil(Math.sqrt(slots.length * 1.15)));
      const groups = [];
      rawGroups.forEach((g) => {
        for (let k = 0; k < g.length; k += MAX_PER_COL) groups.push(g.slice(k, k + MAX_PER_COL));
      });
      const maxRows = Math.max(...groups.map((g) => g.length), 6);
      const colCount = groups.length + (signText || sealText ? 1 : 0);
      let chSize = groups.length > 14 ? 64 : 86;
      let colGap = groups.length > 14 ? 14 : 20;
      const maxPaperW = 3120;
      const maxPaperH = 3120;
      if (colCount * (chSize + colGap) + 90 > maxPaperW) {
        const slotW = (maxPaperW - 90) / Math.max(1, colCount);
        colGap = Math.max(2, Math.floor(slotW * 0.14));
        chSize = Math.max(10, Math.floor(slotW - colGap));
      }
      let rowGap = 8;
      if (maxRows * (chSize + rowGap) + 120 > maxPaperH) {
        const slotH = (maxPaperH - 120) / Math.max(1, maxRows);
        rowGap = Math.max(1, Math.floor(slotH * 0.08));
        chSize = Math.min(chSize, Math.max(10, Math.floor(slotH - rowGap)));
      }
      const innerW = Math.min(maxPaperW, colCount * (chSize + colGap) + 90);
      const innerH = Math.min(maxPaperH, maxRows * (chSize + rowGap) + 120);

      canvas.width = Math.min(3200, Math.max(520, innerW + 80));
      canvas.height = Math.min(3200, Math.max(640, innerH + 80));
      ctx.fillStyle = pal.outer;
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const px = Math.max(16, (canvas.width - innerW) / 2);
      const py = Math.max(16, (canvas.height - innerH) / 2);
      drawPaperRect(px, py, innerW, innerH);

      let colX = px + innerW - 55 - chSize;
      groups.forEach((indices) => {
        let cy = py + 58;
        indices.forEach((idx) => {
          drawInkGlyph(glyphCanvases[idx], colX, cy, chSize);
          cy += chSize + rowGap;
        });
        colX -= chSize + colGap;
      });

      if (signText || sealText) {
        const sx = colX + chSize / 2;
        let sy = py + 110;
        if (signText) {
          ctx.save();
          ctx.fillStyle = pal.ink;
          ctx.font = `500 26px "KaiTi","STKaiti",serif`;
          ctx.textAlign = "center";
          [...signText].forEach((ch) => {
            ctx.fillText(ch, sx, sy);
            sy += 32;
          });
          ctx.restore();
        }
        if (sealText) drawSeal(sx - 22, sy + 14, 44, sealText);
      }
    }

    glyphCanvases.forEach((c) => { if (c) { c.width = 0; c.height = 0; } });
    app.lastMountCanvas = canvas;
    const wrap = document.createElement("div");
    wrap.className = "mount-preview-wrap";
    wrap.appendChild(canvas);
    stage.innerHTML = "";
    stage.appendChild(wrap);
  }

  function triggerSaveMountImage() {
    if (!app.lastMountCanvas) {
      showToast("请先切到「装裱效果」等待预览生成");
      return;
    }
    const w = getActiveWork();
    const fname = `${w?.title || "墨韵装裱"}_效果图.png`;
    if (isWeChatOrMobile()) {
      openSaveImageModal(app.lastMountCanvas.toDataURL("image/png"), fname, "装裱效果图（长按保存）");
    } else {
      app.lastMountCanvas.toBlob((blob) => {
        triggerDownload(blob, fname);
        showToast("已保存高清装裱效果图 PNG");
      }, "image/png");
    }
  }

  // ==================== TAB 2: 碑帖名作 & 随便看看 ====================
  function renderMastersGallery() {
    const grid = $("mastersGalleryGrid");
    const list =
      app.masterScriptFilter === "全部"
        ? E.state.masters
        : E.state.masters.filter((m) => m.script === app.masterScriptFilter);
    $("masterTotalCount").textContent = String(list.length);
    grid.innerHTML = "";

    list.forEach((m) => {
      const card = document.createElement("div");
      card.className = "master-card";
      card.innerHTML = `
        <div class="master-card-top">
          <span class="master-name">${escapeHtml(m.name)}</span>
          <span class="script-pill s-${escapeHtml(m.script)}">${escapeHtml(m.script)}</span>
        </div>
        <div class="master-work-sub">${escapeHtml(m.work)} · ${escapeHtml(m.dynasty)}</div>
        <div class="master-desc">${escapeHtml(m.desc)}</div>
        <div class="master-stats">
          <span>${m.sourceType === "authentic" ? "历代真迹切片" : "开源五体字库"}</span>
          <span>约 ${m.charCount.toLocaleString()} 字</span>
        </div>
      `;
      card.addEventListener("click", () => openWorkModal(null, m.id));
      grid.appendChild(card);
    });
  }

  function renderMasterworksGrid() {
    const grid = $("masterworksGrid");
    const q = app.mwSearchText.trim().toLowerCase();
    const list = (E.state.masterworks || []).filter((mw) => {
      if (app.mwCatFilter !== "全部" && mw.category !== app.mwCatFilter) return false;
      if (app.masterScriptFilter !== "全部" && mw.script !== app.masterScriptFilter) return false;
      if (q) {
        const hay = `${mw.title} ${mw.author} ${mw.script} ${mw.dynasty} ${mw.desc} ${(mw.lines || []).join("")} ${mw.upper || ""} ${mw.lower || ""} ${mw.banner || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    $("mwCount").textContent = String(list.length);
    grid.innerHTML = "";
    if (!list.length) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">没有找到匹配的经典作品，试试切换筛选或搜索其他关键词。</div>`;
      return;
    }

    list.forEach((mw) => grid.appendChild(buildMasterworkCard(mw)));
  }

  function buildMasterworkCard(mw) {
    const card = document.createElement("div");
    card.className = "mw-card";
    const excerpt =
      mw.format === "couplet"
        ? `上联：${escapeHtml(mw.upper)}<br/>下联：${escapeHtml(mw.lower)}${mw.banner ? `<br/>横批：${escapeHtml(mw.banner)}` : ""}`
        : (mw.lines || []).slice(0, 3).map(escapeHtml).join("<br/>") + ((mw.lines || []).length > 3 ? " …" : "");
    card.innerHTML = `
      <div class="mw-card-head">
        <h4 class="mw-title">${escapeHtml(mw.title)}</h4>
        <span class="script-pill s-${escapeHtml(mw.script)}">${escapeHtml(mw.script)}</span>
      </div>
      <div class="mw-author-row">
        <strong>${escapeHtml(mw.author)}</strong> · <span>${escapeHtml(mw.dynasty)}</span> · <span>${escapeHtml(mw.category)}</span>
      </div>
      <div class="mw-excerpt">${excerpt}</div>
      <p class="mw-desc">${escapeHtml(mw.desc)}</p>
      <div class="mw-actions">
        <button class="btn btn-primary btn-sm" data-act="practice">直接大字临摹</button>
        <button class="btn btn-secondary btn-sm" data-act="import">导入创作 / 打印</button>
      </div>
    `;
    card.querySelector('[data-act="practice"]').addEventListener("click", () => {
      app.practiceWork = { ...mw, selections: {} };
      app.practiceIndex = 0;
      switchTab("practice");
      showToast(`已打开《${mw.title}》临摹模式`);
    });
    card.querySelector('[data-act="import"]').addEventListener("click", () => {
      const cloned = {
        id: "mw_" + Date.now().toString(36),
        title: mw.title,
        format: mw.format,
        masterId: mw.masterId,
        upper: mw.upper || "",
        lower: mw.lower || "",
        banner: mw.banner || "",
        lines: mw.lines ? [...mw.lines] : undefined,
        signature: `临${mw.author}《${mw.title.replace(/（.*?）/g, "")}》`,
        selections: {},
      };
      app.works.unshift(cloned);
      app.activeWorkId = cloned.id;
      const savedOk = persistWorks();
      if (Array.isArray(app.printSettings.selected_work_ids)) {
        app.printSettings.selected_work_ids.unshift(cloned.id);
        persistPrintSettings();
      }
      switchTab("editor");
      if (savedOk) showToast(`已导入《${mw.title}》到我的作品，可自由换字或打印 A4`);
    });
    return card;
  }

  async function openRandomMasterwork() {
    const pool = await E.ensureMasterworks().catch(() => []);
    if (!pool.length) {
      showToast("碑帖名作库暂未就绪，请稍后再试");
      return;
    }
    const pick = pool[Math.floor(Math.random() * pool.length)];
    app.practiceWork = { ...pick, selections: {} };
    app.practiceIndex = 0;
    switchTab("practice");
    showToast(`🎲 随机推荐：${pick.author} · 《${pick.title}》`);
  }

  // ==================== TAB 3: 搜字字典（按字哈希分桶按需查 27 体） ====================
  async function runGlobalSearch(rawQuery) {
    const q = (rawQuery ?? $("globalSearchInput").value).trim();
    $("globalSearchInput").value = q;
    if (!q) return;

    const token = ++app.searchToken;
    const grid = $("searchGlyphResults");
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">正在检索五体名家字库…</div>`;

    // 1. Extract CJK characters & load their hash buckets + masterworks in parallel
    const cjkChars = [...q].filter((ch) => /[\u3400-\u9FFF]/.test(ch));
    const uniqueChars = [...new Set(cjkChars)].slice(0, 20);
    app.searchChars = uniqueChars;
    app.activeSearchCharIdx = 0;

    await Promise.all([
      E.ensureMasterworks().catch(() => []),
      uniqueChars[0] ? E.ensureCharBucket(uniqueChars[0]).catch(() => {}) : Promise.resolve(),
    ]);
    if (token !== app.searchToken) return;

    // 2. Check matching classic works / masters
    const ql = q.toLowerCase();
    const matchedWorks = (E.state.masterworks || []).filter((mw) => {
      const hay = `${mw.title} ${mw.author} ${mw.script} ${mw.dynasty} ${mw.category} ${mw.desc} ${(mw.lines || []).join("")} ${mw.upper || ""} ${mw.lower || ""}`.toLowerCase();
      return hay.includes(ql);
    });

    const worksSec = $("searchWorksSection");
    const worksGrid = $("searchWorksGrid");
    if (matchedWorks.length && q.length >= 2) {
      worksSec.classList.remove("hidden");
      worksGrid.innerHTML = "";
      matchedWorks.slice(0, 6).forEach((mw) => worksGrid.appendChild(buildMasterworkCard(mw)));
    } else {
      worksSec.classList.add("hidden");
    }

    renderSearchCharSelector();
    await renderSearchGlyphComparison();
  }

  function renderSearchCharSelector() {
    const box = $("searchCharSelector");
    if (app.searchChars.length <= 1) {
      box.classList.add("hidden");
      return;
    }
    box.classList.remove("hidden");
    box.innerHTML = "";
    app.searchChars.forEach((ch, idx) => {
      const btn = document.createElement("button");
      btn.className = "schar-btn" + (idx === app.activeSearchCharIdx ? " active" : "");
      btn.textContent = ch;
      btn.addEventListener("click", () => {
        app.activeSearchCharIdx = idx;
        renderSearchCharSelector();
        renderSearchGlyphComparison();
      });
      box.appendChild(btn);
    });
  }

  async function renderSearchGlyphComparison() {
    const ch = app.searchChars[app.activeSearchCharIdx];
    const grid = $("searchGlyphResults");
    const filterRow = $("searchFilterRow");

    if (!ch) {
      filterRow.classList.add("hidden");
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">请输入至少一个汉字来对比各名家写法。</div>`;
      return;
    }

    const token = ++app.searchToken;
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">正在加载「${escapeHtml(ch)}」的 27 体名家索引…</div>`;
    await E.ensureCharBucket(ch).catch(() => {});
    if (token !== app.searchToken) return;

    filterRow.classList.remove("hidden");
    const all = E.getAllVariantsForChar(ch, "ds:0", getCustomList());
    let items = [
      ...all.primary,
      ...all.lineage,
      ...all.others,
      ...all.webfonts,
    ];
    if (app.searchScriptFilter !== "全部") {
      items = items.filter((it) => it.script === app.searchScriptFilter);
    }

    const homographTip = E.getHomographTip(ch);
    $("searchResultHeading").textContent = `「${ch}」字 · 共找到 ${items.length} 个五体名家字形`;
    grid.innerHTML = "";

    if (homographTip) {
      const tipDiv = document.createElement("div");
      tipDiv.className = "homograph-banner";
      tipDiv.style.gridColumn = "1 / -1";
      tipDiv.style.borderRadius = "8px";
      tipDiv.textContent = `⚠️ 一简对多繁提醒：${homographTip}`;
      grid.appendChild(tipDiv);
    }

    if (!items.length) {
      grid.innerHTML += `<div class="empty-state" style="grid-column:1/-1;">该书体分类下暂未找到「${escapeHtml(ch)}」字，试试切换到「全部」。</div>`;
      return;
    }

    items.forEach((it) => {
      const card = document.createElement("div");
      card.className = "compare-card";
      card.innerHTML = `
        <div class="compare-card-img grid-overlay grid-mi">
          <img alt="${escapeHtml(ch)}" />
        </div>
        <div class="compare-card-label">${escapeHtml(it.label)}</div>
        <span class="script-pill s-${escapeHtml(it.script)}">${escapeHtml(it.script || "真迹")}</span>
      `;
      bindAsyncGlyphImg(card.querySelector("img"), it.id, 220);
      card.addEventListener("click", () => openZoomGlyph(it.id, ch, `${it.label}（${it.script}）`));
      grid.appendChild(card);
    });
  }

  async function openZoomGlyph(gid, ch, metaLabel) {
    $("zoomGlyphTitle").textContent = `「${ch}」字高清临摹`;
    $("zoomGlyphMeta").textContent = metaLabel;
    $("zoomGlyphImg").removeAttribute("src");
    $("zoomGlyphModal").classList.remove("hidden");
    const { url } = await E.renderGlyphDataUrl(gid, 720, currentInkWeight(), app.customMap, showToast);
    app.zoomGlyphDataUrl = url;
    app.zoomGlyphName = `${ch}_${metaLabel.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, "_")}.png`;
    $("zoomGlyphImg").src = url;
  }

  // ==================== TAB 4: 专注临摹 & 拍照叠字对临 ====================
  function syncPracticeWorkSelect() {
    const sel = $("practiceWorkSelect");
    sel.innerHTML = "";
    const cur = app.practiceWork;
    const existsInUser = cur && app.works.some((w) => w.id === cur.id);
    if (cur && !existsInUser) {
      const opt = document.createElement("option");
      opt.value = cur.id;
      opt.textContent = `【临帖】${cur.title}`;
      opt.selected = true;
      sel.appendChild(opt);
    }
    app.works.forEach((w) => {
      const opt = document.createElement("option");
      opt.value = w.id;
      opt.textContent = w.title;
      if (cur && w.id === cur.id) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  function applyOverlayTransform() {
    const ovImg = document.querySelector(".overlay-user-img");
    if (!ovImg) return;
    const c = app.overlayCfg;
    ovImg.style.opacity = String(c.opacity / 100);
    ovImg.style.transform = `translate(${c.x}px, ${c.y}px) scale(${c.scale / 100}) rotate(${c.rot}deg)`;
  }

  async function renderPracticeView() {
    syncPracticeWorkSelect();
    const w = app.practiceWork || getActiveWork();
    const stage = $("practiceStage");
    const pillsEl = $("practicePills");
    const navRow = $("practiceNavRow");
    $("overlayBar").classList.toggle("hidden", !app.overlayImgUrl || app.practiceMode !== "single");

    if (!w) {
      stage.innerHTML = `<div class="empty-state">请先去「创作集字」新建作品，或在「碑帖名作」里任选一篇临摹。</div>`;
      pillsEl.innerHTML = "";
      return;
    }

    await E.ensureWorkShards(w).catch(() => {});

    const slots = E.extractWorkSlots(w, getCustomList());
    if (!slots.length) {
      stage.innerHTML = `<div class="empty-state">当前作品暂无文字。</div>`;
      return;
    }

    if (app.practiceIndex >= slots.length) app.practiceIndex = slots.length - 1;
    if (app.practiceIndex < 0) app.practiceIndex = 0;

    const cur = slots[app.practiceIndex];
    const desc = E.describeGlyph(cur.gid);
    const gridCls = `grid-overlay grid-${app.practiceGrid}`;

    navRow.classList.toggle("hidden", app.practiceMode === "strip");
    $("practicePosInfo").textContent = `${cur.partName}${cur.partPos}「${cur.char}」 (${app.practiceIndex + 1}/${slots.length})`;
    $("btnPracticePrev").disabled = app.practiceIndex <= 0;
    $("btnPracticeNext").disabled = app.practiceIndex >= slots.length - 1;

    stage.innerHTML = "";

    if (app.practiceMode === "single") {
      const wrap = document.createElement("div");
      wrap.className = "practice-single-wrap";
      wrap.innerHTML = `
        <div class="practice-card-box practice-giant-box ${gridCls}" id="practiceGiantBox" title="点击换字形，左右滑动切字">
          <img id="practiceGiantImg" alt="${escapeHtml(cur.char)}" />
          ${app.overlayImgUrl ? `<img class="overlay-user-img" src="${app.overlayImgUrl}" alt="你的临作叠影" />` : ""}
        </div>
        <div class="practice-single-hint">
          <span class="source-pill ${desc.cls}">${escapeHtml(desc.fullLabel)}</span>
          <span>点字换写法 · 左右滑切字 · 点「📷 叠字」拍临作纠偏</span>
        </div>
      `;
      stage.appendChild(wrap);
      bindAsyncGlyphImg($("practiceGiantImg"), cur.gid, 720, null, true);
      applyOverlayTransform();

      $("practiceGiantBox").addEventListener("click", () => {
        openPicker(cur.slotKey, cur.char, `${cur.partName}${cur.partPos}`, w);
      });

      // Preload neighbor glyphs gently
      [-1, 1, 2].forEach((offset) => {
        const nb = slots[app.practiceIndex + offset];
        if (nb) E.renderGlyphDataUrl(nb.gid, 720, currentInkWeight(), app.customMap).catch(() => {});
      });
    } else if (app.practiceMode === "triple") {
      let start = Math.max(0, app.practiceIndex - 1);
      if (start + 3 > slots.length) start = Math.max(0, slots.length - 3);
      const slice = slots.slice(start, start + 3);
      const wrap = document.createElement("div");
      wrap.className = "practice-triple-wrap";
      slice.forEach((s, i) => {
        const absIdx = start + i;
        const d = E.describeGlyph(s.gid);
        const item = document.createElement("div");
        item.className = "practice-triple-item" + (absIdx === app.practiceIndex ? " is-current" : "");
        item.innerHTML = `
          <div class="practice-card-box practice-triple-box ${gridCls}">
            <img alt="${escapeHtml(s.char)}" />
          </div>
          <div class="practice-triple-meta">
            <span>${s.partName}${s.partPos} · ${escapeHtml(s.char)}</span>
            <span class="source-pill ${d.cls}">${escapeHtml(d.label)}</span>
          </div>
        `;
        bindAsyncGlyphImg(item.querySelector("img"), s.gid, 420, null, true);
        item.addEventListener("click", () => {
          if (absIdx === app.practiceIndex) {
            openPicker(s.slotKey, s.char, `${s.partName}${s.partPos}`, w);
          } else {
            app.practiceIndex = absIdx;
            renderPracticeView();
          }
        });
        wrap.appendChild(item);
      });
      stage.appendChild(wrap);
    } else {
      const wrap = document.createElement("div");
      wrap.className = "practice-strip-wrap";
      const grid = document.createElement("div");
      grid.className = "practice-strip-grid";
      slots.forEach((s, idx) => {
        const cell = document.createElement("div");
        cell.className = `practice-card-box practice-strip-cell ${gridCls}`;
        cell.title = `${s.partName}${s.partPos}「${s.char}」· 点击换字形`;
        cell.innerHTML = `<img alt="${escapeHtml(s.char)}" />`;
        bindAsyncGlyphImg(cell.querySelector("img"), s.gid, 320);
        cell.addEventListener("click", () => {
          app.practiceIndex = idx;
          openPicker(s.slotKey, s.char, `${s.partName}${s.partPos}`, w);
        });
        grid.appendChild(cell);
      });
      wrap.appendChild(grid);
      stage.appendChild(wrap);
    }

    pillsEl.innerHTML = "";
    let prevPart = null;
    slots.forEach((s, idx) => {
      if (prevPart && prevPart !== s.part) {
        const sep = document.createElement("span");
        sep.className = "p-pill-sep";
        pillsEl.appendChild(sep);
      }
      prevPart = s.part;
      const btn = document.createElement("button");
      btn.className = "p-pill" + (idx === app.practiceIndex ? " active" : "");
      btn.textContent = s.char;
      btn.addEventListener("click", () => {
        app.practiceIndex = idx;
        if (app.practiceMode === "strip") {
          openPicker(s.slotKey, s.char, `${s.partName}${s.partPos}`, w);
        } else {
          renderPracticeView();
        }
      });
      pillsEl.appendChild(btn);
    });
    const activePill = pillsEl.querySelector(".p-pill.active");
    if (activePill) activePill.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  }

  function stepPractice(delta) {
    const w = app.practiceWork || getActiveWork();
    if (!w) return;
    const total = E.extractWorkSlots(w, getCustomList()).length;
    const next = app.practiceIndex + delta;
    if (next >= 0 && next < total) {
      app.practiceIndex = next;
      renderPracticeView();
    }
  }

  async function toggleWakeLock() {
    const btn = $("btnWakeLock");
    if (app.wakeLock) {
      await app.wakeLock.release();
      app.wakeLock = null;
      btn.textContent = "☀ 常亮";
      btn.classList.remove("btn-primary");
      btn.classList.add("btn-secondary");
      showToast("已关闭防息屏");
      return;
    }
    if (!("wakeLock" in navigator)) {
      showToast("当前浏览器暂不支持自动防息屏，可在平板设置中调长锁屏时间");
      return;
    }
    try {
      app.wakeLock = await navigator.wakeLock.request("screen");
      btn.textContent = "☀ 常亮中";
      btn.classList.remove("btn-secondary");
      btn.classList.add("btn-primary");
      showToast("已开启屏幕常亮，安心挥毫吧！");
      app.wakeLock.addEventListener("release", () => {
        app.wakeLock = null;
        btn.textContent = "☀ 常亮";
        btn.classList.remove("btn-primary");
        btn.classList.add("btn-secondary");
      });
    } catch (_) {
      showToast("屏幕常亮需在 HTTPS 网址下启用");
    }
  }

  // ==================== TAB 5: A4 打印 & 300 DPI PDF (with printPreviewToken race guard) ====================
  function syncPrintControls() {
    const ps = app.printSettings;
    $("cellMmSlider").value = String(ps.cell_mm);
    $("cellMmValue").textContent = `${(ps.cell_mm / 10).toFixed(1)} cm`;
    $("marginMmInput").value = String(ps.margin_mm);
    $("gapMmInput").value = String(ps.gap_mm);
    $("gridStyleSelect").value = ps.grid_style;
    $("orientationSelect").value = ps.orientation;
    $("printWeightSelect").value = ps.ink_weight;
    $("printInkModeSelect").value = ps.ink_mode || "black";
    $("showLabelsCheck").checked = Boolean(ps.show_labels);

    document.querySelectorAll('input[name="pack_mode"]').forEach((r) => {
      r.checked = r.value === ps.pack_mode;
    });
    document.querySelectorAll("#sizePresets .preset-btn").forEach((b) => {
      b.classList.toggle("active", Math.abs(Number(b.dataset.mm) - Number(ps.cell_mm)) < 0.5);
    });

    const checklist = $("printWorkChecklist");
    const selSet = new Set(ps.selected_work_ids || app.works.map((w) => w.id));
    checklist.innerHTML = "";
    app.works.forEach((w) => {
      const lbl = document.createElement("label");
      lbl.className = "check-row";
      lbl.innerHTML = `
        <input type="checkbox" value="${escapeHtml(w.id)}" ${selSet.has(w.id) ? "checked" : ""} />
        <span>${escapeHtml(w.title)}</span>
      `;
      lbl.querySelector("input").addEventListener("change", () => {
        app.printSettings.selected_work_ids = [...checklist.querySelectorAll("input:checked")].map((x) => x.value);
        persistPrintSettings();
        schedulePrintRefresh();
      });
      checklist.appendChild(lbl);
    });
  }

  function schedulePrintRefresh() {
    persistPrintSettings();
    clearTimeout(app.printTimer);
    app.printTimer = setTimeout(() => refreshPrintPlan(), 130);
  }

  async function refreshPrintPlan() {
    const selSet = new Set(app.printSettings.selected_work_ids || app.works.map((w) => w.id));
    const selectedWorks = app.works.filter((w) => selSet.has(w.id));
    await Promise.all(selectedWorks.map((w) => E.ensureWorkShards(w).catch(() => {})));

    const plan = E.computePrintPlan(app.works, app.printSettings, getCustomList());
    app.printPlan = plan;
    if (app.currentPage >= plan.total_pages) app.currentPage = Math.max(0, plan.total_pages - 1);

    const orientTxt = plan.settings.orientation === "landscape" ? "横向A4" : "竖向A4";
    $("sumGrid").textContent = `${orientTxt} · ${plan.cols}×${plan.rows} (${plan.per_page}字/页)`;
    $("sumPages").textContent = `${plan.total_pages} 张`;
    $("sumChars").textContent =
      plan.total_placed_chars < plan.total_raw_chars
        ? `${plan.total_placed_chars} 字（省${plan.total_raw_chars - plan.total_placed_chars}字）`
        : `${plan.total_placed_chars} 字`;
    $("sumUtil").textContent = `${plan.avg_util_pct}%（满页${plan.full_page_util_pct}%）`;

    const thumbs = $("pageThumbs");
    thumbs.innerHTML = "";
    for (let i = 0; i < plan.total_pages; i++) {
      const btn = document.createElement("button");
      btn.className = "page-pill" + (i === app.currentPage ? " active" : "");
      btn.textContent = `第 ${i + 1} 页`;
      btn.addEventListener("click", () => {
        app.currentPage = i;
        refreshPrintPlan();
      });
      thumbs.appendChild(btn);
    }

    await renderCurrentPrintPreview();
  }

  async function renderCurrentPrintPreview() {
    const token = ++app.printPreviewToken;
    const plan = app.printPlan;
    const canvas = $("a4PreviewCanvas");
    const loading = $("a4Loading");

    if (!plan || plan.total_pages === 0) {
      $("pageIndicator").textContent = "第 0 / 0 页";
      $("pageSubtitle").textContent = "请在左侧勾选至少一篇作品";
      canvas.width = 400;
      canvas.height = 120;
      loading.classList.add("hidden");
      return;
    }

    $("pageIndicator").textContent = `第 ${app.currentPage + 1} / ${plan.total_pages} 页`;
    $("pageSubtitle").textContent = plan.pages[app.currentPage]?.subtitle || "";
    $("btnPrevPage").disabled = app.currentPage <= 0;
    $("btnNextPage").disabled = app.currentPage >= plan.total_pages - 1;

    loading.classList.remove("hidden");
    try {
      const rendered = await E.renderA4PageCanvas(plan, app.currentPage, 110, app.customMap);
      if (token !== app.printPreviewToken) {
        rendered.width = 0;
        rendered.height = 0;
        return;
      }
      canvas.width = rendered.width;
      canvas.height = rendered.height;
      canvas.getContext("2d").drawImage(rendered, 0, 0);
      rendered.width = 0;
      rendered.height = 0;
    } finally {
      if (token === app.printPreviewToken) loading.classList.add("hidden");
    }
  }

  function openSaveImageModal(dataUrl, filename, title = "高清图片预览") {
    app._saveImgUrl = dataUrl;
    app._saveImgName = filename;
    $("saveImageTitle").textContent = title;
    $("saveImagePreview").src = dataUrl;
    $("saveImageModal").classList.remove("hidden");
  }

  async function handleExportPdf() {
    const plan = app.printPlan;
    if (!plan || plan.total_pages === 0) {
      showToast("请先勾选要打印的作品");
      return;
    }
    if (isWeChatOrMobile() && plan.total_pages > 20) {
      const ok = confirm(`当前共 ${plan.total_pages} 页 300 DPI 高清 A4，手机内存紧张时耗时较长（建议每次勾选 ≤20 页分批导出）。确定继续导出吗？`);
      if (!ok) return;
    }
    if (/MicroMessenger/i.test(navigator.userAgent || "")) {
      showToast("微信内置浏览器可能限制直接下 PDF，建议点右上角 ··· 选择「在浏览器打开」");
    }
    const btn = $("btnExportPdf");
    const cancelBtn = $("btnCancelPdf");
    const orig = btn.textContent;
    app.pdfCancelRequested = false;
    btn.disabled = true;
    cancelBtn.classList.remove("hidden");
    try {
      const blob = await E.exportA4PdfBlob(
        plan,
        app.customMap,
        (cur, tot) => {
          btn.textContent = `正在渲染第 ${cur} / ${tot} 页 (300 DPI)…`;
        },
        () => app.pdfCancelRequested
      );
      const cm = (plan.settings.cell_mm / 10).toFixed(1);
      triggerDownload(blob, `墨韵集字_A4字帖_${cm}cm_${plan.total_pages}页.pdf`);
      showToast(`已生成 ${plan.total_pages} 页 300 DPI 高清 A4 PDF！`);
    } catch (e) {
      if (e.message === "CANCELLED") showToast("已取消 PDF 导出");
      else showToast("PDF 生成失败：" + e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
      cancelBtn.classList.add("hidden");
      app.pdfCancelRequested = false;
    }
  }

  async function handleDownloadCurrentPng() {
    const plan = app.printPlan;
    if (!plan || plan.total_pages === 0) return;
    const btn = $("btnDownloadCurrentPng");
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = "正在渲染 300 DPI 高清图…";
    try {
      const c = await E.renderA4PageCanvas(plan, app.currentPage, 300, app.customMap);
      const fname = `墨韵集字_A4_第${app.currentPage + 1}页.png`;
      if (isWeChatOrMobile()) {
        openSaveImageModal(c.toDataURL("image/png"), fname, `A4 第 ${app.currentPage + 1} 页高清图`);
      } else {
        const blob = await new Promise((res) => c.toBlob(res, "image/png"));
        triggerDownload(blob, fname);
        showToast("已下载当前页 300 DPI 高清 PNG");
      }
      c.width = 0;
      c.height = 0;
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  }

  function triggerDownload(blob, filename) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  // ==================== TAB 6: 社团心愿单（静态快照优先 + 主动刷新限流保护） ====================
  async function openWishlistTab() {
    await E.ensureRoadmap().catch(() => []);
    const cachedLive = S.loadCachedLiveIssues();
    if (cachedLive) {
      app.githubIssues = cachedLive;
      app.issuesSource = "live";
    } else {
      const snap = await E.loadIssuesSnapshot(false);
      app.githubIssues = Array.isArray(snap.issues) ? snap.issues : [];
      app.issuesSnapshotUpdatedAt = snap.updatedAt || null;
      app.issuesSource = "snapshot";
    }
    renderWishlistView();
  }

  async function fetchLiveGithubIssues() {
    if (app.issuesInFlight) return app.issuesInFlight;
    const url = `https://api.github.com/repos/${S.GITHUB_OWNER}/${S.GITHUB_REPO}/issues?state=all&per_page=40`;
    app.issuesInFlight = (async () => {
      // Always refresh the zero-rate-limit static snapshot first!
      const snap = await E.loadIssuesSnapshot(true);
      if (Array.isArray(snap.issues)) {
        app.githubIssues = snap.issues;
        app.issuesSnapshotUpdatedAt = snap.updatedAt || null;
        app.issuesSource = "snapshot";
      }
      try {
        const resp = await fetch(url, { headers: { Accept: "application/vnd.github+json" } });
        if (resp.status === 403 || resp.status === 429) {
          showToast("已刷新最新心愿快照（当前网络出口受 GitHub 匿名限流，新心愿约 20 秒后自动同步到快照）", 4500);
          return false;
        }
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const arr = await resp.json();
        if (Array.isArray(arr)) {
          app.githubIssues = arr.filter((x) => !x.pull_request);
          app.issuesSource = "live";
          S.saveCachedLiveIssues(app.githubIssues);
          return true;
        }
        return false;
      } catch (_) {
        showToast("已刷新静态心愿快照（实时接口暂不可达，不影响正常浏览）", 3800);
        return false;
      } finally {
        app.issuesInFlight = null;
      }
    })();
    return app.issuesInFlight;
  }

  function renderWishlistView() {
    const voted = S.loadVotedIds();
    const statusLabels = { collecting: "待收集", in_progress: "制作中", done: "已上线" };

    const metaEl = $("wishSnapshotMeta");
    if (metaEl) {
      if (app.issuesSource === "live") {
        metaEl.textContent = "数据来源：GitHub 实时心愿墙（本地 15 分钟缓存保护）";
      } else if (app.issuesSnapshotUpdatedAt) {
        metaEl.textContent = `数据来源：离线静态快照（更新于 ${new Date(app.issuesSnapshotUpdatedAt).toLocaleString()}，百人共用校园网零限流）`;
      } else {
        metaEl.textContent = "数据来源：社团路线图与离线快照（点击右上角可手动拉取实时心愿）";
      }
    }

    const ghMapped = app.githubIssues.map((iss) => {
      const labelNames = (iss.labels || []).map((l) => (typeof l === "string" ? l : l.name));
      let status = iss.state === "closed" ? "done" : "collecting";
      if (labelNames.some((n) => /progress|制作中|doing/i.test(n))) status = "in_progress";
      return {
        id: `gh_${iss.number}`,
        isGithub: true,
        url: iss.html_url,
        category: labelNames[0] || "社团心愿",
        title: iss.title,
        desc: (iss.body || "").slice(0, 260),
        author: iss.user?.login || iss.author || "社友",
        status,
        votes: (iss.reactions?.["+1"] ?? iss.votes ?? 0) + 1,
      };
    });

    const combined = [...ghMapped, ...(E.state.roadmap || [])].filter(
      (x) => app.wishFilter === "all" || x.status === app.wishFilter
    );

    $("wishTotalCount").textContent = String(combined.length);
    const list = $("wishFeedList");
    list.innerHTML = "";

    if (!combined.length) {
      const emptyMsg =
        app.wishFilter === "all"
          ? "暂无公开心愿，快来左侧许下社团的第一条心愿吧 ✨"
          : "当前状态分类下暂无心愿。";
      list.innerHTML = `<div class="wish-card"><div class="empty-state" style="width:100%; padding:24px 8px;">${emptyMsg}</div></div>`;
    }

    combined.forEach((item) => {
      const isVoted = voted.has(item.id);
      const count = item.votes + (isVoted && !item.isGithub ? 1 : 0);
      const card = document.createElement("div");
      card.className = "wish-card";
      card.innerHTML = `
        <button class="vote-btn ${isVoted ? "voted" : ""}" title="${item.isGithub ? "去 GitHub 点赞支持" : "本机点赞支持"}">
          <span>👍</span>
          <span>${count}</span>
        </button>
        <div class="wish-content">
          <div class="wish-meta-row">
            <span class="status-badge ${item.status}">${statusLabels[item.status] || "待收集"}</span>
            <span class="mini-tag">${escapeHtml(item.category)}</span>
            ${item.isGithub ? `<span class="mini-tag">GitHub #${escapeHtml(item.id.slice(3))} · ${escapeHtml(item.author)}</span>` : `<span class="mini-tag">社团路线图</span>`}
          </div>
          <h4 class="wish-title">${escapeHtml(item.title)}</h4>
          <p class="wish-desc">${escapeHtml(item.desc)}</p>
        </div>
      `;
      card.querySelector(".vote-btn").addEventListener("click", () => {
        if (item.isGithub && item.url) {
          window.open(item.url, "_blank", "noopener");
        } else {
          S.toggleVote(item.id);
          renderWishlistView();
        }
      });
      list.appendChild(card);
    });

    const locals = S.loadLocalWishes();
    const localBlock = $("localWishesBlock");
    const localList = $("localWishesList");
    if (!locals.length) {
      localBlock.classList.add("hidden");
    } else {
      localBlock.classList.remove("hidden");
      localList.innerHTML = "";
      locals.forEach((lw, idx) => {
        const card = document.createElement("div");
        card.className = "wish-card";
        card.innerHTML = `
          <div class="wish-content">
            <div class="wish-meta-row">
              <span class="mini-tag">${escapeHtml(lw.category)}</span>
              <span class="mini-tag">本地记录 · ${new Date(lw.createdAt).toLocaleDateString()}</span>
            </div>
            <h4 class="wish-title">${escapeHtml(lw.title)}</h4>
            ${lw.desc ? `<p class="wish-desc">${escapeHtml(lw.desc)}</p>` : ""}
          </div>
          <button class="btn btn-ghost btn-sm danger-text">删除</button>
        `;
        card.querySelector("button").addEventListener("click", () => {
          locals.splice(idx, 1);
          persistLocalWishes(locals);
          renderWishlistView();
        });
        localList.appendChild(card);
      });
    }
  }

  // ==================== 心愿单领福彩蛋（全局原子计数 + 本机去重防刷） ====================
  const EGG_STORAGE_KEY = "moyun_egg_fu_v1";
  const EGG_COUNTER_URL = "https://abacus.jasoncameron.dev/hit/prince-7777-moyun-calligraphy/wish-fu-egg-v1";

  function makeEggVoucherCode(rank, ts) {
    let h = 2166136261;
    const s = `moyun-fu-${rank}-${ts}`;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const hex = (h >>> 0).toString(16).toUpperCase().padStart(8, "0").slice(0, 4);
    return `FU-${String(rank).padStart(3, "0")}-${hex}`;
  }

  async function renderEggFuGlyph() {
    const img = $("eggFuImg");
    if (!img || img.dataset.loaded === "1") return;
    try {
      await E.ensureMasterShard(0).catch(() => {});
      const gid = E.pickDefaultGlyph("福", "ds:0", 0, []);
      const { url } = await E.renderGlyphDataUrl(gid, 360, "bold", {});
      img.src = url;
      img.dataset.loaded = "1";
    } catch (_) {}
  }

  async function triggerWishEasterEgg() {
    $("easterEggModal").classList.remove("hidden");
    renderEggFuGlyph();

    // Check if this browser already claimed a rank (prevents inflating count on repeat clicks)
    let saved = null;
    try {
      const raw = localStorage.getItem(EGG_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Number.isInteger(parsed.rank) && parsed.rank > 0) saved = parsed;
      }
    } catch (_) {}

    if (saved) {
      $("eggRankText").innerHTML = `你是第 <span class="egg-rank-num">${saved.rank}</span> 个发现这个彩蛋的人！`;
      $("eggMetaInfo").textContent = `领福编号：${saved.code} · 发现于 ${new Date(saved.ts).toLocaleString()}`;
      return;
    }

    $("eggRankText").textContent = "正在查询全网有缘人序号…";
    $("eggMetaInfo").textContent = "墨韵集字 · 书法社团特别福利";

    if (!app.eggInFlight) {
      app.eggInFlight = (async () => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 7000);
        try {
          const resp = await fetch(EGG_COUNTER_URL, { cache: "no-store", signal: ctrl.signal });
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const data = await resp.json();
          const rank = Number(data?.value);
          if (!Number.isInteger(rank) || rank <= 0) throw new Error("invalid rank");
          const ts = Date.now();
          const code = makeEggVoucherCode(rank, ts);
          const rec = { rank, ts, code };
          try { localStorage.setItem(EGG_STORAGE_KEY, JSON.stringify(rec)); } catch (_) {}
          return rec;
        } finally {
          clearTimeout(timer);
          app.eggInFlight = null;
        }
      })();
    }

    try {
      const rec = await app.eggInFlight;
      $("eggRankText").innerHTML = `你是第 <span class="egg-rank-num">${rec.rank}</span> 个发现这个彩蛋的人！`;
      $("eggMetaInfo").textContent = `领福编号：${rec.code} · 发现于 ${new Date(rec.ts).toLocaleString()}`;
    } catch (_) {
      $("eggRankText").innerHTML = `恭喜发现隐藏彩蛋！（计数服务暂时离线）`;
      $("eggMetaInfo").textContent = `请联网后再次选择此项锁定你的全网第 N 位专属序号 · ${new Date().toLocaleString()}`;
    }
  }

  // ==================== MODAL: 新建 / 编辑作品（支持批量多副对联） ====================
  function openWorkModal(work = null, preselectMasterId = null) {
    app.editingWorkId = work ? work.id : null;
    app.modalFormat = work ? (work.format || "couplet") : "couplet";
    app.modalSelectedMasterId = preselectMasterId || (work ? work.masterId : "ds:0");
    app.modalScriptFilter = "全部";

    $("workModalTitle").textContent = work ? "编辑作品内容与书体" : "新建集字作品";
    $("wInputTitle").value = work ? work.title || "" : "";
    $("wInputUpper").value = work ? work.upper || "" : "";
    $("wInputLower").value = work ? work.lower || "" : "";
    $("wInputBanner").value = work ? work.banner || "" : "";
    $("wInputBatch").value = "";
    $("wInputText").value = work ? (work.lines ? work.lines.join("\n") : work.text || "") : "";

    // Hide batch option when editing a single existing work
    const batchBtn = document.querySelector('#formatSelector .format-pill[data-fmt="batch"]');
    if (batchBtn) batchBtn.classList.toggle("hidden", Boolean(work));

    syncWorkModalFormatUI();
    document.querySelectorAll("#modalScriptFilter .chip").forEach((c) => c.classList.toggle("active", c.dataset.script === "全部"));
    renderModalMasterGrid();
    $("workModal").classList.remove("hidden");
  }

  function syncWorkModalFormatUI() {
    document.querySelectorAll("#formatSelector .format-pill").forEach((b) => {
      b.classList.toggle("active", b.dataset.fmt === app.modalFormat);
    });
    $("singleTitleField").classList.toggle("hidden", app.modalFormat === "batch");
    $("coupletFieldsGroup").classList.toggle("hidden", app.modalFormat !== "couplet");
    $("batchFieldsGroup").classList.toggle("hidden", app.modalFormat !== "batch");
    $("poemFieldsGroup").classList.toggle("hidden", app.modalFormat !== "poem");
  }

  function renderModalMasterGrid() {
    const grid = $("modalMasterGrid");
    const list =
      app.modalScriptFilter === "全部"
        ? E.state.masters
        : E.state.masters.filter((m) => m.script === app.modalScriptFilter);
    grid.innerHTML = "";
    list.forEach((m) => {
      const card = document.createElement("div");
      card.className = "mp-card" + (m.id === app.modalSelectedMasterId ? " active" : "");
      card.innerHTML = `
        <div class="mp-name">
          <span>${escapeHtml(m.name)}</span>
          <span class="script-pill s-${escapeHtml(m.script)}">${escapeHtml(m.script)}</span>
        </div>
        <div class="mp-sub">${escapeHtml(m.work)}</div>
      `;
      card.addEventListener("click", () => {
        app.modalSelectedMasterId = m.id;
        renderModalMasterGrid();
      });
      grid.appendChild(card);
    });
    const cur = E.getMasterById(app.modalSelectedMasterId);
    $("modalSelectedMasterSummary").textContent = `已选：${cur.label}（${cur.script}）`;
  }

  function saveWorkModal() {
    const fmt = app.modalFormat;
    const masterId = app.modalSelectedMasterId;
    const m = E.getMasterById(masterId);

    if (fmt === "batch" && !app.editingWorkId) {
      const rawBatch = $("wInputBatch").value.trim();
      const created = S.parseBatchCouplets(rawBatch, masterId, m.name);
      if (!created.length) {
        showToast("未能识别出对联，请每副之间空一行或加上「上联/下联/横批」");
        return;
      }
      app.works = [...created, ...app.works];
      app.activeWorkId = created[0].id;
      app.practiceWork = created[0];
      app.practiceIndex = 0;
      if (Array.isArray(app.printSettings.selected_work_ids)) {
        app.printSettings.selected_work_ids = [
          ...created.map((c) => c.id),
          ...app.printSettings.selected_work_ids,
        ];
        persistPrintSettings();
      }
      const savedOk = persistWorks();
      closeModal("workModal");
      switchTab("editor");
      if (savedOk) showToast(`已一次性批量生成 ${created.length} 副「${m.name}」对联！`);
      return;
    }

    const upper = $("wInputUpper").value.trim();
    const lower = $("wInputLower").value.trim();
    const banner = $("wInputBanner").value.trim();
    const rawText = $("wInputText").value.trim();
    const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

    if (fmt === "couplet" && !upper && !lower && !banner) {
      showToast("请至少输入上联、下联或横批");
      return;
    }
    if (fmt === "poem" && !lines.length) {
      showToast("请输入要集字的正文内容");
      return;
    }

    let title = $("wInputTitle").value.trim();
    if (!title) {
      const snippet = fmt === "couplet" ? (upper || lower || banner).slice(0, 6) : lines[0].slice(0, 6);
      title = `${m.name} · ${snippet}`;
    }

    if (app.editingWorkId) {
      const w = app.works.find((x) => x.id === app.editingWorkId);
      if (w) {
        const changed =
          w.format !== fmt ||
          w.masterId !== masterId ||
          w.upper !== upper ||
          w.lower !== lower ||
          w.banner !== banner ||
          (w.lines || []).join("\n") !== lines.join("\n");
        S.markWorkUserOwned(w);
        w.title = title;
        w.format = fmt;
        w.masterId = masterId;
        w.upper = upper;
        w.lower = lower;
        w.banner = banner;
        w.lines = lines;
        if (changed) w.selections = {};
      }
    } else {
      const nw = {
        id: "w_" + Date.now().toString(36),
        isBuiltin: false,
        title,
        format: fmt,
        masterId,
        upper,
        lower,
        banner,
        lines,
        signature: "",
        selections: {},
      };
      app.works.unshift(nw);
      app.activeWorkId = nw.id;
      app.practiceWork = nw;
      app.practiceIndex = 0;
      if (Array.isArray(app.printSettings.selected_work_ids)) {
        app.printSettings.selected_work_ids.unshift(nw.id);
        persistPrintSettings();
      }
    }

    const savedOk = persistWorks();
    closeModal("workModal");
    switchTab("editor");
    if (savedOk) showToast("已生成集字作品！");
  }

  // ==================== MODAL: 单字字形切换（按需加载分桶 + 一简对多繁提醒） ====================
  async function openPicker(slotKey, ch, posLabel, targetWork) {
    const token = ++app.pickerToken;
    app.pickerWork = targetWork || getActiveWork();
    app.pickerSlotKey = slotKey;
    app.pickerChar = ch;

    $("pickerCharLabel").textContent = ch;
    $("applyAllCharName").textContent = ch;
    $("pickerPosLabel").textContent = posLabel;
    $("applyAllSameChar").checked = false;

    const tip = E.getHomographTip(ch);
    const hb = $("homographBanner");
    if (tip) {
      hb.textContent = `⚠️ 一简对多繁提醒：${tip}`;
      hb.classList.remove("hidden");
    } else {
      hb.classList.add("hidden");
    }

    $("pickerGrid").innerHTML = `<div class="empty-state">正在加载「${escapeHtml(ch)}」的历代真迹变体…</div>`;
    $("pickerModal").classList.remove("hidden");

    await E.ensureCharBucket(ch).catch(() => {});
    if (token !== app.pickerToken) return;

    const v = E.getAllVariantsForChar(ch, app.pickerWork?.masterId || "ds:0", getCustomList());
    app.pickerVariants = v;
    $("cntPrimary").textContent = String(v.primary.length);
    $("cntLineage").textContent = String(v.lineage.length);
    $("cntOthers").textContent = String(v.others.length);
    $("cntWebfonts").textContent = String(v.webfonts.length);
    $("cntCustom").textContent = String(v.custom.length + v.system.length);

    app.pickerTab = v.primary.length ? "primary" : v.lineage.length ? "lineage" : v.others.length ? "others" : "webfonts";
    renderPickerTabs();
    renderPickerGrid();
  }

  function renderPickerTabs() {
    document.querySelectorAll("#pickerTabs .ptab").forEach((b) => {
      b.classList.toggle("active", b.dataset.group === app.pickerTab);
    });
    $("pickerUploadBox").classList.toggle("hidden", app.pickerTab !== "custom");
  }

  function renderPickerGrid() {
    const grid = $("pickerGrid");
    const v = app.pickerVariants;
    if (!v) return;
    let items = [];
    if (app.pickerTab === "primary") items = v.primary;
    else if (app.pickerTab === "lineage") items = v.lineage;
    else if (app.pickerTab === "others") items = v.others;
    else if (app.pickerTab === "webfonts") items = v.webfonts;
    else items = [...v.custom, ...v.system];

    grid.innerHTML = "";
    if (!items.length) {
      grid.innerHTML = `<div class="empty-state">该分类下暂未收录「${escapeHtml(app.pickerChar)}」字，可切换到「相近书脉」「五体开源字库」或「传图 / 系统补齐」。</div>`;
      return;
    }

    const currentGid = app.pickerWork?.selections?.[app.pickerSlotKey];
    items.forEach((it, i) => {
      const card = document.createElement("div");
      card.className = "variant-card" + (it.id === currentGid ? " selected" : "");
      card.innerHTML = `
        <img alt="${escapeHtml(it.label)}" />
        <div class="variant-label">${escapeHtml(it.label)}${items.length > 1 && app.pickerTab === "primary" ? ` #${i + 1}` : ""}</div>
      `;
      bindAsyncGlyphImg(card.querySelector("img"), it.id, 190, null, i < 16, null, true);
      card.addEventListener("click", () => applyGlyphSelection(it.id));
      grid.appendChild(card);
    });
  }

  function applyGlyphSelection(gid) {
    const w = app.pickerWork;
    if (!w) return;
    w.selections = w.selections || {};
    const applyAll = $("applyAllSameChar").checked;
    if (applyAll) {
      const slots = E.extractWorkSlots(w, getCustomList());
      slots.forEach((s) => {
        if (s.char === app.pickerChar) w.selections[s.slotKey] = gid;
      });
    } else {
      w.selections[app.pickerSlotKey] = gid;
    }

    const canvasScrollEl = document.querySelector(".canvas-scroll");
    const viewEditorEl = $("viewEditor");
    const savedCanvasTop = canvasScrollEl ? canvasScrollEl.scrollTop : 0;
    const savedEditorTop = viewEditorEl ? viewEditorEl.scrollTop : 0;
    const restoreScroll = () => {
      if (canvasScrollEl) canvasScrollEl.scrollTop = savedCanvasTop;
      if (viewEditorEl) viewEditorEl.scrollTop = savedEditorTop;
    };

    if (app.works.some((x) => x.id === w.id)) {
      S.markWorkUserOwned(w);
      const savedOk = persistWorks();
      closeModal("pickerModal");
      if (app.activeTab === "editor") {
        renderWorkStage().then(restoreScroll);
      } else if (app.activeTab === "practice") {
        renderPracticeView();
      }
      if (savedOk) showToast(`已切换「${app.pickerChar}」字字形`);
      return;
    }
    closeModal("pickerModal");
    if (app.activeTab === "editor") {
      renderWorkStage().then(restoreScroll);
    } else if (app.activeTab === "practice") {
      renderPracticeView();
    }
    showToast(`已切换「${app.pickerChar}」字字形`);
  }

  function handleCustomGlyphFile(file) {
    if (!file || !app.pickerChar) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxSide = 360;
        const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(img.width * scale));
        c.height = Math.max(1, Math.round(img.height * scale));
        const ctx = c.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        const compactUrl = c.toDataURL("image/jpeg", 0.88);
        const res = S.saveCustomGlyph(app.pickerChar, compactUrl);
        if (!res.ok) {
          showToast(res.error);
          return;
        }
        app.customMap = S.loadCustomGlyphs();
        applyGlyphSelection(res.item.id);
      };
      img.onerror = () => showToast("图片读取失败，请换一张图片重试");
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  // ==================== Shared Editor Actions (Desktop + Mobile Sheet) ====================
  function openSwitchMasterModal() {
    const w = getActiveWork();
    if (!w) return;
    const grid = $("switchMasterGrid");
    grid.innerHTML = "";
    E.state.masters.forEach((m) => {
      const card = document.createElement("div");
      card.className = "mp-card" + (m.id === w.masterId ? " active" : "");
      card.innerHTML = `
        <div class="mp-name">
          <span>${escapeHtml(m.name)}</span>
          <span class="script-pill s-${escapeHtml(m.script)}">${escapeHtml(m.script)}</span>
        </div>
        <div class="mp-sub">${escapeHtml(m.work)}</div>
      `;
      card.addEventListener("click", () => {
        S.markWorkUserOwned(w);
        w.masterId = m.id;
        w.selections = {};
        const savedOk = persistWorks();
        closeModal("switchMasterModal");
        renderWorkList();
        renderWorkStage();
        if (savedOk) showToast(`整篇已切换为：${m.label}`);
      });
      grid.appendChild(card);
    });
    $("switchMasterModal").classList.remove("hidden");
  }

  function deleteActiveWork() {
    const w = getActiveWork();
    if (!w || !confirm(`确定删除「${w.title}」吗？`)) return;
    app.works = app.works.filter((x) => x.id !== w.id);
    app.activeWorkId = app.works[0]?.id || null;
    const savedOk = persistWorks();
    renderWorkList();
    renderWorkStage();
    if (savedOk) showToast("已删除作品");
  }

  function openShareModal() {
    const w = getActiveWork();
    if (!w) return;
    const { url, customCount, tooLong } = S.encodeShareWork(w);
    $("shareUrlBox").value = url;
    const lenWarn = $("shareLengthWarn");
    if (tooLong) {
      lenWarn.textContent = `⚠️ 当前同步链接共 ${url.length} 字符，部分手机微信/QQ可能截断超长网址，建议直接点下方「导出本篇同步包 JSON」发给微信文件传输助手。`;
      lenWarn.classList.remove("hidden");
    } else {
      lenWarn.classList.add("hidden");
    }
    const warn = $("shareCustomWarn");
    if (customCount > 0) {
      warn.textContent = `提示：当前作品含 ${customCount} 个本地上传的自定义单字，同步链接不含自定义图片，目标设备会自动按名家字形补位；如需完整迁移请点下方「导出本篇同步包 JSON」。`;
      warn.classList.remove("hidden");
    } else {
      warn.classList.add("hidden");
    }
    $("shareModal").classList.remove("hidden");
  }

  function exportAllWorksJson() {
    const json = S.exportWorksBundle(app.works, app.customMap);
    triggerDownload(
      new Blob([json], { type: "application/json" }),
      `墨韵集字同步包_${new Date().toISOString().slice(0, 10)}.json`
    );
    showToast("已导出全量作品与自定义单字同步包 JSON");
  }

  function exportSingleWorkJson() {
    const w = getActiveWork();
    if (!w) return;
    const json = S.exportWorksBundle([w], app.customMap);
    triggerDownload(
      new Blob([json], { type: "application/json" }),
      `${(w.title || "墨韵作品").replace(/[\\/:*?"<>|]/g, "_")}_同步包.json`
    );
    showToast("已导出本篇作品同步包 JSON（含自定义单字）");
  }

  function setEditorLayout(layout) {
    app.editorLayout = layout;
    syncMobileBarAndSheet();
    renderWorkStage();
  }

  function syncWeight(val) {
    app.printSettings.ink_weight = val;
    persistPrintSettings();
    $("editorWeightSelect").value = val;
    $("practiceWeightSelect").value = val;
    $("printWeightSelect").value = val;
    if ($("sheetWeightSelect")) $("sheetWeightSelect").value = val;
    if (app.activeTab === "editor") renderWorkStage();
    else if (app.activeTab === "practice") renderPracticeView();
    else if (app.activeTab === "print") schedulePrintRefresh();
  }

  // ==================== EVENTS BINDING ====================
  function bindEvents() {
    $("brandHome").addEventListener("click", () => switchTab("editor"));
    document.querySelectorAll(".tab-btn").forEach((b) => {
      b.addEventListener("click", () => switchTab(b.dataset.tab));
    });
    $("btnQuickRandom").addEventListener("click", openRandomMasterwork);
    $("btnGalleryRandom").addEventListener("click", openRandomMasterwork);
    $("btnRetryBoot").addEventListener("click", () => boot());

    document.querySelectorAll("[data-close]").forEach((el) => {
      el.addEventListener("click", () => closeModal(el.dataset.close));
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        ALL_MODAL_IDS.forEach(closeModal);
        return;
      }
      const anyModal = ALL_MODAL_IDS.some((id) => !$(id)?.classList.contains("hidden"));
      if (!anyModal && app.activeTab === "practice" && app.practiceMode !== "strip") {
        if (e.key === "ArrowLeft") { e.preventDefault(); stepPractice(-1); }
        else if (e.key === "ArrowRight") { e.preventDefault(); stepPractice(1); }
      }
    });

    // Desktop Editor actions
    $("btnNewWork").addEventListener("click", () => openWorkModal(null));
    $("btnEditWork").addEventListener("click", () => openWorkModal(getActiveWork()));
    $("btnDeleteWork").addEventListener("click", deleteActiveWork);
    $("btnChangeAllMaster").addEventListener("click", openSwitchMasterModal);

    document.querySelectorAll("#editorLayoutToggle .seg-btn, #sheetLayoutToggle .seg-btn").forEach((b) => {
      b.addEventListener("click", () => setEditorLayout(b.dataset.layout));
    });

    const toggleGrid = (checked) => {
      app.editorShowGrid = checked;
      syncMobileBarAndSheet();
      renderWorkStage();
    };
    $("toggleEditorGrid").addEventListener("change", (e) => toggleGrid(e.target.checked));
    $("sheetToggleGrid").addEventListener("change", (e) => toggleGrid(e.target.checked));

    $("editorWeightSelect").addEventListener("change", (e) => syncWeight(e.target.value));
    $("practiceWeightSelect").addEventListener("change", (e) => syncWeight(e.target.value));
    $("printWeightSelect").addEventListener("change", (e) => syncWeight(e.target.value));
    $("sheetWeightSelect").addEventListener("change", (e) => syncWeight(e.target.value));

    // Mounting controls (synced between desktop toolbar & mobile bottom sheet)
    const setPaper = (val) => {
      app.mountPaper = val;
      $("mountPaperSelect").value = val;
      $("sheetMountPaper").value = val;
      if (app.editorLayout === "mount") renderWorkStage();
    };
    $("mountPaperSelect").addEventListener("change", (e) => setPaper(e.target.value));
    $("sheetMountPaper").addEventListener("change", (e) => setPaper(e.target.value));

    const setSignature = (val) => {
      const w = getActiveWork();
      $("mountSignInput").value = val;
      $("sheetMountSign").value = val;
      if (w) {
        S.markWorkUserOwned(w);
        w.signature = val;
        persistWorks();
        clearTimeout(app._mountTimer);
        app._mountTimer = setTimeout(() => {
          if (app.editorLayout === "mount") renderWorkStage();
        }, 260);
      }
    };
    $("mountSignInput").addEventListener("input", (e) => setSignature(e.target.value));
    $("sheetMountSign").addEventListener("input", (e) => setSignature(e.target.value));

    const setSeal = (val) => {
      $("mountSealInput").value = val;
      $("sheetMountSeal").value = val;
      clearTimeout(app._mountTimer);
      app._mountTimer = setTimeout(() => {
        if (app.editorLayout === "mount") renderWorkStage();
      }, 260);
    };
    $("mountSealInput").addEventListener("input", (e) => setSeal(e.target.value));
    $("sheetMountSeal").addEventListener("input", (e) => setSeal(e.target.value));

    $("btnDownloadMount").addEventListener("click", triggerSaveMountImage);
    $("btnSheetSaveMount").addEventListener("click", () => {
      closeModal("mobileToolsModal");
      triggerSaveMountImage();
    });

    // 3-master side-by-side comparison controls
    [0, 1, 2].forEach((idx) => {
      $(`compareMaster${idx}`)?.addEventListener("change", (e) => {
        app.compareMasters[idx] = e.target.value;
        S.saveCompareMasters(app.compareMasters);
        if (app.editorLayout === "compare") renderWorkStage();
      });
    });
    $("btnResetCompareTrio")?.addEventListener("click", () => {
      app.compareMasters = ["ds:0", "ds:9", "ds:10"];
      S.saveCompareMasters(app.compareMasters);
      populateCompareMasterSelects();
      if (app.editorLayout === "compare") renderWorkStage();
      showToast("已恢复默认三家对照：赵孟頫 · 王羲之 · 米芾");
    });

    // Mobile 1-line bar & Bottom Sheet actions
    $("mobileWorkSelect").addEventListener("change", (e) => {
      const w = app.works.find((x) => x.id === e.target.value);
      if (!w) return;
      app.activeWorkId = w.id;
      app.practiceWork = w;
      app.practiceIndex = 0;
      renderWorkList();
      renderWorkStage();
    });
    $("btnMobileNewWork").addEventListener("click", () => openWorkModal(null));
    $("btnMobileToggleCompare").addEventListener("click", () => {
      setEditorLayout(app.editorLayout === "compare" ? "traditional" : "compare");
    });
    $("btnMobileToggleMount").addEventListener("click", () => {
      setEditorLayout(app.editorLayout === "mount" ? "traditional" : "mount");
    });
    $("btnOpenMobileTools").addEventListener("click", () => {
      syncMobileBarAndSheet();
      $("mobileToolsModal").classList.remove("hidden");
    });
    $("btnSheetGoPractice").addEventListener("click", () => {
      closeModal("mobileToolsModal");
      app.practiceWork = getActiveWork();
      app.practiceIndex = 0;
      switchTab("practice");
    });
    $("btnSheetSwitchMaster").addEventListener("click", () => {
      closeModal("mobileToolsModal");
      openSwitchMasterModal();
    });
    $("btnSheetEditWork").addEventListener("click", () => {
      closeModal("mobileToolsModal");
      openWorkModal(getActiveWork());
    });
    $("btnSheetShareWork").addEventListener("click", () => {
      closeModal("mobileToolsModal");
      openShareModal();
    });
    $("btnSheetImportJson").addEventListener("click", () => {
      closeModal("mobileToolsModal");
      $("importJsonInput").click();
    });
    $("btnSheetExportJson").addEventListener("click", () => {
      closeModal("mobileToolsModal");
      exportAllWorksJson();
    });
    $("btnSheetDeleteWork").addEventListener("click", () => {
      closeModal("mobileToolsModal");
      deleteActiveWork();
    });

    $("btnSaveImageDirect").addEventListener("click", () => {
      if (!app._saveImgUrl) return;
      const a = document.createElement("a");
      a.href = app._saveImgUrl;
      a.download = app._saveImgName || "墨韵集字.png";
      a.click();
    });

    $("btnGoPractice").addEventListener("click", () => {
      app.practiceWork = getActiveWork();
      app.practiceIndex = 0;
      switchTab("practice");
    });

    // Share / Import / Export
    $("btnShareWork").addEventListener("click", openShareModal);
    $("btnCopyShareUrl").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText($("shareUrlBox").value);
        showToast("已复制同步链接！发给平板点开即可导入");
      } catch (_) {
        $("shareUrlBox").select();
        document.execCommand("copy");
        showToast("已复制链接");
      }
    });
    $("btnExportSingleWorkJson").addEventListener("click", exportSingleWorkJson);
    $("btnExportJsonTop").addEventListener("click", exportAllWorksJson);
    $("btnImportJsonTop").addEventListener("click", () => $("importJsonInput").click());
    $("importJsonInput").addEventListener("change", (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const { works: imported, customGlyphs } = S.parseImportedBundle(reader.result);
          const mergedCustom = S.mergeCustomGlyphs(customGlyphs);
          app.customMap = S.loadCustomGlyphs();
          const res = S.mergeImportedWorks(app.works, imported);
          app.works = res.works;
          app.activeWorkId = res.firstId || app.works[0]?.id || null;
          app.printSettings.selected_work_ids = app.works.map((w) => w.id);
          const savedOk = persistWorks();
          persistPrintSettings();
          renderWorkList();
          renderWorkStage();
          if (savedOk) {
            const parts = [];
            if (res.added > 0) parts.push(`新增 ${res.added} 篇`);
            if (res.updated > 0) parts.push(`合并更新 ${res.updated} 篇`);
            const extra = mergedCustom.count > 0 ? `（含 ${mergedCustom.count} 个自定义单字）` : "";
            showToast(`同步导入成功：${parts.join("、")}${extra}！`);
          }
        } catch (err) {
          showToast("导入失败：" + err.message);
        }
      };
      reader.readAsText(f, "utf-8");
      e.target.value = "";
    });

    // Work modal wizard events
    document.querySelectorAll("#formatSelector .format-pill").forEach((b) => {
      b.addEventListener("click", () => {
        app.modalFormat = b.dataset.fmt;
        syncWorkModalFormatUI();
      });
    });
    document.querySelectorAll("#modalScriptFilter .chip").forEach((c) => {
      c.addEventListener("click", () => {
        app.modalScriptFilter = c.dataset.script;
        document.querySelectorAll("#modalScriptFilter .chip").forEach((x) => x.classList.toggle("active", x === c));
        renderModalMasterGrid();
      });
    });
    $("btnUploadTxt").addEventListener("click", () => $("txtUploadInput").click());
    $("txtUploadInput").addEventListener("change", (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => {
        const raw = String(r.result || "");
        const lines = raw.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
        if (app.modalFormat === "batch") {
          $("wInputBatch").value = raw.trim();
        } else if (app.modalFormat === "couplet" && lines.length >= 2) {
          $("wInputUpper").value = lines[0].replace(/^上联[:：]/, "");
          $("wInputLower").value = lines[1].replace(/^下联[:：]/, "");
          if (lines[2]) $("wInputBanner").value = lines[2].replace(/^横批[:：]/, "");
        } else {
          app.modalFormat = "poem";
          syncWorkModalFormatUI();
          $("wInputText").value = lines.join("\n");
        }
        showToast("已读取文本文件");
      };
      r.readAsText(f, "utf-8");
      e.target.value = "";
    });
    $("btnSaveWork").addEventListener("click", saveWorkModal);

    // Picker modal events
    document.querySelectorAll("#pickerTabs .ptab").forEach((b) => {
      b.addEventListener("click", () => {
        app.pickerTab = b.dataset.group;
        renderPickerTabs();
        renderPickerGrid();
      });
    });
    $("btnPickFile").addEventListener("click", () => $("customFileInput").click());
    $("customFileInput").addEventListener("change", (e) => {
      handleCustomGlyphFile(e.target.files?.[0]);
      e.target.value = "";
    });
    document.addEventListener("paste", (e) => {
      if ($("pickerModal").classList.contains("hidden")) return;
      for (const it of e.clipboardData?.items || []) {
        if (it.type && it.type.startsWith("image/")) {
          e.preventDefault();
          handleCustomGlyphFile(it.getAsFile());
          return;
        }
      }
    });

    // Gallery events
    document.querySelectorAll("#masterScriptFilter .chip").forEach((c) => {
      c.addEventListener("click", () => {
        app.masterScriptFilter = c.dataset.script;
        document.querySelectorAll("#masterScriptFilter .chip").forEach((x) => x.classList.toggle("active", x === c));
        renderMastersGallery();
        renderMasterworksGrid();
      });
    });
    document.querySelectorAll("#mwCategoryFilter .chip").forEach((c) => {
      c.addEventListener("click", () => {
        app.mwCatFilter = c.dataset.cat;
        document.querySelectorAll("#mwCategoryFilter .chip").forEach((x) => x.classList.toggle("active", x === c));
        renderMasterworksGrid();
      });
    });
    $("mwSearchInput").addEventListener("input", (e) => {
      app.mwSearchText = e.target.value;
      renderMasterworksGrid();
    });

    // Global Search events
    $("btnGlobalSearch").addEventListener("click", () => runGlobalSearch());
    $("globalSearchInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") runGlobalSearch();
    });
    document.querySelectorAll(".qword").forEach((b) => {
      b.addEventListener("click", () => runGlobalSearch(b.dataset.q));
    });
    document.querySelectorAll("#searchScriptChips .chip").forEach((c) => {
      c.addEventListener("click", () => {
        app.searchScriptFilter = c.dataset.script;
        document.querySelectorAll("#searchScriptChips .chip").forEach((x) => x.classList.toggle("active", x === c));
        renderSearchGlyphComparison();
      });
    });
    $("btnZoomDownload").addEventListener("click", () => {
      if (!app.zoomGlyphDataUrl) return;
      if (isWeChatOrMobile()) {
        closeModal("zoomGlyphModal");
        openSaveImageModal(app.zoomGlyphDataUrl, app.zoomGlyphName || "单字.png", "单字高清图（长按保存）");
      } else {
        const a = document.createElement("a");
        a.href = app.zoomGlyphDataUrl;
        a.download = app.zoomGlyphName || "单字.png";
        a.click();
      }
    });

    // Practice events
    $("practiceWorkSelect").addEventListener("change", (e) => {
      const found = app.works.find((w) => w.id === e.target.value);
      if (found) {
        app.practiceWork = found;
        app.practiceIndex = 0;
        renderPracticeView();
      }
    });
    document.querySelectorAll("#practiceModeToggle .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        app.practiceMode = b.dataset.pmode;
        document.querySelectorAll("#practiceModeToggle .seg-btn").forEach((x) => x.classList.toggle("active", x === b));
        renderPracticeView();
      });
    });
    $("practiceGridSelect").addEventListener("change", (e) => {
      app.practiceGrid = e.target.value;
      renderPracticeView();
    });
    $("btnPracticePrev").addEventListener("click", () => stepPractice(-1));
    $("btnPracticeNext").addEventListener("click", () => stepPractice(1));
    $("btnPracticeSwitchGlyph").addEventListener("click", () => {
      const w = app.practiceWork || getActiveWork();
      const slots = E.extractWorkSlots(w, getCustomList());
      const cur = slots[app.practiceIndex];
      if (cur) openPicker(cur.slotKey, cur.char, `${cur.partName}${cur.partPos}`, w);
    });
    $("btnWakeLock").addEventListener("click", toggleWakeLock);
    $("btnFullscreen").addEventListener("click", () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => showToast("iPad 可通过分享 →「添加到主屏幕」全屏使用"));
      } else {
        document.exitFullscreen?.();
      }
    });

    // Photo overlay comparison in Practice mode
    $("btnOverlayPhoto").addEventListener("click", () => {
      app.practiceMode = "single";
      document.querySelectorAll("#practiceModeToggle .seg-btn").forEach((x) => x.classList.toggle("active", x.dataset.pmode === "single"));
      $("overlayPhotoInput").click();
    });
    $("overlayPhotoInput").addEventListener("change", (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = async () => {
        showToast("正在提取笔迹生成红色叠影…");
        try {
          app.overlayImgUrl = await E.extractUserPhotoOverlay(r.result, 600);
          app.overlayCfg = { opacity: 72, scale: 100, x: 0, y: 0, rot: 0 };
          ["ovOpacity", "ovScale", "ovX", "ovY", "ovRot"].forEach((id) => {
            $(id).value = String({ ovOpacity: 72, ovScale: 100, ovX: 0, ovY: 0, ovRot: 0 }[id]);
          });
          renderPracticeView();
          showToast("已叠加你的临作（红色）！拖动下方滑块可精确对齐结构");
        } catch (err) {
          showToast("叠影处理失败：" + err.message);
        }
      };
      r.readAsDataURL(f);
      e.target.value = "";
    });
    [
      ["ovOpacity", "opacity"],
      ["ovScale", "scale"],
      ["ovX", "x"],
      ["ovY", "y"],
      ["ovRot", "rot"],
    ].forEach(([id, key]) => {
      $(id).addEventListener("input", (e) => {
        app.overlayCfg[key] = Number(e.target.value);
        applyOverlayTransform();
      });
    });
    $("btnResetOverlay").addEventListener("click", () => {
      app.overlayCfg = { opacity: 72, scale: 100, x: 0, y: 0, rot: 0 };
      $("ovOpacity").value = "72";
      $("ovScale").value = "100";
      $("ovX").value = "0";
      $("ovY").value = "0";
      $("ovRot").value = "0";
      applyOverlayTransform();
    });
    $("btnClearOverlay").addEventListener("click", () => {
      app.overlayImgUrl = null;
      renderPracticeView();
    });

    // Swipe gesture on Practice stage
    let sx = 0, sy = 0;
    $("practiceStage").addEventListener("touchstart", (e) => {
      if (e.touches.length === 1) { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }
    }, { passive: true });
    $("practiceStage").addEventListener("touchend", (e) => {
      if (app.practiceMode === "strip" || !e.changedTouches.length) return;
      const dx = e.changedTouches[0].clientX - sx;
      const dy = e.changedTouches[0].clientY - sy;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) stepPractice(dx < 0 ? 1 : -1);
    }, { passive: true });

    // Print events
    $("btnSelectAllWorks").addEventListener("click", () => {
      app.printSettings.selected_work_ids = app.works.map((w) => w.id);
      syncPrintControls();
      schedulePrintRefresh();
    });
    $("btnUnselectAllWorks").addEventListener("click", () => {
      app.printSettings.selected_work_ids = [];
      syncPrintControls();
      schedulePrintRefresh();
    });
    document.querySelectorAll("#sizePresets .preset-btn").forEach((b) => {
      b.addEventListener("click", () => {
        app.printSettings.cell_mm = Number(b.dataset.mm);
        syncPrintControls();
        schedulePrintRefresh();
      });
    });
    $("cellMmSlider").addEventListener("input", (e) => {
      app.printSettings.cell_mm = Number(e.target.value);
      $("cellMmValue").textContent = `${(app.printSettings.cell_mm / 10).toFixed(1)} cm`;
      document.querySelectorAll("#sizePresets .preset-btn").forEach((b) => {
        b.classList.toggle("active", Math.abs(Number(b.dataset.mm) - app.printSettings.cell_mm) < 0.5);
      });
      schedulePrintRefresh();
    });
    $("marginMmInput").addEventListener("change", (e) => { app.printSettings.margin_mm = Number(e.target.value); schedulePrintRefresh(); });
    $("gapMmInput").addEventListener("change", (e) => { app.printSettings.gap_mm = Number(e.target.value); schedulePrintRefresh(); });
    document.querySelectorAll('input[name="pack_mode"]').forEach((r) => {
      r.addEventListener("change", (e) => { app.printSettings.pack_mode = e.target.value; app.currentPage = 0; schedulePrintRefresh(); });
    });
    $("printInkModeSelect").addEventListener("change", (e) => { app.printSettings.ink_mode = e.target.value; schedulePrintRefresh(); });
    $("gridStyleSelect").addEventListener("change", (e) => { app.printSettings.grid_style = e.target.value; schedulePrintRefresh(); });
    $("orientationSelect").addEventListener("change", (e) => { app.printSettings.orientation = e.target.value; schedulePrintRefresh(); });
    $("showLabelsCheck").addEventListener("change", (e) => { app.printSettings.show_labels = e.target.checked; schedulePrintRefresh(); });
    $("btnPrevPage").addEventListener("click", () => { if (app.currentPage > 0) { app.currentPage--; refreshPrintPlan(); } });
    $("btnNextPage").addEventListener("click", () => { if (app.printPlan && app.currentPage < app.printPlan.total_pages - 1) { app.currentPage++; refreshPrintPlan(); } });
    $("btnExportPdf").addEventListener("click", handleExportPdf);
    $("btnCancelPdf").addEventListener("click", () => {
      app.pdfCancelRequested = true;
      showToast("正在停止导出…");
    });
    $("btnDownloadCurrentPng").addEventListener("click", handleDownloadCurrentPng);

    // Wishlist events
    $("wishCategory").addEventListener("change", (e) => {
      if (e.target.value === "easter_egg") {
        triggerWishEasterEgg();
        // Reset selector back cleanly so normal wish submission isn't affected
        e.target.value = "碑帖字库";
      }
    });
    document.querySelectorAll("#wishFilterChips .chip").forEach((c) => {
      c.addEventListener("click", () => {
        app.wishFilter = c.dataset.wf;
        document.querySelectorAll("#wishFilterChips .chip").forEach((x) => x.classList.toggle("active", x === c));
        renderWishlistView();
      });
    });
    $("btnRefreshIssues").addEventListener("click", async () => {
      showToast("正在同步 GitHub 实时心愿墙…");
      const ok = await fetchLiveGithubIssues();
      renderWishlistView();
      if (ok) showToast("已同步最新 GitHub 公开心愿");
    });
    $("btnSubmitGithubWish").addEventListener("click", () => {
      const cat = $("wishCategory").value;
      if (cat === "easter_egg") { triggerWishEasterEgg(); return; }
      const title = $("wishTitle").value.trim();
      const desc = $("wishDesc").value.trim();
      if (!title) { showToast("请先填写心愿标题"); return; }
      const fullTitle = `[${cat}] ${title}`;
      const body = `### 心愿分类\n${cat}\n\n### 详细说明\n${desc || "（无补充说明）"}\n\n---\n*提交自 墨韵集字 · 社团心愿单*`;
      const url = `https://github.com/${S.GITHUB_OWNER}/${S.GITHUB_REPO}/issues/new?title=${encodeURIComponent(fullTitle)}&body=${encodeURIComponent(body)}`;
      window.open(url, "_blank", "noopener");
      showToast("已打开 GitHub 许愿页，点绿色 Submit 即可公开上墙！");
    });
    $("btnSaveLocalWish").addEventListener("click", async () => {
      const cat = $("wishCategory").value;
      if (cat === "easter_egg") { triggerWishEasterEgg(); return; }
      const title = $("wishTitle").value.trim();
      const desc = $("wishDesc").value.trim();
      if (!title) { showToast("请先填写心愿标题"); return; }
      const list = S.loadLocalWishes();
      list.unshift({ category: cat, title, desc, createdAt: Date.now() });
      const savedOk = persistLocalWishes(list);
      const copyTxt = `【墨韵集字·社团心愿】\n分类：${cat}\n心愿：${title}${desc ? `\n说明：${desc}` : ""}`;
      try { await navigator.clipboard.writeText(copyTxt); } catch (_) {}
      $("wishTitle").value = "";
      $("wishDesc").value = "";
      renderWishlistView();
      if (savedOk) showToast("已存本地并复制接龙文本，可直接粘贴发社团群！");
    });
    $("btnCopyAllLocalWishes").addEventListener("click", async () => {
      const list = S.loadLocalWishes();
      const txt = list.map((w, i) => `${i + 1}. [${w.category}] ${w.title}${w.desc ? `（${w.desc}）` : ""}`).join("\n");
      try { await navigator.clipboard.writeText(`【墨韵集字·社团心愿汇总】\n${txt}`); showToast("已复制全部本地心愿！"); } catch (_) {}
    });
  }

  // ==================== SERVICE WORKER & NON-BLOCKING BOOT ====================
  function registerServiceWorker() {
    if (
      "serviceWorker" in navigator &&
      (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")
    ) {
      const hadController = Boolean(navigator.serviceWorker.controller);
      let reloading = false;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (hadController && !reloading) {
          reloading = true;
          window.location.reload();
        }
      });
      navigator.serviceWorker
        .register("./sw.js", { updateViaCache: "none" })
        .then((reg) => reg.update().catch(() => {}))
        .catch(() => {});
    }
  }

  let eventsBound = false;
  async function boot() {
    if (!eventsBound) {
      bindEvents();
      registerServiceWorker();
      eventsBound = true;
    }
    $("bootErrorBanner").classList.add("hidden");

    try {
      await E.loadCoreBoot();
      app.works = S.loadWorks();
      app.customMap = S.loadCustomGlyphs();
      app.printSettings = S.loadPrintSettings(app.works);
      app.compareMasters = S.loadCompareMasters();
      populateCompareMasterSelects();

      const shared = S.tryDecodeShareHash();
      if (shared) {
        const res = S.mergeImportedWorks(app.works, [shared]);
        app.works = res.works;
        app.activeWorkId = res.firstId || shared.id;
        app.practiceWork = app.works.find((x) => x.id === app.activeWorkId) || shared;
        persistWorks();
        history.replaceState(null, "", window.location.pathname + window.location.search);
        showToast(res.updated > 0 ? `已合并更新分享作品「${shared.title}」！` : `已导入分享作品「${shared.title}」！`);
      } else {
        app.activeWorkId = app.works[0]?.id || null;
        app.practiceWork = app.works[0] || null;
      }

      $("editorWeightSelect").value = currentInkWeight();
      $("practiceWeightSelect").value = currentInkWeight();

      const h = (window.location.hash || "").replace("#", "");
      if (["gallery", "search", "practice", "print", "wishlist"].includes(h)) {
        await switchTab(h);
      } else {
        renderWorkList();
        await renderWorkStage();
      }

      // Idle prefetch masterworks so Gallery / Random feels instant when tapped
      setTimeout(() => { E.ensureMasterworks().catch(() => {}); }, 1600);
    } catch (err) {
      $("bootErrorText").textContent = `基础字库索引加载失败：${err.message}`;
      $("bootErrorBanner").classList.remove("hidden");
    }
  }

  boot();
})();
