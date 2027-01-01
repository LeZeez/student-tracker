// Changes to many records at once, for the students and notes screens and the chat history.

import { del, forEach, post, recordsChanged } from "./api.js";
import { h } from "./dom.js";
import { t } from "./lang.js";
import { studentPicker } from "./picker.js";
import { button, confirmLeave, count, errorLine, field, openDialog, toast, unsaved } from "./ui.js";

// Deletes everything in selected (id -> record) and shows the progress in the selection bar.
// What fails stays selected, so Delete tries only those again.
export async function deleteSelected({ selected, word, path, bar, sync }) {
  const list = [...selected.values()];
  const others = [...bar.parentElement.children].filter((el) => el !== bar);
  const status = bar.querySelector("strong");
  others.forEach((el) => (el.inert = true));
  bar.setAttribute("aria-busy", "true");
  bar.querySelectorAll("button").forEach((btn) => (btn.disabled = true));
  const { failed } = await forEach(list, async (record) => {
    try {
      await del(`${path}/${record.Id}`);
    } catch (e) {
      if (e.status !== 404) throw e; // already gone is fine
    }
    selected.delete(record.Id);
  }, { onProgress: (done) => (status.textContent = t("Deleting {done} of {all}", { done, all: list.length })) });
  others.forEach((el) => (el.inert = false));
  bar.removeAttribute("aria-busy");
  sync();
  failed.length ? toast(t("{what} couldn't be deleted: {reason}", { what: count(failed.length, word), reason: failed[0].error.message }), true) : toast(t("{what} deleted", { what: count(list.length, word) }));
  recordsChanged();
}

export function openBulkAdd(preselected) {
  const drafts = [];
  let isSaving = false;
  let stop = false;
  let retry = null; // only what failed, after a try that partly worked
  const list = h("div", { class: "drafts" });
  const sum = h("p", { role: "status", class: "sum" });
  const error = errorLine();
  const save = button(t("Add notes"), null, { kind: "primary", type: "submit" });
  const cancel = button(t("Cancel"), () => dialog.querySelector("header button").click());

  const picker = studentPicker(preselected, update);
  const { picked } = picker;

  const ready = () => drafts.filter((draft) => draft.title.value.trim());
  const isDirty = () => drafts.some((draft) => draft.title.value || draft.content.value);
  function update() {
    if (isSaving || retry) return;
    const jobs = ready().length * picked.size;
    sum.textContent = jobs
      ? t("{notes} to {students} = {total}", { notes: count(ready().length, "note"), students: count(picked.size, "student"), total: count(jobs, "new note") })
      : t("{what} picked", { what: count(picked.size, "student") });
    save.disabled = !jobs;
  }

  function addDraft() {
    const title = h("input", { class: "secret", dir: "auto", maxlength: 200, autocomplete: "off", oninput: update });
    const content = h("textarea", { class: "secret", dir: "auto", rows: 3, maxlength: 20000 });
    const draft = { title, content };
    draft.element = h("fieldset", { class: "draft" }, h("legend", { class: "hidden" }, t("Note")), field(t("Title"), title), field(t("Content"), content, t("Optional")),
      button(t("Remove this note"), () => {
        drafts.splice(drafts.indexOf(draft), 1);
        draft.element.remove();
        if (!drafts.length) addDraft();
        update();
      }, { kind: "quiet" }));
    drafts.push(draft);
    list.append(draft.element);
    title.focus();
    update();
  }

  const form = h("form", { class: "dialog-body bulk", onsubmit: async (event) => {
    event.preventDefault();
    const jobs = retry ?? ready().flatMap((draft) => [...picked].map((id) => ({ id, note: { title: draft.title.value.trim(), content: draft.content.value.trim() || null } })));
    if (!jobs.length || isSaving) return;
    isSaving = true;
    stop = false;
    error.textContent = "";
    save.disabled = true;
    halves.inert = true;
    cancel.querySelector("span").textContent = t("Stop");
    const { failed, skipped } = await forEach(jobs, (job) => post(`/notes/new/${job.id}`, job.note), {
      onProgress: (done) => (sum.textContent = t("Adding {done} of {all}", { done, all: jobs.length })),
      stopped: () => stop,
    });
    isSaving = false;
    const left = [...failed.map(({ item }) => item), ...skipped];
    if (jobs.length > left.length) recordsChanged();
    if (!left.length) {
      drafts.length = 0;
      dialog.close();
      return toast(t("{what} added", { what: count(jobs.length, "note") }));
    }
    // what was typed stays locked now, because some of it is already saved
    retry = left;
    cancel.querySelector("span").textContent = t("Close");
    save.querySelector("span").textContent = left.length === 1 ? t("Add the one left") : t("Add the {n} left", { n: left.length });
    save.disabled = false;
    sum.textContent = t("{what} added, {n} not added", { what: count(jobs.length - left.length, "note"), n: left.length });
    if (failed.length) error.textContent = failed[0].error.message;
  } });
  const halves = h("div", { class: "halves" },
    h("div", {}, h("h3", {}, t("Notes")), list, button(t("Another note"), addDraft, { iconName: "plus" })),
    picker.element);
  form.append(halves, h("footer", {}, h("div", {}, sum, error), h("div", { class: "row" }, cancel, save)));

  const guard = () => isDirty();
  unsaved.add(guard);
  const dialog = openDialog(t("Add notes to students"), form, {
    kind: "wide",
    onclose: () => unsaved.delete(guard),
    canClose: async () => {
      if (isSaving) return (stop = true), false;
      return Boolean(retry) || !isDirty() || confirmLeave();
    },
  });
  addDraft();
}
