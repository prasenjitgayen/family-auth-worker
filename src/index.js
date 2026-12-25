import { assertConfigured, config } from "./lib/config.js";
import { ApiError, fail, json } from "./lib/http.js";
import * as auth from "./routes/auth.js";
import * as family from "./routes/family.js";
import * as finance from "./routes/finance.js";
import * as grocery from "./routes/grocery.js";
import * as health from "./routes/health.js";
import * as tours from "./routes/tours.js";

/* ------------------------------------------------------------------ *
 * Route Table (/v1)
 * ------------------------------------------------------------------ */

const ROUTES = [
  // Health check
  ["GET", "/v1/health", () => json({ status: "ok", service: "family-auth-worker", time: new Date().toISOString() })],

  // Authentication
  ["POST", "/v1/auth/register-family", auth.registerFamily],
  ["POST", "/v1/auth/register-invited", auth.registerInvited],
  ["POST", "/v1/auth/login", auth.login],
  ["POST", "/v1/auth/refresh", auth.refresh],
  ["POST", "/v1/auth/logout", auth.logout],
  ["POST", "/v1/auth/password", auth.changePassword],
  ["GET", "/v1/auth/me", auth.me],

  // Family & Invites
  ["GET", "/v1/family/members", family.listMembers],
  ["PATCH", "/v1/family", family.updateFamily],
  ["GET", "/v1/family/invites", family.listInvites],
  ["POST", "/v1/family/invites", family.createInvite],
  ["DELETE", /^\/v1\/family\/invites\/([^/]+)$/, family.revokeInvite, ["inviteId"]],
  ["DELETE", /^\/v1\/family\/members\/([^/]+)$/, family.removeMember, ["memberId"]],

  // 1. Financial Information
  ["GET", "/v1/finance/summary", finance.getFinanceSummary],

  ["GET", "/v1/finance/budgets", finance.listBudgets],
  ["POST", "/v1/finance/budgets", finance.upsertBudget],
  ["PUT", /^\/v1\/finance\/budgets\/([^/]+)$/, finance.updateBudget, ["id"]],
  ["DELETE", /^\/v1\/finance\/budgets\/([^/]+)$/, finance.deleteBudget, ["id"]],

  ["GET", "/v1/finance/expenses", finance.listExpenses],
  ["POST", "/v1/finance/expenses", finance.createExpense],
  ["PUT", /^\/v1\/finance\/expenses\/([^/]+)$/, finance.updateExpense, ["id"]],
  ["DELETE", /^\/v1\/finance\/expenses\/([^/]+)$/, finance.deleteExpense, ["id"]],

  ["GET", "/v1/finance/loans", finance.listLoans],
  ["POST", "/v1/finance/loans", finance.createLoan],
  ["PUT", /^\/v1\/finance\/loans\/([^/]+)$/, finance.updateLoan, ["id"]],
  ["DELETE", /^\/v1\/finance\/loans\/([^/]+)$/, finance.deleteLoan, ["id"]],

  ["GET", "/v1/finance/insurances", finance.listInsurances],
  ["POST", "/v1/finance/insurances", finance.createInsurance],
  ["PUT", /^\/v1\/finance\/insurances\/([^/]+)$/, finance.updateInsurance, ["id"]],
  ["DELETE", /^\/v1\/finance\/insurances\/([^/]+)$/, finance.deleteInsurance, ["id"]],

  ["GET", "/v1/finance/investments", finance.listInvestments],
  ["POST", "/v1/finance/investments", finance.createInvestment],
  ["PUT", /^\/v1\/finance\/investments\/([^/]+)$/, finance.updateInvestment, ["id"]],
  ["DELETE", /^\/v1\/finance\/investments\/([^/]+)$/, finance.deleteInvestment, ["id"]],

  // 2. Monthly Grocery List
  ["GET", "/v1/grocery/master", grocery.listMasterItems],
  ["POST", "/v1/grocery/master", grocery.createMasterItem],
  ["PUT", /^\/v1\/grocery\/master\/([^/]+)$/, grocery.updateMasterItem, ["id"]],
  ["DELETE", /^\/v1\/grocery\/master\/([^/]+)$/, grocery.deleteMasterItem, ["id"]],

  ["GET", "/v1/grocery/requirements", grocery.listRequirements],
  ["POST", "/v1/grocery/requirements", grocery.createRequirement],
  ["PATCH", /^\/v1\/grocery\/requirements\/([^/]+)\/done$/, grocery.markRequirementDone, ["id"]],
  ["PATCH", /^\/v1\/grocery\/requirements\/([^/]+)\/reopen$/, grocery.reopenRequirement, ["id"]],
  ["DELETE", /^\/v1\/grocery\/requirements\/([^/]+)$/, grocery.deleteRequirement, ["id"]],

  // 3. Family Member Health Record & Fever Manager
  ["GET", "/v1/health-records/profiles", health.listProfiles],
  ["POST", "/v1/health-records/profiles", health.createProfile],
  ["PUT", /^\/v1\/health-records\/profiles\/([^/]+)$/, health.updateProfile, ["id"]],
  ["DELETE", /^\/v1\/health-records\/profiles\/([^/]+)$/, health.deleteProfile, ["id"]],

  ["GET", /^\/v1\/health-records\/profiles\/([^/]+)\/measurements$/, health.listMeasurements, ["id"]],
  ["POST", /^\/v1\/health-records\/profiles\/([^/]+)\/measurements$/, health.createMeasurement, ["id"]],
  ["DELETE", /^\/v1\/health-records\/measurements\/([^/]+)$/, health.deleteMeasurement, ["id"]],

  ["GET", /^\/v1\/health-records\/profiles\/([^/]+)\/fever-logs$/, health.listFeverLogs, ["id"]],
  ["POST", /^\/v1\/health-records\/profiles\/([^/]+)\/fever-logs$/, health.createFeverLog, ["id"]],
  ["DELETE", /^\/v1\/health-records\/fever-logs\/([^/]+)$/, health.deleteFeverLog, ["id"]],

  // 4. Tour Expense Details
  ["GET", "/v1/tours", tours.listTours],
  ["POST", "/v1/tours", tours.createTour],
  ["GET", /^\/v1\/tours\/([^/]+)\/settlement$/, tours.getTourSettlement, ["id"]],
  ["GET", /^\/v1\/tours\/([^/]+)\/expenses$/, tours.listTourExpenses, ["id"]],
  ["POST", /^\/v1\/tours\/([^/]+)\/expenses$/, tours.createTourExpense, ["id"]],
  ["PUT", /^\/v1\/tours\/([^/]+)\/expenses\/([^/]+)$/, tours.updateTourExpense, ["id", "expenseId"]],
  ["DELETE", /^\/v1\/tours\/([^/]+)\/expenses\/([^/]+)$/, tours.deleteTourExpense, ["id", "expenseId"]],
  ["POST", /^\/v1\/tours\/([^/]+)\/participants$/, tours.addParticipant, ["id"]],
  ["DELETE", /^\/v1\/tours\/([^/]+)\/participants\/([^/]+)$/, tours.deleteParticipant, ["id", "participantId"]],
  ["GET", /^\/v1\/tours\/([^/]+)$/, tours.getTour, ["id"]],
  ["PUT", /^\/v1\/tours\/([^/]+)$/, tours.updateTour, ["id"]],
  ["DELETE", /^\/v1\/tours\/([^/]+)$/, tours.deleteTour, ["id"]],
];

function matchRoute(method, path) {
  for (const [routeMethod, routePath, handler, paramNames] of ROUTES) {
    if (routeMethod !== method) continue;
    if (typeof routePath === "string" && routePath === path) {
      return { handler, params: {} };
    }
    if (routePath instanceof RegExp) {
      const m = routePath.exec(path);
      if (m) {
        const names = Array.isArray(paramNames) ? paramNames : [paramNames || "id"];
        const params = Object.fromEntries(
          names.map((name, idx) => [name, decodeURIComponent(m[idx + 1])])
        );
        return { handler, params };
      }
    }
  }
  return null;
}

function corsHeaders(env) {
  return {
    "access-control-allow-origin": config(env).allowedOrigin,
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-max-age": "86400",
  };
}

function withCors(response, env) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(env))) {
    headers.set(key, value);
  }
  return new Response(response.body, { status: response.status, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method.toUpperCase();

    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    try {
      if (path !== "/v1/health") {
        assertConfigured(env);
      }

      const route = matchRoute(method, path);
      if (!route) {
        throw new ApiError(404, "not_found", `No route for ${method} ${path}`);
      }

      const response = await route.handler(request, env, route.params);
      return withCors(response, env);
    } catch (error) {
      return withCors(fail(error), env);
    }
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      env.DB.prepare("DELETE FROM sessions WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now')").run()
    );
  },
};
