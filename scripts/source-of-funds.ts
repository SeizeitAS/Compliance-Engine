/**
 * Run a source-of-funds review (CE-31) on an exported input file and print the result as JSON.
 *
 *   node scripts/source-of-funds.ts <input.json> <params.json>
 *
 * input.json:  `ce.review-input.v1`, as an accounting system exports it (see src/review/json.ts).
 * params.json: the verifier's parameters, bigints as {"$bigint":"n"}:
 *   { "limitNokOre": {"$bigint":"1000000"}, "direction": "any", "approvedSources": [], "auditors": [], "acceptVouchers": false }
 *
 * Output: { valid, reason?, detail?, packageHash?, inputHash, paramsHash, meta, summary?, report? } with bigints in the
 * same form. Pure and offline: no network, no clock. Exit code 0 when the review ran (clean or not), 1 when it failed.
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { parseReviewInput, fromJson, toJson } from "../src/review/json.ts";
import { sourceOfFundsReview, type SourceOfFundsParams } from "../src/review/sourceOfFunds.ts";

const [inputPath, paramsPath] = process.argv.slice(2);
if (inputPath === undefined || paramsPath === undefined) {
  process.stderr.write("usage: node scripts/source-of-funds.ts <input.json> <params.json>\n");
  process.exit(2);
}
const inputText = readFileSync(inputPath, "utf8");
const paramsText = readFileSync(paramsPath, "utf8");
const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");

const { meta, input } = parseReviewInput(inputText);
const params = fromJson(paramsText) as SourceOfFundsParams;
const { result, summary } = sourceOfFundsReview(input, params);
const out = result.valid
  ? { valid: true, packageHash: result.packageHash, inputHash: sha(inputText), paramsHash: sha(paramsText), meta, summary, report: result.report }
  : { valid: false, reason: result.reason, detail: result.detail, inputHash: sha(inputText), paramsHash: sha(paramsText), meta };
process.stdout.write(toJson(out, 2) + "\n");
process.exitCode = result.valid ? 0 : 1; // not process.exit(): it can cut off output to a pipe or file (seen at 64 KiB)
