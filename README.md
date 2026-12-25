# family-auth-worker

Cloudflare Workers + D1 backend for the **OneStop** family application.

## Features
- **Invite-gated Family Auth**: Family creator registers with mobile number + password/MPIN (`ADMIN`), invites other family members by mobile number with a time-limited invite code, and only authenticated active members of the same `family_id` can read or mutate that family's records.
- **Financial Information**: Monthly budgets, expense tracking, loans (lender, EMI, current due, interest rate), insurance (renewal date, premium, coverage), investments (invested amount, type, institution/folio, current value, expected return rate, start/maturity dates, SIP details), and monthly summary aggregation.
- **Monthly Grocery List**: Family Master List + Requirement List with Pending/Done transitions recording `added_by`, `added_at`, `done_by`, and `done_at`.
- **Family Member Health Record**: Member profiles (supports both app users and dependents like children/seniors), weight/height measurements (with BMI), and Fever Manager (temperature, medicine given, dosage, symptoms, timestamp, recorder).
- **Tour Expense Details**: Tours (destination, dates, mode of journey, participants), multi-payer expenses (one item paid by multiple participants with atomic D1 batch writes and total validation), and per-participant settlement calculation.

## Local Setup
```bash
npm install
cp .dev.vars.example .dev.vars   # set JWT_SECRET
npm run db:migrate:local
npm run dev                      # http://127.0.0.1:8787
```

## Run Tests
```bash
npm test
```

## Deploy to Cloudflare
```bash
npx wrangler d1 create onestop-family
# Update database_id in wrangler.toml with the returned UUID
npx wrangler secret put JWT_SECRET
npm run db:migrate
npm run deploy
```

## API Overview (`/v1`)
- `GET /v1/health` — Service health check
- **Auth**: `POST /v1/auth/register-family`, `POST /v1/auth/register-invited`, `POST /v1/auth/login`, `POST /v1/auth/refresh`, `POST /v1/auth/logout`, `POST /v1/auth/password`, `GET /v1/auth/me`
- **Family**: `GET /v1/family/members`, `GET /v1/family/invites`, `POST /v1/family/invites`, `DELETE /v1/family/invites/:inviteId`, `DELETE /v1/family/members/:memberId`, `PATCH /v1/family`
- **Finance**:
  - `GET /v1/finance/summary?month=YYYY-MM`
  - `GET|POST /v1/finance/budgets`, `PUT|DELETE /v1/finance/budgets/:id`
  - `GET|POST /v1/finance/expenses`, `PUT|DELETE /v1/finance/expenses/:id`
  - `GET|POST /v1/finance/loans`, `PUT|DELETE /v1/finance/loans/:id`
  - `GET|POST /v1/finance/insurances`, `PUT|DELETE /v1/finance/insurances/:id`
  - `GET|POST /v1/finance/investments`, `PUT|DELETE /v1/finance/investments/:id`
- **Grocery**:
  - `GET|POST /v1/grocery/master`, `PUT|DELETE /v1/grocery/master/:id`
  - `GET|POST /v1/grocery/requirements`, `PATCH /v1/grocery/requirements/:id/done`, `PATCH /v1/grocery/requirements/:id/reopen`, `DELETE /v1/grocery/requirements/:id`
- **Health Records**:
  - `GET|POST /v1/health-records/profiles`, `PUT|DELETE /v1/health-records/profiles/:id`
  - `GET|POST /v1/health-records/profiles/:id/measurements`, `DELETE /v1/health-records/measurements/:id`
  - `GET|POST /v1/health-records/profiles/:id/fever-logs`, `DELETE /v1/health-records/fever-logs/:id`
- **Tours**:
  - `GET|POST /v1/tours`, `GET|PUT|DELETE /v1/tours/:id`
  - `POST /v1/tours/:id/participants`, `DELETE /v1/tours/:id/participants/:participantId`
  - `GET|POST /v1/tours/:id/expenses`, `PUT|DELETE /v1/tours/:id/expenses/:expenseId`
  - `GET /v1/tours/:id/settlement`
