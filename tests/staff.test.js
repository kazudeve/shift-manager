// GitHub Actions でも実行される動作テスト（簡易DOMスタブ）
// staff.js の簡易DOMスタブによる動作テスト（前半/後半の選択）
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
  scrollIntoView() {}
  select() {}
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
var location = { hash: "", href: "https://example.jp/shift-manager/staff.html", pathname: "/shift-manager/staff.html", search: "" };
var navigator = {};
var window = globalThis;

const src = fs.readFileSync(require("path").join(__dirname, "..", "staff.js"), "utf8");
const test = `
;(function () {
  // リンクなし（サンプル名簿）：年・月＋前半/後半が選べる
  assert.strictEqual(monthYearEl.disabled, false);
  assert.strictEqual(monthMonthEl.disabled, false);
  assert.strictEqual(halfSelect.disabled, false);
  // 年・月の選択肢が入っている（昨年〜3年後／1〜12月）
  assert.strictEqual(monthYearEl.children.length, 4);
  assert.strictEqual(monthMonthEl.children.length, 12);
  monthYearEl.value = "2027";
  monthMonthEl.value = "01";
  halfSelect.value = "2";
  let info = viewInfo();
  assert.strictEqual(info.key, "2027-01-2");
  assert.strictEqual(info.start, 16);
  assert.strictEqual(info.end, 31);
  halfSelect.value = "1";
  info = viewInfo();
  assert.strictEqual(info.key, "2027-01-1");
  assert.strictEqual(info.start, 1);
  assert.strictEqual(info.end, 15);
  // 提出データは period を持つ（month ではない）
  const sub = buildSubmission("さくら", { period: info.key }, { "3": "○" });
  assert.strictEqual(sub.period, "2027-01-1");
  assert.strictEqual(sub.month, undefined);
  console.log("STAFF_TEST_OK");
})();
`;
eval(src + test);
// 提出リンクには LINE の外部ブラウザパラメータが付く（リンク生成はクリックハンドラ内のためソースで確認）
assert.ok(src.indexOf("openExternalBrowser=1") >= 0, "提出リンクの外部ブラウザパラメータ");
