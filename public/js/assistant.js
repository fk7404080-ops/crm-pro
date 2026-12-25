(function () {
  "use strict";

  var shell = document.getElementById("assistantShell");
  var form = document.getElementById("assistantForm");
  var input = document.getElementById("assistantInput");
  var sendBtn = document.getElementById("assistantSendBtn");
  var stopBtn = document.getElementById("assistantStopBtn");
  var newChatBtn = document.getElementById("assistantNewChatBtn");
  var messages = document.getElementById("assistantMessages");
  var welcome = document.getElementById("assistantWelcome");
  var suggestionsBox = document.getElementById("assistantSuggestions");
  var refreshBtn = document.getElementById("assistantRefreshBtn");
  var showMoreBtn = document.getElementById("assistantShowMoreBtn");
  var dataNode = document.getElementById("assistantSuggestionsData");

  if (!shell || !form || !input || !messages) return;

  function getCsrfToken() {
    var csrfMeta = document.querySelector('meta[name="csrf-token"]');
    var metaVal = csrfMeta ? csrfMeta.getAttribute("content") : "";
    if (metaVal) return metaVal;
    var inputEl = form.querySelector('input[name="csrf_token"]');
    return inputEl ? inputEl.value : "";
  }
  var userKey = shell.getAttribute("data-user-key") || "anon";
  var storageKey = "crmpro_ai_history_" + userKey;

  var state = {
    primary: [],
    more: [],
    all: [],
    expanded: false,
    busy: false,
    abortController: null,
    history: [],
  };

  if (dataNode && dataNode.textContent) {
    try {
      var parsed = JSON.parse(dataNode.textContent);
      state.primary = Array.isArray(parsed.primary) ? parsed.primary : [];
      state.more = Array.isArray(parsed.more) ? parsed.more : [];
      state.all = Array.isArray(parsed.all) ? parsed.all : state.primary.concat(state.more);
    } catch (_err) {
      state.primary = [];
      state.more = [];
      state.all = [];
    }
  }

  function clearEl(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function makeEl(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function saveHistory() {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(state.history.slice(-24)));
    } catch (_err) {}
  }

  function loadHistory() {
    try {
      var raw = sessionStorage.getItem(storageKey);
      if (!raw) return [];
      var arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      return arr.filter(function (m) {
        return m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim();
      });
    } catch (_err) {
      return [];
    }
  }

  function appendInlineMarkdown(parent, text) {
    var tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g;
    var lastIndex = 0;
    var match;
    while ((match = tokenRe.exec(text)) !== null) {
      if (match.index > lastIndex) {
        parent.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
      }
      var tok = match[0];
      if (tok.startsWith("**") && tok.endsWith("**")) {
        parent.appendChild(makeEl("strong", "", tok.slice(2, -2)));
      } else if (tok.startsWith("`") && tok.endsWith("`")) {
        parent.appendChild(makeEl("code", "ai-inline-code", tok.slice(1, -1)));
      } else if (tok.startsWith("*") && tok.endsWith("*")) {
        parent.appendChild(makeEl("em", "", tok.slice(1, -1)));
      } else {
        parent.appendChild(document.createTextNode(tok));
      }
      lastIndex = tokenRe.lastIndex;
    }
    if (lastIndex < text.length) {
      parent.appendChild(document.createTextNode(text.slice(lastIndex)));
    }
  }

  function renderMarkdown(container, markdown) {
    var lines = String(markdown || "").replace(/\r\n/g, "\n").split("\n");
    var i = 0;

    while (i < lines.length) {
      var line = lines[i];
      var trimmed = line.trim();

      if (!trimmed) {
        i += 1;
        continue;
      }

      if (trimmed.startsWith("```")) {
        i += 1;
        var codeLines = [];
        while (i < lines.length && !lines[i].trim().startsWith("```")) {
          codeLines.push(lines[i]);
          i += 1;
        }
        i += 1;
        var pre = makeEl("pre", "ai-code-block");
        pre.appendChild(makeEl("code", "", codeLines.join("\n")));
        container.appendChild(pre);
        continue;
      }

      if (trimmed.indexOf("|") !== -1 && i + 1 < lines.length && /^\s*\|?[\s:\-|]+\|[\s:\-|]*$/.test(lines[i + 1])) {
        var parseRow = function (rowStr) {
          return rowStr
            .trim()
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map(function (c) { return c.trim(); });
        };
        var headers = parseRow(trimmed);
        i += 2;
        var bodyRows = [];
        while (i < lines.length && lines[i].trim().indexOf("|") !== -1 && lines[i].trim()) {
          bodyRows.push(parseRow(lines[i]));
          i += 1;
        }
        var wrap = makeEl("div", "assistant-table-wrap");
        var tbl = makeEl("table", "tbl");
        var thead = document.createElement("thead");
        var htr = document.createElement("tr");
        headers.forEach(function (h) {
          var th = document.createElement("th");
          appendInlineMarkdown(th, h);
          htr.appendChild(th);
        });
        thead.appendChild(htr);
        tbl.appendChild(thead);
        var tbody = document.createElement("tbody");
        bodyRows.forEach(function (r) {
          var tr = document.createElement("tr");
          r.forEach(function (cell) {
            var td = document.createElement("td");
            appendInlineMarkdown(td, cell);
            tr.appendChild(td);
          });
          tbody.appendChild(tr);
        });
        tbl.appendChild(tbody);
        wrap.appendChild(tbl);
        container.appendChild(wrap);
        continue;
      }

      var hMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
      if (hMatch) {
        var hEl = makeEl("h4", "ai-md-heading");
        appendInlineMarkdown(hEl, hMatch[2]);
        container.appendChild(hEl);
        i += 1;
        continue;
      }

      if (/^[-*•]\s+/.test(trimmed)) {
        var ul = makeEl("ul", "ai-md-list");
        while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
          var li = document.createElement("li");
          appendInlineMarkdown(li, lines[i].replace(/^\s*[-*•]\s+/, ""));
          ul.appendChild(li);
          i += 1;
        }
        container.appendChild(ul);
        continue;
      }

      if (/^\d+[.)]\s+/.test(trimmed)) {
        var ol = makeEl("ol", "ai-md-list");
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
          var oli = document.createElement("li");
          appendInlineMarkdown(oli, lines[i].replace(/^\s*\d+[.)]\s+/, ""));
          ol.appendChild(oli);
          i += 1;
        }
        container.appendChild(ol);
        continue;
      }

      var p = makeEl("p", "ai-md-p");
      appendInlineMarkdown(p, trimmed);
      container.appendChild(p);
      i += 1;
    }
  }

  function isNearBottom() {
    return messages.scrollHeight - messages.scrollTop - messages.clientHeight < 120;
  }

  function scrollToBottom(force) {
    if (force || isNearBottom()) {
      messages.scrollTop = messages.scrollHeight;
    }
  }

  function setWelcomeVisible(visible) {
    if (welcome) welcome.style.display = visible ? "" : "none";
  }

  function setBusy(busy) {
    state.busy = busy;
    if (sendBtn) {
      sendBtn.disabled = busy;
      sendBtn.hidden = busy;
    }
    if (stopBtn) {
      stopBtn.hidden = !busy;
      stopBtn.disabled = !busy;
    }
  }

  function makeCopyButton(getText) {
    var btn = makeEl("button", "ai-copy-btn", "Copy");
    btn.type = "button";
    btn.setAttribute("aria-label", "Copy response");
    btn.addEventListener("click", function () {
      var val = String(getText() || "");
      if (!val || !navigator.clipboard || !navigator.clipboard.writeText) return;
      navigator.clipboard.writeText(val).then(function () {
        btn.textContent = "Copied";
        window.setTimeout(function () { btn.textContent = "Copy"; }, 1600);
      }).catch(function () {});
    });
    return btn;
  }

  function renderSuggestions() {
    if (!suggestionsBox) return;
    clearEl(suggestionsBox);
    var items = state.expanded ? state.all : state.primary;
    if (!items.length) {
      suggestionsBox.appendChild(makeEl("p", "muted small", "No suggestions available."));
      return;
    }

    var groups = [];
    var indexByCat = Object.create(null);
    items.forEach(function (item) {
      var cat = item.category || "Suggestions";
      if (indexByCat[cat] === undefined) {
        indexByCat[cat] = groups.length;
        groups.push({ name: cat, questions: [] });
      }
      groups[indexByCat[cat]].questions.push(item.question);
    });

    groups.forEach(function (group) {
      var block = makeEl("div", "assistant-cat-block");
      block.appendChild(makeEl("div", "assistant-cat-title", group.name));
      var row = makeEl("div", "assistant-chip-row");
      group.questions.forEach(function (q) {
        var btn = makeEl("button", "assistant-chip", q);
        btn.type = "button";
        btn.setAttribute("data-question", q);
        row.appendChild(btn);
      });
      block.appendChild(row);
      suggestionsBox.appendChild(block);
    });

    if (showMoreBtn) {
      var hasMore = state.all.length > state.primary.length;
      showMoreBtn.style.display = hasMore ? "" : "none";
      showMoreBtn.setAttribute("data-expanded", state.expanded ? "true" : "false");
      showMoreBtn.textContent = state.expanded ? "Show Fewer Questions" : "Show More Questions";
    }
  }

  function createBubble(role, text, metaExtra) {
    var row = makeEl("div", "ai-bubble-row " + (role === "user" ? "ai-row-user" : "ai-row-bot"));
    var bubble = makeEl(
      "div",
      "ai-bubble " + (role === "user" ? "ai-bubble-user" : role === "error" ? "ai-bubble-error" : "ai-bubble-bot"),
    );

    var metaLabel = role === "user" ? "You" : role === "error" ? "Notice" : "Smart AI Assistant";
    if (metaExtra) metaLabel += " · " + metaExtra;

    if (role === "assistant") {
      var head = makeEl("div", "ai-bubble-head");
      var metaEl = makeEl("div", "ai-bubble-meta", metaLabel);
      head.appendChild(metaEl);
      var currentText = text;
      var copyBtn = makeCopyButton(function () { return currentText; });
      head.appendChild(copyBtn);
      bubble.appendChild(head);
      var content = makeEl("div", "ai-bubble-content");
      renderMarkdown(content, text);
      bubble.appendChild(content);
      row.appendChild(bubble);
      return {
        row: row,
        bubble: bubble,
        metaEl: metaEl,
        contentEl: content,
        setText: function (next) {
          currentText = next;
          clearEl(content);
          renderMarkdown(content, next);
        },
      };
    }

    bubble.appendChild(makeEl("div", "ai-bubble-meta", metaLabel));
    var plainContent = makeEl("div", "ai-bubble-content");
    plainContent.textContent = text;
    bubble.appendChild(plainContent);
    row.appendChild(bubble);
    return { row: row, bubble: bubble, contentEl: plainContent };
  }

  function createTypingIndicator() {
    var row = makeEl("div", "ai-bubble-row ai-row-bot");
    row.id = "assistantTypingRow";
    var bubble = makeEl("div", "ai-bubble ai-bubble-bot ai-typing-bubble");
    bubble.appendChild(makeEl("div", "ai-bubble-meta", "Smart AI Assistant"));
    var dots = makeEl("div", "ai-typing-dots");
    dots.setAttribute("aria-label", "AI is thinking");
    dots.appendChild(makeEl("span", "ai-dot"));
    dots.appendChild(makeEl("span", "ai-dot"));
    dots.appendChild(makeEl("span", "ai-dot"));
    dots.appendChild(makeEl("span", "ai-typing-label", "Thinking..."));
    bubble.appendChild(dots);
    row.appendChild(bubble);
    return row;
  }

  function removeTypingIndicator() {
    var existing = document.getElementById("assistantTypingRow");
    if (existing) existing.remove();
  }

  function autoResize() {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 160) + "px";
  }

  function appendStreamingCursor(contentEl) {
    var cursor = makeEl("span", "ai-stream-cursor");
    cursor.setAttribute("aria-hidden", "true");
    var last = contentEl.lastElementChild;
    if (last && (last.tagName === "P" || last.tagName === "H4")) {
      last.appendChild(cursor);
    } else {
      contentEl.appendChild(cursor);
    }
  }

  function submitQuestion(rawQuestion) {
    var q = String(rawQuestion || "").trim();
    if (!q || state.busy) return;

    setWelcomeVisible(false);
    setBusy(true);
    input.value = "";
    autoResize();

    var priorHistory = state.history.slice(-16);
    var controller = new AbortController();
    state.abortController = controller;

    messages.appendChild(createBubble("user", q).row);
    messages.appendChild(createTypingIndicator());
    scrollToBottom(true);

    var botHandle = null;
    var accumulated = "";
    var activeModel = "";
    var renderScheduled = false;
    var finalized = false;

    function ensureBotBubble(modelName) {
      if (botHandle) return botHandle;
      removeTypingIndicator();
      activeModel = modelName || activeModel;
      botHandle = createBubble("assistant", "", activeModel);
      messages.appendChild(botHandle.row);
      return botHandle;
    }

    function paintStreaming() {
      renderScheduled = false;
      if (!botHandle) return;
      var stickBottom = isNearBottom();
      botHandle.setText(accumulated);
      if (!finalized) appendStreamingCursor(botHandle.contentEl);
      if (activeModel) botHandle.metaEl.textContent = "Smart AI Assistant · " + activeModel;
      if (stickBottom) scrollToBottom(true);
    }

    function schedulePaint() {
      if (renderScheduled) return;
      renderScheduled = true;
      window.requestAnimationFrame(paintStreaming);
    }

    function finishTurn(savePartial) {
      finalized = true;
      removeTypingIndicator();
      if (botHandle) {
        botHandle.setText(accumulated);
        if (activeModel) botHandle.metaEl.textContent = "Smart AI Assistant · " + activeModel;
      }
      if (savePartial && accumulated.trim()) {
        state.history.push({ role: "user", content: q });
        state.history.push({ role: "assistant", content: accumulated.trim() });
        saveHistory();
      }
    }

    var csrfToken = getCsrfToken();

    fetch("/api/assistant/stream", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "X-CSRF-Token": csrfToken,
      },
      credentials: "same-origin",
      signal: controller.signal,
      body: JSON.stringify({
        question: q,
        history: priorHistory,
        csrf_token: csrfToken,
      }),
    })
      .then(function (res) {
        var ctype = (res.headers.get("content-type") || "").toLowerCase();
        if (!res.ok || ctype.indexOf("text/event-stream") === -1) {
          return res.json().catch(function () { return {}; }).then(function (data) {
            removeTypingIndicator();
            var fallback = "Unable to get a response from Deploy.com AI right now (HTTP " + res.status + "). Please refresh and try again.";
            if (res.redirected && String(res.url || "").indexOf("/login") !== -1) {
              fallback = "Your session expired. Please sign in again.";
            } else if (res.status === 401) {
              fallback = "Your session expired. Please sign in again.";
            } else if (res.status === 400 || res.status === 403) {
              fallback = "Your session or security token expired. Please refresh the page and try again.";
            } else if (res.status === 404) {
              fallback = "The AI streaming endpoint was not found (HTTP 404). Please ensure the latest server code is deployed.";
            } else if (res.status === 502 || res.status === 503 || res.status === 504) {
              fallback = "The server could not reach Deploy.com AI (HTTP " + res.status + "). Please try again shortly.";
            }
            var errMsg = (data && data.error) || fallback;
            messages.appendChild(createBubble("error", errMsg).row);
            scrollToBottom(true);
          });
        }

        if (!res.body || !res.body.getReader) {
          removeTypingIndicator();
          messages.appendChild(createBubble("error", "Streaming is not supported by this browser.").row);
          scrollToBottom(true);
          return undefined;
        }

        var reader = res.body.getReader();
        var decoder = new TextDecoder();
        var buffer = "";
        var sawError = false;

        function handleEvent(evt) {
          if (!evt || typeof evt !== "object") return;
          if (evt.type === "start") {
            if (evt.model) activeModel = String(evt.model);
          } else if (evt.type === "delta" && typeof evt.content === "string" && evt.content) {
            accumulated += evt.content;
            ensureBotBubble(activeModel);
            schedulePaint();
          } else if (evt.type === "done") {
            if (evt.model) activeModel = String(evt.model);
            finishTurn(true);
            scrollToBottom(false);
          } else if (evt.type === "error") {
            sawError = true;
            finishTurn(false);
            messages.appendChild(
              createBubble("error", evt.error || "Deploy.com AI stopped unexpectedly. Please try again.").row,
            );
            scrollToBottom(true);
          }
        }

        function processBlock(block) {
          var lines = block.split("\n");
          for (var i = 0; i < lines.length; i += 1) {
            var line = lines[i].trim();
            if (!line || line.charAt(0) === ":" || line.indexOf("data:") !== 0) continue;
            var rawJson = line.slice(5).trim();
            if (!rawJson || rawJson === "[DONE]") continue;
            try {
              handleEvent(JSON.parse(rawJson));
            } catch (_parseErr) {}
          }
        }

        function pump() {
          return reader.read().then(function (result) {
            if (result.done) {
              buffer += decoder.decode();
              if (buffer.trim()) processBlock(buffer);
              if (!finalized && !sawError) {
                if (accumulated.trim()) {
                  finishTurn(true);
                } else {
                  removeTypingIndicator();
                  messages.appendChild(
                    createBubble("error", "Deploy.com AI returned an empty response. Please try again.").row,
                  );
                }
                scrollToBottom(false);
              }
              return undefined;
            }
            buffer += decoder.decode(result.value, { stream: true });
            buffer = buffer.replace(/\r\n/g, "\n");
            var sepIdx;
            while ((sepIdx = buffer.indexOf("\n\n")) !== -1) {
              var block = buffer.slice(0, sepIdx);
              buffer = buffer.slice(sepIdx + 2);
              if (block.trim()) processBlock(block);
            }
            return pump();
          });
        }

        return pump();
      })
      .catch(function (err) {
        if (err && err.name === "AbortError") {
          finishTurn(true);
          return;
        }
        removeTypingIndicator();
        messages.appendChild(
          createBubble("error", "Network error while contacting the AI assistant. Please try again.").row,
        );
        scrollToBottom(true);
      })
      .finally(function () {
        if (state.abortController === controller) {
          state.abortController = null;
        }
        setBusy(false);
        input.focus();
      });
  }

  function stopGeneration() {
    if (state.abortController) {
      state.abortController.abort();
    }
  }

  function startNewChat() {
    stopGeneration();
    state.history = [];
    saveHistory();
    removeTypingIndicator();
    Array.prototype.slice.call(messages.querySelectorAll(".ai-bubble-row")).forEach(function (el) {
      el.remove();
    });
    setWelcomeVisible(true);
    input.value = "";
    autoResize();
    input.focus();
  }

  function refreshSuggestions() {
    if (!refreshBtn) return;
    refreshBtn.disabled = true;
    fetch("/api/assistant/suggestions?refresh=1", {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    })
      .then(function (res) {
        if (!res.ok) throw new Error("Failed");
        return res.json();
      })
      .then(function (data) {
        state.primary = Array.isArray(data.primary) ? data.primary : [];
        state.more = Array.isArray(data.more) ? data.more : [];
        state.all = Array.isArray(data.all) ? data.all : state.primary.concat(state.more);
        renderSuggestions();
      })
      .catch(function () {})
      .finally(function () {
        refreshBtn.disabled = false;
      });
  }

  if (suggestionsBox) {
    suggestionsBox.addEventListener("click", function (e) {
      var chip = e.target.closest(".assistant-chip[data-question]");
      if (!chip) return;
      var q = chip.getAttribute("data-question");
      if (q) submitQuestion(q);
    });
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    submitQuestion(input.value);
  });

  input.addEventListener("input", autoResize);
  input.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submitQuestion(input.value);
    }
  });

  if (stopBtn) stopBtn.addEventListener("click", stopGeneration);
  if (newChatBtn) newChatBtn.addEventListener("click", startNewChat);
  if (refreshBtn) refreshBtn.addEventListener("click", refreshSuggestions);
  if (showMoreBtn) {
    showMoreBtn.addEventListener("click", function () {
      state.expanded = !state.expanded;
      renderSuggestions();
    });
  }

  renderSuggestions();

  var saved = loadHistory();
  if (saved.length) {
    state.history = saved;
    setWelcomeVisible(false);
    saved.forEach(function (m) {
      messages.appendChild(createBubble(m.role, m.content).row);
    });
    scrollToBottom(true);
  }
})();
