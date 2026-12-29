# Contributing to JC ROYAL

Thanks for your interest. Bug reports, ideas and pull requests are welcome, in English or Korean
(한국어로 남겨도 됩니다).

## Reporting bugs and requesting features

- Use [GitHub Issues](https://github.com/fdrn9999/jc-royal/issues). Search first to avoid duplicates.
- For a bug, include what you did, what you expected, what happened, and the browser/device if it is a UI issue.
- **Security problems go through [SECURITY.md](SECURITY.md), not public issues.**

## Contribution process

Changes are made through pull requests:

1. Fork the repository and create a branch from `main` (for example `fix/short-description` or
   `feat/short-description`).
2. Set up the project as described in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) (Node.js 22+, pnpm 10).
3. Make your change, with tests (see the test policy below).
4. Run the checks locally:

   ```bash
   pnpm typecheck
   pnpm test
   pnpm test:integration
   pnpm test:e2e          # for UI or end-to-end behaviour changes
   ```

5. Open a pull request against `main` that explains what changed and why. CI (typecheck, unit, integration and
   E2E tests, the web and admin build with `pnpm check:bundle`, a dry run of the production Worker bundles, and
   CodeQL) must pass.

Every push to `main` deploys to production, so only the maintainer merges pull requests, after review and a green CI.

## Requirements for acceptable contributions

- **TypeScript in strict mode.** `pnpm typecheck` must pass with no errors. Do not weaken the compiler options in
  `packages/config/tsconfig.base.json`.
- **Follow the existing structure and style** of the code you touch (module layout in the README, naming, comments).
  Keep game rules in the poker engine adapter; the server stays authoritative and sends each player only what that
  player may see.
- **Chip integrity.** Any change that moves chips must go through the ledger and keep the chip conservation checks.
- **No secrets in the repository.** Use `.dev.vars` locally (see the `.dev.vars.example` files) and Worker secrets in
  production.
- **Static analysis.** New CodeQL alerts of medium or higher severity must be fixed or explained before merging.
- **Commit messages** use a type prefix (`feat:`, `fix:`, `test:`, `docs:`, `refactor:`) and a summary of the change.
- **Third-party code or media** must have a compatible license and be recorded in
  [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Test policy

Tests are part of every change:

- **New functionality must come with automated tests** that exercise it — Vitest unit tests (`*.test.ts`, beside
  the code or in the app's or package's `test/` folder), integration tests in `tests/integration` (real workerd, D1
  and Durable Objects), or Playwright E2E tests in `tests/e2e` for user-facing flows.
- **Bug fixes should add a test** that fails without the fix.
- Pull requests that add major functionality without tests are not merged.

## License

By contributing, you agree that your contributions are licensed under the project's [MIT License](LICENSE).
