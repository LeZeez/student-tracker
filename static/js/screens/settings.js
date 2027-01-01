import { del, get, post, put } from "../api.js";
import { h } from "../dom.js";
import { t } from "../lang.js";
import { languagePicker, modeButton } from "../modes.js";
import { button, confirmDialog, confirmLeave, errorLine, field, iconButton, loading, problem, toast, unsaved, working } from "../ui.js";
import { currentConfig, setCurrentConfig } from "../config.js";

const PROVIDERS = { google: "Google", openai: "OpenAI", anthropic: "Anthropic", "custom-openai": t("Other (OpenAI-compatible)") };

// Loads a section, and shows a retry if that fails.
function section(title, about, build) {
  const body = h("div", { class: "panel-body" }, loading(3));
  const tools = h("div", { class: "row" });
  const load = async () => {
    try {
      await build(body, tools);
    } catch (e) {
      body.replaceChildren(problem(e.message, load));
    }
  };
  load();
  const id = `section-${build.name}`;
  return h("section", { class: "panel", "aria-labelledby": id }, h("header", {}, h("div", {}, h("h2", { id }, title), h("p", { class: "muted" }, about)), tools), body);
}

async function models(body, tools) {
  let configs = (await get("/configs")).configs;
  let current = null; // null is a new config that isn't saved yet
  let before = "";

  const picker = h("select", {});
  const name = h("input", { dir: "auto", maxlength: 100, autocomplete: "off" });
  const provider = h("select", {}, Object.entries(PROVIDERS).map(([value, label]) => h("option", { value }, label)));
  const model = h("input", { required: true, maxlength: 200, autocomplete: "off", spellcheck: "false" });
  const key = h("input", { type: "password", maxlength: 500, autocomplete: "off" });
  const url = h("input", { type: "url", maxlength: 500, placeholder: "https://", autocomplete: "off", spellcheck: "false" });
  const urlField = field(t("Base URL"), url);
  const keyHint = h("p", { class: "hint" });
  const error = errorLine();

  const values = () => ({
    name: name.value.trim() || null,
    provider: provider.value,
    model: model.value.trim(),
    base_url: provider.value === "custom-openai" ? url.value.trim() || null : null,
  });
  const snapshot = () => JSON.stringify([values(), key.value]);
  const isDirty = () => body.isConnected && snapshot() !== before;

  function sync() {
    const custom = provider.value === "custom-openai";
    urlField.hidden = !custom;
    url.required = custom;
    const { provider: p, base_url } = values();
    const same = current && current.Provider === p && current.BaseUrl === base_url;
    key.required = !same;
    key.placeholder = same ? t("Saved") : "";
    keyHint.textContent = same ? t("Leave it empty to keep the saved key.")
      : current ? t("The provider or URL changed, so the key is needed again.")
      : t("Saved encrypted, and never shown again.");
  }

  function fill(config) {
    current = config;
    if (config) setCurrentConfig(config.Id);
    name.value = config?.Name ?? "";
    provider.value = config?.Provider ?? "google";
    model.value = config?.Model ?? "";
    url.value = config?.BaseUrl ?? "";
    key.value = "";
    error.textContent = "";
    picker.replaceChildren(...configs.map((c) => h("option", { value: c.Id }, c.Name)));
    if (!config) picker.append(h("option", { value: "" }, t("New config (not saved)")));
    picker.value = config?.Id ?? "";
    copy.disabled = remove.disabled = !config;
    sync();
    before = snapshot();
  }

  const reload = async (id) => {
    configs = (await get("/configs")).configs;
    fill(configs.find((config) => config.Id === id) ?? configs[0] ?? null);
  };
  const mayLeave = async () => !isDirty() || confirmLeave();

  const add = iconButton(t("Add new config"), "plus", async () => {
    if (!(await mayLeave())) return;
    fill(null);
    name.focus();
  });
  const copy = iconButton(t("Duplicate this config"), "copy", () => working(copy, async () => {
    if (!(await mayLeave())) return;
    try {
      const { data } = await post("/configs/new", {
        name: t("{name} copy", { name: current.Name }).slice(0, 100), provider: current.Provider, model: current.Model, base_url: current.BaseUrl, copy_key_from: current.Id,
      });
      await reload(data.Id);
      toast(t("Config duplicated"));
    } catch (e) {
      error.textContent = e.message;
    }
  }));
  const remove = iconButton(t("Remove this config"), "trash", async () => {
    if (!(await confirmDialog(t("Remove {name}?", { name: h("bdi", {}, current.Name) }), t("Its saved key is removed too. Your chats stay."), t("Remove")))) return;
    try {
      await del(`/configs/${current.Id}`);
      toast(t("Config removed"));
      setCurrentConfig(null);
      await reload();
    } catch (e) {
      error.textContent = e.message;
    }
  });
  const save = iconButton(t("Save this config"), "save", () => form.requestSubmit(), { kind: "primary" });

  const form = h("form", { class: "grid-form", onsubmit: (event) => {
    event.preventDefault();
    working(save, async () => {
      error.textContent = "";
      const data = { ...values(), ...(key.value && { key: key.value }) };
      try {
        const saved = await (current ? put(`/configs/${current.Id}`, data) : post("/configs/new", data));
        await reload(saved.data.Id);
        toast(t("Config saved"));
      } catch (e) {
        error.textContent = e.message;
      }
    });
  } }, field(t("Name"), name, t("The model's name if left empty.")), field(t("Provider"), provider), field(t("Model"), model), h("div", {}, field(t("Key"), key), keyHint), urlField, error, h("button", { type: "submit", class: "hidden", tabindex: "-1" }, t("Save")));

  picker.addEventListener("change", async () => {
    const next = configs.find((config) => String(config.Id) === picker.value);
    if (await mayLeave()) fill(next ?? null);
    else picker.value = current?.Id ?? "";
  });
  provider.addEventListener("change", sync);
  url.addEventListener("input", sync);
  unsaved.add(isDirty);

  tools.replaceChildren(add, copy, remove, save);
  body.replaceChildren(field(t("Current config"), picker, t("The assistant uses this one.")), form);
  const chosen = await currentConfig(configs);
  fill(chosen);
}

async function email(body, tools) {
  const saved = await get("/email-config").then(({ data }) => data, (e) => {
    if (e.status === 404) return null;
    throw e;
  });
  const address = h("input", { class: "secret", type: "email", required: true, value: saved?.Email ?? "", autocomplete: "off" });
  const password = h("input", { type: "password", required: true, maxlength: 500, autocomplete: "off", placeholder: saved ? t("Saved") : "" });
  const host = h("input", { required: true, maxlength: 255, value: saved?.Host ?? "smtp.gmail.com", autocomplete: "off", spellcheck: "false" });
  const port = h("input", { type: "number", required: true, min: 1, max: 65535, value: saved?.Port ?? 587 });
  const error = errorLine();
  const first = [address, host, port].map((input) => input.value).join();
  const isDirty = () => form.isConnected && ([address, host, port].map((input) => input.value).join() !== first || password.value !== "");
  const save = button(t("Save"), null, { kind: "primary", type: "submit" });
  const form = h("form", { class: "grid-form", onsubmit: (event) => {
    event.preventDefault();
    working(save, async () => {
      try {
        // Google shows app passwords with spaces, but they aren't part of it
        const secret = host.value.trim() === "smtp.gmail.com" ? password.value.replace(/\s/g, "") : password.value;
        await put("/email-config", { email: address.value.trim(), password: secret, host: host.value.trim(), port: Number(port.value) });
        unsaved.delete(isDirty);
        toast(t("Email account saved"));
        await email(body, tools);
      } catch (e) {
        error.textContent = e.message;
      }
    });
  } }, field(t("Address"), address), field(t("App password"), password, saved ? t("Enter it again to change anything here.") : t("For Gmail, create an app password in your Google account. Your normal password won't work.")),
    field(t("Mail server"), host), field(t("Port"), port), error, h("div", { class: "row end" }, saved && button(t("Remove"), async () => {
      if (!(await confirmDialog(t("Remove the email account?"), t("No email can be sent until you add one. Sent emails stay in the Email tab."), t("Remove")))) return;
      try {
        await del("/email-config");
        unsaved.delete(isDirty);
        toast(t("Email account removed"));
        await email(body, tools);
      } catch (e) {
        error.textContent = e.message;
      }
    }), save));
  unsaved.add(isDirty);
  body.replaceChildren(form);
}

async function prompt(body) {
  let { data } = await get("/prompt");
  const text = h("textarea", { rows: 12, maxlength: 20000, "aria-label": t("Prompt"), dir: "auto" });
  const error = errorLine();
  const isDirty = () => text.isConnected && text.value !== data.prompt;
  const show = (next) => {
    data = next;
    text.value = data.prompt;
    data.prompt = text.value; // the browser can change line endings
    text.dispatchEvent(new Event("input"));
    revert.disabled = data.is_default;
    save.disabled = true;
    error.textContent = "";
  };
  const save = button(t("Save"), () => working(save, async () => {
    try {
      show((await put("/prompt", { prompt: text.value })).data);
      toast(t("Prompt saved"));
    } catch (e) {
      error.textContent = e.message;
    }
  }).then(() => (save.disabled = !isDirty())), { kind: "primary" });
  const revert = button(t("Revert to default"), async () => {
    if (!(await confirmDialog(t("Revert to the default prompt?"), t("Your own version will be lost."), t("Revert")))) return;
    try {
      show((await del("/prompt")).data);
      toast(t("Back to the default prompt"));
    } catch (e) {
      error.textContent = e.message;
    }
  });
  text.addEventListener("input", () => (save.disabled = !isDirty()));
  unsaved.add(isDirty);
  body.replaceChildren(text, error, h("div", { class: "row end" }, revert, save));
  show(data);
}

async function password(body) {
  const current = h("input", { type: "password", required: true, autocomplete: "current-password" });
  const next = h("input", { type: "password", required: true, minlength: 8, maxlength: 200, autocomplete: "new-password" });
  const error = errorLine();
  const save = button(t("Change password"), null, { type: "submit" });
  body.replaceChildren(h("form", { class: "grid-form", onsubmit: (event) => {
    event.preventDefault();
    working(save, async () => {
      error.textContent = "";
      try {
        await put("/login", { current_password: current.value, password: next.value });
        event.target.reset();
        toast(t("Password changed"));
      } catch (e) {
        error.textContent = e.message;
      }
    });
  } }, h("input", { type: "text", autocomplete: "username", value: "teacher", class: "hidden", tabindex: "-1", "aria-hidden": "true", readonly: true }),
    field(t("Current password"), current), field(t("New password"), next, t("At least 8 characters.")), error, h("div", { class: "row end" }, save)));
}

export function settings() {
  return {
    element: h("div", { class: "settings" },
      h("header", { class: "screen-head" }, h("h1", {}, t("Settings")), h("div", { class: "row" }, languagePicker("btn"), modeButton("dark", "btn"))), // for phones
      section(t("Model configs"), t("Which model the assistant uses."), models),
      section(t("Email"), t("The account your emails are sent from, yours and the assistant's."), email),
      section(t("Prompt"), t("What the assistant is told before every chat."), prompt),
      section(t("Password"), t("Changing it logs out every other browser."), password)),
  };
}
