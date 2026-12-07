"use strict";
/* ============================================================
   スタッフ用アプリ
   - 名簿入りリンク staff.html#r=<base64url(JSON)> で名簿を受け取る
     （対象期間が入っていればその期間に固定。旧形式の対象月リンクは月全体に固定）
   - 期間は半月単位：前半＝1日〜15日／後半＝16日〜末日。期間IDは "2027-01-1" の形
   - カレンダーのセルをタップして 未入力→○→△→✕→未入力 と循環
   - 提出は manager.html#s=<base64url(JSON)> のリンクとして生成する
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
// URLハッシュ "#r=xxx" / "#s=xxx" から値を取り出す（なければ null）
function hashValue(hash, key) {
  if (!hash || hash.indexOf("#" + key + "=") !== 0) return null;
  return hash.slice(key.length + 2);
}
function monthToParts(ym) {
  const p = ym.split("-");
  return { y: Number(p[0]), m: Number(p[1]) };
}
function daysInMonth(ym) {
  const p = monthToParts(ym);
  return new Date(p.y, p.m, 0).getDate();
}
function firstWeekday(ym) { // その月1日の曜日（0=日）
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
// 期間IDから "YYYY-MM" を返す
function periodToMonth(pid) {
  const p = periodToParts(pid);
  return p ? p.y + "-" + String(p.m).padStart(2, "0") : null;
}
// 期間の日範囲 { start, end }（日にちの数字）
function periodRange(pid) {
  const p = periodToParts(pid);
  if (!p) return null;
  if (p.half === 1) return { start: 1, end: 15 };
  return { start: 16, end: daysInMonth(periodToMonth(pid)) };
}
// "2027年1月 後半（16日〜31日）" のような表示用ラベル
function periodLabel(pid) {
  const p = periodToParts(pid);
  if (!p) return "";
  const r = periodRange(pid);
  return p.y + "年" + p.m + "月 " + (p.half === 1 ? "前半" : "後半") +
    "（" + r.start + "日〜" + r.end + "日）";
}
// バッジ用："2027年1月 後半分"
function periodShortLabel(pid) {
  const p = periodToParts(pid);
  if (!p) return "";
  return p.y + "年" + p.m + "月 " + (p.half === 1 ? "前半" : "後半") + "分";
}
// 名簿ペイロードから対象期間を取り出す（不正なら null）
function rosterPeriod(data) {
  if (data && isValidPeriod(data.period)) return data.period;
  return null;
}
// 名簿ペイロードから対象月を取り出す（旧形式リンク用。"YYYY-MM" 形式でなければ null）
function rosterMonth(data) {
  if (data && typeof data.month === "string" && /^\d{4}-\d{2}$/.test(data.month)) {
    const p = monthToParts(data.month);
    if (p.m >= 1 && p.m <= 12) return data.month;
  }
  return null;
}
// [start, end] の日を含む週だけを返す（日曜始まり・範囲外の日は null）
function periodWeeks(ym, start, end) {
  const total = daysInMonth(ym);
  const first = firstWeekday(ym);
  const cells = [];
  for (let i = 0; i < first; i++) cells.push(null);
  for (let d = 1; d <= total; d++) cells.push(d);
  while (cells.length % 7) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) {
    const week = cells.slice(i, i + 7);
    const has = week.some(function (d) { return d !== null && d >= start && d <= end; });
    if (has) {
      weeks.push(week.map(function (d) {
        return (d !== null && d >= start && d <= end) ? d : null;
      }));
    }
  }
  return weeks;
}
const MARK_CYCLE = ["", "○", "△", "✕"];
function nextMark(cur) {
  const i = MARK_CYCLE.indexOf(cur);
  return MARK_CYCLE[(i + 1) % MARK_CYCLE.length];
}
// 提出データを作る（未入力の日は含めない）
// target は { period: "2027-01-1" }（期間指定）か { month: "2027-01" }（月単位の旧運用）
function buildSubmission(name, target, marks) {
  const out = {};
  Object.keys(marks).forEach(function (day) {
    if (marks[day]) out[day] = marks[day];
  });
  const sub = {
    type: "shift-request",
    name: name,
    marks: out,
    submittedAt: new Date().toISOString()
  };
  if (target.period) sub.period = target.period;
  else sub.month = target.month;
  return sub;
}
// === TESTABLE-END ===

const SAMPLE_ROSTER = ["マスター", "さくら", "れお", "みお", "そら"];
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

const nameSelect = document.getElementById("name-select");
const monthYearEl = document.getElementById("month-year");
const monthMonthEl = document.getElementById("month-month");
const halfSelect = document.getElementById("half-select");
const rosterNote = document.getElementById("roster-note");
const calendarEl = document.getElementById("calendar");
const summaryEl = document.getElementById("cal-summary");
const noticeEl = document.getElementById("notice");
const resultEl = document.getElementById("result");
const linkText = document.getElementById("link-text");

// 編集中の下書き（名前|期間キー → { "1": "○", ... }）。この画面を開いている間だけ保持する。
const drafts = {};

function showNotice(msg) {
  noticeEl.textContent = msg;
  noticeEl.classList.add("show");
}

// 名簿の決定：#r= リンクがあればそれを使い、なければサンプル名簿
function loadRoster() {
  const raw = hashValue(location.hash, "r");
  if (raw) {
    try {
      const data = decodeData(raw);
      if (data && data.type === "roster" && Array.isArray(data.names) && data.names.length) {
        return { names: data.names, fromLink: true, period: rosterPeriod(data), month: rosterMonth(data) };
      }
    } catch (e) { /* 壊れたリンクはサンプルに落とす */ }
  }
  return { names: SAMPLE_ROSTER.slice(), fromLink: false, period: null, month: null };
}

const roster = loadRoster();

// 年・月の選択（端末により動かない月ピッカー入力の代わりに select で選ぶ）
function fillMonthSelects() {
  const y0 = new Date().getFullYear() - 1;
  monthYearEl.innerHTML = "";
  for (let y = y0; y <= y0 + 3; y++) {
    const o = document.createElement("option");
    o.value = String(y);
    o.textContent = y + "年";
    monthYearEl.appendChild(o);
  }
  monthMonthEl.innerHTML = "";
  for (let m = 1; m <= 12; m++) {
    const o = document.createElement("option");
    o.value = String(m).padStart(2, "0");
    o.textContent = m + "月";
    monthMonthEl.appendChild(o);
  }
}
function monthSelectValue() {
  if (!monthYearEl.value || !monthMonthEl.value) return "";
  return monthYearEl.value + "-" + monthMonthEl.value;
}
function setMonthSelects(ym) {
  const p = String(ym || "").split("-");
  if (p.length === 2) { monthYearEl.value = p[0]; monthMonthEl.value = p[1]; }
}
function setMonthDisabled(disabled) {
  monthYearEl.disabled = disabled;
  monthMonthEl.disabled = disabled;
}

// 現在の表示対象 { ym, start, end, key }。期間リンクならその期間、旧形式リンクなら月全体、
// リンクなしなら「月＋前半/後半」の選択中の期間
function viewInfo() {
  if (roster.period) {
    const r = periodRange(roster.period);
    return { ym: periodToMonth(roster.period), start: r.start, end: r.end, key: roster.period };
  }
  const ym = monthSelectValue();
  if (!ym) return null;
  if (roster.month) {
    // 旧形式リンク（対象月のみ）：月全体が対象
    return { ym: ym, start: 1, end: daysInMonth(ym), key: ym };
  }
  const pid = ym + "-" + halfSelect.value;
  const r = periodRange(pid);
  if (!r) return null;
  return { ym: ym, start: r.start, end: r.end, key: pid };
}

function currentKey() {
  const info = viewInfo();
  return nameSelect.value + "|" + (info ? info.key : "");
}
function currentMarks() {
  const key = currentKey();
  if (!drafts[key]) drafts[key] = {};
  return drafts[key];
}

function markClass(mark) {
  if (mark === "○") return "o";
  if (mark === "△") return "t";
  if (mark === "✕") return "x";
  return "";
}

function monthLabelText(ym) {
  const p = monthToParts(ym);
  return p.y + "年" + p.m + "月";
}

function renderCalendar() {
  const info = viewInfo();
  if (!info) return;
  const marks = currentMarks();
  calendarEl.innerHTML = "";
  const weeks = periodWeeks(info.ym, info.start, info.end);
  weeks.forEach(function (week) {
    week.forEach(function (day, wd) {
      if (day === null) {
        const blank = document.createElement("div");
        blank.className = "cell blank";
        calendarEl.appendChild(blank);
        return;
      }
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "cell" + (wd === 0 ? " sun" : wd === 6 ? " sat" : "");
      const mark = marks[String(day)] || "";
      if (mark) cell.classList.add("has");
      const dEl = document.createElement("span");
      dEl.className = "d";
      dEl.textContent = day + "（" + WEEKDAYS[wd] + "）";
      const mEl = document.createElement("span");
      mEl.className = "m " + markClass(mark);
      mEl.textContent = mark;
      cell.appendChild(dEl);
      cell.appendChild(mEl);
      cell.addEventListener("click", function () {
        marks[String(day)] = nextMark(marks[String(day)] || "");
        if (!marks[String(day)]) delete marks[String(day)];
        renderCalendar();
      });
      calendarEl.appendChild(cell);
    });
  });
  const counts = { "○": 0, "△": 0, "✕": 0 };
  Object.keys(marks).forEach(function (k) { if (counts[marks[k]] !== undefined) counts[marks[k]]++; });
  const filled = counts["○"] + counts["△"] + counts["✕"];
  const total = info.end - info.start + 1;
  summaryEl.textContent =
    "○ " + counts["○"] + "日／△ " + counts["△"] + "日／✕ " + counts["✕"] +
    "日（未入力 " + (total - filled) + "日）";
}

function init() {
  // 曜日ヘッダ
  const weekEl = document.getElementById("cal-week");
  WEEKDAYS.forEach(function (w, i) {
    const s = document.createElement("span");
    s.textContent = w;
    if (i === 0) s.className = "sun";
    if (i === 6) s.className = "sat";
    weekEl.appendChild(s);
  });
  // 名前セレクト
  roster.names.forEach(function (n) {
    const opt = document.createElement("option");
    opt.value = n;
    opt.textContent = n;
    nameSelect.appendChild(opt);
  });
  rosterNote.textContent = roster.fromLink
    ? "名簿入りリンクから開いています（スタッフ " + roster.names.length + " 名）。"
    : "リンクなしで開いたため、サンプル名簿で動作しています。";
  fillMonthSelects();
  const badge = document.getElementById("month-badge");
  if (roster.period) {
    // リンクに対象期間が入っていたら、その期間の日だけを表示して変更できないように固定する
    setMonthSelects(periodToMonth(roster.period));
    setMonthDisabled(true);
    halfSelect.value = String(periodToParts(roster.period).half);
    halfSelect.disabled = true;
    badge.textContent = periodShortLabel(roster.period) + "（このリンク専用・変更できません）";
    badge.hidden = false;
  } else if (roster.month) {
    // 旧形式リンク（対象月のみ）：その月全体を初期表示にして変更できないように固定する
    setMonthSelects(roster.month);
    setMonthDisabled(true);
    halfSelect.disabled = true;
    badge.textContent = monthLabelText(roster.month) + "分（このリンク専用・変更できません）";
    badge.hidden = false;
  } else {
    setMonthSelects(nextMonthValue());
  }
  nameSelect.addEventListener("change", renderCalendar);
  monthYearEl.addEventListener("change", renderCalendar);
  monthMonthEl.addEventListener("change", renderCalendar);
  halfSelect.addEventListener("change", renderCalendar);
  renderCalendar();
}

document.getElementById("make-link").addEventListener("click", function () {
  const name = nameSelect.value;
  const info = viewInfo();
  if (!name) { showNotice("名前を選んでください。"); return; }
  if (!info) { showNotice("月を選んでください。"); return; }
  const target = roster.period ? { period: roster.period }
    : roster.month ? { month: info.ym }
    : { period: info.key };
  const submission = buildSubmission(name, target, currentMarks());
  if (!Object.keys(submission.marks).length) {
    showNotice("まだ1日も入力されていません。カレンダーをタップしてから提出してください。");
    return;
  }
  const url = new URL("manager.html", location.href);
  url.search = "openExternalBrowser=1"; // LINEから開いたときにデフォルトブラウザで開くための公式パラメータ
  url.hash = "s=" + encodeData(submission);
  linkText.value = url.toString();
  const whenLabel = target.period ? periodLabel(target.period) : monthLabelText(info.ym);
  const lineText = "シフト希望を提出します（" + name + "／" + whenLabel + "）\n" + url.toString();
  document.getElementById("line-btn").href =
    "https://line.me/R/msg/text/?" + encodeURIComponent(lineText);
  resultEl.hidden = false;
  resultEl.scrollIntoView({ behavior: "smooth", block: "center" });
});

document.getElementById("copy-btn").addEventListener("click", function () {
  const btn = this;
  function done() {
    btn.textContent = "コピーしました";
    setTimeout(function () { btn.textContent = "リンクをコピー"; }, 1600);
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(linkText.value).then(done, function () {
      linkText.select();
      document.execCommand("copy");
      done();
    });
  } else {
    linkText.select();
    document.execCommand("copy");
    done();
  }
});

init();
