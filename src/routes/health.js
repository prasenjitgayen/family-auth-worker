import { requireAuth } from "../lib/authenticate.js";
import { randomId } from "../lib/crypto.js";
import {
  ApiError,
  json,
  nowIso,
  optionalDate,
  optionalIsoTimestamp,
  optionalNumber,
  optionalString,
  readJson,
  requireEnum,
  requireNumber,
  requireString,
} from "../lib/http.js";

function computeBmi(heightCm, weightKg) {
  if (!heightCm || !weightKg || heightCm <= 0 || weightKg <= 0) return null;
  const meters = heightCm / 100;
  return Math.round((weightKg / (meters * meters)) * 10) / 10;
}

/* ------------------------------------------------------------------ *
 * 3.1 Family Member Health Profiles
 * ------------------------------------------------------------------ */

function serializeProfile(r) {
  const latestHeightCm = r.latest_height_cm !== undefined && r.latest_height_cm !== null
    ? Number(r.latest_height_cm)
    : null;
  const latestWeightKg = r.latest_weight_kg !== undefined && r.latest_weight_kg !== null
    ? Number(r.latest_weight_kg)
    : null;
  return {
    id: r.id,
    familyId: r.family_id,
    linkedUserId: r.linked_user_id,
    memberName: r.member_name,
    relation: r.relation,
    dateOfBirth: r.date_of_birth,
    bloodGroup: r.blood_group,
    allergies: r.allergies,
    notes: r.notes,
    latestHeightCm,
    latestWeightKg,
    latestBmi: computeBmi(latestHeightCm, latestWeightKg),
    latestMeasurementAt: r.latest_measurement_at || null,
    latestFeverTemp: r.latest_fever_temp !== undefined && r.latest_fever_temp !== null
      ? Number(r.latest_fever_temp)
      : null,
    latestFeverUnit: r.latest_fever_unit || null,
    latestFeverAt: r.latest_fever_at || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function listProfiles(request, env) {
  const ctx = await requireAuth(request, env);
  const res = await env.DB.prepare(
    `SELECT p.*,
            (SELECT m.height_cm FROM health_measurements m
             WHERE m.profile_id = p.id AND m.family_id = p.family_id AND m.height_cm IS NOT NULL
             ORDER BY m.recorded_at DESC LIMIT 1) AS latest_height_cm,
            (SELECT m.weight_kg FROM health_measurements m
             WHERE m.profile_id = p.id AND m.family_id = p.family_id AND m.weight_kg IS NOT NULL
             ORDER BY m.recorded_at DESC LIMIT 1) AS latest_weight_kg,
            (SELECT m.recorded_at FROM health_measurements m
             WHERE m.profile_id = p.id AND m.family_id = p.family_id
             ORDER BY m.recorded_at DESC LIMIT 1) AS latest_measurement_at,
            (SELECT f.temperature FROM fever_logs f
             WHERE f.profile_id = p.id AND f.family_id = p.family_id
             ORDER BY f.recorded_at DESC LIMIT 1) AS latest_fever_temp,
            (SELECT f.temperature_unit FROM fever_logs f
             WHERE f.profile_id = p.id AND f.family_id = p.family_id
             ORDER BY f.recorded_at DESC LIMIT 1) AS latest_fever_unit,
            (SELECT f.recorded_at FROM fever_logs f
             WHERE f.profile_id = p.id AND f.family_id = p.family_id
             ORDER BY f.recorded_at DESC LIMIT 1) AS latest_fever_at
     FROM health_profiles p
     WHERE p.family_id = ?
     ORDER BY p.created_at ASC`
  ).bind(ctx.familyId).all();

  return json({ profiles: (res.results || []).map(serializeProfile) });
}

export async function createProfile(request, env) {
  const ctx = await requireAuth(request, env);
  const body = await readJson(request);
  const memberName = requireString(body, "memberName", { min: 1, max: 120 });
  const relation = optionalString(body, "relation", 60);
  const dateOfBirth = optionalDate(body, "dateOfBirth");
  const bloodGroup = optionalString(body, "bloodGroup", 16);
  const allergies = optionalString(body, "allergies", 300);
  const notes = optionalString(body, "notes", 500);
  const linkedUserId = optionalString(body, "linkedUserId", 64);

  if (linkedUserId) {
    const member = await env.DB.prepare(
      "SELECT id FROM users WHERE id = ? AND family_id = ?"
    ).bind(linkedUserId, ctx.familyId).first();
    if (!member) {
      throw new ApiError(400, "invalid_reference", "linkedUserId must belong to the same family");
    }
  }

  const id = randomId();
  const now = nowIso();

  await env.DB.prepare(
    `INSERT INTO health_profiles (
       id, family_id, linked_user_id, member_name, relation, date_of_birth,
       blood_group, allergies, notes, created_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id, ctx.familyId, linkedUserId, memberName, relation, dateOfBirth,
    bloodGroup, allergies, notes, ctx.userId, now, now
  ).run();

  const row = await env.DB.prepare(
    "SELECT * FROM health_profiles WHERE id = ? AND family_id = ?"
  ).bind(id, ctx.familyId).first();

  return json({ profile: serializeProfile(row) }, 201);
}

export async function updateProfile(request, env, params) {
  const ctx = await requireAuth(request, env);
  const existing = await env.DB.prepare(
    "SELECT * FROM health_profiles WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).first();
  if (!existing) throw new ApiError(404, "not_found", "Health profile not found");

  const body = await readJson(request);
  const memberName = body.memberName !== undefined ? requireString(body, "memberName", { min: 1, max: 120 }) : existing.member_name;
  const relation = body.relation !== undefined ? optionalString(body, "relation", 60) : existing.relation;
  const dateOfBirth = body.dateOfBirth !== undefined ? optionalDate(body, "dateOfBirth") : existing.date_of_birth;
  const bloodGroup = body.bloodGroup !== undefined ? optionalString(body, "bloodGroup", 16) : existing.blood_group;
  const allergies = body.allergies !== undefined ? optionalString(body, "allergies", 300) : existing.allergies;
  const notes = body.notes !== undefined ? optionalString(body, "notes", 500) : existing.notes;
  const now = nowIso();

  await env.DB.prepare(
    `UPDATE health_profiles
     SET member_name = ?, relation = ?, date_of_birth = ?, blood_group = ?, allergies = ?, notes = ?, updated_at = ?
     WHERE id = ? AND family_id = ?`
  ).bind(memberName, relation, dateOfBirth, bloodGroup, allergies, notes, now, params.id, ctx.familyId).run();

  const row = await env.DB.prepare(
    "SELECT * FROM health_profiles WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).first();

  return json({ profile: serializeProfile(row) });
}

export async function deleteProfile(request, env, params) {
  const ctx = await requireAuth(request, env);
  const res = await env.DB.prepare(
    "DELETE FROM health_profiles WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).run();
  if (!res.meta || res.meta.changes === 0) {
    throw new ApiError(404, "not_found", "Health profile not found");
  }
  return json({ ok: true, id: params.id });
}

/* ------------------------------------------------------------------ *
 * 3.1 Height & Weight Measurements
 * ------------------------------------------------------------------ */

function serializeMeasurement(r) {
  const heightCm = r.height_cm !== null ? Number(r.height_cm) : null;
  const weightKg = r.weight_kg !== null ? Number(r.weight_kg) : null;
  return {
    id: r.id,
    familyId: r.family_id,
    profileId: r.profile_id,
    heightCm,
    weightKg,
    bmi: computeBmi(heightCm, weightKg),
    recordedAt: r.recorded_at,
    recordedByUserId: r.recorded_by_user_id,
    recordedByName: r.recorded_by_name,
    notes: r.notes,
    createdAt: r.created_at,
  };
}

async function assertProfileInFamily(db, profileId, familyId) {
  const profile = await db.prepare(
    "SELECT id, member_name FROM health_profiles WHERE id = ? AND family_id = ?"
  ).bind(profileId, familyId).first();
  if (!profile) throw new ApiError(404, "not_found", "Health profile not found");
  return profile;
}

export async function listMeasurements(request, env, params) {
  const ctx = await requireAuth(request, env);
  const profile = await assertProfileInFamily(env.DB, params.id, ctx.familyId);

  const res = await env.DB.prepare(
    `SELECT m.*, u.full_name AS recorded_by_name
     FROM health_measurements m
     JOIN users u ON u.id = m.recorded_by_user_id
     WHERE m.profile_id = ? AND m.family_id = ?
     ORDER BY m.recorded_at DESC`
  ).bind(params.id, ctx.familyId).all();

  return json({
    profileId: profile.id,
    memberName: profile.member_name,
    measurements: (res.results || []).map(serializeMeasurement),
  });
}

export async function createMeasurement(request, env, params) {
  const ctx = await requireAuth(request, env);
  await assertProfileInFamily(env.DB, params.id, ctx.familyId);

  const body = await readJson(request);
  const heightCm = optionalNumber(body, "heightCm", { min: 0, exclusiveMin: true, max: 300 });
  const weightKg = optionalNumber(body, "weightKg", { min: 0, exclusiveMin: true, max: 500 });
  if (heightCm === null && weightKg === null) {
    throw new ApiError(400, "invalid_field", "Provide at least heightCm or weightKg");
  }
  const recordedAt = optionalIsoTimestamp(body, "recordedAt");
  const notes = optionalString(body, "notes", 300);
  const id = randomId();
  const now = nowIso();

  await env.DB.prepare(
    `INSERT INTO health_measurements (
       id, family_id, profile_id, height_cm, weight_kg, recorded_at, recorded_by_user_id, notes, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, ctx.familyId, params.id, heightCm, weightKg, recordedAt, ctx.userId, notes, now).run();

  const row = await env.DB.prepare(
    `SELECT m.*, u.full_name AS recorded_by_name
     FROM health_measurements m JOIN users u ON u.id = m.recorded_by_user_id
     WHERE m.id = ? AND m.family_id = ?`
  ).bind(id, ctx.familyId).first();

  return json({ measurement: serializeMeasurement(row) }, 201);
}

export async function deleteMeasurement(request, env, params) {
  const ctx = await requireAuth(request, env);
  const res = await env.DB.prepare(
    "DELETE FROM health_measurements WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).run();
  if (!res.meta || res.meta.changes === 0) {
    throw new ApiError(404, "not_found", "Health measurement not found");
  }
  return json({ ok: true, id: params.id });
}

/* ------------------------------------------------------------------ *
 * 3.2 Fever Manager (Temperature + Medicine Given + Timestamp)
 * ------------------------------------------------------------------ */

function serializeFeverLog(r) {
  return {
    id: r.id,
    familyId: r.family_id,
    profileId: r.profile_id,
    temperature: Number(r.temperature),
    temperatureUnit: r.temperature_unit,
    medicineGiven: r.medicine_given,
    dosage: r.dosage,
    symptoms: r.symptoms,
    recordedAt: r.recorded_at,
    recordedByUserId: r.recorded_by_user_id,
    recordedByName: r.recorded_by_name,
    notes: r.notes,
    createdAt: r.created_at,
  };
}

export async function listFeverLogs(request, env, params) {
  const ctx = await requireAuth(request, env);
  const profile = await assertProfileInFamily(env.DB, params.id, ctx.familyId);

  const res = await env.DB.prepare(
    `SELECT f.*, u.full_name AS recorded_by_name
     FROM fever_logs f
     JOIN users u ON u.id = f.recorded_by_user_id
     WHERE f.profile_id = ? AND f.family_id = ?
     ORDER BY f.recorded_at DESC`
  ).bind(params.id, ctx.familyId).all();

  return json({
    profileId: profile.id,
    memberName: profile.member_name,
    feverLogs: (res.results || []).map(serializeFeverLog),
  });
}

export async function createFeverLog(request, env, params) {
  const ctx = await requireAuth(request, env);
  await assertProfileInFamily(env.DB, params.id, ctx.familyId);

  const body = await readJson(request);
  const temperatureUnit = requireEnum(body, "temperatureUnit", ["F", "C"], "F");
  const tempRange = temperatureUnit === "F" ? { min: 90, max: 112 } : { min: 32, max: 45 };
  const temperature = requireNumber(body, "temperature", tempRange);
  const medicineGiven = optionalString(body, "medicineGiven", 200);
  const dosage = optionalString(body, "dosage", 100);
  const symptoms = optionalString(body, "symptoms", 300);
  const recordedAt = optionalIsoTimestamp(body, "recordedAt");
  const notes = optionalString(body, "notes", 300);
  const id = randomId();
  const now = nowIso();

  await env.DB.prepare(
    `INSERT INTO fever_logs (
       id, family_id, profile_id, temperature, temperature_unit, medicine_given,
       dosage, symptoms, recorded_at, recorded_by_user_id, notes, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id, ctx.familyId, params.id, temperature, temperatureUnit, medicineGiven,
    dosage, symptoms, recordedAt, ctx.userId, notes, now
  ).run();

  const row = await env.DB.prepare(
    `SELECT f.*, u.full_name AS recorded_by_name
     FROM fever_logs f JOIN users u ON u.id = f.recorded_by_user_id
     WHERE f.id = ? AND f.family_id = ?`
  ).bind(id, ctx.familyId).first();

  return json({ feverLog: serializeFeverLog(row) }, 201);
}

export async function deleteFeverLog(request, env, params) {
  const ctx = await requireAuth(request, env);
  const res = await env.DB.prepare(
    "DELETE FROM fever_logs WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).run();
  if (!res.meta || res.meta.changes === 0) {
    throw new ApiError(404, "not_found", "Fever log not found");
  }
  return json({ ok: true, id: params.id });
}
