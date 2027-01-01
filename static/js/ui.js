import { h, icon } from "./dom.js";
import { locale, t } from "./lang.js";

export { count } from "./lang.js";
export const firstName = (name) => name.trim().split(/\s+/)[0];
export const firstLine = (text) => (text ?? "").split("\n").find((line) => line.trim()) ?? "";

const DAY = 86_400_000;

export function when(timestamp) {
  const date = new Date(timestamp.replace(" ", "T") + "Z"); // saved in UTC
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(new Date()) - midnight(date)) / DAY);
  const text =
    days <= 0 ? t("Today")
    : days === 1 ? t("Yesterday")
    : days < 7 ? date.toLocaleDateString(locale, { weekday: "long" })
    : date.toLocaleDateString(locale, {
        day: "numeric",
        month: "short",
        year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
      });
  return h("time", { datetime: date.toISOString(), title: date.toLocaleString(locale) }, text);
}

export function initials(name) {
  const words = name.trim().split(/\s+/);
  const letters = [...words[0]][0] + (words.length > 1 ? `\u200c${[...words.at(-1)][0]}` : ""); // the mark between them keeps Arabic letters apart
  return h("span", { class: "initials", "aria-hidden": "true" }, letters.toUpperCase());
}

export function button(label, onclick, { kind = "", iconName, type = "button", ...props } = {}) {
  return h("button", { class: `btn ${kind}`, type, onclick, ...props }, iconName && icon(iconName), h("span", {}, label));
}

export function iconButton(label, iconName, onclick, { kind = "", ...props } = {}) {
  return h("button", { class: `icon-btn ${kind}`, type: "button", "aria-label": label, "data-tip": label, onclick, ...props }, icon(iconName));
}

// Turns a button off and shows it's working until the job ends.
export async function working(btn, job) {
  if (btn.disabled) return;
  btn.disabled = true;
  btn.setAttribute("aria-busy", "true");
  try {
    return await job();
  } finally {
    btn.disabled = false;
    btn.removeAttribute("aria-busy");
  }
}

let fields = 0;

export function field(label, input, hint) {
  input.id ||= `field-${++fields}`;
  const help = hint && h("p", { class: "hint", id: `${input.id}-hint` }, hint);
  if (help) input.setAttribute("aria-describedby", help.id);
  return h("div", { class: "field" }, h("label", { for: input.id }, label), input, help);
}

export const errorLine = () => h("p", { class: "error-line", role: "alert" });

export function problem(message, retry) {
  return h("div", { class: "state" }, icon("warning"), h("p", { role: "alert" }, message), retry && button(t("Try again"), retry));
}

export function empty(title, text, ...actions) {
  return h("div", { class: "state" }, h("h3", {}, title), h("p", {}, text), actions.length > 0 && h("div", { class: "row" }, actions));
}

export function loading(rows = 5) {
  return h("div", { class: "loading", role: "status", "aria-label": t("Loading") }, Array.from({ length: rows }, () => h("div", { class: "bone" })));
}

let toasts;

export function toast(message, bad = false) {
  toasts ??= h("div", { class: "toasts", role: "status" });
  // an open dialog covers the page, so the message has to go inside it
  ([...document.querySelectorAll("dialog[open]")].at(-1) ?? document.body).append(toasts);
  const el = h("div", { class: `toast ${bad ? "bad" : ""}` }, icon(bad ? "warning" : "check"), message);
  toasts.append(el);
  while (toasts.children.length > 2) toasts.firstChild.remove();
  setTimeout(() => el.remove(), bad ? 7000 : 3500);
}

export function openDialog(title, body, { kind = "", onclose, canClose } = {}) {
  const opener = document.activeElement;
  const heading = h("h2", { id: `dialog-${++fields}` }, title);
  const close = async () => {
    if (canClose && !(await canClose())) return;
    dialog.close();
  };
  const dialog = h("dialog", { class: kind, "aria-labelledby": heading.id },
    h("header", {}, heading, iconButton(t("Close"), "close", close)), body);
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  // pressing on the dark area around it closes it
  dialog.addEventListener("mousedown", (event) => event.target === dialog && close());
  dialog.addEventListener("close", () => {
    if (toasts && dialog.contains(toasts)) document.body.append(toasts);
    dialog.remove();
    opener?.isConnected && opener.focus();
    onclose?.();
  });
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

export function confirmDialog(title, text, yes, { danger = true, no = t("Cancel") } = {}) {
  return new Promise((resolve) => {
    let answer = false;
    const cancel = button(no, () => dialog.close());
    const dialog = openDialog(title,
      h("div", { class: "dialog-body" }, h("p", {}, text),
        h("div", { class: "row end" }, cancel,
          button(yes, () => { answer = true; dialog.close(); }, { kind: danger ? "danger" : "primary" }))),
      { kind: "small", onclose: () => resolve(answer) });
    cancel.focus();
  });
}

export const confirmLeave = () =>
  confirmDialog(t("Leave without saving?"), t("Your changes here haven't been saved."), t("Leave"), { no: t("Stay") });

// Forms that have unsaved changes. Asked before leaving a screen.
export const unsaved = new Set();
