/**
 * MoYun Calligraphy Core Engine v2 (100% Client-Side, Sharded & Bounded)
 * - Ultra-fast sharded boot (~50 KB gzip vs 520 KB monolithic)
 * - Per-master shards (m0..m18) + 16 char-hash buckets (c0..cf) loaded on demand
 * - 6-slot CDN concurrency queue + abortable timeout + fastest-mirror stickiness
 * - Proper WebFont state machine (idle/loading/loaded/failed, retryable on failure)
 * - Bounded LRU raw image & rendered caches + in-flight render deduplication
 * - Crisp B&W SDF Canvas enhancer + Optical balance + 300 DPI Pure-JS PDF 1.4
 */

window.MoYunEngine = (() => {
  const CDN_MIRRORS = [
    "https://cdn.jsdelivr.net/gh/neil-zt/calligraphy-community@master/",
    "https://fastly.jsdelivr.net/gh/neil-zt/calligraphy-community@master/",
    "https://gcore.jsdelivr.net/gh/neil-zt/calligraphy-community@master/",
    "https://raw.githubusercontent.com/neil-zt/calligraphy-community/master/",
  ];

  const FONTSOURCE_MIRRORS = [
    "https://cdn.jsdelivr.net/npm/@fontsource/",
    "https://fastly.jsdelivr.net/npm/@fontsource/",
    "https://gcore.jsdelivr.net/npm/@fontsource/",
  ];

  const GOOGLE_FONT_MIRRORS = [
    "https://fonts.loli.net/css2?family=",
    "https://fonts.googleapis.com/css2?family=",
  ];

  const MAX_CONCURRENT_CDN = 8;
  const MAX_RAW_CACHE = 450;
  const MAX_ENHANCED_CACHE = 800;

  let preferredMirrorIdx = 0;
  let activeCdnJobs = 0;
  const cdnQueue = [];

  const state = {
    coreReady: false,
    styles: [],
    masters: [],
    masterMap: {},
    t2s: {},
    s2t: {},
    variants: {},
    homographs: {},
    masterworks: [],
    masterworksLoaded: false,
    roadmap: [],
    roadmapLoaded: false,
    // Sharded index storage
    masterShards: new Map(),     // sid(string) -> { char: [codes] }
    masterShardPromises: new Map(),
    charBuckets: new Map(),      // hexBucket("0".."f") -> { char: { sid: [codes] } }
    charBucketPromises: new Map(),
    // WebFont state machine: idle | loading | loaded | failed
    fontStatus: new Map(),
    fontPromises: new Map(),
    // Bounded caches & in-flight deduplication
    rawImgCache: new Map(),      // relPath -> HTMLImageElement
    rawImgInFlight: new Map(),   // relPath -> Promise<HTMLImageElement>
    enhancedCache: new Map(),    // key -> dataURL
    inFlightRenders: new Map(),  // key -> Promise<dataURL>
  };

  function lruSet(map, key, val, limit) {
    if (map.has(key)) map.delete(key);
    map.set(key, val);
    while (map.size > limit) {
      const oldest = map.keys().next().value;
      map.delete(oldest);
    }
  }

  function lruGet(map, key) {
    if (!map.has(key)) return undefined;
    const v = map.get(key);
    map.delete(key);
    map.set(key, v);
    return v;
  }

  async function fetchJson(url) {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`加载失败 (${resp.status}): ${url}`);
    return resp.json();
  }

  // ==================== Staged Sharded Data Loaders ====================
  async function loadCoreBoot() {
    if (state.coreReady) return state;
    const [meta, masters, s2t, homographs] = await Promise.all([
      fetchJson("./data/idx/meta.json"),
      fetchJson("./data/masters.json"),
      fetchJson("./data/s2t.json"),
      fetchJson("./data/homographs.json").catch(() => ({})),
    ]);
    state.styles = meta.styles || [];
    state.masters = masters || [];
    state.masterMap = Object.fromEntries(state.masters.map((m) => [m.id, m]));
    state.t2s = s2t.t2s || {};
    state.s2t = s2t.s2t || {};
    state.variants = s2t.variants || {};
    state.homographs = homographs || {};
    state.coreReady = true;
    return state;
  }

  async function ensureMasterShard(styleIndex) {
    const sid = String(styleIndex);
    if (state.masterShards.has(sid)) return state.masterShards.get(sid);
    if (state.masterShardPromises.has(sid)) return state.masterShardPromises.get(sid);

    const p = fetchJson(`./data/idx/m${sid}.json`)
      .then((data) => {
        state.masterShards.set(sid, data);
        state.masterShardPromises.delete(sid);
        return data;
      })
      .catch((err) => {
        state.masterShardPromises.delete(sid);
        throw err;
      });
    state.masterShardPromises.set(sid, p);
    return p;
  }

  function charBucketKey(ch) {
    return (ch.codePointAt(0) & 0x0f).toString(16);
  }

  async function ensureCharBucket(ch) {
    const keys = lookupKeys(ch);
    const bkeys = [...new Set(keys.map(charBucketKey))];
    await Promise.all(
      bkeys.map((bk) => {
        if (state.charBuckets.has(bk)) return Promise.resolve(state.charBuckets.get(bk));
        if (state.charBucketPromises.has(bk)) return state.charBucketPromises.get(bk);
        const p = fetchJson(`./data/idx/c${bk}.json`)
          .then((data) => {
            state.charBuckets.set(bk, data);
            state.charBucketPromises.delete(bk);
            return data;
          })
          .catch((err) => {
            state.charBucketPromises.delete(bk);
            throw err;
          });
        state.charBucketPromises.set(bk, p);
        return p;
      })
    );
  }

  async function ensureWorkShards(work) {
    if (!work) return;
    const m = getMasterById(work.masterId || "ds:0");
    const tasks = [];
    if (m.sourceType === "authentic") {
      tasks.push(ensureMasterShard(m.styleIndex));
    }
    // Also preload first 2 lineage shards so fallback chars resolve instantaneously
    for (const lid of (m.lineage || []).slice(0, 2)) {
      const lm = state.masterMap[lid];
      if (lm && lm.sourceType === "authentic") {
        tasks.push(ensureMasterShard(lm.styleIndex));
      }
    }
    await Promise.all(tasks);
  }

  async function ensureMasterworks() {
    if (state.masterworksLoaded) return state.masterworks;
    state.masterworks = await fetchJson("./data/masterworks.json");
    state.masterworksLoaded = true;
    return state.masterworks;
  }

  async function ensureRoadmap() {
    if (state.roadmapLoaded) return state.roadmap;
    state.roadmap = await fetchJson("./data/roadmap.json");
    state.roadmapLoaded = true;
    return state.roadmap;
  }

  async function loadIssuesSnapshot(bustCache = false) {
    try {
      const url = bustCache ? `./data/issues-snapshot.json?t=${Date.now()}` : "./data/issues-snapshot.json";
      const resp = await fetch(url, { cache: "no-cache" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return await resp.json();
    } catch (_) {
      return { updatedAt: null, issues: [] };
    }
  }

  // ==================== Character & Variant Lookups ====================
  function toSimp(ch) {
    return state.t2s[ch] || ch;
  }

  function toTrad(ch) {
    return state.s2t[ch] || ch;
  }

  function lookupKeys(ch) {
    const out = [];
    const push = (k) => {
      if (k && !out.includes(k)) out.push(k);
    };
    const simp = toSimp(ch);
    const trad = toTrad(ch);
    push(ch);
    push(simp);
    push(trad);
    for (const v of state.variants[ch] || []) push(v);
    for (const v of state.variants[simp] || []) push(v);
    for (const v of state.variants[trad] || []) push(v);
    return out;
  }

  function getHomographTip(ch) {
    for (const k of lookupKeys(ch)) {
      if (state.homographs[k]) return state.homographs[k];
    }
    return null;
  }

  function decodeFileName(code) {
    return code.includes(".") ? code : `${code}.gif`;
  }

  function getMasterById(id) {
    return state.masterMap[id] || state.masters[0];
  }

  function lookupFilesFromLoadedShards(ch, styleIndex) {
    const sid = String(styleIndex);
    const out = [];
    const seen = new Set();

    // Check per-master shard first, then char-hash bucket if loaded
    const mShard = state.masterShards.get(sid);
    for (const k of lookupKeys(ch)) {
      let fns = mShard?.[k];
      if (!fns) {
        const bk = charBucketKey(k);
        fns = state.charBuckets.get(bk)?.[k]?.[sid];
      }
      if (!fns) continue;
      for (const code of fns) {
        const gid = `ds:${sid}|${k}|${code}`;
        if (seen.has(gid)) continue;
        seen.add(gid);
        const master = state.masterMap[`ds:${sid}`];
        out.push({
          id: gid,
          kind: "ds",
          masterId: `ds:${sid}`,
          label: master ? master.label : state.styles[styleIndex],
          shortLabel: master ? master.name : state.styles[styleIndex],
          script: master ? master.script : "",
          char: k,
          code,
        });
      }
    }
    return out;
  }

  function getVariantsForMaster(ch, masterId) {
    if (/^[A-Za-z]$/.test(ch)) {
      return [
        { id: `sys:latin_serif|${ch}`, kind: "sys", masterId, label: "古典衬线字母", shortLabel: "衬线字母", char: ch },
        { id: `sys:latin_italic|${ch}`, kind: "sys", masterId, label: "花体斜体字母", shortLabel: "斜体字母", char: ch },
        { id: `sys:latin_brush|${ch}`, kind: "sys", masterId, label: "手写英文花体", shortLabel: "手写字母", char: ch },
      ];
    }
    const m = getMasterById(masterId);
    if (!m) return [];
    if (m.sourceType === "authentic") {
      return lookupFilesFromLoadedShards(ch, m.styleIndex);
    }
    if (m.sourceType === "webfont") {
      const rch = m.preferTrad ? toTrad(ch) : toSimp(ch);
      return [
        {
          id: `${m.id}|${rch}`,
          kind: "wf",
          masterId: m.id,
          label: m.label,
          shortLabel: m.name,
          script: m.script,
          char: rch,
        },
      ];
    }
    return [];
  }

  function getAllVariantsForChar(ch, primaryMasterId = "ds:0", customList = []) {
    const primary = getMasterById(primaryMasterId);
    const primaryList = [];
    const lineageList = [];
    const otherAuthentic = [];
    const webfontList = [];
    const sysFallbackList = [];

    if (/^[A-Za-z]$/.test(ch)) {
      const customs = (customList || []).filter((x) => x.char === ch);
      return {
        char: ch,
        primaryMaster: primary,
        primary: [
          { id: `sys:latin_serif|${ch}`, kind: "sys", label: "古典衬线字母（粗体）", shortLabel: "衬线字母", char: ch },
          { id: `sys:latin_italic|${ch}`, kind: "sys", label: "花体斜体字母", shortLabel: "斜体字母", char: ch },
          { id: `sys:latin_brush|${ch}`, kind: "sys", label: "手写英文花体", shortLabel: "手写字母", char: ch },
        ],
        lineage: [],
        others: [],
        webfonts: [],
        custom: customs,
        system: [],
      };
    }

    if (primary.sourceType === "authentic") {
      primaryList.push(...lookupFilesFromLoadedShards(ch, primary.styleIndex));
    } else if (primary.sourceType === "webfont") {
      const rch = primary.preferTrad ? toTrad(ch) : toSimp(ch);
      primaryList.push({
        id: `${primary.id}|${rch}`,
        kind: "wf",
        masterId: primary.id,
        label: primary.label,
        shortLabel: primary.name,
        script: primary.script,
        char: rch,
      });
    }

    const lineageIds = new Set(primary.lineage || []);
    lineageIds.delete(primary.id);
    for (const lid of lineageIds) {
      const m = state.masterMap[lid];
      if (m && m.sourceType === "authentic") {
        lineageList.push(...lookupFilesFromLoadedShards(ch, m.styleIndex));
      }
    }

    for (const m of state.masters) {
      if (m.sourceType !== "authentic") continue;
      if (m.id === primary.id || lineageIds.has(m.id)) continue;
      otherAuthentic.push(...lookupFilesFromLoadedShards(ch, m.styleIndex));
    }

    for (const m of state.masters) {
      if (m.sourceType !== "webfont") continue;
      const rch = m.preferTrad ? toTrad(ch) : toSimp(ch);
      webfontList.push({
        id: `${m.id}|${rch}`,
        kind: "wf",
        masterId: m.id,
        label: m.label,
        shortLabel: m.name,
        script: m.script,
        char: rch,
      });
    }

    const trad = toTrad(ch);
    const simp = toSimp(ch);
    if (trad !== simp) {
      sysFallbackList.push({ id: `sys:kai|${trad}`, kind: "sys", label: "系统楷体(繁·补齐)", shortLabel: "楷体补齐", char: trad });
    }
    sysFallbackList.push({ id: `sys:kai|${simp}`, kind: "sys", label: `系统楷体(${trad !== simp ? "简·" : ""}补齐)`, shortLabel: "楷体补齐", char: simp });

    const customs = (customList || []).filter((x) => lookupKeys(ch).includes(x.char));

    return {
      char: ch,
      primaryMaster: primary,
      primary: primaryList,
      lineage: lineageList,
      others: otherAuthentic,
      webfonts: webfontList,
      custom: customs,
      system: sysFallbackList,
    };
  }

  function pickDefaultGlyph(ch, masterId = "ds:0", occurrenceIdx = 0, customList = []) {
    const v = getAllVariantsForChar(ch, masterId, customList);
    if (v.custom.length) return v.custom[0].id;
    if (v.primary.length) return v.primary[occurrenceIdx % v.primary.length].id;
    if (v.lineage.length) return v.lineage[occurrenceIdx % v.lineage.length].id;
    if (v.others.length) return v.others[occurrenceIdx % v.others.length].id;
    // Script-matched open-source calligraphy WebFont fallback before raw system font
    const script = v.primaryMaster?.script || "";
    const prefOrder =
      script === "草书"
        ? ["wf:liujian_cao", "wf:longcang"]
        : script === "篆书"
        ? ["wf:jfzsk_seal", "wf:lxgw_seal"]
        : ["wf:dongpo_xingkai", "wf:mashanzheng", "wf:zhimang_xing"];
    for (const pid of prefOrder) {
      const hit = v.webfonts.find((w) => w.masterId === pid);
      if (hit) return hit.id;
    }
    if (v.webfonts.length) return v.webfonts[0].id;
    return v.system[0]?.id || `sys:kai|${ch}`;
  }

  function computeWorkCoverage(work, slots) {
    const primaryId = work?.masterId || "ds:0";
    const primary = getMasterById(primaryId);
    const lineageSet = new Set(primary?.lineage || []);
    let primaryCount = 0;
    let lineageCount = 0;
    let otherAuthCount = 0;
    let webfontCount = 0;
    let customCount = 0;
    let fallbackCount = 0;

    for (const s of slots) {
      const gid = s.gid || "";
      if (gid.startsWith("custom:")) {
        customCount++;
      } else if (gid.startsWith("sys:latin_")) {
        primaryCount++;
      } else if (gid.startsWith("sys:")) {
        fallbackCount++;
      } else if (gid.startsWith("wf:")) {
        const mid = gid.split("|")[0];
        if (mid === primaryId) primaryCount++;
        else webfontCount++;
      } else if (gid.startsWith("ds:")) {
        const mid = "ds:" + gid.slice(3).split("|")[0];
        if (mid === primaryId) primaryCount++;
        else if (lineageSet.has(mid)) lineageCount++;
        else otherAuthCount++;
      } else {
        fallbackCount++;
      }
    }
    const total = slots.length;
    const pct = total ? Number(((primaryCount / total) * 100).toFixed(1)) : 100;
    return {
      total,
      primaryName: primary?.name || "名家",
      primaryCount,
      lineageCount,
      otherAuthCount,
      webfontCount,
      customCount,
      fallbackCount,
      pct,
    };
  }

  function describeGlyph(gid) {
    if (!gid) return { cls: "font", label: "未选", fullLabel: "未选" };
    if (gid.startsWith("custom:")) return { cls: "custom", label: "自定义", fullLabel: "自定义传图" };
    if (gid.startsWith("sys:latin_")) {
      const style = gid.split("|")[0];
      const lbl = style === "sys:latin_brush" ? "手写字母" : style === "sys:latin_italic" ? "斜体字母" : "衬线字母";
      return { cls: "wf", label: lbl, fullLabel: `英文字母 · ${lbl}` };
    }
    if (gid.startsWith("sys:")) return { cls: "font", label: "系统补齐", fullLabel: "系统楷体补齐" };
    if (gid.startsWith("wf:")) {
      const mid = gid.split("|")[0];
      const m = state.masterMap[mid];
      return {
        cls: "wf",
        label: m ? m.name : "开源字库",
        fullLabel: m ? m.label : "开源字库",
        script: m ? m.script : "",
      };
    }
    if (gid.startsWith("ds:")) {
      const sid = gid.slice(3).split("|")[0];
      const m = state.masterMap[`ds:${sid}`];
      return {
        cls: "ds",
        masterId: `ds:${sid}`,
        label: m ? m.name : "名家",
        fullLabel: m ? m.label : "历代真迹",
        script: m ? m.script : "",
      };
    }
    return { cls: "font", label: "字形", fullLabel: "字形" };
  }

  // ==================== WebFont State Machine (Subset-Aware & Retryable) ====================
  function injectStylesheet(href, tagKey, timeoutMs = 8000) {
    return new Promise((resolve) => {
      const existing = document.querySelector(`link[data-wfcss="${tagKey}"]`);
      if (existing) existing.remove();
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.crossOrigin = "anonymous";
      link.href = href;
      link.dataset.wfcss = tagKey;
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      link.onload = () => finish(true);
      link.onerror = () => finish(false);
      document.head.appendChild(link);
    });
  }

  async function ensureWebFont(masterId, ch = "", onNotify = null) {
    const m = state.masterMap[masterId];
    if (!m || m.sourceType !== "webfont") return true;

    // 1. Ensure base font file or @font-face CSS stylesheet is loaded
    if (state.fontStatus.get(masterId) !== "loaded") {
      if (!state.fontPromises.has(masterId)) {
        state.fontStatus.set(masterId, "loading");
        if (onNotify && m.fontUrl && m.fontUrl.includes("Dongpo")) {
          onNotify(`正在加载「${m.label}」字库（约 7MB，首次加载后将自动缓存）…`);
        }

        const p = (async () => {
          try {
            if (m.fontUrl) {
              const mirrors = [
                m.fontUrl,
                m.fontUrl.replace("cdn.jsdelivr.net", "fastly.jsdelivr.net"),
                m.fontUrl.replace("cdn.jsdelivr.net", "gcore.jsdelivr.net"),
              ];
              for (const url of mirrors) {
                try {
                  const face = new FontFace(m.fontFamily, `url(${url})`);
                  const loaded = await Promise.race([
                    face.load(),
                    new Promise((_, rej) => setTimeout(() => rej(new Error("font timeout")), 15000)),
                  ]);
                  document.fonts.add(loaded);
                  state.fontStatus.set(masterId, "loaded");
                  return true;
                } catch (_) {}
              }
            } else if (m.fontsourcePkg || m.googleFont) {
              const cssUrls = [];
              if (m.fontsourcePkg) {
                for (const base of FONTSOURCE_MIRRORS) {
                  cssUrls.push(`${base}${m.fontsourcePkg}@5/index.css`);
                }
              }
              if (m.googleFont) {
                for (const base of GOOGLE_FONT_MIRRORS) {
                  cssUrls.push(`${base}${m.googleFont}&display=swap`);
                }
              }
              for (const href of cssUrls) {
                const cssOk = await injectStylesheet(href, masterId, 7000);
                if (!cssOk) continue;
                // Verify stylesheet actually registered @font-face rules for this family
                const probe = await Promise.race([
                  document.fonts.load(`48px "${m.fontFamily}"`, ch || "春").then((f) => f.length > 0),
                  new Promise((res) => setTimeout(() => res(false), 6000)),
                ]);
                if (probe) {
                  state.fontStatus.set(masterId, "loaded");
                  return true;
                }
              }
            }
            state.fontStatus.set(masterId, "failed");
            return false;
          } finally {
            state.fontPromises.delete(masterId);
          }
        })();

        state.fontPromises.set(masterId, p);
      }
      const baseOk = await state.fontPromises.get(masterId);
      if (!baseOk) return false;
    }

    // 2. CRITICAL for unicode-range subset fonts (@fontsource / Google Fonts):
    //    Canvas fillText() does NOT auto-fetch subsets, so explicitly load the exact character's subset!
    if ((m.fontsourcePkg || m.googleFont) && ch) {
      try {
        const faces = await Promise.race([
          document.fonts.load(`48px "${m.fontFamily}"`, ch),
          new Promise((res) => setTimeout(() => res([]), 6000)),
        ]);
        return faces.length > 0;
      } catch (_) {
        return false;
      }
    }
    return true;
  }

  // ==================== Bounded Concurrency CDN Queue (with High-Priority Fast Lane) ====================
  const MAX_PRIORITY_BURST = 2;

  function drainCdnQueue() {
    while (cdnQueue.length > 0) {
      const next = cdnQueue[0];
      const limit = next.highPriority ? MAX_CONCURRENT_CDN + MAX_PRIORITY_BURST : MAX_CONCURRENT_CDN;
      if (activeCdnJobs >= limit) break;
      cdnQueue.shift();
      next.run();
    }
  }

  function enqueueCdnTask(fn, highPriority = false) {
    return new Promise((resolve, reject) => {
      const run = () => {
        activeCdnJobs++;
        fn()
          .then(resolve, reject)
          .finally(() => {
            activeCdnJobs--;
            drainCdnQueue();
          });
      };
      const limit = highPriority ? MAX_CONCURRENT_CDN + MAX_PRIORITY_BURST : MAX_CONCURRENT_CDN;
      if (activeCdnJobs < limit) {
        run();
      } else if (highPriority) {
        // Jump ahead of all queued background tiles so user-clicked glyphs load immediately
        const idx = cdnQueue.findIndex((item) => !item.highPriority);
        if (idx < 0) cdnQueue.push({ run, highPriority: true });
        else cdnQueue.splice(idx, 0, { run, highPriority: true });
      } else {
        cdnQueue.push({ run, highPriority: false });
      }
    });
  }

  function loadImageUrl(url, timeoutMs = 4500) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      let done = false;
      const finish = (err, res) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        img.onload = null;
        img.onerror = null;
        if (err) {
          // Actively cancel underlying image fetch on timeout
          try { img.src = ""; } catch (_) {}
          reject(err);
        } else {
          resolve(res);
        }
      };
      const timer = setTimeout(() => finish(new Error("timeout")), timeoutMs);
      img.onload = () => finish(null, img);
      img.onerror = () => finish(new Error("load error"));
      img.src = url;
    });
  }

  function loadAuthenticImage(styleIdx, idxChar, encodedFile, highPriority = false) {
    const styleName = state.styles[Number(styleIdx)];
    const fn = decodeFileName(encodedFile);
    const relPath = `${encodeURIComponent(styleName)}/${encodeURIComponent(idxChar)}/${encodeURIComponent(fn)}`;

    const cached = lruGet(state.rawImgCache, relPath);
    if (cached) return Promise.resolve(cached);
    if (state.rawImgInFlight.has(relPath)) return state.rawImgInFlight.get(relPath);

    const p = enqueueCdnTask(async () => {
      let lastErr;
      // Try at most 3 mirrors (preferred fastest first) with short timeout so worst-case fallback is quick
      const maxTries = Math.min(3, CDN_MIRRORS.length);
      for (let step = 0; step < maxTries; step++) {
        const idx = (preferredMirrorIdx + step) % CDN_MIRRORS.length;
        try {
          const img = await loadImageUrl(CDN_MIRRORS[idx] + relPath, 4200);
          preferredMirrorIdx = idx;
          lruSet(state.rawImgCache, relPath, img, MAX_RAW_CACHE);
          return img;
        } catch (e) {
          lastErr = e;
        }
      }
      throw lastErr || new Error("CDN load failed");
    }, highPriority).finally(() => {
      state.rawImgInFlight.delete(relPath);
    });

    state.rawImgInFlight.set(relPath, p);
    return p;
  }

  // ==================== Crisp B&W Canvas Enhancer ====================
  function computeOtsu(gray) {
    const hist = new Uint32Array(256);
    for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
    const total = gray.length || 1;
    let sumTotal = 0;
    for (let t = 0; t < 256; t++) sumTotal += t * hist[t];
    let sumB = 0, wB = 0, maxVar = -1, bestT = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (!wB) continue;
      const wF = total - wB;
      if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sumTotal - sumB) / wF;
      const v = wB * wF * (mB - mF) * (mB - mF);
      if (v > maxVar) {
        maxVar = v;
        bestT = t;
      }
    }
    return bestT;
  }

  function enhanceImageToCanvas(img, targetSize, weight = "normal", isCustom = false) {
    const w = img.naturalWidth || img.width || 128;
    const h = img.naturalHeight || img.height || 128;

    const rawC = document.createElement("canvas");
    rawC.width = w;
    rawC.height = h;
    const rctx = rawC.getContext("2d", { willReadFrequently: true });
    rctx.fillStyle = "#ffffff";
    rctx.fillRect(0, 0, w, h);
    rctx.drawImage(img, 0, 0, w, h);
    const px = rctx.getImageData(0, 0, w, h).data;
    const gray = new Uint8Array(w * h);
    let minV = 255, maxV = 0;

    for (let i = 0, j = 0; i < px.length; i += 4, j++) {
      const g = Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
      gray[j] = g;
      if (g < minV) minV = g;
      if (g > maxV) maxV = g;
    }

    let darkBorder = 0, borderTotal = 0, darkAll = 0;
    for (let i = 0; i < gray.length; i++) {
      if (gray[i] < 128) darkAll++;
    }
    for (let x = 0; x < w; x++) {
      if (gray[x] < 128) darkBorder++;
      if (gray[(h - 1) * w + x] < 128) darkBorder++;
      borderTotal += 2;
    }
    for (let y = 0; y < h; y++) {
      if (gray[y * w] < 128) darkBorder++;
      if (gray[y * w + (w - 1)] < 128) darkBorder++;
      borderTotal += 2;
    }
    // Only invert true dark-background rubbings (both dark border AND majority dark body)
    // so tightly-cropped black-on-white characters like 國/回 are never falsely inverted.
    if (darkBorder > borderTotal * 0.65 && darkAll > w * h * 0.55) {
      for (let i = 0; i < gray.length; i++) gray[i] = 255 - gray[i];
      const oldMin = minV;
      minV = 255 - maxV;
      maxV = 255 - oldMin;
    }

    if (isCustom) {
      const otsu = computeOtsu(gray);
      const low = Math.max(0, otsu - 30);
      const high = Math.min(255, otsu + 30);
      const span = Math.max(10, high - low);
      for (let i = 0; i < gray.length; i++) {
        gray[i] = Math.max(0, Math.min(255, Math.round(((gray[i] - low) / span) * 255)));
      }
    } else if (maxV > minV + 10) {
      const span = maxV - minV;
      for (let i = 0; i < gray.length; i++) {
        gray[i] = Math.round(((gray[i] - minV) / span) * 255);
      }
    }

    let x1 = w, y1 = h, x2 = 0, y2 = 0, inkCount = 0;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        if (gray[row + x] < 185) {
          inkCount++;
          if (x < x1) x1 = x;
          if (x > x2) x2 = x;
          if (y < y1) y1 = y;
          if (y > y2) y2 = y;
        }
      }
    }
    if (x2 < x1 || y2 < y1) {
      x1 = 0; y1 = 0; x2 = w - 1; y2 = h - 1;
    }

    const cw = x2 - x1 + 1;
    const ch = y2 - y1 + 1;
    const maxDim = Math.max(cw, ch);
    const minDim = Math.min(cw, ch);
    const inkDensity = inkCount / Math.max(1, cw * ch);

    let fillRatio = 0.80;
    if (maxDim > 0 && minDim / maxDim < 0.24) fillRatio = 0.72;
    else if (inkDensity > 0.42) fillRatio = Math.max(0.68, 0.80 - (inkDensity - 0.42) * 0.60);

    const side = Math.max(16, Math.round(maxDim / fillRatio));
    const sqC = document.createElement("canvas");
    sqC.width = side;
    sqC.height = side;
    const sctx = sqC.getContext("2d");
    sctx.fillStyle = "#ffffff";
    sctx.fillRect(0, 0, side, side);

    const cropC = document.createElement("canvas");
    cropC.width = cw;
    cropC.height = ch;
    const cctx = cropC.getContext("2d");
    const cimg = cctx.createImageData(cw, ch);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const v = gray[(y1 + y) * w + (x1 + x)];
        const o = (y * cw + x) * 4;
        cimg.data[o] = v;
        cimg.data[o + 1] = v;
        cimg.data[o + 2] = v;
        cimg.data[o + 3] = 255;
      }
    }
    cctx.putImageData(cimg, 0, 0);
    sctx.drawImage(cropC, Math.floor((side - cw) / 2), Math.floor((side - ch) / 2));

    const outC = document.createElement("canvas");
    outC.width = targetSize;
    outC.height = targetSize;
    const octx = outC.getContext("2d", { willReadFrequently: true });
    octx.fillStyle = "#ffffff";
    octx.fillRect(0, 0, targetSize, targetSize);
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = "high";

    const scale = targetSize / Math.max(1, side);
    if (scale > 1.25 && "filter" in octx) {
      const radius = Math.min(Math.max(0.9, scale * 0.44), targetSize / 155);
      octx.filter = `blur(${radius.toFixed(2)}px)`;
    }
    octx.drawImage(sqC, 0, 0, targetSize, targetSize);
    octx.filter = "none";

    const odata = octx.getImageData(0, 0, targetSize, targetSize);
    const op = odata.data;
    const center = weight === "light" ? 106 : weight === "bold" ? 146 : 126;
    const ramp = 24;
    const lo = center - ramp / 2;
    for (let i = 0; i < op.length; i += 4) {
      const v = op[i];
      const crisp = v <= lo ? 0 : v >= lo + ramp ? 255 : Math.round(((v - lo) / ramp) * 255);
      op[i] = crisp;
      op[i + 1] = crisp;
      op[i + 2] = crisp;
      op[i + 3] = 255;
    }
    octx.putImageData(odata, 0, 0);

    // Release scratch canvases promptly
    rawC.width = 0; sqC.width = 0; cropC.width = 0;
    return outC;
  }

  // Dual-Fallback Tight-Bounding-Box Glyph Detector:
  // Crops probe renders to their tight ink bounding box BEFORE comparing so font-metrics baseline shifts
  // (e.g. textBaseline="middle" shifting fallback YaHei up/down) can NEVER cause false positives!
  const glyphPresenceCache = new Map();

  function cropProbeMask(fontCss, ch) {
    const s = 56;
    const c = document.createElement("canvas");
    c.width = s;
    c.height = s;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, s, s);
    ctx.font = `38px ${fontCss}`;
    ctx.fillStyle = "#000000";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(ch, s / 2, s / 2);
    const d = ctx.getImageData(0, 0, s, s).data;
    let x1 = s, y1 = s, x2 = -1, y2 = -1, ink = 0;
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        if (d[(y * s + x) * 4] < 210) {
          ink++;
          if (x < x1) x1 = x;
          if (x > x2) x2 = x;
          if (y < y1) y1 = y;
          if (y > y2) y2 = y;
        }
      }
    }
    if (ink < 6 || x2 < x1 || y2 < y1) {
      c.width = 0;
      return null;
    }
    const cw = x2 - x1 + 1;
    const chH = y2 - y1 + 1;
    const norm = 24;
    const nc = document.createElement("canvas");
    nc.width = norm;
    nc.height = norm;
    const nctx = nc.getContext("2d", { willReadFrequently: true });
    nctx.fillStyle = "#ffffff";
    nctx.fillRect(0, 0, norm, norm);
    nctx.drawImage(c, x1, y1, cw, chH, 0, 0, norm, norm);
    const nd = nctx.getImageData(0, 0, norm, norm).data;
    const mask = new Uint8Array(norm * norm);
    for (let i = 0, j = 0; i < nd.length; i += 4, j++) {
      mask[j] = nd[i] < 190 ? 1 : 0;
    }
    c.width = 0;
    nc.width = 0;
    return { cw, chH, mask };
  }

  function maskDiffRatio(a, b) {
    if (!a || !b) return 1;
    let diff = 0;
    for (let i = 0; i < a.mask.length; i++) {
      if (a.mask[i] !== b.mask[i]) diff++;
    }
    const ratioDiff = Math.abs(a.cw / Math.max(1, a.chH) - b.cw / Math.max(1, b.chH));
    return diff / a.mask.length + ratioDiff * 0.35;
  }

  function fontHasGlyph(fontFamily, ch) {
    const cacheKey = `${fontFamily}|${ch}`;
    if (glyphPresenceCache.has(cacheKey)) return glyphPresenceCache.get(cacheKey);

    const pSans = cropProbeMask(`"${fontFamily}", sans-serif`, ch);
    const pSerif = cropProbeMask(`"${fontFamily}", serif`, ch);
    if (!pSans || !pSerif) {
      glyphPresenceCache.set(cacheKey, false);
      return false;
    }
    const bSans = cropProbeMask("sans-serif", ch);
    const bSerif = cropProbeMask("serif", ch);

    // If fontFamily truly provides `ch`, both pSans and pSerif render the SAME glyph from fontFamily
    // AND it won't match both system fallback baselines simultaneously.
    const selfDiff = maskDiffRatio(pSans, pSerif);
    const vsSans = maskDiffRatio(pSans, bSans);
    const vsSerif = maskDiffRatio(pSerif, bSerif);

    const present = selfDiff < 0.045 && (vsSans > 0.06 || vsSerif > 0.06);
    if (glyphPresenceCache.size > 4000) glyphPresenceCache.clear();
    glyphPresenceCache.set(cacheKey, present);
    return present;
  }

  function renderFontToCanvas(fontCss, ch, targetSize, weight = "normal", strokeRatio = 0) {
    const outC = document.createElement("canvas");
    outC.width = targetSize;
    outC.height = targetSize;
    const ctx = outC.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetSize, targetSize);

    const fontPx = Math.round(targetSize * 0.76);
    const isItalic = fontCss.startsWith("italic ");
    const cleanCss = isItalic ? fontCss.slice(7) : fontCss;
    const fw = weight === "bold" ? "700" : "400";
    ctx.font = `${isItalic ? "italic " : ""}${fw} ${fontPx}px ${cleanCss}`;
    ctx.fillStyle = "#000000";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const cy = targetSize / 2 + fontPx * 0.04;
    if (strokeRatio > 0) {
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = Math.max(1.2, targetSize * strokeRatio);
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.strokeText(ch, targetSize / 2, cy);
    }
    ctx.fillText(ch, targetSize / 2, cy);

    const d = ctx.getImageData(0, 0, targetSize, targetSize).data;
    let x1 = targetSize, y1 = targetSize, x2 = 0, y2 = 0, ink = 0;
    for (let y = 0; y < targetSize; y++) {
      for (let x = 0; x < targetSize; x++) {
        if (d[(y * targetSize + x) * 4] < 200) {
          ink++;
          if (x < x1) x1 = x;
          if (x > x2) x2 = x;
          if (y < y1) y1 = y;
          if (y > y2) y2 = y;
        }
      }
    }
    if (ink < 16) {
      outC.width = 0;
      return null;
    }

    const cw = x2 - x1 + 1;
    const chH = y2 - y1 + 1;
    const maxDim = Math.max(cw, chH);
    const scale = (targetSize * 0.78) / Math.max(1, maxDim);
    const dw = Math.round(cw * scale);
    const dh = Math.round(chH * scale);

    const finC = document.createElement("canvas");
    finC.width = targetSize;
    finC.height = targetSize;
    const fctx = finC.getContext("2d");
    fctx.fillStyle = "#ffffff";
    fctx.fillRect(0, 0, targetSize, targetSize);
    fctx.imageSmoothingEnabled = true;
    fctx.imageSmoothingQuality = "high";
    fctx.drawImage(outC, x1, y1, cw, chH, Math.floor((targetSize - dw) / 2), Math.floor((targetSize - dh) / 2), dw, dh);
    outC.width = 0;
    return finC;
  }

  async function renderGlyphToCanvas(gid, targetSize = 200, weight = "normal", customStoreMap = {}, onNotify = null, highPriority = false) {
    if (!gid) {
      return renderFontToCanvas('"KaiTi","STKaiti","Kaiti SC",serif', "字", targetSize, weight);
    }

    if (gid.startsWith("ds:")) {
      const [sid, idxChar, code] = gid.slice(3).split("|");
      try {
        const img = await loadAuthenticImage(sid, idxChar, code, highPriority);
        return enhanceImageToCanvas(img, targetSize, weight, false);
      } catch (_) {
        const fb = renderFontToCanvas('"KaiTi","STKaiti","Kaiti SC",serif', idxChar || "字", targetSize, weight);
        if (fb) fb._isFallback = true;
        return fb;
      }
    }

    if (gid.startsWith("custom:")) {
      const dataUrl = customStoreMap[gid]?.dataUrl;
      if (dataUrl) {
        const img = await loadImageUrl(dataUrl, 8000);
        return enhanceImageToCanvas(img, targetSize, weight, true);
      }
    }

    if (gid.startsWith("wf:")) {
      const [mid, ch] = gid.split("|");
      const m = state.masterMap[mid];
      if (m) {
        const orderedCandidates = () => {
          const base = lookupKeys(ch);
          const pref = m.preferTrad ? toTrad(ch) : toSimp(ch);
          return [pref, ...base.filter((k) => k !== pref)].filter(Boolean);
        };
        const getStroke = (id) =>
          id === "wf:jfzsk_seal"
            ? (weight === "light" ? 0.008 : weight === "bold" ? 0.022 : 0.015)
            : 0;

        // 1. Try primary requested WebFont across preferred & variant codepoints
        for (const cand of orderedCandidates()) {
          const ok = await ensureWebFont(mid, cand, onNotify);
          if (ok && fontHasGlyph(m.fontFamily, cand)) {
            const c = renderFontToCanvas(`"${m.fontFamily}"`, cand, targetSize, weight, getStroke(mid));
            if (c) return c;
          }
        }

        // 2. Codex #3 fix: Before falling back to system KaiTi, try script-matched sibling calligraphy WebFonts!
        const siblingMap = {
          "wf:jfzsk_seal": ["wf:lxgw_seal"],
          "wf:lxgw_seal": ["wf:jfzsk_seal"],
          "wf:liujian_cao": ["wf:longcang"],
          "wf:longcang": ["wf:liujian_cao"],
          "wf:dongpo_xingkai": ["wf:dongpo_xingshu", "wf:mashanzheng"],
          "wf:dongpo_xingshu": ["wf:dongpo_xingkai", "wf:zhimang_xing"],
          "wf:zhimang_xing": ["wf:mashanzheng", "wf:dongpo_xingkai"],
          "wf:mashanzheng": ["wf:dongpo_xingkai", "wf:zhimang_xing"],
        };
        for (const sibId of siblingMap[mid] || []) {
          const sib = state.masterMap[sibId];
          if (!sib || sib.sourceType !== "webfont") continue;
          const sibPref = sib.preferTrad ? toTrad(ch) : toSimp(ch);
          const sibCands = [sibPref, ...lookupKeys(ch).filter((k) => k !== sibPref)].filter(Boolean);
          for (const cand of sibCands) {
            const ok = await ensureWebFont(sibId, cand, null);
            if (ok && fontHasGlyph(sib.fontFamily, cand)) {
              const c = renderFontToCanvas(`"${sib.fontFamily}"`, cand, targetSize, weight, getStroke(sibId));
              if (c) {
                c._isFallback = true;
                c._fallbackLabel = sib.name;
                return c;
              }
            }
          }
        }

        const fb = renderFontToCanvas('"KaiTi","STKaiti","Kaiti SC",serif', ch, targetSize, weight);
        if (fb) {
          fb._isFallback = true;
          fb._fallbackLabel = "楷体兜底";
        }
        return fb;
      }
    }

    if (gid.startsWith("sys:latin_")) {
      const [kind, ch] = gid.split("|");
      const fontCss =
        kind === "sys:latin_brush"
          ? '"Segoe Script","Brush Script MT","Snell Roundhand","Apple Chancery",cursive'
          : kind === "sys:latin_italic"
          ? 'italic "Georgia","Times New Roman","Palatino Linotype",serif'
          : '"Georgia","Times New Roman","Palatino Linotype",serif';
      const wMode = kind === "sys:latin_brush" ? weight : "bold";
      return renderFontToCanvas(fontCss, ch, targetSize, wMode) || renderFontToCanvas("serif", ch, targetSize, "bold");
    }

    if (gid.startsWith("sys:")) {
      const [, ch] = gid.split("|");
      return (
        renderFontToCanvas('"STXingkai","KaiTi","STKaiti","Kaiti SC","Songti SC",serif', ch, targetSize, weight) ||
        renderFontToCanvas("serif", ch, targetSize, weight)
      );
    }

    return renderFontToCanvas('"KaiTi","STKaiti",serif', gid.slice(0, 1) || "字", targetSize, weight);
  }

  function renderGlyphDataUrl(gid, size = 200, weight = "normal", customStoreMap = {}, onNotify = null, highPriority = false) {
    const key = `${gid}|${size}|${weight}`;
    if (!gid.startsWith("custom:")) {
      const hit = lruGet(state.enhancedCache, key);
      if (hit) return Promise.resolve({ url: hit, fallback: false });
      if (state.inFlightRenders.has(key)) return state.inFlightRenders.get(key);
    }

    const p = (async () => {
      const canvas = await renderGlyphToCanvas(gid, size, weight, customStoreMap, onNotify, highPriority);
      const isFallback = Boolean(canvas?._isFallback);
      const fallbackLabel = canvas?._fallbackLabel || "";
      const url = canvas.toDataURL("image/png");
      canvas.width = 0;
      canvas.height = 0;
      if (!gid.startsWith("custom:") && !isFallback) {
        lruSet(state.enhancedCache, key, url, MAX_ENHANCED_CACHE);
      }
      return { url, fallback: isFallback, fallbackLabel };
    })().finally(() => {
      state.inFlightRenders.delete(key);
    });

    if (!gid.startsWith("custom:")) state.inFlightRenders.set(key, p);
    return p;
  }

  // ==================== Work Slots, A4 Print & 300 DPI PDF ====================
  function extractWorkSlots(work, customList = []) {
    const slots = [];
    const masterId = work.masterId || "ds:0";
    const selections = work.selections || {};
    const charCounts = {};

    const addPart = (part, partName, text) => {
      const clean = (text || "").replace(/\s+/g, "");
      const arr = [...clean];
      let pos = 0;
      for (let i = 0; i < arr.length; i++) {
        const ch = arr[i];
        // Keep Han ideographs (incl. CJK Ext-A/B/C surrogate pairs) and ASCII letters (A-Z / a-z); strip punctuation, digits, emojis
        if (!/[\p{Script=Han}A-Za-z]/u.test(ch)) continue;
        pos++;
        const occ = charCounts[ch] || 0;
        charCounts[ch] = occ + 1;
        const slotKey = `${part}:${i}`;
        const gid = selections[slotKey] || pickDefaultGlyph(ch, masterId, occ, customList);
        slots.push({
          workId: work.id,
          workTitle: work.title,
          part,
          partName,
          partPos: pos,
          slotKey,
          char: ch,
          gid,
        });
      }
    };

    if (work.format === "couplet") {
      addPart("upper", "上", work.upper || "");
      addPart("lower", "下", work.lower || "");
      addPart("banner", "横", work.banner || "");
    } else {
      const lines = Array.isArray(work.lines)
        ? work.lines
        : String(work.text || "").split(/\r?\n/).filter((l) => l.trim());
      lines.forEach((line, li) => addPart(`line${li}`, `行${li + 1}`, line));
    }
    return slots;
  }

  function computePrintPlan(works, printSettings, customList = []) {
    const ps = {
      cell_mm: 92,
      margin_mm: 7,
      gap_mm: 2,
      orientation: "auto",
      grid_style: "mi",
      pack_mode: "per_work",
      ink_weight: "normal",
      ink_mode: "black",
      show_labels: true,
      selected_work_ids: works.map((w) => w.id),
      ...printSettings,
    };

    const cellMm = Math.max(40, Math.min(185, Number(ps.cell_mm) || 92));
    const marginMm = Math.max(4, Math.min(20, Number(ps.margin_mm) || 7));
    const gapMm = Math.max(0, Math.min(12, Number(ps.gap_mm) || 2));

    const fit = (pw, ph) => {
      const cols = Math.max(1, Math.floor((pw - 2 * marginMm + gapMm + 1e-6) / (cellMm + gapMm)));
      const rows = Math.max(1, Math.floor((ph - 2 * marginMm + gapMm + 1e-6) / (cellMm + gapMm)));
      return { pw, ph, cols, rows, cap: cols * rows };
    };

    const pFit = fit(210, 297);
    const lFit = fit(297, 210);
    let chosen, resolvedOrient;
    if (ps.orientation === "portrait") { chosen = pFit; resolvedOrient = "portrait"; }
    else if (ps.orientation === "landscape") { chosen = lFit; resolvedOrient = "landscape"; }
    else if (lFit.cap > pFit.cap) { chosen = lFit; resolvedOrient = "landscape"; }
    else { chosen = pFit; resolvedOrient = "portrait"; }

    const effCellMm = Math.min(cellMm, Math.min(chosen.pw - 2 * marginMm, chosen.ph - 2 * marginMm));
    const selSet = new Set(ps.selected_work_ids || works.map((w) => w.id));
    const activeWorks = works.filter((w) => selSet.has(w.id));

    const workStreams = activeWorks.map((w, wi) => {
      const slots = extractWorkSlots(w, customList).map((s) => ({
        ...s,
        tag: activeWorks.length > 1 ? `作${wi + 1}·${s.partName}${s.partPos}` : `${s.partName}${s.partPos}`,
      }));
      return { work: w, items: slots };
    });

    const pages = [];
    const perPage = chosen.cap;

    if (ps.pack_mode === "per_work") {
      for (const { work, items } of workStreams) {
        for (let i = 0; i < items.length; i += perPage) {
          pages.push({ subtitle: work.title, items: items.slice(i, i + perPage) });
        }
      }
    } else if (ps.pack_mode === "dedup") {
      const map = new Map();
      const deduped = [];
      for (const { items } of workStreams) {
        for (const it of items) {
          if (!map.has(it.gid)) {
            const entry = { char: it.char, gid: it.gid, tags: [it.tag] };
            map.set(it.gid, entry);
            deduped.push(entry);
          } else {
            map.get(it.gid).tags.push(it.tag);
          }
        }
      }
      const flat = deduped.map((e) => ({
        char: e.char,
        gid: e.gid,
        tag: e.tags.slice(0, 2).join("/") + (e.tags.length > 2 ? ` 等${e.tags.length}处` : ""),
      }));
      for (let i = 0; i < flat.length; i += perPage) {
        pages.push({ subtitle: "去重省纸精练版", items: flat.slice(i, i + perPage) });
      }
    } else {
      const flat = workStreams.flatMap((x) => x.items);
      for (let i = 0; i < flat.length; i += perPage) {
        pages.push({ subtitle: "紧密连排打印版", items: flat.slice(i, i + perPage) });
      }
    }

    const totalRaw = workStreams.reduce((a, b) => a + b.items.length, 0);
    const totalPlaced = pages.reduce((a, b) => a + b.items.length, 0);
    const fullUtil = Math.min(100, ((perPage * effCellMm * effCellMm) / (chosen.pw * chosen.ph)) * 100);
    const avgUtil = pages.length
      ? Math.min(100, ((totalPlaced * effCellMm * effCellMm) / (pages.length * chosen.pw * chosen.ph)) * 100)
      : 0;

    return {
      settings: { ...ps, cell_mm: effCellMm, margin_mm: marginMm, gap_mm: gapMm, orientation: resolvedOrient },
      page_w_mm: chosen.pw,
      page_h_mm: chosen.ph,
      cols: chosen.cols,
      rows: chosen.rows,
      per_page: perPage,
      total_raw_chars: totalRaw,
      total_placed_chars: totalPlaced,
      total_pages: pages.length,
      full_page_util_pct: Number(fullUtil.toFixed(1)),
      avg_util_pct: Number(avgUtil.toFixed(1)),
      pages,
    };
  }

  function drawGuide(ctx, x0, y0, side, style, dpi) {
    if (style === "none") return;
    const bw = Math.max(1, dpi / 150);
    const gw = Math.max(1, dpi / 240);
    const dash = Math.max(4, dpi / 24);

    ctx.save();
    ctx.strokeStyle = "#969696";
    ctx.lineWidth = bw;
    ctx.setLineDash([]);
    ctx.strokeRect(x0, y0, side, side);

    if (style !== "box") {
      ctx.strokeStyle = "#b8b8b8";
      ctx.lineWidth = gw;
      ctx.setLineDash([dash, dash * 0.85]);
      ctx.beginPath();
      if (style === "tian" || style === "mi") {
        ctx.moveTo(x0 + side / 2, y0); ctx.lineTo(x0 + side / 2, y0 + side);
        ctx.moveTo(x0, y0 + side / 2); ctx.lineTo(x0 + side, y0 + side / 2);
      }
      if (style === "mi") {
        ctx.moveTo(x0, y0); ctx.lineTo(x0 + side, y0 + side);
        ctx.moveTo(x0 + side, y0); ctx.lineTo(x0, y0 + side);
      } else if (style === "jiu") {
        for (const k of [1, 2]) {
          const d = (side * k) / 3;
          ctx.moveTo(x0 + d, y0); ctx.lineTo(x0 + d, y0 + side);
          ctx.moveTo(x0, y0 + d); ctx.lineTo(x0 + side, y0 + d);
        }
      } else if (style === "hui") {
        const iw = side * 0.56, ih = side * 0.72;
        ctx.strokeRect(x0 + (side - iw) / 2, y0 + (side - ih) / 2, iw, ih);
        ctx.moveTo(x0 + side / 2, y0); ctx.lineTo(x0 + side / 2, y0 + side);
        ctx.moveTo(x0, y0 + side / 2); ctx.lineTo(x0 + side, y0 + side / 2);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  function tintGlyphCanvas(srcCanvas, inkMode = "black") {
    if (!inkMode || inkMode === "black") return srcCanvas;
    const c = document.createElement("canvas");
    c.width = srcCanvas.width;
    c.height = srcCanvas.height;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(srcCanvas, 0, 0);
    const id = ctx.getImageData(0, 0, c.width, c.height);
    const d = id.data;
    if (inkMode === "trace_gray") {
      for (let i = 0; i < d.length; i += 4) {
        const v = Math.round(255 - (255 - d[i]) * 0.30);
        d[i] = v; d[i + 1] = v; d[i + 2] = v;
      }
    } else if (inkMode === "trace_red") {
      for (let i = 0; i < d.length; i += 4) {
        const t = (255 - d[i]) / 255;
        d[i] = Math.round(255 - t * 37);
        d[i + 1] = Math.round(255 - t * 135);
        d[i + 2] = Math.round(255 - t * 145);
      }
    } else if (inkMode === "overlay_red") {
      for (let i = 0; i < d.length; i += 4) {
        const ink = 255 - d[i];
        d[i] = 217; d[i + 1] = 48; d[i + 2] = 37; d[i + 3] = ink;
      }
    }
    ctx.putImageData(id, 0, 0);
    return c;
  }

  async function extractUserPhotoOverlay(dataUrl, size = 600) {
    const img = await loadImageUrl(dataUrl, 10000);
    const bw = enhanceImageToCanvas(img, size, "normal", true);
    const red = tintGlyphCanvas(bw, "overlay_red");
    const out = red.toDataURL("image/png");
    bw.width = 0; red.width = 0;
    return out;
  }

  async function renderA4PageCanvas(plan, pageIdx, dpi = 300, customStoreMap = {}) {
    const s = plan.settings;
    const inkMode = s.ink_mode || "black";
    const pxPerMm = dpi / 25.4;
    const pw = Math.round(plan.page_w_mm * pxPerMm);
    const ph = Math.round(plan.page_h_mm * pxPerMm);
    const cellPx = Math.round(s.cell_mm * pxPerMm);
    const gapPx = Math.round(s.gap_mm * pxPerMm);
    const marginPx = Math.round(s.margin_mm * pxPerMm);

    const gridW = plan.cols * cellPx + (plan.cols - 1) * gapPx;
    const gridH = plan.rows * cellPx + (plan.rows - 1) * gapPx;
    const ox = Math.floor((pw - gridW) / 2);
    const idealY = Math.floor((ph - gridH) / 2);
    const footerReserve = Math.max(Math.round(3.5 * pxPerMm), Math.round(dpi * 0.14));
    const oy =
      ph - (idealY + gridH) < footerReserve + marginPx * 0.5
        ? Math.max(Math.round(marginPx * 0.75), ph - gridH - footerReserve - Math.round(marginPx * 0.5))
        : idealY;

    const canvas = document.createElement("canvas");
    canvas.width = pw;
    canvas.height = ph;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, pw, ph);

    const items = plan.pages[pageIdx]?.items || [];
    const renderedGlyphs = await Promise.all(
      items.map(async (it) => {
        const raw = await renderGlyphToCanvas(it.gid, cellPx, s.ink_weight, customStoreMap);
        const tinted = tintGlyphCanvas(raw, inkMode);
        if (tinted !== raw) raw.width = 0;
        return tinted;
      })
    );

    const labelPx = Math.max(11, Math.round(dpi * 0.095));
    const padLbl = Math.max(4, Math.round(dpi * 0.04));

    items.forEach((it, i) => {
      const r = Math.floor(i / plan.cols);
      const c = i % plan.cols;
      const x0 = ox + c * (cellPx + gapPx);
      const y0 = oy + r * (cellPx + gapPx);

      drawGuide(ctx, x0, y0, cellPx, s.grid_style, dpi);
      ctx.save();
      ctx.globalCompositeOperation = "multiply";
      ctx.drawImage(renderedGlyphs[i], x0, y0, cellPx, cellPx);
      ctx.restore();
      renderedGlyphs[i].width = 0;

      if (s.show_labels) {
        ctx.save();
        ctx.font = `${labelPx}px "PingFang SC","Microsoft YaHei",sans-serif`;
        ctx.fillStyle = "#888888";
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.fillText(`${it.tag} ${it.char}`, x0 + padLbl, y0 + padLbl);
        ctx.restore();
      }
    });

    const footPx = Math.max(10, Math.round(dpi * 0.082));
    const footTxt = `第 ${pageIdx + 1} / ${plan.total_pages} 页 · 每格 ${(s.cell_mm / 10).toFixed(1)}×${(s.cell_mm / 10).toFixed(1)} cm · 打印请选100%实际大小`;
    ctx.save();
    ctx.font = `${footPx}px "PingFang SC","Microsoft YaHei",sans-serif`;
    ctx.fillStyle = "#909090";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const fy = Math.min(ph - footPx - Math.max(4, Math.round(dpi * 0.04)), oy + gridH + Math.max(3, Math.round(dpi * 0.03)));
    ctx.fillText(footTxt, pw / 2, fy);
    ctx.restore();

    return canvas;
  }

  async function exportA4PdfBlob(plan, customStoreMap = {}, onProgress = null, shouldCancel = null) {
    const encoder = new TextEncoder();
    const parts = [];
    const offsets = [0];
    let byteLen = 0;

    const pushBytes = (u8) => { parts.push(u8); byteLen += u8.length; };
    const pushStr = (s) => pushBytes(encoder.encode(s));

    const addObj = (id, bodyStr, binaryStream = null) => {
      offsets[id] = byteLen;
      if (binaryStream) {
        pushStr(`${id} 0 obj\n${bodyStr}\nstream\n`);
        pushBytes(binaryStream);
        pushStr(`\nendstream\nendobj\n`);
      } else {
        pushStr(`${id} 0 obj\n${bodyStr}\nendobj\n`);
      }
    };

    pushStr("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n");
    const n = plan.total_pages;
    const isLand = plan.settings.orientation === "landscape";
    const ptW = isLand ? 841.89 : 595.28;
    const ptH = isLand ? 595.28 : 841.89;
    const pageIds = [];
    for (let i = 0; i < n; i++) pageIds.push(3 + 3 * i);

    addObj(1, `<< /Type /Catalog /Pages 2 0 R >>`);
    addObj(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${n} >>`);

    for (let i = 0; i < n; i++) {
      if (shouldCancel && shouldCancel()) throw new Error("CANCELLED");
      if (onProgress) onProgress(i + 1, n);
      const canvas = await renderA4PageCanvas(plan, i, 300, customStoreMap);
      if (shouldCancel && shouldCancel()) {
        canvas.width = 0;
        canvas.height = 0;
        throw new Error("CANCELLED");
      }
      const cw = canvas.width, ch = canvas.height;
      const jpgBlob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.92));
      canvas.width = 0; canvas.height = 0;
      if (shouldCancel && shouldCancel()) throw new Error("CANCELLED");
      const jpgU8 = new Uint8Array(await jpgBlob.arrayBuffer());
      if (shouldCancel && shouldCancel()) throw new Error("CANCELLED");

      const pageObjId = 3 + 3 * i;
      const contentObjId = 4 + 3 * i;
      const imgObjId = 5 + 3 * i;
      const contentStr = `q\n${ptW.toFixed(2)} 0 0 ${ptH.toFixed(2)} 0 0 cm\n/Im0 Do\nQ\n`;
      addObj(
        pageObjId,
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ptW.toFixed(2)} ${ptH.toFixed(2)}] /Resources << /XObject << /Im0 ${imgObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>`
      );
      addObj(contentObjId, `<< /Length ${contentStr.length} >>\nstream\n${contentStr}endstream`);
      addObj(
        imgObjId,
        `<< /Type /XObject /Subtype /Image /Width ${cw} /Height ${ch} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpgU8.length} >>`,
        jpgU8
      );
    }

    const totalObjs = 2 + 3 * n;
    const xrefPos = byteLen;
    pushStr(`xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n`);
    for (let id = 1; id <= totalObjs; id++) {
      pushStr(String(offsets[id]).padStart(10, "0") + " 00000 n \n");
    }
    pushStr(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
    if (shouldCancel && shouldCancel()) throw new Error("CANCELLED");
    return new Blob(parts, { type: "application/pdf" });
  }

  return {
    state,
    loadCoreBoot,
    ensureMasterShard,
    ensureCharBucket,
    ensureWorkShards,
    ensureMasterworks,
    ensureRoadmap,
    loadIssuesSnapshot,
    toSimp,
    toTrad,
    lookupKeys,
    getHomographTip,
    getMasterById,
    getVariantsForMaster,
    getAllVariantsForChar,
    pickDefaultGlyph,
    computeWorkCoverage,
    describeGlyph,
    ensureWebFont,
    renderGlyphToCanvas,
    renderGlyphDataUrl,
    extractUserPhotoOverlay,
    extractWorkSlots,
    computePrintPlan,
    renderA4PageCanvas,
    exportA4PdfBlob,
  };
})();
