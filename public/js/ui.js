(function () {
  "use strict";

  var REACTIONS = [
    { emoji: "👍", label: "Like" },
    { emoji: "❤️", label: "Love" },
    { emoji: "🎉", label: "Celebrate" },
    { emoji: "🔥", label: "Insightful" },
    { emoji: "👏", label: "Support" },
  ];

  function csrfToken() {
    return (document.querySelector('meta[name="csrf-token"]') || {}).content || "";
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    if (tag === "button") e.type = "button";
    return e;
  }

  function saveFeedback(key, value) {
    return fetch("/api/feedback", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "x-csrf-token": csrfToken(),
      },
      body: JSON.stringify({ key: key, value: value }),
    }).then(function (r) {
      return r.json().then(function (data) {
        if (!r.ok || !data.ok) throw new Error(data.error || "Save failed");
        return data;
      });
    });
  }

  // 1. Split confirm for destructive & sensitive forms
  function needsSplitConfirm(form) {
    if (form.dataset.ok === "1") return false;
    if (form.hasAttribute("data-split-confirm")) return true;
    var action = form.getAttribute("action") || "";
    return /\/(delete|revoke|disable)$/.test(action) || /\/complaints\/resolve\//.test(action);
  }

  document.addEventListener(
    "submit",
    function (e) {
      var f = e.target;
      if (!f || f.tagName !== "FORM" || !needsSplitConfirm(f)) return;
      e.preventDefault();
      e.stopImmediatePropagation();

      var btn = f.querySelector("button[type=submit]");
      if (!btn || f.querySelector(".split")) return;

      var confirmLabel = f.getAttribute("data-split-confirm") || "Confirm";
      var box = el("span", "split");
      var yes = el("button", "danger btn-sm split-confirm", confirmLabel);
      var no = el("button", "ghost btn-sm split-cancel", "Cancel");

      function restore() {
        box.remove();
        btn.style.display = "";
        btn.focus();
      }

      yes.onclick = function () {
        f.dataset.ok = "1";
        box.remove();
        btn.style.display = "";
        f.requestSubmit(btn);
      };
      no.onclick = restore;
      box.addEventListener("keydown", function (ke) {
        if (ke.key === "Escape") {
          ke.preventDefault();
          restore();
        }
      });

      box.append(yes, no);
      btn.style.display = "none";
      btn.after(box);
      no.focus();
    },
    true,
  );

  // 2. Liquid tabs (glass pill indicator + real panel / chart switching)
  function initLiquidTabs(root) {
    root.querySelectorAll(".seg").forEach(function (seg) {
      if (seg.dataset.liquidReady === "1") return;
      seg.dataset.liquidReady = "1";
      seg.classList.add("liquid");
      if (!seg.getAttribute("role")) seg.setAttribute("role", "tablist");

      var blob = seg.querySelector(".blob");
      if (!blob) {
        blob = el("i", "blob");
        blob.setAttribute("aria-hidden", "true");
        seg.prepend(blob);
      }

      function tabs() {
        return Array.prototype.slice.call(seg.querySelectorAll("button, a.seg-tab"));
      }

      function moveTo(targetEl) {
        var on = targetEl || seg.querySelector(".on");
        if (!on) return;
        blob.style.width = on.offsetWidth + "px";
        blob.style.transform = "translateX(" + on.offsetLeft + "px)";
      }

      function activateTab(tab) {
        tabs().forEach(function (t) {
          var isOn = t === tab;
          t.classList.toggle("on", isOn);
          t.setAttribute("aria-selected", isOn ? "true" : "false");
        });
        moveTo(tab);

        var group = seg.getAttribute("data-tab-group");
        var target = tab.getAttribute("data-tab-target");
        if (group && target) {
          document.querySelectorAll('[data-tab-panel-group="' + group + '"]').forEach(function (panel) {
            var panelKey = panel.getAttribute("data-tab-panel");
            var show = target === "all" || panelKey === target;
            panel.hidden = !show;
          });
        }

        if (seg.hasAttribute("data-engagement-seg")) {
          switchDashboardEngagement(target || "monthly");
        }
      }

      tabs().forEach(function (tab) {
        if (!tab.getAttribute("role")) tab.setAttribute("role", "tab");
        tab.setAttribute("aria-selected", tab.classList.contains("on") ? "true" : "false");
        tab.addEventListener("click", function () {
          activateTab(tab);
        });
      });

      window.addEventListener("resize", function () { moveTo(null); });
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(function () { moveTo(null); });
      }
      window.requestAnimationFrame(function () { moveTo(null); });
    });
  }

  function switchDashboardEngagement(mode) {
    var barsEl = document.getElementById("dashEngagementBars");
    var subEl = document.getElementById("dashEngagementSub");
    if (!barsEl) return;
    var payload;
    try {
      payload = JSON.parse(barsEl.getAttribute("data-engagement") || "{}");
    } catch (_) {
      return;
    }
    var list = mode === "annually" ? payload.quarters : payload.months;
    if (!Array.isArray(list)) return;
    if (subEl) {
      subEl.textContent = mode === "annually" ? "New leads across the last 6 quarters" : "New leads added by month";
    }
    barsEl.replaceChildren();
    list.forEach(function (item) {
      var bar = el("div", "bar");
      var top = el("span", "", String(item.count));
      var fill = el("div");
      fill.style.height = (item.pct || 0) + "%";
      var label = el("span", "", item.label);
      bar.append(top, fill, label);
      barsEl.appendChild(bar);
    });
  }

  // 3. Optimistic reactions & liquid rating helpers
  function toggleReaction(state, paint, key, value) {
    var old = { count: state.count, mine: state.mine };
    state.count += (value ? 1 : 0) - (state.mine ? 1 : 0);
    state.mine = value;
    paint();
    saveFeedback(key, value)
      .then(function (res) {
        state.count = res.count;
        state.mine = res.mine;
        paint();
      })
      .catch(function () {
        state.count = old.count;
        state.mine = old.mine;
        paint();
      });
  }

  function submitRating(state, paint, key, nextVal) {
    var old = { count: state.count, mine: state.mine, avg: state.avg };
    var hadMine = state.mine > 0;
    var approxCount = state.count + (nextVal ? (hadMine ? 0 : 1) : hadMine ? -1 : 0);
    state.mine = nextVal;
    if (approxCount <= 0) {
      state.count = 0;
      state.avg = 0;
    } else if (!hadMine && nextVal > 0 && old.count === 0) {
      state.count = 1;
      state.avg = nextVal;
    } else {
      state.count = approxCount;
    }
    paint();

    saveFeedback(key, nextVal)
      .then(function (res) {
        state.count = res.count;
        state.mine = res.mine;
        state.avg = res.avg;
        paint();
      })
      .catch(function () {
        state.count = old.count;
        state.mine = old.mine;
        state.avg = old.avg;
        paint();
      });
  }

  function buildReactionDock(prefix, data) {
    var dock = el("div", "dock");
    REACTIONS.forEach(function (rx) {
      var key = prefix + ":" + rx.emoji;
      var s = data[key] || { count: 0, mine: 0 };
      var btn = el("button", "rx-btn");
      btn.title = rx.label;
      btn.setAttribute("aria-label", rx.label + " reaction");
      function paint() {
        btn.textContent = rx.emoji + (s.count ? " " + s.count : "");
        btn.setAttribute("aria-pressed", s.mine ? "true" : "false");
      }
      btn.onclick = function () {
        toggleReaction(s, paint, key, s.mine ? 0 : 1);
      };
      paint();
      dock.append(btn);
    });
    return dock;
  }

  function buildLiquidRating(key, data) {
    var s = data[key] || { count: 0, mine: 0, avg: 0 };
    var wrap = el("div", "rate-wrap");
    var box = el("div", "rate");
    var hoverVal = 0;

    var stars = [1, 2, 3, 4, 5].map(function (n) {
      var b = el("button", "rate-star", "★");
      b.setAttribute("aria-label", "Rate " + n + " out of 5");
      b.addEventListener("pointerenter", function () {
        hoverVal = n;
        paint();
      });
      b.addEventListener("pointerleave", function () {
        hoverVal = 0;
        paint();
      });
      b.onclick = function () {
        submitRating(s, paint, key, s.mine === n ? 0 : n);
      };
      box.append(b);
      return b;
    });

    var bar = el("div", "rate-liquid");
    var fill = el("div", "rate-liquid-fill");
    bar.append(fill);

    var meta = el("span", "rate-meta muted");

    function paint() {
      var displayStars = hoverVal || s.mine || Math.round(s.avg || 0);
      stars.forEach(function (b, i) {
        b.classList.toggle("fill", i < displayStars);
      });
      var ratio = hoverVal ? (hoverVal / 5) * 100 : ((s.avg || s.mine || 0) / 5) * 100;
      fill.style.width = Math.max(0, Math.min(100, ratio)) + "%";
      if (s.count > 0) {
        meta.textContent =
          (Number(s.avg) || s.mine).toFixed(1) +
          " ★ (" +
          s.count +
          ")" +
          (s.mine ? " · You: " + s.mine + "★" : "");
      } else {
        meta.textContent = "Rate 1–5";
      }
    }

    paint();
    wrap.append(box, bar, meta);
    return wrap;
  }

  function decorate(root) {
    initLiquidTabs(root);

    var noteForms = root.querySelectorAll('.note form[action$="/delete"]');
    var reactionHosts = root.querySelectorAll("[data-reaction-key]");
    var ratingHosts = root.querySelectorAll("[data-rating-key]");
    var contactDeletes = root.querySelectorAll('form[action^="/contacts/"][action$="/delete"]');

    if (!noteForms.length && !reactionHosts.length && !ratingHosts.length && !contactDeletes.length) return;

    fetch("/api/feedback")
      .then(function (r) { return r.ok ? r.json() : {}; })
      .catch(function () { return {}; })
      .then(function (data) {
        // Explicit reaction hosts (notes, comments, activities)
        reactionHosts.forEach(function (host) {
          if (host.querySelector(".dock")) return;
          var key = host.getAttribute("data-reaction-key");
          if (key) host.append(buildReactionDock(key, data));
        });

        // Backwards compatibility for notes cards without explicit attribute
        noteForms.forEach(function (f) {
          var note = f.closest(".note");
          if (!note || note.querySelector(".dock")) return;
          var id = f.getAttribute("action").split("/")[2];
          note.append(buildReactionDock("note:" + id, data));
        });

        // Explicit Liquid Rating hosts (contacts table, record detail leads & customers)
        ratingHosts.forEach(function (host) {
          if (host.querySelector(".rate-wrap")) return;
          var key = host.getAttribute("data-rating-key");
          if (key) host.append(buildLiquidRating(key, data));
        });

        // Fallback if any legacy contact delete form exists without data-rating-key
        contactDeletes.forEach(function (f) {
          var row = f.closest("tr");
          if (!row || !row.cells || !row.cells[0] || row.cells[0].querySelector(".rate-wrap")) return;
          var id = f.getAttribute("action").split("/")[2];
          row.cells[0].append(buildLiquidRating("rating:" + id, data));
        });
      });
  }

  decorate(document);
  document.addEventListener("crm:content", function (e) {
    decorate(e.detail || document);
  });
})();
