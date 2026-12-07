"use strict";
/* ============================================================
   マネージャー用アプリ（店舗データ対応）
   - 店舗は固定ではなくデータ（追加・名前変更・削除可）。初期は曽根／服部天神／庄内
   - 画面はタブ構成：店舗／名簿／募集リンク／集計・確定
   - 単位は半月（期間）：前半＝1日〜15日／後半＝16日〜末日。期間IDは "2027-01-1" の形
   - 希望（○△✕）は人単位で共通（アプリ1から提出リンクで取り込む）
   - 名簿は全体で1つ。各スタッフに所属店舗（複数可）の属性を持つ
   - 確定シフトは全体グリッドで入れる。タップで確定店舗が循環し、マスが店舗の色に染まる
   - 共有は「シフト表のPDFを作る」ボタンで、店舗別＋個人別を1つのPDFにまとめて生成する
   - 名簿・希望・確定・店舗は localStorage に自動保存される
   - 旧形式（月単位・店舗リストなし）の保存データ・書き出しJSON・提出は
     読み込み時に期間／店舗へ自動変換する
   ============================================================ */

// === TESTABLE-BEGIN ===
// 日本語(UTF-8)を安全に通す base64url エンコード／デコード
function encodeData(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = "";
  bytes.forEach(function (b) { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function decodeData(str) {
  let b64 = String(str).replace(/-/g, "+").replace(/_/g, "/");
  while (b64.length % 4) b64 += "=";
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, function (c) { return c.charCodeAt(0); });
  return JSON.parse(new TextDecoder().decode(bytes));
}
function hashValue(hash, key) {
  if (!hash || hash.indexOf("#" + key + "=") !== 0) return null;
  return hash.slice(key.length + 2);
}
function bytesToB64url(bytes) {
  let bin = "";
  bytes.forEach(function (b) { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlToBytes(str) {
  let b64 = String(str).replace(/-/g, "+").replace(/_/g, "/");
  while (b64.length % 4) b64 += "=";
  const bin = atob(b64);
  return Uint8Array.from(bin, function (c) { return c.charCodeAt(0); });
}
function monthToParts(ym) {
  const p = ym.split("-");
  return { y: Number(p[0]), m: Number(p[1]) };
}
function daysInMonth(ym) {
  const p = monthToParts(ym);
  return new Date(p.y, p.m, 0).getDate();
}
function firstWeekday(ym) {
  const p = monthToParts(ym);
  return new Date(p.y, p.m - 1, 1).getDay();
}
function formatMonthValue(date) {
  return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0");
}
function nextMonthValue(base) {
  const d = base || new Date();
  return formatMonthValue(new Date(d.getFullYear(), d.getMonth() + 1, 1));
}
/* ---- 期間（半月）まわり ---- */
// 期間ID "YYYY-MM-H"（H: 1=前半 1日〜15日／2=後半 16日〜末日）を分解する。不正なら null
function periodToParts(pid) {
  if (typeof pid !== "string") return null;
  const m = /^(\d{4})-(\d{2})-([12])$/.exec(pid);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  return { y: y, m: mo, half: Number(m[3]) };
}
function isValidPeriod(pid) { return periodToParts(pid) !== null; }
function periodToMonth(pid) {
  const p = periodToParts(pid);
  return p ? p.y + "-" + String(p.m).padStart(2, "0") : null;
}
function periodRange(pid) {
  const p = periodToParts(pid);
  if (!p) return null;
  if (p.half === 1) return { start: 1, end: 15 };
  return { start: 16, end: daysInMonth(periodToMonth(pid)) };
}
function periodLabel(pid) {
  const p = periodToParts(pid);
  if (!p) return "";
  const r = periodRange(pid);
  return p.y + "年" + p.m + "月 " + (p.half === 1 ? "前半" : "後半") +
    "（" + r.start + "日〜" + r.end + "日）";
}
// 指定日を含む期間ID
function currentPeriodValue(base) {
  const d = base || new Date();
  return formatMonthValue(d) + "-" + (d.getDate() <= 15 ? "1" : "2");
}
// 次の期間ID（前半→同月後半、後半→翌月前半）
function advancePeriod(pid) {
  const p = periodToParts(pid);
  if (!p) return null;
  if (p.half === 1) return periodToMonth(pid) + "-2";
  return nextMonthValue(new Date(p.y, p.m - 1, 1)) + "-1";
}
// 「次に回収する期間」＝今日を含む期間の次の期間
function nextPeriodValue(base) {
  return advancePeriod(currentPeriodValue(base));
}
function requestKey(name, period) { return name + "|" + period; }
// 希望の取り込み：同じ人・同じ期間は submittedAt が新しい方を採用。採用したら true
function mergeRequest(requests, submission) {
  if (!submission || submission.type !== "shift-request" || !submission.name ||
      !isValidPeriod(submission.period)) {
    return false;
  }
  const key = requestKey(submission.name, submission.period);
  const existing = requests[key];
  if (!existing || String(submission.submittedAt || "") > String(existing.submittedAt || "")) {
    requests[key] = submission;
    return true;
  }
  return false;
}
// 旧形式（month のみ）の提出を期間別の提出に分割する。period 持ちはそのまま [sub] を返す
function splitLegacySubmission(submission) {
  if (!submission || submission.type !== "shift-request" || !submission.name) return [];
  if (isValidPeriod(submission.period)) return [submission];
  if (typeof submission.month === "string" && /^\d{4}-\d{2}$/.test(submission.month)) {
    const mp = monthToParts(submission.month);
    if (mp.m < 1 || mp.m > 12) return [];
    const out = [];
    [1, 2].forEach(function (half) {
      const pid = submission.month + "-" + half;
      const r = periodRange(pid);
      const marks = {};
      Object.keys(submission.marks || {}).forEach(function (day) {
        const d = Number(day);
        if (d >= r.start && d <= r.end) marks[day] = submission.marks[day];
      });
      if (Object.keys(marks).length) {
        out.push({
          type: "shift-request",
          name: submission.name,
          period: pid,
          marks: marks,
          submittedAt: submission.submittedAt
        });
      }
    });
    return out;
  }
  return [];
}
// その日の店舗別確定を {店舗名: [名前]} で返す（無い店舗は空配列）
function getDayAssignments(confirmed, stores, period, day) {
  const out = {};
  stores.forEach(function (s) { out[s] = []; });
  const periodData = (confirmed && confirmed[period]) || {};
  const dayData = periodData[String(day)] || {};
  stores.forEach(function (s) {
    if (Array.isArray(dayData[s])) out[s] = dayData[s].slice();
  });
  return out;
}
// 確定のトグル。入れたら true、外したら false を返す
function toggleAssignment(confirmed, stores, period, day, store, name) {
  if (!confirmed[period]) confirmed[period] = {};
  if (!confirmed[period][String(day)]) confirmed[period][String(day)] = {};
  const dayData = confirmed[period][String(day)];
  if (!Array.isArray(dayData[store])) dayData[store] = [];
  const i = dayData[store].indexOf(name);
  if (i >= 0) {
    dayData[store].splice(i, 1);
    return false;
  }
  dayData[store].push(name);
  return true;
}
// 「全体」グリッドのタップ循環：candidates（店舗名の順序配列）の中で排他的に1つ進める。
// 未確定→candidates[0]→candidates[1]→…→最後→未確定。戻り値は新しく確定した店舗名（未確定なら null）
function cycleAssignment(confirmed, candidates, period, day, name) {
  if (!candidates || !candidates.length) return null;
  if (!confirmed[period]) confirmed[period] = {};
  if (!confirmed[period][String(day)]) confirmed[period][String(day)] = {};
  const dayData = confirmed[period][String(day)];
  let current = -1;
  candidates.forEach(function (s, i) {
    if (current < 0 && Array.isArray(dayData[s]) && dayData[s].indexOf(name) >= 0) current = i;
  });
  // いったん全店舗から外す（その日の確定は1店舗だけにする）
  Object.keys(dayData).forEach(function (s) {
    if (Array.isArray(dayData[s])) {
      dayData[s] = dayData[s].filter(function (n) { return n !== name; });
    }
  });
  if (current >= 0 && current === candidates.length - 1) return null; // 最後の店舗→未確定
  const next = candidates[current + 1];
  if (!Array.isArray(dayData[next])) dayData[next] = [];
  dayData[next].push(name);
  return next;
}
// 同じ日に2店舗以上へ入っている人を検出する
function findPeriodDuplicates(confirmed, stores, period) {
  const periodData = (confirmed && confirmed[period]) || {};
  const result = [];
  Object.keys(periodData).forEach(function (day) {
    const assigns = getDayAssignments(confirmed, stores, period, day);
    const byName = {};
    stores.forEach(function (s) {
      assigns[s].forEach(function (name) {
        if (!byName[name]) byName[name] = [];
        byName[name].push(s);
      });
    });
    Object.keys(byName).forEach(function (name) {
      if (byName[name].length >= 2) {
        result.push({ day: Number(day), name: name, stores: byName[name] });
      }
    });
  });
  result.sort(function (a, b) { return a.day - b.day; });
  return result;
}
// 名簿エントリの正規化（文字列だけの旧形式も受ける）
function normalizeRosterEntry(entry) {
  if (typeof entry === "string") return { name: entry, stores: [] };
  return {
    name: String(entry.name || ""),
    stores: Array.isArray(entry.stores) ? entry.stores.slice() : []
  };
}
// スタッフ用リンクのペイロードを作る（period があれば対象期間も含める）
function buildRosterLinkData(roster, period) {
  const data = {
    type: "roster",
    names: roster.map(function (r) { return r.name; }),
    staff: roster.map(function (r) { return { name: r.name, stores: r.stores.slice() }; })
  };
  if (period) data.period = period;
  return data;
}
// 月曜始まりの週グリッド：週ごとの配列（各週は7要素、日付の数字か null）
function calendarWeeks(ym) {
  const total = daysInMonth(ym);
  const offset = (firstWeekday(ym) + 6) % 7; // 月曜を先頭にする
  const cells = [];
  for (let i = 0; i < offset; i++) cells.push(null);
  for (let d = 1; d <= total; d++) cells.push(d);
  while (cells.length % 7) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}
// 旧形式（月キー）の希望・確定を期間キーへ変換する。期間キーのものはそのまま通す
function migrateMonthKeyedData(requests, confirmed) {
  const newRequests = {};
  Object.keys(requests || {}).forEach(function (key) {
    splitLegacySubmission(requests[key]).forEach(function (s) {
      mergeRequest(newRequests, s);
    });
  });
  const newConfirmed = {};
  Object.keys(confirmed || {}).forEach(function (key) {
    const data = confirmed[key] || {};
    if (isValidPeriod(key)) {
      newConfirmed[key] = data;
      return;
    }
    if (/^\d{4}-\d{2}$/.test(key)) {
      Object.keys(data).forEach(function (day) {
        const pid = key + (Number(day) <= 15 ? "-1" : "-2");
        if (!newConfirmed[pid]) newConfirmed[pid] = {};
        newConfirmed[pid][day] = data[day];
      });
    }
    // それ以外のキーは壊れたデータとして捨てる（読み込みで落ちないため）
  });
  return { requests: newRequests, confirmed: newConfirmed };
}
/* ---- バックアップ（リンク形式） ----
   名簿・店舗と、直近3か月分の希望・確定を1本のリンク（#backup=）に詰める。
   iPhone でもファイル保存なしでバックアップできるようにするための仕組み。 */
// 期間IDが基準月から見て months か月以内（当月を含む）か
function periodWithinMonths(pid, baseYm, months) {
  const p = periodToParts(pid);
  if (!p) return false;
  const b = monthToParts(baseYm);
  const diff = (b.y * 12 + b.m) - (p.y * 12 + p.m);
  return diff >= 0 && diff < months;
}
function pickRecentPeriods(map, baseYm, months) {
  const out = {};
  Object.keys(map || {}).forEach(function (pid) {
    if (periodWithinMonths(pid, baseYm, months)) out[pid] = map[pid];
  });
  return out;
}
function buildBackupData(st, baseYm) {
  return {
    app: "bar-shift-manager",
    kind: "backup",
    version: 4,
    exportedAt: new Date().toISOString(),
    stores: st.stores,
    roster: st.roster,
    requests: pickRecentPeriods(st.requests, baseYm, 3),
    confirmed: pickRecentPeriods(st.confirmed, baseYm, 3)
  };
}
// バックアップの符号化：gzip が使えれば "z" + gzip の base64url、無ければ "j" + 素の base64url
async function encodeBackup(data) {
  if (typeof CompressionStream !== "undefined") {
    try {
      const bytes = new TextEncoder().encode(JSON.stringify(data));
      const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
      const buf = await new Response(stream).arrayBuffer();
      return "z" + bytesToB64url(new Uint8Array(buf));
    } catch (e) { /* 失敗したら素の形式にフォールバック */ }
  }
  return "j" + encodeData(data);
}
async function decodeBackup(str) {
  if (!str) return null;
  const head = str.charAt(0);
  const body = str.slice(1);
  if (head === "z") {
    const bytes = b64urlToBytes(body);
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    const buf = await new Response(stream).arrayBuffer();
    return JSON.parse(new TextDecoder().decode(new Uint8Array(buf)));
  }
  if (head === "j") return decodeData(body);
  return decodeData(str); // 接頭辞なし（素の形式）も受け付ける
}
/* ---- 店舗（データ）まわり ---- */
// 初期店舗。色はスペース版で決まった割り当て（曽根＝琥珀／服部天神＝水色／庄内＝緑）
const DEFAULT_STORES = [
  { name: "曽根", color: "#f5a623" },
  { name: "服部天神", color: "#6ea8e0" },
  { name: "庄内", color: "#4cc38a" }
];
// 新規店舗へ割り当てる色のパレット（この順に、未使用の色から使う）
const STORE_PALETTE = [
  "#f5a623", "#6ea8e0", "#4cc38a", "#e0685c", "#b48ce0",
  "#e0a458", "#5cc3c3", "#e07ab0", "#9ec45c", "#8d9bb5"
];
function defaultStores() {
  return DEFAULT_STORES.map(function (s) { return { name: s.name, color: s.color }; });
}
function storeNames(stores) {
  return (stores || []).map(function (s) { return s.name; });
}
function storeColor(stores, name) {
  const found = (stores || []).find(function (s) { return s.name === name; });
  return found ? found.color : "#8d9bb5";
}
function isValidColor(c) {
  return typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c);
}
// 保存データ・書き出しJSONの店舗リストを正規化する。
// 無い／空／壊れている場合は初期3店舗を補う。文字列だけの旧形式も受ける
function normalizeStores(raw) {
  if (!Array.isArray(raw)) return defaultStores();
  const out = [];
  const seen = {};
  raw.forEach(function (entry) {
    let name = "";
    let color = "";
    if (typeof entry === "string") {
      name = entry;
    } else if (entry && typeof entry === "object") {
      name = String(entry.name || "");
      color = entry.color;
    }
    name = name.trim();
    if (!name || seen[name]) return;
    seen[name] = true;
    out.push({
      name: name,
      color: isValidColor(color) ? color : STORE_PALETTE[out.length % STORE_PALETTE.length]
    });
  });
  return out.length ? out : defaultStores();
}
// 次に割り当てる色：パレットの中でまだ使われていない最初の色（全部使われていたら順番に再利用）
function nextStoreColor(stores) {
  const used = {};
  (stores || []).forEach(function (s) { used[String(s.color || "").toLowerCase()] = true; });
  for (let i = 0; i < STORE_PALETTE.length; i++) {
    if (!used[STORE_PALETTE[i]]) return STORE_PALETTE[i];
  }
  return STORE_PALETTE[(stores || []).length % STORE_PALETTE.length];
}
// 店舗を末尾に追加した新しい配列を返す。空名・重複なら null
function addStoreToList(stores, name) {
  const trimmed = String(name || "").trim();
  if (!trimmed) return null;
  if ((stores || []).some(function (s) { return s.name === trimmed; })) return null;
  return (stores || []).concat([{ name: trimmed, color: nextStoreColor(stores) }]);
}
// 店舗名の変更を名簿の所属と確定データへ反映する（data = { roster, confirmed } を書き換える）
function renameStoreInData(data, oldName, newName) {
  if (!data || !oldName || !newName || oldName === newName) return false;
  (data.roster || []).forEach(function (e) {
    if (!Array.isArray(e.stores)) return;
    if (e.stores.indexOf(oldName) >= 0) {
      e.stores = e.stores
        .map(function (s) { return s === oldName ? newName : s; })
        .filter(function (s, i, a) { return a.indexOf(s) === i; });
    }
  });
  const confirmed = data.confirmed || {};
  Object.keys(confirmed).forEach(function (pid) {
    const periodData = confirmed[pid] || {};
    Object.keys(periodData).forEach(function (day) {
      const dayData = periodData[day];
      if (dayData && Array.isArray(dayData[oldName])) {
        const moved = dayData[oldName];
        delete dayData[oldName];
        if (!Array.isArray(dayData[newName])) dayData[newName] = [];
        moved.forEach(function (n) {
          if (dayData[newName].indexOf(n) < 0) dayData[newName].push(n);
        });
      }
    });
  });
  return true;
}
// 店舗の削除を名簿の所属と確定データへ反映する（その店舗の確定はすべて外れる）
function removeStoreFromData(data, name) {
  if (!data || !name) return false;
  (data.roster || []).forEach(function (e) {
    if (Array.isArray(e.stores)) {
      e.stores = e.stores.filter(function (s) { return s !== name; });
    }
  });
  const confirmed = data.confirmed || {};
  Object.keys(confirmed).forEach(function (pid) {
    const periodData = confirmed[pid] || {};
    Object.keys(periodData).forEach(function (day) {
      if (periodData[day]) delete periodData[day][name];
    });
  });
  return true;
}
// === TESTABLE-END ===

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const STORAGE_KEY = "bar-shift-manager-v2";
const LEGACY_STORAGE_KEY = "bar-shift-manager-v1";
const MAIN_TABS = [
  ["stores", "店舗"],
  ["roster", "名簿"],
  ["link", "募集リンク"],
  ["grid", "集計・確定"]
];

const noticeEl = document.getElementById("notice");
const mainTabsEl = document.getElementById("main-tabs");
const rosterListEl = document.getElementById("roster-list");
const storeListEl = document.getElementById("store-list");
const staffLinkEl = document.getElementById("staff-link");
const linkYearEl = document.getElementById("link-year");
const linkMonthEl = document.getElementById("link-month");
const linkHalfSelect = document.getElementById("link-half-select");
const monthYearEl = document.getElementById("month-year");
const monthMonthEl = document.getElementById("month-month");
const halfSelect = document.getElementById("half-select");
const unsubmittedEl = document.getElementById("unsubmitted");
const gridAllEl = document.getElementById("grid-all");
const dupNoteAllEl = document.getElementById("dup-note-all");
const allTotalsEl = document.getElementById("all-totals");

function defaultState() {
  const stores = defaultStores();
  return {
    stores: stores,
    roster: [
      { name: "マスター", stores: ["曽根", "服部天神", "庄内"] },
      { name: "さくら", stores: ["曽根"] },
      { name: "れお", stores: ["庄内"] },
      { name: "みお", stores: ["服部天神"] },
      { name: "そら", stores: ["曽根", "庄内"] }
    ],
    requests: {},
    confirmed: {},
    period: nextPeriodValue(),
    uiTab: "grid"
  };
}

function loadState() {
  try {
    let raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) raw = localStorage.getItem(LEGACY_STORAGE_KEY); // 旧キー（月単位）も読む
    if (raw) {
      const s = JSON.parse(raw);
      const d = defaultState();
      const mig = migrateMonthKeyedData(s.requests || {}, s.confirmed || {});
      // 店舗リストが無い旧データ（version 3 以前）は初期3店舗を補う
      const stores = normalizeStores(s.stores);
      const names = storeNames(stores);
      let period = d.period;
      if (isValidPeriod(s.period)) period = s.period;
      else if (typeof s.month === "string" && /^\d{4}-\d{2}$/.test(s.month)) period = s.month + "-1";
      const uiTab = MAIN_TABS.some(function (t) { return t[0] === s.uiTab; }) ? s.uiTab : "grid";
      return {
        stores: stores,
        roster: Array.isArray(s.roster) ? s.roster.map(normalizeRosterEntry) : d.roster,
        requests: mig.requests,
        confirmed: mig.confirmed,
        period: period,
        uiTab: uiTab
      };
    }
  } catch (e) { /* 壊れていたら初期状態で始める */ }
  return defaultState();
}

let state = loadState();

function save() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* 保存できない環境では画面内のみ */ }
}

function showNotice(msg) {
  noticeEl.textContent = msg;
  noticeEl.classList.add("show");
}

function rosterNames() {
  return state.roster.map(function (r) { return r.name; });
}
function findEntry(name) {
  return state.roster.find(function (r) { return r.name === name; }) || null;
}
function requestOf(name, period) {
  return state.requests[requestKey(name, period)] || null;
}
function weekdayOf(period, day) {
  return (firstWeekday(periodToMonth(period)) + day - 1) % 7;
}
function storeNameList() { return storeNames(state.stores); }
function colorOf(name) { return storeColor(state.stores, name); }
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c];
  });
}

/* ---------- メインタブ ---------- */
function renderMainTabs() {
  mainTabsEl.innerHTML = "";
  MAIN_TABS.forEach(function (t) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tab" + (state.uiTab === t[0] ? " active" : "");
    btn.textContent = t[1];
    btn.addEventListener("click", function () {
      state.uiTab = t[0];
      save();
      renderMainTabs();
    });
    mainTabsEl.appendChild(btn);
  });
  document.getElementById("panel-grid").hidden = state.uiTab !== "grid";
  document.getElementById("panel-roster").hidden = state.uiTab !== "roster";
  document.getElementById("panel-stores").hidden = state.uiTab !== "stores";
  document.getElementById("panel-link").hidden = state.uiTab !== "link";
}

/* ---------- 店舗管理 ---------- */
function renderStores() {
  storeListEl.innerHTML = "";
  state.stores.forEach(function (store) {
    const li = document.createElement("li");
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.style.background = store.color;
    const nameEl = document.createElement("span");
    nameEl.className = "sname";
    nameEl.textContent = store.name;
    const ren = document.createElement("button");
    ren.type = "button";
    ren.className = "sbtn";
    ren.textContent = "名前変更";
    ren.addEventListener("click", function () {
      const oldName = store.name;
      const input = prompt("店舗名を変更します", oldName);
      if (input === null) return;
      const newName = input.trim();
      if (!newName) { showNotice("店舗名を入力してください。"); return; }
      if (newName === oldName) return;
      if (state.stores.some(function (s) { return s.name === newName; })) {
        showNotice("「" + newName + "」という店舗はすでにあります。");
        return;
      }
      renameStoreInData({ roster: state.roster, confirmed: state.confirmed }, oldName, newName);
      store.name = newName;
      save();
      renderAll();
      showNotice("店舗名を「" + oldName + "」から「" + newName + "」に変更しました。");
    });
    const del = document.createElement("button");
    del.type = "button";
    del.className = "sbtn del";
    del.textContent = "削除";
    del.addEventListener("click", function () {
      if (state.stores.length <= 1) {
        showNotice("最後の1店舗は削除できません。");
        return;
      }
      if (!confirm(store.name + " を削除しますか？名簿の所属チェックと、この店舗の確定シフトもすべて外れます。")) return;
      const deleted = store.name;
      removeStoreFromData({ roster: state.roster, confirmed: state.confirmed }, deleted);
      state.stores = state.stores.filter(function (s) { return s.name !== deleted; });
      save();
      renderAll();
      showNotice(deleted + " を削除しました。");
    });
    li.appendChild(chip);
    li.appendChild(nameEl);
    li.appendChild(ren);
    li.appendChild(del);
    storeListEl.appendChild(li);
  });
}

document.getElementById("add-store").addEventListener("click", function () {
  const input = document.getElementById("new-store-name");
  const name = input.value.trim();
  if (!name) { showNotice("店舗名を入力してください。"); return; }
  const next = addStoreToList(state.stores, name);
  if (!next) { showNotice("「" + name + "」という店舗はすでにあります。"); return; }
  state.stores = next;
  input.value = "";
  save();
  renderAll();
  showNotice(name + " を店舗に追加しました。名簿タブの所属店舗チェックにも自動で増えています。");
});

/* ---------- 名簿 ---------- */
function renderRoster() {
  rosterListEl.innerHTML = "";
  state.roster.forEach(function (entry) {
    const li = document.createElement("li");
    const top = document.createElement("div");
    top.className = "roster-top";
    const nameEl = document.createElement("span");
    nameEl.textContent = entry.name;
    const del = document.createElement("button");
    del.type = "button";
    del.className = "del";
    del.textContent = "削除";
    del.addEventListener("click", function () {
      if (!confirm(entry.name + " を名簿から削除しますか？（取り込み済みの希望データは残ります）")) return;
      state.roster = state.roster.filter(function (r) { return r.name !== entry.name; });
      save();
      renderAll();
      showNotice(entry.name + " を名簿から削除しました。");
    });
    top.appendChild(nameEl);
    top.appendChild(del);
    li.appendChild(top);
    const checks = document.createElement("div");
    checks.className = "store-checks";
    storeNameList().forEach(function (store) {
      const lab = document.createElement("label");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = entry.stores.indexOf(store) >= 0;
      cb.addEventListener("change", function () {
        const e = findEntry(entry.name);
        if (!e) return;
        if (cb.checked) {
          if (e.stores.indexOf(store) < 0) e.stores.push(store);
        } else {
          e.stores = e.stores.filter(function (s) { return s !== store; });
        }
        save();
        renderStaffLink();
        renderGrids();
      });
      const dot = document.createElement("span");
      dot.className = "chip-sm";
      dot.style.background = colorOf(store);
      lab.appendChild(cb);
      lab.appendChild(dot);
      lab.appendChild(document.createTextNode(store));
      checks.appendChild(lab);
    });
    li.appendChild(checks);
    rosterListEl.appendChild(li);
  });
}

document.getElementById("add-name").addEventListener("click", function () {
  const input = document.getElementById("new-name");
  const name = input.value.trim();
  if (!name) { showNotice("名前を入力してください。"); return; }
  if (findEntry(name)) { showNotice("「" + name + "」はすでに名簿にあります。"); return; }
  state.roster.push({ name: name, stores: [] });
  input.value = "";
  save();
  renderAll();
  showNotice(name + " を名簿に追加しました。所属店舗にチェックを入れてください。");
});

/* ---------- スタッフ用リンク ---------- */
/* ---------- 年・月の選択（端末により動かない月ピッカー入力の代わりに select で選ぶ） ---------- */
function fillMonthSelects(yearEl, monthEl) {
  const y0 = new Date().getFullYear() - 1;
  yearEl.innerHTML = "";
  for (let y = y0; y <= y0 + 3; y++) {
    const o = document.createElement("option");
    o.value = String(y);
    o.textContent = y + "年";
    yearEl.appendChild(o);
  }
  monthEl.innerHTML = "";
  for (let m = 1; m <= 12; m++) {
    const o = document.createElement("option");
    o.value = String(m).padStart(2, "0");
    o.textContent = m + "月";
    monthEl.appendChild(o);
  }
}
function monthSelectValue(yearEl, monthEl) {
  if (!yearEl.value || !monthEl.value) return "";
  return yearEl.value + "-" + monthEl.value;
}
function setMonthSelects(yearEl, monthEl, ym) {
  const p = String(ym || "").split("-");
  if (p.length === 2) { yearEl.value = p[0]; monthEl.value = p[1]; }
}

function linkPeriod() {
  const ym = monthSelectValue(linkYearEl, linkMonthEl);
  if (!ym || !linkHalfSelect.value) return null;
  const pid = ym + "-" + linkHalfSelect.value;
  return isValidPeriod(pid) ? pid : null;
}
function setLinkPeriod(pid) {
  const p = periodToParts(pid);
  if (!p) return;
  setMonthSelects(linkYearEl, linkMonthEl, periodToMonth(pid));
  linkHalfSelect.value = String(p.half);
}
function renderStaffLink() {
  const data = buildRosterLinkData(state.roster, linkPeriod());
  const url = new URL("staff.html", location.href);
  url.search = "openExternalBrowser=1"; // LINEから開いたときにデフォルトブラウザで開くための公式パラメータ
  url.hash = "r=" + encodeData(data);
  staffLinkEl.value = url.toString();
  document.getElementById("line-staff-link").href =
    "https://line.me/R/msg/text/?" + encodeURIComponent("シフト希望の提出はこちらからお願いします\n" + url.toString());
}

document.getElementById("copy-staff-link").addEventListener("click", function () {
  const btn = this;
  function done() {
    btn.textContent = "コピーしました";
    setTimeout(function () { btn.textContent = "リンクをコピー"; }, 1600);
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(staffLinkEl.value).then(done, function () {
      staffLinkEl.select();
      document.execCommand("copy");
      done();
    });
  } else {
    staffLinkEl.select();
    document.execCommand("copy");
    done();
  }
});

/* ---------- 取り込み ---------- */
function importSubmission(submission) {
  const subs = splitLegacySubmission(submission);
  if (!subs.length) {
    showNotice("提出データの形式が読み取れませんでした。");
    return false;
  }
  let adopted = false;
  subs.forEach(function (s) {
    if (mergeRequest(state.requests, s)) adopted = true;
  });
  if (adopted) {
    save();
    renderGrids();
    renderUnsubmitted();
    const known = findEntry(submission.name) ? "" : "（名簿にない名前です）";
    const labels = subs.map(function (s) { return periodLabel(s.period); }).join("・");
    showNotice(submission.name + " さんの " + labels + " の希望を取り込みました" + known + "。");
  } else {
    showNotice("取り込み済みの提出と同じか、それより古い提出でした（内容は変わっていません）。");
  }
  return adopted;
}
function importFromText(text) {
  let raw = String(text || "").trim();
  const idx = raw.indexOf("#s=");
  if (idx >= 0) raw = raw.slice(idx + 3);
  if (!raw) { showNotice("リンクが読み取れませんでした。"); return; }
  try {
    const data = decodeData(raw);
    if (!data || data.type !== "shift-request") {
      showNotice("提出データではないようです。");
      return;
    }
    importSubmission(data);
  } catch (e) {
    showNotice("リンクの読み取りに失敗しました。提出リンク全体を貼ってください。");
  }
}
document.getElementById("import-paste").addEventListener("click", function () {
  importFromText(document.getElementById("paste-link").value);
});

/* ---------- 未提出 ---------- */
function renderUnsubmitted() {
  const period = state.period;
  const missing = rosterNames().filter(function (n) { return !requestOf(n, period); });
  if (!state.roster.length) {
    unsubmittedEl.textContent = "";
    return;
  }
  if (missing.length) {
    unsubmittedEl.innerHTML = "";
    unsubmittedEl.appendChild(document.createTextNode(periodLabel(period) + " の未提出："));
    const b = document.createElement("b");
    b.textContent = missing.join("、");
    unsubmittedEl.appendChild(b);
  } else {
    unsubmittedEl.textContent = periodLabel(period) + " は全員提出済みです。";
  }
}

/* ---------- 集計グリッド ---------- */
function markSpan(mark) {
  if (!mark) return "";
  const cls = mark === "○" ? "o" : mark === "△" ? "t" : "x";
  return "<span class=\"" + cls + "\">" + mark + "</span>";
}
// 全体グリッドの行に出す人：名簿＋その期間に希望を出した人＋確定が入っている人
function peopleForAll(period) {
  const names = storeNameList();
  const list = rosterNames().slice();
  Object.keys(state.requests).forEach(function (key) {
    const r = state.requests[key];
    if (r && r.period === period && list.indexOf(r.name) < 0) list.push(r.name);
  });
  const range = periodRange(period);
  for (let day = range.start; day <= range.end; day++) {
    const assigns = getDayAssignments(state.confirmed, names, period, day);
    names.forEach(function (s) {
      assigns[s].forEach(function (n) { if (list.indexOf(n) < 0) list.push(n); });
    });
  }
  return list;
}
function dupText() {
  const dups = findPeriodDuplicates(state.confirmed, storeNameList(), state.period);
  if (!dups.length) return "";
  return "⚠ 重複があります：" + dups.map(function (d) {
    return d.day + "日 " + d.name + "（" + d.stores.join("・") + "）";
  }).join("／");
}


function renderAllGrid() {
  const period = state.period;
  const names = storeNameList();
  const range = periodRange(period);
  const people = peopleForAll(period);
  const dups = findPeriodDuplicates(state.confirmed, names, period);
  const dupKeys = {};
  dups.forEach(function (d) { dupKeys[d.name + "|" + d.day] = true; });

  let html = "<thead><tr><th class=\"name\">名前</th>";
  for (let day = range.start; day <= range.end; day++) {
    const wd = weekdayOf(period, day);
    html += "<th class=\"" + (wd === 0 ? "sun" : wd === 6 ? "sat" : "") + "\">" + day + "<br>" + WEEKDAYS[wd] + "</th>";
  }
  html += "</tr></thead><tbody>";
  people.forEach(function (name) {
    const req = requestOf(name, period);
    html += "<tr><td class=\"name\">" + escapeHtml(name) +
      (findEntry(name) ? "" : "<span class=\"badge\">名簿なし</span>") + "</td>";
    for (let day = range.start; day <= range.end; day++) {
      const assigns = getDayAssignments(state.confirmed, names, period, day);
      const assigned = names.filter(function (s) { return assigns[s].indexOf(name) >= 0; });
      const mark = req ? (req.marks[String(day)] || "") : "";
      let inner = markSpan(mark);
      assigned.forEach(function (s) {
        inner += "<span class=\"store-name\" style=\"color:" + colorOf(s) + "\">" + escapeHtml(s) + "</span>";
      });
      const cls = "cell-all" + (dupKeys[name + "|" + day] ? " dup" : "");
      // 確定したマスは店舗の色で背景を染める（色味が一目で分かるよう少し濃いめの透過）
      const bg = assigned.length
        ? " style=\"background:" + colorOf(assigned[0]) + "59\""
        : "";
      html += "<td class=\"" + cls + "\"" + bg + " data-name=\"" + escapeHtml(name) + "\" data-day=\"" + day + "\">" + inner + "</td>";
    }
    html += "</tr>";
  });
  html += "</tbody><tfoot><tr><td class=\"name\">合計</td>";
  for (let day = range.start; day <= range.end; day++) {
    const assigns = getDayAssignments(state.confirmed, names, period, day);
    const sum = names.reduce(function (acc, s) { return acc + assigns[s].length; }, 0);
    html += "<td>" + (sum || "") + "</td>";
  }
  html += "</tr></tfoot>";
  gridAllEl.innerHTML = html;
  const totals = names.map(function (store) {
    let n = 0;
    for (let day = range.start; day <= range.end; day++) {
      n += getDayAssignments(state.confirmed, names, period, day)[store].length;
    }
    return store + "：延べ " + n + " 人日";
  });
  allTotalsEl.textContent = periodLabel(period) + " の確定合計　" + totals.join("／");
  dupNoteAllEl.textContent = dupText();
}

gridAllEl.addEventListener("click", function (ev) {
  const td = ev.target.closest("td[data-name]");
  if (!td) return;
  const name = td.getAttribute("data-name");
  const day = td.getAttribute("data-day");
  const entry = findEntry(name);
  let candidates = storeNameList();
  if (entry && entry.stores.length) {
    // 所属店舗がある人は、その中だけで店舗リストの順に循環する
    candidates = candidates.filter(function (s) { return entry.stores.indexOf(s) >= 0; });
  }
  if (!candidates.length) {
    showNotice(name + " さんは所属店舗が未設定です。名簿タブで所属店舗にチェックを入れてください。");
    return;
  }
  cycleAssignment(state.confirmed, candidates, state.period, day, name);
  save();
  renderGrids();
});

function renderGrids() {
  renderAllGrid();
}

/* ---------- 表示期間の切り替え ---------- */
function syncPeriodControls() {
  const p = periodToParts(state.period);
  if (!p) return;
  setMonthSelects(monthYearEl, monthMonthEl, periodToMonth(state.period));
  halfSelect.value = String(p.half);
}
function onDisplayPeriodChange() {
  const ym = monthSelectValue(monthYearEl, monthMonthEl);
  if (!ym || !halfSelect.value) return;
  const pid = ym + "-" + halfSelect.value;
  if (!isValidPeriod(pid)) return;
  state.period = pid;
  save();
  // リンクの対象期間も、表示中の期間に合わせておく（初期値として）
  setLinkPeriod(pid);
  renderStaffLink();
  renderUnsubmitted();
  renderGrids();
}
monthYearEl.addEventListener("change", onDisplayPeriodChange);
monthMonthEl.addEventListener("change", onDisplayPeriodChange);
halfSelect.addEventListener("change", onDisplayPeriodChange);
linkYearEl.addEventListener("change", renderStaffLink);
linkMonthEl.addEventListener("change", renderStaffLink);
linkHalfSelect.addEventListener("change", renderStaffLink);

/* ---------- シフト表PDF（店舗別＋個人別を1ファイルにまとめて生成） ---------- */
// 月曜始まりの週グリッド（期間の日だけが対象。期間外・存在しない日は null）
function periodCalendarWeeks(period) {
  const ym = periodToMonth(period);
  const range = periodRange(period);
  return calendarWeeks(ym).filter(function (week) {
    return week.some(function (d) { return d !== null && d >= range.start && d <= range.end; });
  }).map(function (week) {
    return week.map(function (d) {
      return (d !== null && d >= range.start && d <= range.end) ? d : null;
    });
  });
}
// pdf-lib を CDN から読み込む（初回だけ）。PDF作成にはネット接続が必要
let pdfLibPromise = null;
let lastPdfFile = null; // 直近に作成したシフト表PDF（共有ボタン用）
function loadPdfLib() {
  if (window.PDFLib) return Promise.resolve(window.PDFLib);
  if (!pdfLibPromise) {
    pdfLibPromise = new Promise(function (resolve, reject) {
      const s = document.createElement("script");
      s.src = "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js";
      s.onload = function () { resolve(window.PDFLib); };
      s.onerror = function () { pdfLibPromise = null; reject(new Error("pdf-lib load failed")); };
      document.head.appendChild(s);
    });
  }
  return pdfLibPromise;
}
// カレンダー1ページ分を canvas に描く（A4横・壁掛けカレンダー形式）
// cellLines(day) はその日のマスに入れる行 [{ text, color }] を返す
function drawCalendarPage(title, titleColor, sub, period, cellLines) {
  const W = 2340, H = 1654; // A4横 200dpi 相当
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, H);
  const M = 90; // 余白
  ctx.textBaseline = "top";
  ctx.fillStyle = titleColor || "#16233f";
  ctx.font = "700 62px sans-serif";
  ctx.fillText(title, M, 52, W - M * 2);
  ctx.fillStyle = "#5a6a86";
  ctx.font = "400 38px sans-serif";
  ctx.fillText(sub, M, 134, W - M * 2);
  const weeks = periodCalendarWeeks(period);
  const gridTop = 226;
  const headH = 58;
  const colW = (W - M * 2) / 7;
  const rowH = Math.min(430, (H - gridTop - headH - 56) / weeks.length);
  const labels = ["月", "火", "水", "木", "金", "土", "日"];
  ctx.font = "700 38px sans-serif";
  labels.forEach(function (w, i) {
    ctx.fillStyle = i === 5 ? "#3a6bc9" : i === 6 ? "#d2544e" : "#16233f";
    ctx.fillText(w, M + i * colW + 16, gridTop);
  });
  weeks.forEach(function (week, wi) {
    const y = gridTop + headH + wi * rowH;
    week.forEach(function (day, di) {
      const x = M + di * colW;
      if (day === null) {
        ctx.fillStyle = "#f1f3f7";
        ctx.fillRect(x, y, colW, rowH);
      }
      ctx.strokeStyle = "#9aa7bd";
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, colW, rowH);
      if (day === null) return;
      const wd = (di + 1) % 7; // 月曜始まりの列→曜日番号（0=日）
      ctx.font = "700 40px sans-serif";
      ctx.fillStyle = wd === 0 ? "#d2544e" : wd === 6 ? "#3a6bc9" : "#16233f";
      ctx.fillText(String(day), x + 14, y + 10);
      const lines = cellLines(day) || [];
      ctx.font = "700 44px sans-serif";
      lines.slice(0, 5).forEach(function (ln, li) {
        ctx.fillStyle = ln.color || "#16233f";
        ctx.fillText(ln.text, x + 14, y + 64 + li * 56, colW - 24);
      });
    });
  });
  return canvas;
}
function canvasToJpegBytes(canvas) {
  return new Promise(function (resolve, reject) {
    canvas.toBlob(function (blob) {
      if (!blob) { reject(new Error("canvas toBlob failed")); return; }
      blob.arrayBuffer().then(function (buf) { resolve(new Uint8Array(buf)); }, reject);
    }, "image/jpeg", 0.88);
  });
}
async function makeShiftPdf(btn) {
  // Trip-Planner方式：完成したPDFを新しいタブで開く。タブはクリック直後（作成前）に
  // 開いておかないとポップアップ扱いでブロックされるため、最初に空タブを確保する
  let pdfWin = null;
  try { pdfWin = window.open("", "_blank"); } catch (e) { pdfWin = null; }
  const period = state.period;
  const names = storeNameList();
  const range = periodRange(period);
  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "PDFを作成中…";
  try {
    const PDFLib = await loadPdfLib();
    const doc = await PDFLib.PDFDocument.create();
    const pageW = 841.89, pageH = 595.28; // A4横（pt）
    async function addPage(canvas) {
      const bytes = await canvasToJpegBytes(canvas);
      const img = await doc.embedJpg(bytes);
      const page = doc.addPage([pageW, pageH]);
      page.drawImage(img, { x: 0, y: 0, width: pageW, height: pageH });
    }
    // 店舗別ページ（店舗ごとに1ページ。マスには確定した人の名前）
    const dups = findPeriodDuplicates(state.confirmed, names, period);
    const dupNote = dups.length ? "　⚠ 重複：" + dups.map(function (d) {
      return d.day + "日 " + d.name + "（" + d.stores.join("・") + "）";
    }).join("／") : "";
    for (let i = 0; i < state.stores.length; i++) {
      const store = state.stores[i];
      const canvas = drawCalendarPage(
        store.name + "　シフト表", store.color,
        periodLabel(period) + (i === 0 ? dupNote : ""),
        period,
        function (day) {
          const assigns = getDayAssignments(state.confirmed, names, period, day);
          return assigns[store.name].map(function (n) { return { text: n, color: "#16233f" }; });
        });
      await addPage(canvas);
    }
    // 個人別ページ（1人1ページ。マスには確定した店舗名だけを店舗の色で。希望マークは入れない）
    const people = peopleForAll(period);
    for (let i = 0; i < people.length; i++) {
      const name = people[i];
      let count = 0;
      for (let day = range.start; day <= range.end; day++) {
        const assigns = getDayAssignments(state.confirmed, names, period, day);
        names.forEach(function (s) { if (assigns[s].indexOf(name) >= 0) count++; });
      }
      const entry = findEntry(name);
      const storesLabel = entry && entry.stores.length ? "所属：" + entry.stores.join("・") : "所属：なし";
      const canvas = drawCalendarPage(
        name, "#16233f",
        periodLabel(period) + "　" + storesLabel + "　確定 " + count + " 回",
        period,
        function (day) {
          const assigns = getDayAssignments(state.confirmed, names, period, day);
          return names.filter(function (s) { return assigns[s].indexOf(name) >= 0; })
            .map(function (s) { return { text: s, color: colorOf(s) }; });
        });
      await addPage(canvas);
    }
    const pdfBytes = await doc.save();
    const blob = new Blob([pdfBytes], { type: "application/pdf" });
    const p = periodToParts(period);
    const fileName = "シフト表_" + periodToMonth(period) + "-" + (p.half === 1 ? "前半" : "後半") + ".pdf";
    const counts = "店舗別" + state.stores.length + "ページ＋個人別" + people.length + "ページ";
    // 「PDFを共有する」ボタン用に保持（共有シート対応ブラウザのみボタン表示）
    lastPdfFile = null;
    try {
      const f = new File([blob], fileName, { type: "application/pdf" });
      if (typeof navigator !== "undefined" && navigator.canShare && navigator.canShare({ files: [f] })) lastPdfFile = f;
    } catch (e) { lastPdfFile = null; }
    const sharePdfBtn = document.getElementById("share-pdf");
    if (sharePdfBtn) sharePdfBtn.hidden = !lastPdfFile;
    // Trip-Planner方式：完成したPDFを新しいタブで開き、共有は開いたPDFのメニュー（…）から行う
    const blobUrl = URL.createObjectURL(blob);
    if (pdfWin) {
      pdfWin.location.href = blobUrl;
      showNotice("シフト表のPDFを作成して開きました（" + counts + "）。共有するときは、開いたPDFのメニュー（…）から「共有」を選んでください。");
    } else {
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(blobUrl); }, 4000);
      showNotice("シフト表のPDFを作成しました（" + counts + "）。新しいタブで開けなかったためダウンロードしました。");
    }
  } catch (e) {
    if (pdfWin) { try { pdfWin.close(); } catch (e2) {} }
    showNotice("PDFを作成できませんでした。ネット接続を確認してもう一度試してください。");
  } finally {
    btn.disabled = false;
    btn.textContent = origText;
  }
}
document.getElementById("make-pdf").addEventListener("click", function () { makeShiftPdf(this); });
document.getElementById("share-pdf").addEventListener("click", async function () {
  if (!lastPdfFile) return;
  try {
    await navigator.share({ files: [lastPdfFile], title: lastPdfFile.name });
  } catch (e) { /* 共有がキャンセルされた場合は何もしない */ }
});

/* ---------- 書き出し／読み込み／初期化 ---------- */
document.getElementById("export-json").addEventListener("click", function () {
  const data = {
    app: "bar-shift-manager",
    version: 4,
    exportedAt: new Date().toISOString(),
    stores: state.stores,
    roster: state.roster,
    requests: state.requests,
    confirmed: state.confirmed
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "bar-shift-" + formatMonthValue(new Date()).replace("-", "") +
    String(new Date().getDate()).padStart(2, "0") + ".json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
});
/* ---------- バックアップリンク ---------- */
function applyBackup(data) {
  state.stores = normalizeStores(data.stores);
  state.roster = (data.roster || []).map(normalizeRosterEntry);
  const mig = migrateMonthKeyedData(data.requests || {}, data.confirmed || {});
  Object.keys(mig.requests).forEach(function (pid) { state.requests[pid] = mig.requests[pid]; });
  Object.keys(mig.confirmed).forEach(function (pid) { state.confirmed[pid] = mig.confirmed[pid]; });
  save();
  renderAll();
}
document.getElementById("make-backup").addEventListener("click", async function () {
  const btn = this;
  btn.disabled = true;
  try {
    const data = buildBackupData(state, formatMonthValue(new Date()));
    const code = await encodeBackup(data);
    const url = location.origin + location.pathname + "?openExternalBrowser=1#backup=" + code;
    const urlEl = document.getElementById("backup-url");
    urlEl.value = url;
    document.getElementById("backup-box").hidden = false;
    const nPeriods = Object.keys(data.requests).length;
    let meta = "約" + url.length + "文字／名簿 " + data.roster.length + "人／対象期間 " + nPeriods + "件";
    if (url.length > 8000) {
      meta += "（長いので、LINEに直接貼ると途中で切れることがあります。共有ボタンからメモやメールに送るのがおすすめです）";
    }
    document.getElementById("backup-meta").textContent = meta;
    const shareBtn = document.getElementById("share-backup");
    if (typeof navigator !== "undefined" && navigator.share) shareBtn.hidden = false;
    showNotice("バックアップリンクを作りました。");
  } catch (e) {
    showNotice("バックアップリンクの作成に失敗しました。");
  } finally {
    btn.disabled = false;
  }
});
document.getElementById("copy-backup").addEventListener("click", async function () {
  const urlEl = document.getElementById("backup-url");
  try {
    await navigator.clipboard.writeText(urlEl.value);
    showNotice("バックアップリンクをコピーしました。");
  } catch (e) {
    urlEl.select();
    document.execCommand("copy");
    showNotice("バックアップリンクをコピーしました。");
  }
});
document.getElementById("share-backup").addEventListener("click", async function () {
  const url = document.getElementById("backup-url").value;
  try {
    await navigator.share({ title: "シフト管理バックアップ", text: "シフト管理のバックアップリンクです。マネージャー用ページで開くと復元できます。", url: url });
  } catch (e) { /* 共有がキャンセルされた場合は何もしない */ }
});
document.getElementById("import-file").addEventListener("change", function () {
  const file = this.files && this.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function () {
    try {
      const data = JSON.parse(String(reader.result));
      if (!data || !Array.isArray(data.roster)) throw new Error("bad format");
      // 店舗リストが無い旧書き出し（version 3 以前）は初期3店舗を補う
      state.stores = normalizeStores(data.stores);
      state.roster = data.roster.map(normalizeRosterEntry);
      // 旧形式（月キー）の書き出しも、期間キーへ変換して読み込む
      const mig = migrateMonthKeyedData(data.requests || {}, data.confirmed || {});
      state.requests = mig.requests;
      state.confirmed = mig.confirmed;
      save();
      renderAll();
      showNotice("JSONを読み込みました。");
    } catch (e) {
      showNotice("JSONの読み込みに失敗しました。書き出したファイルを選んでください。");
    }
  };
  reader.readAsText(file);
  this.value = "";
});
document.getElementById("clear-all").addEventListener("click", function () {
  if (!confirm("この端末に保存された店舗・名簿・希望・確定をすべて消して初期状態に戻しますか？")) return;
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch (e) { /* ignore */ }
  state = defaultState();
  save();
  syncPeriodControls();
  setLinkPeriod(state.period);
  renderAll();
  showNotice("初期状態に戻しました。");
});

/* ---------- 初期化 ---------- */
function renderAll() {
  renderMainTabs();
  renderStores();
  renderRoster();
  renderStaffLink();
  renderUnsubmitted();
  renderGrids();
}
function init() {
  loadPdfLib().catch(function () { /* 先読みに失敗しても、PDF作成時に再試行する */ });
  fillMonthSelects(monthYearEl, monthMonthEl);
  fillMonthSelects(linkYearEl, linkMonthEl);
  syncPeriodControls();
  setLinkPeriod(state.period);
  renderAll();
  // バックアップリンク（#backup=）で開かれたら復元を確認する
  const braw = hashValue(location.hash, "backup");
  if (braw) {
    history.replaceState(null, "", location.pathname + location.search);
    decodeBackup(braw).then(function (data) {
      if (!data || data.kind !== "backup" || !Array.isArray(data.roster)) {
        showNotice("バックアップリンクの読み取りに失敗しました。");
        return;
      }
      const when = data.exportedAt ? new Date(data.exportedAt).toLocaleString("ja-JP") : "日時不明";
      const storeCount = Array.isArray(data.stores) ? data.stores.length : 0;
      if (confirm("バックアップから復元しますか？\n作成日時：" + when + "\n名簿：" + data.roster.length + "人／店舗：" + storeCount + "件\n名簿と店舗はバックアップの内容で置き換わり、期間データはバックアップ分が上書きされます。")) {
        applyBackup(data);
        showNotice("バックアップから復元しました。");
      }
    }).catch(function () {
      showNotice("バックアップリンクの読み取りに失敗しました。");
    });
    return;
  }
  // 提出リンク（#s=）で開かれたら自動取り込み
  const raw = hashValue(location.hash, "s");
  if (raw) {
    try {
      const data = decodeData(raw);
      if (data && data.type === "shift-request") importSubmission(data);
    } catch (e) {
      showNotice("提出リンクの読み取りに失敗しました。");
    }
    history.replaceState(null, "", location.pathname + location.search);
  }
}
init();
