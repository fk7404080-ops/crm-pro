(function () {
  var lib = window.SimpleWebAuthnBrowser;
  if (!lib || !lib.browserSupportsWebAuthn()) return;
  var msg = document.getElementById("passkeyMsg");
  function post(url, body) {
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "x-csrf-token": document.querySelector('meta[name="csrf-token"]').content },
      body: JSON.stringify(body || {}),
    }).then(function (r) {
      return r.json().then(function (data) { if (!r.ok) throw new Error(data.error || "Request failed."); return data; });
    });
  }
  function fail(err) { msg.textContent = err.name === "NotAllowedError" ? "Face ID was cancelled." : err.message; }

  var login = document.getElementById("passkeyLoginBtn");
  if (login) {
    try { login.hidden = false; if (!localStorage.getItem("faceid")) login.style.display = "none"; } catch (e) { login.hidden = false; }
    login.addEventListener("click", function () {
      post("/passkey/options")
        .then(function (options) { return lib.startAuthentication({ optionsJSON: options }); })
        .then(function (response) { return post("/passkey/login", response); })
        .then(function (data) { window.location.href = data.redirect; })
        .catch(fail);
    });
  }
  var add = document.getElementById("passkeyAddBtn");
  if (add) {
    add.addEventListener("click", function () {
      post("/settings/passkeys/options", { password: document.getElementById("passkeyPassword").value })
        .then(function (options) { return lib.startRegistration({ optionsJSON: options }); })
        .then(function (response) { return post("/settings/passkeys/verify", response); })
        .then(function () { try { localStorage.setItem("faceid", "1"); } catch (e) {} window.location.reload(); })
        .catch(fail);
    });
  }
})();
