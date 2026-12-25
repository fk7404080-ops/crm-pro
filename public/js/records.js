// Live search (debounced), magnetic Save buttons, call timer, and secure Document Upload & Preview.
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
    if (!box) { window.location.assign(url); return; }
    if (request) request.abort();
    request = new AbortController();
    var waiting = setTimeout(function () { skeleton(box); }, 120);
    fetch(url, { signal: request.signal })
      .then(function (r) { if (!r.ok || r.redirected) throw new Error("reload"); return r.text(); })
      .then(function (html) {
        clearTimeout(waiting);
        var doc = new DOMParser().parseFromString(html, "text/html");
        var next = doc.querySelector("[data-results]");
        if (!next) throw new Error("reload");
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

  // Call timer
  document.addEventListener("click", function (e) {
    var link = e.target.closest("[data-call]");
    if (!link || document.querySelector(".callbar")) return;
    var type = (window.location.pathname.match(/\/(leads|contacts)/) || [])[1];
    if (!type) return;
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

  // Document target selector sync (Leads / Customers / General)
  document.addEventListener("change", function (e) {
    var typeSelect = e.target.closest("[data-doc-record-type]");
    if (!typeSelect) return;
    var form = typeSelect.closest("form");
    if (!form) return;
    var leadWrap = form.querySelector("[data-doc-target='leads']");
    var contactWrap = form.querySelector("[data-doc-target='contacts']");
    var val = typeSelect.value;
    if (leadWrap) leadWrap.hidden = val !== "leads";
    if (contactWrap) contactWrap.hidden = val !== "contacts";
  });

  // Document Upload (supports file input + drag/drop + strict size precheck)
  var ALLOWED_EXTS = [".pdf", ".docx", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".txt", ".csv"];
  var MAX_BYTES = 2 * 1024 * 1024;

  function initDocUploads(root) {
    root.querySelectorAll("form[data-doc-upload-form]").forEach(function (form) {
      if (form.dataset.bound === "1") return;
      form.dataset.bound = "1";
      var fileInput = form.querySelector('input[type="file"]');
      var dropZone = form.querySelector("[data-doc-dropzone]");
      var pickedName = form.querySelector("[data-doc-picked]");
      var errEl = form.querySelector("[data-doc-error]");
      var submitBtn = form.querySelector("button[type=submit]");
      var chosenFile = null;

      function setError(msg) {
        if (!errEl) return;
        errEl.textContent = msg || "";
        errEl.hidden = !msg;
      }

      function pickFile(file) {
        setError("");
        if (!file) {
          chosenFile = null;
          if (pickedName) pickedName.textContent = "PDF, DOCX, PNG, JPG, WEBP, GIF, TXT, CSV (max 2 MB)";
          return;
        }
        var lower = file.name.toLowerCase();
        var okExt = ALLOWED_EXTS.some(function (ext) { return lower.endsWith(ext); });
        if (!okExt) {
          chosenFile = null;
          setError("Unsupported file format. Allowed: PDF, DOCX, PNG, JPG, WEBP, GIF, TXT, CSV.");
          return;
        }
        if (file.size > MAX_BYTES) {
          chosenFile = null;
          setError("File is larger than 2 MB.");
          return;
        }
        if (file.size === 0) {
          chosenFile = null;
          setError("Selected file is empty.");
          return;
        }
        chosenFile = file;
        if (pickedName) {
          pickedName.textContent = file.name + " (" + Math.max(1, Math.round(file.size / 1024)) + " KB)";
        }
      }

      if (fileInput) {
        fileInput.addEventListener("change", function () {
          pickFile(fileInput.files && fileInput.files[0]);
        });
      }

      if (dropZone) {
        dropZone.addEventListener("dragover", function (e) {
          e.preventDefault();
          dropZone.classList.add("is-drag");
        });
        dropZone.addEventListener("dragleave", function () {
          dropZone.classList.remove("is-drag");
        });
        dropZone.addEventListener("drop", function (e) {
          e.preventDefault();
          dropZone.classList.remove("is-drag");
          var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
          if (file) pickFile(file);
        });
      }

      form.addEventListener("submit", function (e) {
        e.preventDefault();
        e.stopImmediatePropagation();
        var file = chosenFile || (fileInput && fileInput.files && fileInput.files[0]);
        if (!file) {
          setError("Please select a file to upload.");
          return;
        }
        var recordTypeEl = form.querySelector('[name="recordType"]');
        var recordType = recordTypeEl ? recordTypeEl.value : "general";
        var recordId = "";
        if (recordType === "leads") {
          var lSel = form.querySelector('[name="leadRecordId"]') || form.querySelector('[name="recordId"]');
          recordId = lSel ? lSel.value : "";
        } else if (recordType === "contacts") {
          var cSel = form.querySelector('[name="contactRecordId"]') || form.querySelector('[name="recordId"]');
          recordId = cSel ? cSel.value : "";
        }
        if ((recordType === "leads" || recordType === "contacts") && !recordId) {
          setError("Please choose the linked " + (recordType === "leads" ? "lead" : "customer") + ".");
          return;
        }

        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = "Uploading…";
        }
        setError("");

        var reader = new FileReader();
        reader.onload = function () {
          var categoryEl = form.querySelector('[name="category"]');
          var notesEl = form.querySelector('[name="notes"]');
          var returnToEl = form.querySelector('[name="returnTo"]');
          fetch("/documents/upload", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
              "x-requested-with": "fetch",
              "x-csrf-token": csrf,
            },
            body: JSON.stringify({
              fileName: file.name,
              mimeType: file.type,
              contentBase64: reader.result,
              recordType: recordType,
              recordId: recordId || null,
              category: categoryEl ? categoryEl.value : "General",
              notes: notesEl ? notesEl.value : "",
              returnTo: returnToEl ? returnToEl.value : window.location.pathname,
            }),
          })
            .then(function (r) {
              return r.json().then(function (data) {
                if (!r.ok || !data.ok) throw new Error(data.error || "Upload failed.");
                window.location.reload();
              });
            })
            .catch(function (err) {
              if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.textContent = "Upload document";
              }
              setError(err && err.message ? err.message : "Upload failed.");
            });
        };
        reader.onerror = function () {
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = "Upload document";
          }
          setError("Could not read the selected file.");
        };
        reader.readAsDataURL(file);
      });
    });
  }

  initDocUploads(document);
  document.addEventListener("crm:content", function (e) { initDocUploads(e.detail || document); });

  // Safe Document Preview Modal
  function ensurePreviewDialog() {
    var dlg = document.getElementById("docPreviewDialog");
    if (dlg) return dlg;
    dlg = document.createElement("dialog");
    dlg.id = "docPreviewDialog";
    dlg.className = "doc-modal";

    var head = document.createElement("div");
    head.className = "doc-modal-head";
    var titleWrap = document.createElement("div");
    var title = document.createElement("h3");
    title.id = "docPreviewTitle";
    var meta = document.createElement("div");
    meta.id = "docPreviewMeta";
    meta.className = "muted";
    titleWrap.append(title, meta);

    var headActions = document.createElement("div");
    headActions.className = "row";
    headActions.style.flex = "0 0 auto";
    var dlLink = document.createElement("a");
    dlLink.id = "docPreviewDownload";
    dlLink.className = "btn btn-sm";
    dlLink.setAttribute("data-live-download", "");
    dlLink.textContent = "Download";
    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ghost btn-sm";
    closeBtn.textContent = "Close";
    closeBtn.onclick = function () { dlg.close(); };
    headActions.append(dlLink, closeBtn);

    head.append(titleWrap, headActions);
    var body = document.createElement("div");
    body.id = "docPreviewBody";
    body.className = "doc-modal-body";
    dlg.append(head, body);
    dlg.addEventListener("close", function () { body.replaceChildren(); });
    document.body.appendChild(dlg);
    return dlg;
  }

  document.addEventListener("click", function (e) {
    var trigger = e.target.closest("[data-doc-preview]");
    if (!trigger) return;
    var id = trigger.getAttribute("data-doc-preview");
    if (!id) return;

    var dlg = ensurePreviewDialog();
    var title = document.getElementById("docPreviewTitle");
    var meta = document.getElementById("docPreviewMeta");
    var body = document.getElementById("docPreviewBody");
    var dl = document.getElementById("docPreviewDownload");

    title.textContent = "Loading preview…";
    meta.textContent = "";
    body.replaceChildren();
    var loading = document.createElement("div");
    loading.className = "muted";
    loading.textContent = "Fetching secure document preview…";
    body.appendChild(loading);
    if (typeof dlg.showModal === "function") dlg.showModal();

    fetch("/documents/" + encodeURIComponent(id) + "/preview", {
      headers: { Accept: "application/json" },
    })
      .then(function (r) {
        return r.json().then(function (data) {
          if (!r.ok || !data.ok) throw new Error(data.error || "Could not load preview.");
          return data.preview;
        });
      })
      .then(function (p) {
        title.textContent = p.name;
        meta.textContent = p.label + " · " + p.sizeFormatted + " · Uploaded by " + (p.uploadedByName || "Member");
        dl.href = p.downloadUrl;
        dl.setAttribute("data-filename", p.name);
        body.replaceChildren();

        if (p.kind === "image") {
          var img = document.createElement("img");
          img.src = p.rawUrl;
          img.alt = p.name;
          img.className = "doc-preview-img";
          body.appendChild(img);
        } else if (p.kind === "pdf") {
          var frame = document.createElement("iframe");
          frame.src = p.rawUrl;
          frame.title = p.name;
          frame.className = "doc-preview-frame";
          body.appendChild(frame);
        } else if (p.kind === "text" || p.kind === "docx") {
          var pre = document.createElement("pre");
          pre.className = "doc-preview-text";
          pre.textContent = p.textPreview || "(No readable text preview available)";
          body.appendChild(pre);
        } else {
          var note = document.createElement("p");
          note.className = "muted";
          note.textContent = "Inline preview is unavailable for this file type. Use Download above.";
          body.appendChild(note);
        }
      })
      .catch(function (err) {
        title.textContent = "Preview unavailable";
        body.replaceChildren();
        var errP = document.createElement("p");
        errP.className = "muted";
        errP.textContent = err && err.message ? err.message : "Could not load document.";
        body.appendChild(errP);
      });
  });
})();
