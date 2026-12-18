# OhmSweetOhm

OhmSweetOhm (OSO) is a self-hosted web app for managing a home electronics workshop — parts, inventory, builds, and purchasing in one place.

## Start Here (Non-Technical User)

If you want to use OSO (not develop it), start with the user documentation:

- **[OSO User Guide](docs/user-guide/index.md)** — first stop for everyday usage

The user guide includes a simple local run section and a walkthrough of all current features.

## What OSO Can Do

- **Parts catalogue** — track electronic parts by manufacturer and catalog number, with custom categories, attributes, and units
- **Inventory** — manage stock across named storage locations, created one by one or generated as a whole grid of rows and bins; record receipts, issues, transfers, and adjustments; see which parts each location (and its sublocations) holds
- **Designs & BOMs** — create designs with revision history; each revision carries a bill of materials that resolves against live inventory
- **Builds** — run a design revision for a target quantity; allocate parts, reserve stock on start, consume per assembled unit, and automatically receive the output part on completion; plan against incoming (on-order or in-production) stock when on-hand stock is short
- **Purchasing** — collect parts to buy on shopping lists, convert them to formal per-supplier purchase orders, and receive deliveries to update inventory automatically
- **Supplier integrations** — look up parts and pricing directly from DigiKey and TME when adding items to a purchase order
- **Workspaces** — all data is workspace-scoped; create multiple isolated workshop contexts under one account

## Tech Direction

- Web app: Next.js App Router with TypeScript
- Styling: Tailwind CSS
- Database: PostgreSQL
- ORM: Prisma
- Local stack: Docker Compose
- Package manager: pnpm

These choices are documented in [docs/decisions/0001-initial-stack.md](docs/decisions/0001-initial-stack.md).

## Local Development

Install dependencies:

```bash
npm install -g corepack   # Node 25+ no longer bundles corepack
corepack enable
pnpm install
```

Start the local-use application and database:

```bash
docker compose up
```

This runs the built Next.js app with `next start` and applies committed migrations.
The repository already includes a default local `.env`, so no extra configuration is required for first run.

Then open `http://localhost:3000`, create your own account on sign-up (the first account is always allowed; further registration is closed unless `OSO_AUTH_ALLOW_SIGN_UP=1`), and sign in.

Start the development app with hot reload:

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up
```

Run the app without Docker:

```bash
pnpm dev
```

The default app URL is:

```text
http://localhost:3000
```

## Self-Hosting / Deployment

To run OSO on your own always-on server (for example a Raspberry Pi) using a prebuilt
image and your own PostgreSQL database, run the installer on the server:

```bash
curl -fsSL https://raw.githubusercontent.com/michalwy/ohm-sweet-ohm/main/scripts/install.sh | bash
```

The script downloads `docker-compose.prod.yml`, interviews you for configuration, writes a
local `.env`, and starts the app against your external database. There is no automatic
updater: after a release, update from the install directory with
`docker compose pull && docker compose run --rm migrate && docker compose up -d --remove-orphans`
(migrations are a step of their own; the app can also run as several copies). The app connects
to the database with a restricted role of its own, which that step creates, and the database keeps
each workspace's rows apart (row-level security). See the
[Deployment guide](docs/user-guide/deployment.md),
[ADR 0022](docs/decisions/0022-self-hosted-deployment.md),
[ADR 0046](docs/decisions/0046-several-copies-and-updates-without-a-stop.md) and
[ADR 0047](docs/decisions/0047-workspace-isolation-in-the-database.md) for details.

`docker-compose.yml` is for **local use** (builds the image and runs its own database).
`docker-compose.prod.yml` is for **real servers** (pulls a prebuilt image from GHCR and
uses an external database). Multi-arch images (amd64 + arm64) are published to GHCR by CI
for each tagged release (`v*`); `latest` tracks the newest release.

## License

OhmSweetOhm is free software, licensed under the
[GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). If you run a modified
version as a network service, the AGPL requires you to offer its source to that service's users.

## Feedback And Support

Found a bug or have an idea? Open an issue with one of the
[issue forms](https://github.com/michalwy/ohm-sweet-ohm/issues/new/choose). To report a security
vulnerability, do **not** open an issue: follow the [security policy](SECURITY.md) and report it
privately.

## Repository Guide

- [AGENTS.md](AGENTS.md): instructions for coding agents — rules, invariants, and a map of
  [docs/agents/](docs/agents/collaboration.md), which holds the reasoning per area
- [docs/user-guide/](docs/user-guide/index.md): end-user guide for current functionality
- [docs/product/brief.md](docs/product/brief.md): product direction and open questions
- [docs/architecture/overview.md](docs/architecture/overview.md): architecture skeleton
- [docs/development/local-setup.md](docs/development/local-setup.md): local setup notes
- [docs/decisions](docs/decisions): architecture decision records
