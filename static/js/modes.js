// The language picker, and dark mode and privacy mode. Each mode is a class on <html>, and the styles do the rest.
// The icons show what is on now, not what pressing them does.

import { h, icon } from "./dom.js";
import { LANGUAGES, language, t } from "./lang.js";
import { confirmLeave, unsaved } from "./ui.js";

const MODES = {
  dark: { name: t("Dark mode"), on: "moon", off: "sun" },
  private: { name: t("Privacy mode"), on: "hidden", off: "eye" },
};

export const isOn = (mode) => document.documentElement.classList.contains(mode);

function draw(btn) {
  const { mode } = btn.dataset;
  const { name, on, off } = MODES[mode];
  btn.setAttribute("aria-label", name);
  btn.setAttribute("aria-pressed", isOn(mode)); // says on or off to screen readers
  btn.setAttribute("data-tip", name);
  btn.replaceChildren(icon(isOn(mode) ? on : off), h("span", {}, name));
}

export function modeButton(mode, kind = "") {
  const btn = h("button", { type: "button", class: kind, "data-mode": mode, onclick: () => {
    const on = document.documentElement.classList.toggle(mode);
    localStorage.setItem(mode, on ? "on" : "off");
    document.querySelectorAll(`[data-mode="${mode}"]`).forEach(draw); // dark mode is also in settings
  } });
  draw(btn);
  return btn;
}

// A normal list to pick from, invisible on top of the button. The page is drawn again in the new language.
export function languagePicker(kind = "") {
  const select = h("select", { "aria-label": t("Language"), onchange: async () => {
    if ([...unsaved].some((check) => check()) && !(await confirmLeave())) return (select.value = language);
    unsaved.clear();
    localStorage.setItem("lang", select.value);
    location.reload();
  } }, Object.entries(LANGUAGES).map(([code, name]) => h("option", { value: code, lang: code }, name)));
  select.value = language;
  return h("label", { class: `language ${kind}`, "data-tip": t("Language") }, icon("globe"), h("span", {}, LANGUAGES[language]), select);
}
