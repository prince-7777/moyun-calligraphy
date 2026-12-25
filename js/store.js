/**
 * MoYun Calligraphy Store & Cross-Device Sync (100% Client-Side localStorage)
 */

window.MoYunStore = (() => {
  const GITHUB_OWNER = "prince-7777";
  const GITHUB_REPO = "moyun-calligraphy";

  const KEY_WORKS = "moyun_works_v1";
  const KEY_PRINT = "moyun_print_v1";
  const KEY_CUSTOM = "moyun_custom_v1";
  const KEY_WISHES = "moyun_local_wishes_v1";
  const KEY_VOTES = "moyun_roadmap_votes_v1";

  const DEFAULT_WORKS = [
    {
      id: "demo_c1",
      title: "经典春联 · 天增岁月",
      format: "couplet",
      masterId: "ds:0",
      upper: "天增岁月人增寿",
      lower: "春满乾坤福满门",
      banner: "万象更新",
      signature: "丙午新春 · 墨韵社集字",
      selections: {},
    },
    {
      id: "demo_c2",
      title: "书房雅联 · 淡泊明志",
      format: "couplet",
      masterId: "ds:0",
      upper: "非淡泊无以明志",
      lower: "非宁静无以致远",
      banner: "宁静致远",
      signature: "书房自勉",
      selections: {},
    },
    {
      id: "demo_c3",
      title: "行书春联 · 爆竹迎春",
      format: "couplet",
      masterId: "ds:9",
      upper: "爆竹声中辞旧岁",
      lower: "梅花香里报新春",
      banner: "辞旧迎新",
      signature: "集王羲之圣教序",
      selections: {},
    },
  ];

  const DEFAULT_PRINT = {
    cell_mm: 92,
    margin_mm: 7,
    gap_mm: 2,
    orientation: "auto",
    grid_style: "mi",
    pack_mode: "per_work",
    ink_weight: "normal",
    ink_mode: "black", // black | trace_gray | trace_red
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

  function loadWorks() {
    const arr = safeParse(KEY_WORKS, null);
    if (Array.isArray(arr) && arr.length > 0) return arr;
    const init = JSON.parse(JSON.stringify(DEFAULT_WORKS));
    safeWrite(KEY_WORKS, init);
    return init;
  }

  function saveWorks(works) {
    return safeWrite(KEY_WORKS, works);
  }

  function loadPrintSettings(works) {
    const ps = { ...DEFAULT_PRINT, ...(safeParse(KEY_PRINT, {}) || {}) };
    if (!Array.isArray(ps.selected_work_ids)) {
      ps.selected_work_ids = works.map((w) => w.id);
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
    map[id] = { id, char, label: "自定义传图", dataUrl, createdAt: Date.now() };
    safeWrite(KEY_CUSTOM, map);
    return map[id];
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

  // ==================== Cross-Device Compact Share URL ====================
  function encodeShareWork(work) {
    const compact = {
      t: work.title || "",
      f: work.format || "couplet",
      m: work.masterId || "ds:0",
      u: work.upper || "",
      l: work.lower || "",
      b: work.banner || "",
      x: Array.isArray(work.lines) ? work.lines.join("\n") : (work.text || ""),
      g: work.signature || "",
      s: work.selections || {},
    };
    const json = JSON.stringify(compact);
    const bytes = new TextEncoder().encode(json);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const b64 = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const base = window.location.href.split("#")[0];
    return `${base}#share=${b64}`;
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
        id: "shared_" + Date.now().toString(36),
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

  function exportWorksBundle(works) {
    return JSON.stringify(
      {
        version: 1,
        app: "MoYun Calligraphy",
        exportedAt: new Date().toISOString(),
        works,
      },
      null,
      2
    );
  }

  function parseImportedBundle(rawText) {
    const data = JSON.parse(rawText);
    const list = Array.isArray(data) ? data : Array.isArray(data.works) ? data.works : null;
    if (!list || !list.length) throw new Error("文件格式不正确，未找到作品列表");
    return list.map((w, i) => ({
      id: "imp_" + Date.now().toString(36) + "_" + i,
      title: w.title || `导入作品 ${i + 1}`,
      format: w.format || (w.upper || w.lower ? "couplet" : "poem"),
      masterId: w.masterId || "ds:0",
      upper: w.upper || "",
      lower: w.lower || "",
      banner: w.banner || "",
      lines: Array.isArray(w.lines) ? w.lines : w.text ? String(w.text).split(/\r?\n/).filter(Boolean) : undefined,
      text: w.text || (Array.isArray(w.lines) ? w.lines.join("\n") : ""),
      signature: w.signature || "",
      selections: w.selections || {},
    }));
  }

  return {
    GITHUB_OWNER,
    GITHUB_REPO,
    loadWorks,
    saveWorks,
    loadPrintSettings,
    savePrintSettings,
    loadCustomGlyphs,
    saveCustomGlyph,
    loadLocalWishes,
    saveLocalWishes,
    loadVotedIds,
    toggleVote,
    encodeShareWork,
    tryDecodeShareHash,
    exportWorksBundle,
    parseImportedBundle,
  };
})();
