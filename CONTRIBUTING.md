# Contributing to ONEX

Thank you for helping improve ONEX!

## Development Setup

1. Clone the repository and install dependencies:
   ```bash
   npm install
   npx playwright install chromium
   ```
2. Build and type-check:
   ```bash
   npm run build
   npx tsc -p tsconfig.json --noEmit
   ```
3. Verify your local environment:
   ```bash
   node dist/cli.cjs doctor
   ```
4. Run the test suite:
   ```bash
   npx vitest run
   ```

## Guidelines

- **Security first:** Never weaken fail-closed defaults in `src/security.ts` (SSRF blocks, path confinement, forbidden Chromium switches).
- **Keep runtime dependencies minimal:** Avoid adding heavy dependencies unless strictly necessary.
- **Add tests for new behavior:** Include unit or integration tests in `test/` for every fix or feature.
- **Verify cross-platform:** Use `node:path` / `fileURLToPath` so tests pass on Linux, macOS, and Windows.
