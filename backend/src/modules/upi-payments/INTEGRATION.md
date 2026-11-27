# UPI bank-verified payments integration

## Assumptions

- The backend uses one PostgreSQL database and all API instances run the same Prisma migration.
- One configured `UPI_PAYEE_ID` represents one payee account; it has exactly 100 concurrent amount slots (`.00`–`.99`).
- Gmail access is read-only and the configured inbox receives the bank's UPI credit alerts. The bundled parser is HDFC-format-specific.
- A UPI QR cannot be revoked inside a payer's UPI app. The API rejects submission after expiry, and the UI disables the expired QR.
- Only a matching bank credit can automatically mark a QR payment paid. Screenshot/OCR data is never proof; it can only supply the UTR.
- Email delivery is optional. If `EMAIL_FROM` is blank the API still verifies payments, but does not start the email/PDF worker.

## Plug in

1. Copy the relevant variables from [env.example](./env.example) into `backend/.env` or the backend host's environment settings. Do not copy secrets into the frontend.
   - Set `UPI_PAYMENTS_ENABLED=true`, `UPI_PAYEE_ID`, and `UPI_PAYEE_NAME`.
   - Set `UPI_CRON_API_KEY` to a random secret with at least 32 characters.
   - Add Gmail OAuth `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, and `GMAIL_REFRESH_TOKEN` with the `gmail.readonly` scope. These are required when UPI payments are enabled.
   - Set `UPI_ADMIN_EMAIL` if the admin should get an email alert when Gmail authorization fails.
   - For notifications/PDF receipts, configure `EMAIL_FROM`, `EMAIL_PROVIDER=api` and `EMAIL_API_KEY` (or configure all `SMTP_*` values and use `EMAIL_PROVIDER=smtp`). Render free services should use the HTTPS API provider.
   - Set `EMAIL_RECEIPT_SECRET` to a separate random secret and `EMAIL_RECEIPT_BASE_URL` to the public API origin ending in `/api/public`.
2. From `backend`, run `npm run db:generate` and `npm run db:migrate`. Migration [20261126143000_durable_upi_reconciliation](../../prisma/migrations/20261126143000_durable_upi_reconciliation/migration.sql) adds only feature tables and the UPI session enum. Startup seeds the 100 slot rows for the configured payee with `ON CONFLICT`-safe creation.
3. Keep the existing UPI router mount in `backend/src/app.js`. The internal nightly router must be mounted **before** the API CORS middleware; the new PDF router is registered through the optional public-router dispatcher.
4. Restart the backend. It initializes the slot pool and starts a database-backed worker that claims due sessions every 10 seconds using `FOR UPDATE SKIP LOCKED`.
5. To schedule the nightly reconcile on Render, add a daily cron job at `30 18 * * *` UTC (00:00 IST the following day). POST to:

   ```text
   https://<backend-host>/api/internal/upi/nightly-reconcile
   ```

   Include `x-api-key: <UPI_CRON_API_KEY>`. Use `?dryRun=true` to inspect the proposed summary without storing/matching credits or changing payment state. The endpoint is rate-limited and uses a transaction-scoped PostgreSQL advisory lock.
6. On the resident's **My Maintenance** page, open a bill's UPI payment option. The resident can save the QR, open a no-`tr` UPI link, upload a screenshot for OCR-assisted UTR entry, or type the UTR. After submission, the dialog polls session status every five seconds. The admin **Check transactions** button remains available only when `UPI_EMAIL_CHECK_ENABLED=true`.

## Verification and retention behavior

- A session is bound to the resident, society and bill. Reopening an active/submitted/unverified payment returns that same session.
- Slots are reserved atomically per payee with `SKIP LOCKED`; no slot yields HTTP 503. An unused slot remains reserved until QR TTL plus `UPI_SLOT_RELEASE_GRACE_SECONDS`. Submitted payments keep their slot until verification or the final retry, then it is released.
- A submission is accepted only before `expiresAt`. The QR's `tr` parameter is omitted from the tap-to-open link because some UPI apps reject it.
- The worker first checks after `UPI_VERIFY_DELAY_SECONDS`, then retries after each value in `UPI_VERIFY_RETRY_SCHEDULE`. Exact amount, email received time inside the session window, and the submitted UTR (when present) must match. Ambiguous/mismatched credits are left for review.
- After retries, an unverified payment request remains pending; nightly reconciliation may still find an in-window bank credit. Old sessions beyond `UPI_NIGHTLY_MAX_LOOKBACK_DAYS` are flagged for manual review and do not expand the Gmail query.
- Gmail message IDs are stored once. A bank credit and a UTR can be consumed by at most one recorded payment. Parser failures are logged and never treated as matches.
- Receipt links are HMAC-signed and expire after `EMAIL_PDF_LINK_TTL_DAYS`; they download a server-generated PDF without requiring login. Delivery retries use `EmailOutbox`, and email failure does not roll back a verified payment.

## Plug out

- Quick disable: set `UPI_PAYMENTS_ENABLED=false` and restart. `GET /api/upi-payments/config` remains available so the frontend can fall back to its normal payment form.
- Remove the API integration by removing the `internalUpiRoutes` and UPI router mounts/imports from `backend/src/app.js`, removing the optional public PDF route dispatcher if no other feature uses it, and removing UPI initialization/worker startup from `backend/src/server.js`.
- Remove the frontend UPI modal integration/imports only if the feature is being removed from the resident UI.
- Keep the migration and its tables if historical UPI sessions, credits, review flags, or queued emails are needed. Do not drop them as part of a routine disable.

## Existing files edited for this feature

- `backend/prisma/schema.prisma` — models and relations for new UPI tables.
- `backend/src/app.js` — no-CORS internal route mount and optional public PDF router registration.
- `backend/src/server.js` — slot initialization, UPI worker, and optional email worker startup/shutdown.
- `backend/package.json` and `backend/package-lock.json` — PDFKit and SMTP provider dependencies.
- `frontend/src/features/upi-payments/UpiPaymentModal.jsx` and `upiApi.js` — no-`tr` link, QR download, expiry, status polling and receipt link.
- Existing UPI files under `backend/src/modules/upi-payments/` are extended to use Postgres state and Gmail-window matching; obsolete in-memory `sessionStore.js` and one-shot `reconcile.js` were removed.
