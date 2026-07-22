# Third-Party Notices

Sub2API Desktop is an independent community client. It is not affiliated with, endorsed by, or maintained by the Sub2API upstream project or the maintainers of the external software listed below.

This notice is informational and does not replace the license text distributed with each component. Exact dependency versions are recorded in `package.json` and `pnpm-lock.yaml`.

## Components included in the desktop package

### Electron

- Project: <https://github.com/electron/electron>
- License: MIT, <https://github.com/electron/electron/blob/main/LICENSE>

Electron includes Chromium, Node.js, and other third-party software. Packaged builds retain Electron's `LICENSE.electron.txt` and Chromium's `LICENSES.chromium.html` alongside the executable.

- Chromium: <https://www.chromium.org/>, license <https://chromium.googlesource.com/chromium/src/+/main/LICENSE>
- Node.js: <https://github.com/nodejs/node>, license <https://github.com/nodejs/node/blob/main/LICENSE>

### Lucide

- Project: <https://github.com/lucide-icons/lucide>
- License: ISC, <https://github.com/lucide-icons/lucide/blob/main/LICENSE>

Lucide icons are compiled into the desktop renderer.

## External software not included in the package

The following projects are installed, configured, and updated separately by the user. Sub2API Desktop does not redistribute their binaries, installers, container images, source code, accounts, or subscriptions.

### Sub2API

- Official upstream: <https://github.com/Wei-Shaw/sub2api>
- Upstream license: GNU Lesser General Public License v3.0 (LGPL-3.0), <https://github.com/Wei-Shaw/sub2api/blob/main/LICENSE>
- GNU license text: <https://www.gnu.org/licenses/lgpl-3.0.html>

The desktop package does not contain Sub2API binaries, images, or source code. On explicit user confirmation it can download SHA-256-verified deployment templates from the official tagged repository, generate a local `.env`, manage the resulting Compose deployment, and display that deployment's original local web UI.

### Microsoft Windows Subsystem for Linux

- Project: <https://github.com/microsoft/WSL>
- Installation documentation: <https://learn.microsoft.com/windows/wsl/install>

### Docker

- Docker Engine documentation: <https://docs.docker.com/engine/>
- Moby upstream: <https://github.com/moby/moby>

Neither Docker Engine nor Docker Desktop is included.

### Clash Verge / Clash Verge Rev

- Clash Verge Rev upstream: <https://github.com/clash-verge-rev/clash-verge-rev>

No Clash executable, core, profile, proxy service, or subscription is included.

### CC Switch

- Upstream: <https://github.com/farion1231/cc-switch>

CC Switch is optional. The client only permits the original Sub2API page to open an already registered `ccswitch:` protocol handler.

### socat

- Project site: <http://www.dest-unreach.org/socat/>

The management script requires an existing `socat` installation in WSL; it does not ship a `socat` binary.

## Build-time tooling

TypeScript, Vite, electron-builder, `@electron/asar`, Playwright Core, concurrently, cross-env, wait-on, and type declarations are development dependencies. They are not presented as client features. `@electron/asar` is used by the release verifier to audit the packaged archive allowlist; it is not an additional end-user runtime. Their package metadata and license declarations are preserved by the package manager in `pnpm-lock.yaml` and the local dependency tree used to build a release.

## Distribution note

If a future release starts bundling Sub2API, WSL components, Docker, Clash, CC Switch, `socat`, or another external program, this file and the release process must be reviewed before distribution. In particular, bundling or modifying LGPL-covered code can create source, notice, relinking, and license-text obligations that do not apply to the current separate-deployment design.
