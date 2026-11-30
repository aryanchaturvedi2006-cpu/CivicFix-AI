# CivicFix AI — Smart Civic Complaint Platform

A production-grade platform enabling citizens to report civic issues (roads, garbage, streetlights, water supply, drainage) with intelligent AI classification, authority management dashboards, field worker dispatching, resolution verification, and automated SLA tracking.

## Architecture Overview

* **Frontend**: React client application.
* **Backend**: Node.js (v20+ LTS) with Express.js, TypeScript, and MongoDB with Mongoose ODM.
* **AI Service**: Python FastAPI AI inference service for automated categorization and duplicate detection.
* **Database Infrastructure**: MongoDB 7 configured as a single-node replica set (`rs0`) for multi-document ACID transactions.

## Workspace Layout

```
CivicFix-AI/
├── apps/
│   ├── backend/        # Express.js + Mongoose + TypeScript Backend API
│   ├── frontend/       # React Client Application
│   └── ai-service/     # Python FastAPI AI Inference Service
├── infrastructure/     # Docker Compose configuration (MongoDB 7 replica set)
│   └── docker-compose.yml
├── docs/               # System architecture and API documentation
└── tests/              # End-to-end integration test suites
```

## Quick Start (Backend)

### 1. Start Database Services (MongoDB Replica Set)

CivicFix AI requires MongoDB with replica set support enabled for transactional integrity:

```bash
docker compose -f infrastructure/docker-compose.yml up -d
```

Verify that the `civicfix-mongodb` container is healthy and the `rs0` replica set is initialized:

```bash
docker exec civicfix-mongodb mongosh --port 27017 --quiet --eval "rs.status().ok"
```

### 2. Configure Environment

Navigate to the backend directory and configure the environment:

```bash
cd apps/backend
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

### 4. Seed Development Database

Seed default departments (ROADS, SANITATION, ELECTRICAL, WATER_DRAIN) and sample accounts:

```bash
npm run db:seed
```

### 5. Run Verification & Tests

```bash
# Typecheck
npm run lint

# Production build
npm run build

# Run all unit and integration tests (including live MongoDB tests)
npm test
```

### 6. Start Development Server

```bash
npm run dev
```

The API will be available at `http://localhost:5000/api/v1`.

## AI Microservice & Docker Infrastructure

```bash
# Start MongoDB replica set rs0 and AI classification service
docker compose -f infrastructure/docker-compose.yml up -d
```

Services:
- Backend API: `http://localhost:5000/api/v1`
- AI Microservice (FastAPI): `http://localhost:8000` (Healthcheck: `http://localhost:8000/health`)
- MongoDB (Replica Set `rs0`): `localhost:27017`

