# CivicFix AI — Backend Service

Production-grade backend service for the CivicFix AI Smart Civic Complaint Platform.

## Architecture Highlights

* **Runtime & Framework**: Node.js (v20+ LTS) with Express.js and TypeScript
* **Database & ORM**: PostgreSQL with Prisma ORM
* **Authentication**: JWT with SHA-256 hashed refresh token storage, session rotation, and replay/reuse detection
* **Validation**: Strict schema validation via Zod on request body, query, and params
* **Security**: Helmet HTTP headers, CORS whitelisting, rate limiting (auth + global), bcrypt password hashing
* **Error Handling**: Centralized exception middleware mapping domain errors to standard RFC-aligned envelopes
* **Auditing**: Automatic mutation audit logging with credential redaction
* **State Machine**: Centralized complaint lifecycle transition enforcement decoupled from SLA escalation

## Directory Structure

```
apps/backend/
├── prisma/
│   ├── schema.prisma                  # PostgreSQL models, enums, relations & indexes
│   └── seed.ts                        # Development database seeder
├── src/
│   ├── config/                        # Typed environment and Prisma client
│   ├── constants/                     # Roles, complaint statuses, categories, severities
│   ├── controllers/                   # HTTP boundary controllers
│   ├── middlewares/                   # Auth, RBAC, Validation, Rate limit, Error handling
│   ├── routes/                        # Express API route modules
│   ├── services/                      # Business logic, token rotation, state machine, audit
│   ├── types/                         # Express request augmentations & DTOs
│   ├── utils/                         # Standard response builder, errors, logger
│   ├── validators/                    # Zod validation schemas
│   ├── app.ts                         # Express application factory
│   └── server.ts                      # Server lifecycle and graceful shutdown
├── tests/                             # Comprehensive unit & integration tests
│   ├── unit/                          # Unit tests (TokenService, StateMachine, Validators, Errors, RBAC)
│   └── integration/                   # Integration tests (Health, Auth lifecycle & reuse detection)
├── tsconfig.json
└── package.json
```

## Setup Instructions

### 1. Prerequisites
* Node.js v20+ LTS
* npm v10+
* MongoDB v7+ with single-node replica set (local instance, Docker, or MongoDB Atlas)
* PostgreSQL v15+ (transitional during MERN migration)

### 2. Configure Environment
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```
Ensure `MONGODB_URI` and transitional `DATABASE_URL` are configured:
```env
MONGODB_URI=mongodb://localhost:27017/civicfix_db?replicaSet=rs0&directConnection=true
DATABASE_URL=postgresql://civicfix:civicfix_secret@localhost:5432/civicfix_db?schema=public
```

### 3. Install Dependencies
```bash
npm install
```

### 4. Database Setup & Migrations
Ensure database services are running (from project root run `docker compose -f infrastructure/docker-compose.yml up -d` to start both MongoDB with replica set `rs0` and PostgreSQL), then run:
```bash
# Generate Prisma Client
npm run prisma:generate

# Apply migrations
npm run prisma:migrate

# Seed development users and departments
npm run prisma:seed
```

### 5. Running the Application
```bash
# Development mode with hot-reload
npm run dev

# Production build & start
npm run build
npm start
```

### 6. Running Tests

#### Automated Test Suites
The backend test suite is divided into isolated mocked tests and live MongoDB replica set integration tests:

* **Mocked Unit & Integration Tests**: Fast, deterministic tests that mock database operations or execute in-memory.
  * `tests/unit/upload.middleware.test.ts`: 14 tests (file count, size, MIME type, magic bytes, static serving).
  * `tests/unit/complaint.service.test.ts`: 28 tests (complaint creation, rollback, tracking number collision retries, citizen FK handling).
  * `tests/unit/auth.service.test.ts`: 13 tests (registration, login, profile, middleware).
  * `tests/unit/token.service.test.ts`: 8 tests (hashing, JWT, expiration, production transaction safety).
  * `tests/integration/auth.test.ts`: 15 tests (HTTP API authentication lifecycle with mocked models).
  * `tests/integration/complaint.test.ts`: 23 tests (multipart complaint intake API).

* **Real MongoDB Integration Tests** (`tests/integration/auth.mongo.test.ts`):
  * 11 tests running against live MongoDB replica set `rs0` on an isolated test database (`civicfix_test_integration`).
  * Validates atomic multi-document transactions, simultaneous write-conflict concurrency safety, token reuse detection, native MongoDB 11000 duplicate constraints, password `select: false` behavior, and audit log redaction.

#### Running Tests Locally
```bash
# Ensure MongoDB replica set is running
docker compose -f ../../infrastructure/docker-compose.yml up -d

# Run all test suites
npm test

# Run only the real MongoDB integration suite
npm test -- tests/integration/auth.mongo.test.ts

# Run tests with coverage
npm run test:coverage
```

#### Running Tests in CI
In continuous integration pipelines, ensure a single-node replica set is initialized before running tests:
```bash
# Example GitHub Actions step
docker compose -f infrastructure/docker-compose.yml up -d
npm test --prefix apps/backend
```

## Seeded Development Accounts
The seed script provisions default accounts (password: `CivicFix@2026`):
* Admin: `admin@civicfix.gov`
* Authority Officer: `officer.roads@civicfix.gov`
* Field Worker: `worker.roads@civicfix.gov`
* Citizen: `citizen@example.com`
