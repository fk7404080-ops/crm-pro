(function () {
  "use strict";

  var form = document.getElementById("loginForm");
  var emailInput = document.getElementById("email");
  var passwordInput = document.getElementById("password");
  var toggleBtn = document.getElementById("togglePasswordBtn");
  var owl = document.getElementById("loginOwl");
  var pupils = document.getElementById("owlPupils");
  var alertBox = document.getElementById("loginAlert");
  var csrfInput = document.getElementById("loginCsrf");

  var track = document.getElementById("loginSlider");
  var knob = document.getElementById("slideKnob");
  var trail = document.getElementById("slideTrail");
  var trailText = document.getElementById("slideTrailText");
  var label = document.getElementById("slideLabel");

  if (!form || !emailInput || !passwordInput || !track || !knob || !trail) return;

  var reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var INSET = 4;
  var state = {
    dragging: false,
    pending: false,
    done: false,
    startX: 0,
    startOffset: 0,
    offset: 0,
    maxOffset: 1,
    moved: false,
    showingPassword: false,
    passwordFocused: false,
  };

  function measure() {
    var trackWidth = track.clientWidth;
    var knobWidth = knob.offsetWidth;
    state.maxOffset = Math.max(1, trackWidth - knobWidth - INSET * 2);
    if (trailText) {
      trailText.style.width = trackWidth + "px";
    }
    if (state.offset > state.maxOffset) {
      setOffset(state.maxOffset);
    }
  }

  function setOffset(px) {
    var clamped = Math.max(0, Math.min(state.maxOffset, px));
    state.offset = clamped;
    var pct = Math.round((clamped / state.maxOffset) * 100);
    knob.style.transform = "translateX(" + clamped + "px)";
    var trailWidth = clamped > 0 ? clamped + knob.offsetWidth + INSET : 0;
    trail.style.width = trailWidth + "px";
    if (label) {
      label.style.opacity = String(Math.max(0, 1 - pct / 45));
    }
    knob.setAttribute("aria-valuenow", String(pct));
  }

  function updateOwl() {
    if (!owl || state.done) return;
    owl.classList.remove("is-covering", "is-peeking");
    if (state.showingPassword) {
      owl.classList.add("is-peeking");
    } else if (state.passwordFocused) {
      owl.classList.add("is-covering");
    }
  }

  function updatePupils() {
    if (!pupils) return;
    if (document.activeElement === emailInput) {
      var len = Math.min(emailInput.value.length, 24);
      var dx = -3 + (len / 24) * 6;
      pupils.style.transform = "translate(" + dx.toFixed(1) + "px, 2.5px)";
    } else {
      pupils.style.transform = "";
    }
  }

  function showError(message) {
    if (alertBox) {
      alertBox.textContent = message;
      alertBox.hidden = false;
    }
    if (owl && !reducedMotion) {
      owl.classList.remove("is-error");
      void owl.offsetWidth;
      owl.classList.add("is-error");
    }
  }

  function clearError() {
    if (alertBox) {
      alertBox.hidden = true;
      alertBox.textContent = "";
    }
    if (owl) owl.classList.remove("is-error");
  }

  function resetSlider() {
    state.pending = false;
    state.dragging = false;
    track.classList.remove("is-pending", "is-shrunk");
    track.setAttribute("aria-busy", "false");
    track.classList.add("is-snapping");
    setOffset(0);
    window.setTimeout(function () {
      track.classList.remove("is-snapping");
    }, reducedMotion ? 0 : 280);
  }

  function updateCsrf(token) {
    if (!token) return;
    if (csrfInput) csrfInput.value = token;
    var meta = document.querySelector('meta[name="csrf-token"]');
    if (meta) meta.setAttribute("content", token);
  }

  function expandToDashboard(redirectUrl) {
    state.done = true;
    if (owl) {
      owl.classList.remove("is-covering", "is-peeking", "is-error");
      owl.classList.add("is-happy");
    }

    if (reducedMotion) {
      window.location.assign(redirectUrl);
      return;
    }

    track.classList.remove("is-snapping");
    track.classList.add("is-shrunk");

    window.setTimeout(function () {
      var rect = track.getBoundingClientRect();
      var cx = rect.left + rect.width / 2;
      var cy = rect.top + rect.height / 2;
      var maxDist = Math.hypot(
        Math.max(cx, window.innerWidth - cx),
        Math.max(cy, window.innerHeight - cy),
      );
      var scale = Math.ceil((maxDist * 2.15) / Math.max(rect.width, 52));

      var portal = document.createElement("div");
      portal.className = "login-portal";
      portal.style.left = cx + "px";
      portal.style.top = cy + "px";
      portal.style.width = rect.width + "px";
      portal.style.height = rect.height + "px";
      document.body.appendChild(portal);

      void portal.offsetWidth;
      portal.style.transform = "translate(-50%, -50%) scale(" + scale + ")";

      window.setTimeout(function () {
        window.location.assign(redirectUrl);
      }, 480);
    }, 460);
  }

  function submitLogin() {
    if (state.pending || state.done) return;
    clearError();

    if (!form.checkValidity()) {
      form.reportValidity();
      resetSlider();
      return;
    }

    state.pending = true;
    track.classList.add("is-pending");
    track.setAttribute("aria-busy", "true");

    var body = new URLSearchParams();
    body.set("csrf_token", csrfInput ? csrfInput.value : "");
    body.set("email", emailInput.value);
    body.set("password", passwordInput.value);

    fetch(form.getAttribute("action") || "/login", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "X-Requested-With": "fetch",
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      },
      body: body.toString(),
    })
      .then(function (res) {
        return res.json().catch(function () {
          return { ok: false, error: "Unexpected response from server. Please try again." };
        });
      })
      .then(function (data) {
        if (data && data.csrfToken) updateCsrf(data.csrfToken);
        if (data && data.ok && data.redirect) {
          expandToDashboard(data.redirect);
          return;
        }
        resetSlider();
        showError((data && data.error) || "Wrong email or password.");
      })
      .catch(function () {
        resetSlider();
        showError("Network error. Please check your connection and try again.");
      });
  }

  function completeSlideAndSubmit() {
    if (state.pending || state.done) return;
    if (!form.checkValidity()) {
      form.reportValidity();
      resetSlider();
      return;
    }
    measure();
    if (reducedMotion) {
      setOffset(state.maxOffset);
      submitLogin();
      return;
    }
    track.classList.add("is-snapping");
    setOffset(state.maxOffset);
    window.setTimeout(function () {
      track.classList.remove("is-snapping");
      submitLogin();
    }, 260);
  }

  // Email & password owl reactions
  emailInput.addEventListener("focus", updatePupils);
  emailInput.addEventListener("input", updatePupils);
  emailInput.addEventListener("blur", updatePupils);

  passwordInput.addEventListener("focus", function () {
    state.passwordFocused = true;
    updateOwl();
  });
  passwordInput.addEventListener("input", function () {
    state.passwordFocused = true;
    updateOwl();
  });
  passwordInput.addEventListener("blur", function () {
    state.passwordFocused = false;
    updateOwl();
  });

  if (toggleBtn) {
    toggleBtn.addEventListener("click", function () {
      state.showingPassword = !state.showingPassword;
      passwordInput.type = state.showingPassword ? "text" : "password";
      toggleBtn.textContent = state.showingPassword ? "Hide" : "Show";
      toggleBtn.setAttribute("aria-pressed", state.showingPassword ? "true" : "false");
      toggleBtn.setAttribute("aria-label", state.showingPassword ? "Hide password" : "Show password");
      updateOwl();
    });
  }

  // Pointer drag + tap fallback on the knob
  knob.addEventListener("pointerdown", function (e) {
    if (state.pending || state.done) return;
    if (e.button !== undefined && e.button !== 0) return;
    measure();
    state.dragging = true;
    state.moved = false;
    state.startX = e.clientX;
    state.startOffset = state.offset;
    track.classList.remove("is-snapping");
    if (knob.setPointerCapture) {
      try { knob.setPointerCapture(e.pointerId); } catch (_err) {}
    }
    e.preventDefault();
  });

  knob.addEventListener("pointermove", function (e) {
    if (!state.dragging || state.pending || state.done) return;
    var dx = e.clientX - state.startX;
    if (Math.abs(dx) >= 6) state.moved = true;
    setOffset(state.startOffset + dx);
  });

  function finishDrag(e) {
    if (!state.dragging) return;
    state.dragging = false;
    if (knob.releasePointerCapture && e && e.pointerId !== undefined) {
      try { knob.releasePointerCapture(e.pointerId); } catch (_err) {}
    }
    if (!state.moved) {
      completeSlideAndSubmit();
      return;
    }
    if (state.offset >= state.maxOffset * 0.92) {
      track.classList.add("is-snapping");
      setOffset(state.maxOffset);
      window.setTimeout(function () {
        track.classList.remove("is-snapping");
        submitLogin();
      }, reducedMotion ? 0 : 120);
    } else {
      resetSlider();
    }
  }

  knob.addEventListener("pointerup", finishDrag);
  knob.addEventListener("pointercancel", function () {
    if (!state.dragging) return;
    state.dragging = false;
    resetSlider();
  });

  // Keyboard accessibility on the slider knob
  knob.addEventListener("keydown", function (e) {
    if (state.pending || state.done) return;
    if (e.key === "Enter" || e.key === " " || e.key === "ArrowRight") {
      e.preventDefault();
      completeSlideAndSubmit();
    }
  });

  // Enter key inside form submits via the slider
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    completeSlideAndSubmit();
  });

  window.addEventListener("resize", measure);
  measure();
})();
