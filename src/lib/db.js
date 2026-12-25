export async function createSession(db, { tokenHash, userId, familyId, expiresAt, maxActiveSessions = 5 }) {
  const keepCount = Math.max(0, maxActiveSessions - 1);
  await db.batch([
    db.prepare(
      `DELETE FROM sessions
       WHERE user_id = ?
         AND token_hash NOT IN (
           SELECT token_hash FROM sessions
           WHERE user_id = ?
           ORDER BY created_at DESC
           LIMIT ?
         )`
    ).bind(userId, userId, keepCount),
    db.prepare(
      `INSERT INTO sessions (token_hash, user_id, family_id, expires_at)
       VALUES (?, ?, ?, ?)`
    ).bind(tokenHash, userId, familyId, expiresAt),
  ]);
}

export async function revokeSession(db, tokenHash) {
  await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
}

export async function revokeAllUserSessions(db, userId) {
  await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId).run();
}

export async function findActiveUserById(db, userId) {
  return db.prepare(
    `SELECT u.id, u.family_id, u.full_name, u.mobile_number, u.role, u.is_active, u.created_at,
            f.name AS family_name, f.currency_code
     FROM users u
     JOIN families f ON f.id = u.family_id
     WHERE u.id = ? AND u.is_active = 1`
  ).bind(userId).first();
}

export async function findUserByMobile(db, mobileNumber) {
  return db.prepare(
    `SELECT u.id, u.family_id, u.full_name, u.mobile_number, u.password_hash, u.role, u.is_active, u.created_at,
            f.name AS family_name, f.currency_code
     FROM users u
     JOIN families f ON f.id = u.family_id
     WHERE u.mobile_number = ?`
  ).bind(mobileNumber).first();
}

export function serializeUser(row) {
  return {
    id: row.id,
    familyId: row.family_id,
    familyName: row.family_name,
    currencyCode: row.currency_code || "INR",
    fullName: row.full_name,
    mobileNumber: row.mobile_number,
    role: row.role,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
  };
}
