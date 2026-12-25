import { config } from "./config.js";
import { verifyJwt } from "./crypto.js";
import { findActiveUserById } from "./db.js";
import { ApiError } from "./http.js";

/**
 * Verifies the Bearer JWT and confirms the user is still an active member
 * of the same family in D1. Returns `{ userId, familyId, role, fullName, mobileNumber, familyName, currencyCode }`.
 */
export async function requireAuth(request, env) {
  const authHeader = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) {
    throw new ApiError(401, "unauthorized", "Missing or malformed Authorization header");
  }

  const payload = await verifyJwt(match[1], config(env).jwtSecret);
  if (!payload || !payload.sub || !payload.familyId) {
    throw new ApiError(401, "invalid_token", "Access token is invalid or expired");
  }

  const user = await findActiveUserById(env.DB, payload.sub);
  if (!user || user.family_id !== payload.familyId) {
    throw new ApiError(401, "account_inactive", "User account is inactive or no longer belongs to this family");
  }

  return {
    userId: user.id,
    familyId: user.family_id,
    familyName: user.family_name,
    currencyCode: user.currency_code || "INR",
    fullName: user.full_name,
    mobileNumber: user.mobile_number,
    role: user.role,
  };
}

export async function requireAdmin(request, env) {
  const ctx = await requireAuth(request, env);
  if (ctx.role !== "ADMIN") {
    throw new ApiError(403, "forbidden", "Only the family creator (ADMIN) can perform this action");
  }
  return ctx;
}
