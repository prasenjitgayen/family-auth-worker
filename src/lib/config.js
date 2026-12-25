import { ApiError } from "./http.js";

function positiveInt(raw, fallback) {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

export function config(env) {
  return {
    jwtSecret: env.JWT_SECRET || "",
    accessTtlSeconds: positiveInt(env.ACCESS_TTL_SECONDS, 900),
    refreshTtlSeconds: positiveInt(env.REFRESH_TTL_SECONDS, 2592000),
    inviteTtlHours: positiveInt(env.INVITE_TTL_HOURS, 168),
    pbkdf2Iterations: positiveInt(env.PBKDF2_ITERATIONS, 100000),
    maxActiveSessions: positiveInt(env.MAX_ACTIVE_SESSIONS, 5),
    allowedOrigin: env.ALLOWED_ORIGIN || "*",
  };
}

export function assertConfigured(env) {
  if (!env || !env.DB) {
    throw new ApiError(500, "misconfigured", "D1 database binding DB is not configured");
  }
  const secret = env.JWT_SECRET;
  if (typeof secret !== "string" || secret.length < 16) {
    throw new ApiError(500, "misconfigured", "JWT_SECRET must be configured with at least 16 characters");
  }
}
