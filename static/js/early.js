// Runs before the page is drawn, so it doesn't flash white, show covered records or turn around first.
// Dark mode and the language follow the computer until they're picked by hand.
{
  const page = document.documentElement;
  page.lang = localStorage.getItem("lang") ?? (navigator.language.startsWith("ar") ? "ar" : "en");
  page.dir = page.lang === "ar" ? "rtl" : "ltr";
  const on = (mode, fallback) => (localStorage.getItem(mode) ?? fallback) === "on";
  const modes = page.classList;
  modes.toggle("dark", on("dark", matchMedia("(prefers-color-scheme: dark)").matches ? "on" : "off"));
  modes.toggle("private", on("private", "off"));
}
