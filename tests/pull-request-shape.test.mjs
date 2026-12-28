import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const SCRIPT = path.resolve("scripts/pull-request-shape.mjs");

function shape(lockFile, written) {
  const dir = mkdtempSync(path.join(tmpdir(), "shape-"));
  const settings = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"];
  const git = (...args) => execFileSync("git", [...settings, ...args], { cwd: dir });
  git("init", "--quiet", "--initial-branch=main");
  git("commit", "--quiet", "--allow-empty", "-m", "start");
  git("switch", "--quiet", "-c", "change");
  mkdirSync(path.join(dir, "web"));
  writeFileSync(path.join(dir, written), "line\n".repeat(401));
  git("add", "-A");
  git("commit", "--quiet", "-m", "change");
  git("switch", "--quiet", "main");
  git("merge", "--quiet", "--no-ff", "change", "-m", "merge");
  const env = { ...process.env, PR_TITLE: "feat: add", LOCK_FILE: lockFile };
  const result = spawnSync(process.execPath, [SCRIPT], { cwd: dir, env, encoding: "utf8" });
  rmSync(dir, { recursive: true, force: true });
  return result;
}

test("the lock file of npm at the root is left out when none is named", () => {
  assert.equal(shape("", "package-lock.json").status, 0);
});

test("the named lock file in a folder is left out, of npm or pnpm", () => {
  assert.equal(shape("web/pnpm-lock.yaml", "web/pnpm-lock.yaml").status, 0);
  assert.equal(shape("web/package-lock.json", "web/package-lock.json").status, 0);
});

test("a lock file that was not named is counted", () => {
  assert.equal(shape("package-lock.json", "web/pnpm-lock.yaml").status, 1);
});

test("a file of another name cannot be left out", () => {
  for (const name of ["web/notes.txt", "web/my-package-lock.json"]) {
    const result = shape(name, name);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /only a lock file of npm or pnpm/);
  }
});
