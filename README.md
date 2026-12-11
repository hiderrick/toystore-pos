# toystore-pos

Testing whether an open-source stack can replace Shopify/Square for a small toy store that sells both in person and online.

- **Backend + admin:** [Medusa v2](https://github.com/medusajs/medusa) (MIT): products, inventory, orders, taxes, payments
- **Point of sale:** [Agilo Medusa POS starter](https://github.com/Agilo/medusa-pos-starter) (MIT): React Native / Expo POS app

This is a local test setup, not something ready for a real store. The pull requests add it one step at a time.

## Running locally

Requires Node 22.23.4+ (see `backend/package.json` engines) and PostgreSQL. Redis is optional for local dev.

### 1. Backend (Medusa), at http://localhost:9000

```bash
createdb toystore_medusa
cd backend && npm install
cd apps/backend
cp .env.template .env   # then set DATABASE_URL=postgres://<user>@localhost:5432/toystore_medusa
npx medusa db:migrate   # also creates a region, stock location, sales channel and 4 products
npx medusa user -e admin@toystore.local -p supersecret
npx medusa develop
```

Optional: 50 more demo products. Run this in a second terminal **while the server is running**, because the server activates the search index the seed script needs on its first start:

```bash
cd backend/apps/backend
npx medusa exec ./src/scripts/seed-demo-products.ts
```

Admin dashboard: http://localhost:9000/app

### 2. POS app (Expo), at http://localhost:8081

From the repo root, in a new terminal (keep the backend running):

```bash
cd pos && npm ci
npx expo start --web --port 8081
```

Then open http://localhost:8081 and log in with:
- **Shop URL:** `http://localhost:9000`
- **Email / password:** the admin user created above

The setup wizard then asks for a region, sales channel and stock location (the seeded ones work).

> `.env.template` already allows the POS web origin `http://localhost:8081` in `ADMIN_CORS` and `AUTH_CORS`. If you made `.env` earlier, add it there too and restart the backend.

Imported unmodified from [Agilo/medusa-pos-starter@9a3b857](https://github.com/Agilo/medusa-pos-starter/tree/9a3b8571b0d2760a3ab1a897981b5e67d4addcea).
