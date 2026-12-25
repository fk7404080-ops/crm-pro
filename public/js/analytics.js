(function () {
  var meta = document.querySelector('meta[name="ga-id"]');
  if (!meta || !meta.content) return;
  var id = meta.content, choice = null;
  try { choice = localStorage.getItem("crmpro-analytics"); } catch (_e) {}
  function load() {
    window.dataLayer = window.dataLayer || [];
    function gtag() { window.dataLayer.push(arguments); }
    gtag("js", new Date()); gtag("config", id);
    var s = document.createElement("script"); s.async = true;
    s.src = "https://www.googletagmanager.com/gtag/js?id=" + encodeURIComponent(id);
    document.head.appendChild(s);
  }
  if (choice === "yes") return load();
  if (choice === "no") return;
  var bar = document.createElement("div");
  bar.style.cssText = "position:fixed;left:12px;right:12px;bottom:12px;z-index:999;padding:12px;background:#0f172a;color:#fff;border-radius:10px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap";
  bar.textContent = "Allow Google Analytics cookies?";
  [["Accept", "yes"], ["Decline", "no"]].forEach(function (o) {
    var b = document.createElement("button"); b.type = "button"; b.textContent = o[0];
    b.onclick = function () { try { localStorage.setItem("crmpro-analytics", o[1]); } catch (_e) {} bar.remove(); if (o[1] === "yes") load(); };
    bar.appendChild(b);
  });
  document.body.appendChild(bar);
})();
