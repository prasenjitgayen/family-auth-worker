import assert from "node:assert/strict";
import test from "node:test";
import { apiCall, createTestEnv } from "./helpers/d1-sqlite.js";

async function setupFamily(env) {
  const res = await apiCall(env, "POST", "/v1/auth/register-family", {
    body: {
      familyName: "Verma Family",
      fullName: "Amit Verma",
      mobileNumber: "9811111111",
      password: "password123",
    },
  });
  return res.data.accessToken;
}

test("finance module supports budgets, expenses, loans, insurance, full investments, and monthly summary", async () => {
  const env = createTestEnv();
  const token = await setupFamily(env);

  // 1.1 Monthly Budget
  const budgetRes = await apiCall(env, "POST", "/v1/finance/budgets", {
    token,
    body: { month: "2026-12", category: "Groceries", plannedAmount: 15000 },
  });
  assert.equal(budgetRes.status, 201);

  // Upsert updates existing category for same month
  const upsertRes = await apiCall(env, "POST", "/v1/finance/budgets", {
    token,
    body: { month: "2026-12", category: "Groceries", plannedAmount: 18000 },
  });
  assert.equal(upsertRes.status, 200);
  assert.equal(upsertRes.data.budget.plannedAmount, 18000);

  // 1.2 Expenses
  const expRes = await apiCall(env, "POST", "/v1/finance/expenses", {
    token,
    body: {
      category: "Groceries",
      title: "Supermarket Run",
      amount: 4500,
      expenseDate: "2026-12-10",
      paymentMode: "UPI",
    },
  });
  assert.equal(expRes.status, 201);

  const budgetsList = await apiCall(env, "GET", "/v1/finance/budgets?month=2026-12", { token });
  assert.equal(budgetsList.status, 200);
  assert.equal(budgetsList.data.totalPlanned, 18000);
  assert.equal(budgetsList.data.totalSpent, 4500);
  assert.equal(budgetsList.data.budgets[0].spentAmount, 4500);

  // 1.3 Loan Information
  const loanRes = await apiCall(env, "POST", "/v1/finance/loans", {
    token,
    body: {
      lender: "HDFC Bank",
      loanType: "Home Loan",
      principalAmount: 4500000,
      emiAmount: 42500,
      currentDue: 3200000,
      interestRate: 8.65,
      emiDueDay: 5,
    },
  });
  assert.equal(loanRes.status, 201);
  assert.equal(loanRes.data.loan.lender, "HDFC Bank");
  assert.equal(loanRes.data.loan.interestRate, 8.65);

  // 1.4 Insurance Details
  const insRes = await apiCall(env, "POST", "/v1/finance/insurances", {
    token,
    body: {
      provider: "HDFC Ergo",
      policyName: "Family Floater Health",
      policyNumber: "HE-998877",
      policyType: "Health",
      insuredMemberName: "All Family",
      renewalDate: "2027-01-15",
      premiumAmount: 28000,
      premiumFrequency: "YEARLY",
      coverageAmount: 1000000,
    },
  });
  assert.equal(insRes.status, 201);
  assert.equal(insRes.data.insurance.coverageAmount, 1000000);

  // 1.5 Investment Details (with all extended fields + SIP validation)
  const badSip = await apiCall(env, "POST", "/v1/finance/investments", {
    token,
    body: {
      name: "Nifty 50 Index",
      investmentType: "MUTUAL_FUND",
      investedAmount: 100000,
      isSip: true,
    },
  });
  assert.equal(badSip.status, 400);

  const invRes = await apiCall(env, "POST", "/v1/finance/investments", {
    token,
    body: {
      name: "Nifty 50 Index Fund",
      investmentType: "MUTUAL_FUND",
      institution: "Zerodha Coin",
      accountOrFolioNo: "FOLIO-12345",
      investedAmount: 240000,
      currentValue: 295000,
      expectedReturnRate: 12.5,
      startDate: "2024-01-01",
      maturityDate: "2034-01-01",
      isSip: true,
      sipAmount: 10000,
      sipFrequency: "MONTHLY",
      ownerName: "Amit Verma",
    },
  });
  assert.equal(invRes.status, 201);
  assert.equal(invRes.data.investment.isSip, true);
  assert.equal(invRes.data.investment.currentValue, 295000);

  // Aggregated Summary
  const summaryRes = await apiCall(env, "GET", "/v1/finance/summary?month=2026-12", { token });
  assert.equal(summaryRes.status, 200);
  assert.equal(summaryRes.data.monthlyBudgetPlanned, 18000);
  assert.equal(summaryRes.data.monthlyExpenseTotal, 4500);
  assert.equal(summaryRes.data.totalMonthlyEmi, 42500);
  assert.equal(summaryRes.data.totalLoanDue, 3200000);
  assert.equal(summaryRes.data.totalInvested, 240000);
  assert.equal(summaryRes.data.totalInvestmentCurrentValue, 295000);
});
