// Shows exactly what the assistant wants to do, before it can do it.

import { direction, h, secret } from "./dom.js";
import { t } from "./lang.js";
import { button, count } from "./ui.js";

const SHORT = 5;

// Everyone who gets an email, or already got it. A long list starts short, but always says how many more there are.
export function people(recipients) {
  const row = (person) => h("li", {}, h("span", { dir: direction(person.Name) }, secret(person.Name)), h("span", { class: "muted", dir: "ltr" }, secret(person.Email)),
    person.Error && h("span", { class: "bad" }, t("Not sent: {reason}", { reason: secret(person.Error) })));
  const list = h("ul", { class: "recipients", "aria-label": t("Who gets it") }, recipients.slice(0, SHORT).map(row));
  if (recipients.length <= SHORT) return list;
  const more = button(t("Show all {n}", { n: recipients.length }), () => {
    list.append(...recipients.slice(SHORT).map(row));
    more.remove();
  }, { kind: "quiet" });
  return h("div", {}, list, more);
}

const line = (label, value) => value && h("div", {}, h("dt", {}, label), h("dd", { dir: direction(value) }, secret(value)));
const details = (...lines) => h("dl", { class: "details" }, lines);

const sideOf = (text) => text && direction(text);
const value = (text) => (text ? secret(text) : t("Nothing"));

function change(label, before, after) {
  return h("div", {}, h("dt", {}, label), (before || null) === (after || null)
    ? h("dd", { class: "muted", dir: sideOf(after) }, value(after))
    : h("dd", {}, h("del", { dir: sideOf(before) }, value(before)), h("ins", { dir: sideOf(after) }, value(after))));
}

const FINAL = h("p", { class: "muted" }, t("This can't be undone."));
const missing = (what) => ({ title: t(`This ${what} doesn't exist`), body: h("p", { class: "muted" }, t("Approving won't change anything.")), yes: t("Approve") });

function describe({ tool, args, student, note, recipients }) {
  const about = (change, name) => (name ? t(`${change} a note about {name}?`, { name: secret(name) }) : t(`${change} a note for everyone?`));
  switch (tool) {
    case "add_student":
      return { title: t("Add {name}?", { name: secret(args.name) }), body: details(line(t("Email"), args.email), line(t("Number"), args.number)), yes: t("Add") };
    case "update_student":
      if (!student) return missing("student");
      return { title: t("Change {name}?", { name: secret(student.Name) }), yes: t("Change"), body: details(
        change(t("Name"), student.Name, args.student.name), change(t("Email"), student.Email, args.student.email), change(t("Number"), student.Number, args.student.number)) };
    case "delete_student":
      if (!student) return missing("student");
      return { title: t(student.NoteCount ? "Delete {name} and their {notes}?" : "Delete {name}?", { name: secret(student.Name), notes: count(student.NoteCount, "note") }), body: FINAL.cloneNode(true), yes: t("Delete"), danger: true };
    case "add_note":
      if (args.student_id !== "global" && !student) return missing("student");
      return { title: about("Add", student?.Name), body: details(line(t("Title"), args.note.title), line(t("Content"), args.note.content)), yes: t("Add") };
    case "update_note":
      if (!note) return missing("note");
      return { title: about("Change", note.StudentName), body: details(change(t("Title"), note.Title, args.note.title), change(t("Content"), note.Content, args.note.content)), yes: t("Change") };
    case "delete_note":
      if (!note) return missing("note");
      return { title: about("Delete", note.StudentName), body: h("div", {}, details(line(t("Title"), note.Title), line(t("Content"), note.Content)), FINAL.cloneNode(true)), yes: t("Delete"), danger: true };
    case "send_email":
      return { title: t("Email {name}?", { name: recipients.length === 1 ? secret(recipients[0].Name) : count(recipients.length, "student") }), yes: t("Send"), body: h("div", {},
        details(line(t("Subject"), args.subject), line(t("Message"), args.body)),
        people(recipients),
        FINAL.cloneNode(true)) };
    default:
      return { title: t("Allow {tool}?", { tool }), body: h("pre", { dir: "ltr" }, secret(JSON.stringify(args, null, 2))), yes: t("Approve") };
  }
}

const KINDS = {
  add_student: ["add", "student"],
  update_student: ["change", "student"],
  delete_student: ["delete", "student"],
  add_note: ["add", "note"],
  update_note: ["change", "note"],
  delete_note: ["delete", "note"],
  send_email: ["email", "student"],
};

// All the changes in one line, like "Delete 5 students, add 1 note"
function summary(approvals) {
  const sums = new Map();
  for (const { tool, recipients } of approvals) sums.set(tool, (sums.get(tool) ?? 0) + (recipients?.length ?? 1));
  const text = [...sums].map(([tool, n]) => {
    const [verb, what] = KINDS[tool] ?? ["allow", "other change"];
    return t(`${verb} {what}`, { what: count(n, what) });
  }).join(t(", "));
  return text[0].toUpperCase() + text.slice(1);
}

// answer gets { id: true or false } once every card has an answer
export function approvalCards(approvals, answer) {
  const only = approvals.length === 1;
  const answers = {};
  const footer = h("footer", {});

  // one answer for every card that doesn't have one yet
  const answerRest = (value) => {
    for (const { id } of approvals) answers[id] ??= value;
    answer(answers);
  };

  function drawFooter() {
    const left = approvals.filter(({ id }) => !(id in answers));
    const yes = Object.values(answers).filter(Boolean).length;
    if (!left.length) {
      return footer.replaceChildren(h("p", { role: "status" }, t("{yes} approved, {no} declined", { yes, no: approvals.length - yes })),
        h("div", { class: "row" }, button(t("Send answers"), () => answer(answers), { kind: "primary" })));
    }
    const which = left.length === approvals.length ? "all" : left.length === 1 ? "last one" : "other {n}";
    const label = (verb) => t(`${verb} ${which}`, { n: left.length });
    const deletes = left.some(({ tool }) => tool.startsWith("delete_"));
    const emails = left.some(({ tool }) => tool === "send_email");
    const final = [deletes && t("deleting"), emails && t("emailing")].filter(Boolean).join(t(" and "));
    footer.replaceChildren(
      h("div", { role: "status" }, h("strong", {}, summary(left)), final && h("p", { class: "muted" }, t("{what} can't be undone.", { what: final[0].toUpperCase() + final.slice(1) }))),
      h("div", { class: "row" },
        button(label("Approve"), () => answerRest(true), { kind: deletes ? "danger" : "primary" }),
        button(label("Decline"), () => answerRest(false))));
  }

  const cards = approvals.map((approval) => {
    const { title, body, yes, danger } = describe(approval);
    const pick = (value) => {
      if (only) return answer({ [approval.id]: value });
      answers[approval.id] = value;
      approve.setAttribute("aria-pressed", value);
      deny.setAttribute("aria-pressed", !value);
      drawFooter();
    };
    const approve = button(yes, () => pick(true), { kind: only ? (danger ? "danger" : "primary") : "choice", "aria-pressed": only ? null : "false" });
    const deny = button(t("Don't"), () => pick(false), { kind: only ? "" : "choice", "aria-pressed": only ? null : "false" });
    const heading = h("h3", {}, title);
    return h("section", { class: "approval", "aria-label": heading.textContent, tabindex: "-1" }, heading, body, h("div", { class: "row" }, approve, deny));
  });
  if (!only) drawFooter();
  return h("div", { class: "approvals" }, cards, !only && footer);
}
