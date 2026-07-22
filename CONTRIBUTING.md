# Contributing

## Requirements

- Node.js `>=22.13 <25`
- pnpm `11.9.0`
- Windows contributors should use an isolated WSL test distribution; never use
  a real `~/sub2api-deploy` deployment in tests.

Install and verify:

```powershell
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
```

## Diagnostic changes

The v4 support bundle is metadata-only. Add new fields only when they are
bounded, aggregate, and represented in the JSON Schema. Do not add free-form
messages, paths, account records, request/response bodies, credentials, or raw
logs. Update the schema, privacy tests, and `docs/AI_HANDOFF.md` together.

`snapshot.json` must remain the sole authoritative input. Markdown is a derived
view and must never be parsed back into diagnostic state.

## Build provenance

Development builds must keep commit, tag, release URL, and source URL null. A
release build may use `createReleaseBuildInfo` only with the exact commit that
was built. Never derive a release commit from an unclean working tree or a
mutable branch name.

## Pull requests

Keep changes focused, explain privacy impact, and include tests for malformed
input and secret/path exclusion. Do not commit generated user data, diagnostic
bundles, local settings, or release artifacts.
