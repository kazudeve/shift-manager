// GitHub Actions でも実行される動作テスト（簡易DOMスタブ）
// manager.js の簡易DOMスタブによる動作テスト（初期化・タップ循環・PDF生成ロジック）
"use strict";
const fs = require("fs");
const assert = require("assert");

class El {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.style = {}; this._listeners = {};
    this.classList = { add() {}, remove() {}, toggle() {} };
    this.value = ""; this.textContent = ""; this._html = ""; this.disabled = false; this.hidden = false;
  }
  set innerHTML(v) { this._html = v; }
  get innerHTML() { return this._html; }
  appendChild(c) { this.children.push(c); return c; }
  remove() {}
  addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
  setAttribute(k, v) { this["attr_" + k] = v; }
  getAttribute(k) { return this["attr_" + k]; }
  closest() { return null; }
  click() {}
  select() {}
  getContext() {
    return new Proxy({}, { get: (t, p) => (p === "canvas" ? this : function () {}), set: () => true });
  }
  toBlob(cb) { cb({ arrayBuffer: () => Promise.resolve(new ArrayBuffer(16)) }); }
}
const byId = {};
var document = {
  getElementById(id) { if (!byId[id]) byId[id] = new El("div"); return byId[id]; },
  createElement(tag) { return new El(tag); },
  createTextNode(t) { return { text: t }; },
  head: new El("head"),
  body: new El("body"),
  execCommand() { return true; }
};
var localStorage = {
  _m: {},
  getItem(k) { return k in this._m ? this._m[k] : null; },
  setItem(k, v) { this._m[k] = String(v); },
  removeItem(k) { delete this._m[k]; }
};
var location = { hash: "", href: "https://example.jp/shift-manager/manager.html", pathname: "/shift-manager/manager.html", search: "" };
var history = { replaceState() {} };
var navigator = {
  canShare: function (data) { return !!(data && data.files && data.files.length); },
  share: function (data) { globalThis.__sharedWith = data; return Promise.resolve(); }
};
globalThis.__pdfWin = { location: {}, close: function () { this.closed = true; } };
globalThis.open = function () { return globalThis.__pdfWin; };
var window = globalThis;
window.PDFLib = {
  PDFDocument: {
    create: async () => ({
      _pages: 0,
      embedJpg: async () => ({}),
      addPage() { this._pages++; return { drawImage() {} }; },
      save: async () => new Uint8Array([37, 80, 68, 70])
    })
  }
};
global.URL.createObjectURL = () => "blob:fake";
global.URL.revokeObjectURL = () => {};

const src = fs.readFileSync(require("path").join(__dirname, "..", "manager.js"), "utf8");

const test = `
;(async function () {
  // 初期化が例外なく終わっていること（init は読み込み時に実行済み）
  assert.strictEqual(typeof renderAllGrid, "function");
  // 全体グリッドが描画されている（店舗タブ前提の要素に依存していない）
  assert.ok(gridAllEl.innerHTML.indexOf("マスター") >= 0, "grid-all に名簿が出る");
  // 期間カレンダー（月曜始まり・期間内のみ）
  const w2 = periodCalendarWeeks("2026-12-2");
  assert.strictEqual(w2.length, 3);
  assert.deepStrictEqual(w2[0], [null, null, 16, 17, 18, 19, 20]);
  assert.deepStrictEqual(w2[2], [28, 29, 30, 31, null, null, null]);
  const w1 = periodCalendarWeeks("2026-12-1");
  assert.deepStrictEqual(w1[w1.length - 1], [14, 15, null, null, null, null, null]);
  // タップ循環：さくら（所属=曽根のみ）は 曽根 → 未確定
  const clickFn = gridAllEl._listeners.click[0];
  assert.ok(clickFn, "grid-all に click ハンドラがある");
  const period = state.period;
  const dayStr = String(periodRange(period).start);
  const fakeTd = { getAttribute: (k) => (k === "data-name" ? "さくら" : dayStr) };
  clickFn({ target: { closest: () => fakeTd } });
  let assigns = getDayAssignments(state.confirmed, storeNameList(), period, dayStr);
  assert.ok(assigns["曽根"].indexOf("さくら") >= 0, "1タップで曽根に確定");
  // 確定マスに店舗色の背景が付く
  assert.ok(gridAllEl.innerHTML.indexOf("background:") >= 0, "確定マスに背景色");
  clickFn({ target: { closest: () => fakeTd } });
  assigns = getDayAssignments(state.confirmed, storeNameList(), period, dayStr);
  assert.ok(assigns["曽根"].indexOf("さくら") < 0, "2タップで未確定に戻る");
  // 年・月のプルダウンが初期化され、期間変更がリンク期間にも追随する
  assert.strictEqual(monthYearEl.children.length, 4, "年の選択肢");
  assert.strictEqual(monthMonthEl.children.length, 12, "月の選択肢");
  assert.strictEqual(linkPeriod(), state.period, "リンク期間＝表示期間で初期化");
  monthYearEl.value = "2027";
  monthMonthEl.value = "03";
  halfSelect.value = "1";
  onDisplayPeriodChange();
  assert.strictEqual(state.period, "2027-03-1", "表示期間が年月+前半で決まる");
  assert.strictEqual(linkPeriod(), "2027-03-1", "リンク期間も追随");
  // PDF生成（pdf-lib スタブ＋canvas スタブで最後まで通る）
  const btn = document.getElementById("make-pdf");
  await makeShiftPdf(btn);
  // Trip-Planner方式：完成したPDFは新しいタブで開かれる
  assert.strictEqual(globalThis.__pdfWin.location.href, "blob:fake", "PDFが新しいタブで開く");
  assert.ok(noticeEl.textContent.indexOf("開きました") >= 0, "PDF作成の通知: " + noticeEl.textContent);
  assert.ok(noticeEl.textContent.indexOf("店舗別3ページ＋個人別5ページ") >= 0, "ページ数: " + noticeEl.textContent);
  // スタッフ用リンクには LINE の外部ブラウザパラメータが付く
  assert.ok(staffLinkEl.value.indexOf("?openExternalBrowser=1#r=") >= 0, "スタッフリンク: " + staffLinkEl.value);
  // バックアップ（リンク形式）：直近3か月分の期間だけが対象になること
  const bkState = {
    stores: state.stores, roster: state.roster,
    requests: { "2026-09-2": { p1: {} }, "2026-10-1": { p1: {} }, "2026-11-2": { p1: {} }, "2026-12-1": { p1: {} }, "2027-01-1": { p1: {} } },
    confirmed: { "2026-09-1": { p1: {} }, "2026-12-2": { p1: {} } }
  };
  const bk = buildBackupData(bkState, "2026-12");
  assert.deepStrictEqual(Object.keys(bk.requests).sort(), ["2026-10-1", "2026-11-2", "2026-12-1"], "バックアップ対象の期間（希望）");
  assert.deepStrictEqual(Object.keys(bk.confirmed), ["2026-12-2"], "バックアップ対象の期間（確定）");
  assert.strictEqual(bk.kind, "backup");
  assert.strictEqual(bk.roster.length, bkState.roster.length, "名簿は全員分");
  // 符号化→復号の往復（gzip が使える環境では z、無ければ j）
  const code = await encodeBackup(bk);
  assert.ok(code.charAt(0) === "z" || code.charAt(0) === "j", "接頭辞: " + code.charAt(0));
  const back = await decodeBackup(code);
  assert.strictEqual(back.kind, "backup");
  assert.deepStrictEqual(Object.keys(back.requests).sort(), ["2026-10-1", "2026-11-2", "2026-12-1"], "往復後の期間");
  console.log("MANAGER_TEST_OK");
})().catch(function (e) { console.error("FAIL", e); process.exit(1); });
`;
eval(src + test);
