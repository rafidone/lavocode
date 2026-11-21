# lavocode

The monochrome terminal AI coding agent.

Run it without installing:

```bash
npx lavocode
```

Or install it globally:

```bash
npm install -g lavocode
lavocode --help
```

This package resolves the standalone binary for your platform through optional dependencies. When running from a local Lavocode checkout, the wrapper falls back to `dist/binaries/<platform>/lavocode` or to Bun and the TypeScript sources.

Only one command is provided: `lavocode`.

See https://github.com/rafidone/lavocode for documentation.
