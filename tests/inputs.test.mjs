import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

function block(workflow, step) {
  const lines = readFileSync(`.github/workflows/${workflow}`, "utf8").split("\n");
  const from = lines.indexOf(`      - name: ${step}`);
  const start = lines.indexOf("        run: |", from) + 1;
  assert.ok(from >= 0 && start > from, `no script in the step "${step}"`);
  const end = lines.findIndex((line, at) => at >= start && line !== "" && !line.startsWith(" ".repeat(10)));
  return lines.slice(start, end).join("\n");
}

function answers(script, env) {
  return spawnSync("bash", ["-e", "-o", "pipefail", "-c", script], { env: { ...process.env, ...env } })
    .status;
}

test("after-build takes the name of one script only", () => {
  const script = block("quality.yml", "Refuse a script name of the wrong form");
  for (const name of ["", "budget", "size:check"]) {
    assert.equal(answers(script, { AFTER_BUILD: name }), 0, name);
  }
  for (const name of ["-x", "a b", "a;b", "$(id)", "a\nb", "../a"]) {
    assert.equal(answers(script, { AFTER_BUILD: name }), 1, name);
  }
});

test("time-limit is a whole number of minutes from 1 to 20", () => {
  const script = block("page-speed.yml", "Refuse a time limit that is not allowed");
  for (const limit of ["1", "10", "20"]) assert.equal(answers(script, { TIME_LIMIT: limit }), 0, limit);
  for (const limit of ["", "0", "21", "100", "1.5", "-5"]) {
    assert.equal(answers(script, { TIME_LIMIT: limit }), 1, limit);
  }
});

test("without coverage the log says so and test:ci runs", () => {
  const script = block("quality.yml", "Test (NO coverage gate, the project says coverage is false)");
  const run = spawnSync("bash", ["-e", "-c", script], {
    env: { ...process.env, PACKAGE_MANAGER: "echo" },
    encoding: "utf8",
  });
  assert.equal(run.stdout, "coverage: false. Coverage is NOT checked in this run.\nrun test:ci\n");
});
