import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workflow = await fs.readFile(path.join(project, ".github", "workflows", "release.yml"), "utf8");
const packageJson = JSON.parse(await fs.readFile(path.join(project, "package.json"), "utf8"));
const buildShare = await fs.readFile(path.join(project, "scripts", "build-share.ps1"), "utf8");
const verifier = await fs.readFile(path.join(project, "scripts", "verify-release.ps1"), "utf8");
const quickStartChinese = await fs.readFile(path.join(project, "docs", "QUICK_START_zh-CN.md"), "utf8");
const quickStartEnglish = await fs.readFile(path.join(project, "docs", "QUICK_START_en.md"), "utf8");

test("release CI tests development metadata before stamping exact tag provenance", () => {
  const testIndex = workflow.indexOf("- name: Run safe CI suite");
  const stampIndex = workflow.indexOf("- name: Stamp exact source provenance");
  const packageIndex = workflow.indexOf("- name: Build Windows x64 packages");

  assert.ok(testIndex >= 0 && stampIndex > testIndex && packageIndex > stampIndex);
  assert.equal(workflow.match(/- name: Stamp exact source provenance/g)?.length, 1);
  assert.match(workflow, /fetch-depth:\s*0/);
  assert.match(workflow, /persist-credentials:\s*false/);
  assert.match(packageJson.scripts.dist, /electron-builder[\s\S]*--publish never/);
  const buildJob = workflow.slice(workflow.indexOf("  build:"), workflow.indexOf("  publish-draft:"));
  assert.doesNotMatch(buildJob, /GH_TOKEN/);
});

test("release CI accepts only an annotated main-reachable tag for checked-out HEAD", () => {
  assert.match(workflow, /\$verificationRef = "refs\/sub2api-release-verification\//);
  assert.match(workflow, /git fetch --force --no-tags origin \$fetchSpec/);
  assert.match(workflow, /git cat-file -t \$verificationRef/);
  assert.match(workflow, /\$tagType -ne "tag"/);
  assert.match(workflow, /git rev-parse "\$\(\$verificationRef\)\^\{commit\}"/);
  assert.match(workflow, /\$tagCommit -ne \$headCommit/);
  assert.match(workflow, /\$headCommit -ne \$env:GITHUB_SHA\.ToLowerInvariant\(\)/);
  assert.match(workflow, /git merge-base --is-ancestor \$headCommit refs\/remotes\/origin\/main/);
  assert.match(workflow, /EXPECTED_TAG_OBJECT: \$\{\{ needs\.build\.outputs\.tag_object \}\}/);
  assert.match(workflow, /"\$current" != "tag:\$EXPECTED_TAG_OBJECT"/);
});

test("the short-lived transport artifact deduplicates Portable without changing release assets", () => {
  const uploadStart = workflow.indexOf("- name: Upload verified release candidate");
  const publishStart = workflow.indexOf("publish-draft:", uploadStart);
  const uploadBlock = workflow.slice(uploadStart, publishStart);

  assert.doesNotMatch(uploadBlock, /release\/Sub2API-Desktop-Portable-/);
  assert.match(uploadBlock, /retention-days:\s*1/);
  assert.match(uploadBlock, /compression-level:\s*0/);
  assert.match(workflow, /unzip -p "\$share" "\$portable" > "release\/\$portable"/);
  assert.match(workflow, /sed 's\/\\r\$\/\/' SHA256SUMS\.txt \| sha256sum --check -/);
  assert.match(workflow, /"release\/Sub2API-Desktop-Portable-\$APP_VERSION-x64\.exe"/);
});

test("the release verifier runs directly in the configured pwsh process", () => {
  const shareStart = workflow.indexOf("- name: Prepare share bundle and checksum manifests");
  const verifyStart = workflow.indexOf("- name: Verify packaged startup, ASAR privacy, and all checksums");
  const uploadStart = workflow.indexOf("- name: Upload verified release candidate", verifyStart);
  const shareBlock = workflow.slice(shareStart, verifyStart);
  const verifyBlock = workflow.slice(verifyStart, uploadStart);

  assert.ok(shareStart >= 0 && verifyStart > shareStart && uploadStart > verifyStart);
  assert.match(shareBlock, /^[ \t]+shell:[ \t]*pwsh[ \t]*\r?$/m);
  assert.match(shareBlock, /^[ \t]+run:[ \t]*(?:&[ \t]+)?\.\/scripts\/build-share\.ps1[ \t]*\r?$/m);
  assert.match(verifyBlock, /^[ \t]+shell:[ \t]*pwsh[ \t]*\r?$/m);
  assert.match(
    verifyBlock,
    /^[ \t]+run:[ \t]*(?:&[ \t]+)?\.\/scripts\/verify-release\.ps1[ \t]*\r?$/m,
  );
  assert.doesNotMatch(verifyBlock, /\bpnpm(?:\.cmd)?\b[^\r\n]*\bverify:release\b/i);
  assert.doesNotMatch(verifyBlock, /\b(?:powershell|pwsh)(?:\.exe)?\b[^\r\n]*verify-release\.ps1/i);
});

test("release notes and verifier bind the exact source identity", () => {
  for (const [label, field] of [
    ["Source repository", "repositoryUrl"],
    ["Source commit", "commit"],
    ["Source tag", "tag"],
    ["Release URL", "releaseUrl"],
    ["Source URL", "sourceUrl"],
  ]) {
    assert.ok(buildShare.includes(`${label}: $(Format-BuildValue $buildProvenance.${field})`));
    assert.ok(verifier.includes(`@{ Label = "${label}";`));
  }
  assert.match(verifier, /Contains\("Sub2API Desktop \$version"\)/);
  assert.doesNotMatch(verifier, /Contains\("0\.6\.0"\)/);
  assert.ok(verifier.includes('[0-9]{2}\\r?$"'), "release heading check must accept Windows CRLF checkouts");
});

test("Share ZIP and direct Release documents carry the complete AI handoff", () => {
  for (const name of ["AI_HANDOFF.md", "SUPPORT.md", "SECURITY.md"]) {
    assert.match(buildShare, new RegExp(`"${name.replace(".", "\\.")}"`));
    assert.match(verifier, new RegExp(`"${name.replace(".", "\\.")}"`));
    assert.match(workflow, new RegExp(`release/${name.replace(".", "\\.")}`));
  }
  for (const guide of [quickStartChinese, quickStartEnglish]) {
    assert.doesNotMatch(guide, /\]\(\.\.\/SUPPORT\.md\)|\]\(\.\.\/SECURITY\.md\)/);
    assert.match(guide, /github\.com\/Ararataki-number-one\/sub2api-desktop\/blob\/main\/docs\/AI_HANDOFF\.md/);
    assert.match(guide, /github\.com\/Ararataki-number-one\/sub2api-desktop\/blob\/main\/SUPPORT\.md/);
    assert.match(guide, /github\.com\/Ararataki-number-one\/sub2api-desktop\/blob\/main\/SECURITY\.md/);
  }
});
