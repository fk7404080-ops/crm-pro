// Live search (debounced) with skeleton rows, magnetic Save buttons and the call timer.
(function () {
  var csrf = (document.querySelector('meta[name="csrf-token"]') || {}).content || "";
  var timer = null, request = null;

  function skeleton(box) {
    var list = document.createElement("div");
    list.className = "skeleton";
    for (var i = 0; i < 6; i++) list.appendChild(document.createElement("i"));
    box.setAttribute("aria-busy", "true");
    box.replaceChildren(list);
  }

  function load(url) {
    var box = document.querySelector("[data-results]");
    if (request) request.abort();
    request = new AbortController();
    var waiting = setTimeout(function () { skeleton(box); }, 120);
    fetch(url, { signal: request.signal })
      .then(function (r) { if (!r.ok || r.redirected) throw new Error("reload"); return r.text(); })
      .then(function (html) {
        clearTimeout(waiting);
        var doc = new DOMParser().parseFromString(html, "text/html");
        var next = doc.querySelector("[data-results]");
        box.replaceWith(next);
        var line = document.querySelector("[data-count-line]"), fresh = doc.querySelector("[data-count-line]");
        if (line && fresh) line.textContent = fresh.textContent;
        history.replaceState(null, "", url);
        document.dispatchEvent(new CustomEvent("crm:content", { detail: next }));
      })
      .catch(function (err) {
        clearTimeout(waiting);
        if (err.name !== "AbortError") window.location.assign(url);
      });
  }

  function formUrl(form) {
    return (form.getAttribute("action") || window.location.pathname) + "?" + new URLSearchParams(new FormData(form));
  }
  function liveForm(el) {
    var form = el.closest("form[data-live-search]");
    return form && document.querySelector('[data-results="' + form.dataset.liveSearch + '"]') ? form : null;
  }
  ["input", "change", "submit"].forEach(function (type) {
    document.addEventListener(type, function (e) {
      var form = liveForm(e.target);
      if (!form) return;
      if (type === "submit") e.preventDefault();
      clearTimeout(timer);
      timer = setTimeout(function () { load(formUrl(form)); }, type === "input" ? 350 : 0);
    });
  });
  document.addEventListener("click", function (e) {
    var link = e.target.closest(".pager a");
    if (!link || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    load(link.href);
  });

  // Save without a reload.
  document.addEventListener("submit", function (e) {
    var form = e.target.closest("form[data-bookmark]");
    if (!form) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    var button = form.querySelector("button");
    fetch(form.action, { method: "POST", headers: { "x-requested-with": "fetch", "x-csrf-token": csrf } })
      .then(function (r) { if (!r.ok) throw new Error(); return r.json(); })
      .then(function (data) {
        button.textContent = data.saved ? "★ Saved" : "☆ Save";
        button.setAttribute("aria-pressed", data.saved);
      })
      .catch(function () { window.location.reload(); });
  }, true);

  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    document.addEventListener("pointermove", function (e) {
      var b = e.target.closest(".magnetic");
      document.querySelectorAll(".magnetic.pulled").forEach(function (x) { if (x !== b) { x.style.transform = ""; x.classList.remove("pulled"); } });
      if (!b || e.pointerType !== "mouse") return;
      var r = b.getBoundingClientRect();
      b.classList.add("pulled");
      b.style.transform = "translate(" + (e.clientX - r.left - r.width / 2) * 0.2 + "px," + (e.clientY - r.top - r.height / 2) * 0.3 + "px)";
    });
  }

  // The phone app places the call; this bar times it and logs it to the record.
  document.addEventListener("click", function (e) {
    var link = e.target.closest("[data-call]");
    if (!link || document.querySelector(".callbar")) return;
    var type = (window.location.pathname.match(/\/(leads|contacts)/) || [])[1];
    var bar = document.createElement("div"), label = document.createElement("span");
    var save = document.createElement("button"), drop = document.createElement("button");
    var started = Date.now();
    bar.className = "callbar";
    bar.setAttribute("role", "status");
    save.textContent = "End and log";
    drop.textContent = "Dismiss";
    drop.className = "ghost";
    save.type = drop.type = "button";
    var seconds = function () { return Math.round((Date.now() - started) / 1000); };
    var tick = function () { label.textContent = "Call with " + link.dataset.name + " · " + seconds() + "s"; };
    var close = function () { clearInterval(clock); bar.remove(); };
    var clock = setInterval(tick, 1000);
    tick();
    save.onclick = function () {
      save.disabled = true;
      fetch("/records/" + type + "/" + link.dataset.call + "/call", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrf },
        body: JSON.stringify({ seconds: seconds() }),
      }).then(function (r) {
        if (!r.ok) throw new Error();
        close();
      }).catch(function () { save.disabled = false; label.textContent = "Could not log the call. Try again."; });
    };
    drop.onclick = close;
    bar.append(label, save, drop);
    document.body.appendChild(bar);
  });
})();
