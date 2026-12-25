/**
 * MoYun Calligraphy Frontend Controller
 * 6 modules: 创作集字(+装裱效果) | 碑帖名作 | 搜字字典 | 专注临摹(+拍照叠字+防息屏) | A4打印(+描红+PDF) | 社团心愿单
 */

(() => {
  const E = window.MoYunEngine;
  const S = window.MoYunStore;
  const $ = (id) => document.getElementById(id);

  const app = {
    works: [],
    customMap: {},
    printSettings: {},
    activeTab: "editor",
    activeWorkId: null,
    // Editor view
    editorLayout: "traditional", // traditional | grid | mount
    editorShowGrid: true,
    mountPaper: "red_gold",
    mountSealText: "墨韵印",
    lastMountCanvas: null,
    // Gallery filters
    masterScriptFilter: "全部",
    mwCatFilter: "全部",
    mwSearchText: "",
    // Search dictionary
    searchChars: [],
    activeSearchCharIdx: 0,
    searchScriptFilter: "全部",
    zoomGlyphDataUrl: "",
    zoomGlyphName: "",
    // Practice mode
    practiceWork: null, // can be a user work OR a temporary masterwork
    practiceMode: "single", // single | triple | strip
    practiceGrid: "mi",
    practiceIndex: 0,
    wakeLock: null,
    // Photo overlay in practice mode
    overlayImgUrl: null,
    overlayCfg: { opacity: 72, scale: 100, x: 0, y: 0, rot: 0 },
    // Work creation/edit modal
    editingWorkId: null,
    modalFormat: "couplet",
    modalScriptFilter: "全部",
    modalSelectedMasterId: "ds:0",
    // Glyph picker modal
    pickerSlotKey: null,
    pickerChar: "",
    pickerVariants: null,
    pickerTab: "primary",
    // Print preview
    printPlan: null,
    currentPage: 0,
    printTimer: null,
    // Wishlist
    githubIssues: [],
    wishFilter: "all",
  };

  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), 2800);
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
  }

  function closeModal(id) {
    $(id).classList.add("hidden");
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

  // Async image loader helper for <img> tags with stale-guard
  function bindAsyncGlyphImg(imgEl, gid, size = 220, weight = null) {
    const w = weight || currentInkWeight();
    const token = `${gid}|${size}|${w}|${Math.random()}`;
    imgEl.dataset.token = token;
    E.renderGlyphDataUrl(gid, size, w, app.customMap)
      .then((url) => {
        if (imgEl.dataset.token === token) imgEl.src = url;
      })
      .catch(() => {});
  }

  // ==================== TAB SWITCHING ====================
  function switchTab(tab) {
    app.activeTab = tab;
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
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
      renderWorkStage();
    } else if (tab === "gallery") {
      renderMastersGallery();
      renderMasterworksGrid();
    } else if (tab === "search") {
      if (!$("globalSearchInput").value.trim()) {
        runGlobalSearch("永");
      }
    } else if (tab === "practice") {
      if (!app.practiceWork) app.practiceWork = getActiveWork();
      renderPracticeView();
    } else if (tab === "print") {
      syncPrintControls();
      refreshPrintPlan();
    } else if (tab === "wishlist") {
      renderWishlistView();
    }
  }

  // ==================== TAB 1: 创作集字 & 装裱效果 ====================
  function renderWorkList() {
    const list = $("workList");
    $("workCount").textContent = String(app.works.length);
    list.innerHTML = "";

    app.works.forEach((w) => {
      const m = E.getMasterById(w.masterId);
      const preview = w.format === "couplet" ? `${w.upper || ""} / ${w.lower || ""}` : (w.lines?.[0] || w.text || "").slice(0, 18);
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
  }

  function makeEditorTile(slot) {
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
    bindAsyncGlyphImg(tile.querySelector("img"), slot.gid, 220);
    tile.addEventListener("click", () => {
      openPicker(slot.slotKey, slot.char, `${slot.partName}${slot.partPos}`, getActiveWork());
    });
    return tile;
  }

  function renderWorkStage() {
    const w = getActiveWork();
    const stage = $("workStage");
    $("mountToolbar").classList.toggle("hidden", app.editorLayout !== "mount");
    $("editorGridWrap").classList.toggle("hidden", app.editorLayout === "mount");

    if (!w) {
      $("currentWorkTitle").textContent = "暂无作品";
      $("currentWorkMasterTag").textContent = "—";
      stage.innerHTML = `<div class="empty-state">点击左上角「+ 新建作品」开始五体集字，或去「碑帖名作」挑一篇经典作品导入！</div>`;
      return;
    }

    const m = E.getMasterById(w.masterId);
    $("currentWorkTitle").textContent = w.title;
    $("currentWorkMasterTag").textContent = `${m.label}（${m.script}）`;
    $("mountSignInput").value = w.signature || "";

    const slots = E.extractWorkSlots(w, getCustomList());
    stage.innerHTML = "";

    if (app.editorLayout === "mount") {
      renderMountPreview(w, slots);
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
        bannerSlots.forEach((s) => row.appendChild(makeEditorTile(s)));
        wrap.appendChild(row);
        stage.appendChild(wrap);
      }

      const cols = document.createElement("div");
      cols.className = "couplet-columns";

      const colL = document.createElement("div");
      colL.className = "couplet-col";
      colL.innerHTML = `<div class="part-caption">下联（左）</div>`;
      lowerSlots.forEach((s) => colL.appendChild(makeEditorTile(s)));

      const colU = document.createElement("div");
      colU.className = "couplet-col";
      colU.innerHTML = `<div class="part-caption">上联（右）</div>`;
      upperSlots.forEach((s) => colU.appendChild(makeEditorTile(s)));

      cols.appendChild(colL);
      cols.appendChild(colU);
      stage.appendChild(cols);
    } else if (app.editorLayout === "traditional") {
      // Poem traditional vertical columns (right-to-left)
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
        lineSlots.forEach((s) => col.appendChild(makeEditorTile(s)));
        rtl.appendChild(col);
      }
      wrap.appendChild(rtl);
      stage.appendChild(wrap);
    } else {
      // Flat large-char grid
      const groups = new Map();
      slots.forEach((s) => {
        const label = w.format === "couplet" ? ({ upper: "上联", lower: "下联", banner: "横批" }[s.part] || s.partName) : s.partName;
        if (!groups.has(label)) groups.set(label, []);
        groups.get(label).push(s);
      });
      for (const [label, gSlots] of groups) {
        const sec = document.createElement("div");
        sec.className = "flat-section";
        sec.innerHTML = `<div class="part-caption">${escapeHtml(label)}（${gSlots.length}字）</div>`;
        const row = document.createElement("div");
        row.className = "flat-row";
        gSlots.forEach((s) => row.appendChild(makeEditorTile(s)));
        sec.appendChild(row);
        stage.appendChild(sec);
      }
    }
  }

  // ==================== 装裱效果图渲染（万年红春联 / 仿古宣纸 + 印章落款） ====================
  async function renderMountPreview(work, slots) {
    const stage = $("workStage");
    stage.innerHTML = `<div class="empty-state">正在渲染装裱效果图…</div>`;

    const paper = app.mountPaper;
    const signText = (work.signature || "").trim();
    const sealText = ($("mountSealInput").value || "墨韵印").trim();
    const weight = currentInkWeight();

    const palettes = {
      red_gold: { outer: "#2c1e18", paper: "#b9241b", border: "#d8a84e", ink: "#120d0a", flecks: true },
      xuan_warm: { outer: "#d8cdb9", paper: "#f4ebd7", border: "#9c8b6e", ink: "#141210", flecks: false },
      xuan_white: { outer: "#d8d6d0", paper: "#faf9f5", border: "#aaa49a", ink: "#111111", flecks: false },
    };
    const pal = palettes[paper] || palettes.red_gold;

    // Render all glyphs cleanly
    const cellPx = 150;
    const glyphCanvases = await Promise.all(
      slots.map((s) => E.renderGlyphToCanvas(s.gid, cellPx, weight, app.customMap))
    );

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");

    const drawPaperRect = (x, y, w, h) => {
      ctx.save();
      ctx.fillStyle = pal.paper;
      ctx.fillRect(x, y, w, h);
      if (pal.flecks) {
        // Subtle deterministic gold-fleck texture on spring couplet paper
        ctx.fillStyle = "rgba(235, 194, 96, 0.28)";
        let seed = 1337;
        const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
        const cnt = Math.min(260, Math.floor((w * h) / 2400));
        for (let i = 0; i < cnt; i++) {
          const fx = x + rand() * w;
          const fy = y + rand() * h;
          const fw = 2 + rand() * 5;
          const fh = 1.5 + rand() * 4;
          ctx.fillRect(fx, fy, fw, fh);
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
        // Right-to-left 2x2 seal layout
        const pos = [[0.72, 0.29], [0.72, 0.73], [0.28, 0.29], [0.28, 0.73]];
        chars.forEach((c, i) => ctx.fillText(c, cx + size * pos[i][0], cy + size * pos[i][1]));
      }
      ctx.restore();
    };

    const drawInkGlyph = (gCanvas, x, y, size) => {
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

      // Center subtle title + seal
      if (signText || sealText) {
        const midX = canvas.width / 2;
        const midY = topY + stripH * 0.45;
        if (signText) {
          ctx.save();
          ctx.fillStyle = paper === "red_gold" ? "rgba(245, 224, 180, 0.75)" : "rgba(60, 50, 40, 0.7)";
          ctx.font = `500 22px "KaiTi","STKaiti",serif`;
          ctx.textAlign = "center";
          [...signText].slice(0, 14).forEach((ch, i) => ctx.fillText(ch, midX, midY - 120 + i * 28));
          ctx.restore();
        }
        if (sealText) {
          drawSeal(midX - 24, midY + 120, 48, sealText);
        }
      }
    } else {
      // Traditional Vertical Scroll (中堂 / 竖幅) with auto column-wrap for long texts
      const rawGroups = [];
      let curPart = null;
      slots.forEach((s, i) => {
        if (s.part !== curPart) {
          curPart = s.part;
          rawGroups.push([]);
        }
        rawGroups[rawGroups.length - 1].push(i);
      });
      const MAX_PER_COL = 16;
      const groups = [];
      rawGroups.forEach((g) => {
        for (let k = 0; k < g.length; k += MAX_PER_COL) {
          groups.push(g.slice(k, k + MAX_PER_COL));
        }
      });
      const chSize = groups.length > 14 ? 64 : 86;
      const colGap = groups.length > 14 ? 14 : 20;
      const maxRows = Math.max(...groups.map((g) => g.length), 6);
      const colCount = groups.length + (signText || sealText ? 1 : 0);
      const innerW = colCount * (chSize + colGap) + 90;
      const innerH = maxRows * (chSize + 8) + 120;

      canvas.width = Math.min(3200, Math.max(520, innerW + 80));
      canvas.height = Math.min(3200, Math.max(640, innerH + 80));
      ctx.fillStyle = pal.outer;
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const px = (canvas.width - innerW) / 2;
      const py = (canvas.height - innerH) / 2;
      drawPaperRect(px, py, innerW, innerH);

      // Draw columns from right to left
      let colX = px + innerW - 55 - chSize;
      groups.forEach((indices) => {
        let cy = py + 58;
        indices.forEach((idx) => {
          drawInkGlyph(glyphCanvases[idx], colX, cy, chSize);
          cy += chSize + 8;
        });
        colX -= chSize + colGap;
      });

      // Signature & seal on leftmost column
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
        if (sealText) {
          drawSeal(sx - 22, sy + 14, 44, sealText);
        }
      }
    }

    app.lastMountCanvas = canvas;
    const wrap = document.createElement("div");
    wrap.className = "mount-preview-wrap";
    wrap.appendChild(canvas);
    stage.innerHTML = "";
    stage.appendChild(wrap);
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
      card.addEventListener("click", () => {
        openWorkModal(null, m.id);
      });
      grid.appendChild(card);
    });
  }

  function renderMasterworksGrid() {
    const grid = $("masterworksGrid");
    const q = app.mwSearchText.trim().toLowerCase();
    const list = E.state.masterworks.filter((mw) => {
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
        ? `上联：${mw.upper}<br/>下联：${mw.lower}${mw.banner ? `<br/>横批：${mw.banner}` : ""}`
        : (mw.lines || []).slice(0, 3).join("<br/>") + ((mw.lines || []).length > 3 ? " …" : "");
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
      S.saveWorks(app.works);
      if (Array.isArray(app.printSettings.selected_work_ids)) {
        app.printSettings.selected_work_ids.unshift(cloned.id);
        S.savePrintSettings(app.printSettings);
      }
      switchTab("editor");
      showToast(`已导入《${mw.title}》到我的作品，可自由换字或打印 A4`);
    });
    return card;
  }

  function openRandomMasterwork() {
    const pool = E.state.masterworks;
    if (!pool.length) return;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    app.practiceWork = { ...pick, selections: {} };
    app.practiceIndex = 0;
    switchTab("practice");
    showToast(`🎲 随机推荐：${pick.author} · 《${pick.title}》`);
  }

  // ==================== TAB 3: 搜字字典（搜字 + 搜作品） ====================
  function runGlobalSearch(rawQuery) {
    const q = (rawQuery ?? $("globalSearchInput").value).trim();
    $("globalSearchInput").value = q;
    if (!q) return;

    // 1. Check matching classic works / masters
    const ql = q.toLowerCase();
    const matchedWorks = E.state.masterworks.filter((mw) => {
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

    // 2. Extract CJK characters for cross-master glyph comparison
    const cjkChars = [...q].filter((ch) => /[\u3400-\u9FFF]/.test(ch));
    const uniqueChars = [...new Set(cjkChars)].slice(0, 20);
    app.searchChars = uniqueChars;
    app.activeSearchCharIdx = 0;

    renderSearchCharSelector();
    renderSearchGlyphComparison();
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

  function renderSearchGlyphComparison() {
    const ch = app.searchChars[app.activeSearchCharIdx];
    const grid = $("searchGlyphResults");
    const filterRow = $("searchFilterRow");

    if (!ch) {
      filterRow.classList.add("hidden");
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">请输入至少一个汉字来对比各名家写法。</div>`;
      return;
    }

    filterRow.classList.remove("hidden");
    const all = E.getAllVariantsForChar(ch, "ds:0", getCustomList());
    // Flatten across all masters preserving canonical master order
    let items = [
      ...all.primary,
      ...all.lineage,
      ...all.others,
      ...all.webfonts,
    ];
    if (app.searchScriptFilter !== "全部") {
      items = items.filter((it) => it.script === app.searchScriptFilter);
    }

    $("searchResultHeading").textContent = `「${ch}」字 · 共找到 ${items.length} 个五体名家字形`;
    grid.innerHTML = "";

    if (!items.length) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">该书体分类下暂未找到「${escapeHtml(ch)}」字，试试切换到「全部」。</div>`;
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
    const url = await E.renderGlyphDataUrl(gid, 720, currentInkWeight(), app.customMap);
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

  function renderPracticeView() {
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
          <span>点字可换写法 · 左右滑切字 · 点上方「📷 叠字对临」可拍临作纠偏</span>
        </div>
      `;
      stage.appendChild(wrap);
      bindAsyncGlyphImg($("practiceGiantImg"), cur.gid, 720);
      applyOverlayTransform();

      $("practiceGiantBox").addEventListener("click", () => {
        openPicker(cur.slotKey, cur.char, `${cur.partName}${cur.partPos}`, w);
      });

      // Preload neighbor glyphs for instant swipe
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
        bindAsyncGlyphImg(item.querySelector("img"), s.gid, 420);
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

    // Bottom quick-jump character strip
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
      btn.textContent = "☀ 防息屏";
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
        btn.textContent = "☀ 防息屏";
        btn.classList.remove("btn-primary");
        btn.classList.add("btn-secondary");
      });
    } catch (_) {
      showToast("屏幕常亮需在 HTTPS 网址下启用（部署到 GitHub Pages 后原生支持）");
    }
  }

  // ==================== TAB 5: A4 打印 & 300 DPI PDF ====================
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
        S.savePrintSettings(app.printSettings);
        schedulePrintRefresh();
      });
      checklist.appendChild(lbl);
    });
  }

  function schedulePrintRefresh() {
    S.savePrintSettings(app.printSettings);
    clearTimeout(app.printTimer);
    app.printTimer = setTimeout(() => refreshPrintPlan(), 120);
  }

  async function refreshPrintPlan() {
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
    const plan = app.printPlan;
    const canvas = $("a4PreviewCanvas");
    const loading = $("a4Loading");
    if (!plan || plan.total_pages === 0) {
      $("pageIndicator").textContent = "第 0 / 0 页";
      $("pageSubtitle").textContent = "请在左侧勾选至少一篇作品";
      canvas.width = 400;
      canvas.height = 120;
      return;
    }

    $("pageIndicator").textContent = `第 ${app.currentPage + 1} / ${plan.total_pages} 页`;
    $("pageSubtitle").textContent = plan.pages[app.currentPage]?.subtitle || "";
    $("btnPrevPage").disabled = app.currentPage <= 0;
    $("btnNextPage").disabled = app.currentPage >= plan.total_pages - 1;

    loading.classList.remove("hidden");
    try {
      const rendered = await E.renderA4PageCanvas(plan, app.currentPage, 110, app.customMap);
      canvas.width = rendered.width;
      canvas.height = rendered.height;
      canvas.getContext("2d").drawImage(rendered, 0, 0);
    } finally {
      loading.classList.add("hidden");
    }
  }

  function openSaveImageModal(dataUrl, filename, title = "高清图片预览") {
    app._saveImgUrl = dataUrl;
    app._saveImgName = filename;
    $("saveImageTitle").textContent = title;
    $("saveImagePreview").src = dataUrl;
    $("saveImageModal").classList.remove("hidden");
  }

  function isWeChatOrMobile() {
    return /MicroMessenger|iPhone|iPad|iPod|Android/i.test(navigator.userAgent || "");
  }

  async function handleExportPdf() {
    const plan = app.printPlan;
    if (!plan || plan.total_pages === 0) {
      showToast("请先勾选要打印的作品");
      return;
    }
    if (/MicroMessenger/i.test(navigator.userAgent || "")) {
      showToast("微信内置浏览器可能限制直接下 PDF，建议点右上角 ··· 选择「在浏览器打开」");
    }
    const btn = $("btnExportPdf");
    const orig = btn.textContent;
    btn.disabled = true;
    try {
      const blob = await E.exportA4PdfBlob(plan, app.customMap, (cur, tot) => {
        btn.textContent = `正在渲染第 ${cur} / ${tot} 页 (300 DPI)…`;
      });
      const cm = (plan.settings.cell_mm / 10).toFixed(1);
      triggerDownload(blob, `墨韵集字_A4字帖_${cm}cm_${plan.total_pages}页.pdf`);
      showToast(`已生成 ${plan.total_pages} 页 300 DPI 高清 A4 PDF！`);
    } catch (e) {
      showToast("PDF 生成失败：" + e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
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
      c.width = 0; c.height = 0;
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

  // ==================== TAB 6: 社团心愿单 & GitHub Issues ====================
  async function fetchGithubIssues() {
    const url = `https://api.github.com/repos/${S.GITHUB_OWNER}/${S.GITHUB_REPO}/issues?state=all&per_page=40`;
    try {
      const resp = await fetch(url, { headers: { Accept: "application/vnd.github+json" } });
      if (!resp.ok) return;
      const arr = await resp.json();
      if (Array.isArray(arr)) {
        app.githubIssues = arr.filter((x) => !x.pull_request);
      }
    } catch (_) {}
  }

  function renderWishlistView() {
    const voted = S.loadVotedIds();
    const statusLabels = { collecting: "待收集", in_progress: "制作中", done: "已上线" };

    // Merge GitHub Issues + built-in roadmap
    const ghMapped = app.githubIssues.map((iss) => {
      const labelNames = (iss.labels || []).map((l) => l.name);
      let status = iss.state === "closed" ? "done" : "collecting";
      if (labelNames.some((n) => /progress|制作中|doing/i.test(n))) status = "in_progress";
      return {
        id: `gh_${iss.number}`,
        isGithub: true,
        url: iss.html_url,
        category: labelNames[0] || "社团心愿",
        title: iss.title,
        desc: (iss.body || "").slice(0, 260),
        author: iss.user?.login || "社友",
        status,
        votes: (iss.reactions?.["+1"] || 0) + 1,
      };
    });

    const combined = [...ghMapped, ...E.state.roadmap].filter(
      (x) => app.wishFilter === "all" || x.status === app.wishFilter
    );

    $("wishTotalCount").textContent = String(combined.length);
    const list = $("wishFeedList");
    list.innerHTML = "";

    combined.forEach((item) => {
      const isVoted = voted.has(item.id);
      const count = item.votes + (isVoted && !item.isGithub ? 1 : 0);
      const card = document.createElement("div");
      card.className = "wish-card";
      card.innerHTML = `
        <button class="vote-btn ${isVoted ? "voted" : ""}" title="${item.isGithub ? "去 GitHub 点赞支持" : "点赞支持"}">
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

    // Local wishes block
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
          S.saveLocalWishes(locals);
          renderWishlistView();
        });
        localList.appendChild(card);
      });
    }
  }

  // ==================== MODAL: 新建 / 编辑作品（先选书体名家再填内容） ====================
  function openWorkModal(work = null, preselectMasterId = null) {
    app.editingWorkId = work ? work.id : null;
    app.modalFormat = work ? work.format : "couplet";
    app.modalSelectedMasterId = preselectMasterId || (work ? work.masterId : "ds:0");
    app.modalScriptFilter = "全部";

    $("workModalTitle").textContent = work ? "编辑作品内容与书体" : "新建集字作品";
    $("wInputTitle").value = work ? work.title || "" : "";
    $("wInputUpper").value = work ? work.upper || "" : "";
    $("wInputLower").value = work ? work.lower || "" : "";
    $("wInputBanner").value = work ? work.banner || "" : "";
    $("wInputText").value = work ? (work.lines ? work.lines.join("\n") : work.text || "") : "";

    syncWorkModalFormatUI();
    document.querySelectorAll("#modalScriptFilter .chip").forEach((c) => c.classList.toggle("active", c.dataset.script === "全部"));
    renderModalMasterGrid();
    $("workModal").classList.remove("hidden");
  }

  function syncWorkModalFormatUI() {
    document.querySelectorAll("#formatSelector .format-pill").forEach((b) => {
      b.classList.toggle("active", b.dataset.fmt === app.modalFormat);
    });
    $("coupletFieldsGroup").classList.toggle("hidden", app.modalFormat !== "couplet");
    $("poemFieldsGroup").classList.toggle("hidden", app.modalFormat === "couplet");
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
    const upper = $("wInputUpper").value.trim();
    const lower = $("wInputLower").value.trim();
    const banner = $("wInputBanner").value.trim();
    const rawText = $("wInputText").value.trim();
    const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

    if (fmt === "couplet" && !upper && !lower && !banner) {
      showToast("请至少输入上联、下联或横批");
      return;
    }
    if (fmt !== "couplet" && !lines.length) {
      showToast("请输入要集字的正文内容");
      return;
    }

    let title = $("wInputTitle").value.trim();
    if (!title) {
      const m = E.getMasterById(masterId);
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
        S.savePrintSettings(app.printSettings);
      }
    }

    S.saveWorks(app.works);
    closeModal("workModal");
    switchTab("editor");
    showToast("已生成集字作品！");
  }

  // ==================== MODAL: 单字字形切换 ====================
  function openPicker(slotKey, ch, posLabel, targetWork) {
    app.pickerWork = targetWork || getActiveWork();
    app.pickerSlotKey = slotKey;
    app.pickerChar = ch;

    $("pickerCharLabel").textContent = ch;
    $("applyAllCharName").textContent = ch;
    $("pickerPosLabel").textContent = posLabel;
    $("applyAllSameChar").checked = false;

    const v = E.getAllVariantsForChar(ch, app.pickerWork?.masterId || "ds:0", getCustomList());
    app.pickerVariants = v;
    $("cntPrimary").textContent = String(v.primary.length);
    $("cntLineage").textContent = String(v.lineage.length);
    $("cntOthers").textContent = String(v.others.length);
    $("cntWebfonts").textContent = String(v.webfonts.length);
    $("cntCustom").textContent = String(v.custom.length + v.system.length);

    // Choose smartest initial tab
    app.pickerTab = v.primary.length ? "primary" : v.lineage.length ? "lineage" : v.others.length ? "others" : "webfonts";
    renderPickerTabs();
    renderPickerGrid();
    $("pickerModal").classList.remove("hidden");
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
      bindAsyncGlyphImg(card.querySelector("img"), it.id, 190);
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

    // Persist if this work is in user's works list
    if (app.works.some((x) => x.id === w.id)) {
      S.saveWorks(app.works);
    }
    closeModal("pickerModal");
    if (app.activeTab === "editor") renderWorkStage();
    else if (app.activeTab === "practice") renderPracticeView();
    showToast(`已切换「${app.pickerChar}」字字形`);
  }

  function handleCustomGlyphFile(file) {
    if (!file || !app.pickerChar) return;
    const reader = new FileReader();
    reader.onload = () => {
      // Compress uploaded image down to 360x360 so localStorage 5MB quota is never exceeded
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
        const saved = S.saveCustomGlyph(app.pickerChar, compactUrl);
        app.customMap = S.loadCustomGlyphs();
        applyGlyphSelection(saved.id);
      };
      img.onerror = () => showToast("图片读取失败，请换一张图片重试");
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  // ==================== EVENTS BINDING ====================
  function bindEvents() {
    $("brandHome").addEventListener("click", () => switchTab("editor"));
    document.querySelectorAll(".tab-btn").forEach((b) => {
      b.addEventListener("click", () => switchTab(b.dataset.tab));
    });
    $("btnQuickRandom").addEventListener("click", openRandomMasterwork);
    $("btnGalleryRandom").addEventListener("click", openRandomMasterwork);

    document.querySelectorAll("[data-close]").forEach((el) => {
      el.addEventListener("click", () => closeModal(el.dataset.close));
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        ["workModal", "pickerModal", "switchMasterModal", "shareModal", "zoomGlyphModal", "saveImageModal"].forEach(closeModal);
        return;
      }
      const anyModal = ["workModal", "pickerModal", "switchMasterModal", "shareModal", "zoomGlyphModal", "saveImageModal"].some(
        (id) => !$(id).classList.contains("hidden")
      );
      if (!anyModal && app.activeTab === "practice" && app.practiceMode !== "strip") {
        if (e.key === "ArrowLeft") { e.preventDefault(); stepPractice(-1); }
        else if (e.key === "ArrowRight") { e.preventDefault(); stepPractice(1); }
      }
    });

    // Editor events
    $("btnNewWork").addEventListener("click", () => openWorkModal(null));
    $("btnEditWork").addEventListener("click", () => openWorkModal(getActiveWork()));
    $("btnDeleteWork").addEventListener("click", () => {
      const w = getActiveWork();
      if (!w || !confirm(`确定删除「${w.title}」吗？`)) return;
      app.works = app.works.filter((x) => x.id !== w.id);
      app.activeWorkId = app.works[0]?.id || null;
      S.saveWorks(app.works);
      renderWorkList();
      renderWorkStage();
      showToast("已删除作品");
    });

    $("btnChangeAllMaster").addEventListener("click", () => {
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
          w.masterId = m.id;
          w.selections = {};
          S.saveWorks(app.works);
          closeModal("switchMasterModal");
          renderWorkList();
          renderWorkStage();
          showToast(`整篇已切换为：${m.label}`);
        });
        grid.appendChild(card);
      });
      $("switchMasterModal").classList.remove("hidden");
    });

    document.querySelectorAll("#editorLayoutToggle .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        app.editorLayout = b.dataset.layout;
        document.querySelectorAll("#editorLayoutToggle .seg-btn").forEach((x) => x.classList.toggle("active", x === b));
        renderWorkStage();
      });
    });

    $("toggleEditorGrid").addEventListener("change", (e) => {
      app.editorShowGrid = e.target.checked;
      renderWorkStage();
    });

    const syncWeight = (val) => {
      app.printSettings.ink_weight = val;
      S.savePrintSettings(app.printSettings);
      $("editorWeightSelect").value = val;
      $("practiceWeightSelect").value = val;
      $("printWeightSelect").value = val;
      if (app.activeTab === "editor") renderWorkStage();
      else if (app.activeTab === "practice") renderPracticeView();
      else if (app.activeTab === "print") schedulePrintRefresh();
    };
    $("editorWeightSelect").addEventListener("change", (e) => syncWeight(e.target.value));
    $("practiceWeightSelect").addEventListener("change", (e) => syncWeight(e.target.value));
    $("printWeightSelect").addEventListener("change", (e) => syncWeight(e.target.value));

    // Mounting controls
    $("mountPaperSelect").addEventListener("change", (e) => {
      app.mountPaper = e.target.value;
      renderWorkStage();
    });
    $("mountSignInput").addEventListener("input", (e) => {
      const w = getActiveWork();
      if (w) {
        w.signature = e.target.value;
        S.saveWorks(app.works);
        clearTimeout(app._mountTimer);
        app._mountTimer = setTimeout(() => renderWorkStage(), 260);
      }
    });
    $("mountSealInput").addEventListener("input", () => {
      clearTimeout(app._mountTimer);
      app._mountTimer = setTimeout(() => renderWorkStage(), 260);
    });
    $("btnDownloadMount").addEventListener("click", () => {
      if (!app.lastMountCanvas) return;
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
    $("btnShareWork").addEventListener("click", () => {
      const w = getActiveWork();
      if (!w) return;
      $("shareUrlBox").value = S.encodeShareWork(w);
      $("shareModal").classList.remove("hidden");
    });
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
    $("btnExportJsonTop").addEventListener("click", () => {
      const json = S.exportWorksBundle(app.works);
      triggerDownload(new Blob([json], { type: "application/json" }), `墨韵集字备份_${new Date().toISOString().slice(0, 10)}.json`);
      showToast("已导出作品配置 JSON");
    });
    $("btnImportJsonTop").addEventListener("click", () => $("importJsonInput").click());
    $("importJsonInput").addEventListener("change", (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const imported = S.parseImportedBundle(reader.result);
          app.works = [...imported, ...app.works];
          app.activeWorkId = imported[0].id;
          app.printSettings.selected_work_ids = app.works.map((w) => w.id);
          S.saveWorks(app.works);
          S.savePrintSettings(app.printSettings);
          renderWorkList();
          renderWorkStage();
          showToast(`成功导入 ${imported.length} 篇作品！`);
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
        const lines = String(r.result || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
        if (app.modalFormat === "couplet" && lines.length >= 2) {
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
      const a = document.createElement("a");
      a.href = app.zoomGlyphDataUrl;
      a.download = app.zoomGlyphName || "单字.png";
      a.click();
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
      $("ovOpacity").value = "72"; $("ovScale").value = "100"; $("ovX").value = "0"; $("ovY").value = "0"; $("ovRot").value = "0";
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
    $("btnDownloadCurrentPng").addEventListener("click", handleDownloadCurrentPng);

    // Wishlist events
    document.querySelectorAll("#wishFilterChips .chip").forEach((c) => {
      c.addEventListener("click", () => {
        app.wishFilter = c.dataset.wf;
        document.querySelectorAll("#wishFilterChips .chip").forEach((x) => x.classList.toggle("active", x === c));
        renderWishlistView();
      });
    });
    $("btnRefreshIssues").addEventListener("click", async () => {
      showToast("正在同步 GitHub 社团心愿墙…");
      await fetchGithubIssues();
      renderWishlistView();
      showToast("已同步最新心愿");
    });
    $("btnSubmitGithubWish").addEventListener("click", () => {
      const cat = $("wishCategory").value;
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
      const title = $("wishTitle").value.trim();
      const desc = $("wishDesc").value.trim();
      if (!title) { showToast("请先填写心愿标题"); return; }
      const list = S.loadLocalWishes();
      list.unshift({ category: cat, title, desc, createdAt: Date.now() });
      S.saveLocalWishes(list);
      const copyTxt = `【墨韵集字·社团心愿】\n分类：${cat}\n心愿：${title}${desc ? `\n说明：${desc}` : ""}`;
      try { await navigator.clipboard.writeText(copyTxt); } catch (_) {}
      $("wishTitle").value = "";
      $("wishDesc").value = "";
      renderWishlistView();
      showToast("已存本地并复制接龙文本，可直接粘贴发社团群！");
    });
    $("btnCopyAllLocalWishes").addEventListener("click", async () => {
      const list = S.loadLocalWishes();
      const txt = list.map((w, i) => `${i + 1}. [${w.category}] ${w.title}${w.desc ? `（${w.desc}）` : ""}`).join("\n");
      try { await navigator.clipboard.writeText(`【墨韵集字·社团心愿汇总】\n${txt}`); showToast("已复制全部本地心愿！"); } catch (_) {}
    });
  }

  // ==================== BOOT ====================
  async function boot() {
    bindEvents();
    try {
      await E.loadAllData();
      app.works = S.loadWorks();
      app.customMap = S.loadCustomGlyphs();
      app.printSettings = S.loadPrintSettings(app.works);

      // Check incoming cross-device share link (#share=...)
      const shared = S.tryDecodeShareHash();
      if (shared) {
        app.works.unshift(shared);
        app.activeWorkId = shared.id;
        app.practiceWork = shared;
        S.saveWorks(app.works);
        history.replaceState(null, "", window.location.pathname + window.location.search);
        showToast(`已导入分享作品「${shared.title}」！`);
      } else {
        app.activeWorkId = app.works[0]?.id || null;
        app.practiceWork = app.works[0] || null;
      }

      $("editorWeightSelect").value = currentInkWeight();
      $("practiceWeightSelect").value = currentInkWeight();

      // Async fetch live GitHub wishlist issues in background
      fetchGithubIssues().then(() => {
        if (app.activeTab === "wishlist") renderWishlistView();
      });

      $("bootOverlay").classList.add("hidden");

      const h = (window.location.hash || "").replace("#", "");
      if (["gallery", "search", "practice", "print", "wishlist"].includes(h)) {
        switchTab(h);
      } else {
        renderWorkList();
        renderWorkStage();
      }
    } catch (err) {
      $("bootOverlay").innerHTML = `<div class="boot-card"><h3>加载字库索引失败</h3><p>${escapeHtml(err.message)}</p></div>`;
    }
  }

  boot();
})();
