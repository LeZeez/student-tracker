import { get } from "../api.js";
import { direction, h, secret } from "../dom.js";
import { locale, t } from "../lang.js";
import { button, empty, firstLine, iconButton, initials, loading, problem, when } from "../ui.js";
import { notesPanel } from "../notes-ui.js";
import { openStudentForm, openStudentNotes } from "../student-ui.js";

export function dashboard() {
  const number = () => h("dd", {}, "–");
  const [students, notes, week] = [number(), number(), number()];
  const recent = h("div", {}, loading(6));
  const global = notesPanel("global", t("Global notes are about everyone, like a holiday or an exam week."));

  async function load() {
    try {
      const [s, n] = await Promise.all([get("/students?limit=1"), get("/notes?sort=newest&limit=50")]);
      students.textContent = s.total.toLocaleString(locale);
      notes.textContent = n.total.toLocaleString(locale);
      week.textContent = n.this_week.toLocaleString(locale);
      const rows = n.notes.filter((note) => note.StudentId !== null).slice(0, 8);
      recent.replaceChildren(
        rows.length
          ? h("ul", { class: "recent" }, rows.map((note) => h("li", {},
              h("button", { type: "button", onclick: () => openStudentNotes(note.StudentId, note.StudentName) },
                initials(note.StudentName),
                h("span", { class: "who", dir: direction(note.StudentName) }, secret(note.StudentName)),
                h("span", { class: "what" }, h("strong", { dir: direction(note.Title) }, secret(note.Title)), h("span", { dir: direction(firstLine(note.Content)) }, secret(firstLine(note.Content)))),
                when(note.Timestamp)))))
          : s.total
            ? empty(t("No student notes yet"), t("Open a student to write the first one."), h("a", { class: "btn", href: "#/students" }, t("Go to students")))
            : empty(t("Start with your students"), t("Add them here, then keep notes about each one."), button(t("Add student"), () => openStudentForm(), { kind: "primary" })),
      );
    } catch (e) {
      recent.replaceChildren(problem(e.message, load));
    }
  }
  load();

  return {
    element: h("div", { class: "dashboard" },
      h("header", { class: "screen-head" }, h("h1", {}, t("Dashboard")), button(t("Add student"), () => openStudentForm(), { iconName: "plus" })),
      h("dl", { class: "metrics" },
        h("div", {}, students, h("dt", {}, t("students"))),
        h("div", {}, notes, h("dt", {}, t("notes"))),
        h("div", {}, week, h("dt", {}, t("added this week")))),
      h("section", { class: "panel", "aria-labelledby": "recent-title" },
        h("header", {}, h("h2", { id: "recent-title" }, t("Recent notes")), h("a", { href: "#/notes" }, t("All notes"))), recent),
      h("section", { class: "panel global", "aria-labelledby": "global-title" },
        h("header", {}, h("h2", { id: "global-title" }, t("Global notes")), iconButton(t("Add global note"), "plus", global.add)), global.element)),
    refresh: () => {
      load();
      if (!global.isBusy()) global.load();
    },
  };
}
