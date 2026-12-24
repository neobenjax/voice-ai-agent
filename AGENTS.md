# Agent Guidelines (`AGENTS.md`)

## 1. Start Every Session With Repo Truth
Before planning or editing code, read:
1. [`CONTEXT.md`](CONTEXT.md) — Hardware/OS constraints (Amazfit Balance `@zos/media`, Android Termux ARM64) and hard-won lessons.
2. [`SPEC.md`](SPEC.md) — Current technical specification, tools, endpoints, and security/budget invariants.
3. [`HANDOFF.md`](HANDOFF.md) — Snapshot of the current live state and immediate next milestone.

Do **not** re-implement capabilities already documented in `SPEC.md` or `HANDOFF.md`.

## 2. Mandatory Documentation Sync on Every Feature / MVP
Whenever a feature or MVP is completed (before opening or merging a PR), update all three living documents:

- **`CONTEXT.md`**: Update the architecture diagram, dev/test commands, and any new platform/runtime lessons learned.
- **`SPEC.md`**: Keep as the accurate current-state specification of watch UX, backend tools, APIs, caching, and security controls.
- **`HANDOFF.md` (Strict Rule — Non-Incremental)**:
  - **NEVER treat `HANDOFF.md` as an append-only log or incremental history.**
  - Always **overwrite** it as a concise snapshot of the **current state only** (current `main` status, what is already built and verified, setup/re-auth notes, and the immediate next milestone).
  - Historical release details belong in `CHANGELOG.md` and Git history, not `HANDOFF.md`. This prevents new conversations from hallucinating outdated state or re-inventing features that already exist.

## 3. Engineering & Workflow Guardrails
- **Android Termux Compatibility:** Keep `backend/` free of required native C++/Rust addons (rely on Node.js 22 built-in `node:sqlite`, system `ffmpeg`, and pure JS/TS packages). Never add `@google/adk-devtools` or native DB drivers to production dependencies.
- **Verification:** Run `cd backend && npm run build && npm test` before committing. For major features/MVPs, run deterministic evals (`evals.test.ts`) and an independent review/eval pass.
- **Git Workflow:** Always work on a feature/docs branch off `main`, use Conventional Commits (`feat(...)`, `fix(...)`, `docs(...)`), push to `origin`, and open a Pull Request against `main`.
