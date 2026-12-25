# Local Setup

## Requirements

- Node.js 20 or newer
- pnpm 9 or newer
- Docker and Docker Compose

If pnpm is not available yet, enable it through Corepack. Node 25 and later no longer bundle
Corepack, so install it first there:

```bash
npm install -g corepack   # Node 25+ only
corepack enable
```

## Environment

The repository includes a default `.env` file for local use.

If you need custom values, copy from `.env.example` and adjust:

```bash
cp .env.example .env
```

## Local-use Docker Compose

Start the local-use app and database:

```bash
docker compose up
```

The app container uses the `runner` Docker image target, applies committed database migrations, and starts the built Next.js app with `next start`.
Database credentials come from `.env` if provided, otherwise compose defaults are used.

The app should be available at `http://localhost:3000`.
Create your own account on the sign-up screen, then sign in. Registration is closed once an account exists, unless `OSO_AUTH_ALLOW_SIGN_UP=1` is set in `.env`.

## Docker Compose Development

Start the development app and database with hot reload:

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up
```

The development override mounts the repository into the app container, installs dependencies in a named volume, generates the Prisma client, runs the migration step (committed database migrations, the job queue's tables, the app's restricted database role), seeds the local owner account and its development workspace (`/w/default`, created by the seed because a new database has no workspace), and starts the Next.js development server with webpack.
Use webpack mode for containerized development because the default Turbopack dev server can hang while compiling inside the bind-mounted container workspace.

## Native Development

Install dependencies:

```bash
corepack enable
pnpm install
```

Start only the database:

```bash
docker compose up db
```

Apply migrations, create the app's database role and generate the Prisma client:

```bash
pnpm prisma:migrate
pnpm migrate
pnpm prisma:generate
pnpm db:seed:dev
```

`pnpm migrate` is the migration step an installation runs: it applies committed migrations (none
left after the line above), installs the job queue's tables and creates the restricted database
role the app connects with (`ohm_sweet_ohm_app` for the default database; ADR 0047). It also encrypts
stored supplier credentials if `OSO_SUPPLIER_CREDENTIALS_SECRET` is set (ADR 0052). Run it again
after adding a migration; `pnpm dev` cannot connect until it has run once.

Start the app:

```bash
pnpm dev
```
