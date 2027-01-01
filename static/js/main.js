import { api, get, post, put } from "./api.js";
import { assistant } from "./assistant.js";
import { h, icon } from "./dom.js";
import { t } from "./lang.js";
import { languagePicker, modeButton } from "./modes.js";
import { button, confirmLeave, errorLine, field, problem, toast, unsaved, working } from "./ui.js";
import { dashboard } from "./screens/dashboard.js";
import { emails } from "./screens/emails.js";
import { notes } from "./screens/notes.js";
import { settings } from "./screens/settings.js";
import { students } from "./screens/students.js";

const SCREENS = {
  dashboard: [t("Dashboard"), "home", dashboard],
  students: [t("Students"), "students", students],
  notes: [t("Notes"), "notes", notes],
  emails: [t("Email"), "mail", emails],
  settings: [t("Settings"), "settings", settings],
};

let screen = null; // what's open now: { element, refresh }
let route = "";
const main = h("main", { id: "screen", tabindex: "-1" });
const privacy = modeButton("private", "btn privacy"); // on top of every screen
const isDirty = () => [...unsaved].some((check) => check());

async function show() {
  const next = location.hash.replace(/^#\/?/, "") || "dashboard";
  if (!main.isConnected || next === route) return;
  if (!SCREENS[next]) return location.replace("#/dashboard");
  if (route && isDirty()) {
    const wanted = location.hash;
    history.replaceState(null, "", `#/${route}`);
    if (!(await confirmLeave())) return;
    unsaved.clear();
    history.replaceState(null, "", wanted);
  }
  unsaved.clear();
  document.querySelectorAll("main ~ dialog, body > dialog").forEach((dialog) => dialog.close());
  const first = !route;
  route = next;
  const [title, , build] = SCREENS[next];
  document.title = `${title} · Student Tracker`;
  document.querySelectorAll(".rail a").forEach((link) => (link.hash === `#/${next}` ? link.setAttribute("aria-current", "page") : link.removeAttribute("aria-current")));
  document.body.classList.remove("has-selection");
  screen = build();
  main.replaceChildren(privacy, screen.element);
  main.scrollTo(0, 0);
  window.scrollTo(0, 0);
  if (!first) main.focus({ preventScroll: true });
}

function rail() {
  const wide = localStorage.getItem("rail") === "wide";
  const nav = h("nav", { class: `rail ${wide ? "wide" : ""}`, "aria-label": t("Main") });
  const toggle = h("button", { type: "button", class: "rail-toggle", "aria-expanded": String(wide), onclick: () => {
    const on = nav.classList.toggle("wide");
    localStorage.setItem("rail", on ? "wide" : "narrow");
    toggle.setAttribute("aria-expanded", on);
    name();
  } }, icon("panel"), h("span", {}, "Student Tracker"));
  const name = () => {
    const text = nav.classList.contains("wide") ? t("Hide names") : t("Show names");
    toggle.setAttribute("aria-label", text);
    toggle.setAttribute("data-tip", text);
  };
  name();
  nav.append(toggle,
    ...Object.entries(SCREENS).map(([path, [title, iconName]]) => h("a", { href: `#/${path}`, "aria-label": title, "data-tip": title }, icon(iconName), h("span", {}, title))),
    languagePicker(), modeButton("dark"),
    h("button", { type: "button", class: "rail-logout", "aria-label": t("Log out"), "data-tip": t("Log out"), onclick: async () => {
      if (isDirty() && !(await confirmLeave())) return;
      try {
        await api("DELETE", "/login");
        openLogin(true);
      } catch (e) {
        toast(e.message, true);
      }
    } }, icon("logout"), h("span", {}, t("Log out"))));
  return nav;
}

function openApp() {
  route = "";
  const { panel, opener } = assistant();
  document.body.className = "app";
  document.body.replaceChildren(h("a", { class: "skip", href: "#screen", onclick: (event) => { event.preventDefault(); main.focus(); } }, t("Skip to content")), rail(), main, opener, panel);
  show();
}

function openLogin(hasPassword) {
  unsaved.clear();
  document.title = "Student Tracker";
  const password = h("input", { type: "password", required: true, maxlength: 200, minlength: hasPassword ? null : 8, autocomplete: hasPassword ? "current-password" : "new-password" });
  const again = h("input", { type: "password", required: true, autocomplete: "new-password" });
  const error = errorLine();
  const go = button(hasPassword ? t("Log in") : t("Create password"), null, { kind: "primary", type: "submit" });
  document.body.className = "login";
  document.body.replaceChildren(h("main", {},
    h("h1", {}, "Student Tracker"),
    h("p", { class: "muted" }, hasPassword ? t("Enter your password to open your records.") : t("Create a password. It protects your students' records and everything the assistant can do.")),
    h("form", { onsubmit: (event) => {
      event.preventDefault();
      if (!hasPassword && password.value !== again.value) return (error.textContent = t("The two passwords are different."));
      working(go, async () => {
        error.textContent = "";
        try {
          await (hasPassword ? post : put)("/login", { password: password.value });
          openApp();
        } catch (e) {
          error.textContent = e.message;
          password.select();
        }
      });
    } },
      h("input", { type: "text", autocomplete: "username", value: "teacher", class: "hidden", tabindex: "-1", "aria-hidden": "true", readonly: true }),
      field(t("Password"), password, hasPassword ? null : t("At least 8 characters.")),
      !hasPassword && field(t("Password again"), again), error, go),
    hasPassword && h("details", {}, h("summary", {}, t("Forgot your password?")), h("p", {}, t("On this computer, stop the app and run this in its folder. Your records are kept.")), h("code", { dir: "ltr" }, "python app.py --reset-password"))), languagePicker("btn"));
  password.focus();
}

async function start() {
  try {
    const { data } = await get("/login");
    data.logged_in ? openApp() : openLogin(data.has_password);
  } catch (e) {
    document.body.className = "login";
    document.body.replaceChildren(h("main", {}, problem(e.message, start)));
  }
}

window.addEventListener("hashchange", show);
window.addEventListener("records-changed", () => screen?.refresh?.());
window.addEventListener("beforeunload", (event) => isDirty() && event.preventDefault());
window.addEventListener("logged-out", () => {
  if (document.body.classList.contains("login")) return;
  document.querySelectorAll("dialog").forEach((dialog) => dialog.remove());
  openLogin(true);
});
start();
