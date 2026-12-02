import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { LedgerRecord } from "../src/review/records.ts";
import { reportHash, type Evidence, type Source } from "../src/review/engine.ts";
import { sourceOfFundsReview, summarizeSourceOfFunds, sourceOfFundsPolicy, type SourceOfFundsParams } from "../src/review/sourceOfFunds.ts";
import { toJson, fromJson, parseReviewInput, REVIEW_INPUT_FORMAT } from "../src/review/json.ts";
import type { Report } from "../src/review/engine.ts";

const H = (s: string) => createHash("sha256").update(s).digest("hex");
const DOC = H("statement-2026-10");
const SRC: Source = { hash: DOC, label: "exchange statement October", trust: 2 };
const T0 = 1_792_000_000n;
const LIMIT = 1_000_000n; // 10 000 NOK in ore

const rec = (id: string, ore: bigint, evidence: string[] = [], extra: Partial<LedgerRecord> = {}): LedgerRecord => ({
  id, time: T0 + 100n, asset: "ADA", amount: ore, valueNokOre: ore < 0n ? -ore : ore,
  priceRef: H("price-1"), sourceDocument: DOC, evidence: evidence.map(H), ...extra,
});
const ev = (name: string, kind: Evidence["kind"], covers: string[], issuer?: string): Evidence => ({ hash: H(name), kind, covers, issuer });
const base = (records: LedgerRecord[], evidence: Evidence[] = []) => ({ records, evidence, sources: [SRC], accounts: ["exchange:1"] });
const P = (over: Partial<SourceOfFundsParams> = {}): SourceOfFundsParams => ({ limitNokOre: LIMIT, approvedSources: ["exchange-a"], auditors: ["auditor-1"], ...over });

const records = [
  rec("small", 999_999n, ["v-small"]),
  rec("attested", 2_000_000n, ["att", "v-att"]),
  rec("approved", -3_000_000n, ["appr"]),
  rec("voucher", 4_000_000n, ["v4"]),
  rec("bare", 5_000_000n),
  rec("other-source", 6_000_000n, ["att-x"]),
  rec("unvalued", 7n, [], { valueNokOre: undefined, priceRef: undefined }),
];
const evidence = [
  ev("v-small", "voucher", ["small"]),
  ev("att", "source-attestation", ["attested"], "exchange-a"),
  ev("v-att", "voucher", ["attested"]),
  ev("appr", "auditor-approval", ["approved"], "auditor-1"),
  ev("v4", "voucher", ["voucher"]),
  ev("att-x", "source-attestation", ["other-source"], "exchange-b"),
];

const run = (p: SourceOfFundsParams, recs = records, evs = evidence) => {
  const out = sourceOfFundsReview(base(recs, evs), p);
  assert.equal(out.result.valid, true, JSON.stringify(out.result, (_, v) => (typeof v === "bigint" ? String(v) : v)));
  return out as { result: Extract<typeof out.result, { valid: true }>; summary: NonNullable<typeof out.summary> };
};
const tierOf = (s: ReturnType<typeof run>["summary"], id: string) => s.rows.find((r) => r.recordId === id)?.tier;

test("source of funds: each movement at or above the limit is graded by the strongest evidence that counts", () => {
  const { result, summary } = run(P());
  assert.equal(result.report.packs[0]!.id, "source-of-funds");
  assert.equal(summary.recordsExamined, 7);
  assert.equal(tierOf(summary, "small"), undefined); // below the limit: not a finding
  assert.equal(tierOf(summary, "attested"), "approved-source"); // attestation beats its voucher
  assert.equal(tierOf(summary, "approved"), "auditor-approval");
  assert.equal(tierOf(summary, "voucher"), "voucher-not-accepted");
  assert.equal(tierOf(summary, "bare"), "none");
  assert.equal(tierOf(summary, "other-source"), "none"); // issuer not on the approved list
  assert.equal(tierOf(summary, "unvalued"), "unvalued");
  assert.equal(summary.covered, false);
  assert.deepEqual(summary.counts, { "approved-source": 1, "auditor-approval": 1, voucher: 0, "voucher-not-accepted": 1, none: 2, unvalued: 1 });
});

test("source of funds: vouchers count only when the verifier says so", () => {
  const { summary } = run(P({ acceptVouchers: true }));
  assert.equal(tierOf(summary, "voucher"), "voucher");
  assert.equal(tierOf(summary, "attested"), "approved-source");
  assert.equal(tierOf(summary, "bare"), "none");
});

test("source of funds: covered when every movement at or above the limit is explained", () => {
  const recs = [rec("a", 2_000_000n, ["att-a"]), rec("b", 500n)];
  const { result, summary } = run(P(), recs, [ev("att-a", "source-attestation", ["a"], "exchange-a")]);
  assert.equal(summary.covered, true);
  assert.equal(result.report.clean, true);
  assert.equal(result.report.packs[0]!.outcome, "explained");
});

test("source of funds: an unvalued movement is never covered, even when an accepted voucher names it", () => {
  const recs = [rec("a", 2_000_000n, ["att-a"]), rec("u", 7n, ["v-u"], { valueNokOre: undefined, priceRef: undefined })];
  const { result, summary } = run(P({ acceptVouchers: true }), recs, [ev("att-a", "source-attestation", ["a"], "exchange-a"), ev("v-u", "voucher", ["u"])]);
  assert.equal(result.report.packs[0]!.outcome, "explained"); // the engine explains it by the voucher
  assert.equal(summary.counts.unvalued, 1);
  assert.equal(summary.covered, false); // but the source-of-funds answer does not count it
});

test("source of funds: direction in leaves outflows out", () => {
  const { summary } = run(P({ direction: "in" }));
  assert.equal(tierOf(summary, "approved"), undefined); // the outflow
  assert.equal(tierOf(summary, "attested"), "approved-source");
});

test("source of funds: empty lists accept nothing, and malformed parameters are refused", () => {
  const { summary } = run(P({ approvedSources: [], auditors: [] }));
  assert.equal(tierOf(summary, "attested"), "voucher-not-accepted"); // its own voucher still names it
  assert.equal(tierOf(summary, "approved"), "none");
  assert.deepEqual(sourceOfFundsPolicy(P({ approvedSources: [], auditors: [] })).accepts, []);
  assert.throws(() => sourceOfFundsPolicy(P({ approvedSources: ["a", "a"] })), /duplicates/);
  assert.throws(() => sourceOfFundsPolicy(P({ auditors: [""] })), /non-empty/);
  const bad = sourceOfFundsReview(base(records, evidence), P({ limitNokOre: 0n }));
  assert.equal(bad.result.valid, false);
  assert.equal(bad.summary, undefined);
});

test("source of funds: the summary is recomputed from the report alone, after a round trip through JSON", () => {
  const { result, summary } = run(P());
  const back = fromJson(toJson(result.report)) as Report;
  assert.equal(reportHash(back), result.packageHash);
  assert.deepEqual(summarizeSourceOfFunds(back, result.packageHash), summary);
  const tampered = fromJson(toJson(result.report)) as Report;
  tampered.packs[0]!.findings[0]!.explainedBy = [];
  assert.notEqual(reportHash(tampered), result.packageHash);
});

const exported = (over: Record<string, unknown> = {}) => toJson({
  formatVersion: REVIEW_INPUT_FORMAT,
  meta: { producer: "business20", exportVersion: "b20.ce.review-input.v1", periodFrom: T0, periodTo: T0 + 86_400n, entity: "999999999" },
  records, evidence, sources: [SRC], accounts: ["exchange:1"], ...over,
});

test("an exported input file is read and reviewed", () => {
  const { meta, input } = parseReviewInput(exported());
  assert.equal(meta.producer, "business20");
  const out = sourceOfFundsReview(input, P());
  assert.equal(out.result.valid, true);
  assert.equal(out.summary!.packageHash, run(P()).result.packageHash);
});

test("an exported input file with floats, a wrong format or records outside the period is refused", () => {
  assert.throws(() => parseReviewInput(exported({ formatVersion: "other" })), /formatVersion/);
  const floats = JSON.parse(exported());
  floats.records[0].amount = 1.5;
  assert.throws(() => parseReviewInput(JSON.stringify(floats)), /amount must be a bigint/);
  assert.throws(() => parseReviewInput(exported({ records: [rec("late", 5n, [], { time: T0 + 90_000n })] })), /outside the export period/);
  assert.throws(() => parseReviewInput(exported({ packs: [] })), /unexpected field/);
  assert.throws(() => fromJson('{"x":{"$bigint":"1.5"}}'), /malformed bigint/);
});
