import { t, translateError } from "./lang.js";

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const FIELDS = { base_url: t("Base URL"), current_password: t("Current password") };

function explain(detail) {
  if (typeof detail === "string") return translateError(detail);
  if (!Array.isArray(detail)) return t("Something went wrong. Try again.");
  return detail
    .map((problem) => {
      const field = problem.loc.at(-1);
      const name = FIELDS[field] ?? String(field).replace(/^./, (c) => c.toUpperCase());
      return field === "body" ? problem.msg.replace(/^Value error, /, "") : `${t(name)}: ${problem.msg}`;
    })
    .join(". ");
}

export async function api(method, path, body) {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, t("Student Tracker isn't answering. Check that it's still running."));
  }
  const data = await response.json().catch(() => ({}));
  if (response.ok) return data;
  if (response.status === 401) window.dispatchEvent(new Event("logged-out"));
  throw new ApiError(response.status, explain(data.detail));
}

export const get = (path) => api("GET", path);
export const post = (path, body) => api("POST", path, body);
export const put = (path, body) => api("PUT", path, body);
export const patch = (path, body) => api("PATCH", path, body);
export const del = (path) => api("DELETE", path);

// Tells every open part of the page that records changed.
export const recordsChanged = () => window.dispatchEvent(new Event("records-changed"));

// Runs one job per item, a few at a time. Returns the items that failed.
export async function forEach(items, job, { onProgress, stopped } = {}) {
  const waiting = [...items];
  const failed = [];
  let done = 0;
  async function worker() {
    while (waiting.length && !stopped?.()) {
      const item = waiting.shift();
      try {
        await job(item);
      } catch (error) {
        failed.push({ item, error });
      }
      onProgress?.(++done);
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  return { failed, skipped: waiting };
}

export async function allStudents() {
  const students = [];
  for (;;) {
    const page = await get(`/students?limit=1000&offset=${students.length}`);
    students.push(...page.students);
    if (!page.students.length || students.length >= page.total) return students;
  }
}
