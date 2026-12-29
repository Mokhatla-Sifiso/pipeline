# pipeline

Shared checks that projects call from their own GitHub Actions workflows.

No licence is granted. All rights are reserved. The files are public so that projects can call them.

## The checks

| Workflow | What it does | Inputs |
|---|---|---|
| `secrets.yml` | looks for secrets in the commits of the change | none |
| `code-scan.yml` | reads the code with fixed rules | none |

Call a fixed commit, never a branch or tag.
The commit must be on `main` of this repository:
`git merge-base --is-ancestor FULL_COMMIT_SHA origin/main` answers 0. Call from `pull_request` or
`push`, never from `pull_request_target` or `workflow_run`. Pass no secrets and never write
`secrets: inherit`: no check here needs one. With pnpm, `packageManager` in `package.json` names
one exact version, never a range.
`secrets.yml` answers pull requests and pushes only.

```yaml
on: pull_request
permissions:
  contents: read
jobs:
  secrets:
    uses: OWNER/pipeline/.github/workflows/secrets.yml@FULL_COMMIT_SHA
```
