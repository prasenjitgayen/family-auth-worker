import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import worker from "../../src/index.js";

const SCHEMA_PATH = fileURLToPath(new URL("../../migrations/0001_initial_schema.sql", import.meta.url));
const SCHEMA_SQL = readFileSync(SCHEMA_PATH, "utf8");

/**
 * Lightweight Cloudflare D1 adapter backed by Node's built-in in-memory SQLite.
 * Executes real SQL, CHECK/UNIQUE/FOREIGN KEY constraints, and transactional batches.
 */
export function createTestD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA_SQL);

  function wrapStatement(sql, params = []) {
    return {
      sql,
      params,
      bind(...values) {
        return wrapStatement(sql, values.map((v) => (v === undefined ? null : v)));
      },
      async first() {
        const row = db.prepare(sql).get(...params);
        return row === undefined ? null : { ...row };
      },
      async all() {
        const rows = db.prepare(sql).all(...params);
        return { success: true, results: rows.map((r) => ({ ...r })) };
      },
      async run() {
        const info = db.prepare(sql).run(...params);
        return {
          success: true,
          meta: {
            changes: Number(info.changes || 0),
            last_row_id: Number(info.lastInsertRowid || 0),
          },
        };
      },
    };
  }

  return {
    raw: db,
    prepare(sql) {
      return wrapStatement(sql, []);
    },
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const results = [];
        for (const stmt of statements) {
          const isSelect = /^\s*SELECT/i.test(stmt.sql);
          results.push(isSelect ? await stmt.all() : await stmt.run());
        }
        db.exec("COMMIT");
        return results;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

export function createTestEnv() {
  return {
    DB: createTestD1(),
    JWT_SECRET: "test-secret-key-at-least-32-characters-long-12345",
    ACCESS_TTL_SECONDS: "900",
    REFRESH_TTL_SECONDS: "2592000",
    INVITE_TTL_HOURS: "168",
    PBKDF2_ITERATIONS: "1000", // fast in tests; 100000 in wrangler.toml
    MAX_ACTIVE_SESSIONS: "5",
    ALLOWED_ORIGIN: "*",
  };
}

export async function apiCall(env, method, path, { token, body } = {}) {
  const headers = {};
  if (token) headers["authorization"] = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";

  const req = new Request(`https://worker.test${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const res = await worker.fetch(req, env);
  const data = res.status === 204 ? null : await res.json();
  return { status: res.status, data, headers: res.headers };
}
