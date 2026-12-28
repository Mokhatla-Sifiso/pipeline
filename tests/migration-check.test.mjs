// Only the reading of the exempt names, with stand-ins for the two packages. No database.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const dir = mkdtempSync(path.join(tmpdir(), "migration-"));
const put = (name, text) => {
  mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  writeFileSync(path.join(dir, name), text);
};
const STAND_IN = 'export class PGlite { constructor() { throw new Error("stand-in"); } }\n';
put("node_modules/@electric-sql/pglite/package.json", '{"type":"module","exports":"./index.js"}');
put("node_modules/@electric-sql/pglite/index.js", STAND_IN);
put("node_modules/postgres/package.json", '{"type":"module","exports":"./index.js"}');
put("node_modules/postgres/index.js", "export default () => {};\n");
for (const name of ["0_init", "20270101000000_old"]) {
  put(`prisma/migrations/${name}/migration.sql`, "SELECT 1;");
  put(`prisma/migrations/${name}/down.sql`, "SELECT 1;");
}
put("prisma/migrations/0_init/BASELINE.md", "Made up.");
cpSync("scripts/migration-check.mjs", path.join(dir, "check.mjs"));

function said(without) {
  const env = { ...process.env, WITHOUT_THE_LINES: without };
  const result = spawnSync(process.execPath, ["check.mjs"], { cwd: dir, env, encoding: "utf8" });
  assert.equal(result.status, 1);
  return result.stderr;
}

test("a migration that is not named must stand in the three lines", () => {
  assert.match(said(""), /20270101000000_old: .* three lines/);
});

test("a named migration gets past the three lines, on to the database", () => {
  assert.match(said("20270101000000_old"), /stand-in/);
});

test("what is not the name of a migration is refused", () => {
  assert.match(said("old"), /old: not the name of a migration/);
});
