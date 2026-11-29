# CivicFix AI — Milestone 5.4 Implementation Report
## Persistent In-App Notifications, Auditing & Backend Integration

**Milestone:** M5.4  
**Role:** Member 1 — Backend Lead  
**Repository:** `C:/Users/DELL/Desktop/CivicFix-AI`  
**Base Commit / Expected HEAD:** `0c56ef5abb408fd85bcfbb409095b9cc15b4ba5a`  
**Database Infrastructure:** MongoDB Replica Set `rs0` on port 27017  
**Date:** November 2026  

---

## 1. Initial State & Git Verification

Prior to implementing Milestone 5.4, the repository working tree was inspected:
- **Verified HEAD:** `0c56ef5abb408fd85bcfbb409095b9cc15b4ba5a`
- **Branch:** `main`
- **Pre-M5.4 Test Baseline:** 568 passing tests across 33 test files (including 71 live MongoDB tests).
- **Working Tree Integrity:** All uncommitted files from milestones M4B, M4C, M5.0, M5.1, M5.2, and M5.3 were strictly preserved.
- **Zero Destructive Actions:** No `git reset`, `git clean`, `git stash`, `git checkout`, `git commit`, or `git push` commands were executed.

---

## 2. Phase 0 — Audit & Architecture Findings

### A1. MongoDB Compound Sparse Index Behavior
In standard MongoDB, an index marked `{ unique: true, sparse: true }` on multiple fields (e.g. `{ userId: 1, idempotencyKey: 1 }`) only excludes documents where **all** index fields are missing. Because `userId` is present on every notification document, multiple documents with `idempotencyKey: null` for the same user triggered an `E11000 duplicate key error` on the null idempotency key.
- **Solution Implemented:** Configured a partial filter expression on the unique index:
  `{ userId: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } }`
  This guarantees that un-keyed notifications can exist in arbitrary quantities while keyed notifications enforce strict idempotency per user.

### A2. State Machine Status Rules
In `ComplaintStateMachine`, transitions follow strict role-based lifecycle progressions:
- `SUBMITTED` -> `AI_PROCESSED` or `PENDING_REVIEW`
- `PENDING_REVIEW` -> `ASSIGNED` or `REJECTED`
- `ASSIGNED` -> `IN_PROGRESS`
- `IN_PROGRESS` -> `RESOLVED` (requires photographic resolution proof)
Integration test fixtures were aligned to adhere strictly to these lifecycle rules.

### A3. Disconnected Mongoose Buffering in Unit Tests
Unit tests running without a live database or mock for `NotificationModel` buffered queries for 10 seconds before throwing a timeout. In `tests/unit/complaint.service.test.ts`, `NotificationService.prototype` methods and `NotificationModel` were properly mocked, reducing execution time from several minutes to **52 milliseconds**.

---

## 3. Phase 1 — Notification Model Hardening

The notification model (`apps/backend/src/models/notification.model.ts`) was updated and hardened:

### Schema Fields
- `userId`: `ObjectId`, ref `'User'`, required, indexed.
- `complaintId`: `ObjectId`, ref `'Complaint'`, optional, indexed.
- `type`: `NotificationType` enum:
  - `COMPLAINT_SUBMITTED`: Fired when a citizen submits a new complaint.
  - `COMPLAINT_ASSIGNED`: Fired when an authority assigns a worker.
  - `STATUS_CHANGED`: Fired on lifecycle state transitions.
  - `PROOF_SUBMITTED`: Fired when a worker uploads resolution proof.
  - `COMPLAINT_RESOLVED`: Fired when a complaint is marked resolved.
  - `SLA_BREACHED`: Fired when an SLA deadline is breached.
  - `SLA_ESCALATED`: Fired when an escalation level is applied.
  - `SYSTEM`: General notifications.
- `title`: `string`, required, trimmed.
- `message`: `string`, required, trimmed.
- `isRead`: `boolean`, default `false`, indexed.
- `readAt`: `Date | null`, default `null`.
- `idempotencyKey`: `string | null`, default `null`, trimmed.
- `metadata`: `Record<string, unknown> | null`, default `null`.
- `createdAt`: `Date`, default `Date.now`, indexed.

### Indexes
1. `{ userId: 1, isRead: 1, createdAt: -1 }`: Optimizes unread notification queries sorted by latest.
2. `{ userId: 1, createdAt: -1 }`: Optimizes paginated notifications listing.
3. `{ userId: 1, idempotencyKey: 1 }` with `{ unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }`: Guarantees database-level idempotent notification generation without false duplicate collisions.

---

## 4. Phase 2 — Notification Service Implementation

Implemented in `apps/backend/src/services/notification.service.ts`:

### Core Service Capabilities
1. **Non-Blocking Error Isolation:** Notification creation methods catch database and network errors internally, logging them via Winston without throwing. A notification failure never corrupts or rolls back the caller's primary business operations.
2. **Graceful Idempotency Absorption:** If an `E11000` duplicate key violation occurs on `idempotencyKey`, `createNotification` logs a debug entry and returns `null` instead of raising an error.
3. **Domain Event Dispatches:**
   - `notifyComplaintSubmitted`: Sends a confirmation notification to the reporting citizen.
   - `notifyComplaintAssigned`: Dispatches task notification to the assigned worker and updates the citizen.
   - `notifyStatusChanged`: Sends lifecycle updates to the citizen (`STATUS_CHANGED` or `COMPLAINT_RESOLVED`).
   - `notifyProofUploaded`: Informs the citizen that resolution photographs have been uploaded.
   - `notifyEscalation`: Connected directly to `EscalationService.addListener` in `NotificationService.init()`. Delivers tailored escalation alerts to the citizen, the assigned worker, and all department authorities.
4. **User Notification Management:**
   - `listUserNotifications(userId, query)`: Supports pagination (`page`, `limit`), read status filter (`isRead`), notification type filter (`type`), and stable sorting (`createdAt: -1`).
   - `markAsRead(notificationId, userId)`: Verifies document existence (throws `NotFoundError` / 404 if missing) and user ownership (throws `ForbiddenError` / 403 if owned by another user) before updating `isRead: true` and `readAt: new Date()`.
   - `markAllAsRead(userId)`: Atomically updates all unread notifications for the user using `updateMany({ userId, isRead: false }, { isRead: true, readAt: new Date() })`.
   - `getUnreadCount(userId)`: Returns count of unread notifications for badge rendering.

---

## 5. Phase 3 — HTTP API & Route Layer

### Route Handlers
Mounted at `/api/v1/notifications` in `apps/backend/src/routes/notification.routes.ts`:

| Method | Endpoint | Auth | Description | Status Codes |
|:---|:---|:---|:---|:---|
| `GET` | `/api/v1/notifications` | Required | List user notifications with pagination & filters | 200, 400, 401 |
| `GET` | `/api/v1/notifications/unread-count` | Required | Get count of unread notifications | 200, 401 |
| `PATCH` | `/api/v1/notifications/read-all` | Required | Mark all user notifications as read | 200, 401 |
| `PATCH` | `/api/v1/notifications/:id/read` | Required | Mark specific notification as read | 200, 400, 401, 403, 404 |

### Request Validation
Implemented in `apps/backend/src/validators/notification.validator.ts`:
- `listNotificationsQuerySchema`:
  - `page`: positive integer, default `1`.
  - `limit`: positive integer between `1` and `100`, default `20`.
  - `isRead`: optional boolean filter parsed from query string (`'true'` / `'false'`).
  - `type`: optional valid `NotificationType` enum.
- `markNotificationReadParamsSchema`:
  - `id`: valid 24-character hexadecimal MongoDB ObjectId string.

---

## 6. Phase 4 — Verification & Test Results

### 1. Test Suite Breakdown

| Test Category | Test File | Test Count | Status |
|:---|:---|:---|:---|
| **Unit Tests** | `tests/unit/notification.service.test.ts` | 15 tests | Passed |
| **HTTP Integration Tests** | `tests/integration/notification.test.ts` | 10 tests | Passed |
| **Live Replica Set Tests** | `tests/integration/notification.mongo.test.ts` | 10 tests | Passed |
| **Existing Test Suite** | 33 existing test files | 568 tests | Passed |
| **Total Test Suite** | **36 test files** | **603 tests** | **All Passed** |

### 2. Live MongoDB Replica Set Test Coverage (`notification.mongo.test.ts`)
Executed against MongoDB replica set `rs0`:
1. Persistence of citizen notification upon complaint submission.
2. Dual notification persistence for both worker and citizen upon worker assignment.
3. Notification persistence for citizen upon complaint status transition.
4. Notification persistence for citizen upon resolution proof upload.
5. Multi-party notification persistence (citizen, worker, department authorities) upon SLA breach escalation.
6. Database-level idempotency enforcement via compound partial unique index.
7. Marking single notification as read with `readAt` timestamp persistence.
8. Security ownership check: rejecting read updates to other users' notifications with HTTP 403 Forbidden.
9. Marking all notifications as read for the authenticated user without affecting other users.
10. Accurate unread count calculation for authenticated user.

### 3. Compilation & Typecheck
- **TypeScript Typecheck (`npm run lint` / `tsc --noEmit`):** 0 errors.
- **Production Build (`npm run build` / `tsc`):** Successfully compiled to `dist/` with 0 errors.

---

## 7. Deliverables & Safety Compliance Checklist

| Item | Requirement | Status | Notes |
|:---|:---|:---|:---|
| 1 | Work restricted to `apps/backend/` | Satisfied | No frontend or AI service files touched |
| 2 | No emojis in code, logs, or reports | Satisfied | Verified zero emoji glyphs |
| 3 | No CSS gradients | Satisfied | Preserved user design guideline |
| 4 | Working tree preservation | Satisfied | 0 git resets, clean, or commits |
| 5 | Non-blocking notifications | Satisfied | Notification errors never break primary flows |
| 6 | Database-level idempotency | Satisfied | Unique partial filter index on `{ userId, idempotencyKey }` |
| 7 | Full regression passing | Satisfied | 603/603 tests passing across 36 files |
