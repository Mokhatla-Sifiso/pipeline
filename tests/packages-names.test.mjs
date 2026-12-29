import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// Everything a planted fault could be known by. None of it may stand in a public log.
const PLANTED = /planted|7\.7\.7|8\.8\.8|DS-9999|example\.com/i;
const SCRIPT = path.resolve("scripts/production-audit.mjs");
const UNFINISHED = /^The check did not finish: exit code (\d+)\. No result was reached: /m;
const HIDDEN = JSON.parse(/const HIDDEN =\s+(".*");/.exec(readFileSync(SCRIPT, "utf8"))[1]);

const PUBLIC = { GITHUB_ACTIONS: "true", REPOSITORY_PRIVATE: "false" };
const PRIVATE = { GITHUB_ACTIONS: "true", REPOSITORY_PRIVATE: "true" };
const HIDES = [
  ["public", PUBLIC],
  ["the variable missing", { GITHUB_ACTIONS: "true" }],
  ["the variable empty", { GITHUB_ACTIONS: "true", REPOSITORY_PRIVATE: "" }],
  ["another value", { GITHUB_ACTIONS: "true", REPOSITORY_PRIVATE: "TRUE" }],
];

// Stands in for npm. PLAN says what it answers about the project.
const NPM = `const { readFileSync, writeFileSync } = require("node:fs");
const { name } = JSON.parse(readFileSync("package.json", "utf8"));
const plan = process.env.PLAN;
const say = (counts, vulnerabilities, code) => {
  console.log(JSON.stringify({ metadata: { vulnerabilities: counts }, vulnerabilities }));
  process.exit(code);
};
if (process.argv[2] === "install") {
  if (plan === "no-list") { console.error("npm error planted-package@7.7.7"); process.exit(3); }
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  lock.packages = Object.fromEntries(Object.entries(lock.packages).filter(([, { dev }]) => !dev));
  writeFileSync("package-lock.json", JSON.stringify(lock));
  process.exit(0);
}
const known = { name: "minimist", severity: "critical", via: [] };
if (name !== "made-up") say({ high: 0, critical: 1 }, { known }, 1);
if (plan === "no-report") { console.log("planted-package@7.7.7"); console.error("planted"); process.exit(4); }
if (plan === "incomplete") { console.log('{"error":{"summary":"planted-package@7.7.7"}}'); process.exit(5); }
if (plan !== "fault") say({ high: 0, critical: 0 }, {}, 0);
const via = [{ title: "Planted title", url: "https://example.com/notice" }, "planted-parent"];
say({ high: 0, critical: 1 }, { it: { name: "planted-package", severity: "critical", via } }, 1);`;

// Stands in for the scanner: reads the lock file it is given and knows the made-up faults.
const DOCKER = `const { existsSync, readFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
const folder = args[args.indexOf("--volume") + 1].replace(/:\\/src:ro$/, "");
const plan = process.env.PLAN;
const answer = (Results) => { console.log(JSON.stringify({ SchemaVersion: 2, Results })); process.exit(0); };
if (args.includes("misconfig")) {
  const rule = (ID) => ({ ID, Severity: "HIGH", Status: "FAIL" });
  if (folder.endsWith("/settings")) answer([{ Target: "Dockerfile", Misconfigurations: [rule("DS-0002")] }]);
  if (plan === "scanner-broken") { console.error("planted-package 7.7.7"); process.exit(6); }
  answer(plan === "fault" ? [{ Target: "planted/Dockerfile", Misconfigurations: [rule("DS-9999")] }] : []);
}
const npm = existsSync(folder + "/package-lock.json");
const Target = npm ? "package-lock.json" : "pnpm-lock.yaml";
const names = npm
  ? Object.entries(JSON.parse(readFileSync(folder + "/" + Target, "utf8")).packages)
      .filter(([key]) => key !== "").map(([key, { version }]) => [key.replace("node_modules/", ""), version])
  : Object.keys(JSON.parse(spawnSync("yq", ["-o=json", folder + "/" + Target], { encoding: "utf8" }).stdout).packages)
      .map((key) => key.split("@"));
const IDS = { minimist: "CVE-2021-44906", lodash: "CVE-2019-10744", "json-schema": "CVE-2021-3918" };
if (plan === "fault") IDS["planted-package"] = "CVE-planted";
const Vulnerabilities = names.filter(([name]) => IDS[name]).map(([PkgName, InstalledVersion]) =>
  ({ PkgName, InstalledVersion, VulnerabilityID: IDS[PkgName], Severity: "CRITICAL", FixedVersion: "8.8.8" }));
answer([{ Target, Packages: names.map(([Name, Version]) => ({ Name, Version })), Vulnerabilities }]);`;

const MANIFEST = { name: "made-up", version: "1.0.0", dependencies: { "planted-package": "7.7.7" } };
const LOCK = {
  ...MANIFEST,
  lockfileVersion: 3,
  packages: { "": MANIFEST, "node_modules/planted-package": { version: "7.7.7" } },
};

function inFolder(work) {
  const folder = mkdtempSync(path.join(tmpdir(), "packages-names-"));
  const code = path.join(folder, "code");
  const bin = path.join(folder, "bin");
  for (const made of [code, bin, path.join(folder, "temp")]) mkdirSync(made);
  symlinkSync(path.resolve("."), path.join(folder, "shared"));
  for (const [name, body] of [["npm", NPM], ["docker", DOCKER]]) {
    writeFileSync(path.join(bin, name), `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 });
  }
  writeFileSync(path.join(code, "package.json"), JSON.stringify(MANIFEST));
  writeFileSync(path.join(code, "package-lock.json"), JSON.stringify(LOCK));
  writeFileSync(
    path.join(code, "pnpm-lock.yaml"),
    "lockfileVersion: '9.0'\npackages:\n  planted-package@7.7.7: {}\nsnapshots:\n  planted-package@7.7.7: {}\n",
  );
  const run = (command, args, env) => {
    const kept = { ...process.env, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: path.join(folder, "temp") };
    delete kept.GITHUB_ACTIONS;
    delete kept.REPOSITORY_PRIVATE;
    const { status, stdout, stderr } = spawnSync(command, args, {
      cwd: code,
      env: { ...kept, GITHUB_WORKSPACE: folder, FOLDER: ".", ...env },
      encoding: "utf8",
    });
    return { status, output: `${stdout}${stderr}` };
  };
  try {
    return work(run, code);
  } finally {
    rmSync(folder, { recursive: true });
  }
}

const audit = (env) => inFolder((run) => run(process.execPath, [SCRIPT], env));

for (const [label, env] of HIDES) {
  test(`npm's audit, ${label}: the count and no name`, () => {
    const { status, output } = audit({ ...env, PLAN: "fault" });
    assert.equal(status, 1);
    assert.doesNotMatch(output, PLANTED);
    assert.match(output, /^npm's audit\. Critical: 1\. High: 0\.$/m);
    assert.ok(output.includes(HIDDEN));
  });
}

for (const [label, env] of [["private", PRIVATE], ["not on GitHub", {}]]) {
  test(`npm's audit, ${label}: the same result, with the name`, () => {
    const { status, output } = audit({ ...env, PLAN: "fault" });
    assert.equal(status, 1);
    assert.match(output, /^critical: planted-package\n {2}Planted title https/m);
    assert.equal(output.includes(HIDDEN), false);
    assert.match(audit({ ...env, PLAN: "no-report" }).output, /exit 4\): planted-package@7\.7\.7/);
  });
}

test("npm's audit, public: a broken answer gives its exit code only", () => {
  for (const [plan, line] of [
    ["no-list", "npm could not cut the lock file down (exit 3)."],
    ["no-report", "npm audit gave no report (exit 4)."],
    ["incomplete", "npm audit gave no complete report (exit 5)."],
  ]) {
    const { status, output } = audit({ ...PUBLIC, PLAN: plan });
    assert.equal(status, 1);
    assert.doesNotMatch(output, PLANTED);
    assert.ok(output.split("\n").includes(line), output);
  }
});

test("npm's audit, public: a lock file that is wrong gives no name", () => {
  for (const lock of [`{"planted-package"`, JSON.stringify({ ...LOCK, packages: { "": MANIFEST } })]) {
    const { status, output } = inFolder((run, code) => {
      writeFileSync(path.join(code, "package-lock.json"), lock);
      return run(process.execPath, [SCRIPT], { ...PUBLIC, PLAN: "clean" });
    });
    assert.equal(status, 1);
    assert.doesNotMatch(output, PLANTED);
  }
});

function step(name) {
  const lines = readFileSync(".github/workflows/packages.yml", "utf8").split("\n");
  const start = lines.indexOf("        run: |", lines.indexOf(`      - name: ${name}`)) + 1;
  const end = lines.findIndex((line, at) => at >= start && line !== "" && !line.startsWith(" ".repeat(10)));
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

function scan(name, env) {
  return inFolder((run, code) => {
    const shipped = path.join(path.dirname(code), "temp", "shipped");
    const listed = run(process.execPath, [SCRIPT, "--keep", shipped], { PLAN: "clean" });
    assert.equal(listed.status, 0, listed.output);
    return run("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step(name)], env);
  });
}

for (const [manager, name] of [
  ["npm", "Prove that known faults are found, then scan"],
  ["pnpm", "Prove that known faults are found, then scan a pnpm project"],
]) {
  const counts = /^The scanner on packages\. Critical: 1\. High: 0\.\nThe scanner on settings\. Critical: 0\. High: 1\.$/m;

  for (const [label, env] of HIDES) {
    test(`the scanner, ${manager}, ${label}: the counts and no name`, () => {
      const { status, output } = scan(name, { ...env, PLAN: "fault" });
      assert.equal(status, 1, output);
      assert.doesNotMatch(output, PLANTED);
      assert.match(output, counts);
      assert.ok(output.includes(HIDDEN));
      assert.doesNotMatch(output, UNFINISHED);
      const broken = scan(name, { ...env, PLAN: "scanner-broken" });
      assert.equal(broken.status, 1);
      assert.doesNotMatch(broken.output, PLANTED);
      assert.match(broken.output, /^The settings: the tool gave no complete report and answered 6\.$/m);
      assert.equal(UNFINISHED.exec(broken.output)?.[1], "1");
    });
  }

  test(`the scanner, ${manager}, private: the same result, with the names`, () => {
    const { status, output } = scan(name, { ...PRIVATE, PLAN: "fault" });
    assert.equal(status, 1);
    assert.match(output, counts);
    assert.match(output, /^Found: CRITICAL "planted-package" "7\.7\.7" "CVE-planted", fixed in "8\.8\.8"$/m);
    assert.match(output, /^Found: HIGH "DS-9999" in "planted\/Dockerfile"$/m);
    assert.equal(output.includes(HIDDEN), false);
    assert.doesNotMatch(output, UNFINISHED);
    assert.match(scan(name, { ...PRIVATE, PLAN: "scanner-broken" }).output, /^planted-package 7\.7\.7$/m);
  });

  test(`the scanner, ${manager}: a clean project passes, public and private`, () => {
    for (const env of [PUBLIC, PRIVATE]) {
      const { status, output } = scan(name, { ...env, PLAN: "clean" });
      assert.equal(status, 0, output);
      assert.match(output, /^Nothing high or critical found\.$/m);
      assert.doesNotMatch(output, UNFINISHED);
    }
  });
}

test("the scanner, pnpm, public: another tool that breaks is no finding and no pass", () => {
  const { status, output } = inFolder((run, code) => {
    writeFileSync(path.join(path.dirname(code), "bin", "yq"), "#!/bin/sh\necho planted-package >&2\nexit 9\n", { mode: 0o755 });
    const script = step("Prove that known faults are found, then scan a pnpm project");
    return run("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], { ...PUBLIC, PLAN: "fault" });
  });
  assert.equal(status, 9);
  assert.equal(UNFINISHED.exec(output)?.[1], "9");
  assert.doesNotMatch(output, PLANTED);
  assert.doesNotMatch(output, /A high or critical fault was found/);
});

test("private or public comes from GitHub alone, in every workflow that asks", () => {
  const folder = ".github/workflows";
  const asks = (line) => /REPOSITORY_PRIVATE["']?\s*[:=]|repository\.private/.test(line);
  const found = readdirSync(folder).sort().flatMap((file) =>
    readFileSync(path.join(folder, file), "utf8").split("\n").filter(asks).map((line) => `${file}: ${line.trim()}`),
  );
  assert.deepEqual(found, [
    "browser.yml: if: ${{ failure() && inputs.keep-report && github.event.repository.private }}",
    "packages.yml: REPOSITORY_PRIVATE: ${{ github.event.repository.private }}",
  ]);
});
