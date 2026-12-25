import { requireAuth } from "../lib/authenticate.js";
import { randomId } from "../lib/crypto.js";
import {
  ApiError,
  currentMonthUtc,
  json,
  nowIso,
  optionalBoolean,
  optionalDate,
  optionalEnum,
  optionalInteger,
  optionalNumber,
  optionalString,
  readJson,
  requireDate,
  requireEnum,
  requireMonth,
  requireNumber,
  requireString,
} from "../lib/http.js";

const PREMIUM_FREQUENCIES = ["MONTHLY", "QUARTERLY", "HALF_YEARLY", "YEARLY", "ONE_TIME"];
const INVESTMENT_TYPES = [
  "FD",
  "MUTUAL_FUND",
  "STOCKS",
  "PPF",
  "GOLD",
  "NPS",
  "REAL_ESTATE",
  "BONDS",
  "OTHER",
];
const SIP_FREQUENCIES = ["WEEKLY", "MONTHLY", "QUARTERLY", "YEARLY"];

/* ------------------------------------------------------------------ *
 * 1.1 Monthly Budgets
 * ------------------------------------------------------------------ */

function serializeBudget(r) {
  return {
    id: r.id,
    familyId: r.family_id,
    month: r.month,
    category: r.category,
    plannedAmount: Number(r.planned_amount),
    spentAmount: r.spent_amount !== undefined ? Number(r.spent_amount) : undefined,
    notes: r.notes,
    updatedBy: r.updated_by,
    updatedByName: r.updated_by_name,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function listBudgets(request, env) {
  const ctx = await requireAuth(request, env);
  const url = new URL(request.url);
  const month = url.searchParams.get("month")
    ? requireMonth(url.searchParams.get("month"))
    : currentMonthUtc();

  const [budgetsRes, expensesRes] = await Promise.all([
    env.DB.prepare(
      `SELECT b.*, u.full_name AS updated_by_name
       FROM monthly_budgets b
       JOIN users u ON u.id = b.updated_by
       WHERE b.family_id = ? AND b.month = ?
       ORDER BY b.category ASC`
    ).bind(ctx.familyId, month).all(),
    env.DB.prepare(
      `SELECT category, COALESCE(SUM(amount), 0) AS total_spent
       FROM expenses
       WHERE family_id = ? AND month = ?
       GROUP BY category`
    ).bind(ctx.familyId, month).all(),
  ]);

  const spentByCategory = new Map(
    (expensesRes.results || []).map((row) => [row.category.toLowerCase(), Number(row.total_spent)])
  );

  const budgets = (budgetsRes.results || []).map((row) =>
    serializeBudget({
      ...row,
      spent_amount: spentByCategory.get(row.category.toLowerCase()) || 0,
    })
  );

  const totalPlanned = budgets.reduce((sum, b) => sum + b.plannedAmount, 0);
  const totalSpent = (expensesRes.results || []).reduce((sum, r) => sum + Number(r.total_spent), 0);

  return json({ month, totalPlanned, totalSpent, budgets });
}

export async function upsertBudget(request, env) {
  const ctx = await requireAuth(request, env);
  const body = await readJson(request);
  const month = requireMonth(body.month || currentMonthUtc());
  const category = requireString(body, "category", { min: 1, max: 80 });
  const plannedAmount = requireNumber(body, "plannedAmount", { min: 0 });
  const notes = optionalString(body, "notes", 300);
  const now = nowIso();

  const existing = await env.DB.prepare(
    "SELECT id FROM monthly_budgets WHERE family_id = ? AND month = ? AND LOWER(category) = LOWER(?)"
  ).bind(ctx.familyId, month, category).first();

  if (existing) {
    await env.DB.prepare(
      `UPDATE monthly_budgets
       SET category = ?, planned_amount = ?, notes = ?, updated_by = ?, updated_at = ?
       WHERE id = ? AND family_id = ?`
    ).bind(category, plannedAmount, notes, ctx.userId, now, existing.id, ctx.familyId).run();

    const updated = await env.DB.prepare(
      `SELECT b.*, u.full_name AS updated_by_name
       FROM monthly_budgets b JOIN users u ON u.id = b.updated_by
       WHERE b.id = ? AND b.family_id = ?`
    ).bind(existing.id, ctx.familyId).first();
    return json({ budget: serializeBudget(updated) }, 200);
  }

  const id = randomId();
  await env.DB.prepare(
    `INSERT INTO monthly_budgets (id, family_id, month, category, planned_amount, notes, updated_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, ctx.familyId, month, category, plannedAmount, notes, ctx.userId, now, now).run();

  const created = await env.DB.prepare(
    `SELECT b.*, u.full_name AS updated_by_name
     FROM monthly_budgets b JOIN users u ON u.id = b.updated_by
     WHERE b.id = ? AND b.family_id = ?`
  ).bind(id, ctx.familyId).first();

  return json({ budget: serializeBudget(created) }, 201);
}

export async function updateBudget(request, env, params) {
  const ctx = await requireAuth(request, env);
  const existing = await env.DB.prepare(
    "SELECT * FROM monthly_budgets WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).first();
  if (!existing) throw new ApiError(404, "not_found", "Budget entry not found");

  const body = await readJson(request);
  const category = body.category !== undefined
    ? requireString(body, "category", { min: 1, max: 80 })
    : existing.category;
  const plannedAmount = body.plannedAmount !== undefined
    ? requireNumber(body, "plannedAmount", { min: 0 })
    : existing.planned_amount;
  const notes = body.notes !== undefined ? optionalString(body, "notes", 300) : existing.notes;
  const now = nowIso();

  await env.DB.prepare(
    `UPDATE monthly_budgets
     SET category = ?, planned_amount = ?, notes = ?, updated_by = ?, updated_at = ?
     WHERE id = ? AND family_id = ?`
  ).bind(category, plannedAmount, notes, ctx.userId, now, params.id, ctx.familyId).run();

  const updated = await env.DB.prepare(
    `SELECT b.*, u.full_name AS updated_by_name
     FROM monthly_budgets b JOIN users u ON u.id = b.updated_by
     WHERE b.id = ? AND b.family_id = ?`
  ).bind(params.id, ctx.familyId).first();

  return json({ budget: serializeBudget(updated) });
}

export async function deleteBudget(request, env, params) {
  const ctx = await requireAuth(request, env);
  const res = await env.DB.prepare(
    "DELETE FROM monthly_budgets WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).run();
  if (!res.meta || res.meta.changes === 0) {
    throw new ApiError(404, "not_found", "Budget entry not found");
  }
  return json({ ok: true, id: params.id });
}

/* ------------------------------------------------------------------ *
 * 1.2 Expense Tracking
 * ------------------------------------------------------------------ */

function serializeExpense(r) {
  return {
    id: r.id,
    familyId: r.family_id,
    month: r.month,
    category: r.category,
    title: r.title,
    amount: Number(r.amount),
    expenseDate: r.expense_date,
    paymentMode: r.payment_mode,
    notes: r.notes,
    createdBy: r.created_by,
    createdByName: r.created_by_name,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function listExpenses(request, env) {
  const ctx = await requireAuth(request, env);
  const url = new URL(request.url);
  const monthParam = url.searchParams.get("month");
  const categoryParam = url.searchParams.get("category");

  const conditions = ["e.family_id = ?"];
  const bindings = [ctx.familyId];

  if (monthParam) {
    conditions.push("e.month = ?");
    bindings.push(requireMonth(monthParam));
  }
  if (categoryParam && categoryParam.trim()) {
    conditions.push("LOWER(e.category) = LOWER(?)");
    bindings.push(categoryParam.trim());
  }

  const sql = `
    SELECT e.*, u.full_name AS created_by_name
    FROM expenses e
    JOIN users u ON u.id = e.created_by
    WHERE ${conditions.join(" AND ")}
    ORDER BY e.expense_date DESC, e.created_at DESC
  `;

  const result = await env.DB.prepare(sql).bind(...bindings).all();
  const expenses = (result.results || []).map(serializeExpense);
  const totalAmount = expenses.reduce((sum, e) => sum + e.amount, 0);

  return json({ totalAmount, expenses });
}

export async function createExpense(request, env) {
  const ctx = await requireAuth(request, env);
  const body = await readJson(request);
  const category = requireString(body, "category", { min: 1, max: 80 });
  const title = requireString(body, "title", { min: 1, max: 160 });
  const amount = requireNumber(body, "amount", { min: 0 });
  const expenseDate = requireDate(body, "expenseDate");
  const month = expenseDate.slice(0, 7);
  const paymentMode = optionalString(body, "paymentMode", 40);
  const notes = optionalString(body, "notes", 500);
  const id = randomId();
  const now = nowIso();

  await env.DB.prepare(
    `INSERT INTO expenses (id, family_id, month, category, title, amount, expense_date, payment_mode, notes, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id,
    ctx.familyId,
    month,
    category,
    title,
    amount,
    expenseDate,
    paymentMode,
    notes,
    ctx.userId,
    now,
    now
  ).run();

  const row = await env.DB.prepare(
    `SELECT e.*, u.full_name AS created_by_name
     FROM expenses e JOIN users u ON u.id = e.created_by
     WHERE e.id = ? AND e.family_id = ?`
  ).bind(id, ctx.familyId).first();

  return json({ expense: serializeExpense(row) }, 201);
}

export async function updateExpense(request, env, params) {
  const ctx = await requireAuth(request, env);
  const existing = await env.DB.prepare(
    "SELECT * FROM expenses WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).first();
  if (!existing) throw new ApiError(404, "not_found", "Expense not found");

  const body = await readJson(request);
  const category = body.category !== undefined
    ? requireString(body, "category", { min: 1, max: 80 })
    : existing.category;
  const title = body.title !== undefined
    ? requireString(body, "title", { min: 1, max: 160 })
    : existing.title;
  const amount = body.amount !== undefined
    ? requireNumber(body, "amount", { min: 0 })
    : existing.amount;
  const expenseDate = body.expenseDate !== undefined
    ? requireDate(body, "expenseDate")
    : existing.expense_date;
  const month = expenseDate.slice(0, 7);
  const paymentMode = body.paymentMode !== undefined
    ? optionalString(body, "paymentMode", 40)
    : existing.payment_mode;
  const notes = body.notes !== undefined
    ? optionalString(body, "notes", 500)
    : existing.notes;
  const now = nowIso();

  await env.DB.prepare(
    `UPDATE expenses
     SET month = ?, category = ?, title = ?, amount = ?, expense_date = ?, payment_mode = ?, notes = ?, updated_at = ?
     WHERE id = ? AND family_id = ?`
  ).bind(month, category, title, amount, expenseDate, paymentMode, notes, now, params.id, ctx.familyId).run();

  const row = await env.DB.prepare(
    `SELECT e.*, u.full_name AS created_by_name
     FROM expenses e JOIN users u ON u.id = e.created_by
     WHERE e.id = ? AND e.family_id = ?`
  ).bind(params.id, ctx.familyId).first();

  return json({ expense: serializeExpense(row) });
}

export async function deleteExpense(request, env, params) {
  const ctx = await requireAuth(request, env);
  const res = await env.DB.prepare(
    "DELETE FROM expenses WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).run();
  if (!res.meta || res.meta.changes === 0) {
    throw new ApiError(404, "not_found", "Expense not found");
  }
  return json({ ok: true, id: params.id });
}

/* ------------------------------------------------------------------ *
 * 1.3 Loan Information
 * ------------------------------------------------------------------ */

function serializeLoan(r) {
  return {
    id: r.id,
    familyId: r.family_id,
    lender: r.lender,
    loanType: r.loan_type,
    principalAmount: r.principal_amount !== null ? Number(r.principal_amount) : null,
    emiAmount: Number(r.emi_amount),
    currentDue: Number(r.current_due),
    interestRate: Number(r.interest_rate),
    emiDueDay: r.emi_due_day !== null ? Number(r.emi_due_day) : null,
    startDate: r.start_date,
    endDate: r.end_date,
    notes: r.notes,
    createdBy: r.created_by,
    createdByName: r.created_by_name,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function listLoans(request, env) {
  const ctx = await requireAuth(request, env);
  const res = await env.DB.prepare(
    `SELECT l.*, u.full_name AS created_by_name
     FROM loans l JOIN users u ON u.id = l.created_by
     WHERE l.family_id = ?
     ORDER BY l.current_due DESC, l.lender ASC`
  ).bind(ctx.familyId).all();

  const loans = (res.results || []).map(serializeLoan);
  const totalMonthlyEmi = loans.reduce((s, l) => s + l.emiAmount, 0);
  const totalCurrentDue = loans.reduce((s, l) => s + l.currentDue, 0);

  return json({ totalMonthlyEmi, totalCurrentDue, loans });
}

export async function createLoan(request, env) {
  const ctx = await requireAuth(request, env);
  const body = await readJson(request);
  const lender = requireString(body, "lender", { min: 1, max: 140 });
  const loanType = optionalString(body, "loanType", 60);
  const principalAmount = optionalNumber(body, "principalAmount", { min: 0 });
  const emiAmount = requireNumber(body, "emiAmount", { min: 0 });
  const currentDue = requireNumber(body, "currentDue", { min: 0 });
  const interestRate = requireNumber(body, "interestRate", { min: 0, max: 100 });
  const emiDueDay = optionalInteger(body, "emiDueDay", { min: 1, max: 31 });
  const startDate = optionalDate(body, "startDate");
  const endDate = optionalDate(body, "endDate");
  const notes = optionalString(body, "notes", 500);
  const id = randomId();
  const now = nowIso();

  await env.DB.prepare(
    `INSERT INTO loans (
       id, family_id, lender, loan_type, principal_amount, emi_amount, current_due,
       interest_rate, emi_due_day, start_date, end_date, notes, created_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id, ctx.familyId, lender, loanType, principalAmount, emiAmount, currentDue,
    interestRate, emiDueDay, startDate, endDate, notes, ctx.userId, now, now
  ).run();

  const row = await env.DB.prepare(
    `SELECT l.*, u.full_name AS created_by_name
     FROM loans l JOIN users u ON u.id = l.created_by
     WHERE l.id = ? AND l.family_id = ?`
  ).bind(id, ctx.familyId).first();

  return json({ loan: serializeLoan(row) }, 201);
}

export async function updateLoan(request, env, params) {
  const ctx = await requireAuth(request, env);
  const existing = await env.DB.prepare(
    "SELECT * FROM loans WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).first();
  if (!existing) throw new ApiError(404, "not_found", "Loan not found");

  const body = await readJson(request);
  const lender = body.lender !== undefined ? requireString(body, "lender", { min: 1, max: 140 }) : existing.lender;
  const loanType = body.loanType !== undefined ? optionalString(body, "loanType", 60) : existing.loan_type;
  const principalAmount = body.principalAmount !== undefined ? optionalNumber(body, "principalAmount", { min: 0 }) : existing.principal_amount;
  const emiAmount = body.emiAmount !== undefined ? requireNumber(body, "emiAmount", { min: 0 }) : existing.emi_amount;
  const currentDue = body.currentDue !== undefined ? requireNumber(body, "currentDue", { min: 0 }) : existing.current_due;
  const interestRate = body.interestRate !== undefined ? requireNumber(body, "interestRate", { min: 0, max: 100 }) : existing.interest_rate;
  const emiDueDay = body.emiDueDay !== undefined ? optionalInteger(body, "emiDueDay", { min: 1, max: 31 }) : existing.emi_due_day;
  const startDate = body.startDate !== undefined ? optionalDate(body, "startDate") : existing.start_date;
  const endDate = body.endDate !== undefined ? optionalDate(body, "endDate") : existing.end_date;
  const notes = body.notes !== undefined ? optionalString(body, "notes", 500) : existing.notes;
  const now = nowIso();

  await env.DB.prepare(
    `UPDATE loans
     SET lender = ?, loan_type = ?, principal_amount = ?, emi_amount = ?, current_due = ?,
         interest_rate = ?, emi_due_day = ?, start_date = ?, end_date = ?, notes = ?, updated_at = ?
     WHERE id = ? AND family_id = ?`
  ).bind(
    lender, loanType, principalAmount, emiAmount, currentDue,
    interestRate, emiDueDay, startDate, endDate, notes, now, params.id, ctx.familyId
  ).run();

  const row = await env.DB.prepare(
    `SELECT l.*, u.full_name AS created_by_name
     FROM loans l JOIN users u ON u.id = l.created_by
     WHERE l.id = ? AND l.family_id = ?`
  ).bind(params.id, ctx.familyId).first();

  return json({ loan: serializeLoan(row) });
}

export async function deleteLoan(request, env, params) {
  const ctx = await requireAuth(request, env);
  const res = await env.DB.prepare(
    "DELETE FROM loans WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).run();
  if (!res.meta || res.meta.changes === 0) {
    throw new ApiError(404, "not_found", "Loan not found");
  }
  return json({ ok: true, id: params.id });
}

/* ------------------------------------------------------------------ *
 * 1.4 Insurance Details
 * ------------------------------------------------------------------ */

function serializeInsurance(r) {
  return {
    id: r.id,
    familyId: r.family_id,
    provider: r.provider,
    policyName: r.policy_name,
    policyNumber: r.policy_number,
    policyType: r.policy_type,
    insuredMemberName: r.insured_member_name,
    renewalDate: r.renewal_date,
    premiumAmount: Number(r.premium_amount),
    premiumFrequency: r.premium_frequency,
    coverageAmount: Number(r.coverage_amount),
    notes: r.notes,
    createdBy: r.created_by,
    createdByName: r.created_by_name,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function listInsurances(request, env) {
  const ctx = await requireAuth(request, env);
  const res = await env.DB.prepare(
    `SELECT i.*, u.full_name AS created_by_name
     FROM insurances i JOIN users u ON u.id = i.created_by
     WHERE i.family_id = ?
     ORDER BY i.renewal_date ASC`
  ).bind(ctx.familyId).all();

  const insurances = (res.results || []).map(serializeInsurance);
  const totalCoverage = insurances.reduce((s, i) => s + i.coverageAmount, 0);
  const totalAnnualPremium = insurances.reduce((s, i) => s + i.premiumAmount, 0);

  return json({ totalCoverage, totalAnnualPremium, insurances });
}

export async function createInsurance(request, env) {
  const ctx = await requireAuth(request, env);
  const body = await readJson(request);
  const provider = requireString(body, "provider", { min: 1, max: 140 });
  const policyName = requireString(body, "policyName", { min: 1, max: 140 });
  const policyNumber = optionalString(body, "policyNumber", 80);
  const policyType = optionalString(body, "policyType", 60);
  const insuredMemberName = optionalString(body, "insuredMemberName", 120);
  const renewalDate = requireDate(body, "renewalDate");
  const premiumAmount = requireNumber(body, "premiumAmount", { min: 0 });
  const premiumFrequency = requireEnum(body, "premiumFrequency", PREMIUM_FREQUENCIES, "YEARLY");
  const coverageAmount = requireNumber(body, "coverageAmount", { min: 0 });
  const notes = optionalString(body, "notes", 500);
  const id = randomId();
  const now = nowIso();

  await env.DB.prepare(
    `INSERT INTO insurances (
       id, family_id, provider, policy_name, policy_number, policy_type, insured_member_name,
       renewal_date, premium_amount, premium_frequency, coverage_amount, notes, created_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id, ctx.familyId, provider, policyName, policyNumber, policyType, insuredMemberName,
    renewalDate, premiumAmount, premiumFrequency, coverageAmount, notes, ctx.userId, now, now
  ).run();

  const row = await env.DB.prepare(
    `SELECT i.*, u.full_name AS created_by_name
     FROM insurances i JOIN users u ON u.id = i.created_by
     WHERE i.id = ? AND i.family_id = ?`
  ).bind(id, ctx.familyId).first();

  return json({ insurance: serializeInsurance(row) }, 201);
}

export async function updateInsurance(request, env, params) {
  const ctx = await requireAuth(request, env);
  const existing = await env.DB.prepare(
    "SELECT * FROM insurances WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).first();
  if (!existing) throw new ApiError(404, "not_found", "Insurance policy not found");

  const body = await readJson(request);
  const provider = body.provider !== undefined ? requireString(body, "provider", { min: 1, max: 140 }) : existing.provider;
  const policyName = body.policyName !== undefined ? requireString(body, "policyName", { min: 1, max: 140 }) : existing.policy_name;
  const policyNumber = body.policyNumber !== undefined ? optionalString(body, "policyNumber", 80) : existing.policy_number;
  const policyType = body.policyType !== undefined ? optionalString(body, "policyType", 60) : existing.policy_type;
  const insuredMemberName = body.insuredMemberName !== undefined ? optionalString(body, "insuredMemberName", 120) : existing.insured_member_name;
  const renewalDate = body.renewalDate !== undefined ? requireDate(body, "renewalDate") : existing.renewal_date;
  const premiumAmount = body.premiumAmount !== undefined ? requireNumber(body, "premiumAmount", { min: 0 }) : existing.premium_amount;
  const premiumFrequency = body.premiumFrequency !== undefined ? requireEnum(body, "premiumFrequency", PREMIUM_FREQUENCIES) : existing.premium_frequency;
  const coverageAmount = body.coverageAmount !== undefined ? requireNumber(body, "coverageAmount", { min: 0 }) : existing.coverage_amount;
  const notes = body.notes !== undefined ? optionalString(body, "notes", 500) : existing.notes;
  const now = nowIso();

  await env.DB.prepare(
    `UPDATE insurances
     SET provider = ?, policy_name = ?, policy_number = ?, policy_type = ?, insured_member_name = ?,
         renewal_date = ?, premium_amount = ?, premium_frequency = ?, coverage_amount = ?, notes = ?, updated_at = ?
     WHERE id = ? AND family_id = ?`
  ).bind(
    provider, policyName, policyNumber, policyType, insuredMemberName,
    renewalDate, premiumAmount, premiumFrequency, coverageAmount, notes, now, params.id, ctx.familyId
  ).run();

  const row = await env.DB.prepare(
    `SELECT i.*, u.full_name AS created_by_name
     FROM insurances i JOIN users u ON u.id = i.created_by
     WHERE i.id = ? AND i.family_id = ?`
  ).bind(params.id, ctx.familyId).first();

  return json({ insurance: serializeInsurance(row) });
}

export async function deleteInsurance(request, env, params) {
  const ctx = await requireAuth(request, env);
  const res = await env.DB.prepare(
    "DELETE FROM insurances WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).run();
  if (!res.meta || res.meta.changes === 0) {
    throw new ApiError(404, "not_found", "Insurance policy not found");
  }
  return json({ ok: true, id: params.id });
}

/* ------------------------------------------------------------------ *
 * 1.5 Investment Details
 * ------------------------------------------------------------------ */

function serializeInvestment(r) {
  return {
    id: r.id,
    familyId: r.family_id,
    name: r.name,
    investmentType: r.investment_type,
    institution: r.institution,
    accountOrFolioNo: r.account_or_folio_no,
    investedAmount: Number(r.invested_amount),
    currentValue: r.current_value !== null ? Number(r.current_value) : null,
    expectedReturnRate: r.expected_return_rate !== null ? Number(r.expected_return_rate) : null,
    startDate: r.start_date,
    maturityDate: r.maturity_date,
    isSip: Boolean(r.is_sip),
    sipAmount: r.sip_amount !== null ? Number(r.sip_amount) : null,
    sipFrequency: r.sip_frequency,
    ownerName: r.owner_name,
    notes: r.notes,
    createdBy: r.created_by,
    createdByName: r.created_by_name,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function listInvestments(request, env) {
  const ctx = await requireAuth(request, env);
  const url = new URL(request.url);
  const typeParam = url.searchParams.get("type");

  let sql = `
    SELECT inv.*, u.full_name AS created_by_name
    FROM investments inv JOIN users u ON u.id = inv.created_by
    WHERE inv.family_id = ?
  `;
  const bindings = [ctx.familyId];

  if (typeParam && typeParam.trim()) {
    const normalized = typeParam.trim().toUpperCase();
    if (!INVESTMENT_TYPES.includes(normalized)) {
      throw new ApiError(400, "invalid_field", `type must be one of: ${INVESTMENT_TYPES.join(", ")}`);
    }
    sql += " AND inv.investment_type = ?";
    bindings.push(normalized);
  }
  sql += " ORDER BY inv.invested_amount DESC, inv.name ASC";

  const res = await env.DB.prepare(sql).bind(...bindings).all();
  const investments = (res.results || []).map(serializeInvestment);
  const totalInvested = investments.reduce((s, i) => s + i.investedAmount, 0);
  const totalCurrentValue = investments.reduce(
    (s, i) => s + (i.currentValue !== null ? i.currentValue : i.investedAmount),
    0
  );

  return json({ totalInvested, totalCurrentValue, investments });
}

export async function createInvestment(request, env) {
  const ctx = await requireAuth(request, env);
  const body = await readJson(request);
  const name = requireString(body, "name", { min: 1, max: 140 });
  const investmentType = requireEnum(body, "investmentType", INVESTMENT_TYPES);
  const institution = optionalString(body, "institution", 140);
  const accountOrFolioNo = optionalString(body, "accountOrFolioNo", 80);
  const investedAmount = requireNumber(body, "investedAmount", { min: 0 });
  const currentValue = optionalNumber(body, "currentValue", { min: 0 });
  const expectedReturnRate = optionalNumber(body, "expectedReturnRate", { min: -100, max: 1000 });
  const startDate = optionalDate(body, "startDate");
  const maturityDate = optionalDate(body, "maturityDate");
  const isSip = optionalBoolean(body, "isSip", false);
  const sipAmount = optionalNumber(body, "sipAmount", { min: 0 });
  const sipFrequency = optionalEnum(body, "sipFrequency", SIP_FREQUENCIES);
  const ownerName = optionalString(body, "ownerName", 120);
  const notes = optionalString(body, "notes", 500);

  if (isSip && (sipAmount === null || !sipFrequency)) {
    throw new ApiError(400, "invalid_field", "sipAmount and sipFrequency are required when isSip is true");
  }

  const id = randomId();
  const now = nowIso();

  await env.DB.prepare(
    `INSERT INTO investments (
       id, family_id, name, investment_type, institution, account_or_folio_no,
       invested_amount, current_value, expected_return_rate, start_date, maturity_date,
       is_sip, sip_amount, sip_frequency, owner_name, notes, created_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id, ctx.familyId, name, investmentType, institution, accountOrFolioNo,
    investedAmount, currentValue, expectedReturnRate, startDate, maturityDate,
    isSip ? 1 : 0, sipAmount, sipFrequency, ownerName, notes, ctx.userId, now, now
  ).run();

  const row = await env.DB.prepare(
    `SELECT inv.*, u.full_name AS created_by_name
     FROM investments inv JOIN users u ON u.id = inv.created_by
     WHERE inv.id = ? AND inv.family_id = ?`
  ).bind(id, ctx.familyId).first();

  return json({ investment: serializeInvestment(row) }, 201);
}

export async function updateInvestment(request, env, params) {
  const ctx = await requireAuth(request, env);
  const existing = await env.DB.prepare(
    "SELECT * FROM investments WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).first();
  if (!existing) throw new ApiError(404, "not_found", "Investment not found");

  const body = await readJson(request);
  const name = body.name !== undefined ? requireString(body, "name", { min: 1, max: 140 }) : existing.name;
  const investmentType = body.investmentType !== undefined ? requireEnum(body, "investmentType", INVESTMENT_TYPES) : existing.investment_type;
  const institution = body.institution !== undefined ? optionalString(body, "institution", 140) : existing.institution;
  const accountOrFolioNo = body.accountOrFolioNo !== undefined ? optionalString(body, "accountOrFolioNo", 80) : existing.account_or_folio_no;
  const investedAmount = body.investedAmount !== undefined ? requireNumber(body, "investedAmount", { min: 0 }) : existing.invested_amount;
  const currentValue = body.currentValue !== undefined ? optionalNumber(body, "currentValue", { min: 0 }) : existing.current_value;
  const expectedReturnRate = body.expectedReturnRate !== undefined ? optionalNumber(body, "expectedReturnRate", { min: -100, max: 1000 }) : existing.expected_return_rate;
  const startDate = body.startDate !== undefined ? optionalDate(body, "startDate") : existing.start_date;
  const maturityDate = body.maturityDate !== undefined ? optionalDate(body, "maturityDate") : existing.maturity_date;
  const isSip = body.isSip !== undefined ? optionalBoolean(body, "isSip") : Boolean(existing.is_sip);
  const sipAmount = body.sipAmount !== undefined ? optionalNumber(body, "sipAmount", { min: 0 }) : existing.sip_amount;
  const sipFrequency = body.sipFrequency !== undefined ? optionalEnum(body, "sipFrequency", SIP_FREQUENCIES) : existing.sip_frequency;
  const ownerName = body.ownerName !== undefined ? optionalString(body, "ownerName", 120) : existing.owner_name;
  const notes = body.notes !== undefined ? optionalString(body, "notes", 500) : existing.notes;
  const now = nowIso();

  if (isSip && (sipAmount === null || !sipFrequency)) {
    throw new ApiError(400, "invalid_field", "sipAmount and sipFrequency are required when isSip is true");
  }

  await env.DB.prepare(
    `UPDATE investments
     SET name = ?, investment_type = ?, institution = ?, account_or_folio_no = ?,
         invested_amount = ?, current_value = ?, expected_return_rate = ?, start_date = ?, maturity_date = ?,
         is_sip = ?, sip_amount = ?, sip_frequency = ?, owner_name = ?, notes = ?, updated_at = ?
     WHERE id = ? AND family_id = ?`
  ).bind(
    name, investmentType, institution, accountOrFolioNo,
    investedAmount, currentValue, expectedReturnRate, startDate, maturityDate,
    isSip ? 1 : 0, sipAmount, sipFrequency, ownerName, notes, now, params.id, ctx.familyId
  ).run();

  const row = await env.DB.prepare(
    `SELECT inv.*, u.full_name AS created_by_name
     FROM investments inv JOIN users u ON u.id = inv.created_by
     WHERE inv.id = ? AND inv.family_id = ?`
  ).bind(params.id, ctx.familyId).first();

  return json({ investment: serializeInvestment(row) });
}

export async function deleteInvestment(request, env, params) {
  const ctx = await requireAuth(request, env);
  const res = await env.DB.prepare(
    "DELETE FROM investments WHERE id = ? AND family_id = ?"
  ).bind(params.id, ctx.familyId).run();
  if (!res.meta || res.meta.changes === 0) {
    throw new ApiError(404, "not_found", "Investment not found");
  }
  return json({ ok: true, id: params.id });
}

/* ------------------------------------------------------------------ *
 * Aggregated Monthly Finance Summary
 * ------------------------------------------------------------------ */

export async function getFinanceSummary(request, env) {
  const ctx = await requireAuth(request, env);
  const url = new URL(request.url);
  const month = url.searchParams.get("month")
    ? requireMonth(url.searchParams.get("month"))
    : currentMonthUtc();

  const today = new Date().toISOString().slice(0, 10);
  const in60Days = new Date(Date.now() + 60 * 86400 * 1000).toISOString().slice(0, 10);

  const [budgetTotals, expenseTotals, loanTotals, investmentTotals, upcomingRenewals] = await Promise.all([
    env.DB.prepare(
      "SELECT COALESCE(SUM(planned_amount), 0) AS total_planned FROM monthly_budgets WHERE family_id = ? AND month = ?"
    ).bind(ctx.familyId, month).first(),
    env.DB.prepare(
      "SELECT COALESCE(SUM(amount), 0) AS total_spent FROM expenses WHERE family_id = ? AND month = ?"
    ).bind(ctx.familyId, month).first(),
    env.DB.prepare(
      "SELECT COALESCE(SUM(emi_amount), 0) AS total_emi, COALESCE(SUM(current_due), 0) AS total_due, COUNT(*) AS loan_count FROM loans WHERE family_id = ?"
    ).bind(ctx.familyId).first(),
    env.DB.prepare(
      "SELECT COALESCE(SUM(invested_amount), 0) AS total_invested, COALESCE(SUM(COALESCE(current_value, invested_amount)), 0) AS total_current, COUNT(*) AS investment_count FROM investments WHERE family_id = ?"
    ).bind(ctx.familyId).first(),
    env.DB.prepare(
      `SELECT id, provider, policy_name, renewal_date, premium_amount, coverage_amount
       FROM insurances
       WHERE family_id = ? AND renewal_date >= ? AND renewal_date <= ?
       ORDER BY renewal_date ASC`
    ).bind(ctx.familyId, today, in60Days).all(),
  ]);

  return json({
    month,
    currencyCode: ctx.currencyCode,
    monthlyBudgetPlanned: Number(budgetTotals?.total_planned || 0),
    monthlyExpenseTotal: Number(expenseTotals?.total_spent || 0),
    totalMonthlyEmi: Number(loanTotals?.total_emi || 0),
    totalLoanDue: Number(loanTotals?.total_due || 0),
    loanCount: Number(loanTotals?.loan_count || 0),
    totalInvested: Number(investmentTotals?.total_invested || 0),
    totalInvestmentCurrentValue: Number(investmentTotals?.total_current || 0),
    investmentCount: Number(investmentTotals?.investment_count || 0),
    upcomingInsuranceRenewals: (upcomingRenewals.results || []).map((r) => ({
      id: r.id,
      provider: r.provider,
      policyName: r.policy_name,
      renewalDate: r.renewal_date,
      premiumAmount: Number(r.premium_amount),
      coverageAmount: Number(r.coverage_amount),
    })),
  });
}
