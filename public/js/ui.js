(function () {
  var token = (document.querySelector('meta[name="csrf-token"]') || {}).content || "";
  function el(tag, cls, text) { var e = document.createElement(tag); e.className = cls || ""; if (text) e.textContent = text; if (tag === "button") e.type = "button"; return e; }
  function save(key, value) {
    return fetch("/api/feedback", { method: "POST", headers: { "Content-Type": "application/json", "x-csrf-token": token }, body: JSON.stringify({ key: key, value: value }) })
      .then(function (r) { if (!r.ok) throw new Error("save failed"); });
  }

  // Split confirm for every delete form
  document.addEventListener("submit", function (e) {
    var f = e.target;
    if (!/\/delete$/.test(f.getAttribute("action") || "") || f.dataset.ok) return;
    e.preventDefault(); e.stopPropagation();
    var btn = f.querySelector("button[type=submit]");
    if (!btn || f.querySelector(".split")) return;
    var box = el("span", "split"), yes = el("button", "danger btn-sm", "Confirm"), no = el("button", "ghost btn-sm", "Cancel");
    yes.onclick = function () { f.dataset.ok = "1"; box.remove(); btn.style.display = ""; f.requestSubmit(btn); };
    no.onclick = function () { box.remove(); btn.style.display = ""; btn.focus(); };
    box.append(yes, no); btn.style.display = "none"; f.append(box); no.focus();
  }, true);

  // Liquid tabs
  document.querySelectorAll(".seg").forEach(function (seg) {
    var blob = el("i", "blob");
    seg.classList.add("liquid"); seg.prepend(blob);
    function move() { var on = seg.querySelector("button.on"); if (on) { blob.style.width = on.offsetWidth + "px"; blob.style.transform = "translateX(" + on.offsetLeft + "px)"; } }
    seg.addEventListener("click", function () { setTimeout(move, 0); });
    window.addEventListener("resize", move); move();
  });

  // Optimistic update: paint first, roll back if the save fails
  function toggle(state, paint, key, value) {
    var old = { count: state.count, mine: state.mine };
    state.count += (value ? 1 : 0) - (state.mine ? 1 : 0); state.mine = value; paint();
    save(key, value).catch(function () { state.count = old.count; state.mine = old.mine; paint(); });
  }

  function decorate(root) {
  var notes = root.querySelectorAll('.note form[action$="/delete"]');
  var contacts = root.querySelectorAll('form[action^="/contacts/"][action$="/delete"]');
  if (!notes.length && !contacts.length) return;
  fetch("/api/feedback").then(function (r) { return r.ok ? r.json() : {}; }).catch(function () { return {}; }).then(function (data) {
    // Reaction dock on notes
    notes.forEach(function (f) {
      var id = f.getAttribute("action").split("/")[2], dock = el("div", "dock");
      ["👍", "❤️", "🎉"].forEach(function (emoji) {
        var key = "note:" + id + ":" + emoji, s = data[key] || { count: 0, mine: 0 }, b = el("button");
        function paint() { b.textContent = emoji + (s.count ? " " + s.count : ""); b.setAttribute("aria-pressed", !!s.mine); }
        b.onclick = function () { toggle(s, paint, key, s.mine ? 0 : 1); };
        paint(); dock.append(b);
      });
      f.closest(".note").append(dock);
    });
    // Liquid rating on customers (your own rating)
    contacts.forEach(function (f) {
      var key = "rating:" + f.getAttribute("action").split("/")[2], s = data[key] || { count: 0, mine: 0 };
      var box = el("div", "rate"), stars = [1, 2, 3, 4, 5].map(function (n) {
        var b = el("button", "", "★"); b.setAttribute("aria-label", n + " star");
        b.onclick = function () { toggle(s, paint, key, s.mine === n ? 0 : n); };
        box.append(b); return b;
      });
      function paint() { stars.forEach(function (b, i) { b.classList.toggle("fill", i < s.mine); }); }
      paint(); f.closest("tr").cells[0].append(box);
    });
  });
  }
  decorate(document);
  document.addEventListener("crm:content", function (e) { decorate(e.detail); });
})();
