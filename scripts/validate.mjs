import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";

const html = fs.readFileSync("index.html", "utf8");
const worker = fs.readFileSync("worker.js", "utf8");

const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map(m => m[1]);
const duplicateIds = ids.filter((id, i) => ids.indexOf(id) !== i);
assert.deepEqual(duplicateIds, [], "HTML contains duplicate id attributes");

const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
  .map(m => m[1].trim()).filter(Boolean);
assert.ok(scripts.length, "No inline application script found");
for (const script of scripts) new vm.Script(script, { filename: "index.html:inline-script" });

const referencedIds = [...html.matchAll(/\$\(["']([^"']+)["']\)/g)].map(m => m[1]);
const missingIds = [...new Set(referencedIds)].filter(id => !ids.includes(id));
assert.deepEqual(missingIds, [], "JavaScript references missing HTML elements");

assert.match(worker, /const VERSION\s*=\s*["']4\.9\.0["']/);
assert.match(worker, /url\.pathname\s*===\s*["']\/api\/search["']/);
assert.match(worker, /function dedupe\(/);
console.log("Validation passed: inline JavaScript syntax, unique DOM IDs, DOM references and Worker API markers.");
