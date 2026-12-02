# CivicFix AI

CivicFix AI is a civic-issue reporting and case-management platform. It gives citizens a way to report local infrastructure and public-space problems, and gives municipal administrators and department authorities tools to review, prioritize, assign, and track those reports.

The repository is a multi-service application: a React web client, a TypeScript/Express API backed by MongoDB, and a Python/FastAPI service for complaint classification and similarity suggestions. Docker Compose can run the complete stack locally.

## Contents

- [What the platform does](#what-the-platform-does)
- [How a complaint moves through the system](#how-a-complaint-moves-through-the-system)
- [Architecture](#architecture)
- [Production deployments](#production-deployments)
- [Repository layout](#repository-layout)
- [Technology](#technology)
- [Run the complete stack with Docker](#run-the-complete-stack-with-docker)
- [Run services locally](#run-services-locally)
- [Configuration](#configuration)
- [API overview](#api-overview)
- [Tests and quality checks](#tests-and-quality-checks)
- [Security and deployment notes](#security-and-deployment-notes)
- [Known limitations](#known-limitations)

## What the platform does

### Citizen reporting

- Register and sign in with email/password; Google sign-in is available when configured.
- Submit a complaint with a title, description, category, severity, location, and optional photos.
- View and track complaints submitted by the signed-in citizen.
- See status, priority, and duplicate suggestions for a complaint, and upvote supported reports.
- Browse complaint locations on a map.

The supported complaint categories are `GARBAGE`, `ROAD_DAMAGE`, `STREETLIGHT`, `WATER_LEAKAGE`, `DRAINAGE`, and `OTHER`.

### Municipal review and operations

- Admins can view complaints across departments and filter or sort by fields such as status, category, priority, and date.
- Authorities can manage work scoped to their department, review possible duplicates, and assign reports to workers.
- Workers have API support for viewing assigned tasks and submitting status updates and resolution proof.
- Complaint transitions are checked against a state machine; access is controlled by role and, where applicable, department and ownership.
- SLA targets are associated with category and severity. A background scheduler evaluates overdue complaints and creates escalation records.
- Admin and authority analytics include lifecycle, category, department, SLA, resolution-trend, and heatmap data.
- Notifications are persisted per user, with endpoints for unread counts and read state.
- Mutations can be recorded in an audit log.

### AI-assisted processing

- The AI service suggests a category, severity, department, keywords, and confidence for a complaint.
- The backend calculates a separate priority assessment using complaint details, safety signals, urgency, reported impact, and (where applicable) upvotes.
- Duplicate suggestions combine text similarity, location, category, time window, and complaint status. Authorized staff make the final duplicate decision.
- AI output is advisory: citizen-submitted category and severity remain authoritative. AI or similarity-service failures are designed not to block complaint submission.

Priority score bands are `LOW` (0–34), `MEDIUM` (35–49), `HIGH` (50–79), and `CRITICAL` (80–100). The backend can raise a priority for detected public-safety hazards.

## How a complaint moves through the system

The complaint lifecycle uses these statuses:

`SUBMITTED` → `AI_PROCESSED` → `PENDING_REVIEW` → `ASSIGNED` → `IN_PROGRESS` → `RESOLVED` → `VERIFIED`

`REJECTED` is also available for reports that should not proceed. Actual transitions are enforced by the backend state machine; the sequence above is an overview, not a guarantee that every complaint visits every state.

1. A citizen submits a report and optional media.
2. The backend validates and stores the report, then requests advisory AI classification and duplicate candidates.
3. Admins or department authorities review the report, including suggested duplicates, and can assign work to a worker.
4. The assigned worker updates progress and provides a resolution photo before marking work resolved.
5. The report can be verified. SLA evaluation runs hourly in the backend process and records applicable escalations.

Default seeded SLA targets are 24 hours for `CRITICAL`, 48 hours for `HIGH`, 72 hours for `MEDIUM`, and 120 hours for `LOW`. The seeder defines these defaults for the supported categories.

## Architecture

```text
Browser
  └── React + Vite frontend
        └── Express REST API (/api/v1)
              ├── MongoDB 7 replica set (rs0)
              ├── FastAPI AI service
              └── Local or Cloudinary media storage
```

- **Frontend** — React 18, TypeScript, Vite, Tailwind CSS, React Router, Leaflet, and Recharts.
- **Backend** — Node.js 20+, Express, TypeScript, Mongoose, and Zod validation.
- **AI service** — Python 3.12+, FastAPI, scikit-learn, and image-processing dependencies.
- **Database** — MongoDB 7 configured as a single-node replica set. The replica set is needed for transaction-based backend operations.
- **Infrastructure** — Docker Compose definitions for MongoDB, the AI service, backend, and frontend.

The backend exposes a versioned API under `/api/v1`; its liveness endpoint is also available at `/health`.

## Production deployments

| Service | URL |
| --- | --- |
| Frontend (Vercel main-branch domain) | <https://civic-fix-ai-git-main-aryanchaturvedi2006-cpus-projects.vercel.app> |
| Frontend (Vercel deployment domain) | <https://civic-fix-4egpkwxx6-aryanchaturvedi2006-cpus-projects.vercel.app> |
| Backend API base | <https://civicfix-ai-myoa.onrender.com/api/v1> |
| Backend health | <https://civicfix-ai-myoa.onrender.com/health> |
| AI service | <https://civicfix-ai-service-bjq1.onrender.com> |
| AI service health | <https://civicfix-ai-service-bjq1.onrender.com/health> |

## Repository layout

```text
CivicFix-AI/
├── apps/
│   ├── backend/
│   │   ├── src/
│   │   │   ├── config/          # Environment and database configuration
│   │   │   ├── controllers/     # HTTP handlers
│   │   │   ├── middlewares/     # Authentication, validation, uploads, rate limits
│   │   │   ├── models/          # Mongoose schemas and indexes
│   │   │   ├── routes/          # Versioned API route modules
│   │   │   ├── scripts/         # Database seeding and admin provisioning
│   │   │   ├── services/        # Business logic, AI client, SLA, notifications
│   │   │   └── validators/      # Zod request schemas
│   │   └── tests/               # Unit and integration tests
│   ├── frontend/
│   │   └── src/
│   │       ├── components/      # Shared UI and map components
│   │       ├── context/         # Authentication and language state
│   │       └── pages/           # Citizen, authority, and complaint views
│   └── ai-service/
│       ├── app/                 # FastAPI app, classifier, similarity logic
│       └── tests/
├── infrastructure/
│   └── docker-compose.yml
└── M*_*.md                      # Milestone implementation and audit reports
```

## Technology

| Area | Technologies |
| --- | --- |
| Web client | React 18, TypeScript, Vite, Tailwind CSS |
| Maps and charts | Leaflet / React-Leaflet, Recharts |
| API | Node.js 20+, Express, TypeScript |
| Data and validation | MongoDB 7, Mongoose, Zod |
| Authentication | JWT access and refresh tokens, bcrypt; optional Google sign-in |
| AI service | Python 3.12, FastAPI, scikit-learn, NumPy, Pillow |
| Tests | Vitest, Supertest, pytest |
| Local orchestration | Docker Compose |

## Run the complete stack with Docker

### Prerequisites

- Docker Engine or Docker Desktop with the Compose plugin.
- Git, if cloning the repository.

From the repository root, start the services:

```bash
docker compose -f infrastructure/docker-compose.yml up --build -d
```

The Compose file starts MongoDB with replica set `rs0`, the AI service, the backend, and the frontend. The MongoDB health check initializes the single-node replica set.

| Service | Host address |
| --- | --- |
| Web frontend | <http://localhost:3001> |
| Backend health | <http://localhost:5000/health> |
| Backend API | <http://localhost:5000/api/v1> |
| AI service | <http://localhost:8001> |
| AI service health | <http://localhost:8001/health> |
| MongoDB | `mongodb://localhost:27017` |

Useful Compose commands:

```bash
docker compose -f infrastructure/docker-compose.yml logs -f
docker compose -f infrastructure/docker-compose.yml ps
docker compose -f infrastructure/docker-compose.yml down
```

`down` stops and removes the containers but preserves the named `mongodata` volume. Do not remove that volume if you need to keep its database contents.

### Create development accounts

The Compose stack does not automatically seed users. To seed the canonical departments and development accounts, install backend dependencies, configure the backend environment as described below, then run from `apps/backend`:

```bash
npm install
npm run db:seed
```

Set `SEED_DEFAULT_PASSWORD` or the individual `SEED_*_PASSWORD` variables before seeding. The development seeder fails if no password is configured. Do not use sample or development passwords in a deployed environment.

## Run services locally

Local development lets you run each service independently. Start MongoDB first; the backend expects a replica-set-enabled MongoDB instance.

### 1. Start MongoDB

From the repository root:

```bash
docker compose -f infrastructure/docker-compose.yml up -d mongodb
```

### 2. Configure and run the backend

Create `apps/backend/.env` using the variables in [Configuration](#configuration), then from `apps/backend`:

```bash
npm install
npm run dev
```

The backend defaults to port `5000`. The Vite development proxy is currently configured to use port `5001`, so for the frontend to reach the local backend without changing Vite configuration, start the API with `PORT=5001` (or update the proxy target in `apps/frontend/vite.config.ts` to match your chosen backend port). The backend's `CORS_ORIGIN` should match the frontend origin, normally `http://localhost:3000`.

### 3. Run the AI service (optional)

From `apps/ai-service`:

```bash
python -m venv .venv
```

Activate the virtual environment for your shell, then install and run:

```bash
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --reload --port 8000
```

The backend can use `AI_SERVICE_URL=http://localhost:8000`. If the AI service is not running, backend complaint intake is designed to continue without AI results.

### 4. Run the frontend

From `apps/frontend`:

```bash
npm install
npm run dev
```

Open <http://localhost:3000>. Set `VITE_API_URL` only if you want to bypass the default `/api/v1` base path and proxy configuration.

### Production builds

Each JavaScript application has its own package scripts:

```bash
# Backend, from apps/backend
npm run build
npm start

# Frontend, from apps/frontend
npm run build
npm run preview
```

The AI service is run with Uvicorn; Docker builds and runs it using `apps/ai-service/Dockerfile`.

## Configuration

The backend loads `apps/backend/.env` with dotenv. There is no checked-in `.env.example`; create the file locally and do not commit secrets. These are the key variables for local development:

```dotenv
NODE_ENV=development
PORT=5000
CORS_ORIGIN=http://localhost:3000
MONGODB_URI=mongodb://localhost:27017/civicfix_db?replicaSet=rs0&directConnection=true

# Generate unique, private values of at least 32 characters.
JWT_ACCESS_SECRET=<your-private-access-secret>
JWT_REFRESH_SECRET=<your-private-refresh-secret>

AI_SERVICE_URL=http://localhost:8000
AI_SERVICE_TIMEOUT_MS=3000

# Optional media storage settings
STORAGE_PROVIDER=local
UPLOAD_DIR=./uploads

# Required before running the development database seeder
SEED_DEFAULT_PASSWORD=<your-local-development-password>
```

The backend validates the JWT secrets at startup and requires each to be at least 32 characters. For Docker Compose, backend port `5000`, MongoDB URI, and AI URL are configured in the Compose file. Compose accepts `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, and `CORS_ORIGIN` from the host environment; set strong, unique secrets rather than relying on its development fallback values.

Additional backend settings include token expiry, bcrypt rounds, request rate limits, duplicate detection thresholds (`DUPLICATE_RADIUS_METERS`, `DUPLICATE_SIMILARITY_THRESHOLD`, `DUPLICATE_TIME_WINDOW_DAYS`, `DUPLICATE_MAX_CANDIDATES`), and optional Cloudinary credentials. See `apps/backend/src/config/env.ts` for the full validated configuration.

### Seeder accounts

The development seeder creates these accounts if configured:

| Email | Role | Department |
| --- | --- | --- |
| `admin@civicfix.gov` | `ADMIN` | — |
| `officer.roads@civicfix.gov` | `AUTHORITY` | `ROADS` |
| `worker.roads@civicfix.gov` | `WORKER` | `ROADS` |
| `citizen@example.com` | `CITIZEN` | — |

Set a distinct password through `SEED_ADMIN_PASSWORD`, `SEED_AUTHORITY_PASSWORD`, `SEED_WORKER_PASSWORD`, or `SEED_CITIZEN_PASSWORD`. In non-production, `SEED_DEFAULT_PASSWORD` can provide a fallback. Production seeding is blocked unless explicitly enabled and requires individually configured strong passwords; the sample citizen is excluded.

## API overview

All backend routes below are prefixed with `/api/v1`. Requests generally use JSON unless uploading media, and responses use the backend's standard success/error envelope.

| Area | Common routes | Purpose |
| --- | --- | --- |
| Health and AI | `GET /health`, `GET /ai/health`, `POST /ai/predict` | API status and AI-service checks |
| Authentication | `/auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/me`, `/auth/google` | Registration, sign-in, token rotation, and current-user details |
| Complaints | `POST /complaints`, `GET /complaints/:id`, `GET /complaints/citizen/me`, `GET /complaints/tracking/:trackingNumber` | Submission and complaint retrieval |
| Complaint operations | `/complaints/:id/status`, `/complaints/:id/assign`, `/complaints/:id/proof`, `/complaints/:id/upvote` | Workflow changes, worker assignments, resolution evidence, and citizen support |
| Duplicate review | `/complaints/check-duplicates`, `/complaints/duplicates/pending`, `/complaints/:id/duplicates`, `/complaints/:id/duplicate` | Candidate suggestions and authorized duplicate review |
| Departments | `/departments` and `/departments/:id/...` | Department information, SLA policies, and worker discovery |
| Workers | `/worker/tasks` | Work assigned to the authenticated worker |
| Notifications | `/notifications`, `/notifications/unread-count`, `/notifications/:id/read`, `/notifications/read-all` | List and manage a user's notifications |
| Analytics | `/analytics/overview`, `/analytics/categories`, `/analytics/departments`, `/analytics/sla`, `/analytics/resolution-trends`, `/analytics/heatmap` | Admin and authority reporting |
| Feedback | `/feedback` | Complaint feedback and administrative feedback review |

The backend route modules and validators define the exact methods, authorization rules, request fields, and query parameters for each endpoint.

## Tests and quality checks

### Backend

From `apps/backend`:

```bash
npm test
npm run lint
npm run build
```

`npm run lint` currently runs the TypeScript compiler in no-emit mode. Some integration tests use MongoDB; start the replica set before running database-dependent tests.

### AI service

From `apps/ai-service` with its dependencies installed:

```bash
python -m pytest
```

### Frontend

From `apps/frontend`:

```bash
npm run build
npm run lint
```

The frontend package provides build and TypeScript-check scripts; it does not currently define a frontend test script.

## Security and deployment notes

- Use strong, unique JWT secrets and keep `.env` files and provider credentials out of source control.
- The API applies role-based access checks, request validation, rate limiting, Helmet security headers, CORS restrictions, and upload validation.
- Refresh tokens are stored hashed and rotated. Passwords are hashed with bcrypt.
- Configure production database access, CORS origins, media storage, secrets, and monitoring for your own deployment; the Compose file is intended for local development, not as a production security baseline.
- Production seeding is guarded. Review `apps/backend/README.md` and the seeder implementation before using it operationally.

## Known limitations

- The AI classifier is an in-process TF-IDF/logistic-regression model trained from bundled example phrases in code; it is not a remotely hosted or continuously trained model. Image severity is based on simple image statistics, not a learned computer-vision model.
- Similarity currently includes a lexical engine. Semantic embeddings are not included, so semantic similarity scores may be unavailable.
- Text similarity is advisory. Authoritative duplicate detection and state changes remain backend-controlled and require the appropriate review/conditions.
- The worker UI components exist in the frontend source, but worker pages are not currently connected to routes in `apps/frontend/src/App.tsx`. Worker operations are available through the backend API.
- The hourly SLA scheduler runs inside each backend process. If deploying multiple backend replicas, account for each process running the scheduler; database operations are idempotent, but the scheduler does not provide distributed exactly-once execution.
