/**
 * 小工具埋点 SDK（离线版）
 *
 * 小工具运行在完全离线的沙箱里：没有 fetch/XHR，事件不能直接上报。
 * 所以这里只做「本地缓冲 + 结构化」，让埋点口径和 Web 端完全一致：
 *   Track.track('recommend_click', {units: 5})
 * 数据落在 localStorage（平台按小工具隔离，不保证永久），
 * 需要复盘时在调试环境执行 Track.dump() 取出来对照 Web 端同名事件。
 *
 * 为什么还要埋：小工具里最该回答的问题是「用户摆完盘会不会点推荐、推荐后会不会一键摆盘」，
 * 这条漏斗只能靠同一套事件名跨端对比。
 */
(function () {
  var KEY = "jcc_events";
  var MAX = 300;                 // 环形缓冲，避免写爆 localStorage
  var buffer = [];
  var sid = "";

  function now() { return Date.now(); }

  function load() {
    try {
      buffer = JSON.parse(localStorage.getItem(KEY) || "[]") || [];
      sid = localStorage.getItem("jcc_sid") || "";
      if (!sid) {
        sid = "mt" + Math.random().toString(36).slice(2, 8) + now().toString(36);
        localStorage.setItem("jcc_sid", sid);
      }
    } catch (e) { buffer = []; sid = "mt-anon"; }
  }

  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(buffer)); } catch (e) {}
  }

  function track(name, props) {
    buffer.push({ name: name, props: props || {}, ts: now() });
    if (buffer.length > MAX) buffer = buffer.slice(buffer.length - MAX);
    persist();
  }

  function dump() { return { session_id: sid, events: buffer.slice() }; }

  /** 按事件名聚合，用于快速看漏斗有没有被打通 */
  function summary() {
    var map = {};
    buffer.forEach(function (e) { map[e.name] = (map[e.name] || 0) + 1; });
    return map;
  }

  function clear() { buffer = []; persist(); }

  load();
  window.Track = { track: track, dump: dump, summary: summary, clear: clear, sessionId: function () { return sid; } };
})();
