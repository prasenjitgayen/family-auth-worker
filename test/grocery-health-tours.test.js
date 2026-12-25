import assert from "node:assert/strict";
import test from "node:test";
import { apiCall, createTestEnv } from "./helpers/d1-sqlite.js";

async function setupTwoMemberFamily(env) {
  const creator = await apiCall(env, "POST", "/v1/auth/register-family", {
    body: {
      familyName: "Patel Family",
      fullName: "Kiran Patel",
      mobileNumber: "9822222221",
      password: "password123",
    },
  });
  const adminToken = creator.data.accessToken;

  const inv = await apiCall(env, "POST", "/v1/family/invites", {
    token: adminToken,
    body: { mobileNumber: "9822222222", inviteeName: "Meera Patel" },
  });

  const member = await apiCall(env, "POST", "/v1/auth/register-invited", {
    body: {
      mobileNumber: "9822222222",
      inviteCode: inv.data.invite.inviteCode,
      fullName: "Meera Patel",
      password: "password456",
    },
  });

  return {
    adminToken,
    memberToken: member.data.accessToken,
    adminId: creator.data.user.id,
    memberId: member.data.user.id,
  };
}

test("grocery master list + requirement list tracks who added and who marked done with timestamps", async () => {
  const env = createTestEnv();
  const { adminToken, memberToken, adminId, memberId } = await setupTwoMemberFamily(env);

  // 2.1 Add item to Master List
  const masterRes = await apiCall(env, "POST", "/v1/grocery/master", {
    token: adminToken,
    body: { name: "Basmati Rice", category: "Grains", defaultQuantity: 5, defaultUnit: "kg" },
  });
  assert.equal(masterRes.status, 201);
  const masterId = masterRes.data.item.id;

  // 2.2 Admin adds item from Master List to Requirement List
  const reqRes = await apiCall(env, "POST", "/v1/grocery/requirements", {
    token: adminToken,
    body: { masterItemId: masterId, month: "2026-12" },
  });
  assert.equal(reqRes.status, 201);
  assert.equal(reqRes.data.item.itemName, "Basmati Rice");
  assert.equal(reqRes.data.item.quantity, 5);
  assert.equal(reqRes.data.item.status, "PENDING");
  assert.equal(reqRes.data.item.addedByUserId, adminId);
  assert.equal(reqRes.data.item.addedByName, "Kiran Patel");
  assert.ok(reqRes.data.item.addedAt);
  assert.equal(reqRes.data.item.doneByUserId, null);

  // Member marks the item DONE -> records Meera Patel + doneAt timestamp
  const doneRes = await apiCall(env, "PATCH", `/v1/grocery/requirements/${reqRes.data.item.id}/done`, {
    token: memberToken,
  });
  assert.equal(doneRes.status, 200);
  assert.equal(doneRes.data.item.status, "DONE");
  assert.equal(doneRes.data.item.addedByName, "Kiran Patel");
  assert.equal(doneRes.data.item.doneByUserId, memberId);
  assert.equal(doneRes.data.item.doneByName, "Meera Patel");
  assert.ok(doneRes.data.item.doneAt);

  // Reopen resets done fields
  const reopenRes = await apiCall(env, "PATCH", `/v1/grocery/requirements/${reqRes.data.item.id}/reopen`, {
    token: adminToken,
  });
  assert.equal(reopenRes.status, 200);
  assert.equal(reopenRes.data.item.status, "PENDING");
  assert.equal(reopenRes.data.item.doneByUserId, null);
  assert.equal(reopenRes.data.item.doneAt, null);
});

test("health records track height/weight + BMI and fever manager tracks temperature, medicine & timestamp", async () => {
  const env = createTestEnv();
  const { adminToken, memberToken } = await setupTwoMemberFamily(env);

  // Add dependent child profile
  const childRes = await apiCall(env, "POST", "/v1/health-records/profiles", {
    token: adminToken,
    body: {
      memberName: "Aarav Patel",
      relation: "Son",
      dateOfBirth: "2020-05-14",
      bloodGroup: "O+",
    },
  });
  assert.equal(childRes.status, 201);
  const childId = childRes.data.profile.id;

  // Log height & weight
  const measRes = await apiCall(env, "POST", `/v1/health-records/profiles/${childId}/measurements`, {
    token: memberToken,
    body: { heightCm: 115, weightKg: 21.5, notes: "Annual checkup" },
  });
  assert.equal(measRes.status, 201);
  assert.equal(measRes.data.measurement.recordedByName, "Meera Patel");
  assert.equal(measRes.data.measurement.bmi, 16.3);

  // Log fever entry with medicine + timestamp
  const feverRes = await apiCall(env, "POST", `/v1/health-records/profiles/${childId}/fever-logs`, {
    token: adminToken,
    body: {
      temperature: 101.6,
      temperatureUnit: "F",
      medicineGiven: "Calpol Syrup",
      dosage: "5 ml",
      symptoms: "Mild chills",
      recordedAt: "2026-12-25T10:30:00.000Z",
    },
  });
  assert.equal(feverRes.status, 201);
  assert.equal(feverRes.data.feverLog.temperature, 101.6);
  assert.equal(feverRes.data.feverLog.medicineGiven, "Calpol Syrup");
  assert.equal(feverRes.data.feverLog.recordedAt, "2026-12-25T10:30:00.000Z");

  // Profiles list reflects latest vitals & fever
  const profilesRes = await apiCall(env, "GET", "/v1/health-records/profiles", { token: memberToken });
  const aarav = profilesRes.data.profiles.find((p) => p.id === childId);
  assert.equal(aarav.latestHeightCm, 115);
  assert.equal(aarav.latestWeightKg, 21.5);
  assert.equal(aarav.latestFeverTemp, 101.6);
});

test("tours support multi-payer expenses, strict payer-sum validation, and settlement calculation", async () => {
  const env = createTestEnv();
  const { adminToken, memberToken, adminId, memberId } = await setupTwoMemberFamily(env);

  // 4.1 Create Tour with 3 participants
  const tourRes = await apiCall(env, "POST", "/v1/tours", {
    token: adminToken,
    body: {
      title: "Winter Manali Trip",
      destination: "Manali, HP",
      startDate: "2026-12-20",
      endDate: "2026-12-25",
      modeOfJourney: "Car",
      participants: [
        { participantName: "Kiran", userId: adminId },
        { participantName: "Meera", userId: memberId },
        { participantName: "Uncle Ravi" },
      ],
    },
  });
  assert.equal(tourRes.status, 201);
  const tourId = tourRes.data.tour.id;
  const [pKiran, pMeera, pRavi] = tourRes.data.participants;

  // Reject when sum of payers != totalAmount
  const mismatchRes = await apiCall(env, "POST", `/v1/tours/${tourId}/expenses`, {
    token: adminToken,
    body: {
      item: "Hotel Booking",
      totalAmount: 10000,
      expenseDate: "2026-12-20",
      payers: [
        { participantId: pKiran.id, paidAmount: 5000 },
        { participantId: pMeera.id, paidAmount: 3000 },
      ],
    },
  });
  assert.equal(mismatchRes.status, 400);
  assert.equal(mismatchRes.data.error.code, "payer_sum_mismatch");

  // 4.2 Add expense paid by MULTIPLE participants (Kiran 6000 + Meera 3000 = 9000)
  const exp1 = await apiCall(env, "POST", `/v1/tours/${tourId}/expenses`, {
    token: adminToken,
    body: {
      item: "Resort Stay",
      totalAmount: 9000,
      category: "Accommodation",
      expenseDate: "2026-12-20",
      payers: [
        { participantId: pKiran.id, paidAmount: 6000 },
        { participantId: pMeera.id, paidAmount: 3000 },
      ],
    },
  });
  assert.equal(exp1.status, 201);
  assert.equal(exp1.data.expense.payers.length, 2);

  // Add second expense paid by Meera (3000) -> Total = 12000, share = 4000 each
  // Kiran paid 6000 (+2000), Meera paid 6000 (+2000), Ravi paid 0 (-4000)
  const exp2 = await apiCall(env, "POST", `/v1/tours/${tourId}/expenses`, {
    token: memberToken,
    body: {
      item: "Fuel & Tolls",
      totalAmount: 3000,
      category: "Transport",
      expenseDate: "2026-12-21",
      payers: [{ participantId: pMeera.id, paidAmount: 3000 }],
    },
  });
  assert.equal(exp2.status, 201);

  // Verify settlement
  const settleRes = await apiCall(env, "GET", `/v1/tours/${tourId}/settlement`, { token: adminToken });
  assert.equal(settleRes.status, 200);
  assert.equal(settleRes.data.totalExpense, 12000);
  assert.equal(settleRes.data.equalShare, 4000);
  assert.equal(settleRes.data.transfers.length, 2);
  assert.equal(
    settleRes.data.transfers.reduce((sum, t) => sum + t.amount, 0),
    4000
  );
  assert.ok(settleRes.data.transfers.every((t) => t.fromParticipantId === pRavi.id));
});
