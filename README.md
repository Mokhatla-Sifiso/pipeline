# pipeline

Shared checks that projects call from their own GitHub Actions workflows.

No licence is granted. All rights are reserved. The files are public so that projects can call them.

## The checks

| Workflow | What it does | Inputs |
|---|---|---|
| `quality.yml` | install, `typecheck`, `lint`, `format:check`, `test:coverage`, `build` | `package-manager`, `folder`, `node-version-file`, `keep-build`, `after-build`, `coverage` |
| `change-form.yml` | form of the title, at most 400 changed lines | `node-version-file`, `lock-file` |
| `secrets.yml` | looks for secrets in the commits of the change | none |
| `code-scan.yml` | reads the code with fixed rules | none |
| `browser.yml` | the project's `e2e` command on the kept build | `package-manager`, `folder`, `node-version-file`, `keep-report`, `time-limit` |
| `page-speed.yml` | the project's `lighthouse` command; keeps `lighthouse-reports` | `package-manager`, `folder`, `node-version-file`, `time-limit` |
| `packages.yml` | known faults in the shipped packages and in container and other settings | `package-manager`, `folder`, `node-version-file` |
| `live-site.yml` | reads the live site after a deployment; reads only, sends nothing | `settings-file`, `node-version-file`, `status-context` |
| `release.yml` | keeps the release pull request, on a push to `main` | none |
| `database.yml` | tries the migrations on a fresh PostgreSQL 17 | `package-manager`, `folder`, `node-version-file`, `without-lines` |

Call a fixed commit, never a branch or tag.
The commit must be on `main` of this repository:
`git merge-base --is-ancestor FULL_COMMIT_SHA origin/main` answers 0. Call from `pull_request` or
`push`, never from `pull_request_target` or `workflow_run`. Pass no secrets and never write
`secrets: inherit`: no check here needs one. With pnpm, `packageManager` in `package.json` names
one exact version, never a range.
For the title to be read again after an edit, the `pull_request` types must include `edited`.
`secrets.yml` answers pull requests and pushes only.

`browser.yml` and `page-speed.yml` take the build of `quality.yml` in the same run: give that job
`keep-build: true` and name it under `needs`. Tests, pages, limits and the test server stay in the
project.

`after-build` names one more script of `package.json`, run after the build. `coverage: false` says
that the project has no coverage gate: `test:ci` runs in place of `test:coverage`, and the log says
so. Only with a written exception that names the reason and an end date. `time-limit` is in
minutes, 20 at most: unless named, 10 for page speed and 15 for the browser tests.

Both fetch the system packages of the browsers in at most three attempts, each a fifth of
`time-limit`. After a failed attempt GitHub's first package server is left for the others that its
image lists. When the browsers cannot be installed, the message says so, and no browser test has run
and no page was measured. A failed test is never repeated by these checks.

`keep-report: true` keeps the folder `playwright-report` for seven days when a browser test fails.
Its traces and screenshots can hold whatever the test sent or saw: cookies, headers, page text,
typed values and the test's own code. In a public repository nothing is kept. Turn it on
only where the tests use made-up data and no real sign-in.

`live-site.yml` is called from `status` and `workflow_dispatch`. Its settings file, with made-up
values, where `gateAction` and `earlyFont` may be `null`:

```json
{
  "site": "https://www.example.com",
  "versionPath": "/version",
  "gateAction": "/api/enter",
  "earlyFont": "body-latin",
  "pages": [{ "path": "/", "gated": true }]
}
```

A page may carry `"words": ["..."]`, texts that must stand in its HTML as written. The file may
name `"missingPath": "/no-such-page"`, an address that must answer 404. Both may be left out.

The version address answers `{ "status": "ok", "commit": "<sha>" }`.

`release.yml` alone writes. The job that calls it must give `contents: write` and
`pull-requests: write`, and nothing else. The project holds `release-please-config.json` and
`.release-please-manifest.json`, and allows Actions to open pull requests.

`scripts/migration-check.mjs` tries each Prisma migration and its way back on made-up rows. `database.yml` runs it. It needs
`prisma/migrations` (first `0_init` with `BASELINE.md`), a `down.sql` for each later one, rows in
`prisma/made-up-data`, and a Prisma setting that reads `DIRECT_URL`. The project's own packages
include `prisma`, `postgres` and `@electric-sql/pglite`.

`packages.yml` reads npm's lock file, or pnpm's of version 9. With pnpm every high or critical fault
fails, in development packages too.

In a public repository its log gives only the numbers of critical and high faults for each reader:
npm's audit, the scanner on packages and the scanner on settings. To see the names, run the same
check on your own machine, at the same commit. `PIPELINE` is a copy of this repository at the commit
that the project calls, and `IMAGE` is the line of that name in its `packages.yml`. In the project's
folder, in bash, with Docker:

```bash
work="$(mktemp -d)"
docker run --rm --volume "$work/cache:/cache" "$IMAGE" \
  image --download-db-only --cache-dir /cache --disable-telemetry --skip-version-check
scan() {
  docker run --rm --network none --volume "$1:/src:ro" --volume "$work/cache:/cache" "$IMAGE" \
    fs --cache-dir /cache "${@:2}" --severity HIGH,CRITICAL --skip-db-update \
    --skip-java-db-update --skip-check-update --offline-scan --disable-telemetry \
    --skip-version-check --config "" --ignorefile "" /src
}

# npm: the audit, then the scanner on the shipped packages
node "$PIPELINE/scripts/production-audit.mjs" --keep "$work/shipped"
scan "$work/shipped" --scanners vuln --include-dev-deps

# pnpm, with yq: the scanner on each document of the lock file
for ((at = 0; at < $(yq eval-all '[.] | length' pnpm-lock.yaml); at++)); do
  mkdir -p "$work/$at"
  yq "select(document_index == $at) | del(.importers[].configDependencies, .importers[].packageManagerDependencies)" \
    pnpm-lock.yaml > "$work/$at/pnpm-lock.yaml"
  scan "$work/$at" --scanners vuln --include-dev-deps
done

# both: the scanner on the settings of the whole repository
scan "$(git rev-parse --show-toplevel)" --scanners misconfig
```

Maintainers also see the names in the repository's Dependabot alerts, where those are switched on. Do
not write a name in a pull request, a commit, a branch name or an issue before it is repaired.

```yaml
on: pull_request
permissions:
  contents: read
jobs:
  quality:
    uses: OWNER/pipeline/.github/workflows/quality.yml@FULL_COMMIT_SHA
```
