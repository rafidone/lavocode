# Contributing to Lavocode

Thanks for helping build Lavocode.

## Development

```bash
bun install
bun run dev
```

Run all checks:

```bash
bun run check
```

Run focused checks:

```bash
cd packages/core
bun run typecheck
bun test
```

## Guardrails

- The CLI command is always `lavocode`. Do not add aliases.
- Keep packages small and respect the dependency direction documented in `AGENTS.md`.
- Add tests with behavior changes.
- Use conventional commit titles: `feat(scope): summary`, `fix(scope): summary`, `docs(scope): summary`, `chore(scope): summary`, `refactor(scope): summary`, `test(scope): summary`.
- UI changes should include terminal screenshots or renderer snapshots.

## Pull requests

Base branches on `dev`. Keep PRs focused, explain the problem, and describe how a reviewer can verify the change.
