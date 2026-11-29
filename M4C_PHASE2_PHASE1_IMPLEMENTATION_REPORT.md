# CivicFix AI — M4C Phase 2.1: Runtime & Service Decoupling Implementation Report

**Milestone**: M4C — Query Hardening, Architecture Modernization & Legacy Cleanup  
**Sub-phase**: Phase 2.1 — Runtime & Service Decoupling  
**Repository**: `C:/Users/DELL/Desktop/CivicFix-AI`  
**Branch**: `main`  
**HEAD Commit**: `0c56ef5abb408fd85bcfbc409095b9cc15b4ba5a`  
**Execution Date**: 2026-11-29  
**Status**: COMPLETE (Phase 2.1 Decoupling Verified)  

---

## 1. Executive Summary

In Milestone M4C Phase 2.1, the backend runtime and core complaint service were decoupled from the legacy Prisma ORM and PostgreSQL transitional layer. The application runtime now operates exclusively with MongoDB and Mongoose ODM, eliminating active runtime dependencies on PostgreSQL while preserving all existing business logic, validation, departmental isolation, concurrency handling, and audit logging.

All changes were applied strictly within the Phase 2.1 scope defined in the approved `M4C_PHASE2_IMPLEMENTATION_PLAN.md` V2. Prisma npm dependencies, schema files, migrations, and Docker resources remain in place for subsequent sub-phases.

---

## 2. Files Changed

A total of five scoped files were modified:

| # | File Path | Scope Category | Exact Modifications |
|:---|:---|:---|:---|
| 1 | [server.ts](file:///C:/Users/DELL/Desktop/CivicFix-AI/apps/backend/src/server.ts) | Runtime Lifecycle | Removed `prisma` import, removed transitional `await prisma.$connect()` block in `startServer()`, and simplified `gracefulShutdown()` to disconnect only MongoDB via `await disconnectDatabase()`. |
| 2 | [env.ts](file:///C:/Users/DELL/Desktop/CivicFix-AI/apps/backend/src/config/env.ts) | Configuration Schema | Removed `DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),` from the Zod schema. Preserved all other environment variables and validations. |
| 3 | [apps/backend/.env](file:///C:/Users/DELL/Desktop/CivicFix-AI/apps/backend/.env) | Local Environment | Removed the line `DATABASE_URL=postgresql://...`. Preserved all other variables, secrets, and MongoDB replica set URI intact. |
| 4 | [error.middleware.ts](file:///C:/Users/DELL/Desktop/CivicFix-AI/apps/backend/src/middlewares/error.middleware.ts) | Middleware | Removed Prisma-specific error code blocks (`P2002` and `P2025`). Preserved native MongoDB duplicate key error code `11000` mapping to 409 `DUPLICATE_RESOURCE`. |
| 5 | [complaint.service.ts](file:///C:/Users/DELL/Desktop/CivicFix-AI/apps/backend/src/services/complaint.service.ts) | Service Layer | Removed Prisma imports (`PrismaClient`, `prisma`), removed `private readonly db: PrismaClient;`, simplified constructor to `constructor(storageProvider?: IStorageProvider)`, removed `getPrismaClient()`, removed Prisma `P2002` handling in `isTrackingCollision()`, and removed `isCitizenForeignKeyError()` in favor of existing native Mongoose citizen lookup. |

---

## 3. Implementation Details

### 3.1 Server Lifecycle Decoupling (`server.ts`)
- **Startup**: The transitional block connecting to PostgreSQL via `await prisma.$connect()` was removed. The server initiates only the MongoDB connection via `await connectDatabase()`.
- **Graceful Shutdown**: The shutdown handler previously awaited `Promise.allSettled([disconnectDatabase(), prisma.$disconnect()])`. This was replaced with a direct invocation of `await disconnectDatabase()`, cleanly terminating MongoDB connections upon receiving `SIGINT` or `SIGTERM`.

### 3.2 Environment Schema Hardening (`env.ts` & `.env`)
- In `env.ts`, `DATABASE_URL` was removed from `envSchema`. The application no longer requires or validates a PostgreSQL connection string on startup.
- In `apps/backend/.env`, the obsolete `DATABASE_URL` entry was excised. All secrets (`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `BCRYPT_SALT_ROUNDS`, `MONGODB_URI`) remain untouched.

### 3.3 Centralized Error Handling Decoupling (`error.middleware.ts`)
- The error handler section for database-specific errors was simplified.
- Handlers for `errorCode === 'P2002'` (Prisma unique constraint) and `errorCode === 'P2025'` (Prisma record not found) were removed.
- MongoDB native error handling for `errorCode === 11000` was preserved: it parses `err.keyPattern`, logs a structured warning, and returns HTTP 409 with code `DUPLICATE_RESOURCE`.

### 3.4 Complaint Service Decoupling (`complaint.service.ts`)
- **Dependency Inversion**: Removed `@prisma/client` and `../config/prisma.js` imports. The service class no longer stores `this.db` or exposes `getPrismaClient()`.
- **Constructor Simplification**: The constructor now accepts only `storageProvider?: IStorageProvider`.
- **Tracking Collision Retry**: `isTrackingCollision()` now evaluates exclusively native MongoDB error `11000` on the `trackingNumber` index key. The fallback check for Prisma `P2002` was removed.
- **Foreign Key Violation Decoupling**: The helper `isCitizenForeignKeyError()` and its call in `submitComplaint()` were removed. In MongoDB, referential integrity for the submitting citizen is verified natively via `const citizen = await UserModel.findById(citizenObjectId); if (!citizen) throw new AppError('The authenticated citizen account does not exist or has been removed', 400, 'CITIZEN_NOT_FOUND');`.

---

## 4. Prisma Reference Audit in Scoped Files

A recursive pattern search for `prisma|Prisma|DATABASE_URL` was executed against all five scoped files:
```powershell
Select-String -Path @(
  "apps/backend/src/server.ts",
  "apps/backend/src/config/env.ts",
  "apps/backend/.env",
  "apps/backend/src/middlewares/error.middleware.ts",
  "apps/backend/src/services/complaint.service.ts"
) -Pattern "prisma|Prisma|DATABASE_URL"
```
**Result**: 0 matches found across all five files.

---

## 5. TypeScript Compilation & Production Build

### 5.1 Typecheck (`tsc --noEmit`)
```bash
npm run lint
```
**Result**: Exit code 0. Zero TypeScript errors across all source files.

### 5.2 Production Build (`tsc`)
```bash
npm run build
```
**Result**: Exit code 0. Clean compilation emitting production bundles into `dist/`.

---

## 6. Test Suite Results and Analysis

```bash
npm run test
```
**Summary**:
- **Total Test Files**: 22 files (21 passed, 1 failed).
- **Total Tests**: 441 tests (435 passed, 6 failed).
- **Pass Rate**: 98.6%.

### 6.1 Passing Test Suites (21 files, 435 tests)
All integration and unit test suites passed, including:
- Real MongoDB integration tests against replica set `rs0`:
  - `tests/integration/auth.mongo.test.ts` (PASS)
  - `tests/integration/complaint.mongo.test.ts` (PASS)
- API integration tests:
  - `tests/integration/complaint.test.ts` (101 tests PASS)
  - `tests/integration/auth.test.ts` (PASS)
  - `tests/integration/department.test.ts` (PASS)
- Unit tests:
  - `tests/unit/database.test.ts` (9 tests PASS)
  - `tests/unit/errors.test.ts` (14 tests PASS)
  - `tests/unit/date.util.test.ts` (14 tests PASS)
  - `tests/unit/models.test.ts` (27 tests PASS)
  - `tests/unit/tracking.test.ts` (11 tests PASS)
  - `tests/unit/state-machine.test.ts` (8 tests PASS)
  - `tests/unit/complaint.validator.test.ts` (29 tests PASS)
  - `tests/unit/complaint-rate-limit.middleware.test.ts` (12 tests PASS)
  - `tests/unit/token.service.test.ts` (8 tests PASS)
  - `tests/unit/storage.test.ts` (10 tests PASS)
  - `tests/unit/file-signature.test.ts` (12 tests PASS)
  - `tests/unit/validators.test.ts` (7 tests PASS)

### 6.2 Expected Test Failures in `complaint.service.test.ts` (6 tests)
As anticipated in the Phase 2.1 planning document, exactly 6 tests in `tests/unit/complaint.service.test.ts` failed due to assertions on decoupled Prisma properties or error codes:

1. **Constructor & DI — default storage and prisma instances**:
   - `TypeError: service.getPrismaClient is not a function`.
   - *Cause*: Test calls `expect(service.getPrismaClient()).toBeDefined()`. `getPrismaClient` was decoupled in Phase 2.1.
2. **Constructor & DI — injected mock storage and mock prisma**:
   - `TypeError: service.getPrismaClient is not a function`.
   - *Cause*: Test calls `expect(service.getPrismaClient()).toBe(mockPrisma)`.
3. **Collision Handling — retry on tracking number P2002 collision**:
   - Expected retry on synthetic `PrismaClientKnownRequestError` with code `P2002`.
   - *Cause*: `isTrackingCollision()` now evaluates native MongoDB error `11000` only.
4. **Foreign Key Constraint Handling — map P2003 on citizenId field_name**:
   - Expected 400 `CITIZEN_NOT_FOUND`, received 500.
   - *Cause*: Test injects synthetic `PrismaClientKnownRequestError` with code `P2003`.
5. **Foreign Key Constraint Handling — map P2003 on citizenId target array**:
   - Expected 400 `CITIZEN_NOT_FOUND`, received 500.
   - *Cause*: Test injects synthetic `PrismaClientKnownRequestError` with code `P2003`.
6. **Foreign Key Constraint Handling — do not mask error during storage cleanup**:
   - Expected 400 `CITIZEN_NOT_FOUND`, received 500.
   - *Cause*: Test injects synthetic `PrismaClientKnownRequestError` with code `P2003`.

These 6 unit tests are scheduled for modernization in **Phase 2.2: Test Decoupling**, where they will be updated to test native MongoDB duplicate key errors (`11000`) and native `UserModel.findById` resolution.

---

## 7. Known Scope Limitations

1. **Test Mocks Intact for Phase 2.2**: `apps/backend/tests/integration/complaint.test.ts` and `apps/backend/tests/unit/complaint.service.test.ts` still contain transitional mock declarations that will be cleaned up in Phase 2.2.
2. **Prisma Dependencies & Files Retained**: `@prisma/client`, `prisma`, `apps/backend/prisma/`, and `apps/backend/src/config/prisma.ts` remain on disk and in `package.json` until Phase 2.3 and Phase 2.4.
3. **Docker Resources Retained**: `civicfix-postgres` container and `infrastructure_pgdata` volume remain on the host until Phase 2.4.

---

## 8. Git Safety Verification

- **Branch**: `main`
- **HEAD Commit**: `0c56ef5abb408fd85bcfbc409095b9cc15b4ba5a`
- **Tracked Modified Files**: 18 files (including 16 preserved from M4B/M4C.1, plus `env.ts` and `server.ts`).
- **Gitignored Modified Files**: 1 file (`apps/backend/.env`).
- **Untracked Files**: 8 files (7 preserved from earlier milestones, plus `M4C_PHASE2_PHASE1_IMPLEMENTATION_REPORT.md`).
- **Staged Files**: 0 files.
- **Git Operations**: Zero commits, resets, stashes, or pushes were performed.
