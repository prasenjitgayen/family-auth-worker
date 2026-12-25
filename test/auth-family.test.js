import assert from "node:assert/strict";
import test from "node:test";
import { apiCall, createTestEnv } from "./helpers/d1-sqlite.js";

test("health endpoint works without auth", async () => {
  const env = createTestEnv();
  const res = await apiCall(env, "GET", "/v1/health");
  assert.equal(res.status, 200);
  assert.equal(res.data.status, "ok");
  assert.equal(res.data.service, "family-auth-worker");
});

test("creator onboarding, invite-gated member join, refresh rotation, and member deactivation", async () => {
  const env = createTestEnv();

  // 1. Creator registers a family
  const createRes = await apiCall(env, "POST", "/v1/auth/register-family", {
    body: {
      familyName: "Sharma Family",
      fullName: "Raj Sharma",
      mobileNumber: "9876543210",
      password: "secret-pin-1234",
    },
  });
  assert.equal(createRes.status, 201);
  assert.equal(createRes.data.user.role, "ADMIN");
  assert.equal(createRes.data.user.mobileNumber, "+919876543210");
  const adminToken = createRes.data.accessToken;

  // 2. Uninvited mobile number cannot join
  const uninvitedRes = await apiCall(env, "POST", "/v1/auth/register-invited", {
    body: {
      mobileNumber: "9123456789",
      inviteCode: "ABCDEF",
      fullName: "Intruder",
      password: "password123",
    },
  });
  assert.equal(uninvitedRes.status, 403);
  assert.equal(uninvitedRes.data.error.code, "invalid_or_expired_invite");

  // 3. Admin invites spouse by mobile number
  const inviteRes = await apiCall(env, "POST", "/v1/family/invites", {
    token: adminToken,
    body: {
      mobileNumber: "9123456789",
      inviteeName: "Priya Sharma",
    },
  });
  assert.equal(inviteRes.status, 201);
  const inviteCode = inviteRes.data.invite.inviteCode;
  assert.equal(inviteCode.length, 6);

  // 4. Wrong invite code is rejected
  const wrongCodeRes = await apiCall(env, "POST", "/v1/auth/register-invited", {
    body: {
      mobileNumber: "9123456789",
      inviteCode: "WRONG1",
      fullName: "Priya Sharma",
      password: "priya-password",
    },
  });
  assert.equal(wrongCodeRes.status, 403);

  // 5. Correct invite code succeeds and joins the SAME family
  const joinRes = await apiCall(env, "POST", "/v1/auth/register-invited", {
    body: {
      mobileNumber: "+91 91234-56789",
      inviteCode,
      fullName: "Priya Sharma",
      password: "priya-password",
    },
  });
  assert.equal(joinRes.status, 201);
  assert.equal(joinRes.data.user.role, "MEMBER");
  assert.equal(joinRes.data.user.familyId, createRes.data.user.familyId);
  const memberToken = joinRes.data.accessToken;
  const memberRefresh = joinRes.data.refreshToken;

  // 6. Regular MEMBER cannot invite other users
  const forbiddenInvite = await apiCall(env, "POST", "/v1/family/invites", {
    token: memberToken,
    body: { mobileNumber: "9998887776" },
  });
  assert.equal(forbiddenInvite.status, 403);

  // 7. Refresh token rotates and invalidates old refresh token
  const refreshRes = await apiCall(env, "POST", "/v1/auth/refresh", {
    body: { refreshToken: memberRefresh },
  });
  assert.equal(refreshRes.status, 200);
  const rotatedAccess = refreshRes.data.accessToken;
  const rotatedRefresh = refreshRes.data.refreshToken;
  assert.notEqual(rotatedRefresh, memberRefresh);

  const reuseOldRefresh = await apiCall(env, "POST", "/v1/auth/refresh", {
    body: { refreshToken: memberRefresh },
  });
  assert.equal(reuseOldRefresh.status, 401);

  // 8. Admin removes member -> member's access and refresh tokens stop working immediately
  const removeRes = await apiCall(env, "DELETE", `/v1/family/members/${joinRes.data.user.id}`, {
    token: adminToken,
  });
  assert.equal(removeRes.status, 200);

  const blockedMe = await apiCall(env, "GET", "/v1/auth/me", { token: rotatedAccess });
  assert.equal(blockedMe.status, 401);

  const blockedRefresh = await apiCall(env, "POST", "/v1/auth/refresh", {
    body: { refreshToken: rotatedRefresh },
  });
  assert.equal(blockedRefresh.status, 401);
});

test("strict cross-family tenant isolation blocks access to another family's records", async () => {
  const env = createTestEnv();

  // Register Family A
  const famA = await apiCall(env, "POST", "/v1/auth/register-family", {
    body: {
      familyName: "Family A",
      fullName: "Alice",
      mobileNumber: "9000000001",
      password: "passwordA",
    },
  });
  const tokenA = famA.data.accessToken;

  // Register Family B
  const famB = await apiCall(env, "POST", "/v1/auth/register-family", {
    body: {
      familyName: "Family B",
      fullName: "Bob",
      mobileNumber: "9000000002",
      password: "passwordB",
    },
  });
  const tokenB = famB.data.accessToken;

  // Family A creates an expense, grocery item, health profile, and tour
  const expA = await apiCall(env, "POST", "/v1/finance/expenses", {
    token: tokenA,
    body: { category: "Food", title: "Dinner", amount: 1200, expenseDate: "2026-12-20" },
  });
  assert.equal(expA.status, 201);

  const grocA = await apiCall(env, "POST", "/v1/grocery/requirements", {
    token: tokenA,
    body: { itemName: "Milk", quantity: 2, unit: "L", month: "2026-12" },
  });
  assert.equal(grocA.status, 201);

  const tourA = await apiCall(env, "POST", "/v1/tours", {
    token: tokenA,
    body: {
      destination: "Goa",
      startDate: "2026-12-24",
      endDate: "2026-12-28",
      modeOfJourney: "Flight",
      participants: ["Alice"],
    },
  });
  assert.equal(tourA.status, 201);

  // Family B lists its own data -> sees zero items from Family A
  assert.equal((await apiCall(env, "GET", "/v1/finance/expenses", { token: tokenB })).data.expenses.length, 0);
  assert.equal((await apiCall(env, "GET", "/v1/grocery/requirements?month=2026-12", { token: tokenB })).data.items.length, 0);
  assert.equal((await apiCall(env, "GET", "/v1/tours", { token: tokenB })).data.tours.length, 0);

  // Family B tries to mutate or read Family A's records directly by ID -> 404
  assert.equal((await apiCall(env, "DELETE", `/v1/finance/expenses/${expA.data.expense.id}`, { token: tokenB })).status, 404);
  assert.equal((await apiCall(env, "PATCH", `/v1/grocery/requirements/${grocA.data.item.id}/done`, { token: tokenB })).status, 404);
  assert.equal((await apiCall(env, "GET", `/v1/tours/${tourA.data.tour.id}`, { token: tokenB })).status, 404);
  assert.equal((await apiCall(env, "DELETE", `/v1/tours/${tourA.data.tour.id}`, { token: tokenB })).status, 404);
});
