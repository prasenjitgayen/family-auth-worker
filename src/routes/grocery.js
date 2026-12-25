import { requireAuth } from "../lib/authenticate.js";
import { randomId } from "../lib/crypto.js";
import {
  ApiError,
  currentMonthUtc,
  json,
  nowIso,
  optionalNumber,
  optionalString,
  readJson,
  requireMonth,
  requireString,
} from "../lib/http.js";

/* ------------------------------------------------------------------ *
 * 2.1 Master Grocery List
 * ------------------------------------------------------------------ */

function serializeMasterItem(r) {
  return {
    id: r.id,
    familyId: r.family_id,
    name: r.name,
    category: r.category,
    defaultQuantity: Number(r.default_quantity),
    defaultUnit: r.default_unit,
    createdBy: r.created_by,
    createdByName: r.created_by_name,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function listMasterItems(request, env) {
  const ctx = await requireAuth(request, env);
  const url = new URL(request.url);
  const category = url.searchParams.get("category");

  let sql = `
    SELECT m.*, u.full_name AS created_by_name
    FROM grocery_master_items m
    JOIN users u ON u.id = m.created_by
    WHERE m.family_id = ?
  `;
  const bindings = [ctx.familyId];

  if (category && category.trim()) {
    sql += " AND LOWER(m.category) = LOWER(?)";
    bindings.push(category.trim());
  }
  sql += " ORDER BY m.category ASC, m.name ASC";

  const res = await env.DB.prepare(sql).bind(...bindings).all();
  return json({ items: (res.results || []).map(serializeMasterItem) });
}

export async function createMasterItem(request, env) {
  const ctx = await requireAuth(request, env);
  const body = await readJson(request);
  const name = requireString(body, "name", { min: 1, max: 120 });
  const category = optionalString(body, "category", 60) || "General";
  const defaultQuantity = optionalNumber(body, "defaultQuantity", { min: 0, exclusiveMin: true }) ?? 1;
  const defaultUnit = optionalString(body, "defaultUnit", 30) || "pcs";
  const id = randomId();
  const now = nowIso();

  await env.DB.prepare(
    `INSERT INTO grocery_master_items (id, family_id, name, category, default_quantity, default_unit, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, ctx.familyId, name, category, defaultQuantity, defaultUnit, ctx.userId, now, now).run();

  const row = await env.DB.prepare(
    `SELECT m.*, u.full_name AS created_by_name
     FROM grocery_master_items m JOIN users u ON u.id = m.created_by
     WHERE m.id = ? AND m.family_id = ?`
  ).bind(id, ctx.familyId).first();

  return json({ item: serializeMasterItem(row) }, 201);
}

export async function updateMasterItem(request, env, params) {
  const ctx = await requireAuth(request, env);
  const existing = await env.DB.prepare(
    "SELECT * FROM grocery_master_items WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).first();
  if (!existing) throw new ApiError(404, "not_found", "Master grocery item not found");

  const body = await readJson(request);
  const name = body.name !== undefined ? requireString(body, "name", { min: 1, max: 120 }) : existing.name;
  const category = body.category !== undefined ? (optionalString(body, "category", 60) || "General") : existing.category;
  const defaultQuantity = body.defaultQuantity !== undefined
    ? optionalNumber(body, "defaultQuantity", { min: 0, exclusiveMin: true })
    : existing.default_quantity;
  if (defaultQuantity === null) {
    throw new ApiError(400, "invalid_field", "defaultQuantity must be greater than 0");
  }
  const defaultUnit = body.defaultUnit !== undefined ? (optionalString(body, "defaultUnit", 30) || "pcs") : existing.default_unit;
  const now = nowIso();

  await env.DB.prepare(
    `UPDATE grocery_master_items
     SET name = ?, category = ?, default_quantity = ?, default_unit = ?, updated_at = ?
     WHERE id = ? AND family_id = ?`
  ).bind(name, category, defaultQuantity, defaultUnit, now, params.id, ctx.familyId).run();

  const row = await env.DB.prepare(
    `SELECT m.*, u.full_name AS created_by_name
     FROM grocery_master_items m JOIN users u ON u.id = m.created_by
     WHERE m.id = ? AND m.family_id = ?`
  ).bind(params.id, ctx.familyId).first();

  return json({ item: serializeMasterItem(row) });
}

export async function deleteMasterItem(request, env, params) {
  const ctx = await requireAuth(request, env);
  const res = await env.DB.prepare(
    "DELETE FROM grocery_master_items WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).run();
  if (!res.meta || res.meta.changes === 0) {
    throw new ApiError(404, "not_found", "Master grocery item not found");
  }
  return json({ ok: true, id: params.id });
}

/* ------------------------------------------------------------------ *
 * 2.2 Requirement List (Pending -> Done with user & timestamp tracking)
 * ------------------------------------------------------------------ */

function serializeRequirement(r) {
  return {
    id: r.id,
    familyId: r.family_id,
    masterItemId: r.master_item_id,
    itemName: r.item_name,
    category: r.category,
    quantity: Number(r.quantity),
    unit: r.unit,
    month: r.month,
    status: r.status,
    addedByUserId: r.added_by_user_id,
    addedByName: r.added_by_name,
    addedAt: r.added_at,
    doneByUserId: r.done_by_user_id,
    doneByName: r.done_by_name || null,
    doneAt: r.done_at,
    notes: r.notes,
    updatedAt: r.updated_at,
  };
}

async function fetchRequirementById(db, id, familyId) {
  return db.prepare(
    `SELECT r.*,
            u_add.full_name AS added_by_name,
            u_done.full_name AS done_by_name
     FROM grocery_requirements r
     JOIN users u_add ON u_add.id = r.added_by_user_id
     LEFT JOIN users u_done ON u_done.id = r.done_by_user_id
     WHERE r.id = ? AND r.family_id = ?`
  ).bind(id, familyId).first();
}

export async function listRequirements(request, env) {
  const ctx = await requireAuth(request, env);
  const url = new URL(request.url);
  const month = url.searchParams.get("month")
    ? requireMonth(url.searchParams.get("month"))
    : currentMonthUtc();
  const status = url.searchParams.get("status");

  const conditions = ["r.family_id = ?", "r.month = ?"];
  const bindings = [ctx.familyId, month];

  if (status) {
    const upper = status.trim().toUpperCase();
    if (upper !== "PENDING" && upper !== "DONE") {
      throw new ApiError(400, "invalid_field", "status must be PENDING or DONE");
    }
    conditions.push("r.status = ?");
    bindings.push(upper);
  }

  const sql = `
    SELECT r.*,
           u_add.full_name AS added_by_name,
           u_done.full_name AS done_by_name
    FROM grocery_requirements r
    JOIN users u_add ON u_add.id = r.added_by_user_id
    LEFT JOIN users u_done ON u_done.id = r.done_by_user_id
    WHERE ${conditions.join(" AND ")}
    ORDER BY
      CASE WHEN r.status = 'PENDING' THEN 0 ELSE 1 END,
      COALESCE(r.done_at, r.added_at) DESC
  `;

  const res = await env.DB.prepare(sql).bind(...bindings).all();
  const items = (res.results || []).map(serializeRequirement);
  const pendingCount = items.filter((i) => i.status === "PENDING").length;
  const doneCount = items.filter((i) => i.status === "DONE").length;

  return json({ month, pendingCount, doneCount, items });
}

export async function createRequirement(request, env) {
  const ctx = await requireAuth(request, env);
  const body = await readJson(request);
  const masterItemId = optionalString(body, "masterItemId", 64);
  const month = body.month ? requireMonth(body.month) : currentMonthUtc();
  const notes = optionalString(body, "notes", 300);

  let master = null;
  if (masterItemId) {
    master = await env.DB.prepare(
      "SELECT * FROM grocery_master_items WHERE id = ? AND family_id = ?"
    ).bind(masterItemId, ctx.familyId).first();
    if (!master) {
      throw new ApiError(404, "not_found", "Master grocery item not found in your family");
    }
  }

  const itemName = body.itemName !== undefined
    ? requireString(body, "itemName", { min: 1, max: 120 })
    : master?.name;
  if (!itemName) {
    throw new ApiError(400, "invalid_field", "itemName or masterItemId is required");
  }

  const category = optionalString(body, "category", 60) || master?.category || "General";
  const quantity = optionalNumber(body, "quantity", { min: 0, exclusiveMin: true })
    ?? (master ? Number(master.default_quantity) : 1);
  const unit = optionalString(body, "unit", 30) || master?.default_unit || "pcs";

  const id = randomId();
  const now = nowIso();

  await env.DB.prepare(
    `INSERT INTO grocery_requirements (
       id, family_id, master_item_id, item_name, category, quantity, unit, month,
       status, added_by_user_id, added_at, notes, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?)`
  ).bind(
    id, ctx.familyId, master ? master.id : null, itemName, category, quantity, unit,
    month, ctx.userId, now, notes, now
  ).run();

  const row = await fetchRequirementById(env.DB, id, ctx.familyId);
  return json({ item: serializeRequirement(row) }, 201);
}

export async function markRequirementDone(request, env, params) {
  const ctx = await requireAuth(request, env);
  const existing = await env.DB.prepare(
    "SELECT id, status FROM grocery_requirements WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).first();
  if (!existing) throw new ApiError(404, "not_found", "Grocery requirement item not found");

  const now = nowIso();
  await env.DB.prepare(
    `UPDATE grocery_requirements
     SET status = 'DONE', done_by_user_id = ?, done_at = ?, updated_at = ?
     WHERE id = ? AND family_id = ?`
  ).bind(ctx.userId, now, now, params.id, ctx.familyId).run();

  const row = await fetchRequirementById(env.DB, params.id, ctx.familyId);
  return json({ item: serializeRequirement(row) });
}

export async function reopenRequirement(request, env, params) {
  const ctx = await requireAuth(request, env);
  const existing = await env.DB.prepare(
    "SELECT id FROM grocery_requirements WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).first();
  if (!existing) throw new ApiError(404, "not_found", "Grocery requirement item not found");

  const now = nowIso();
  await env.DB.prepare(
    `UPDATE grocery_requirements
     SET status = 'PENDING', done_by_user_id = NULL, done_at = NULL, updated_at = ?
     WHERE id = ? AND family_id = ?`
  ).bind(now, params.id, ctx.familyId).run();

  const row = await fetchRequirementById(env.DB, params.id, ctx.familyId);
  return json({ item: serializeRequirement(row) });
}

export async function deleteRequirement(request, env, params) {
  const ctx = await requireAuth(request, env);
  const res = await env.DB.prepare(
    "DELETE FROM grocery_requirements WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).run();
  if (!res.meta || res.meta.changes === 0) {
    throw new ApiError(404, "not_found", "Grocery requirement item not found");
  }
  return json({ ok: true, id: params.id });
}
