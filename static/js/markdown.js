// Shows the formatting the assistant uses: headings, lists, tables, code, bold, italics and links.
// It builds elements itself and never uses HTML from the text. Pictures are shown as links,
// because loading one from a reply could send information to another site.

import { direction, h, secret } from "./dom.js";
import { t } from "./lang.js";

const INLINE =
  /(`+)([^`]|[^`].*?[^`])\1(?!`)|\*\*(.+?)\*\*|__(.+?)__|(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])|(?<!\w)_(?!\s)(.+?)(?<!\s)_(?!\w)|~~(.+?)~~|!?\[([^\]]*)\]\(([^()\s]+(?:\([^()\s]*\))?)(?:\s+"[^"]*")?\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/s;

function link(text, url) {
  return /^(https?:|mailto:)/i.test(url)
    ? h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, secret(text))
    : text;
}

function inline(text) {
  const out = [];
  while (text) {
    const m = INLINE.exec(text);
    if (!m) break;
    out.push(text.slice(0, m.index));
    if (m[1]) out.push(h("code", {}, secret(m[2].trim())));
    else if (m[3] ?? m[4]) out.push(h("strong", {}, inline(m[3] ?? m[4])));
    else if (m[5] ?? m[6]) out.push(h("em", {}, inline(m[5] ?? m[6])));
    else if (m[7]) out.push(h("s", {}, inline(m[7])));
    else if (m[9]) out.push(link(m[8] || m[9], m[9]));
    else out.push(link(m[10], m[10]));
    text = text.slice(m.index + m[0].length);
  }
  return [...out, text].flat().filter((part) => part !== "").map((part) => (typeof part === "string" ? secret(part) : part));
}

// One paragraph, item or cell. Its words are in their own order, and it starts on the side the whole reply starts.
const block = (text) => h("bdi", { dir: direction(text) }, inline(text));

const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const cells = (line) => line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
const isDivider = (line) => /-/.test(line ?? "") && /^\s*\|?(\s*:?-+:?\s*\|)*\s*:?-+:?\s*\|?\s*$/.test(line) && line.includes("|");

function list(lines) {
  const [, indent, mark] = ITEM.exec(lines[0]);
  const items = [];
  for (const line of lines) {
    const m = ITEM.exec(line);
    if (m && m[1].length <= indent.length + 1) items.push([m[3]]);
    else items.at(-1).push(line);
  }
  const start = parseInt(mark);
  return h(isNaN(start) ? "ul" : "ol", { start: start > 1 ? start : null }, items.map(([first, ...rest]) => {
    const at = rest.findIndex((line) => ITEM.test(line));
    const text = [first, ...(at < 0 ? rest : rest.slice(0, at))].map((line) => line.trim()).join("\n");
    return h("li", {}, block(text), at >= 0 && list(rest.slice(at)));
  }));
}

export function markdown(text) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0;
  const take = (test) => {
    const start = i;
    while (i < lines.length && test(lines[i])) i++;
    return lines.slice(start, i);
  };
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (!line.trim()) i++;
    else if ((m = /^\s*(```+|~~~+)/.exec(line))) {
      i++;
      const code = take((l) => !l.trim().startsWith(m[1]));
      i++;
      out.push(h("pre", { dir: "ltr" }, h("code", {}, secret(code.join("\n")))));
    } else if ((m = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/.exec(line))) {
      i++;
      out.push(h(m[1].length < 3 ? "h3" : "h4", {}, block(m[2])));
    } else if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      i++;
      out.push(h("hr"));
    } else if (line.includes("|") && isDivider(lines[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows = take((l) => l.includes("|") && l.trim()).map(cells);
      out.push(h("div", { class: "table-scroll", tabindex: "0", role: "group", "aria-label": t("Table") }, h("table", {},
        h("thead", {}, h("tr", {}, head.map((cell) => h("th", {}, block(cell))))),
        h("tbody", {}, rows.map((row) => h("tr", {}, head.map((_, n) => h("td", {}, block(row[n] ?? "")))))))));
    } else if (/^\s*>/.test(line)) {
      out.push(h("blockquote", {}, markdown(take((l) => /^\s*>/.test(l)).map((l) => l.replace(/^\s*> ?/, "")).join("\n"))));
    } else if (ITEM.test(line)) {
      out.push(list(take((l) => ITEM.test(l) || /^\s{2,}\S/.test(l))));
    } else {
      const start = i++;
      while (i < lines.length && lines[i].trim() && !ITEM.test(lines[i]) && !/^\s*(#{1,6}\s|>|```|~~~)/.test(lines[i]) && !isDivider(lines[i + 1])) i++;
      out.push(h("p", {}, block(lines.slice(start, i).join("\n"))));
    }
  }
  return out;
}
