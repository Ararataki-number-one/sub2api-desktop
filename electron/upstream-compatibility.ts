export const UPSTREAM_COMPATIBILITY = Object.freeze({
  schemaVersion: 1,
  verifiedAt: "2026-07-21T08:40:31Z",
  upstreamRepository: "Wei-Shaw/sub2api",
  provision: {
    tag: "v0.1.162",
    composePath: "deploy/docker-compose.local.yml",
    composeSha256: "de4ebebfc0741fff384ed09ac5f6b4b220c53a2d576d6e2ac66d872487e610bf",
    environmentPath: "deploy/.env.example",
    environmentSha256: "a41b610afb242ee85892bf90d9a1e3f50cdda3560804bca45ea12e71bacedb30",
    images: ["weishaw/sub2api:latest", "postgres:18-alpine", "redis:8-alpine"],
  },
  policy: {
    releaseDetection: "GitHub stable releases",
    templateTrust: "embedded tag and SHA-256 allowlist",
    imageIdentity: "record OCI version, revision and pulled image ID",
    countryPolicy: "all proxy exit countries are accepted; country is display-only",
  },
});

export type UpstreamCompatibility = typeof UPSTREAM_COMPATIBILITY;
