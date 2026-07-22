# Security and privacy

Sub2API Desktop support bundles use a structural allowlist and
`privacyLevel=metadata-only`. The authoritative snapshot contains only bounded
status codes, booleans, timestamps, digests, versions, and aggregate counts.

The bundle deliberately excludes:

- chat history, prompts, and model responses;
- API keys, OAuth tokens, cookies, passwords, connection strings, and sessions;
- account IDs, email addresses, provider/account records, and user IDs;
- original request IDs (an optional request ID is stored only as SHA-256);
- request/error bodies and raw container logs;
- Windows, WSL, or home-directory user paths.

Do not paste secrets into GitHub issues. Redact screenshots before attaching them.
Use the private security channel of the repository for a suspected vulnerability,
including a minimal reproduction and the affected version, but never include a
credential or production account export.

The client does not accept shell commands from a report or from an AI. Repair
actions are fixed application identifiers and require the application's normal
confirmation flow. Database restoration is explicit and protected by snapshot
validation; it is never triggered by a report alone.

Unsigned development packages may produce a Windows SmartScreen warning. Verify
the official release URL and SHA-256 before running a package.
