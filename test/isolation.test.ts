import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// src/background.ts moves old settings out of the temp folder as it loads. A test that reaches it has to name folders
// of its own first, and a static import is run before anything the test file says.
const here = dirname(fileURLToPath(import.meta.url));
const background = resolve(here, "../src/background.ts");
const STATIC = /^(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["'](\.[^"']+)["']/gm;
const staticImports = (file: string) => [...readFileSync(file, "utf8").matchAll(STATIC)].map((m) => resolve(dirname(file), m[1]!));
const reaches = (file: string, seen = new Set<string>()): boolean =>
  file === background || (!seen.has(file) && !!seen.add(file) && existsSync(file) && staticImports(file).some((next) => reaches(next, seen)));

test("no test loads the settings store before it has folders of its own", () => {
  for (const name of readdirSync(here).filter((name) => name.endsWith(".test.ts"))) {
    const file = join(here, name), text = readFileSync(file, "utf8");
    assert.ok(!staticImports(file).some((next) => reaches(next)), `${name} imports it statically`);
    for (const m of text.matchAll(/await import\(\s*[`"](\.\.\/src\/[\w./-]+\.ts)/g)) {
      if (!reaches(resolve(here, m[1]!))) continue;
      // Set, not only read: each of these names is assigned, not merely mentioned.
      // At the top level: a folder set inside another test is put back when that test ends.
      // The data folder, and the temp folder under each name: the old settings are looked for in tmpdir().
      for (const variable of ["ORCA_USER_DATA_PATH", "TEMP", "TMP", "TMPDIR"]) {
        const set = new RegExp(`^(?!\\s)[^\\n]*process\\.env\\.${variable} = |process\\.env\\.${variable} = [^\\n]*folder;[^}]*$`, "m");
        assert.match(text.slice(0, m.index), set, `${name} loads ${m[1]} without its own ${variable}`);
      }
      break;
    }
  }
});
