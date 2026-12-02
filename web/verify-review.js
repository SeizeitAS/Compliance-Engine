/**
 * Browser verifier for review packages (CE-39). One file, no dependencies, no network.
 *
 * Recomputes, from a published review result and the parameters it was run with:
 *   - the package hash of the report (same rule as `reportHash` in src/review/engine.ts),
 *   - the source-of-funds summary (same rule as `summarizeSourceOfFunds` in src/review/sourceOfFunds.ts),
 *   - the hash of the limit parameters and the explanation policy the parameters imply.
 * It never sees the records. It shows that the report is internally consistent and was produced under the stated
 * parameters; it does not show that the records are complete or true (see the report's own `limits`).
 *
 * Works on the JSON form (bigints as {"$bigint":"n"}), which hashes to the same text as the bigint form.
 * Uses WebCrypto (`globalThis.crypto.subtle`), available in browsers and in Node 22. Tested against the Node
 * reference with shared vectors (test/vectors/source-of-funds-vectors.json, test/verifyReview.test.ts).
 *
 * Usage (ES module):
 *   import { verifySourceOfFunds } from "./verify-review.js";
 *   const out = await verifySourceOfFunds(JSON.parse(resultText), JSON.parse(paramsText));
 *   // out.ok, out.checks: [{ id, ok, detail }], out.summary (recomputed)
 */

export const TAG_PARAMS = "ce.review.params.v1";
export const TAG_REPORT = "ce.review.report.v1";
export const SOURCE_OF_FUNDS_PACK_ID = "source-of-funds";
export const TIERS = ["approved-source", "auditor-approval", "voucher", "voucher-not-accepted", "none", "unvalued"];
const TIER_OF_KIND = { "source-attestation": "approved-source", "auditor-approval": "auditor-approval", voucher: "voucher" };
const RANK = { "source-attestation": 3, "auditor-approval": 2, voucher: 1 };
const enc = new TextEncoder();

const isBigintJson = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 1 && "$bigint" in v;

/** Deterministic text form, as `canon` in src/review/hash.ts, over JSON values ({"$bigint":"n"} for bigints). */
export function canon(v) {
  if (v === null) return "null";
  if (typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
  if (typeof v === "bigint") return `{"$bigint":"${v}"}`;
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new RangeError("only safe integers can be hashed");
    return String(v);
  }
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (typeof v === "object") {
    if (isBigintJson(v) && (typeof v.$bigint !== "string" || !/^-?(0|[1-9][0-9]*)$/.test(v.$bigint))) throw new SyntaxError("malformed bigint");
    return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`;
  }
  throw new TypeError(`cannot hash a value of type ${typeof v}`);
}

function pad32(text) {
  const b = new Uint8Array(32);
  for (let i = 0; i < text.length; i++) b[i] = text.charCodeAt(i) & 0x7f;
  return b;
}
function field(s) {
  const body = enc.encode(s);
  const out = new Uint8Array(4 + body.length);
  new DataView(out.buffer).setUint32(0, body.length, false);
  out.set(body, 4);
  return out;
}
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

async function sha(...parts) {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const all = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { all.set(p, o); o += p.length; }
  return hex(await globalThis.crypto.subtle.digest("SHA-256", all));
}

/** SHA-256 of a text (UTF-8), lowercase hex. For comparing file hashes. */
export async function sha256Text(text) { return hex(await globalThis.crypto.subtle.digest("SHA-256", enc.encode(text))); }
/** The package hash of a report. */
export async function reportHash(report) { return sha(pad32(TAG_REPORT), field(canon(report))); }
/** The hash of a pack's parameters. */
export async function paramsHash(params) { return sha(pad32(TAG_PARAMS), field(canon(params))); }

/** The parameters the source-of-funds pack itself receives (the limit check). */
export function limitParams(p) {
  return p.direction === undefined ? { limitNokOre: p.limitNokOre } : { limitNokOre: p.limitNokOre, direction: p.direction };
}

/** The explanation policy the parameters imply, as the report records it. */
export function policyFor(p) {
  const list = (name, l) => {
    if (!Array.isArray(l) || l.some((s) => typeof s !== "string" || s.length === 0 || s.length > 256)) throw new Error(`${name} must be a list of non-empty text`);
    if (new Set(l).size !== l.length) throw new Error(`${name} has duplicates`);
    return [...l].sort();
  };
  const approvedSources = list("approvedSources", p.approvedSources);
  const auditors = list("auditors", p.auditors);
  const accepts = [];
  if (approvedSources.length > 0) accepts.push("source-attestation");
  if (auditors.length > 0) accepts.push("auditor-approval");
  if (p.acceptVouchers === true) accepts.push("voucher");
  return { accepts: accepts.sort(), issuers: { "source-attestation": approvedSources, "auditor-approval": auditors }, requireVerified: false };
}

/** Grade each finding from the report alone, as summarizeSourceOfFunds. */
export function summarizeSourceOfFunds(report, packageHash) {
  const pack = report.packs.find((x) => x.id === SOURCE_OF_FUNDS_PACK_ID);
  if (pack === undefined) throw new Error("the report has no source-of-funds result");
  const ev = new Map(report.evidence.map((e) => [e.hash, e]));
  const counts = Object.fromEntries(TIERS.map((t) => [t, 0]));
  const rows = [];
  for (const f of pack.findings) {
    let tier;
    if (f.code === "UNVALUED") tier = "unvalued";
    else if (f.explainedBy.length > 0) {
      const kinds = f.explainedBy.map((h) => {
        const e = ev.get(h);
        if (e === undefined) throw new Error(`finding explained by unknown evidence ${h}`);
        return e.kind;
      });
      tier = TIER_OF_KIND[kinds.sort((a, b) => RANK[b] - RANK[a])[0]];
    } else if (report.evidence.some((e) => e.kind === "voucher" && f.recordIds.every((i) => e.covers.includes(i)))) tier = "voucher-not-accepted";
    else tier = "none";
    counts[tier]++;
    for (const recordId of f.recordIds) rows.push({ recordId, code: f.code, tier, explainedBy: f.explainedBy });
  }
  rows.sort((a, b) => (a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0));
  // As the reference: an unvalued finding never counts as covered, even when a voucher explains it.
  return { packageHash, recordsExamined: pack.examined, limitParamsHash: pack.paramsHash, covered: counts.none === 0 && counts["voucher-not-accepted"] === 0 && counts.unvalued === 0, counts, rows };
}

/**
 * Verify a source-of-funds result (the CLI output of scripts/source-of-funds.ts, parsed) against its parameters.
 * Never throws: every problem becomes a failed check.
 */
export async function verifySourceOfFunds(result, params) {
  const checks = [];
  const check = (id, ok, detail = "") => { checks.push({ id, ok: Boolean(ok), detail }); return Boolean(ok); };
  let summary;
  try {
    if (!check("valid", result && result.valid === true && result.report && typeof result.packageHash === "string", "the result must be a valid review with a report")) {
      return { ok: false, checks };
    }
    const report = result.report;
    const ph = await reportHash(report);
    check("package-hash", ph === result.packageHash, `recomputed ${ph}`);
    const packs = report.packs.filter((x) => x.id === SOURCE_OF_FUNDS_PACK_ID);
    check("one-pack", report.packs.length === 1 && packs.length === 1, "the report must hold exactly the source-of-funds pack");
    summary = summarizeSourceOfFunds(report, ph);
    check("summary", result.summary !== undefined && canon(summary) === canon(result.summary), "the published summary must equal the one recomputed from the report");
    const lp = await paramsHash(limitParams(params));
    check("limit-params", packs[0] !== undefined && packs[0].paramsHash === lp, `hash of the limit and direction: ${lp}`);
    check("policy", canon(report.policy) === canon(policyFor(params)), "the report's policy must follow from the parameters");
    check("count", report.commitment && packs[0] !== undefined && packs[0].examined === report.commitment.count, "every committed record was examined");
  } catch (e) {
    check("error", false, String(e && e.message ? e.message : e));
  }
  return { ok: checks.every((c) => c.ok), checks, summary };
}
