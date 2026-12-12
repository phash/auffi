// Shared "Problem melden" dialog — source of truth; copies synced by viewer/scripts/sync-report-ui.ts
/* Classic script (no module, no dependencies) so the static pages, the viewer
 * app, the dashboard and the sharer webview can all load the same file.
 * Exposes window.AuffiReport { configure, open, mountFab }; any element with
 * [data-auffi-report] opens the dialog. Flow: form → server preview (exactly
 * what will be sent) → send → result, or failure with a save-file fallback.
 * Wire contract: docs/protocol.md § POST /api/report/preview and /send.
 * Every user- or server-provided string goes into the DOM via textContent.
 */

(function () {
  "use strict";
  if (window.AuffiReport) return;

  const BOARD_URL = "https://praxiszeit.mr-development.de/app/bugs?product=auffi";
  const INSTALL_KEY = "auffi_report_install_id";
  const TITLE_MAX = 200;
  const TEXT_MAX = 4000;
  const SHOT_MAX = 5 * 1024 * 1024;
  // The sharer has its own timeouts in Rust (report_cmd.rs); this bounds the browser fetch.
  const FETCH_TIMEOUT_MS = 30000;
  const DETAIL_MAX = 500;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const SVG_NS = "http://www.w3.org/2000/svg";

  const COPY = {
    de: {
      fab: "Problem melden",
      heading: "Problem melden",
      close: "Schließen",
      kindLegend: "Art",
      kinds: { bug: "Fehler", feedback: "Feedback", crash: "Fehlermeldung" },
      title: "Titel",
      titlePlaceholder: "z. B. Bild bleibt schwarz",
      text: "Beschreibung",
      textPlaceholder: "Was hast du gemacht, was ist passiert, was hättest du erwartet?",
      email: "E-Mail (optional)",
      emailHint: "nur wenn du eine Antwort möchtest",
      lastError: "Diese Fehlermeldung wird mitgeschickt:",
      log: "Technisches Protokoll anhängen",
      logHint: "Hilft bei der Fehlersuche. Du siehst es in der Vorschau, bevor etwas gesendet wird.",
      shot: "Bildschirmfoto (optional)",
      shotHint: "PNG oder JPEG, höchstens 5 MB",
      shotChosen: "Ausgewählt:",
      shotRemove: "Bild entfernen",
      shotTooBig: "Das Bild ist größer als 5 MB. Bitte wähle ein kleineres.",
      shotBadType: "Bitte wähle ein PNG- oder JPEG-Bild.",
      cancel: "Abbrechen",
      preview: "Vorschau ansehen",
      preparing: "Vorschau wird erstellt …",
      titleMissing: "Bitte gib einen Titel ein.",
      pvTitle: "Bitte gib einen Titel mit höchstens 200 Zeichen ein.",
      pvText: "Die Beschreibung darf höchstens 4000 Zeichen haben.",
      pvEmail: "Die E-Mail-Adresse sieht nicht richtig aus.",
      pvUnsanitizable: "Der Text ließ sich nicht sicher aufbereiten. Bitte formuliere ihn etwas anders.",
      pvTooLarge: "Die Meldung ist zu groß.",
      pvGeneric: "Die Vorschau hat nicht geklappt. Bitte versuch es noch einmal.",
      pvOffline: "Keine Verbindung zum Server. Du kannst deine Eingaben als Datei speichern.",
      previewHeading: "Vorschau – so wird es gesendet",
      previewIntro:
        "Bitte kurz prüfen: Genau das geht an das Auffi-Team. Adressen, Codes und Schlüssel sind schon unkenntlich gemacht.",
      pvTitleLabel: "Titel",
      pvTextLabel: "Beschreibung",
      attachment: "Bildschirmfoto:",
      tech: "Technische Angaben",
      credential: "Zugangsschlüssel",
      send: "Senden",
      sending: "Wird gesendet …",
      back: "Zurück",
      resultHeading: "Danke, deine Meldung ist angekommen",
      resultRef: "Deine Meldungsnummer:",
      resultHint: "Ob das Problem schon bekannt ist und woran gerade gearbeitet wird, siehst du hier:",
      board: "Bekannte Probleme ansehen",
      done: "Fertig",
      failHeading: "Senden fehlgeschlagen – als Datei speichern?",
      failDisabled: "Melden ist auf diesem Server gerade nicht eingerichtet.",
      failRate: "Zu viele Meldungen – bitte später noch einmal.",
      failNetwork: "Keine Verbindung zum Server.",
      failUpstream: "Der Meldungs-Server hat die Meldung gerade nicht angenommen.",
      failTooLarge: "Das Bildschirmfoto ist zu groß.",
      failUpstreamTooLarge:
        "Das Bildschirmfoto ist zu groß oder kann gerade nicht angenommen werden – bitte ohne Bildschirmfoto erneut senden.",
      failRejected: "Die Meldung wurde abgelehnt.",
      failDetail: "Antwort des Servers:",
      failHint: "Deine Eingaben bleiben erhalten. Speichere die Meldung als Textdatei, dann geht nichts verloren.",
      save: "Als Datei speichern",
      saved: "Gespeichert.",
      saveFailed: "Speichern hat nicht geklappt.",
      decimal: ",",
    },
    en: {
      fab: "Report a problem",
      heading: "Report a problem",
      close: "Close",
      kindLegend: "Type",
      kinds: { bug: "Bug", feedback: "Feedback", crash: "Error message" },
      title: "Title",
      titlePlaceholder: "e.g. the picture stays black",
      text: "Description",
      textPlaceholder: "What did you do, what happened, what did you expect?",
      email: "Email (optional)",
      emailHint: "only if you'd like a reply",
      lastError: "This error message will be included:",
      log: "Attach technical log",
      logHint: "Helps us find the cause. You'll see it in the preview before anything is sent.",
      shot: "Screenshot (optional)",
      shotHint: "PNG or JPEG, at most 5 MB",
      shotChosen: "Selected:",
      shotRemove: "Remove image",
      shotTooBig: "The image is larger than 5 MB. Please pick a smaller one.",
      shotBadType: "Please pick a PNG or JPEG image.",
      cancel: "Cancel",
      preview: "Show preview",
      preparing: "Preparing preview …",
      titleMissing: "Please enter a title.",
      pvTitle: "Please enter a title of at most 200 characters.",
      pvText: "The description may have at most 4000 characters.",
      pvEmail: "That email address doesn't look right.",
      pvUnsanitizable: "The text couldn't be cleaned up safely. Please rephrase it a little.",
      pvTooLarge: "The report is too large.",
      pvGeneric: "The preview didn't work. Please try again.",
      pvOffline: "No connection to the server. You can save your input as a file.",
      previewHeading: "Preview – this is what gets sent",
      previewIntro:
        "Please check: exactly this goes to the Auffi team. Addresses, codes and keys are already masked.",
      pvTitleLabel: "Title",
      pvTextLabel: "Description",
      attachment: "Screenshot:",
      tech: "Technical details",
      credential: "Access key",
      send: "Send",
      sending: "Sending …",
      back: "Back",
      resultHeading: "Thanks, your report has arrived",
      resultRef: "Your report number:",
      resultHint: "Whether the problem is already known and what's being worked on:",
      board: "See known problems",
      done: "Done",
      failHeading: "Sending failed – save as a file?",
      failDisabled: "Reporting isn't set up on this server right now.",
      failRate: "Too many reports – please try again later.",
      failNetwork: "No connection to the server.",
      failUpstream: "The report server didn't accept the report right now.",
      failTooLarge: "The screenshot is too large.",
      failUpstreamTooLarge:
        "The screenshot is too large or can't be accepted right now – please send again without the screenshot.",
      failRejected: "The report was rejected.",
      failDetail: "Server response:",
      failHint: "Your input is kept. Save the report as a text file so nothing gets lost.",
      save: "Save as file",
      saved: "Saved.",
      saveFailed: "Saving didn't work.",
      decimal: ".",
    },
  };

  function lang() {
    return (document.documentElement.lang || "de").toLowerCase().startsWith("en") ? "en" : "de";
  }

  function h(tag, props, kids) {
    const el = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        const v = props[k];
        if (v === undefined || v === null || v === false) return;
        if (k === "text") el.textContent = v;
        else if (k === "className") el.className = v;
        else if (k in el && typeof v !== "string") el[k] = v;
        else el.setAttribute(k, v === true ? "" : String(v));
      });
    }
    (kids || []).forEach(function (kid) {
      if (kid) el.appendChild(typeof kid === "string" ? document.createTextNode(kid) : kid);
    });
    return el;
  }

  // ── Default (browser) transport ─────────────────────────────────────────

  let memoryInstallId = null;

  // randomUUID needs a secure context; a self-hosted fork on plain http (LAN
  // IP) only has getRandomValues. The id is a correlation handle, not a secret.
  function uuid() {
    const c = window.crypto;
    if (c && typeof c.randomUUID === "function") return c.randomUUID();
    const b = new Uint8Array(16);
    if (c && typeof c.getRandomValues === "function") c.getRandomValues(b);
    else for (let i = 0; i < 16; i += 1) b[i] = Math.floor(Math.random() * 256);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const hex = Array.prototype.map.call(b, function (x) {
      return (x + 0x100).toString(16).slice(1);
    });
    return [hex.slice(0, 4), hex.slice(4, 6), hex.slice(6, 8), hex.slice(8, 10), hex.slice(10)]
      .map(function (part) {
        return part.join("");
      })
      .join("-");
  }

  // Safari private mode and blocked site data make the localStorage getter
  // itself throw, so every access is guarded and the id falls back to one
  // that lives as long as the page.
  function browserInstallId() {
    let stored = null;
    try {
      stored = window.localStorage.getItem(INSTALL_KEY);
    } catch (_) {
      stored = null;
    }
    if (stored && UUID_RE.test(stored)) return stored;
    if (!memoryInstallId) memoryInstallId = uuid();
    try {
      window.localStorage.setItem(INSTALL_KEY, memoryInstallId);
    } catch (_) {
      /* storage unavailable: keep the in-memory id */
    }
    return memoryInstallId;
  }

  // AbortController + timer instead of AbortSignal.timeout: Safari < 16 and
  // Chrome < 103 lack the latter, and calling it there broke every report.
  // The body is read before the timer is cleared, so a stall after the
  // headers is bounded too (the dialog cannot be closed while sending).
  function postJson(path, body) {
    const controller = new AbortController();
    const timer = window.setTimeout(function () {
      controller.abort();
    }, FETCH_TIMEOUT_MS);
    return window
      .fetch(path, {
        method: "POST",
        credentials: "omit",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return null;
          })
          .then(function (data) {
            return {
              status: res.status,
              json: function () {
                return Promise.resolve(data);
              },
            };
          });
      })
      .finally(function () {
        window.clearTimeout(timer);
      });
  }

  const defaultTransport = {
    preview: function (body) {
      return postJson("/api/report/preview", body);
    },
    send: function (body) {
      return postJson("/api/report/send", body);
    },
    saveFile: function (name, text) {
      const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
      const a = h("a", { href: url, download: name, hidden: true });
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Revoking synchronously can cancel the download in some browsers.
      window.setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 1000);
      return Promise.resolve();
    },
    installId: function () {
      return Promise.resolve(browserInstallId());
    },
  };

  // ── State ───────────────────────────────────────────────────────────────

  let config = { component: "website", transport: defaultTransport, getContext: null, contactEmail: "" };

  // The draft outlives a closed dialog so nothing typed is lost; only a
  // successful send clears it.
  const draft = { kind: "bug", title: "", text: "", email: null, includeLog: true, shot: null, lastError: "" };

  let ui = null;
  // Never reset: a reply from a closed dialog must not match a view of the
  // next one.
  let viewSeq = 0;

  function configure(opts) {
    const o = opts || {};
    config = {
      component: o.component || "website",
      transport: o.transport || defaultTransport,
      getContext: typeof o.getContext === "function" ? o.getContext : null,
      contactEmail: typeof o.contactEmail === "string" ? o.contactEmail : "",
    };
  }

  function loadContext() {
    if (!config.getContext) return Promise.resolve({});
    return Promise.resolve()
      .then(config.getContext)
      .then(function (ctx) {
        return ctx && typeof ctx === "object" ? ctx : {};
      })
      .catch(function () {
        return {};
      });
  }

  function hasLog(ctx) {
    return Array.isArray(ctx.log) && ctx.log.length > 0;
  }

  // ── Dialog shell ────────────────────────────────────────────────────────

  function focusables() {
    const all = ui.dialog.querySelectorAll(
      'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])',
    );
    // Tab skips unchecked radios of a group natively; the trap must agree.
    return Array.prototype.filter.call(all, function (el) {
      return !(el.type === "radio" && !el.checked);
    });
  }

  function onKey(e) {
    if (!ui) return;
    if (e.key === "Escape") {
      e.preventDefault();
      requestClose();
      return;
    }
    if (e.key !== "Tab") return;
    const items = focusables();
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || !ui.dialog.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !ui.dialog.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  }

  function open(opts, trigger) {
    const o = opts || {};
    if (ui && ui.sending) {
      ui.heading.focus();
      return;
    }
    if (o.kind === "bug" || o.kind === "feedback" || o.kind === "crash") draft.kind = o.kind;
    else if (draft.kind === "crash") draft.kind = "bug";
    draft.lastError = typeof o.lastError === "string" ? o.lastError : "";
    if (ui) {
      showForm();
      return;
    }
    const copy = COPY[lang()];
    const heading = h("h2", { id: "auffi-report-heading", className: "auffi-report-heading", tabindex: "-1" });
    const closeBtn = h("button", {
      type: "button",
      className: "auffi-report-close",
      "aria-label": copy.close,
      text: "×",
    });
    const body = h("div", { className: "auffi-report-body" });
    const dialog = h(
      "div",
      { className: "auffi-report-dialog", role: "dialog", "aria-modal": "true", "aria-labelledby": "auffi-report-heading" },
      [h("div", { className: "auffi-report-head" }, [heading, closeBtn]), body],
    );
    const overlay = h("div", { className: "auffi-report" }, [dialog]);
    overlay.addEventListener("click", function (e) {
      if (e.target === overlay) requestClose();
    });
    closeBtn.addEventListener("click", requestClose);

    ui = {
      copy: copy,
      overlay: overlay,
      dialog: dialog,
      heading: heading,
      body: body,
      returnFocus: trigger || document.activeElement,
      context: null,
      contextPromise: null,
      preview: null,
      previewShot: null,
      sending: false,
      seq: 0,
    };
    const current = ui;
    ui.contextPromise = loadContext().then(function (ctx) {
      current.context = ctx;
      return ctx;
    });
    document.body.appendChild(overlay);
    document.addEventListener("keydown", onKey);
    showForm();
  }

  // Closing mid-send would drop the outcome: the ref never shows and the
  // kept draft invites a duplicate report against the 5/h budget.
  function requestClose() {
    if (ui && !ui.sending) close();
  }

  function close() {
    if (!ui) return;
    const back = ui.returnFocus;
    document.removeEventListener("keydown", onKey);
    ui.overlay.remove();
    ui = null;
    if (back && back.isConnected && typeof back.focus === "function") back.focus();
  }

  function setView(name, title, content) {
    viewSeq += 1;
    ui.seq = viewSeq;
    ui.heading.textContent = title;
    const view = h("div", { className: "auffi-report-view", "data-report-view": name }, content);
    ui.body.replaceChildren(view);
    ui.body.scrollTop = 0;
    return view;
  }

  // Guards async completions: a reply that lands after the user moved on
  // (closed, went back, reopened) must not repaint the dialog.
  function stillAt(seq) {
    return ui !== null && ui.seq === seq && viewSeq === seq;
  }

  function button(text, action, primary) {
    return h("button", {
      type: action === "preview" ? "submit" : "button",
      className: "auffi-report-btn" + (primary ? " auffi-report-btn-primary" : ""),
      "data-report-action": action,
      text: text,
    });
  }

  function statusLine() {
    return h("p", { className: "auffi-report-status", role: "status", "aria-live": "polite" });
  }

  function setStatus(el, text, isError) {
    el.textContent = text;
    el.className = "auffi-report-status" + (isError ? " err" : "");
  }

  // ── Form ────────────────────────────────────────────────────────────────

  function counter(id, input, max) {
    const out = h("span", { id: id, className: "auffi-report-count" });
    function update() {
      out.textContent = input.value.length + " / " + max;
    }
    input.addEventListener("input", update);
    update();
    return out;
  }

  function fileExt(name) {
    const m = /\.(png|jpe?g)$/i.exec(name);
    return m ? m[0].toLowerCase() : "";
  }

  function shotFromFile(file) {
    const ext = fileExt(file.name);
    const mime = ext === ".png" ? "image/png" : ext ? "image/jpeg" : "";
    if (!mime || (file.type && file.type !== mime)) return { error: "shotBadType" };
    if (file.size > SHOT_MAX) return { error: "shotTooBig" };
    // Never the user's file name: it may carry a name, and the backend accepts only these two.
    return { file: file, mime: mime, name: mime === "image/png" ? "screenshot.png" : "screenshot.jpg" };
  }

  function formatSize(bytes) {
    if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1).replace(".", ui.copy.decimal) + " MB";
  }

  function field(label, control, extra) {
    return h("div", { className: "auffi-report-field" }, [
      h("label", { className: "auffi-report-label", for: control.id, text: label }),
      control,
    ].concat(extra || []));
  }

  function kindPicker(copy) {
    const kinds = ["bug", "feedback"];
    if (draft.kind === "crash" || draft.lastError) kinds.push("crash");
    const chips = kinds.map(function (k) {
      const radio = h("input", {
        type: "radio",
        name: "auffi-report-kind",
        value: k,
        checked: draft.kind === k,
      });
      radio.addEventListener("change", function () {
        if (radio.checked) draft.kind = k;
      });
      return h("label", { className: "auffi-report-kind" }, [radio, h("span", { text: copy.kinds[k] })]);
    });
    return h("fieldset", { className: "auffi-report-kinds" }, [
      h("legend", { className: "auffi-report-label", text: copy.kindLegend }),
    ].concat(chips));
  }

  function shotPicker(copy, status) {
    const wrap = h("div", { className: "auffi-report-field" });
    function render() {
      const kids = [];
      if (draft.shot) {
        const remove = h("button", { type: "button", className: "auffi-report-btn auffi-report-btn-small", text: copy.shotRemove });
        remove.addEventListener("click", function () {
          draft.shot = null;
          render();
          wrap.querySelector("input").focus();
        });
        kids.push(
          h("span", { className: "auffi-report-label", text: copy.shot }),
          h("p", { className: "auffi-report-chosen" }, [
            copy.shotChosen + " ",
            h("span", { text: draft.shot.file.name + " (" + formatSize(draft.shot.file.size) + ")" }),
          ]),
          remove,
        );
      } else {
        const input = h("input", {
          type: "file",
          id: "auffi-report-shot",
          className: "auffi-report-file",
          accept: ".png,.jpg,.jpeg",
          "aria-describedby": "auffi-report-shot-hint",
        });
        input.addEventListener("change", function () {
          const file = input.files && input.files[0];
          setStatus(status, "", false);
          if (!file) return;
          const shot = shotFromFile(file);
          if (shot.error) {
            input.value = "";
            setStatus(status, copy[shot.error], true);
            return;
          }
          draft.shot = shot;
          render();
        });
        kids.push(
          h("label", { className: "auffi-report-label", for: "auffi-report-shot", text: copy.shot }),
          input,
          h("span", { id: "auffi-report-shot-hint", className: "auffi-report-hint", text: copy.shotHint }),
        );
      }
      wrap.replaceChildren.apply(wrap, kids);
    }
    render();
    return wrap;
  }

  function contextBits(copy, holder) {
    const ctx = ui.context || {};
    const kids = [];
    const err = draft.lastError || (typeof ctx.lastError === "string" ? ctx.lastError : "");
    if (err) {
      kids.push(
        h("div", { className: "auffi-report-note" }, [
          h("span", { className: "auffi-report-label", text: copy.lastError }),
          h("p", { className: "auffi-report-note-text", text: err }),
        ]),
      );
    }
    if (hasLog(ctx)) {
      const box = h("input", {
        type: "checkbox",
        id: "auffi-report-log",
        checked: draft.includeLog,
        "aria-describedby": "auffi-report-log-hint",
      });
      box.addEventListener("change", function () {
        draft.includeLog = box.checked;
      });
      kids.push(
        h("div", { className: "auffi-report-check" }, [
          box,
          h("label", { for: "auffi-report-log", text: copy.log }),
          h("span", { id: "auffi-report-log-hint", className: "auffi-report-hint", text: copy.logHint }),
        ]),
      );
    }
    holder.replaceChildren.apply(holder, kids);
  }

  function showForm() {
    const copy = ui.copy;
    const titleInput = h("input", {
      type: "text",
      id: "auffi-report-title-input",
      className: "auffi-report-input",
      maxLength: TITLE_MAX,
      required: true,
      autocomplete: "off",
      placeholder: copy.titlePlaceholder,
      "aria-describedby": "auffi-report-title-count",
    });
    titleInput.value = draft.title;
    titleInput.addEventListener("input", function () {
      draft.title = titleInput.value;
      titleInput.removeAttribute("aria-invalid");
    });

    const textInput = h("textarea", {
      id: "auffi-report-text",
      className: "auffi-report-input",
      maxLength: TEXT_MAX,
      rows: 5,
      placeholder: copy.textPlaceholder,
      "aria-describedby": "auffi-report-text-count",
    });
    textInput.value = draft.text;
    textInput.addEventListener("input", function () {
      draft.text = textInput.value;
    });

    const emailInput = h("input", {
      type: "email",
      id: "auffi-report-email",
      className: "auffi-report-input",
      autocomplete: "email",
      maxLength: 254,
      "aria-describedby": "auffi-report-email-hint",
    });
    emailInput.value = draft.email !== null ? draft.email : config.contactEmail;
    emailInput.addEventListener("input", function () {
      draft.email = emailInput.value;
    });

    const status = statusLine();
    const ctxHolder = h("div", { className: "auffi-report-context" });
    const cancel = button(copy.cancel, "cancel", false);
    cancel.addEventListener("click", close);
    const previewBtn = button(copy.preview, "preview", true);
    const saveSlot = h("div", { className: "auffi-report-save-slot" });

    const lock = h("fieldset", { className: "auffi-report-lock" }, [
      kindPicker(copy),
      field(copy.title, titleInput, [counter("auffi-report-title-count", titleInput, TITLE_MAX)]),
      field(copy.text, textInput, [counter("auffi-report-text-count", textInput, TEXT_MAX)]),
      ctxHolder,
      field(copy.email, emailInput, [
        h("span", { id: "auffi-report-email-hint", className: "auffi-report-hint", text: copy.emailHint }),
      ]),
      shotPicker(copy, status),
      status,
      saveSlot,
      h("div", { className: "auffi-report-actions" }, [cancel, previewBtn]),
    ]);
    const form = h("form", { className: "auffi-report-form", noValidate: true }, [lock]);

    const view = setView("form", copy.heading, [form]);
    const seq = ui.seq;
    contextBits(copy, ctxHolder);
    if (!ui.context)
      ui.contextPromise.then(function () {
        if (stillAt(seq)) contextBits(copy, ctxHolder);
      });

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (lock.disabled) return;
      if (!draft.title.trim()) {
        titleInput.setAttribute("aria-invalid", "true");
        setStatus(status, copy.titleMissing, true);
        titleInput.focus();
        return;
      }
      saveSlot.replaceChildren();
      lock.disabled = true;
      setStatus(status, copy.preparing, false);
      requestPreview(seq, status, lock, previewBtn, saveSlot);
    });

    titleInput.focus();
    return view;
  }

  function buildPreviewBody(ctx, installId, shot) {
    const body = {
      kind: draft.kind,
      title: draft.title.trim(),
      text: draft.text.trim(),
      component: config.component,
      installId: installId,
    };
    const email = (draft.email !== null ? draft.email : config.contactEmail).trim();
    if (email) body.contactEmail = email;
    if (config.component !== "sharer") body.page = window.location.pathname;
    const err = draft.lastError || (typeof ctx.lastError === "string" ? ctx.lastError : "");
    if (err) body.lastError = err;
    if (draft.includeLog && hasLog(ctx)) body.log = ctx.log;
    if (typeof ctx.appVersion === "string" && ctx.appVersion) body.appVersion = ctx.appVersion;
    if (typeof ctx.os === "string" && ctx.os) body.os = ctx.os;
    if (shot) body.attachment = { name: shot.name, size: shot.file.size };
    return body;
  }

  // Transports hand back a Response-like {status, json()}; a body that is not
  // JSON (a proxy's HTML error page) counts as "no data", a thrown call as
  // status 0 (network).
  function call(thunk) {
    return Promise.resolve()
      .then(thunk)
      .then(
        function (res) {
          return Promise.resolve()
            .then(function () {
              return res.json();
            })
            .catch(function () {
              return null;
            })
            .then(function (data) {
              return { status: res.status, data: data };
            });
        },
        function () {
          return { status: 0, data: null };
        },
      );
  }

  function previewError(res) {
    const copy = ui.copy;
    const code = res.data && res.data.error;
    if (res.status === 400 && code === "bad-title") return copy.pvTitle;
    if (res.status === 400 && code === "bad-text") return copy.pvText;
    if (res.status === 400 && code === "bad-contact-email") return copy.pvEmail;
    if (res.status === 422) return copy.pvUnsanitizable;
    if (res.status === 413) return copy.pvTooLarge;
    if (res.status === 429) return copy.failRate;
    if (res.status === 0 || res.status >= 500) return copy.pvOffline;
    return copy.pvGeneric;
  }

  function isPreview(data) {
    return (
      data !== null &&
      typeof data === "object" &&
      typeof data.title === "string" &&
      typeof data.description === "string" &&
      data.fields !== null &&
      typeof data.fields === "object"
    );
  }

  function requestPreview(seq, status, lock, previewBtn, saveSlot) {
    const transport = config.transport;
    const shot = draft.shot;
    ui.contextPromise
      .then(function (ctx) {
        return Promise.resolve(transport.installId()).then(function (id) {
          const body = buildPreviewBody(ctx, id, shot);
          return call(function () {
            return transport.preview(body);
          });
        });
      })
      .catch(function () {
        return { status: 0, data: null };
      })
      .then(function (res) {
        if (!stillAt(seq)) return;
        if (res.status === 200 && isPreview(res.data)) {
          try {
            showPreview(res.data, shot);
          } finally {
            lock.disabled = false;
          }
          return;
        }
        lock.disabled = false;
        setStatus(status, res.status === 200 ? ui.copy.pvGeneric : previewError(res), true);
        if (res.status === 0 || res.status >= 500 || res.status === 429) {
          saveSlot.replaceChildren(saveButton(draftFileText, status));
        }
        previewBtn.focus();
      });
  }

  // ── Preview ─────────────────────────────────────────────────────────────

  // The screenshot is the one the preview announced, not whatever the draft
  // holds by the time Senden is clicked: preview = sent.
  function showPreview(p, shot) {
    const copy = ui.copy;
    ui.preview = p;
    ui.previewShot = shot;
    const fields = h("dl", { className: "auffi-report-fields" });
    Object.keys(p.fields).forEach(function (k) {
      fields.appendChild(h("dt", { text: k }));
      fields.appendChild(h("dd", { text: String(p.fields[k]) }));
    });
    if (typeof p.credential === "string") {
      fields.appendChild(h("dt", { text: copy.credential }));
      fields.appendChild(h("dd", { text: p.credential }));
    }
    const kids = [
      h("p", { className: "auffi-report-intro", text: copy.previewIntro }),
      h("span", { className: "auffi-report-label", text: copy.pvTitleLabel }),
      h("p", { className: "auffi-report-value", text: p.title }),
      h("span", { className: "auffi-report-label", text: copy.pvTextLabel }),
      h("pre", { className: "auffi-report-pre", tabindex: "0", "aria-label": copy.pvTextLabel, text: p.description }),
    ];
    if (p.attachment && typeof p.attachment.name === "string") {
      kids.push(
        h("p", { className: "auffi-report-value" }, [
          copy.attachment + " ",
          h("span", { text: p.attachment.name + " (" + formatSize(Number(p.attachment.size) || 0) + ")" }),
        ]),
      );
    }
    kids.push(h("details", { className: "auffi-report-tech" }, [h("summary", { text: copy.tech }), fields]));
    const status = statusLine();
    const back = button(copy.back, "back", false);
    const send = button(copy.send, "send", true);
    kids.push(status, h("div", { className: "auffi-report-actions" }, [back, send]));
    setView("preview", copy.previewHeading, kids);
    const seq = ui.seq;
    back.addEventListener("click", showForm);
    send.addEventListener("click", function () {
      if (ui.sending) return;
      ui.sending = true;
      send.disabled = true;
      back.disabled = true;
      setStatus(status, copy.sending, false);
      doSend(seq, p, shot);
    });
    ui.heading.focus();
  }

  function readBase64(file) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () {
        const url = String(reader.result);
        resolve(url.slice(url.indexOf(",") + 1));
      };
      reader.onerror = function () {
        reject(reader.error);
      };
      reader.readAsDataURL(file);
    });
  }

  function doSend(seq, p, shot) {
    const transport = config.transport;
    const body = { preview: { title: p.title, description: p.description, fields: p.fields } };
    (shot ? readBase64(shot.file) : Promise.resolve(null))
      .then(function (data) {
        if (shot) body.screenshot = { name: shot.name, mime: shot.mime, dataBase64: data };
        return call(function () {
          return transport.send(body);
        });
      })
      .catch(function () {
        return { status: 0, data: null };
      })
      .then(function (res) {
        if (!stillAt(seq)) return;
        try {
          if (res.status === 201) showResult(res.data);
          else showFailure(res);
        } finally {
          ui.sending = false;
        }
      });
  }

  // ── Result / failure ────────────────────────────────────────────────────

  function showResult(data) {
    const copy = ui.copy;
    const ref = data && data.ref !== undefined && data.ref !== null ? String(data.ref) : "";
    Object.assign(draft, { kind: "bug", title: "", text: "", email: null, shot: null, lastError: "" });
    ui.preview = null;
    ui.previewShot = null;
    const done = button(copy.done, "done", true);
    done.addEventListener("click", close);
    const kids = [];
    if (ref) kids.push(h("p", { className: "auffi-report-value" }, [copy.resultRef + " ", h("strong", { className: "auffi-report-ref", text: ref })]));
    kids.push(
      h("p", { className: "auffi-report-intro", text: copy.resultHint }),
      h("a", { className: "auffi-report-board", href: BOARD_URL, target: "_blank", rel: "noopener noreferrer", text: copy.board }),
      h("div", { className: "auffi-report-actions" }, [done]),
    );
    setView("result", copy.resultHeading, kids);
    ui.heading.focus();
  }

  function failureReason(res) {
    const copy = ui.copy;
    if (res.status === 0) return copy.failNetwork;
    if (res.status === 503) return copy.failDisabled;
    if (res.status === 429) return copy.failRate;
    if (res.status === 502) {
      const upstream = res.data && res.data.status;
      if (upstream === 429) return copy.failRate;
      if (upstream === 413 || upstream === 507) return copy.failUpstreamTooLarge;
      return copy.failUpstream;
    }
    if (res.status === 413) return copy.failTooLarge;
    return copy.failRejected;
  }

  function showFailure(res) {
    const copy = ui.copy;
    const detail = res.data && typeof res.data.detail === "string" ? res.data.detail.trim().slice(0, DETAIL_MAX) : "";
    const status = statusLine();
    const back = button(copy.back, "back", false);
    const p = ui.preview;
    const shot = ui.previewShot;
    back.addEventListener("click", function () {
      showPreview(p, shot);
    });
    const kids = [h("p", { className: "auffi-report-reason", text: failureReason(res) })];
    if (detail) {
      kids.push(h("p", { className: "auffi-report-detail" }, [copy.failDetail + " ", h("span", { text: detail })]));
    }
    kids.push(
      h("p", { className: "auffi-report-intro", text: copy.failHint }),
      status,
      h("div", { className: "auffi-report-actions" }, [
        back,
        saveButton(function () {
          return previewFileText(p);
        }, status),
      ]),
    );
    setView("failure", copy.failHeading, kids);
    ui.heading.focus();
  }

  function pad(n) {
    return (n < 10 ? "0" : "") + n;
  }

  function fileName() {
    const d = new Date();
    return (
      "auffi-meldung-" +
      d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + "-" + pad(d.getHours()) + pad(d.getMinutes()) +
      ".txt"
    );
  }

  function fileText(title, description, fields) {
    const lines = Object.keys(fields).map(function (k) {
      return k + ": " + fields[k];
    });
    return "Titel: " + title + "\n\n" + description + "\n\n---- Felder ----\n" + lines.join("\n") + "\n";
  }

  // Only the server preview's fields go into the file — the credential line
  // is never part of them.
  function previewFileText(p) {
    return fileText(p.title, p.description, p.fields);
  }

  function draftFileText() {
    const fields = { kind: draft.kind, component: config.component };
    if (config.component !== "sharer") fields.page = window.location.pathname;
    const err = draft.lastError || (ui.context && typeof ui.context.lastError === "string" ? ui.context.lastError : "");
    if (err) fields.last_error = err;
    return fileText(draft.title.trim(), draft.text.trim(), fields);
  }

  function saveButton(textFn, status) {
    const copy = ui.copy;
    const btn = button(copy.save, "save", true);
    btn.addEventListener("click", function () {
      Promise.resolve()
        .then(function () {
          return config.transport.saveFile(fileName(), textFn());
        })
        .then(
          // false = the user cancelled the save dialog: nothing to report.
          function (saved) {
            setStatus(status, saved === false ? "" : copy.saved, false);
          },
          function () {
            setStatus(status, copy.saveFailed, true);
          },
        );
    });
    return btn;
  }

  // ── FAB + trigger delegation ────────────────────────────────────────────

  function mountFab() {
    if (document.querySelector(".auffi-report-fab")) return;
    const copy = COPY[lang()];
    const svg = document.createElementNS(SVG_NS, "svg");
    [["width", "20"], ["height", "20"], ["viewBox", "0 0 24 24"], ["fill", "none"], ["stroke", "currentColor"],
      ["stroke-width", "2"], ["stroke-linecap", "round"], ["stroke-linejoin", "round"], ["aria-hidden", "true"]]
      .forEach(function (a) {
        svg.setAttribute(a[0], a[1]);
      });
    ["M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z", "M12 9v4", "M12 17h.01"]
      .forEach(function (d) {
        const path = document.createElementNS(SVG_NS, "path");
        path.setAttribute("d", d);
        svg.appendChild(path);
      });
    const btn = h("button", {
      type: "button",
      className: "auffi-report-fab",
      "data-auffi-report": true,
      "aria-haspopup": "dialog",
      "aria-label": copy.fab,
    }, [svg, h("span", { className: "auffi-report-fab-label", text: copy.fab })]);
    document.body.appendChild(btn);
  }

  document.addEventListener("click", function (e) {
    const target = e.target instanceof Element ? e.target.closest("[data-auffi-report]") : null;
    if (!target) return;
    e.preventDefault();
    open({}, target);
  });

  window.AuffiReport = {
    configure: configure,
    open: function (opts) {
      open(opts);
    },
    mountFab: mountFab,
  };
})();
