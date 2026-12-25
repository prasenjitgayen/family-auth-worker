export class ApiError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

export function fail(error) {
  if (error instanceof ApiError) {
    return json({ error: { code: error.code, message: error.message } }, error.status, error.headers);
  }
  const msg = String(error?.message || "");
  if (msg.includes("UNIQUE constraint failed")) {
    return json({ error: { code: "conflict", message: "A record with the same unique key already exists" } }, 409);
  }
  if (msg.includes("FOREIGN KEY constraint failed")) {
    return json({ error: { code: "invalid_reference", message: "Referenced record does not exist" } }, 400);
  }
  console.error("unhandled error:", error && error.stack ? error.stack : error);
  return json(
    { error: { code: "internal_error", message: "An unexpected error occurred" } },
    500
  );
}

export async function readJson(request) {
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) {
    throw new ApiError(415, "unsupported_media_type", "Content-Type must be application/json");
  }
  let body;
  try {
    body = await request.json();
  } catch {
    throw new ApiError(400, "invalid_json", "Request body is not valid JSON");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(400, "invalid_body", "Request body must be a JSON object");
  }
  return body;
}

export async function readJsonOptional(request) {
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) return {};
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    throw new ApiError(400, "invalid_json", "Request body is not valid JSON");
  }
}

export function nowIso() {
  return new Date().toISOString();
}

export function currentMonthUtc() {
  return new Date().toISOString().slice(0, 7);
}

export function normalizeMobileNumber(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (hasPlus) {
    if (digits.length < 8 || digits.length > 15) return null;
    return `+${digits}`;
  }
  // 10-digit local number defaults to +91 (India); 11-15 digits prefixed with +
  if (digits.length === 10) {
    return `+91${digits}`;
  }
  if (digits.length >= 11 && digits.length <= 15) {
    return `+${digits}`;
  }
  return null;
}

export function requireMobileNumber(body, field = "mobileNumber") {
  const normalized = normalizeMobileNumber(body[field]);
  if (!normalized) {
    throw new ApiError(
      400,
      "invalid_mobile_number",
      `${field} must be a valid mobile number (e.g. +919876543210 or 10 digits)`
    );
  }
  return normalized;
}

export function requirePassword(body, field = "password", { min = 4, max = 200 } = {}) {
  const raw = body[field];
  if (typeof raw !== "string") {
    throw new ApiError(400, "invalid_password", `${field} is required`);
  }
  if (raw.length < min) {
    throw new ApiError(400, "invalid_password", `${field} must be at least ${min} characters`);
  }
  if (raw.length > max) {
    throw new ApiError(400, "invalid_password", `${field} must be at most ${max} characters`);
  }
  return raw;
}

export function requireString(body, field, { min = 1, max = 500 } = {}) {
  const raw = body[field];
  if (typeof raw !== "string") {
    throw new ApiError(400, "invalid_field", `${field} is required`);
  }
  const value = raw.trim();
  if (value.length < min) {
    throw new ApiError(400, "invalid_field", `${field} must be at least ${min} characters`);
  }
  if (value.length > max) {
    throw new ApiError(400, "invalid_field", `${field} must be at most ${max} characters`);
  }
  return value;
}

export function optionalString(body, field, max = 500) {
  const raw = body[field];
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw new ApiError(400, "invalid_field", `${field} must be a string`);
  }
  const value = raw.trim();
  if (value.length > max) {
    throw new ApiError(400, "invalid_field", `${field} must be at most ${max} characters`);
  }
  return value.length ? value : null;
}

export function requireNumber(body, field, { min = -Infinity, max = Infinity, exclusiveMin = false } = {}) {
  const raw = body[field];
  const n = typeof raw === "number" ? raw : Number(raw);
  if (raw === undefined || raw === null || raw === "" || !Number.isFinite(n)) {
    throw new ApiError(400, "invalid_field", `${field} must be a valid number`);
  }
  if (exclusiveMin ? n <= min : n < min) {
    throw new ApiError(400, "invalid_field", `${field} must be ${exclusiveMin ? "greater than" : "at least"} ${min}`);
  }
  if (n > max) {
    throw new ApiError(400, "invalid_field", `${field} must be at most ${max}`);
  }
  return n;
}

export function optionalNumber(body, field, opts = {}) {
  const raw = body[field];
  if (raw === undefined || raw === null || raw === "") return null;
  return requireNumber(body, field, opts);
}

export function optionalInteger(body, field, { min = -Infinity, max = Infinity } = {}) {
  const n = optionalNumber(body, field, { min, max });
  if (n === null) return null;
  if (!Number.isInteger(n)) {
    throw new ApiError(400, "invalid_field", `${field} must be an integer`);
  }
  return n;
}

export function requireEnum(body, field, allowed, defaultValue = undefined) {
  const raw = body[field];
  if ((raw === undefined || raw === null || raw === "") && defaultValue !== undefined) {
    return defaultValue;
  }
  if (typeof raw !== "string" || !allowed.includes(raw.trim().toUpperCase())) {
    throw new ApiError(400, "invalid_field", `${field} must be one of: ${allowed.join(", ")}`);
  }
  return raw.trim().toUpperCase();
}

export function optionalEnum(body, field, allowed) {
  const raw = body[field];
  if (raw === undefined || raw === null || raw === "") return null;
  return requireEnum(body, field, allowed);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;

export function requireDate(body, field) {
  const value = requireString(body, field, { min: 10, max: 10 });
  if (!DATE_RE.test(value)) {
    throw new ApiError(400, "invalid_date", `${field} must be in YYYY-MM-DD format`);
  }
  return value;
}

export function optionalDate(body, field) {
  const value = optionalString(body, field, 10);
  if (value === null) return null;
  if (!DATE_RE.test(value)) {
    throw new ApiError(400, "invalid_date", `${field} must be in YYYY-MM-DD format`);
  }
  return value;
}

export function requireMonth(raw, field = "month") {
  if (typeof raw !== "string" || !MONTH_RE.test(raw.trim())) {
    throw new ApiError(400, "invalid_month", `${field} must be in YYYY-MM format`);
  }
  return raw.trim();
}

export function optionalIsoTimestamp(body, field) {
  const value = optionalString(body, field, 40);
  if (value === null) return nowIso();
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw new ApiError(400, "invalid_timestamp", `${field} must be a valid ISO-8601 timestamp`);
  }
  return new Date(parsed).toISOString();
}

export function optionalBoolean(body, field, defaultValue = false) {
  const raw = body[field];
  if (raw === undefined || raw === null) return defaultValue;
  if (typeof raw === "boolean") return raw;
  if (raw === 1 || raw === "1" || raw === "true") return true;
  if (raw === 0 || raw === "0" || raw === "false") return false;
  throw new ApiError(400, "invalid_field", `${field} must be a boolean`);
}
