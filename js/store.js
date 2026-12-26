/**
 * MoYun Calligraphy Store v3
 * - Honest boolean storage writes (zero silent data loss on quota full)
 * - Auto-updating built-in showcase across devices on normal refresh (never overwrites user works!)
 * - Scheme A verifiable sync package with smart ID/content deduplication & custom glyph bundling
 * - Smart batch multi-couplet parser
 */

window.MoYunStore = (() => {
  const GITHUB_OWNER = "prince-7777";
  const GITHUB_REPO = "moyun-calligraphy";

  const KEY_WORKS = "moyun_works_v1";
  const KEY_BUILTIN_VER = "moyun_builtin_ver_v1";
  const KEY_PRINT = "moyun_print_v1";
  const KEY_CUSTOM = "moyun_custom_v1";
  const KEY_WISHES = "moyun_local_wishes_v1";
  const KEY_VOTES = "moyun_roadmap_votes_v1";
  const KEY_ISSUES_CACHE = "moyun_issues_cache_v1";
  const KEY_COMPARE_MASTERS = "moyun_compare_masters_v1";

  const BUILTIN_VERSION = 2;

  const DEFAULT_WORKS = [
    {
      id: "demo_c1",
      isBuiltin: true,
      title: "赵孟頫行楷 · 天增岁月",
      format: "couplet",
      masterId: "ds:0",
      upper: "天增岁月人增寿",
      lower: "春满乾坤福满门",
      banner: "万象更新",
      signature: "元·赵孟頫三门记",
      selections: {},
    },
    {
      id: "demo_c2",
      isBuiltin: true,
      title: "王羲之行书 · 爆竹迎春",
      format: "couplet",
      masterId: "ds:9",
      upper: "爆竹声中辞旧岁",
      lower: "梅花香里报新春",
      banner: "辞旧迎新",
      signature: "晋·王羲之圣教序",
      selections: {},
    },
    {
      id: "demo_c3",
      isBuiltin: true,
      title: "颜真卿唐楷 · 一帆风顺",
      format: "couplet",
      masterId: "ds:1",
      upper: "一帆风顺年年好",
      lower: "万事如意步步高",
      banner: "吉星高照",
      signature: "唐·颜真卿多宝塔",
      selections: {},
    },
    {
      id: "demo_c4",
      isBuiltin: true,
      title: "邓石如隶书 · 五湖四海",
      format: "couplet",
      masterId: "ds:16",
      upper: "五湖四海皆春色",
      lower: "万水千山尽得辉",
      banner: "万象更新",
      signature: "清·邓石如隶书",
      selections: {},
    },
    {
      id: "demo_c5",
      isBuiltin: true,
      title: "草书体验 · 龙腾虎跃",
      format: "couplet",
      masterId: "wf:liujian_cao",
      upper: "龙腾虎跃人间景",
      lower: "鸟语花香天地春",
      banner: "春意盎然",
      signature: "开源草书体验",
      selections: {},
    },
    {
      id: "demo_c6",
      isBuiltin: true,
      title: "中山王篆 · 三阳开泰",
      format: "couplet",
      masterId: "wf:jfzsk_seal",
      upper: "天泰地泰三阳泰",
      lower: "人和家和万事和",
      banner: "吉祥如意",
      signature: "战国中山王篆",
      selections: {},
    },
  ];

  // Exact legacy demo records so migration ONLY replaces truly untouched demos
  // (Codex #1 fix: checks title, masterId, signature, text, and selections!)
  const LEGACY_EXACT_DEMOS = [
    { id: "demo_c1", title: "经典春联 · 天增岁月", masterId: "ds:0", upper: "天增岁月人增寿", lower: "春满乾坤福满门", banner: "万象更新", signature: "丙午新春 · 墨韵社集字" },
    { id: "demo_c2", title: "书房雅联 · 淡泊明志", masterId: "ds:0", upper: "非淡泊无以明志", lower: "非宁静无以致远", banner: "宁静致远", signature: "书房自勉" },
    { id: "demo_c3", title: "行书春联 · 爆竹迎春", masterId: "ds:9", upper: "爆竹声中辞旧岁", lower: "梅花香里报新春", banner: "辞旧迎新", signature: "集王羲之圣教序" },
    { id: "demo_c1", title: "赵孟頫行楷 · 天增岁月", masterId: "ds:0", upper: "天增岁月人增寿", lower: "春满乾坤福满门", banner: "万象更新", signature: "元·赵孟頫三门记" },
    { id: "demo_c2", title: "王羲之行书 · 爆竹迎春", masterId: "ds:9", upper: "爆竹声中辞旧岁", lower: "梅花香里报新春", banner: "辞旧迎新", signature: "晋·王羲之圣教序" },
    { id: "demo_c3", title: "颜真卿唐楷 · 一帆风顺", masterId: "ds:1", upper: "一帆风顺年年好", lower: "万事如意步步高", banner: "吉星高照", signature: "唐·颜真卿多宝塔" },
    { id: "demo_c4", title: "邓石如隶书 · 五湖四海", masterId: "ds:16", upper: "五湖四海皆春色", lower: "万水千山尽得辉", banner: "万象更新", signature: "清·邓石如隶书" },
    { id: "demo_c5", title: "草书体验 · 龙腾虎跃", masterId: "wf:liujian_cao", upper: "龙腾虎跃人间景", lower: "鸟语花香天地春", banner: "春意盎然", signature: "开源草书体验" },
    { id: "demo_c6", title: "中山王篆 · 三阳开泰", masterId: "wf:jfzsk_seal", upper: "天泰地泰三阳泰", lower: "人和家和万事和", banner: "吉庆平安", signature: "战国中山王篆" },
    { id: "demo_c6", title: "中山王篆 · 三阳开泰", masterId: "wf:jfzsk_seal", upper: "天泰地泰三阳泰", lower: "人和家和万事和", banner: "吉祥如意", signature: "战国中山王篆" },
  ];

  const DEFAULT_PRINT = {
    cell_mm: 92,
    margin_mm: 7,
    gap_mm: 2,
    orientation: "auto",
    grid_style: "mi",
    pack_mode: "per_work",
    ink_weight: "normal",
    ink_mode: "black",
    show_labels: true,
    selected_work_ids: null,
  };

  function safeParse(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch (_) {
      return fallback;
    }
  }

  function safeWrite(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
      return true;
    } catch (_) {
      return false;
    }
  }

  function isUnmodifiedBuiltinWork(w) {
    if (!w || !String(w.id || "").startsWith("demo_")) return false;
    if (w.isBuiltin === false) return false;
    if (Object.keys(w.selections || {}).length > 0) return false;
    if (w.isBuiltin === true) return true;
    // Legacy works without isBuiltin flag: verify EVERY editable field matches an exact legacy default!
    return LEGACY_EXACT_DEMOS.some(
      (d) =>
        d.id === w.id &&
        d.title === (w.title || "") &&
        d.masterId === (w.masterId || "ds:0") &&
        (w.format || "couplet") === "couplet" &&
        d.upper === (w.upper || "") &&
        d.lower === (w.lower || "") &&
        d.banner === (w.banner || "") &&
        d.signature === (w.signature || "")
    );
  }

  function loadWorks() {
    const arr = safeParse(KEY_WORKS, null);
    const savedVer = Number(safeParse(KEY_BUILTIN_VER, 0)) || 0;

    if (!Array.isArray(arr) || arr.length === 0) {
      const init = JSON.parse(JSON.stringify(DEFAULT_WORKS));
      if (safeWrite(KEY_WORKS, init)) {
        safeWrite(KEY_BUILTIN_VER, BUILTIN_VERSION);
      }
      return init;
    }

    // Auto-refresh unmodified built-in showcase on normal refresh so PC / iPad / Phone stay aligned,
    // while strictly preserving 100% of user-created or user-edited works!
    // (Codex #5 fix: only advance KEY_BUILTIN_VER when KEY_WORKS write succeeds!)
    if (savedVer < BUILTIN_VERSION) {
      const userWorks = arr.filter((w) => !isUnmodifiedBuiltinWork(w));
      const userIds = new Set(userWorks.map((w) => w.id));
      const freshBuiltins = JSON.parse(JSON.stringify(DEFAULT_WORKS)).filter((b) => !userIds.has(b.id));
      const merged = [...userWorks, ...freshBuiltins];
      if (safeWrite(KEY_WORKS, merged)) {
        safeWrite(KEY_BUILTIN_VER, BUILTIN_VERSION);
      }
      return merged;
    }

    return arr;
  }

  function markWorkUserOwned(work) {
    if (work && work.isBuiltin) {
      work.isBuiltin = false;
    }
  }

  function saveWorks(works) {
    return safeWrite(KEY_WORKS, works);
  }

  function loadPrintSettings(works) {
    const ps = { ...DEFAULT_PRINT, ...(safeParse(KEY_PRINT, {}) || {}) };
    const validIds = new Set(works.map((w) => w.id));
    if (!Array.isArray(ps.selected_work_ids)) {
      ps.selected_work_ids = works.map((w) => w.id);
    } else {
      ps.selected_work_ids = ps.selected_work_ids.filter((id) => validIds.has(id));
    }
    return ps;
  }

  function savePrintSettings(ps) {
    return safeWrite(KEY_PRINT, ps);
  }

  function loadCustomGlyphs() {
    return safeParse(KEY_CUSTOM, {});
  }

  function saveCustomGlyph(char, dataUrl) {
    const map = loadCustomGlyphs();
    const id = `custom:${Date.now().toString(36)}`;
    const item = { id, char, label: "自定义传图", dataUrl, createdAt: Date.now() };
    map[id] = item;
    if (!safeWrite(KEY_CUSTOM, map)) {
      return { ok: false, error: "浏览器本地存储空间已满，请先导出备份或清理旧自定义图片后重试" };
    }
    return { ok: true, item };
  }

  function mergeCustomGlyphs(incomingMap) {
    if (!incomingMap || typeof incomingMap !== "object") return { ok: true, count: 0 };
    const map = loadCustomGlyphs();
    let count = 0;
    for (const [k, v] of Object.entries(incomingMap)) {
      if (k.startsWith("custom:") && v && v.dataUrl && !map[k]) {
        map[k] = v;
        count++;
      }
    }
    if (count > 0 && !safeWrite(KEY_CUSTOM, map)) {
      return { ok: false, count: 0 };
    }
    return { ok: true, count };
  }

  function loadLocalWishes() {
    return safeParse(KEY_WISHES, []);
  }

  function saveLocalWishes(list) {
    return safeWrite(KEY_WISHES, list);
  }

  function loadVotedIds() {
    return new Set(safeParse(KEY_VOTES, []));
  }

  function toggleVote(id) {
    const s = loadVotedIds();
    if (s.has(id)) s.delete(id);
    else s.add(id);
    safeWrite(KEY_VOTES, [...s]);
    return s.has(id);
  }

  function loadCompareMasters() {
    const arr = safeParse(KEY_COMPARE_MASTERS, null);
    if (Array.isArray(arr) && arr.length === 3 && arr.every((x) => typeof x === "string" && x)) {
      return arr;
    }
    // Default trio: 赵孟頫 (ds:0), 王羲之 (ds:9), 米芾 (ds:10)
    return ["ds:0", "ds:9", "ds:10"];
  }

  function saveCompareMasters(ids) {
    return safeWrite(KEY_COMPARE_MASTERS, ids);
  }

  function loadCachedLiveIssues(ttlMs = 15 * 60 * 1000) {
    const obj = safeParse(KEY_ISSUES_CACHE, null);
    if (!obj || !Array.isArray(obj.issues)) return null;
    if (Date.now() - (obj.ts || 0) > ttlMs) return null;
    return obj.issues;
  }

  function saveCachedLiveIssues(issues) {
    return safeWrite(KEY_ISSUES_CACHE, { ts: Date.now(), issues });
  }

  // ==================== Content Fingerprint & Safe Merge Dedup ====================
  // Codex #2 & #6 fixes:
  // - Match by exact ID first; ONLY deduplicate by full exact snapshot (title + signature + text + master + selections)
  //   so two distinct user variants of the same couplet with different titles/glyphs NEVER overwrite each other!
  // - Preserve original order [A, B, C] when importing multiple new works instead of reversing to [C, B, A].
  function exactWorkSignature(w) {
    const body = w.format === "couplet"
      ? `${w.upper || ""}|${w.lower || ""}|${w.banner || ""}`
      : (Array.isArray(w.lines) ? w.lines.join("\n") : (w.text || ""));
    const sels = Object.entries(w.selections || {}).sort(([a], [b]) => a.localeCompare(b));
    return JSON.stringify([w.title || "", w.format || "couplet", w.masterId || "ds:0", body, w.signature || "", sels]);
  }

  function mergeImportedWorks(existingWorks, incomingWorks) {
    const result = [...existingWorks];
    const newlyAdded = [];
    let added = 0;
    let updated = 0;
    let firstId = null;

    for (const inc of incomingWorks) {
      const clean = { ...inc, isBuiltin: false };
      const idxById = clean.id ? result.findIndex((w) => w.id === clean.id) : -1;
      const idxExact = idxById < 0 ? result.findIndex((w) => exactWorkSignature(w) === exactWorkSignature(clean)) : -1;
      const matchIdx = idxById >= 0 ? idxById : idxExact;

      if (matchIdx >= 0) {
        const keepId = result[matchIdx].id;
        result[matchIdx] = { ...result[matchIdx], ...clean, id: keepId, isBuiltin: false };
        updated++;
        if (!firstId) firstId = keepId;
      } else {
        const newId = clean.id || ("imp_" + Date.now().toString(36) + "_" + added);
        // Also avoid duplicate IDs inside the same incoming bundle
        const dupInNew = newlyAdded.findIndex((w) => w.id === newId);
        if (dupInNew >= 0) {
          newlyAdded[dupInNew] = { ...clean, id: newId };
          updated++;
        } else {
          newlyAdded.push({ ...clean, id: newId });
          added++;
        }
        if (!firstId) firstId = newId;
      }
    }
    return { works: [...newlyAdded, ...result], added, updated, firstId };
  }

  // ==================== Cross-Device Share URL & Custom Glyph Warning ====================
  function encodeShareWork(work) {
    const sels = work.selections || {};
    let customCount = 0;
    const cleanSels = {};
    for (const [k, v] of Object.entries(sels)) {
      if (String(v).startsWith("custom:")) customCount++;
      else cleanSels[k] = v;
    }
    const compact = {
      i: work.id || "",
      t: work.title || "",
      f: work.format || "couplet",
      m: work.masterId || "ds:0",
      u: work.upper || "",
      l: work.lower || "",
      b: work.banner || "",
      x: Array.isArray(work.lines) ? work.lines.join("\n") : (work.text || ""),
      g: work.signature || "",
      s: cleanSels,
    };
    const json = JSON.stringify(compact);
    const bytes = new TextEncoder().encode(json);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const b64 = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const base = window.location.href.split("#")[0];
    const url = `${base}#share=${b64}`;
    return { url, customCount, tooLong: url.length > 1800 };
  }

  function tryDecodeShareHash() {
    const hash = window.location.hash || "";
    if (!hash.startsWith("#share=")) return null;
    try {
      let b64 = hash.slice(7).replace(/-/g, "+").replace(/_/g, "/");
      while (b64.length % 4) b64 += "=";
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const compact = JSON.parse(new TextDecoder().decode(bytes));
      return {
        id: compact.i || ("shared_" + Date.now().toString(36)),
        isBuiltin: false,
        title: compact.t || "导入分享作品",
        format: compact.f || "couplet",
        masterId: compact.m || "ds:0",
        upper: compact.u || "",
        lower: compact.l || "",
        banner: compact.b || "",
        lines: compact.x ? compact.x.split("\n").filter(Boolean) : undefined,
        text: compact.x || "",
        signature: compact.g || "",
        selections: compact.s || {},
      };
    } catch (_) {
      return null;
    }
  }

  // ==================== Scheme A Sync Package Export/Import ====================
  function exportWorksBundle(works, customMap = null) {
    const referencedCustom = {};
    if (customMap) {
      for (const w of works) {
        for (const gid of Object.values(w.selections || {})) {
          if (String(gid).startsWith("custom:") && customMap[gid]) {
            referencedCustom[gid] = customMap[gid];
          }
        }
      }
    }
    return JSON.stringify(
      {
        version: 3,
        app: "MoYun Calligraphy",
        exportedAt: new Date().toISOString(),
        works,
        customGlyphs: referencedCustom,
      },
      null,
      2
    );
  }

  function parseImportedBundle(rawText) {
    if (rawText.length > 8 * 1024 * 1024) {
      throw new Error("同步包文件超过 8MB 上限，无法导入");
    }
    const data = JSON.parse(rawText);
    const list = Array.isArray(data) ? data : Array.isArray(data.works) ? data.works : null;
    if (!list || !list.length) throw new Error("文件格式不正确，未找到作品列表");
    const works = list.slice(0, 100).map((w, i) => ({
      id: typeof w.id === "string" && w.id ? w.id.slice(0, 64) : ("imp_" + Date.now().toString(36) + "_" + i),
      isBuiltin: false,
      title: String(w.title || `导入作品 ${i + 1}`).slice(0, 40),
      format: w.format || (w.upper || w.lower ? "couplet" : "poem"),
      masterId: w.masterId || "ds:0",
      upper: String(w.upper || "").slice(0, 40),
      lower: String(w.lower || "").slice(0, 40),
      banner: String(w.banner || "").slice(0, 20),
      lines: Array.isArray(w.lines)
        ? w.lines.slice(0, 80).map((l) => String(l).slice(0, 80))
        : w.text
        ? String(w.text).split(/\r?\n/).filter(Boolean).slice(0, 80)
        : undefined,
      text: w.text ? String(w.text).slice(0, 3000) : (Array.isArray(w.lines) ? w.lines.join("\n").slice(0, 3000) : ""),
      signature: String(w.signature || "").slice(0, 40),
      selections: w.selections && typeof w.selections === "object" ? w.selections : {},
    }));
    const customGlyphs = data.customGlyphs && typeof data.customGlyphs === "object" ? data.customGlyphs : {};
    return { works, customGlyphs };
  }

  // ==================== Smart Batch Multi-Couplet Text Parser ====================
  function parseBatchCouplets(rawText, masterId = "ds:0", masterName = "集字") {
    const blocks = String(rawText || "")
      .trim()
      .split(/\n\s*\n+/)
      .map((b) =>
        b
          .split(/\r?\n/)
          .map((l) => l.trim().replace(/^[•·\-*\d]+[.、\s)]*/, ""))
          .filter(Boolean)
      )
      .filter((b) => b.length > 0);

    const parsed = [];
    const pushCouplet = (u, l, b, idx) => {
      const upper = (u || "").replace(/^上联[:：\s]*/, "").trim();
      const lower = (l || "").replace(/^下联[:：\s]*/, "").trim();
      const banner = (b || "").replace(/^横批[:：\s]*/, "").trim();
      if (!upper && !lower) return;
      parsed.push({
        id: "batch_" + Date.now().toString(36) + "_" + idx,
        isBuiltin: false,
        title: `第${idx + 1}副 · ${(upper || lower).slice(0, 4)}`,
        format: "couplet",
        masterId,
        upper,
        lower,
        banner,
        signature: "",
        selections: {},
      });
    };

    if (blocks.length === 1 && blocks[0].length > 3) {
      const lines = blocks[0];
      let cur = { u: "", l: "", b: "" };
      const flush = () => {
        if (cur.u || cur.l) {
          pushCouplet(cur.u, cur.l, cur.b, parsed.length);
          cur = { u: "", l: "", b: "" };
        }
      };
      for (const line of lines) {
        if (/^上联[:：]/.test(line)) { flush(); cur.u = line; }
        else if (/^下联[:：]/.test(line)) { cur.l = line; }
        else if (/^横批[:：]/.test(line)) { cur.b = line; flush(); }
        else if (!cur.u) { cur.u = line; }
        else if (!cur.l) { cur.l = line; }
        else if (!cur.b && line.length <= 6) { cur.b = line; flush(); }
        else { flush(); cur.u = line; }
      }
      flush();
    } else {
      blocks.forEach((lines) => {
        let u = "", l = "", b = "";
        for (const line of lines) {
          if (/^上联[:：]/.test(line)) u = line;
          else if (/^下联[:：]/.test(line)) l = line;
          else if (/^横批[:：]/.test(line)) b = line;
          else if (!u) u = line;
          else if (!l) l = line;
          else if (!b) b = line;
        }
        pushCouplet(u, l, b, parsed.length);
      });
    }

    return parsed;
  }

  return {
    GITHUB_OWNER,
    GITHUB_REPO,
    BUILTIN_VERSION,
    loadWorks,
    markWorkUserOwned,
    saveWorks,
    loadPrintSettings,
    savePrintSettings,
    loadCustomGlyphs,
    saveCustomGlyph,
    mergeCustomGlyphs,
    mergeImportedWorks,
    loadLocalWishes,
    saveLocalWishes,
    loadVotedIds,
    toggleVote,
    loadCachedLiveIssues,
    saveCachedLiveIssues,
    loadCompareMasters,
    saveCompareMasters,
    encodeShareWork,
    tryDecodeShareHash,
    exportWorksBundle,
    parseImportedBundle,
    parseBatchCouplets,
  };
})();
