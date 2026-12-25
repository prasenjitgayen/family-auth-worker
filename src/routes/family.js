import { requireAdmin, requireAuth } from "../lib/authenticate.js";
import { config } from "../lib/config.js";
import { randomId, randomInviteCode } from "../lib/crypto.js";
import { findUserByMobile, revokeAllUserSessions } from "../lib/db.js";
import {
  ApiError,
  json,
  nowIso,
  optionalString,
  readJson,
  requireMobileNumber,
} from "../lib/http.js";

/**
 * GET /v1/family/members
 * Any active authenticated member of the family can view members of their own family.
 */
export async function listMembers(request, env) {
  const ctx = await requireAuth(request, env);
  const result = await env.DB.prepare(
    `SELECT id, full_name, mobile_number, role, is_active, created_at
     FROM users
     WHERE family_id = ?
     ORDER BY CASE WHEN role = 'ADMIN' THEN 0 ELSE 1 END, created_at ASC`
  ).bind(ctx.familyId).all();

  const members = (result.results || []).map((row) => ({
    id: row.id,
    fullName: row.full_name,
    mobileNumber: row.mobile_number,
    role: row.role,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
  }));

  return json({
    family: {
      id: ctx.familyId,
      name: ctx.familyName,
      currencyCode: ctx.currencyCode,
    },
    members,
  });
}

/**
 * PATCH /v1/family
 * Updates family name or currency code (ADMIN only).
 */
export async function updateFamily(request, env) {
  const ctx = await requireAdmin(request, env);
  const body = await readJson(request);
  const name = optionalString(body, "name", 120);
  const currencyCode = optionalString(body, "currencyCode", 10)?.toUpperCase() || null;

  if (!name && !currencyCode) {
    throw new ApiError(400, "invalid_field", "Provide name or currencyCode to update");
  }

  await env.DB.prepare(
    `UPDATE families
     SET name = COALESCE(?, name),
         currency_code = COALESCE(?, currency_code),
         updated_at = ?
     WHERE id = ?`
  ).bind(name, currencyCode, nowIso(), ctx.familyId).run();

  const updated = await env.DB.prepare(
    "SELECT id, name, currency_code, updated_at FROM families WHERE id = ?"
  ).bind(ctx.familyId).first();

  return json({
    family: {
      id: updated.id,
      name: updated.name,
      currencyCode: updated.currency_code,
      updatedAt: updated.updated_at,
    },
  });
}

/**
 * GET /v1/family/invites
 * Lists invites sent for this family (ADMIN only).
 */
export async function listInvites(request, env) {
  const ctx = await requireAdmin(request, env);
  const result = await env.DB.prepare(
    `SELECT i.id, i.mobile_number, i.invitee_name, i.invite_code, i.status,
            i.expires_at, i.accepted_at, i.created_at, u.full_name AS invited_by_name
     FROM family_invites i
     JOIN users u ON u.id = i.invited_by
     WHERE i.family_id = ?
     ORDER BY i.created_at DESC`
  ).bind(ctx.familyId).all();

  const now = nowIso();
  const invites = (result.results || []).map((row) => ({
    id: row.id,
    mobileNumber: row.mobile_number,
    inviteeName: row.invitee_name,
    inviteCode: row.invite_code,
    status: row.status === "PENDING" && row.expires_at <= now ? "EXPIRED" : row.status,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
    invitedByName: row.invited_by_name,
    createdAt: row.created_at,
  }));

  return json({ invites });
}

/**
 * POST /v1/family/invites
 * Creator (ADMIN) invites a family member using their mobile number.
 */
export async function createInvite(request, env) {
  const ctx = await requireAdmin(request, env);
  const body = await readJson(request);
  const mobileNumber = requireMobileNumber(body, "mobileNumber");
  const inviteeName = optionalString(body, "inviteeName", 120);

  const existingUser = await findUserByMobile(env.DB, mobileNumber);
  if (existingUser) {
    throw new ApiError(
      409,
      "mobile_already_registered",
      "A user with this mobile number is already registered"
    );
  }

  const cfg = config(env);
  const id = randomId();
  const inviteCode = randomInviteCode(6);
  const now = nowIso();
  const expiresAt = new Date(Date.now() + cfg.inviteTtlHours * 3600 * 1000).toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE family_invites
       SET status = 'REVOKED'
       WHERE family_id = ? AND mobile_number = ? AND status = 'PENDING'`
    ).bind(ctx.familyId, mobileNumber),
    env.DB.prepare(
      `INSERT INTO family_invites (id, family_id, mobile_number, invitee_name, invite_code, invited_by, status, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)`
    ).bind(id, ctx.familyId, mobileNumber, inviteeName, inviteCode, ctx.userId, expiresAt, now),
  ]);

  return json(
    {
      invite: {
        id,
        familyId: ctx.familyId,
        familyName: ctx.familyName,
        mobileNumber,
        inviteeName,
        inviteCode,
        status: "PENDING",
        expiresAt,
        createdAt: now,
      },
    },
    201
  );
}

/**
 * DELETE /v1/family/invites/:inviteId
 * Revokes a pending invite (ADMIN only).
 */
export async function revokeInvite(request, env, params) {
  const ctx = await requireAdmin(request, env);
  const existing = await env.DB.prepare(
    "SELECT id, status FROM family_invites WHERE id = ? AND family_id = ?"
  ).bind(params.inviteId, ctx.familyId).first();

  if (!existing) {
    throw new ApiError(404, "not_found", "Invite not found");
  }
  if (existing.status !== "PENDING") {
    throw new ApiError(400, "invalid_state", `Cannot revoke invite with status ${existing.status}`);
  }

  await env.DB.prepare(
    "UPDATE family_invites SET status = 'REVOKED' WHERE id = ? AND family_id = ?"
  ).bind(params.inviteId, ctx.familyId).run();

  return json({ ok: true, id: params.inviteId, status: "REVOKED" });
}

/**
 * DELETE /v1/family/members/:memberId
 * Deactivates a family member and revokes all their sessions (ADMIN only).
 */
export async function removeMember(request, env, params) {
  const ctx = await requireAdmin(request, env);
  if (params.memberId === ctx.userId) {
    throw new ApiError(400, "cannot_remove_self", "Family creator cannot deactivate themselves");
  }

  const target = await env.DB.prepare(
    "SELECT id, role FROM users WHERE id = ? AND family_id = ?"
  ).bind(params.memberId, ctx.familyId).first();

  if (!target) {
    throw new ApiError(404, "not_found", "Family member not found");
  }

  await env.DB.prepare(
    "UPDATE users SET is_active = 0, updated_at = ? WHERE id = ? AND family_id = ?"
  ).bind(nowIso(), params.memberId, ctx.familyId).run();

  await revokeAllUserSessions(env.DB, params.memberId);
  return json({ ok: true, id: params.memberId, isActive: false });
}
