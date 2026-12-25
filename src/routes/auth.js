import { requireAuth } from "../lib/authenticate.js";
import { config } from "../lib/config.js";
import {
  hashPassword,
  randomId,
  randomToken,
  sha256Hex,
  signJwt,
  timingSafeEqual,
  verifyPassword,
} from "../lib/crypto.js";
import {
  createSession,
  findActiveUserById,
  findUserByMobile,
  revokeAllUserSessions,
  revokeSession,
  serializeUser,
} from "../lib/db.js";
import {
  ApiError,
  json,
  nowIso,
  optionalBoolean,
  optionalString,
  readJson,
  readJsonOptional,
  requireMobileNumber,
  requirePassword,
  requireString,
} from "../lib/http.js";

async function issueTokens(env, userRow) {
  const cfg = config(env);
  const nowSec = Math.floor(Date.now() / 1000);
  const accessToken = await signJwt(
    {
      sub: userRow.id,
      familyId: userRow.family_id,
      role: userRow.role,
      iat: nowSec,
      exp: nowSec + cfg.accessTtlSeconds,
    },
    cfg.jwtSecret
  );

  const refreshToken = randomToken(32);
  const tokenHash = await sha256Hex(refreshToken);
  const expiresAt = new Date(Date.now() + cfg.refreshTtlSeconds * 1000).toISOString();

  await createSession(env.DB, {
    tokenHash,
    userId: userRow.id,
    familyId: userRow.family_id,
    expiresAt,
    maxActiveSessions: cfg.maxActiveSessions,
  });

  return {
    accessToken,
    refreshToken,
    tokenType: "Bearer",
    expiresIn: cfg.accessTtlSeconds,
    user: serializeUser(userRow),
  };
}

/**
 * POST /v1/auth/register-family
 * Creates a new family and its creator (ADMIN) account.
 */
export async function registerFamily(request, env) {
  const body = await readJson(request);
  const familyName = requireString(body, "familyName", { min: 2, max: 120 });
  const fullName = requireString(body, "fullName", { min: 2, max: 120 });
  const mobileNumber = requireMobileNumber(body, "mobileNumber");
  const password = requirePassword(body, "password", { min: 4, max: 200 });
  const currencyCode = (optionalString(body, "currencyCode", 10) || "INR").toUpperCase();

  const existing = await findUserByMobile(env.DB, mobileNumber);
  if (existing) {
    throw new ApiError(409, "mobile_already_registered", "This mobile number is already registered");
  }

  const cfg = config(env);
  const familyId = randomId();
  const userId = randomId();
  const healthProfileId = randomId();
  const timestamp = nowIso();
  const passwordHash = await hashPassword(password, randomToken(16), cfg.pbkdf2Iterations);

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO families (id, name, currency_code, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(familyId, familyName, currencyCode, userId, timestamp, timestamp),
    env.DB.prepare(
      `INSERT INTO users (id, family_id, full_name, mobile_number, password_hash, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'ADMIN', 1, ?, ?)`
    ).bind(userId, familyId, fullName, mobileNumber, passwordHash, timestamp, timestamp),
    env.DB.prepare(
      `INSERT INTO health_profiles (id, family_id, linked_user_id, member_name, relation, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'Self', ?, ?, ?)`
    ).bind(healthProfileId, familyId, userId, fullName, userId, timestamp, timestamp),
  ]);

  const userRow = await findActiveUserById(env.DB, userId);
  return json(await issueTokens(env, userRow), 201);
}

/**
 * POST /v1/auth/register-invited
 * Registers an invited family member using their invited mobile number + invite code.
 */
export async function registerInvited(request, env) {
  const body = await readJson(request);
  const mobileNumber = requireMobileNumber(body, "mobileNumber");
  const inviteCode = requireString(body, "inviteCode", { min: 4, max: 20 }).toUpperCase();
  const fullName = requireString(body, "fullName", { min: 2, max: 120 });
  const password = requirePassword(body, "password", { min: 4, max: 200 });

  const existing = await findUserByMobile(env.DB, mobileNumber);
  if (existing) {
    throw new ApiError(409, "mobile_already_registered", "This mobile number is already registered");
  }

  const invites = await env.DB.prepare(
    `SELECT id, family_id, invite_code, expires_at
     FROM family_invites
     WHERE mobile_number = ? AND status = 'PENDING'
     ORDER BY created_at DESC`
  ).bind(mobileNumber).all();

  const now = nowIso();
  const matchedInvite = (invites.results || []).find(
    (inv) => inv.expires_at > now && timingSafeEqual(String(inv.invite_code).toUpperCase(), inviteCode)
  );

  if (!matchedInvite) {
    throw new ApiError(
      403,
      "invalid_or_expired_invite",
      "No valid pending family invite found for this mobile number and invite code"
    );
  }

  const cfg = config(env);
  const userId = randomId();
  const healthProfileId = randomId();
  const passwordHash = await hashPassword(password, randomToken(16), cfg.pbkdf2Iterations);

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO users (id, family_id, full_name, mobile_number, password_hash, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'MEMBER', 1, ?, ?)`
    ).bind(userId, matchedInvite.family_id, fullName, mobileNumber, passwordHash, now, now),
    env.DB.prepare(
      `UPDATE family_invites
       SET status = 'ACCEPTED', accepted_at = ?
       WHERE id = ?`
    ).bind(now, matchedInvite.id),
    env.DB.prepare(
      `INSERT INTO health_profiles (id, family_id, linked_user_id, member_name, relation, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'Member', ?, ?, ?)`
    ).bind(healthProfileId, matchedInvite.family_id, userId, fullName, userId, now, now),
  ]);

  const userRow = await findActiveUserById(env.DB, userId);
  return json(await issueTokens(env, userRow), 201);
}

/**
 * POST /v1/auth/login
 * Authenticates an existing active family member using mobile number + password/MPIN.
 */
export async function login(request, env) {
  const body = await readJson(request);
  const mobileNumber = requireMobileNumber(body, "mobileNumber");
  const password = requirePassword(body, "password", { min: 4, max: 200 });

  const userRow = await findUserByMobile(env.DB, mobileNumber);
  if (!userRow) {
    throw new ApiError(401, "invalid_credentials", "Invalid mobile number or password");
  }
  if (!userRow.is_active) {
    throw new ApiError(403, "account_inactive", "Your family account has been deactivated");
  }

  const valid = await verifyPassword(password, userRow.password_hash);
  if (!valid) {
    throw new ApiError(401, "invalid_credentials", "Invalid mobile number or password");
  }

  return json(await issueTokens(env, userRow), 200);
}

/**
 * POST /v1/auth/refresh
 * Rotates a valid refresh token and issues a new access + refresh token pair.
 */
export async function refresh(request, env) {
  const body = await readJson(request);
  const refreshToken = requireString(body, "refreshToken", { min: 16, max: 256 });
  const tokenHash = await sha256Hex(refreshToken);

  const session = await env.DB.prepare(
    `SELECT token_hash, user_id, family_id, expires_at
     FROM sessions
     WHERE token_hash = ?`
  ).bind(tokenHash).first();

  if (!session || session.expires_at <= nowIso()) {
    if (session) await revokeSession(env.DB, tokenHash);
    throw new ApiError(401, "invalid_refresh_token", "Refresh token is invalid or expired");
  }

  const userRow = await findActiveUserById(env.DB, session.user_id);
  if (!userRow || userRow.family_id !== session.family_id) {
    await revokeSession(env.DB, tokenHash);
    throw new ApiError(401, "account_inactive", "User account is no longer active");
  }

  await revokeSession(env.DB, tokenHash);
  return json(await issueTokens(env, userRow), 200);
}

/**
 * POST /v1/auth/logout
 */
export async function logout(request, env) {
  const body = await readJsonOptional(request);
  const allDevices = optionalBoolean(body, "allDevices", false);
  const refreshToken = optionalString(body, "refreshToken", 256);

  if (allDevices) {
    const ctx = await requireAuth(request, env);
    await revokeAllUserSessions(env.DB, ctx.userId);
    return json({ ok: true, revokedAll: true });
  }

  if (refreshToken) {
    const tokenHash = await sha256Hex(refreshToken);
    await revokeSession(env.DB, tokenHash);
  }
  return json({ ok: true });
}

/**
 * POST /v1/auth/password
 */
export async function changePassword(request, env) {
  const ctx = await requireAuth(request, env);
  const body = await readJson(request);
  const currentPassword = requirePassword(body, "currentPassword", { min: 4, max: 200 });
  const newPassword = requirePassword(body, "newPassword", { min: 4, max: 200 });

  const userRow = await env.DB.prepare(
    "SELECT id, password_hash FROM users WHERE id = ? AND family_id = ? AND is_active = 1"
  ).bind(ctx.userId, ctx.familyId).first();

  if (!userRow || !(await verifyPassword(currentPassword, userRow.password_hash))) {
    throw new ApiError(401, "invalid_credentials", "Current password is incorrect");
  }

  const cfg = config(env);
  const newHash = await hashPassword(newPassword, randomToken(16), cfg.pbkdf2Iterations);
  await env.DB.prepare(
    "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ? AND family_id = ?"
  ).bind(newHash, nowIso(), ctx.userId, ctx.familyId).run();

  await revokeAllUserSessions(env.DB, ctx.userId);
  const refreshedUser = await findActiveUserById(env.DB, ctx.userId);
  return json(await issueTokens(env, refreshedUser), 200);
}

/**
 * GET /v1/auth/me
 */
export async function me(request, env) {
  const ctx = await requireAuth(request, env);
  const userRow = await findActiveUserById(env.DB, ctx.userId);
  return json({ user: serializeUser(userRow) });
}
