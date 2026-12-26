(function () {
  "use strict";
  var lib = window.SimpleWebAuthnBrowser;
  var msg = document.getElementById("passkeyMsg");
  var supportBadge = document.getElementById("biometricSupportBadge");
  var supported = Boolean(lib && typeof lib.browserSupportsWebAuthn === "function" && lib.browserSupportsWebAuthn());

  var inIframe = false;
  try {
    inIframe = window.self !== window.top;
  } catch (e) {
    inIframe = true;
  }

  if (supportBadge) {
    supportBadge.textContent = supported ? "Passkey supported" : "Browser does not support WebAuthn";
    supportBadge.className = "pill " + (supported ? "paid" : "overdue");
    if (supported && typeof lib.platformAuthenticatorIsAvailable === "function") {
      lib.platformAuthenticatorIsAvailable().then(function (ok) {
        if (ok) supportBadge.textContent = "Face ID / Biometrics ready";
      }).catch(function () {});
    }
  }

  function post(url, body, extraHeaders) {
    var headers = Object.assign(
      {
        "Content-Type": "application/json",
        Accept: "application/json",
        "x-csrf-token": (document.querySelector('meta[name="csrf-token"]') || {}).content || "",
      },
      extraHeaders || {},
    );
    return fetch(url, {
      method: "POST",
      headers: headers,
      body: JSON.stringify(body || {}),
    }).then(function (r) {
      return r.json().then(function (data) {
        if (!r.ok) throw new Error(data.error || "Request failed.");
        return data;
      });
    });
  }

  function fail(err) {
    if (!msg) return;
    if (err && err.name === "InvalidStateError") {
      msg.textContent = "This device already has a passkey for your account.";
      return;
    }
    if (err && (err.name === "NotAllowedError" || err.name === "SecurityError")) {
      msg.textContent = inIframe
        ? "Face ID / Passkey prompts can be blocked inside an embedded preview frame. Open this app in a full browser tab, or use your password."
        : login
          ? "Passkey sign-in was cancelled, or this device has no passkey for this account. You can use your password."
          : "Passkey setup was cancelled. Nothing was saved.";
      return;
    }
    msg.textContent = (err && err.message) || "Passkey request failed.";
  }

  var login = document.getElementById("passkeyLoginBtn");
  if (login) {
    if (supported) {
      login.hidden = false;
      login.addEventListener("click", function () {
        var emailInput = document.getElementById("email");
        var email = emailInput && emailInput.value ? emailInput.value.trim() : "";
        if (msg) msg.textContent = "Waiting for Face ID / Touch ID / device passkey…";
        post("/passkey/options", { email: email })
          .then(function (options) { return lib.startAuthentication({ optionsJSON: options }); })
          .then(function (response) { return post("/passkey/login", response); })
          .then(function (data) { window.location.href = data.redirect; })
          .catch(fail);
      });
    } else if (msg) {
      msg.textContent = "Biometric passkeys are not available in this browser. Sign in with your password above.";
    }
  }

  var add = document.getElementById("passkeyAddBtn");
  if (add) {
    if (!supported) {
      add.disabled = true;
      if (msg) msg.textContent = "WebAuthn is not supported in this browser or context (requires HTTPS or localhost).";
      return;
    }
    add.addEventListener("click", function () {
      var pwInput = document.getElementById("passkeyPassword");
      var labelInput = document.getElementById("passkeyLabel");
      var password = pwInput && pwInput.value ? pwInput.value : "";
      if (!password) {
        if (msg) msg.textContent = "Enter your account password above first to link Face ID / Passkey.";
        if (pwInput) pwInput.focus();
        return;
      }
      var label = labelInput && labelInput.value ? labelInput.value.trim() : "This device";
      if (msg) msg.textContent = "Confirm your biometric / device prompt to register…";
      post("/settings/passkeys/options", { password: password })
        .then(function (options) { return lib.startRegistration({ optionsJSON: options }); })
        .then(function (response) {
          return post("/settings/passkeys/verify", response, { "x-passkey-label": label });
        })
        .then(function () { var done = add.getAttribute("data-done");
          if (done) window.location.href = done; else window.location.reload();
        })
        .catch(fail);
    });
  }
})();
