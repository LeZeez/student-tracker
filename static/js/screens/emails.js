import { get } from "../api.js";
import { people } from "../approvals.js";
import { direction, h, icon, secret } from "../dom.js";
import { writeEmail } from "../email-ui.js";
import { locale, t } from "../lang.js";
import { button, count, empty, firstLine, iconButton, initials, loading, problem, toast, when } from "../ui.js";

const PAGE = 200;

export function emails() {
  let loaded = [];
  let total = 0;
  let latest = 0;
  let byStudent = localStorage.getItem("emails-view") === "student";
  const open = new Set(); // the ones opened to read, kept when the list is drawn again
  const search = h("input", { type: "search", dir: "auto", placeholder: t("Search emails or students"), "aria-label": t("Search emails or students"), autocomplete: "off" });
  const body = h("div", {}, loading(6));
  const shown = h("p", { class: "muted", role: "status" });

  const view = (label, value) => h("label", {}, h("input", { type: "radio", name: "emails-view", checked: byStudent === value, onchange: () => {
    byStudent = value;
    localStorage.setItem("emails-view", value ? "student" : "time");
    draw();
  } }), h("span", {}, label));

  function names(recipients) {
    const list = recipients.slice(0, 3).flatMap((person, i) => [i ? t(", ") : "", secret(person.Name)]);
    return [t("To "), list, recipients.length > 3 && t(" and {n} more", { n: (recipients.length - 3).toLocaleString(locale) })];
  }

  // recipients is everyone in the time view, and only that student in the student view
  function item(email, recipients, key) {
    const failed = recipients.filter((person) => person.Error).length;
    const full = h("div", { class: "email-full", hidden: !open.has(key) },
      h("p", { class: "full", dir: direction(email.Body) }, secret(email.Body)), people(recipients));
    const toggle = h("button", { type: "button", class: "email-open", "aria-expanded": String(open.has(key)), onclick: () => {
      open.has(key) ? open.delete(key) : open.add(key);
      full.hidden = !open.has(key);
      toggle.setAttribute("aria-expanded", open.has(key));
    } },
      h("strong", { dir: direction(email.Subject) }, secret(email.Subject)),
      h("span", { class: "brief", dir: direction(firstLine(email.Body)) }, secret(firstLine(email.Body))),
      h("span", { class: "meta" }, h("span", {}, byStudent ? null : names(recipients), email.ByAssistant ? [byStudent ? "" : " · ", t("Sent by the assistant")] : null),
        failed > 0 && h("span", { class: "bad" }, recipients.length === 1 ? t("Not sent") : t("Not sent to {who}", { who: failed }))));
    return h("li", {}, toggle, when(email.Timestamp),
      button(t("Send again"), () => writeEmail({
        ids: recipients.map((person) => person.StudentId).filter((id) => id !== null), // without deleted students
        subject: email.Subject,
        body: email.Body,
      }), { iconName: "again", "aria-label": t("Send “{name}” again", { name: email.Subject }) }),
      full);
  }

  function groups() {
    const text = search.value.trim().toLowerCase();
    const has = (value) => value.toLowerCase().includes(text);
    const students = new Map();
    for (const email of loaded) {
      // a search for one student shouldn't show everyone else who got the same email
      const inText = has(email.Subject) || has(email.Body);
      for (const person of email.Recipients) {
        if (!inText && !has(person.Name) && !has(person.Email)) continue;
        const key = person.StudentId ?? `${person.Name} ${person.Email}`;
        if (!students.has(key)) students.set(key, { person, emails: [] });
        students.get(key).emails.push([email, person]);
      }
    }
    return [...students].sort(([, a], [, b]) => a.person.Name.localeCompare(b.person.Name)).map(([key, { person, emails }]) =>
      h("section", { class: "panel group", "aria-label": person.Name },
        h("header", {}, initials(person.Name), h("h2", { dir: direction(person.Name) }, secret(person.Name)), h("span", { class: "muted" }, count(emails.length, "email")),
          person.StudentId !== null && iconButton(t("Email {name}", { name: person.Name }), "mail", () => writeEmail({ ids: [person.StudentId] }), { "data-tip": t("Email|write") })),
        h("ul", { class: "emails" }, emails.map(([email, one]) => item(email, [one], `${email.Id}/${key}`)))));
  }

  function draw() {
    shown.textContent = total > loaded.length ? t("Newest {n} of {all}", { n: loaded.length.toLocaleString(locale), all: count(total, "email") }) : count(total, "email");
    shown.hidden = !loaded.length;
    const text = search.value.trim();
    body.replaceChildren(...(loaded.length
      ? [
          ...(byStudent ? groups() : [h("section", { class: "panel" }, h("ul", { class: "emails" }, loaded.map((email) => item(email, email.Recipients, String(email.Id)))))]),
          ...(loaded.length < total ? [h("div", { class: "more" }, button(t("Load more"), () => load(true)))] : []),
        ]
      : [h("section", { class: "panel" }, text
          ? empty(t("Nothing found"), t("No email or student matches “{text}”.", { text: secret(text) }), button(t("Clear search"), () => { search.value = ""; load(); search.focus(); }))
          : empty(t("No emails yet"), t("What you and the assistant send is kept here."), button(t("Write email"), () => writeEmail(), { kind: "primary" })))]));
  }

  async function load(more = false) {
    const request = ++latest;
    // after a change, fetch as many as were already open
    const limit = more ? PAGE : Math.min(1000, Math.max(PAGE, loaded.length));
    try {
      const data = await get(`/emails?${new URLSearchParams({ search: search.value.trim(), limit, offset: more ? loaded.length : 0 })}`);
      if (request !== latest) return;
      loaded = more ? [...loaded, ...data.emails.filter((email) => !loaded.some((old) => old.Id === email.Id))] : data.emails;
      total = data.total;
      draw();
    } catch (e) {
      if (request === latest) more ? toast(e.message, true) : body.replaceChildren(problem(e.message, () => load()));
    }
  }

  let timer;
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => { loaded = []; load(); }, 200);
  });
  load();

  return {
    element: h("div", {},
      h("header", { class: "screen-head" }, h("h1", {}, t("Email")), button(t("Write email"), () => writeEmail(), { kind: "primary", iconName: "plus" })),
      h("div", { class: "toolbar" },
        h("div", { class: "search" }, icon("search"), search),
        h("fieldset", { class: "switch" }, h("legend", { class: "hidden" }, t("View")), view(t("By time"), false), view(t("By student"), true))),
      h("div", { class: "list-top" }, shown), body),
    refresh: () => load(),
  };
}
