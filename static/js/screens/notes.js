import { get, recordsChanged } from "../api.js";
import { deleteSelected, openBulkAdd } from "../bulk.js";
import { direction, h, icon, secret } from "../dom.js";
import { locale, t } from "../lang.js";
import { button, confirmDialog, count, empty, iconButton, initials, loading, problem, toast } from "../ui.js";
import { noteItem } from "../notes-ui.js";
import { openStudentNotes } from "../student-ui.js";

const PAGE = 200;

export function notes() {
  let loaded = [];
  let total = 0;
  let latest = 0;
  let detailed = localStorage.getItem("notes-view") === "detailed";
  const selected = new Map(); // note id -> note
  const search = h("input", { type: "search", dir: "auto", placeholder: t("Search notes or students"), "aria-label": t("Search notes or students"), autocomplete: "off" });
  const body = h("div", {}, loading(8));
  const bar = h("div", { class: "bulk-bar", role: "region", "aria-label": t("Selected notes"), hidden: true });

  const view = (label, value) => h("label", {}, h("input", { type: "radio", name: "notes-view", checked: detailed === value, onchange: () => {
    detailed = value;
    localStorage.setItem("notes-view", value ? "detailed" : "brief");
    draw();
  } }), h("span", {}, label));

  const shown = h("span", { class: "muted", role: "status" });
  const all = h("input", { type: "checkbox" });
  all.addEventListener("change", () => { choose(loaded, all.checked); });

  function choose(list, on) {
    for (const note of list) on ? selected.set(note.Id, note) : selected.delete(note.Id);
    syncChecks();
  }

  let checks = []; // [checkbox, the notes it stands for]
  function syncChecks() {
    for (const [box, list] of [...checks, [all, loaded]]) {
      const on = list.filter((note) => selected.has(note.Id)).length;
      box.checked = on > 0 && on === list.length;
      box.indeterminate = on > 0 && on < list.length;
    }
    const students = [...new Set([...selected.values()].map((note) => note.StudentId))].filter((id) => id !== null);
    bar.hidden = selected.size === 0;
    if (element.isConnected || !selected.size) document.body.classList.toggle("has-selection", selected.size > 0);
    if (bar.hasAttribute("aria-busy")) return; // it shows the progress of a delete
    bar.replaceChildren(
      h("strong", { role: "status" }, t("{what} selected", { what: count(selected.size, "note") })),
      h("div", { class: "row" },
        students.length > 0 && button(t("Add notes"), () => openBulkAdd(students), { iconName: "plus", "aria-label": students.length === 1 ? t("Add notes to this student") : t("Add notes to these {n} students", { n: students.length }) }),
        button(t("Delete"), askDelete, { kind: "danger", iconName: "trash" }),
        iconButton(t("Clear selection"), "close", () => choose([...selected.values()], false))));
  }

  function draw() {
    checks = [];
    const groups = new Map();
    for (const note of loaded) {
      if (!groups.has(note.StudentId)) groups.set(note.StudentId, []);
      groups.get(note.StudentId).push(note);
    }
    const check = (label, list) => {
      const box = h("input", { type: "checkbox", "aria-label": label, onchange: () => choose(list, box.checked) });
      checks.push([box, list]);
      return box;
    };
    shown.textContent = total > loaded.length ? t("{n} of {all}", { n: loaded.length.toLocaleString(locale), all: count(total, "note") }) : count(total, "note");
    all.parentElement.hidden = !loaded.length;
    body.replaceChildren(...(loaded.length
      ? [...groups].map(([id, list]) => {
          const name = id === null ? t("Global notes") : list[0].StudentName;
          return h("section", { class: "panel group", "aria-label": name },
            h("header", {}, check(t("Select all notes: {name}", { name }), list),
              id !== null && initials(name), h("h2", { dir: direction(name) }, id === null ? name : secret(name)), h("span", { class: "muted" }, count(list.length, "note")),
              id !== null && iconButton(t("Open {name}’s notes", { name }), "next", () => openStudentNotes(id, name), { "data-tip": t("Open notes") })),
            h("ul", { class: "notes" }, list.map((note) => noteItem(note, {
              detailed,
              extra: check(t("Select {name}", { name: note.Title }), [note]),
              onchange: recordsChanged,
            }))));
        }).concat(loaded.length < total ? h("div", { class: "more" }, button(t("Load more"), () => load(true))) : [])
      : [h("section", { class: "panel" }, search.value.trim()
          ? empty(t("Nothing found"), t("No note or student matches “{text}”.", { text: secret(search.value.trim()) }), button(t("Clear search"), () => { search.value = ""; load(); search.focus(); }))
          : empty(t("No notes yet"), t("Write one for a student, or the same one for many at once."), button(t("Add notes"), () => openBulkAdd([]), { kind: "primary" })))]));
    syncChecks();
  }

  async function load(more = false) {
    const request = ++latest;
    // after a change, fetch as many as were already open
    const limit = more ? PAGE : Math.min(1000, Math.max(PAGE, loaded.length));
    try {
      const data = await get(`/notes?${new URLSearchParams({ search: search.value.trim(), limit, offset: more ? loaded.length : 0 })}`);
      if (request !== latest) return;
      loaded = more ? [...loaded, ...data.notes.filter((note) => !loaded.some((old) => old.Id === note.Id))] : data.notes;
      total = data.total;
      // forget selected notes that are gone, and keep the new text of the others
      if (!more) {
        const now = new Map(loaded.map((note) => [note.Id, note]));
        for (const id of [...selected.keys()]) now.has(id) ? selected.set(id, now.get(id)) : selected.delete(id);
      }
      draw();
    } catch (e) {
      if (request === latest) more ? toast(e.message, true) : body.replaceChildren(problem(e.message, () => load()));
    }
  }

  async function askDelete() {
    if (!(await confirmDialog(t("Delete {name}?", { name: count(selected.size, "note") }), t("This can't be undone."), t("Delete")))) return;
    deleteSelected({ selected, word: "note", path: "/notes", bar, sync: syncChecks });
  }

  let timer;
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => { selected.clear(); loaded = []; load(); }, 200);
  });

  const element = h("div", { class: "notes-screen" },
    h("header", { class: "screen-head" }, h("h1", {}, t("Notes")), button(t("Add notes"), () => openBulkAdd([]), { kind: "primary", iconName: "plus" })),
    h("div", { class: "toolbar" },
      h("div", { class: "search" }, icon("search"), search),
      h("fieldset", { class: "switch" }, h("legend", { class: "hidden" }, t("View")), view(t("Brief"), false), view(t("Detailed"), true))),
    h("div", { class: "list-top" }, h("label", { class: "check" }, all, t("Select all shown")), shown),
    body, bar);
  load();
  return {
    element,
    // don't redraw while a note is being edited here
    refresh: () => body.querySelector("form, .note-ask") || load(),
  };
}
