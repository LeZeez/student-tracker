// Things about one student that several screens open.

import { get, post, put, del, recordsChanged } from "./api.js";
import { direction, h, secret } from "./dom.js";
import { locale, t } from "./lang.js";
import { button, confirmDialog, confirmLeave, count, errorLine, field, firstName, openDialog, toast, unsaved, working } from "./ui.js";
import { notesPanel } from "./notes-ui.js";

export function openStudentForm(student) {
  const name = h("input", { class: "secret", dir: "auto", required: true, maxlength: 100, value: student?.Name ?? "", autocomplete: "off", pattern: ".*\\S.*", title: t("Enter a name") });
  const email = h("input", { class: "secret", type: "email", required: true, value: student?.Email ?? "", autocomplete: "off" });
  const number = h("input", { class: "secret", type: "tel", maxlength: 20, value: student?.Number ?? "", autocomplete: "off" });
  const error = errorLine();
  const save = button(student ? t("Save") : t("Add student"), null, { kind: "primary", type: "submit" });
  const isDirty = () => name.value !== (student?.Name ?? "") || email.value !== (student?.Email ?? "") || number.value !== (student?.Number ?? "");
  let saved = false;
  const form = h("form", { class: "dialog-body", onsubmit: (event) => {
    event.preventDefault();
    working(save, async () => {
      const body = { name: name.value.trim(), email: email.value.trim(), number: number.value.trim() || null };
      try {
        await (student ? put(`/students/${student.Id}`, body) : post("/students/new", body));
        saved = true;
        dialog.close();
        toast(student ? t("Student saved") : t("{what} added", { what: secret(body.name) }));
        recordsChanged();
      } catch (e) {
        error.textContent = e.message;
      }
    });
  } }, field(t("Name"), name), field(t("Email"), email), field(t("Number"), number, t("Optional")), error, h("div", { class: "row end" }, save));
  const dialog = openDialog(student ? t("Edit {name}", { name: secret(student.Name) }) : t("Add student"), form, {
    kind: "small",
    canClose: async () => saved || !isDirty() || confirmLeave(),
  });
  name.focus();
}

export async function deleteStudent(student) {
  let notes;
  try {
    notes = (await get(`/notes/list/${student.Id}`)).data.length;
  } catch (e) {
    return toast(e.message, true);
  }
  if (!(await confirmDialog(t(notes ? "Delete {name} and their {notes}?" : "Delete {name}?", { name: secret(student.Name), notes: count(notes, "note") }), t("This can't be undone."), t("Delete")))) return;
  try {
    await del(`/students/${student.Id}`);
    toast(t("{what} deleted", { what: secret(student.Name) }));
    recordsChanged();
  } catch (e) {
    toast(e.message, true);
  }
}

// What to ask before deleting several students. Says who they are and how many notes go with them.
export async function confirmDeleteStudents(students) {
  const ids = new Set(students.map((student) => student.Id));
  let notes = 0;
  for (let offset = 0, total = 1; offset < total; offset += 1000) {
    const page = await get(`/notes?limit=1000&offset=${offset}`);
    notes += page.notes.filter((note) => ids.has(note.StudentId)).length;
    total = page.total;
  }
  const names = students.slice(0, 10).flatMap((student, i) => [i ? t(", ") : "", secret(student.Name)]);
  const more = students.length > 10 && t(" and {n} more", { n: (students.length - 10).toLocaleString(locale) });
  return confirmDialog(t(notes ? "Delete {name} and their {notes}?" : "Delete {name}?", { name: count(students.length, "student"), notes: count(notes, "note") }),
    [names, more, ". ", t("This can't be undone.")], t("Delete"));
}

export function openStudentNotes(id, name) {
  const panel = notesPanel(id, t("Add the first note about {name}.", { name: secret(firstName(name)) }));
  const others = new Set(unsaved); // forms open behind this one
  const mine = () => [...unsaved].filter((check) => !others.has(check));
  const isDirty = () => mine().some((check) => check());
  const refresh = () => panel.isBusy() || panel.load();
  window.addEventListener("records-changed", refresh);
  openDialog(t("{name}’s notes", { name: secret(firstName(name)) }), h("div", { class: "dialog-body" },
    h("div", { class: "sheet-top" }, h("p", { class: "muted", dir: direction(name) }, secret(name)), button(t("Add note"), panel.add, { kind: "primary", iconName: "plus" })),
    panel.element), {
    kind: "sheet",
    canClose: async () => !isDirty() || confirmLeave(),
    onclose: () => {
      mine().forEach((check) => unsaved.delete(check));
      window.removeEventListener("records-changed", refresh);
    },
  });
}
