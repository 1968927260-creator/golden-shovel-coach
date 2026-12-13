/**
 * 埋点 SDK（Web 端，约 1.2KB，无依赖）
 *
 * 设计要点：
 * 1. 不阻塞交互：事件进队列，满 20 条或静默 2 秒后批量 POST /api/track；
 * 2. 不丢尾部：页面隐藏/卸载时用 sendBeacon 兜底再发一次；
 * 3. 会话级 session_id 存 sessionStorage，用于算"多少人用了某个功能"而不是"点了多少次"；
 * 4. 全链路 try/catch：埋点永远不能把主功能搞挂。
 */
(function () {
  var KEY = "jcc_sid";
  var sid = "";
  try {
    sid = sessionStorage.getItem(KEY) || "";
    if (!sid) {
      sid = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      sessionStorage.setItem(KEY, sid);
    }
  } catch (e) { sid = "anon"; }

  var queue = [];
  var timer = null;

  function flush(urgent) {
    if (!queue.length) return;
    var batch = queue.splice(0, 100);
    var body = JSON.stringify({ session_id: sid, source: "web", events: batch });
    try {
      if (urgent && navigator.sendBeacon) {
        navigator.sendBeacon("/api/track", new Blob([body], { type: "application/json" }));
      } else {
        fetch("/api/track", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: body,
          keepalive: true,
        }).catch(function () {});
      }
    } catch (e) { /* 埋点失败不影响功能 */ }
  }

  function track(name, props) {
    try {
      queue.push({ name: name, props: props || {}, ts: Date.now() });
      if (queue.length >= 20) return flush();
      if (!timer) {
        timer = setTimeout(function () { timer = null; flush(); }, 2000);
      }
    } catch (e) {}
  }

  window.Track = { track: track, flush: flush, sessionId: function () { return sid; } };
  window.addEventListener("pagehide", function () { flush(true); });
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") flush(true);
  });
})();
