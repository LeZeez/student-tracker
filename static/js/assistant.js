import { del, get, patch, post, put, recordsChanged } from "./api.js";
import { approvalCards } from "./approvals.js";
import { deleteSelected } from "./bulk.js";
import { currentConfig } from "./config.js";
import { direction, h, icon, secret } from "./dom.js";
import { t, translateError } from "./lang.js";
import { markdown } from "./markdown.js";
import { isOn } from "./modes.js";
import { button, confirmDialog, count, empty, iconButton, loading, problem, toast, when, working } from "./ui.js";

const READS = {
  list_students: t("Looked at the students"),
  search_students: t("Searched the students"),
  list_note_titles: t("Looked at the notes"),
  search_note_titles: t("Searched the notes"),
  get_notes_by_id: t("Read notes"),
  duckduckgo_search: t("Searched the web"),
  web_search: t("Searched the web"),
};
const CHANGES = {
  add_student: [t("Added a student"), t("add a student"), "Added {what}"],
  update_student: [t("Changed a student"), t("change a student"), "Changed {what}"],
  delete_student: [t("Deleted a student"), t("delete a student"), "Deleted {what}"],
  add_note: [t("Added a note"), t("add a note"), "Added the note “{what}”"],
  update_note: [t("Changed a note"), t("change a note"), "Changed the note “{what}”"],
  delete_note: [t("Deleted a note"), t("delete a note"), "Deleted the note “{what}”"],
  send_email: [t("Sent email"), t("send email")],
};

function activity(call, result) {
  if (!CHANGES[call.tool_name]) return h("li", {}, READS[call.tool_name] ?? t("Used {tool}", { tool: call.tool_name }));
  const [done, todo, doneTo] = CHANGES[call.tool_name];
  if (!result) return null; // still waiting, the approval card shows it
  if (result.outcome === "denied") return h("li", {}, t("You didn't let it {what}", { what: todo }));
  if (result.part_kind === "retry-prompt" || (result.outcome ?? "success") !== "success") return h("li", { class: "bad" }, t("Couldn't {what}", { what: todo }));
  if (call.tool_name === "send_email") {
    const { sent = [], failed = [], error } = result.content;
    if (error) return h("li", { class: "bad" }, translateError(error));
    return [
      sent.length > 0 && h("li", { class: "done" }, t("Sent email to {who}", { who: sent.length === 1 ? secret(sent[0].Name) : count(sent.length, "student") })),
      failed.map((person) => h("li", { class: "bad" }, t("Not sent to {who}", { who: secret(`${person.Name}: ${person.Error}`) }))),
    ];
  }
  // name what changed, not only the kind of change
  const { name, deleted, data } = result.content ?? {};
  const record = deleted ?? (Array.isArray(data) ? data[0] : data);
  const which = name ?? record?.Name ?? record?.Title;
  return h("li", { class: "done" }, which ? t(doneTo, { what: secret(which) }) : done);
}

export function assistant() {
  let conv = Number(localStorage.getItem("chat")) || null;
  let config = null;
  let busy = false;
  let waiting = false; // for approvals
  let visit = 0; // goes up when another chat is opened, so a late reply isn't shown in it

  const log = h("div", { class: "log", role: "log", "aria-label": t("Messages"), tabindex: "0" });
  const input = h("textarea", { class: "secret", dir: "auto", rows: 1, placeholder: t("Ask or tell me what to do"), "aria-label": t("Message") });
  const send = iconButton(t("Send"), "send", null, { kind: "primary", type: "submit" });
  const form = h("form", { class: "composer", onsubmit: (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (text && !busy && !waiting) sendMessage(text);
  } }, input, send);
  // selecting chats in the history
  const picked = new Map(); // chat id -> chat
  let boxes = []; // [checkbox, chat]
  const allBox = h("input", { type: "checkbox", onchange: () => {
    for (const [, chat] of boxes) allBox.checked ? picked.set(chat.Id, chat) : picked.delete(chat.Id);
    syncPicked();
  } });
  const pickBar = h("div", { class: "pick-bar", role: "region", "aria-label": t("Selected chats"), hidden: true });
  const title = h("h2", {}, t("Assistant"));
  const historyBtn = iconButton(t("History"), "history", () => (panel.classList.contains("in-history") ? openChat(conv) : openHistory()), { kind: "history-btn" });
  const panel = h("section", { class: "assistant", id: "assistant", role: "dialog", "aria-label": t("Assistant"), hidden: true },
    h("header", {}, title, historyBtn, iconButton(t("New chat"), "plus", () => openChat(null)), iconButton(t("Close"), "close", () => toggle(false))),
    log, form, pickBar);
  const opener = h("button", { class: "assistant-btn", type: "button", "aria-expanded": "false", "aria-controls": "assistant", onclick: () => toggle(true) }, icon("chat"), h("span", {}, t("Assistant")));

  const bottom = () => (log.scrollTop = log.scrollHeight);
  const grow = () => {
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight + 2}px`;
  };
  input.addEventListener("input", grow);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  panel.addEventListener("keydown", (event) => event.key === "Escape" && !event.defaultPrevented && toggle(false));

  function toggle(open) {
    panel.hidden = !open;
    opener.hidden = open;
    opener.setAttribute("aria-expanded", open);
    document.body.classList.toggle("assistant-open", open);
    if (open) openChat(conv);
    else opener.focus();
  }

  function setBusy(on) {
    busy = on;
    send.disabled = on || waiting;
    input.disabled = waiting;
    input.placeholder = waiting ? t("Answer above to continue") : t("Ask or tell me what to do");
    log.setAttribute("aria-busy", on);
  }

  const thinking = () => h("p", { class: "thinking", role: "status" }, h("span", {}, t("Working on it")));
  const bubble = (text) => h("div", { class: "me", dir: direction(text) }, secret(text));

  function trouble(message, retry) {
    log.append(h("div", { class: "trouble" }, icon("warning"), h("p", { role: "alert" }, message), retry && button(t("Try again"), retry)));
    bottom();
  }

  // Shows the saved chat. It always comes from the server, so it shows what really happened.
  async function draw() {
    const mine = visit;
    if (!conv) {
      title.textContent = t("Assistant");
      title.dir = "";
      waiting = false;
      setBusy(false);
      config = await currentConfig();
      if (mine !== visit) return;
      log.replaceChildren(config
        ? empty(t("What do you need?"), t("Ask about your students, or tell me to change something. I always ask before I change or send anything."),
            ...[t("Which students have notes about homework?"), t("Add a global note")].map((text) => button(text, () => { input.value = text; input.dispatchEvent(new Event("input")); input.focus(); })))
        : empty(t("Pick a model first"), t("The assistant needs a model config with your key."), h("a", { class: "btn primary", href: "#/settings" }, t("Open settings"))));
      return;
    }
    const data = await get(`/conversations/${conv}`);
    if (mine !== visit) return;
    title.replaceChildren(secret(data.metadata.title));
    title.dir = direction(data.metadata.title);
    const rows = data.messages.map((row) => ({ id: row.Id, messages: JSON.parse(row.Message) }));
    const results = new Map();
    for (const { messages } of rows)
      for (const message of messages)
        for (const part of message.parts)
          if (part.part_kind === "tool-return" || (part.part_kind === "retry-prompt" && part.tool_name)) results.set(part.tool_call_id, part);

    const items = [];
    let actions = null;
    rows.forEach(({ id, messages }, r) => {
      messages.forEach((message, m) => {
        const text = message.parts.filter((part) => part.part_kind === "text" && part.content.trim()).map((part) => part.content).join("\n\n");
        for (const part of message.parts) {
          if (part.part_kind === "user-prompt") {
            actions = null;
            items.push(userMessage(id, typeof part.content === "string" ? part.content : part.content.filter((c) => typeof c === "string").join("\n")));
          } else if (part.part_kind === "tool-call" || part.part_kind === "builtin-tool-call") {
            const line = [activity(part, results.get(part.tool_call_id))].flat(2).filter(Boolean);
            if (!line.length) continue;
            if (!actions) items.push((actions = h("ul", { class: "activity" })));
            // the same step many times in a row is shown once
            for (const li of line) if (actions.lastChild?.textContent !== li.textContent || li.className) actions.append(li);
          }
        }
        if (text) {
          actions = null;
          // only the last reply of a turn can be edited
          const next = messages[m + 1] ?? rows[r + 1]?.messages[0];
          const isLast = !next || next.parts.some((part) => part.part_kind === "user-prompt");
          items.push(reply(id, text, isLast && !data.approvals.length));
        }
      });
    });
    waiting = data.approvals.length > 0;
    setBusy(false);
    if (waiting) items.push(approvalCards(data.approvals, sendAnswers));
    log.replaceChildren(...items);
    bottom();
    if (waiting) {
      // start at the first question, and move the keyboard there because the message box is off now
      const cards = log.querySelector(".approvals");
      log.scrollTop += cards.getBoundingClientRect().top - log.getBoundingClientRect().top - 18;
      cards.querySelector(".approval").focus({ preventScroll: true });
    }
  }

  function editor(text, buttons, close) {
    const area = h("textarea", { class: "secret", "aria-label": t("Edit message"), dir: "auto" });
    area.value = text;
    area.rows = Math.min(10, text.split("\n").length + 1);
    queueMicrotask(() => area.focus());
    const el = h("div", { class: "editor" }, area, h("div", { class: "row end" }, button(t("Cancel"), close), buttons.map(([label, job, kind]) =>
      button(label, () => area.value.trim() && job(area.value.trim()), { kind }))));
    el.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
    });
    return el;
  }

  async function saveText(rowId, change) {
    try {
      await patch(`/conversations/${conv}/messages/${rowId}`, change);
      await draw();
    } catch (e) {
      toast(e.message, true);
    }
  }

  function userMessage(rowId, text) {
    const el = h("div", { class: "turn mine" });
    const show = () => el.replaceChildren(bubble(text), iconButton(t("Edit message"), "edit", edit));
    const edit = () => {
      if (busy) return;
      el.replaceChildren(editor(text, [
        [t("Save text"), (next) => saveText(rowId, { message: next })],
        [t("Send again"), async (next) => {
          if (!(await confirmDialog(t("Send this again?"), t("It replaces this message and everything after it. Changes you already approved stay."), t("Send again"), { danger: false }))) return;
          run(next, (id) => put(`/conversations/${conv}/messages/${rowId}`, { message: next, config_id: id }), el);
        }, "primary"],
      ], show));
    };
    show();
    return el;
  }

  function reply(rowId, text, canEdit) {
    const el = h("div", { class: "turn" });
    const show = () => el.replaceChildren(...[h("div", { class: "reply", dir: direction(text) }, markdown(text)), canEdit && iconButton(t("Edit reply"), "edit", edit)].filter(Boolean));
    const edit = () => !busy && el.replaceChildren(editor(text, [[t("Save"), (next) => saveText(rowId, { response: next }), "primary"]], show));
    show();
    return el;
  }

  // Runs the assistant on a message. from is the old message, when sending again.
  async function run(text, request, from) {
    const mine = visit;
    const sent = from ?? h("div", { class: "turn mine" });
    if (from) {
      while (from.nextSibling) from.nextSibling.remove();
    } else {
      log.querySelector(".state")?.remove();
      log.querySelectorAll(".trouble").forEach((el) => el.remove());
      log.append(sent);
    }
    sent.replaceChildren(bubble(text));
    const dots = thinking();
    log.append(dots);
    bottom();
    setBusy(true);
    try {
      config = await currentConfig();
      if (!config) throw new Error(t("Pick a model in settings first."));
      await request(config.Id);
      if (mine === visit) await draw();
    } catch (e) {
      if (mine !== visit) return;
      dots.remove();
      setBusy(false);
      if (e.status === 409) await draw().catch(() => {}); // something is still waiting for an answer
      if (from) await draw().catch(() => {}); // the old messages are still there
      trouble(e.message, from ? null : () => { sent.remove(); sendMessage(text); });
    }
  }

  async function sendMessage(text) {
    input.value = "";
    input.dispatchEvent(new Event("input"));
    const mine = visit;
    await run(text, async (configId) => {
      if (!conv) {
        const { id } = await post("/conversations/new");
        await put(`/conversations/${id}`, { title: text.replace(/\s+/g, " ").slice(0, 60) }).catch(() => {});
        if (mine !== visit) return post(`/conversations/${id}/send-message`, { message: text, config_id: configId });
        conv = id;
        localStorage.setItem("chat", id);
      }
      return post(`/conversations/${conv}/send-message`, { message: text, config_id: configId });
    });
    if (mine === visit && !panel.hidden) input.focus();
  }

  async function sendAnswers(answers) {
    if (busy) return;
    const mine = visit;
    const cards = log.querySelector(".approvals");
    cards.inert = true;
    const dots = thinking();
    log.append(dots);
    bottom();
    setBusy(true);
    let failure = null;
    try {
      const chosen = await currentConfig();
      if (!chosen) throw new Error(t("Pick a model in settings first."));
      await post(`/conversations/${conv}/approve`, { config_id: chosen.Id, approvals: answers });
    } catch (e) {
      failure = e;
    }
    // even if the model failed after it, an approved change may have been made
    if (Object.values(answers).some(Boolean)) recordsChanged();
    if (mine !== visit) return;
    await draw().catch(() => { dots.remove(); cards.inert = false; setBusy(false); });
    if (failure) trouble(failure.message);
    if (!panel.hidden && !waiting) input.focus();
  }

  async function openChat(id) {
    visit++;
    conv = id;
    id ? localStorage.setItem("chat", id) : localStorage.removeItem("chat");
    panel.classList.remove("in-history");
    boxes = [];
    picked.clear();
    syncPicked();
    form.hidden = false;
    waiting = false;
    setBusy(false);
    log.replaceChildren(loading(3));
    const mine = visit;
    try {
      await draw();
    } catch (e) {
      if (mine !== visit) return;
      if (e.status === 404) return openChat(null); // it was deleted
      log.replaceChildren(problem(e.message, () => openChat(id)));
    }
    if (mine === visit && !input.disabled) input.focus();
  }

  async function openHistory() {
    const mine = ++visit;
    panel.classList.add("in-history");
    form.hidden = true;
    title.textContent = t("History");
    title.dir = "";
    log.replaceChildren(loading(5));
    try {
      const { conversations } = await get("/conversations?limit=1000");
      if (mine !== visit) return;
      boxes = [];
      for (const id of [...picked.keys()]) if (!conversations.some((chat) => chat.Id === id)) picked.delete(id);
      log.replaceChildren(...(conversations.length
        ? [h("label", { class: "check all" }, allBox, t("Select all")), h("ul", { class: "history" }, conversations.map(historyItem))]
        : [empty(t("No chats yet"), t("Your chats will be listed here."), button(t("New chat"), () => openChat(null), { kind: "primary" }))]));
      syncPicked();
      log.scrollTop = 0;
    } catch (e) {
      if (mine === visit) log.replaceChildren(problem(e.message, openHistory));
    }
  }

  function syncPicked() {
    for (const [box, chat] of boxes) box.checked = picked.has(chat.Id);
    allBox.checked = picked.size > 0 && picked.size === boxes.length;
    allBox.indeterminate = picked.size > 0 && picked.size < boxes.length;
    pickBar.hidden = !picked.size;
    if (pickBar.hasAttribute("aria-busy")) return; // it shows the progress of a delete
    pickBar.replaceChildren(
      h("strong", { role: "status" }, t("{what} selected", { what: count(picked.size, "chat") })),
      h("div", { class: "row" },
        button(t("Delete"), deletePicked, { kind: "danger", iconName: "trash" }),
        iconButton(t("Clear selection"), "close", () => { picked.clear(); syncPicked(); allBox.focus(); })));
  }

  async function deletePicked() {
    if (!(await confirmDialog(t("Delete {name}?", { name: count(picked.size, "chat") }), t("Their messages are lost. Changes made in them stay."), t("Delete")))) return;
    const mine = visit;
    const hadOpen = picked.has(conv);
    await deleteSelected({ selected: picked, word: "chat", path: "/conversations", bar: pickBar, sync: syncPicked });
    if (hadOpen && !picked.has(conv)) { conv = null; localStorage.removeItem("chat"); }
    if (mine === visit) openHistory();
  }

  function historyItem(chat) {
    const el = h("li", {});
    const box = h("input", { type: "checkbox", "aria-label": t("Select {name}", { name: chat.title }), onchange: () => {
      box.checked ? picked.set(chat.Id, chat) : picked.delete(chat.Id);
      syncPicked();
    } });
    boxes.push([box, chat]);
    const pick = h("label", { class: "pick" }, box);
    const show = () => el.replaceChildren(
      pick,
      h("button", { type: "button", class: "open", onclick: () => openChat(chat.Id), "aria-current": chat.Id === conv ? "true" : null }, h("span", { dir: direction(chat.title), onpointerenter: (event) => (event.currentTarget.title = isOn("private") ? "" : chat.title) }, secret(chat.title)), when(chat.Timestamp)),
      iconButton(t("Rename chat"), "edit", rename),
      iconButton(t("Delete chat"), "trash", async () => {
        if (!(await confirmDialog(t("Delete “{name}”?", { name: secret(chat.title) }), t("Its messages are lost. Changes made in it stay."), t("Delete")))) return;
        try {
          await del(`/conversations/${chat.Id}`);
          if (chat.Id === conv) { conv = null; localStorage.removeItem("chat"); }
          el.remove();
          boxes = boxes.filter(([other]) => other !== box);
          picked.delete(chat.Id);
          syncPicked();
          toast(t("Chat deleted"));
          if (!log.querySelector("li")) openHistory();
        } catch (e) {
          toast(e.message, true);
        }
      }));
    const rename = () => {
      const name = h("input", { class: "secret", dir: "auto", value: chat.title, maxlength: 200, required: true, "aria-label": t("Chat name") });
      const save = button(t("Save"), null, { type: "submit", kind: "primary" });
      const form = h("form", { onsubmit: (event) => {
        event.preventDefault();
        const next = name.value.trim();
        if (next) working(save, async () => {
          try {
            chat = (await put(`/conversations/${chat.Id}`, { title: next })).data;
            show();
          } catch (e) {
            toast(e.message, true);
          }
        });
      }, onkeydown: (event) => {
        if (event.key === "Escape") { event.preventDefault(); show(); }
      } }, name, save);
      el.replaceChildren(form);
      name.select();
    };
    show();
    return el;
  }

  return { panel, opener };
}
