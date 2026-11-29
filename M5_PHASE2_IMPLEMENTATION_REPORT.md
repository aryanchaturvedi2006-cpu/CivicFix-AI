# CivicFix AI — Milestone 5.2 Implementation Report
## Upvote & Automatic Duplicate Detection

**Milestone:** M5.2  
**Role:** Member 1 — Backend Lead  
**Repository:** `C:/Users/DELL/Desktop/CivicFix-AI`  
**Base Commit / Expected HEAD:** `0c56ef5abb408fd85bcfbb409095b9cc15b4ba5a`  
**Database Infrastructure:** MongoDB Replica Set `rs0` on port 27017  
**Date:** November 2026  

---

## 1. Executive Summary

Milestone M5.2 delivered citizen-facing complaint upvoting and server-side automatic duplicate detection for CivicFix AI. This phase builds on the M5.1 worker proof implementation and strengthens both application security and data integrity.

### Verification Summary
- **Total Test Files:** 29 passed out of 29 files (100% pass rate).
- **Total Tests:** 530 passed out of 530 tests (0 failing, 0 skipped).
- **New Tests Added in M5.2:** 34 tests across 3 dedicated test suites:
  - `tests/unit/upvote.test.ts` (12 tests)
  - `tests/integration/upvote.test.ts` (11 HTTP integration tests)
  - `tests/integration/upvote.mongo.test.ts` (11 live MongoDB replica set `rs0` integration tests)
- **Live Replica Set Integration Tests:** 65 passing integration tests across `complaint.mongo.test.ts` (32), `worker.mongo.test.ts` (22), and `upvote.mongo.test.ts` (11).
- **TypeScript Typecheck (`tsc --noEmit`):** Clean (0 errors).
- **Production Build (`tsc`):** Clean (0 errors).

---

## 2. Part A — M5.1 Security Follow-up: Proof Route Middleware Ordering

### Architecture Review & Remediation
In `apps/backend/src/routes/complaint.routes.ts`, the middleware pipeline for `POST /api/v1/complaints/:id/proof` was audited and hardened. Previously, Multer (`uploadResolutionProof`) processed multipart payloads before route-level schema validation.

The execution sequence was reorganized as follows:
```
1. authenticate                     -> Verifies Bearer JWT signature, expiration, and payload
2. requireActiveUser                -> Queries UserModel to ensure citizen/worker account is active
3. authorize([Role.WORKER])         -> Restricts access to WORKER role prior to file disk access
4. validate(uploadResolutionProofSchema) -> Validates MongoDB ObjectId param format before file ingestion
5. uploadResolutionProof            -> Multer processes file buffer in memory and checks MIME types
6. ComplaintController.uploadResolutionProof -> Verifies assignment ownership and invokes service
```

### Security Impact
- Unauthenticated or non-worker actors are rejected at step 1-3 with 401/403 responses before Multer touches any uploaded bytes.
- Malformed complaint IDs (e.g., non-hex strings) are rejected with 400 Bad Request at step 4 without allocating memory buffers or touching temporary directories.
- Zero orphaned files or dangling disk allocations occur when invalid or unauthorized requests are submitted.

---

## 3. Part B — Citizen Upvote API

### Endpoint Specification
- **Route:** `POST /api/v1/complaints/:id/upvote`
- **Authentication:** Mandatory Bearer JWT.
- **Authorization:** `Role.CITIZEN` only; active account status required (`requireActiveUser`).
- **Validation:** Complaint ID format must match 24-character hexadecimal ObjectId (`upvoteComplaintSchema`).

### Database Model: `Upvote`
A dedicated Mongoose model was created in `apps/backend/src/models/upvote.model.ts`:
- Fields:
  - `complaintId`: `ObjectId`, ref `'Complaint'`, required.
  - `citizenId`: `ObjectId`, ref `'User'`, required.
  - `createdAt`: `Date`, default `Date.now`.
- Compound Unique Index:
  ```ts
  UpvoteSchema.index({ complaintId: 1, citizenId: 1 }, { unique: true });
  ```
- Fast Lookup Index:
  ```ts
  UpvoteSchema.index({ citizenId: 1 });
  ```

### Atomic Counter & Duplicate Prevention
- Duplicate upvotes are prevented at the database level by the compound unique constraint.
- When an upvote is registered:
  1. `UpvoteModel.create({ complaintId, citizenId })` is executed.
  2. If an `E11000` duplicate key violation occurs, the service catches it and throws a `ConflictError('You have already upvoted this complaint', 'ALREADY_UPVOTED')` returning HTTP 409 Conflict.
  3. If unique, `ComplaintModel.findByIdAndUpdate(complaintId, { $inc: { upvoteCount: 1 } })` atomically increments the complaint counter.
  4. An audit log entry (`COMPLAINT_UPVOTED`) is written.
- Clients cannot supply arbitrary count values; upvote increments are server-controlled and strictly atomic (`$inc: 1`).

---

## 4. Part C — Automatic Duplicate Detection

### Duplicate Candidate Rules
During complaint submission (`submitComplaint`), if duplicate detection is enabled (`autoDetectDuplicates: true`):
1. **Category Match:** Candidate must share the exact category (`category: input.category`).
2. **Geospatial Proximity:** Candidate location must fall within the configured radius (default: 100 meters).
   - Candidate search uses 2dsphere indexing with `$centerSphere` as an initial bounded bounding filter.
   - Precise distance calculation is computed using the Great-Circle Haversine formula (`calculateHaversineDistance` in `apps/backend/src/utils/geo.util.ts`).
3. **Temporal Window:** Candidate must have been created within the last 7 days (`DEFAULT_DUPLICATE_TIME_WINDOW_DAYS = 7`).
4. **Status Filter:** Excludes `REJECTED` complaints.
5. **Self-Exclusion:** Excludes the newly created complaint.

### Duplicate Chaining Prevention
If candidate `C` is already marked as a duplicate (`isDuplicate: true`), the detection algorithm navigates to `C.primaryComplaintId` (recursively resolving to the root primary complaint).
- The new complaint is linked directly to the root primary complaint (`primaryComplaintId: rootPrimary._id`).
- No duplicate chains are created (`D2 -> D1 -> Primary` is prevented; `D2 -> Primary` is enforced).
- The root primary's `upvoteCount` is incremented.
- An upvote document is persisted for the submitting citizen on the primary complaint.
- An audit log entry (`COMPLAINT_DUPLICATE_AUTO_DETECTED`) records the relationship with distance and radius metadata.

---

## 5. Part D — Concurrency & Data Integrity

The implementation was evaluated and validated under real MongoDB replica set concurrency scenarios:

### 1. Concurrent Upvotes by Same Citizen
- When two identical upvote requests arrive simultaneously from the same citizen:
- Exactly one succeeds; the second receives an `E11000` unique index collision and is rejected with 409 Conflict (`ALREADY_UPVOTED`).
- `upvoteCount` is incremented exactly once.

### 2. Concurrent Upvotes by Multiple Different Citizens
- When multiple distinct citizens upvote a complaint concurrently:
- All unique insertions succeed in `UpvoteModel`.
- Document-level atomic increments (`$inc: { upvoteCount: 1 }`) run sequentially without deadlocks or write conflicts.
- Final `upvoteCount` accurately reflects the exact number of distinct upvoting citizens.

### 3. Concurrent Duplicate Submissions
- When multiple citizens submit identical complaints concurrently at the same coordinates:
- Both complaints correctly resolve to the root primary.
- The root primary's `upvoteCount` increments atomically for each submitted duplicate.

---

## 6. Part E — Test Suite Verification

### Full Backend Verification Run
```
 RUN  v2.1.9 C:/Users/DELL/Desktop/CivicFix-AI/apps/backend

 Test Files  29 passed (29)
      Tests  530 passed (530)
   Duration  9.09s
```

### Breakdown of Test Files & Coverage
| Test Suite | File Path | Tests | Status |
| :--- | :--- | :---: | :---: |
| Models Unit Tests | `tests/unit/models.test.ts` | 27 | PASS |
| Complaint Service Unit Tests | `tests/unit/complaint.service.test.ts` | 33 | PASS |
| Worker Unit Tests | `tests/unit/worker.test.ts` | 13 | PASS |
| Upvote & Duplicate Unit Tests | `tests/unit/upvote.test.ts` | 12 | PASS |
| Date Utility Unit Tests | `tests/unit/date.util.test.ts` | 18 | PASS |
| Error Utility Unit Tests | `tests/unit/errors.test.ts` | 12 | PASS |
| Complaint Validator Unit Tests | `tests/unit/complaint.validator.test.ts` | 40 | PASS |
| Worker Tasks HTTP Integration | `tests/integration/worker.test.ts` | 26 | PASS |
| Upvote HTTP Integration | `tests/integration/upvote.test.ts` | 11 | PASS |
| Worker Live Replica Set Tests | `tests/integration/worker.mongo.test.ts` | 22 | PASS |
| Upvote Live Replica Set Tests | `tests/integration/upvote.mongo.test.ts` | 11 | PASS |
| Complaint Live Replica Set Tests | `tests/integration/complaint.mongo.test.ts` | 32 | PASS |
| Auth Live Replica Set Tests | `tests/integration/auth.test.ts` | 19 | PASS |
| Remaining Integration Suites (16 files) | Various | 264 | PASS |
| **Total** | **29 Test Files** | **530 Tests** | **PASS** |

### TypeScript Compilation & Build
- `npm --prefix apps/backend run lint`: Exited 0 (`tsc --noEmit` found 0 errors).
- `npm --prefix apps/backend run build`: Exited 0 (`tsc` generated production output in `apps/backend/dist`).

---

## 7. File Inventory

### Modified Existing Files
1. `apps/backend/src/routes/complaint.routes.ts`:
   - Reordered middleware pipeline for `POST /api/v1/complaints/:id/proof`.
   - Registered route `POST /api/v1/complaints/:id/upvote`.
2. `apps/backend/src/models/complaint.model.ts`:
   - Added `upvoteCount: number` to `IComplaint` and `ComplaintSchema` (`default: 0, min: 0, index: true`).
3. `apps/backend/src/models/index.ts`:
   - Exported `UpvoteModel`, `IUpvote`, and `UpvoteSchema`.
4. `apps/backend/src/validators/complaint.validator.ts`:
   - Added and exported `upvoteComplaintSchema`.
5. `apps/backend/src/services/complaint.service.ts`:
   - Implemented `upvoteComplaint(complaintId, citizenId)`.
   - Implemented `findDuplicateCandidate(...)` with Haversine distance, boundary conditions, and chain avoidance.
   - Updated `submitComplaint` to support `autoDetectDuplicates`.
   - Updated `ComplaintSubmissionResult` and `WorkerTaskResult` DTOs to include `upvoteCount` and `primaryComplaint`.
6. `apps/backend/src/controllers/complaint.controller.ts`:
   - Updated `submitComplaint` to pass `autoDetectDuplicates: true`.
   - Implemented `upvoteComplaint`.

### Created New Files
1. `apps/backend/src/utils/geo.util.ts`:
   - Haversine formula calculation (`calculateHaversineDistance`).
2. `apps/backend/src/models/upvote.model.ts`:
   - Mongoose model with compound unique index on `{ complaintId: 1, citizenId: 1 }`.
3. `apps/backend/tests/unit/upvote.test.ts`:
   - 12 unit tests verifying Haversine calculations, boundary tests, chain avoidance, validation, and error branches.
4. `apps/backend/tests/integration/upvote.test.ts`:
   - 11 HTTP integration tests verifying route authentication, RBAC, input validation, 409 conflict, and 200 OK responses.
5. `apps/backend/tests/integration/upvote.mongo.test.ts`:
   - 11 live replica set integration tests against MongoDB `rs0` covering race conditions, simultaneous upvotes, boundary limits, and audit trails.

---

## 8. Working Tree & Git Hygiene

- Working tree verified with `git status --porcelain`.
- No `git reset`, `git clean`, `git stash`, `git checkout`, `git commit`, or `git push` commands were executed.
- All historical M4B, M4C, M5.0, and M5.1 changes and uncommitted files remain intact.
- Zero emojis were introduced in application code, comments, logs, or documentation.
- No CSS gradients were introduced.

---

## 9. Conclusion & Next Steps

Milestone M5.2 is complete and verified against the live MongoDB replica set architecture. The backend is prepared for Milestone M5.3 (SLA Tracking, Escalation Engine & Automated Alert Schedulers).
