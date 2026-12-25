import { requireAuth } from "../lib/authenticate.js";
import { randomId } from "../lib/crypto.js";
import {
  ApiError,
  json,
  nowIso,
  optionalString,
  readJson,
  requireDate,
  requireNumber,
  requireString,
} from "../lib/http.js";

function round2(n) {
  return Math.round(n * 100) / 100;
}

function serializeTour(r) {
  return {
    id: r.id,
    familyId: r.family_id,
    title: r.title,
    destination: r.destination,
    startDate: r.start_date,
    endDate: r.end_date,
    modeOfJourney: r.mode_of_journey,
    notes: r.notes,
    participantCount: r.participant_count !== undefined ? Number(r.participant_count) : undefined,
    totalExpense: r.total_expense !== undefined ? Number(r.total_expense) : undefined,
    createdBy: r.created_by,
    createdByName: r.created_by_name,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function serializeParticipant(r) {
  return {
    id: r.id,
    tourId: r.tour_id,
    userId: r.user_id,
    participantName: r.participant_name,
    createdAt: r.created_at,
  };
}

async function assertTourInFamily(db, tourId, familyId) {
  const tour = await db.prepare(
    `SELECT t.*, u.full_name AS created_by_name
     FROM tours t JOIN users u ON u.id = t.created_by
     WHERE t.id = ? AND t.family_id = ?`
  ).bind(tourId, familyId).first();
  if (!tour) throw new ApiError(404, "not_found", "Tour not found");
  return tour;
}

async function loadTourExpensesWithPayers(db, tourId, familyId) {
  const [expensesRes, payersRes] = await Promise.all([
    db.prepare(
      `SELECT e.*, u.full_name AS created_by_name
       FROM tour_expenses e
       JOIN users u ON u.id = e.created_by
       WHERE e.tour_id = ? AND e.family_id = ?
       ORDER BY e.expense_date DESC, e.created_at DESC`
    ).bind(tourId, familyId).all(),
    db.prepare(
      `SELECT p.id, p.expense_id, p.participant_id, p.paid_amount, tp.participant_name
       FROM tour_expense_payers p
       JOIN tour_participants tp ON tp.id = p.participant_id
       WHERE p.tour_id = ? AND p.family_id = ?
       ORDER BY tp.participant_name ASC`
    ).bind(tourId, familyId).all(),
  ]);

  const payersByExpense = new Map();
  for (const row of payersRes.results || []) {
    const list = payersByExpense.get(row.expense_id) || [];
    list.push({
      id: row.id,
      participantId: row.participant_id,
      participantName: row.participant_name,
      paidAmount: Number(row.paid_amount),
    });
    payersByExpense.set(row.expense_id, list);
  }

  return (expensesRes.results || []).map((e) => ({
    id: e.id,
    tourId: e.tour_id,
    familyId: e.family_id,
    item: e.item,
    totalAmount: Number(e.total_amount),
    category: e.category,
    expenseDate: e.expense_date,
    notes: e.notes,
    createdBy: e.created_by,
    createdByName: e.created_by_name,
    createdAt: e.created_at,
    updatedAt: e.updated_at,
    payers: payersByExpense.get(e.id) || [],
  }));
}

async function validatePayers(db, tourId, familyId, totalAmount, rawPayers) {
  if (!Array.isArray(rawPayers) || rawPayers.length === 0) {
    throw new ApiError(400, "invalid_payers", "payers must be a non-empty array of { participantId, paidAmount }");
  }

  const participantsRes = await db.prepare(
    "SELECT id, participant_name FROM tour_participants WHERE tour_id = ? AND family_id = ?"
  ).bind(tourId, familyId).all();

  const validParticipantIds = new Set((participantsRes.results || []).map((p) => p.id));
  const seen = new Set();
  const normalized = [];
  let sum = 0;

  for (let i = 0; i < rawPayers.length; i++) {
    const entry = rawPayers[i];
    if (!entry || typeof entry !== "object") {
      throw new ApiError(400, "invalid_payers", `payers[${i}] must be an object`);
    }
    const participantId = requireString(entry, "participantId", { min: 1, max: 64 });
    if (!validParticipantIds.has(participantId)) {
      throw new ApiError(400, "invalid_participant", `Participant ${participantId} is not part of this tour`);
    }
    if (seen.has(participantId)) {
      throw new ApiError(400, "duplicate_payer", `Participant ${participantId} is listed multiple times`);
    }
    seen.add(participantId);

    const paidAmount = requireNumber(entry, "paidAmount", { min: 0, exclusiveMin: true });
    sum += paidAmount;
    normalized.push({ participantId, paidAmount: round2(paidAmount) });
  }

  if (Math.abs(round2(sum) - round2(totalAmount)) > 0.01) {
    throw new ApiError(
      400,
      "payer_sum_mismatch",
      `Sum of payer amounts (${round2(sum)}) must equal totalAmount (${round2(totalAmount)})`
    );
  }

  return normalized;
}

/* ------------------------------------------------------------------ *
 * 4.1 Tours CRUD & Participants
 * ------------------------------------------------------------------ */

export async function listTours(request, env) {
  const ctx = await requireAuth(request, env);
  const res = await env.DB.prepare(
    `SELECT t.*, u.full_name AS created_by_name,
            (SELECT COUNT(*) FROM tour_participants tp WHERE tp.tour_id = t.id AND tp.family_id = t.family_id) AS participant_count,
            (SELECT COALESCE(SUM(te.total_amount), 0) FROM tour_expenses te WHERE te.tour_id = t.id AND te.family_id = t.family_id) AS total_expense
     FROM tours t
     JOIN users u ON u.id = t.created_by
     WHERE t.family_id = ?
     ORDER BY t.start_date DESC, t.created_at DESC`
  ).bind(ctx.familyId).all();

  return json({ tours: (res.results || []).map(serializeTour) });
}

export async function getTour(request, env, params) {
  const ctx = await requireAuth(request, env);
  const tour = await assertTourInFamily(env.DB, params.id, ctx.familyId);

  const [participantsRes, expenses] = await Promise.all([
    env.DB.prepare(
      "SELECT * FROM tour_participants WHERE tour_id = ? AND family_id = ? ORDER BY created_at ASC"
    ).bind(params.id, ctx.familyId).all(),
    loadTourExpensesWithPayers(env.DB, params.id, ctx.familyId),
  ]);

  const participants = (participantsRes.results || []).map(serializeParticipant);
  const totalExpense = round2(expenses.reduce((s, e) => s + e.totalAmount, 0));

  return json({
    tour: serializeTour({
      ...tour,
      participant_count: participants.length,
      total_expense: totalExpense,
    }),
    participants,
    expenses,
  });
}

export async function createTour(request, env) {
  const ctx = await requireAuth(request, env);
  const body = await readJson(request);
  const destination = requireString(body, "destination", { min: 1, max: 140 });
  const title = optionalString(body, "title", 160) || destination;
  const startDate = requireDate(body, "startDate");
  const endDate = requireDate(body, "endDate");
  if (endDate < startDate) {
    throw new ApiError(400, "invalid_date_range", "endDate must be on or after startDate");
  }
  const modeOfJourney = requireString(body, "modeOfJourney", { min: 1, max: 80 });
  const notes = optionalString(body, "notes", 500);

  const rawParticipants = Array.isArray(body.participants) ? body.participants : [];
  const parsedParticipants = [];
  const seenNames = new Set();

  for (let i = 0; i < rawParticipants.length; i++) {
    const p = rawParticipants[i];
    let participantName;
    let userId = null;

    if (typeof p === "string") {
      participantName = p.trim();
    } else if (p && typeof p === "object") {
      participantName = requireString(p, "participantName", { min: 1, max: 120 });
      userId = optionalString(p, "userId", 64);
    } else {
      throw new ApiError(400, "invalid_participant", `participants[${i}] must be a name string or object`);
    }

    if (!participantName) {
      throw new ApiError(400, "invalid_participant", `participants[${i}] name cannot be empty`);
    }
    const lower = participantName.toLowerCase();
    if (seenNames.has(lower)) continue;
    seenNames.add(lower);

    if (userId) {
      const user = await env.DB.prepare(
        "SELECT id FROM users WHERE id = ? AND family_id = ?"
      ).bind(userId, ctx.familyId).first();
      if (!user) {
        throw new ApiError(400, "invalid_reference", `Participant userId ${userId} does not belong to this family`);
      }
    }

    parsedParticipants.push({ id: randomId(), participantName, userId });
  }

  const tourId = randomId();
  const now = nowIso();

  const statements = [
    env.DB.prepare(
      `INSERT INTO tours (id, family_id, title, destination, start_date, end_date, mode_of_journey, notes, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(tourId, ctx.familyId, title, destination, startDate, endDate, modeOfJourney, notes, ctx.userId, now, now),
    ...parsedParticipants.map((p) =>
      env.DB.prepare(
        `INSERT INTO tour_participants (id, tour_id, family_id, user_id, participant_name, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(p.id, tourId, ctx.familyId, p.userId, p.participantName, now)
    ),
  ];

  await env.DB.batch(statements);

  const tour = await assertTourInFamily(env.DB, tourId, ctx.familyId);
  const participantsRes = await env.DB.prepare(
    "SELECT * FROM tour_participants WHERE tour_id = ? AND family_id = ? ORDER BY created_at ASC"
  ).bind(tourId, ctx.familyId).all();

  return json(
    {
      tour: serializeTour({
        ...tour,
        participant_count: (participantsRes.results || []).length,
        total_expense: 0,
      }),
      participants: (participantsRes.results || []).map(serializeParticipant),
    },
    201
  );
}

export async function updateTour(request, env, params) {
  const ctx = await requireAuth(request, env);
  const existing = await assertTourInFamily(env.DB, params.id, ctx.familyId);
  const body = await readJson(request);

  const destination = body.destination !== undefined ? requireString(body, "destination", { min: 1, max: 140 }) : existing.destination;
  const title = body.title !== undefined ? requireString(body, "title", { min: 1, max: 160 }) : existing.title;
  const startDate = body.startDate !== undefined ? requireDate(body, "startDate") : existing.start_date;
  const endDate = body.endDate !== undefined ? requireDate(body, "endDate") : existing.end_date;
  if (endDate < startDate) {
    throw new ApiError(400, "invalid_date_range", "endDate must be on or after startDate");
  }
  const modeOfJourney = body.modeOfJourney !== undefined ? requireString(body, "modeOfJourney", { min: 1, max: 80 }) : existing.mode_of_journey;
  const notes = body.notes !== undefined ? optionalString(body, "notes", 500) : existing.notes;
  const now = nowIso();

  await env.DB.prepare(
    `UPDATE tours
     SET title = ?, destination = ?, start_date = ?, end_date = ?, mode_of_journey = ?, notes = ?, updated_at = ?
     WHERE id = ? AND family_id = ?`
  ).bind(title, destination, startDate, endDate, modeOfJourney, notes, now, params.id, ctx.familyId).run();

  const updated = await assertTourInFamily(env.DB, params.id, ctx.familyId);
  return json({ tour: serializeTour(updated) });
}

export async function deleteTour(request, env, params) {
  const ctx = await requireAuth(request, env);
  const res = await env.DB.prepare(
    "DELETE FROM tours WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).run();
  if (!res.meta || res.meta.changes === 0) {
    throw new ApiError(404, "not_found", "Tour not found");
  }
  return json({ ok: true, id: params.id });
}

export async function addParticipant(request, env, params) {
  const ctx = await requireAuth(request, env);
  await assertTourInFamily(env.DB, params.id, ctx.familyId);

  const body = await readJson(request);
  const participantName = requireString(body, "participantName", { min: 1, max: 120 });
  const userId = optionalString(body, "userId", 64);

  if (userId) {
    const user = await env.DB.prepare(
      "SELECT id FROM users WHERE id = ? AND family_id = ?"
    ).bind(userId, ctx.familyId).first();
    if (!user) {
      throw new ApiError(400, "invalid_reference", "userId must belong to the same family");
    }
  }

  const id = randomId();
  const now = nowIso();

  await env.DB.prepare(
    `INSERT INTO tour_participants (id, tour_id, family_id, user_id, participant_name, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).bind(id, params.id, ctx.familyId, userId, participantName, now).run();

  const row = await env.DB.prepare(
    "SELECT * FROM tour_participants WHERE id = ? AND family_id = ?"
  ).bind(id, ctx.familyId).first();

  return json({ participant: serializeParticipant(row) }, 201);
}

export async function deleteParticipant(request, env, params) {
  const ctx = await requireAuth(request, env);
  await assertTourInFamily(env.DB, params.id, ctx.familyId);

  const usedInExpense = await env.DB.prepare(
    "SELECT 1 FROM tour_expense_payers WHERE participant_id = ? AND tour_id = ? AND family_id = ? LIMIT 1"
  ).bind(params.participantId, params.id, ctx.familyId).first();

  if (usedInExpense) {
    throw new ApiError(
      409,
      "participant_has_expenses",
      "Cannot remove a participant who has paid for tour expenses; edit or delete those expenses first"
    );
  }

  const res = await env.DB.prepare(
    "DELETE FROM tour_participants WHERE id = ? AND tour_id = ? AND family_id = ?"
  ).bind(params.participantId, params.id, ctx.familyId).run();

  if (!res.meta || res.meta.changes === 0) {
    throw new ApiError(404, "not_found", "Tour participant not found");
  }
  return json({ ok: true, id: params.participantId });
}

/* ------------------------------------------------------------------ *
 * 4.2 Tour Expenses (Single or Multiple Payers per Item)
 * ------------------------------------------------------------------ */

export async function listTourExpenses(request, env, params) {
  const ctx = await requireAuth(request, env);
  await assertTourInFamily(env.DB, params.id, ctx.familyId);

  const expenses = await loadTourExpensesWithPayers(env.DB, params.id, ctx.familyId);
  const totalAmount = round2(expenses.reduce((s, e) => s + e.totalAmount, 0));
  return json({ tourId: params.id, totalAmount, expenses });
}

export async function createTourExpense(request, env, params) {
  const ctx = await requireAuth(request, env);
  await assertTourInFamily(env.DB, params.id, ctx.familyId);

  const body = await readJson(request);
  const item = requireString(body, "item", { min: 1, max: 160 });
  const totalAmount = round2(requireNumber(body, "totalAmount", { min: 0, exclusiveMin: true }));
  const category = optionalString(body, "category", 60);
  const expenseDate = body.expenseDate ? requireDate(body, "expenseDate") : new Date().toISOString().slice(0, 10);
  const notes = optionalString(body, "notes", 500);

  const payers = await validatePayers(env.DB, params.id, ctx.familyId, totalAmount, body.payers);
  const expenseId = randomId();
  const now = nowIso();

  const statements = [
    env.DB.prepare(
      `INSERT INTO tour_expenses (id, tour_id, family_id, item, total_amount, category, expense_date, notes, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(expenseId, params.id, ctx.familyId, item, totalAmount, category, expenseDate, notes, ctx.userId, now, now),
    ...payers.map((p) =>
      env.DB.prepare(
        `INSERT INTO tour_expense_payers (id, expense_id, tour_id, family_id, participant_id, paid_amount)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(randomId(), expenseId, params.id, ctx.familyId, p.participantId, p.paidAmount)
    ),
  ];

  await env.DB.batch(statements);

  const allExpenses = await loadTourExpensesWithPayers(env.DB, params.id, ctx.familyId);
  const created = allExpenses.find((e) => e.id === expenseId);
  return json({ expense: created }, 201);
}

export async function updateTourExpense(request, env, params) {
  const ctx = await requireAuth(request, env);
  await assertTourInFamily(env.DB, params.id, ctx.familyId);

  const existing = await env.DB.prepare(
    "SELECT * FROM tour_expenses WHERE id = ? AND tour_id = ? AND family_id = ?"
  ).bind(params.expenseId, params.id, ctx.familyId).first();
  if (!existing) throw new ApiError(404, "not_found", "Tour expense not found");

  const body = await readJson(request);
  const item = body.item !== undefined ? requireString(body, "item", { min: 1, max: 160 }) : existing.item;
  const totalAmount = body.totalAmount !== undefined
    ? round2(requireNumber(body, "totalAmount", { min: 0, exclusiveMin: true }))
    : Number(existing.total_amount);
  const category = body.category !== undefined ? optionalString(body, "category", 60) : existing.category;
  const expenseDate = body.expenseDate !== undefined ? requireDate(body, "expenseDate") : existing.expense_date;
  const notes = body.notes !== undefined ? optionalString(body, "notes", 500) : existing.notes;
  const now = nowIso();

  const statements = [
    env.DB.prepare(
      `UPDATE tour_expenses
       SET item = ?, total_amount = ?, category = ?, expense_date = ?, notes = ?, updated_at = ?
       WHERE id = ? AND tour_id = ? AND family_id = ?`
    ).bind(item, totalAmount, category, expenseDate, notes, now, params.expenseId, params.id, ctx.familyId),
  ];

  if (body.payers !== undefined) {
    const payers = await validatePayers(env.DB, params.id, ctx.familyId, totalAmount, body.payers);
    statements.push(
      env.DB.prepare(
        "DELETE FROM tour_expense_payers WHERE expense_id = ? AND tour_id = ? AND family_id = ?"
      ).bind(params.expenseId, params.id, ctx.familyId)
    );
    for (const p of payers) {
      statements.push(
        env.DB.prepare(
          `INSERT INTO tour_expense_payers (id, expense_id, tour_id, family_id, participant_id, paid_amount)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).bind(randomId(), params.expenseId, params.id, ctx.familyId, p.participantId, p.paidAmount)
      );
    }
  } else if (body.totalAmount !== undefined && Math.abs(totalAmount - Number(existing.total_amount)) > 0.01) {
    throw new ApiError(400, "payer_sum_mismatch", "When changing totalAmount, provide updated payers matching the new total");
  }

  await env.DB.batch(statements);

  const allExpenses = await loadTourExpensesWithPayers(env.DB, params.id, ctx.familyId);
  const updated = allExpenses.find((e) => e.id === params.expenseId);
  return json({ expense: updated });
}

export async function deleteTourExpense(request, env, params) {
  const ctx = await requireAuth(request, env);
  const res = await env.DB.prepare(
    "DELETE FROM tour_expenses WHERE id = ? AND tour_id = ? AND family_id = ?"
  ).bind(params.expenseId, params.id, ctx.familyId).run();
  if (!res.meta || res.meta.changes === 0) {
    throw new ApiError(404, "not_found", "Tour expense not found");
  }
  return json({ ok: true, id: params.expenseId });
}

/* ------------------------------------------------------------------ *
 * Tour Settlement Calculation
 * ------------------------------------------------------------------ */

export async function getTourSettlement(request, env, params) {
  const ctx = await requireAuth(request, env);
  const tour = await assertTourInFamily(env.DB, params.id, ctx.familyId);

  const [participantsRes, paidTotalsRes] = await Promise.all([
    env.DB.prepare(
      "SELECT id, participant_name FROM tour_participants WHERE tour_id = ? AND family_id = ? ORDER BY participant_name ASC"
    ).bind(params.id, ctx.familyId).all(),
    env.DB.prepare(
      `SELECT participant_id, COALESCE(SUM(paid_amount), 0) AS total_paid
       FROM tour_expense_payers
       WHERE tour_id = ? AND family_id = ?
       GROUP BY participant_id`
    ).bind(params.id, ctx.familyId).all(),
  ]);

  const participants = participantsRes.results || [];
  const paidById = new Map(
    (paidTotalsRes.results || []).map((r) => [r.participant_id, round2(Number(r.total_paid))])
  );

  const totalExpense = round2(
    participants.reduce((sum, p) => sum + (paidById.get(p.id) || 0), 0)
  );
  const equalShare = participants.length > 0 ? round2(totalExpense / participants.length) : 0;

  const balances = participants.map((p) => {
    const totalPaid = paidById.get(p.id) || 0;
    const netBalance = round2(totalPaid - equalShare);
    return {
      participantId: p.id,
      participantName: p.participant_name,
      totalPaid,
      equalShare,
      netBalance,
    };
  });

  // Compute minimal settlement transfers (debtors -> creditors)
  const debtors = balances
    .filter((b) => b.netBalance < -0.01)
    .map((b) => ({ ...b, remaining: round2(-b.netBalance) }))
    .sort((a, b) => b.remaining - a.remaining);
  const creditors = balances
    .filter((b) => b.netBalance > 0.01)
    .map((b) => ({ ...b, remaining: round2(b.netBalance) }))
    .sort((a, b) => b.remaining - a.remaining);

  const transfers = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const amount = round2(Math.min(debtors[i].remaining, creditors[j].remaining));
    if (amount > 0.01) {
      transfers.push({
        fromParticipantId: debtors[i].participantId,
        fromParticipantName: debtors[i].participantName,
        toParticipantId: creditors[j].participantId,
        toParticipantName: creditors[j].participantName,
        amount,
      });
    }
    debtors[i].remaining = round2(debtors[i].remaining - amount);
    creditors[j].remaining = round2(creditors[j].remaining - amount);
    if (debtors[i].remaining <= 0.01) i++;
    if (creditors[j].remaining <= 0.01) j++;
  }

  return json({
    tourId: tour.id,
    title: tour.title,
    destination: tour.destination,
    totalExpense,
    equalShare,
    balances,
    transfers,
  });
}
