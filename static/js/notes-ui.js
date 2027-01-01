// Notes that can be added, edited and deleted in place. Used for global notes and for one student.

import { get, post, put, del, recordsChanged } from "./api.js";
import { direction, h, secret } from "./dom.js";
import { t } from "./lang.js";
import { button, confirmLeave, empty, errorLine, field, iconButton, loading, problem, toast, unsaved, when, working } from "./ui.js";

export function noteForm({ note, onsave, oncancel }) {
  const title = h("input", { class: "secret", dir: "auto", required: true, maxlength: 200, value: note?.Title ?? "", autocomplete: "off" });
  const content = h("textarea", { class: "secret", dir: "auto", rows: 4, maxlength: 20000 });
  content.value = note?.Content ?? "";
  const error = errorLine();
  const isDirty = () => title.value !== (note?.Title ?? "") || content.value !== (note?.Content ?? "");
  const save = button(note ? t("Save") : t("Add note"), null, { kind: "primary", type: "submit" });
  const done = () => unsaved.delete(isDirty);
  unsaved.add(isDirty);
  const form = h("form", { class: "note-form", onsubmit: (event) => {
    event.preventDefault();
    working(save, async () => {
      try {
        await onsave({ title: title.value.trim(), content: content.value.trim() || null });
        done();
      } catch (e) {
        error.textContent = e.message;
      }
    });
  } }, field(t("Title"), title), field(t("Content"), content, t("Optional")), error,
    h("div", { class: "row end" }, button(t("Cancel"), async () => {
      if (isDirty() && !(await confirmLeave())) return;
      done();
      oncancel();
    }), save));
  title.pattern = ".*\\S.*";
  title.title = t("Enter a title");
  queueMicrotask(() => title.focus());
  return form;
}

export function noteItem(note, { onchange, detailed = true, extra } = {}) {
  const item = h("li", { class: "note" });
  const show = () => {
    item.replaceChildren(...[
      extra,
      h("div", { class: "note-text" },
        h("h3", { dir: direction(note.Title) }, secret(note.Title)),
        note.Content && h("p", { class: detailed ? "full" : "brief", dir: direction(note.Content) }, secret(detailed ? note.Content : note.Content.trim().split("\n")[0]))),
      when(note.Timestamp),
      h("div", { class: "note-actions" },
        iconButton(t("Edit note"), "edit", edit),
        iconButton(t("Delete note"), "trash", askDelete)),
    ].filter(Boolean));
  };
  const back = (label) => {
    show();
    item.querySelector(`[aria-label="${label}"]`).focus();
  };
  const edit = () => {
    item.replaceChildren(noteForm({
      note,
      oncancel: () => back(t("Edit note")),
      onsave: async (changed) => {
        note = { ...note, ...(await put(`/notes/${note.Id}`, changed)).data };
        back(t("Edit note"));
        toast(t("Note saved"));
        onchange?.();
      },
    }));
  };
  const askDelete = () => {
    const keep = button(t("Keep"), () => back(t("Delete note")));
    const yes = button(t("Delete"), () => working(yes, async () => {
      try {
        await del(`/notes/${note.Id}`);
        item.remove();
        toast(t("Note deleted"));
        onchange?.();
      } catch (e) {
        toast(e.message, true);
        back(t("Delete note"));
      }
    }), { kind: "danger" });
    item.replaceChildren(h("div", { class: "note-ask" }, h("p", {}, t("Delete “{name}”? This can't be undone.", { name: secret(note.Title) })), h("div", { class: "row" }, keep, yes)));
    keep.focus();
  };
  show();
  return item;
}

// studentId is a number, or "global"
export function notesPanel(studentId, emptyText) {
  const adder = h("div", { class: "note-adder" });
  const body = h("div");
  const add = () => {
    if (adder.firstChild) return adder.querySelector("input").focus();
    adder.replaceChildren(noteForm({
      oncancel: () => adder.replaceChildren(),
      onsave: async (note) => {
        await post(`/notes/new/${studentId}`, note);
        adder.replaceChildren();
        toast(t("Note added"));
        await load();
        recordsChanged();
      },
    }));
  };
  const load = async () => {
    if (!body.firstChild) body.replaceChildren(loading(3));
    try {
      const notes = (await get(`/notes/list/${studentId}`)).data.reverse();
      body.replaceChildren(notes.length
        ? h("ul", { class: "notes" }, notes.map((note) => noteItem(note, { onchange: () => {
            if (!body.querySelector("li")) load();
            recordsChanged();
          } })))
        : empty(t("No notes yet"), emptyText));
    } catch (e) {
      body.replaceChildren(problem(e.message, load));
    }
  };
  const isBusy = () => Boolean(adder.firstChild || body.querySelector("form, .note-ask"));
  load();
  return { element: h("div", {}, adder, body), add, load, isBusy };
}
