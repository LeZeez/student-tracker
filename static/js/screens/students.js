import { allStudents, get } from "../api.js";
import { deleteSelected, openBulkAdd } from "../bulk.js";
import { h, icon, secret } from "../dom.js";
import { writeEmail } from "../email-ui.js";
import { locale, t } from "../lang.js";
import { button, count, empty, iconButton, initials, loading, problem, toast, working } from "../ui.js";
import { confirmDeleteStudents, deleteStudent, openStudentForm, openStudentNotes } from "../student-ui.js";

const PAGE = 50;

export function students() {
  let offset = 0;
  let latest = 0;
  let shown = []; // the students on this page
  let total = 0;
  let found = null; // everyone a search found, on all pages
  let boxes = []; // [checkbox, student]
  const selected = new Map(); // student id -> student, kept when the page or the search changes
  const search = h("input", { type: "search", dir: "auto", placeholder: t("Search students"), "aria-label": t("Search students"), autocomplete: "off" });
  const column = h("select", { "aria-label": t("Search in") }, ["Name", "Email", "Number", "Id"].map((name) => h("option", { value: name.toLowerCase() }, t(name))));
  const body = h("div", {}, loading(8));
  const pager = h("nav", { class: "pager", "aria-label": t("Pages") });

  const bar = h("div", { class: "bulk-bar", role: "region", "aria-label": t("Selected students"), hidden: true });
  const all = h("input", { type: "checkbox", onchange: () => choose(shown, all.checked) });

  function choose(list, on) {
    for (const student of list) on ? selected.set(student.Id, student) : selected.delete(student.Id);
    sync();
  }

  function sync() {
    for (const [box, student] of boxes) box.checked = selected.has(student.Id);
    const on = shown.filter((student) => selected.has(student.Id)).length;
    all.checked = on > 0 && on === shown.length;
    all.indeterminate = on > 0 && on < shown.length;
    bar.hidden = selected.size === 0;
    if (element.isConnected || !selected.size) document.body.classList.toggle("has-selection", selected.size > 0);
    if (bar.hasAttribute("aria-busy")) return; // it shows the progress of a delete
    const everyone = button(t("Select all {n}", { n: total.toLocaleString(locale) }), () => working(everyone, async () => {
      try {
        choose(found ?? (await allStudents()), true);
        bar.querySelector(".row button").focus();
      } catch (e) {
        toast(e.message, true);
      }
    }), { kind: "quiet" });
    bar.replaceChildren(...[
      h("strong", { role: "status" }, t("{what} selected", { what: count(selected.size, "student") })),
      all.checked && (found ? found.some((student) => !selected.has(student.Id)) : selected.size < total) && everyone,
      h("div", { class: "row" },
        button(t("Add notes"), () => openBulkAdd([...selected.keys()]), { iconName: "plus" }),
        button(t("Email|write"), () => writeEmail({ ids: [...selected.keys()] }), { iconName: "mail" }),
        remove,
        iconButton(t("Clear selection"), "close", () => { choose([...selected.values()], false); all.focus(); })),
    ].filter(Boolean));
  }

  const remove = button(t("Delete"), () => working(remove, async () => {
    try {
      if (!(await confirmDeleteStudents([...selected.values()]))) return;
    } catch (e) {
      return toast(e.message, true);
    }
    await deleteSelected({ selected, word: "student", path: "/students", bar, sync });
  }), { kind: "danger", iconName: "trash" });

  function pick(student) {
    const box = h("input", { type: "checkbox", "aria-label": t("Select {name}", { name: student.Name }), onchange: () => choose([student], box.checked) });
    boxes.push([box, student]);
    return box;
  }

  const row = (student) => h("tr", {},
    h("td", { class: "pick" }, pick(student)),
    h("td", { class: "id", "data-label": t("Id") }, student.Id),
    h("td", { class: "name" }, h("div", {}, initials(student.Name), secret(student.Name))),
    h("td", { "data-label": t("Email") }, h("div", { class: "address" }, h("span", {}, secret(student.Email)),
      iconButton(t("Email {name}", { name: student.Name }), "mail", () => writeEmail({ ids: [student.Id] }), { "data-tip": t("Email|write") }))),
    h("td", { class: "num", "data-label": t("Number") }, student.Number ? secret(student.Number) : h("span", { class: "muted" }, t("None"))),
    h("td", { class: "actions" }, h("div", {},
      button(t("Notes"), () => openStudentNotes(student.Id, student.Name), { kind: "strong", "aria-label": t("Notes about {name}", { name: student.Name }) }),
      iconButton(t("Edit {name}", { name: student.Name }), "edit", () => openStudentForm(student), { "data-tip": t("Edit") }),
      iconButton(t("Delete {name}", { name: student.Name }), "trash", () => deleteStudent(student), { "data-tip": t("Delete") }))));

  async function load() {
    const request = ++latest;
    const text = search.value.trim();
    try {
      let rows, everyone = null, size;
      if (text) {
        // no paging in search, so all results are fetched and paged here
        everyone = (await get(`/students/search?${new URLSearchParams({ column: column.value, pattern: column.value === "id" ? text : `%${text}%`, limit: 1000 })}`)).data;
        [rows, size] = [everyone.slice(offset, offset + PAGE), everyone.length];
      } else {
        const data = await get(`/students?limit=${PAGE}&offset=${offset}`);
        [rows, size] = [data.students, data.total];
      }
      if (request !== latest) return; // a newer search already started
      if (!rows.length && offset) {
        offset = Math.max(0, offset - PAGE); // the last one on this page was deleted
        return load();
      }
      [shown, total, found, boxes] = [rows, size, everyone, []];
      body.replaceChildren(rows.length
        ? h("table", { class: "students" },
            h("thead", {}, h("tr", {},
              h("th", { scope: "col", class: "pick" }, h("label", { class: "check" }, all, h("span", {}, t("Select all shown")))),
              ["Id", "Name", "Email", "Number"].map((name) => h("th", { scope: "col", class: name.toLowerCase() }, t(name))), h("th", { scope: "col" }, h("span", { class: "hidden" }, t("Actions"))))),
            h("tbody", {}, rows.map(row)))
        : text
          ? empty(t("No one found"), t("No student’s {column} matches “{text}”.", { column: column.selectedOptions[0].textContent.toLowerCase(), text: secret(text) }), button(t("Clear search"), () => { search.value = ""; offset = 0; load(); search.focus(); }))
          : empty(t("No students yet"), t("Add your first student to start keeping notes."), button(t("Add student"), () => openStudentForm(), { kind: "primary" })));
      sync();
      const go = (step) => () => { offset += step; load(); document.querySelector("#screen").scrollTo(0, 0); window.scrollTo(0, 0); };
      pager.replaceChildren(...(total > PAGE ? [
        h("span", { role: "status" }, h("bdi", { dir: "ltr" }, `${offset + 1}–${offset + rows.length}`), t(text && total === 1000 ? " of {all} or more" : " of {all}", { all: total.toLocaleString(locale) })),
        iconButton(t("Previous page"), "back", go(-PAGE), { disabled: offset === 0 }),
        iconButton(t("Next page"), "next", go(PAGE), { disabled: offset + rows.length >= total }),
      ] : []));
    } catch (e) {
      if (request === latest) body.replaceChildren(problem(e.message, load));
    }
  }

  let timer;
  const searchSoon = () => { clearTimeout(timer); timer = setTimeout(() => { offset = 0; load(); }, 200); };
  search.addEventListener("input", searchSoon);
  column.addEventListener("change", () => search.value && searchSoon());

  // someone selected may have been deleted or changed somewhere else
  async function refresh() {
    if (selected.size) {
      const now = await allStudents().then((list) => new Map(list.map((student) => [student.Id, student])), () => null);
      if (now) for (const id of [...selected.keys()]) now.has(id) ? selected.set(id, now.get(id)) : selected.delete(id);
    }
    return load();
  }

  const element = h("div", { class: "students-screen" },
    h("header", { class: "screen-head" }, h("h1", {}, t("Students")), button(t("Add student"), () => openStudentForm(), { kind: "primary", iconName: "plus" })),
    h("div", { class: "toolbar" }, h("div", { class: "search" }, icon("search"), search), column),
    h("section", { class: "panel" }, body), pager, bar);
  load();
  return { element, refresh };
}
