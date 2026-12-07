import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { reportHash as nodeReportHash, type Report } from "../src/review/engine.ts";
import { summarizeSourceOfFunds as nodeSummary } from "../src/review/sourceOfFunds.ts";
import { fromJson, toJson } from "../src/review/json.ts";
// @ts-ignore: plain JavaScript module, shipped to browsers as is
import { verifySourceOfFunds, reportHash, canon } from "../web/verify-review.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const text = readFileSync(`${root}test/vectors/source-of-funds-vectors.json`, "utf8");
const vectors = JSON.parse(text).cases as { name: string; params: Record<string, unknown>; result: Record<string, any> }[];
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

test("committed source-of-funds vectors match what the reference generates now", () => {
  const regenerated = execFileSync(process.execPath, ["scripts/gen-sof-vectors.ts"], { cwd: root, encoding: "utf8" });
  assert.equal(regenerated, text);
});

test("browser verifier: every vector verifies, with the same package hash and summary as the Node reference", async () => {
  assert.ok(vectors.length >= 5);
  for (const v of vectors) {
    const out = await verifySourceOfFunds(clone(v.result), clone(v.params));
    assert.equal(out.ok, true, `${v.name}: ${JSON.stringify(out.checks)}`);
    const report = fromJson(JSON.stringify(v.result.report)) as Report;
    assert.equal(await reportHash(v.result.report), nodeReportHash(report), v.name);
    assert.equal(canon(out.summary), canon(JSON.parse(toJson(nodeSummary(report, nodeReportHash(report))))), v.name);
  }
});

test("browser verifier: a changed report, summary or parameter fails the matching check", async () => {
  const v = vectors[0]!;
  const failed = async (result: any, params: any) => (await verifySourceOfFunds(result, params)).checks.filter((c: any) => !c.ok).map((c: any) => c.id);

  const r1 = clone(v.result); r1.report.clean = !r1.report.clean;
  assert.deepEqual(await failed(r1, clone(v.params)), ["package-hash", "summary"]); // the summary carries the package hash

  const r2 = clone(v.result); r2.summary.counts.none += 1;
  assert.deepEqual(await failed(r2, clone(v.params)), ["summary"]);

  const r3 = clone(v.result); r3.summary.covered = true;
  assert.deepEqual(await failed(r3, clone(v.params)), ["summary"]);

  const p1 = clone(v.params) as any; p1.limitNokOre = { $bigint: "1" };
  assert.deepEqual(await failed(clone(v.result), p1), ["limit-params"]);

  const p2 = clone(v.params) as any; p2.acceptVouchers = true;
  assert.deepEqual(await failed(clone(v.result), p2), ["policy"]);

  const p3 = clone(v.params) as any; p3.approvedSources = ["exchange-a", "exchange-b"];
  assert.deepEqual(await failed(clone(v.result), p3), ["policy"]);

  assert.deepEqual(await failed({ valid: false, reason: "MALFORMED_INPUT" }, clone(v.params)), ["valid"]);
  const r4 = clone(v.result); r4.report.packs[0].findings[0].explainedBy = ["00".repeat(32)];
  const out = await verifySourceOfFunds(r4, clone(v.params));
  assert.equal(out.ok, false);
});

test("browser verifier: canon matches the reference for bigints written as JSON", () => {
  assert.equal(canon({ b: { $bigint: "-12" }, a: [1, "x", null, true] }), '{"a":[1,"x",null,true],"b":{"$bigint":"-12"}}');
  assert.equal(canon({ b: -12n }), '{"b":{"$bigint":"-12"}}');
  assert.throws(() => canon({ $bigint: "01" }));
  assert.throws(() => canon(1.5));
});
