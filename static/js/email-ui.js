// The window where you write an email, to one student or to many.

import { get, post, recordsChanged } from "./api.js";
import { h, secret } from "./dom.js";
import { t } from "./lang.js";
import { studentPicker } from "./picker.js";
import { button, confirmDialog, confirmLeave, count, errorLine, field, openDialog, toast, unsaved } from "./ui.js";

const AT_ONCE = 20; // sent in small groups, so there is progress to show and you can stop

let opening = false;

export async function writeEmail(start) {
  if (opening) return;
  opening = true;
  try {
    await get("/email-config");
    openWriter(start);
  } catch (e) {
    if (e.status !== 404) return toast(e.message, true);
    if (await confirmDialog(t("Add your email account first"), t("Emails are sent from your own address. You can add it in settings."), t("Open settings"), { danger: false })) location.hash = "#/settings";
  } finally {
    opening = false;
  }
}

function openWriter({ ids = [], subject: oldSubject = "", body: oldBody = "" } = {}) {
  const subject = h("input", { class: "secret", maxlength: 200, autocomplete: "off", dir: "auto", value: oldSubject, oninput: update });
  const body = h("textarea", { class: "secret", rows: 12, maxlength: 20000, dir: "auto", oninput: update });
  body.value = oldBody;
  const first = subject.value + body.value;
  const sum = h("p", { role: "status", class: "sum" });
  const error = errorLine();
  const send = button(t("Send"), null, { kind: "primary", type: "submit", iconName: "mail" });
  const cancel = button(t("Cancel"), () => dialog.querySelector("header button").click());
  const say = (btn, text) => (btn.querySelector("span").textContent = text);
  const picker = studentPicker(ids, update);
  let isSending = false;
  let stop = false;
  let emailId = null; // once some of it is sent, the rest is added to the same email
  let left = null; // only who didn't get it, after a try that partly worked
  let sent = 0;

  function update() {
    if (isSending || left) return;
    sum.textContent = picker.picked.size ? t("To {who}", { who: count(picker.picked.size, "student") }) : t("Pick who gets it");
    send.disabled = !(picker.picked.size && subject.value.trim() && body.value.trim());
  }

  // Enter in the subject would send it by accident
  subject.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    body.focus();
  });

  const halves = h("div", { class: "halves" },
    h("div", {}, h("h3", {}, t("Email|message")), field(t("Subject"), subject), field(t("Message"), body, t("Each student gets their own email, and can't see who else got it."))),
    picker.element);

  const form = h("form", { class: "dialog-body bulk", onsubmit: async (event) => {
    event.preventDefault();
    if (isSending || send.disabled) return;
    const waiting = left ?? [...picker.picked];
    const all = waiting.length;
    const failed = [];
    let reason = "";
    isSending = true;
    stop = false;
    error.textContent = "";
    send.disabled = true;
    halves.inert = true;
    say(cancel, t("Stop"));
    while (waiting.length && !stop) {
      const group = waiting.slice(0, AT_ONCE);
      sum.textContent = t("Sending, {done} of {all} done", { done: all - waiting.length, all });
      try {
        const { data } = await post("/emails", { subject: subject.value.trim(), body: body.value, student_ids: group, add_to: emailId });
        emailId = data.id;
        sent += data.sent.length;
        failed.push(...data.failed);
        waiting.splice(0, group.length);
      } catch (e) {
        reason = e.message;
        if (!e.status || e.status === 500) reason += ` ${t("Some may have been sent, so check their inbox or your Sent folder before trying again.")}`;
        break;
      }
    }
    isSending = false;
    if (emailId) recordsChanged();
    left = [...failed.map((student) => student.Id), ...waiting];
    if (!left.length) {
      dialog.close();
      return toast(t("Email sent to {who}", { who: count(sent, "student") }));
    }
    error.replaceChildren(failed.length ? secret(failed.map((student) => `${student.Name}: ${student.Error}`).slice(0, 3).join("\n")) : reason);
    if (emailId) {
      // the text stays locked now, because some already got it
      sum.textContent = t("Sent to {n}, not sent to {left}", { n: sent, left: left.length });
      say(send, left.length === 1 ? t("Try the last one again") : t("Send to the {n} left", { n: left.length }));
      say(cancel, t("Close"));
      send.disabled = false;
    } else {
      left = null;
      halves.inert = false;
      say(cancel, t("Cancel"));
      update();
    }
  } }, halves, h("footer", {}, h("div", {}, sum, error), h("div", { class: "row" }, cancel, send)));

  const isDirty = () => isSending || (!emailId && subject.value + body.value !== first);
  unsaved.add(isDirty);
  const dialog = openDialog(t("Write an email"), form, {
    kind: "wide",
    onclose: () => { stop = true; unsaved.delete(isDirty); },
    canClose: async () => {
      if (isSending) {
        stop = true;
        sum.textContent = t("Stopping after this group");
        return false;
      }
      return !isDirty() || confirmLeave();
    },
  });
  update();
  (oldSubject ? body : subject).focus();
}
