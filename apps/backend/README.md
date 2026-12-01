# CivicFix AI — Backend Service

Production-grade RESTful API service for the CivicFix AI Smart Civic Complaint Platform.

## Architecture Highlights

* **Runtime & Framework**: Node.js (v20+ LTS) with Express.js and TypeScript.
* **Database & ODM**: MongoDB 7 with Mongoose ODM, utilizing single-node replica set `rs0` for multi-document ACID transactions.
* **Authentication**: JWT with SHA-256 hashed refresh token storage in MongoDB, session rotation, and reuse/replay detection.
* **Role-Based Authorization (RBAC)**: Strict permission boundaries for `ADMIN`, `AUTHORITY`, `WORKER`, and `CITIZEN` roles.
* **Complaint Subsystem**:
  * Multipart intake with file signature verification and strict MIME type validation.
  * Geographic coordinates validation within municipal bounding boxes.
  * Centralized state machine lifecycle transitions decoupled from SLA escalations.
  * Department isolation ensuring authority and worker access is scoped to assigned departments.
  * Atomic duplicate complaint marking and resolution synchronization.
* **Department & Worker Discovery API**:
  * `GET /api/v1/departments` — List active municipal departments with SLA policies.
  * `GET /api/v1/departments/:id` — Detailed department view with SLA configurations.
  * `GET /api/v1/departments/:id/workers` — Active field workers assigned to specific departments for task dispatching.
* **Admin Global Complaint Overview**:
  * `GET /api/v1/complaints` — Global query endpoint with advanced filtering by department, status, priority, category, date boundaries, and full-text search. Supports `priority=CRITICAL|HIGH|MEDIUM|LOW` and `sort=priority|newest`.
* **AI Complaint Priority**:
  * Complaint submission and retrieval responses include `priority: { level, score, reasons, estimatedAffected }` and the existing numeric `priorityScore` field.
  * The score combines the existing category/severity/upvote/age score with detected public-safety hazards, urgency language, and a text-derived affected-population estimate. Strong safety hazards are raised to at least HIGH; high/critical severity combined with a safety signal is CRITICAL. Score bands are CRITICAL (80–100), HIGH (50–79), MEDIUM (35–49), and LOW (0–34).
  * Priority is computed from existing complaint fields and stored in the existing `priorityScore` field; no database schema migration is required.
* **Validation**: Strict schema validation via Zod on request body, query parameters, and route params.
* **Security & Hardening**: Helmet HTTP headers, CORS whitelisting, rate limiting (global, auth endpoints, and complaint intake with IP + citizen ID tracking), bcrypt password hashing.
* **Centralized Error Handling**: Exception middleware mapping domain and database errors (e.g. Mongoose validation, CastError, MongoDB duplicate key error 11000) to standard RFC-aligned error envelopes.
* **Audit Logging**: Automatic mutation audit logging via `AuditLogModel` with credential and secret redaction.
* **Native Database Seeding**: Secure, idempotent Mongoose database seeder with strict production guardrails.

## Directory Structure

```
apps/backend/
├── src/
│   ├── config/                        # Typed environment and MongoDB connection lifecycle
│   ├── constants/                     # Enums for roles, complaint statuses, categories, priorities
│   ├── controllers/                   # HTTP boundary controllers (auth, complaint, department)
│   ├── middlewares/                   # Auth, RBAC, Validation, Rate limit, Upload, Error handling
│   ├── models/                        # Mongoose schemas & models (User, Complaint, Department, Session, AuditLog)
│   ├── routes/                        # Express API route modules
│   ├── scripts/                       # Database scripts (native Mongoose seeder: seed.ts)
│   ├── services/                      # Business logic (auth, complaint, department, token, storage)
│   ├── types/                         # Express request augmentations and TypeScript DTOs
│   ├── utils/                         # Standard response builder, AppError classes, date parsing, logger
│   ├── validators/                    # Zod validation schemas
│   ├── app.ts                         # Express application factory
│   └── server.ts                      # Server lifecycle and graceful shutdown
├── tests/                             # Unit & integration test suites (397 unit tests in 27 files, 98 MongoDB integration tests in 9 files)
│   ├── unit/                          # Unit tests (Services, Validators, Rate limiters, Models, Seeder, Utilities)
│   └── integration/                   # Integration tests (Auth HTTP, Complaint HTTP, Department HTTP, Live MongoDB rs0)
├── tsconfig.json
└── package.json
```

## Setup Instructions

### 1. Prerequisites
* Node.js v20+ LTS
* npm v10+
* Docker & Docker Compose (or local MongoDB 7+ with replica set `rs0` enabled)

### 2. Configure Environment
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```

Ensure `MONGODB_URI` points to the replica set:
```env
MONGODB_URI=mongodb://localhost:27017/civicfix_db?replicaSet=rs0&directConnection=true
```

### 3. Install Dependencies
```bash
npm install
```

### 4. Start Stack via Docker Compose
Start the application stack using Docker Compose:
```bash
docker compose -f infrastructure/docker-compose.yml up -d
```

Verify that the replica set is operational:
```bash
docker exec civicfix-mongodb mongosh --port 27017 --quiet --eval "rs.status().ok"
```

#### Docker Host Port Mappings
* **Frontend Web**: `http://localhost:3001`
* **AI Microservice**: `http://localhost:8001`
* **Backend API**: `http://localhost:5000`
* **MongoDB**: `localhost:27017`

#### Internal Docker Service Communication
Internal service communication uses Docker internal DNS and remains isolated from host port mappings:
* Backend to AI service: `http://ai-service:8000`
* Frontend Nginx to Backend API: `http://backend:5000`
* Backend to MongoDB: `mongodb://mongodb:27017`

### 5. Seed Database
Run the native Mongoose database seeder:
```bash
npm run db:seed
```

### 6. Run the Application
```bash
# Development mode with hot-reload
npm run dev

# Production build and start
npm run build
npm start
```

---

## Native Mongoose Database Seeder

The native database seeder (`src/scripts/seed.ts`) initializes canonical municipal departments and administrative accounts.

### Execution Command
```bash
npm run db:seed
```

### Credential Configuration & Environment Variables

| Variable | Environment | Description |
|:---|:---|:---|
| `SEED_ADMIN_PASSWORD` | All | Explicit password for the admin account (`admin@civicfix.gov`). |
| `SEED_AUTHORITY_PASSWORD` | All | Explicit password for the authority officer (`officer.roads@civicfix.gov`). |
| `SEED_WORKER_PASSWORD` | All | Explicit password for the field worker (`worker.roads@civicfix.gov`). |
| `SEED_CITIZEN_PASSWORD` | Non-production | Explicit password for the sample citizen (`citizen@example.com`). |
| `SEED_DEFAULT_PASSWORD` | Non-production only | Fallback password used in development when specific passwords are not set. |
| `ALLOW_PRODUCTION_SEED` | Production only | Required flag (`true`) to permit seeding in production environments. |
| `SEED_FORCE_UPDATE_DEPARTMENTS` | Non-production only | Flag (`true`) to force update department metadata and SLA configurations. |

### Security & Production Guardrails
1. **Production Authorization Gate**: When `NODE_ENV === 'production'`, seeding is blocked unless `ALLOW_PRODUCTION_SEED=true` is explicitly set.
2. **Complexity Enforcement**: In production, each account requires an explicit individual password of at least 12 characters. Common dictionary patterns (such as `password`, `admin`, `123456`) are rejected.
3. **No Production Fallback**: `SEED_DEFAULT_PASSWORD` is prohibited in production.
4. **Sample Citizen Exclusion**: The sample citizen account (`citizen@example.com`) is flagged as not production-eligible and is omitted from production seeding.
5. **Non-Destructive Idempotency**: By default, the seeder preserves existing user accounts and departments without modifying existing credentials or custom SLA policies.
6. **No Force Updates in Production**: Setting `SEED_FORCE_UPDATE_DEPARTMENTS=true` in production throws an error immediately to prevent overwriting operational department configurations.
7. **Secret Redaction**: Plaintext passwords and bcrypt password hashes are never written to standard logs or error messages.

---

## Notification APIs (M5.4)

The backend provides persistent, real-time in-app notifications with database-level idempotency and strict user ownership enforcement:

| Method | Endpoint | Access | Description |
|:---|:---|:---|:---|
| `GET` | `/api/v1/notifications` | Authenticated | Paginated notifications for current user (`page`, `limit`, `isRead`, `type`). |
| `GET` | `/api/v1/notifications/unread-count` | Authenticated | Total count of unread notifications for current user. |
| `PATCH` | `/api/v1/notifications/:id/read` | Authenticated | Mark a specific notification as read (returns 403 if owned by another user). |
| `PATCH` | `/api/v1/notifications/read-all` | Authenticated | Mark all notifications as read for current user. |

---

## Analytics & Reporting APIs (M5.5)

The backend provides high-performance administrative and departmental analytics powered entirely by database-side MongoDB aggregation pipelines:

| Method | Endpoint | Access | Description |
|:---|:---|:---|:---|
| `GET` | `/api/v1/analytics/overview` | Admin / Authority | Lifecycle statistics (pending, in-progress, resolved, overdue), unique vs duplicate counts, and resolution rate. |
| `GET` | `/api/v1/analytics/categories` | Admin / Authority | Complaint metrics grouped by category, sorted descending by volume. |
| `GET` | `/api/v1/analytics/departments` | Admin / Authority | Department metrics including total assigned, resolution rate, and average resolution time in hours. |
| `GET` | `/api/v1/analytics/sla` | Admin / Authority | SLA compliance rate, compliant vs breached counts, currently overdue complaints, and escalations by level (L1/L2/L3). |
| `GET` | `/api/v1/analytics/resolution-trends` | Admin / Authority | Overall resolution duration summary (avg/min/max) and daily resolution trend counts and durations. |

*Query Parameters Supported:* `from` (ISO date), `to` (inclusive ISO date), `departmentId` (Admin-only filter, auto-scoped for Authority), `category` (ComplaintCategory), `status` (ComplaintStatus), `includeDuplicates` (boolean, default true).

---

## Testing Guide

The backend test suite is verified as of Milestone M5.9:
* **Unit Tests**: 397 passed across 27 files.
* **MongoDB Integration Tests**: 98 passed across 9 files (executed against live replica set `rs0`).
* **TypeScript Typecheck**: 0 errors (`npm run lint`).
* **Production Build**: Successful compilation into `dist/` (`npm run build`).

### Automated Test Categories
1. **Unit Tests (`tests/unit/`)**: Fast, isolated tests covering business logic, validators, rate limiters, storage abstractions, password hashing, SLA calculation, notification service error isolation, and analytics boundary/percentage calculations (397 tests across 27 files).
2. **HTTP Integration Tests (`tests/integration/`)**: End-to-end route tests verifying controllers, validation middlewares, authentication guards, role/department authorization, and response envelopes.
3. **Live MongoDB Integration Tests (`tests/integration/*.mongo.test.ts`)**: Real integration tests executed against MongoDB replica set `rs0` on an isolated test database (98 tests across 9 files):
   * Multi-document ACID transactions with automatic rollback on error.
   * Concurrent token rotation race conditions and token replay detection.
   * Native MongoDB 11000 duplicate key constraint enforcement.
   * Atomic duplicate complaint linking and audit trail persistence.
   * Atomic citizen upvotes and duplicate prevention.
   * SLA deadline calculation, breach detection, and automatic escalation events.
   * Notification persistence and partial unique index idempotency (`userId_1_idempotencyKey_1`).
   * Database-side MongoDB aggregations for analytics overview, categories, departments, SLA compliance, escalations, and resolution trends.
   * AI classification persistence, non-fatal fallbacks, and advisory similarity candidate discovery.

### Running Tests
```bash
# Run unit tests only (397 tests across 27 files)
npm test -- tests/unit/

# Run live MongoDB replica set integration tests (98 tests across 9 files)
npm test -- --fileParallelism=false mongo.test.ts

# Run typecheck and linting (0 errors)
npm run lint

# Run production build check (0 errors)
npm run build
```

---

## Seeded Development Accounts

In development environments, default accounts are provisioned for testing:

| Email | Role | Department | Description |
|:---|:---|:---|:---|
| `admin@civicfix.gov` | `ADMIN` | — | Platform administrator with global access to all complaints and departments. |
| `officer.roads@civicfix.gov` | `AUTHORITY` | `ROADS` | Department officer managing road infrastructure complaints and worker dispatching. |
| `worker.roads@civicfix.gov` | `WORKER` | `ROADS` | Field worker assigned to investigate and resolve road infrastructure issues. |
| `citizen@example.com` | `CITIZEN` | — | Sample citizen account for testing complaint intake and status tracking. |

*Note: In development, passwords are set via `SEED_DEFAULT_PASSWORD` or individual variables in `.env`. Actual credentials must never be committed to source control.*

---

## AI Service Integration

The backend connects to the Python FastAPI microservice (`apps/ai-service`) for complaint classification and advisory similarity:

* **Configuration**:
  * `AI_SERVICE_URL`: Configured via environment variable (`http://localhost:8000` for standalone development, `http://ai-service:8000` via Docker internal DNS; host-mapped port in Docker Compose is `http://localhost:8001`).
  * `AI_SERVICE_TIMEOUT_MS`: Request timeout (default: `3000ms`).
* **Endpoints**:
  * `GET /health`: Healthcheck endpoint reporting service status and model availability.
  * `POST /predict`: AI classification predicting suggested category, severity, keywords, and department code.
  * `POST /api/v1/similarity`: Batch similarity comparison evaluating text similarity between an anchor complaint and nearby candidate complaints.
* **Similarity Engine & Operational Status**:
  * The `POST /api/v1/similarity` endpoint is operational using engine `lexical-fallback-v1`.
  * Lexical similarity (token overlap / Jaccard indexing) is active.
  * `semanticScore` remains `null` because MiniLM ONNX model weights and tokenizer are not currently present in the repository. Full semantic embedding inference is not operational.
* **Fault Tolerance & Authoritative Rules**:
  * **Authoritative Citizen Data**: Citizen-submitted `category` and `severity` are authoritative and are never mutated by AI confidence scores.
  * **Advisory Suggestions**: AI predictions are stored separately in `suggestedCategory`, `suggestedSeverity`, and the `ai` subdocument.
  * **Advisory Similarity Persistence**: Batch similarity results are persisted in `candidateSimilarities` for review. Advisory similarity never automatically mutates authoritative duplicate state.
  * **Geospatial Duplicate Independence**: Authoritative duplicate detection remains strictly geospatial (100m radius, 7-day window, exact category, non-rejected status) and is decoupled from text similarity.
  * **Non-Blocking Resilience**: Failure, timeout, or invalid responses from the AI microservice are handled non-fatally; complaints transition to `SUBMITTED` with error metadata recorded in `ai.error`.

