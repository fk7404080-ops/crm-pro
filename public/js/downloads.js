(function () {
  "use strict";

  var tray = null;

  function formatBytes(bytes) {
    var n = Number(bytes) || 0;
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / (1024 * 1024)).toFixed(2) + " MB";
  }

  function inferName(url, disposition, fallback) {
    if (disposition) {
      var m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
      if (m && m[1]) {
        try { return decodeURIComponent(m[1]).trim(); } catch (_) { return m[1].trim(); }
      }
    }
    if (fallback) return fallback;
    try {
      var p = new URL(url, window.location.origin).pathname.split("/").pop();
      return p || "download";
    } catch (_) {
      return "download";
    }
  }

  function ensureTray() {
    if (tray && document.body.contains(tray)) return tray;
    tray = document.createElement("aside");
    tray.id = "liveDownloadTray";
    tray.className = "dl-tray";
    tray.setAttribute("aria-live", "polite");

    var head = document.createElement("div");
    head.className = "dl-tray-head";
    var title = document.createElement("span");
    title.textContent = "Live Downloads";
    var clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "dl-tray-close";
    clearBtn.setAttribute("aria-label", "Clear completed downloads");
    clearBtn.textContent = "Clear";
    clearBtn.onclick = function () {
      tray.querySelectorAll(".dl-item.is-done, .dl-item.is-error").forEach(function (el) { el.remove(); });
      if (!tray.querySelector(".dl-item")) {
        tray.remove();
        tray = null;
      }
    };
    head.append(title, clearBtn);
    tray.appendChild(head);
    document.body.appendChild(tray);
    return tray;
  }

  function createItem(filename, retryFn) {
    var container = ensureTray();
    var item = document.createElement("div");
    item.className = "dl-item";

    var top = document.createElement("div");
    top.className = "dl-top";

    var nameEl = document.createElement("span");
    nameEl.className = "dl-name";
    nameEl.textContent = filename;

    var pctEl = document.createElement("span");
    pctEl.className = "dl-pct";
    pctEl.textContent = "0%";

    top.append(nameEl, pctEl);

    var bar = document.createElement("div");
    bar.className = "dl-bar";
    var fill = document.createElement("div");
    fill.className = "dl-fill";
    bar.appendChild(fill);

    var foot = document.createElement("div");
    foot.className = "dl-foot";
    var statusEl = document.createElement("span");
    statusEl.className = "dl-status";
    statusEl.textContent = "Starting download…";

    var actionBtn = document.createElement("button");
    actionBtn.type = "button";
    actionBtn.className = "dl-action";
    actionBtn.textContent = "Cancel";

    foot.append(statusEl, actionBtn);
    item.append(top, bar, foot);
    container.appendChild(item);

    return {
      el: item,
      setName: function (n) { nameEl.textContent = n; },
      setProgress: function (pct, statusText) {
        var clamped = Math.max(0, Math.min(100, Math.round(pct)));
        pctEl.textContent = clamped + "%";
        fill.style.width = clamped + "%";
        if (statusText) statusEl.textContent = statusText;
      },
      setIndeterminate: function (loadedBytes) {
        fill.classList.add("is-indeterminate");
        pctEl.textContent = "…";
        statusEl.textContent = formatBytes(loadedBytes) + " downloaded";
      },
      setDone: function (finalBytes) {
        fill.classList.remove("is-indeterminate");
        item.classList.add("is-done");
        pctEl.textContent = "100%";
        fill.style.width = "100%";
        statusEl.textContent = "Complete · " + formatBytes(finalBytes);
        actionBtn.textContent = "Dismiss";
        actionBtn.onclick = function () {
          item.remove();
          if (tray && !tray.querySelector(".dl-item")) {
            tray.remove();
            tray = null;
          }
        };
        window.setTimeout(function () {
          if (document.body.contains(item) && item.classList.contains("is-done")) {
            item.classList.add("is-fading");
            window.setTimeout(function () {
              item.remove();
              if (tray && !tray.querySelector(".dl-item")) {
                tray.remove();
                tray = null;
              }
            }, 350);
          }
        }, 5500);
      },
      setError: function (message) {
        fill.classList.remove("is-indeterminate");
        item.classList.add("is-error");
        pctEl.textContent = "Error";
        statusEl.textContent = message || "Download failed.";
        actionBtn.textContent = "Retry";
        actionBtn.onclick = function () {
          item.remove();
          retryFn();
        };
      },
      setCancel: function (fn) {
        actionBtn.textContent = "Cancel";
        actionBtn.onclick = fn;
      },
    };
  }

  function startDownload(url, suggestedName) {
    var ctrl = new AbortController();
    var ui = createItem(suggestedName || "Preparing file…", function () {
      startDownload(url, suggestedName);
    });
    ui.setCancel(function () {
      ctrl.abort();
      ui.setError("Download cancelled.");
    });

    fetch(url, { credentials: "same-origin", signal: ctrl.signal })
      .then(function (res) {
        if (!res.ok) {
          throw new Error("Server returned HTTP " + res.status);
        }
        var finalName = inferName(url, res.headers.get("content-disposition"), suggestedName);
        ui.setName(finalName);
        var total = Number(res.headers.get("content-length")) || 0;
        var mime = res.headers.get("content-type") || "application/octet-stream";

        if (!res.body || typeof res.body.getReader !== "function") {
          return res.blob().then(function (blob) {
            triggerSave(blob, finalName);
            ui.setDone(blob.size);
          });
        }

        var reader = res.body.getReader();
        var chunks = [];
        var loaded = 0;

        function pump() {
          return reader.read().then(function (step) {
            if (step.done) {
              var blob = new Blob(chunks, { type: mime });
              triggerSave(blob, finalName);
              ui.setDone(loaded || blob.size);
              return;
            }
            chunks.push(step.value);
            loaded += step.value.byteLength;
            if (total > 0) {
              var pct = (loaded / total) * 100;
              ui.setProgress(pct, formatBytes(loaded) + " / " + formatBytes(total));
            } else {
              ui.setIndeterminate(loaded);
            }
            return pump();
          });
        }
        return pump();
      })
      .catch(function (err) {
        if (err && err.name === "AbortError") return;
        ui.setError(err && err.message ? err.message : "Network error while downloading.");
      });
  }

  function triggerSave(blob, filename) {
    var objUrl = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = objUrl;
    a.download = filename || "download";
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    window.setTimeout(function () {
      a.remove();
      URL.revokeObjectURL(objUrl);
    }, 1200);
  }

  document.addEventListener("click", function (e) {
    var link = e.target.closest("a[data-live-download]");
    if (!link) return;
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    startDownload(link.href, link.getAttribute("data-filename") || "");
  });

  window.crmLiveDownload = startDownload;
})();
