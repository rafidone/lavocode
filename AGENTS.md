# Lavocode contributor instructions

- The only official command is `lavocode`. Never add command aliases such as `lc` or `lavo`.
- Keep the dependency direction: `schema` → `core` / `tools` / `providers` / `theme` → `protocol` → `server` → `client` → `cli` / `tui`.
- `client` must not import `core`, `tools`, `providers`, or `server`.
- `tui` must not call tools directly. It uses the typed client and event stream.
- `core` must not import HTTP, server, or TUI modules.
- Generated files under `packages/client/src/generated` are never edited by hand.
- Validate unknown values at the boundary with the schemas in `@lavocode/schema`.
- Use TypeScript with `Bun.file`, `Bun.spawn`, and other Bun APIs where appropriate.
- Prefer `const`, early returns, and functional array helpers.
- Avoid `any`, alias imports, and star imports.
- Use semantic theme tokens only. Never hardcode colors in TUI components.
- Tests run from package directories or through `bun run check` at the root.
- Do not copy source files from other projects.
