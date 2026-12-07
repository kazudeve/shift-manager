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
var navigator = {};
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
  assert.ok(noticeEl.textContent.indexOf("PDFを作成しました") >= 0, "PDF作成の通知: " + noticeEl.textContent);
  assert.ok(noticeEl.textContent.indexOf("店舗別3ページ＋個人別5ページ") >= 0, "ページ数: " + noticeEl.textContent);
  console.log("MANAGER_TEST_OK");
})().catch(function (e) { console.error("FAIL", e); process.exit(1); });
`;
eval(src + test);
