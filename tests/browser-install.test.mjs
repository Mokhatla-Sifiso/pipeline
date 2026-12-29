import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const FIRST = "http://azure.archive.ubuntu.com/ubuntu/\tpriority:1";
const AMAZON = "http://us-west-2.ec2.archive.ubuntu.com/ubuntu/\tpriority:1";
const OTHERS = "https://archive.ubuntu.com/ubuntu/\tpriority:2\nhttps://security.ubuntu.com/ubuntu/\tpriority:3";

const STEPS = [
  { workflow: "browser.yml", step: "Install the browsers", browsers: "chromium webkit firefox", without: "No browser test has run." },
  { workflow: "page-speed.yml", step: "Install the browser", browsers: "chromium", without: "No page was measured." },
];

function block(workflow, step) {
  const lines = readFileSync(`.github/workflows/${workflow}`, "utf8").split("\n");
  const from = lines.indexOf(`      - name: ${step}`);
  const start = lines.indexOf("        run: |", from) + 1;
  assert.ok(from >= 0 && start > from, `no script in the step "${step}"`);
  const end = lines.findIndex((line, at) => at >= start && line !== "" && !line.startsWith(" ".repeat(10)));
  return lines.slice(start, end).join("\n");
}

// Runs the step with made-up commands. `codes` are the answers of the calls to Playwright, in order.
function install({ workflow, step }, { codes, manager = "npm", limit = "15", mirrors = `${FIRST}\n${OTHERS}\n` }) {
  const folder = mkdtempSync(join(tmpdir(), "browser-install-"));
  const apt = join(folder, "apt");
  const bin = join(folder, "bin");
  const log = join(folder, "log");
  mkdirSync(join(apt, "apt.conf.d"), { recursive: true });
  mkdirSync(bin);
  if (mirrors !== null) writeFileSync(join(apt, "apt-mirrors.txt"), mirrors);
  writeFileSync(join(folder, "codes"), `${codes.join("\n")}\n`);
  const playwright = `only=no; [ -f "${apt}/apt.conf.d/99-download-only" ] && only=yes
echo "$(basename "$0") $* download-only=$only" >> "${log}"
code=$(head -n 1 "${folder}/codes"); tail -n +2 "${folder}/codes" > "${folder}/rest"; mv "${folder}/rest" "${folder}/codes"
exit "$code"`;
  const commands = {
    npx: playwright,
    pnpm: playwright,
    pkill: `echo "pkill $*" >> "${log}"; exit 1`,
    sleep: "exit 0",
    sudo: 'exec "$@"',
    timeout: `echo "$1 $2" >> "${log}"; shift 2; exec "$@"`,
  };
  for (const [name, body] of Object.entries(commands)) {
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const script = block(workflow, step).replaceAll("/etc/apt", apt);
  const run = spawnSync("bash", ["-e", "-o", "pipefail", "-c", script], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, PACKAGE_MANAGER: manager, TIME_LIMIT: limit },
    encoding: "utf8",
  });
  const answer = {
    status: run.status,
    output: run.stdout,
    calls: readFileSync(log, "utf8").trim().split("\n"),
    mirrors: mirrors === null ? null : readFileSync(join(apt, "apt-mirrors.txt"), "utf8").trim(),
    downloadOnly: existsSync(join(apt, "apt.conf.d", "99-download-only")),
  };
  rmSync(folder, { recursive: true });
  return answer;
}

for (const place of STEPS) {
  const { workflow, browsers, without } = place;
  const error = (reason) =>
    new RegExp(`^::error title=The browsers? could not be installed::${reason} ${without} The lines above name the reason\\.`, "m");
  const seconds = (calls) => calls.filter((call) => call.startsWith("--kill-after")).map((call) => Number(call.split(" ")[1]));

  for (const [manager, prefix] of [["npm", "npx --no-install"], ["pnpm", "pnpm exec"]]) {
    test(`${workflow}: ${manager} fetches first and then installs every browser`, () => {
      const run = install(place, { codes: [0, 0], manager });
      assert.equal(run.status, 0, run.output);
      assert.deepEqual(run.calls.filter((call) => call.startsWith(prefix)), [
        `${prefix} playwright install-deps ${browsers} download-only=yes`,
        `${prefix} playwright install --with-deps ${browsers} download-only=no`,
      ]);
      assert.equal(run.mirrors, `${FIRST}\n${OTHERS}`);
      assert.doesNotMatch(run.output, /::(warning|error)/);
    });
  }

  for (const [cloud, first] of [["Azure", FIRST], ["Amazon", AMAZON]]) {
    test(`${workflow}: a second attempt starts without the old apt and the first server of ${cloud}`, () => {
      const run = install(place, { codes: [124, 0, 0], mirrors: `${first}\n${OTHERS}\n` });
      assert.equal(run.status, 0, run.output);
      assert.equal(run.calls.filter((call) => call === "pkill -KILL -x apt-get").length, 1);
      assert.equal(run.mirrors, OTHERS);
      assert.equal(run.downloadOnly, false);
      assert.match(run.output, /^::warning title=The system packages were not fetched::Attempt 1 of 3 failed or took longer than 180 seconds\.$/m);
    });
  }

  test(`${workflow}: three attempts, then a plain message and no install`, () => {
    const run = install(place, { codes: [124, 124, 124, 0] });
    assert.equal(run.status, 1);
    assert.deepEqual(seconds(run.calls), [180, 180, 180]);
    assert.equal(run.calls.some((call) => call.includes("--with-deps")), false);
    assert.match(run.output, error("The system packages could not be fetched in 3 attempts of at most 180 seconds."));
  });

  test(`${workflow}: a failed install is not repeated and has the same message`, () => {
    const run = install(place, { codes: [0, 1, 0] });
    assert.equal(run.status, 1);
    assert.equal(run.calls.filter((call) => call.includes("--with-deps")).length, 1);
    assert.match(run.output, error("The install failed or did not finish in time."));
  });

  test(`${workflow}: the attempts and the install stay inside four fifths of the time limit`, () => {
    for (const limit of [2, 10, 15, 20]) {
      const [fetch, left] = seconds(install(place, { codes: [0, 0], limit: String(limit) }).calls);
      assert.equal(fetch, limit * 12);
      assert.ok(left <= limit * 48 && left > limit * 48 - 10, `${limit}: ${left}`);
    }
  });

  test(`${workflow}: a missing or single list of servers is left as it is`, () => {
    assert.equal(install(place, { codes: [1, 0, 0], mirrors: null }).status, 0);
    const run = install(place, { codes: [1, 0, 0], mirrors: `${FIRST}\n` });
    assert.equal(run.status, 0);
    assert.equal(run.mirrors, FIRST);
  });
}
