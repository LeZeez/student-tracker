// Builds page elements. Text always goes in as text, never as HTML,
// so a note or a reply can't run code on the page.

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith("on")) el.addEventListener(name.slice(2), value);
    else if (name === "class") el.className = value;
    else if (name === "value") el.value = value;
    else if (name === "checked" || name === "disabled" || name === "indeterminate") el[name] = value;
    else el.setAttribute(name, value === true ? "" : value);
  }
  if (props?.dir === "auto") followText(el);
  el.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false));
  return el;
}

// A box you type in turns with what is written in it, and like the page while it's empty.
function followText(el) {
  const turn = () => (el.dir = el.value ? direction(el.value) : document.documentElement.dir);
  el.addEventListener("input", turn);
  queueMicrotask(turn); // after its first text is filled in
}

// Anything from the records or the chats. It's covered while privacy mode is on.
// A phone number or a date inside Arabic text is kept apart, or its parts would be shown in the wrong order.
export function secret(text) {
  const dir = direction(text);
  const parts = dir === "rtl" ? text.split(/(\+?\d[\d -]{5,}\d)/).map((part, i) => (i % 2 ? h("bdi", { dir: "ltr" }, part) : part)) : text;
  return h("span", { class: "secret", dir }, parts);
}

// Which way a text reads. It goes by most of the words and not the first one,
// so an Arabic sentence that starts with an English name still reads right to left.
export function direction(text) {
  const words = (letters) => text.match(letters)?.length ?? 0;
  const latin = words(/\p{Script=Latin}+/gu);
  return words(/[\u0590-\u08ff]+/g) > (document.documentElement.dir === "rtl" ? latin / 3 : latin) ? "rtl" : "ltr";
}

const PATHS = {
  panel: "M4 5h16v14H4zM9.5 5v14",
  home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z",
  students: "M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM3 20c0-3.5 2.5-6 6-6s6 2.5 6 6M16 4.5a3.5 3.5 0 010 6.3M18 14.7c1.9.8 3 2.7 3 5.3",
  notes: "M6 3h8l5 5v13H6zM14 3v5h5M9 13h7M9 17h5",
  settings: "M4 7h9M19 7h1M4 17h1M11 17h9M16 4.5v5M8 14.5v5",
  logout: "M14 4h6v16h-6M4 12h11M11 8l4 4-4 4",
  chat: "M4 5h16v11h-8l-5 4v-4H4z",
  history: "M4 5v4h4M4.5 9A8 8 0 1112 20M12 8v4.5l3 2",
  plus: "M12 5v14M5 12h14",
  close: "M6 6l12 12M18 6L6 18",
  edit: "M4 20l1-4L16 5l3 3L8 19zM14 7l3 3",
  trash: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10.5 11v5M13.5 11v5",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  save: "M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6",
  send: "M12 19V5M6 11l6-6 6 6",
  search: "M11 18a7 7 0 100-14 7 7 0 000 14zM16 16l4 4",
  back: "M19 12H5M11 6l-6 6 6 6",
  next: "M5 12h14M13 6l6 6-6 6",
  mail: "M4 6h16v12H4zM4 7.5l8 6 8-6",
  again: "M19.5 12a7.5 7.5 0 11-2.2-5.3L20 9M20 4v5h-5",
  moon: "M19.5 14A8 8 0 0110 4.5 8 8 0 1019.5 14z",
  sun: "M12 16a4 4 0 100-8 4 4 0 000 8zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4",
  globe: "M12 21a9 9 0 100-18 9 9 0 000 18zM3.5 12h17M12 3c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9c-2.5-2.6-3.7-5.6-3.7-9S9.5 5.6 12 3z",
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 100-6 3 3 0 000 6z",
  hidden: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 100-6 3 3 0 000 6zM4.5 4.5l15 15",
  check: "M5 12.5l4.5 4.5L19 7.5",
  warning: "M12 4l9 16H3zM12 10v4.5M12 17.2v.1",
};

// these point somewhere, so they turn around when the page reads right to left
const TURNS = ["back", "next", "logout", "panel", "chat"];

export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", TURNS.includes(name) ? "icon turns" : "icon");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", PATHS[name]);
  svg.append(path);
  return svg;
}
