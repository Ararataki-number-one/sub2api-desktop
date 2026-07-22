# Sub2API Desktop support

## When a conversation fails

Open the client control center and run **Conversation failure self-check**. It
only reads local health, aggregate account counts, proxy reachability, and the
read-only operations metrics. It does not send a paid model request and does not
collect prompts or replies.

The result names the first layer that needs attention:

```text
Windows/WSL -> Docker/Compose -> containers -> Sub2API HTTP
            -> login/admin API -> account pool -> proxy/network -> upstream
```

For an error such as HTTP 503 at `/responses`, check whether the local health
endpoint is healthy. If it is healthy, the client will keep the runtime running
and classify the incident using aggregate upstream/account evidence instead of
blindly restarting WSL or Docker.

## Export a report

Choose **Export support bundle** on the error card. The client revalidates the
three allowlisted files, creates a ZIP in Downloads, and selects it in File
Explorer. Attach that ZIP directly to a new AI conversation; no manual
compression is needed. The repository URL is already in the report. Do not add
screenshots containing tokens, cookies, API keys, prompts, replies, or raw
container logs.

The report is self-contained and includes instructions for a new AI. It does not
depend on this conversation or on any previous support chat.

## Setup recovery

First-run setup is resumable. If Windows asks for administrator approval or a
restart, approve it and open the client again; the setup journal resumes at the
last verified step. A network interruption is recorded as a pause, not as a
partially applied configuration. Existing non-empty projects are never silently
overwritten.

Settings have two atomic generations, `settings.json` and `settings.json.bak`.
If neither validates, the client intentionally locks every managed mutation but
keeps self-check and support-bundle export available. Do not delete either file
or edit an absolute user-profile path from a report. In managed WSL, the client
only owns a Docker daemon proxy drop-in carrying the exact
`# SUB2API_DESKTOP_DOCKER_PROXY_V1` marker; a conflicting unmarked file is a
support incident and is never overwritten automatically.

## What support cannot repair automatically

The client cannot create a valid upstream account, bypass provider rate limits,
or guarantee an external proxy. Those conditions are shown as explicit evidence
and remain report-only. Changing the displayed proxy country must not recreate
containers.
