// Which model config is in use. Remembered in this browser.

import { get } from "./api.js";

export function setCurrentConfig(id) {
  id === null ? localStorage.removeItem("config") : localStorage.setItem("config", id);
}

export async function currentConfig(configs) {
  configs ??= (await get("/configs")).configs;
  const id = Number(localStorage.getItem("config"));
  return configs.find((config) => config.Id === id) ?? configs[0] ?? null;
}
