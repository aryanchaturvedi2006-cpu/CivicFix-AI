# CivicFix AI Frontend

React 18 + Vite + Tailwind frontend for the CivicFix civic complaint platform.

## Run locally

```bash
npm install
npm run dev
```

The dev server runs at `http://localhost:3000` and proxies `/api` to `http://localhost:5000`.

## Production build

```bash
npm run build
npm run preview
```

## Docker

```bash
docker build -t civicfix-frontend .
docker run -p 3000:80 civicfix-frontend
```

The Docker image uses Nginx and proxies `/api` to the backend service.
