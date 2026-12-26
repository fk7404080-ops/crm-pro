(function () {
  "use strict";

  function csrfToken() {
    var meta = document.querySelector('meta[name="csrf-token"]');
    return meta ? meta.getAttribute("content") : "";
  }

  // Signed-in pages get their theme from the account (rendered by the server).
  // Only the public pages with their own toggle use browser storage, under a separate key.
  var THEME_KEY = "crmpro-public-theme";
  var inApp = document.documentElement.getAttribute("data-theme-scope") === "app";
  var themeAnimTimer = null;
  function applyTheme(theme, animate) {
    var mode = theme === "dark" ? "dark" : "light";
    var root = document.documentElement;
    if (animate) {
      root.classList.remove("theme-preload");
      root.classList.add("theme-animating");
      if (themeAnimTimer) window.clearTimeout(themeAnimTimer);
      themeAnimTimer = window.setTimeout(function () {
        root.classList.remove("theme-animating");
        themeAnimTimer = null;
      }, 320);
    }
    root.setAttribute("data-theme", mode);
    root.style.colorScheme = mode;
    document.querySelectorAll("[data-theme-toggle]").forEach(function (btn) {
      var nextLabel = mode === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode";
      btn.setAttribute("aria-label", nextLabel);
      btn.setAttribute("title", nextLabel);
    });
  }
  function saveTheme(mode) {
    if (!inApp) {
      try { localStorage.setItem(THEME_KEY, mode); } catch (_err) {}
      return;
    }
    fetch("/settings/theme", {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json", Accept: "application/json", "x-csrf-token": csrfToken() },
      body: JSON.stringify({ theme: mode }),
    }).catch(function () {});
  }
  applyTheme(document.documentElement.getAttribute("data-theme"), false);
  window.requestAnimationFrame(function () {
    window.requestAnimationFrame(function () {
      document.documentElement.classList.remove("theme-preload");
    });
  });
  document.addEventListener("click", function (e) {
    var toggle = e.target.closest("[data-theme-toggle]");
    if (!toggle) return;
    var cur = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
    var next = cur === "dark" ? "light" : "dark";
    applyTheme(next, true);
    saveTheme(next);
  });

  var rail = document.getElementById("mainRail");
  var railTrigger = document.getElementById("railTrigger");
  var railBackdrop = document.getElementById("railBackdrop");
  if (rail && railTrigger) {
    var railCloseTimer = null;
    var railIsOpen = false;
    var railPinned = false;
    var railLastTouchAt = 0;
    var lockedScrollY = 0;
    var isScrollLocked = false;
    var mobileDrawerMq = window.matchMedia ? window.matchMedia("(max-width: 960px)") : null;
    var coarsePointerMq = window.matchMedia ? window.matchMedia("(pointer: coarse)") : null;

    function isMobileViewport() {
      return Boolean(mobileDrawerMq && mobileDrawerMq.matches);
    }

    function shouldLockBodyScroll() {
      return railPinned && Boolean(
        isMobileViewport() ||
        (coarsePointerMq && coarsePointerMq.matches) ||
        Date.now() - railLastTouchAt < 1000
      );
    }

    function lockBodyScroll() {
      if (isScrollLocked) return;
      lockedScrollY = window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0;
      document.documentElement.classList.add("rail-scroll-lock");
      document.body.classList.add("rail-scroll-lock");
      document.body.style.top = "-" + lockedScrollY + "px";
      isScrollLocked = true;
    }

    function unlockBodyScroll() {
      if (!isScrollLocked) return;
      document.documentElement.classList.remove("rail-scroll-lock");
      document.body.classList.remove("rail-scroll-lock");
      document.body.style.top = "";
      isScrollLocked = false;
      window.scrollTo(0, lockedScrollY);
    }

    function cancelRailClose() {
      if (railCloseTimer) {
        window.clearTimeout(railCloseTimer);
        railCloseTimer = null;
      }
    }

    function openRail(pinned, focusInside) {
      cancelRailClose();
      railIsOpen = true;
      if (pinned) railPinned = true;
      rail.classList.add("is-open");
      rail.setAttribute("aria-hidden", "false");
      railTrigger.setAttribute("aria-expanded", "true");
      if (railBackdrop) {
        railBackdrop.classList.toggle("is-open", railPinned);
      }
      if (shouldLockBodyScroll()) {
        lockBodyScroll();
      }
      if (focusInside) {
        var firstItem = rail.querySelector("a, button");
        if (firstItem) firstItem.focus();
      }
    }

    function closeRail(restoreFocus) {
      cancelRailClose();
      railIsOpen = false;
      railPinned = false;
      rail.classList.remove("is-open");
      rail.setAttribute("aria-hidden", "true");
      railTrigger.setAttribute("aria-expanded", "false");
      if (railBackdrop) {
        railBackdrop.classList.remove("is-open");
      }
      unlockBodyScroll();
      if (restoreFocus) {
        railTrigger.focus();
      }
    }

    function scheduleRailClose() {
      cancelRailClose();
      railCloseTimer = window.setTimeout(function () {
        railCloseTimer = null;
        if (rail.matches(":hover") || railTrigger.matches(":hover")) return;
        closeRail(false);
      }, 300);
    }

    function isMouseEvent(e) {
      if (isMobileViewport()) return false;
      if (e.pointerType) return e.pointerType === "mouse";
      return Date.now() - railLastTouchAt > 700;
    }

    railTrigger.addEventListener("pointerdown", function (e) {
      if (e.pointerType && e.pointerType !== "mouse") {
        railLastTouchAt = Date.now();
      }
    });
    railTrigger.addEventListener("touchstart", function () {
      railLastTouchAt = Date.now();
    }, { passive: true });

    railTrigger.addEventListener("pointerenter", function (e) {
      if (!isMouseEvent(e)) return;
      railPinned = false;
      openRail(false, false);
    });
    railTrigger.addEventListener("pointerleave", function (e) {
      if (!isMouseEvent(e) || railPinned) return;
      if (e.relatedTarget && rail.contains(e.relatedTarget)) return;
      scheduleRailClose();
    });

    rail.addEventListener("pointerenter", function (e) {
      if (!isMouseEvent(e)) return;
      cancelRailClose();
    });
    rail.addEventListener("pointerleave", function (e) {
      if (!isMouseEvent(e) || railPinned) return;
      if (e.relatedTarget && railTrigger.contains(e.relatedTarget)) return;
      scheduleRailClose();
    });

    railTrigger.addEventListener("click", function (e) {
      var fromKeyboard = e.detail === 0;
      var fromTouch = Date.now() - railLastTouchAt < 700;
      if (fromKeyboard) {
        if (railIsOpen) closeRail(true);
        else openRail(true, true);
        return;
      }
      if (fromTouch || isMobileViewport()) {
        if (railIsOpen) closeRail(false);
        else openRail(true, false);
        return;
      }
      openRail(false, false);
    });

    if (railBackdrop) {
      railBackdrop.addEventListener("click", function () {
        closeRail(false);
      });
    }

    document.addEventListener("pointerdown", function (e) {
      if (!railIsOpen) return;
      if (rail.contains(e.target) || railTrigger.contains(e.target)) return;
      closeRail(false);
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && railIsOpen) {
        e.preventDefault();
        closeRail(true);
      }
    });

    rail.addEventListener("focusout", function (e) {
      if (!railIsOpen || !railPinned) return;
      window.setTimeout(function () {
        var active = document.activeElement;
        if (!active || active === document.body) return;
        if (!rail.contains(active) && active !== railTrigger) {
          closeRail(false);
        }
      }, 0);
    });

    if (mobileDrawerMq) {
      var onViewportChange = function () {
        if (!isMobileViewport() && isScrollLocked) {
          unlockBodyScroll();
        }
      };
      if (typeof mobileDrawerMq.addEventListener === "function") {
        mobileDrawerMq.addEventListener("change", onViewportChange);
      } else if (typeof mobileDrawerMq.addListener === "function") {
        mobileDrawerMq.addListener(onViewportChange);
      }
    }

    window.addEventListener("pagehide", function () {
      if (railIsOpen) closeRail(false);
    });

    window.addEventListener("pageshow", function (e) {
      if (e.persisted && railIsOpen) closeRail(false);
    });
  }

  document.querySelectorAll(".flash").forEach(function (el) {
    el.classList.add("toast");
    setTimeout(function () { el.classList.add("hide"); }, 3500);
    setTimeout(function () { el.remove(); }, 4000);
  });

  function bindForms(root) { root.querySelectorAll("form").forEach(function (form) {
    if (form.hasAttribute("data-custom-submit") || form.hasAttribute("data-live-search")) return;
    form.addEventListener("submit", function () {
      var button = form.querySelector("button[type=submit]");
      if (button && !button.disabled) {
        button.style.width = button.offsetWidth + "px";
        button.disabled = true;
        button.innerHTML = '<span class="spin"></span>';
      }
    });
  }); }
  bindForms(document);
  document.addEventListener("crm:content", function (e) { bindForms(e.detail); });

  document.querySelectorAll(".seg").forEach(function (seg) {
    seg.querySelectorAll("button").forEach(function (btn) {
      btn.addEventListener("click", function () {
        seg.querySelectorAll("button").forEach(function (x) { x.classList.remove("on"); });
        btn.classList.add("on");
      });
    });
  });

  document.querySelectorAll("[data-count]").forEach(function (el) {
    var target = parseInt(el.getAttribute("data-count"), 10) || 0, start = null, duration = 700;
    function step(ts) {
      if (start === null) start = ts;
      var p = Math.min((ts - start) / duration, 1);
      el.textContent = Math.round(target * (1 - Math.pow(1 - p, 3))).toLocaleString("en-US");
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  });

  var welcome = document.getElementById("welcome");
  if (welcome) setTimeout(function () { welcome.remove(); }, 2900);

  document.querySelectorAll("a.tile-link").forEach(function (a) {
    a.addEventListener("click", function (e) {
      if (e.ctrlKey || e.metaKey || e.shiftKey || a.target) return;
      e.preventDefault();
      document.body.classList.add("leaving");
      setTimeout(function () { window.location.href = a.href; }, 220);
    });
  });

  document.addEventListener("click", function (e) {
    var opener = e.target.closest("[data-open-dialog]");
    if (opener) {
      var dlg = document.getElementById(opener.getAttribute("data-open-dialog"));
      if (dlg && typeof dlg.showModal === "function") dlg.showModal();
      return;
    }
    var closer = e.target.closest("[data-close-dialog]");
    if (closer) {
      var closingDlg = closer.closest("dialog");
      if (closingDlg && typeof closingDlg.close === "function") closingDlg.close();
    }
  });

  document.addEventListener("change", function (e) {
    if (e.target.matches("[data-autosubmit]")) e.target.form.submit();
    if (e.target.matches("[data-filter-rows]")) filterRows();
  });
  document.addEventListener("input", function (e) {
    if (e.target.matches("[data-filter-rows]")) {
      clearTimeout(filterTimer);
      filterTimer = setTimeout(filterRows, 200);
    }
  });
  var filterTimer = null;

  function filterRows() {
    var search = document.getElementById("search");
    var status = document.getElementById("statusFilter");
    if (!search || !status) return;
    var q = search.value.toLowerCase(), s = status.value;
    var shown = 0;
    document.querySelectorAll("#ctable tr[data-status]").forEach(function (row) {
      var matchText = row.innerText.toLowerCase().indexOf(q) !== -1;
      var matchStatus = !s || row.getAttribute("data-status") === s;
      row.style.display = matchText && matchStatus ? "" : "none";
      if (matchText && matchStatus) shown++;
    });
    var table = document.getElementById("ctable");
    var empty = document.getElementById("noMatch");
    if (!empty && table) {
      empty = document.createElement("p");
      empty.id = "noMatch";
      empty.className = "muted";
      empty.textContent = "No matching records. Clear the search or change the status filter.";
      table.after(empty);
    }
    if (empty) empty.hidden = shown > 0;
  }

  document.addEventListener("dragstart", function (e) {
    var card = e.target.closest("[data-lead-id]");
    if (card) e.dataTransfer.setData("text/plain", card.getAttribute("data-lead-id"));
  });
  document.querySelectorAll("[data-drop-stage]").forEach(function (column) {
    column.addEventListener("dragover", function (e) { e.preventDefault(); });
    column.addEventListener("drop", function (e) {
      e.preventDefault();
      var id = e.dataTransfer.getData("text/plain");
      if (!id) return;
      var form = document.createElement("form");
      form.method = "post";
      form.action = "/pipeline/" + id + "/move";
      [["stage", column.getAttribute("data-drop-stage")], ["csrf_token", csrfToken()]].forEach(function (pair) {
        var input = document.createElement("input");
        input.type = "hidden";
        input.name = pair[0];
        input.value = pair[1];
        form.appendChild(input);
      });
      document.body.appendChild(form);
      form.submit();
    });
  });
})();
