// The language of the page. English is written in the code, every other language is a file in lang/.
// To add one: write its file, name it here, and add it in early.js.

export const LANGUAGES = { en: "English", ar: "العربية" };
export const language = document.documentElement.lang; // set in early.js

const { words, counts } = language === "en" ? { words: {}, counts: null } : await import(`./lang/${language}.js`);

// dates and numbers the way this language writes them, always with the digits 0-9
export const locale = new Intl.Locale(navigator.languages.find((code) => code.startsWith(language)) ?? language, { numberingSystem: "latn", calendar: "gregory" });
const form = new Intl.PluralRules(locale);

// The text in this language. {name} is replaced by values.name, which can also be an element.
export function t(text, values) {
  const parts = (words[text] ?? text.split("|")[0]).split(/\{(\w+)\}/).map((part, i) => (i % 2 ? values[part] : part));
  return parts.some((part) => typeof part === "object") ? parts : parts.join("");
}

// "1 note", "3 notes"
export function count(n, word) {
  const number = n.toLocaleString(locale);
  if (!counts) return `${number} ${word}${n === 1 ? "" : "s"}`;
  return (counts[word][form.select(n)] ?? counts[word].other).replace("{n}", number);
}

// Messages from the server. Some end with a detail that has no translation, like "...: connection refused".
export function translateError(text) {
  const [first, ...rest] = text.split(": ");
  if (rest.length && words[first]) return `${words[first]}: ${rest.join(": ")}`;
  const [code] = text.match(/\d{3}/) ?? [];
  const known = text.replace(code, "{code}");
  return words[known] ? t(known, { code }) : t(text);
}
