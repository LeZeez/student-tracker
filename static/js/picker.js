// A searchable list to pick students from, for notes and emails to several at once.

import { allStudents } from "./api.js";
import { h, icon, secret } from "./dom.js";
import { locale, t } from "./lang.js";
import { iconButton, loading, problem } from "./ui.js";

export function studentPicker(preselected, onchange) {
  const picked = new Set(preselected);
  let students = [];
  const people = h("ul", { class: "people" }, loading(4));
  const chosen = h("ul", { class: "chosen", "aria-label": t("Picked students") });
  const filter = h("input", { type: "search", dir: "auto", placeholder: t("Find students"), "aria-label": t("Find students"), autocomplete: "off" });
  const all = h("input", { type: "checkbox" });

  const visible = () => {
    const text = filter.value.trim().toLowerCase();
    return students.filter((student) => !text || student.Name.toLowerCase().includes(text) || String(student.Id) === text);
  };

  function update() {
    const names = students.filter((student) => picked.has(student.Id));
    chosen.replaceChildren(...names.slice(0, 6).map((student) => h("li", {}, secret(student.Name),
      iconButton(t("Remove {name}", { name: student.Name }), "close", () => { picked.delete(student.Id); draw(); filter.focus(); }, { "data-tip": t("Remove") }))));
    if (names.length > 6) chosen.append(h("li", { class: "muted" }, t("and {n} more", { n: (names.length - 6).toLocaleString(locale) })));
    const list = visible();
    const on = list.filter((student) => picked.has(student.Id)).length;
    all.checked = on > 0 && on === list.length;
    all.indeterminate = on > 0 && on < list.length;
    onchange();
  }

  function draw() {
    const found = visible();
    people.replaceChildren(...found.slice(0, 300).map((student) => {
      const box = h("input", { type: "checkbox", checked: picked.has(student.Id), onchange: () => {
        box.checked ? picked.add(student.Id) : picked.delete(student.Id);
        update();
      } });
      return h("li", {}, h("label", { class: "check" }, box, secret(student.Name), h("span", { class: "muted" }, student.Id)));
    }));
    if (found.length > 300) people.append(h("li", { class: "muted" }, t("{n} more. Search to find them.", { n: (found.length - 300).toLocaleString(locale) })));
    if (!found.length) people.append(h("li", { class: "muted" }, students.length ? t("No one found") : t("No students yet")));
    update();
  }

  all.addEventListener("change", () => {
    for (const student of visible()) all.checked ? picked.add(student.Id) : picked.delete(student.Id);
    draw();
  });
  filter.addEventListener("input", draw);
  // Enter here would submit the form around it
  filter.addEventListener("keydown", (event) => event.key === "Enter" && event.preventDefault());
  allStudents().then((found) => {
    students = found.sort((a, b) => a.Name.localeCompare(b.Name));
    draw();
  }, (e) => people.replaceChildren(problem(e.message)));

  return {
    picked,
    element: h("div", {}, h("h3", {}, t("Students")), chosen, h("div", { class: "search" }, icon("search"), filter), h("label", { class: "check all" }, all, t("Select all shown")), people),
  };
}
