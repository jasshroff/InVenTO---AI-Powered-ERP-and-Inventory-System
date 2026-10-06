# CI/CD, security checks and branch rules

## Pipelines (`.github/workflows/`)

| Workflow | Runs on | What it does |
|---|---|---|
| **CI** (`ci.yml`) | every push to **every branch**, every pull request | **Backend**: install backend + cloud, protocol files identical, typecheck, build, all tests against a MongoDB 7 service (unit, add-ons, end-to-end with InvyoX Cloud). **Cloud**: typecheck, build, console modules parse (no inline script), tests. **Frontend**: typecheck + production build, tests; ESLint reported but not blocking (existing debt). **AI service**: install requirements, compile all modules. **Docker build** of all four images (after the jobs above). |
| **Security** (`security.yml`) | every push to every branch, every pull request, **weekly** (Mon 08:00 IST) | **Secret scan**: gitleaks (checksum-verified) over the full git history and the checked-out files. **Dependency audit**: `npm audit --omit=dev --audit-level=high` for backend, cloud, frontend + `pip-audit` for the AI service. **Code scan (Semgrep)**: `p/ci` rules, high-severity findings fail. |
| **CD** (`cd.yml`) | after **CI succeeds on a push to `main`** (or run manually) | Builds and pushes `ghcr.io/<owner>/invento-{backend,frontend,ai-service,cloud}` tagged with the commit SHA and `latest`. |
| **Dependabot** (`dependabot.yml`) | weekly | Update PRs for npm (backend, cloud, frontend), pip, Docker base images and GitHub Actions — each goes through CI + Security. |

All workflows use `permissions: contents: read` by default; only CD gets `packages: write`.

### Running the checks locally

```bash
cd backend && npm run lint && npm test
```

```bash
cd cloud && npm run lint && npm test
```

```bash
cd frontend && npm run build
```

Tests start a throwaway `mongod` if one is installed; CI instead sets `TEST_MONGO_URI` to a MongoDB
service container (each run uses its own databases and drops them afterwards).

### Deploying a published build

Stores: after publishing, CD calls the **Release** workflow (`release.yml`), which builds the
installer packages for that exact commit and attaches them to a GitHub Release `v<date>-<sha7>`.
Run *Release* by hand to add offline packages or re-release an older build. Install from a release
on the store PC; see [installer/README.md](../installer/README.md). `installer/docker-compose.yml` uses
`image: ghcr.io/<owner>/invento-<service>:${INVENTO_VERSION}` instead of `build:`, so an update is
a new package (it backs up first) and a rollback is the previous package. Store images are built for
`linux/amd64` and `linux/arm64` (Apple-silicon Macs); the InvyoX Cloud image only for `linux/amd64`.

## Branch rules (GitHub repository rulesets)

| Ruleset | Applies to | Rules |
|---|---|---|
| **main protection** | `main` | Changes only through a pull request (conversations resolved, stale approvals dismissed); required status checks **Backend, Cloud, Frontend, AI service, Secret scan, Dependency audit, Code scan (Semgrep)**, branch up to date; no force-push; no deletion. Repository admins can bypass in an emergency. |
| **all branches** | every branch | No force-push (history rewrites). CI and Security run on every push to every branch, so every branch is checked. Repository admins can bypass. |

The rules are kept in the repo as `.github/rulesets/*.json`. Apply (or re-apply after editing) with:

```bash
./scripts/apply-branch-rules.sh
```

> **Plan requirement:** GitHub only enforces rulesets (and classic branch protection) on a **private**
> repository owned by a personal account with **GitHub Pro** (or on Team/Enterprise). On the free plan
> the API answers *"Upgrade to GitHub Pro or make this repository public"* — the CI and Security
> checks still run on every branch, but nothing *blocks* a direct push or merge until the rules are
> applied. After upgrading, run the script once.

## Known debt

- **Frontend ESLint**: ~290 existing findings (mostly `no-explicit-any`). Lint runs in CI as a report;
  make it blocking (remove `continue-on-error`) once the count reaches zero.
- **Node version**: CI runs Node 22 (as local development does); the Docker images run Node 20.
  The Docker build job compiles every image, so a Node 20 build break still fails CI.
- **History**: an older commit on `main` tracked a `.env` with a `JWT_SECRET`; it is no longer tracked.
  Treat that value as exposed and set a new `JWT_SECRET` in every deployment.
