/**
 * Source-of-funds review (CE-31, `docs/source-of-funds.md`).
 *
 * Question: is every movement at or above a limit covered by documentation, and by what kind? The answer is graded,
 * strongest first: an attestation from an approved source, an approval from a named auditor, a voucher in the
 * business's own books. Which of these count is the verifier's decision (usually the bank), supplied as parameters.
 *
 * This is a profile on top of the review engine: one pack (`source-of-funds`, the reporting-limit check) plus an
 * explanation policy built from the parameters. The summary is computed from the report alone, so anyone holding the
 * report (and its package hash) can recompute it without the records.
 *
 * Limits, as in the design note: it shows that a defined control was carried out over a committed set of records. It
 * does not show that the set is complete, that a source or voucher is genuine, or that the business has not laundered
 * money. Nothing here states a legal limit; the limit is a parameter.
 */
import { review, type EvidenceKind, type ExplainPolicy, type Options, type Report, type Result, type ReviewInput, type RulePack } from "./engine.ts";
import { reportingLimit } from "./packs.ts";
import type { Hash } from "./hash.ts";

export const SOURCE_OF_FUNDS_PACK_ID = "source-of-funds";

/** The reporting-limit check under its own name, so a report says which question it answers. */
export const sourceOfFundsPack: RulePack = {
  id: SOURCE_OF_FUNDS_PACK_ID,
  version: "1.0.0",
  evaluate: (records, params) => reportingLimit.evaluate(records, params),
};

export interface SourceOfFundsParams {
  limitNokOre: bigint; // at or above this value a movement needs coverage
  direction?: "any" | "in" | "out"; // default "any"
  approvedSources: string[]; // issuers whose source attestations count
  auditors: string[]; // issuers whose auditor approvals count
  acceptVouchers?: boolean; // whether the business's own vouchers count. Default false
}

/** Coverage of one movement, strongest first. `voucher-not-accepted`: a voucher names it, but vouchers do not count. */
export type Tier = "approved-source" | "auditor-approval" | "voucher" | "voucher-not-accepted" | "none" | "unvalued";
export const TIERS: Tier[] = ["approved-source", "auditor-approval", "voucher", "voucher-not-accepted", "none", "unvalued"];

const TIER_OF_KIND: Record<EvidenceKind, Tier> = { "source-attestation": "approved-source", "auditor-approval": "auditor-approval", voucher: "voucher" };
const RANK: Record<EvidenceKind, number> = { "source-attestation": 3, "auditor-approval": 2, voucher: 1 };

function issuerList(name: string, list: unknown): string[] {
  if (!Array.isArray(list) || list.some((s) => typeof s !== "string" || s.length === 0 || s.length > 256)) throw new Error(`${name} must be a list of non-empty text`);
  if (new Set(list).size !== list.length) throw new Error(`${name} has duplicates`);
  return [...list].sort();
}

/** The explanation policy for these parameters. Throws on malformed parameters. */
export function sourceOfFundsPolicy(p: SourceOfFundsParams): ExplainPolicy {
  const approvedSources = issuerList("approvedSources", p.approvedSources);
  const auditors = issuerList("auditors", p.auditors);
  if (p.acceptVouchers !== undefined && typeof p.acceptVouchers !== "boolean") throw new Error("acceptVouchers must be true or false");
  const accepts: EvidenceKind[] = [];
  if (approvedSources.length > 0) accepts.push("source-attestation");
  if (auditors.length > 0) accepts.push("auditor-approval");
  if (p.acceptVouchers === true) accepts.push("voucher");
  return { accepts, issuers: { "source-attestation": approvedSources, "auditor-approval": auditors } };
}

export interface SummaryRow { recordId: string; code: string; tier: Tier; explainedBy: Hash[] }
export interface SourceOfFundsSummary {
  packageHash: Hash;
  recordsExamined: number;
  limitParamsHash: Hash;
  covered: boolean; // every finding is explained by evidence that counts, and none is unvalued
  counts: Record<Tier, number>;
  rows: SummaryRow[];
}

/** Review the exported input for source of funds. Same input and parameters, same result. */
export function sourceOfFundsReview(
  input: Pick<ReviewInput, "records" | "evidence" | "sources" | "statements" | "accounts" | "auditor">,
  p: SourceOfFundsParams,
  opts: Options = {},
): { result: Result; summary?: SourceOfFundsSummary } {
  if (typeof p !== "object" || p === null) throw new Error("parameters are required");
  const policy = sourceOfFundsPolicy(p);
  const params = p.direction === undefined ? { limitNokOre: p.limitNokOre } : { limitNokOre: p.limitNokOre, direction: p.direction };
  const result = review({ ...input, packs: [{ pack: sourceOfFundsPack, params }], policy }, opts);
  return result.valid ? { result, summary: summarizeSourceOfFunds(result.report, result.packageHash) } : { result };
}

/** Grade each finding from the report alone. Throws if the report has no source-of-funds pack. */
export function summarizeSourceOfFunds(report: Report, packageHash: Hash): SourceOfFundsSummary {
  const pack = report.packs.find((x) => x.id === SOURCE_OF_FUNDS_PACK_ID);
  if (pack === undefined) throw new Error("the report has no source-of-funds result");
  const ev = new Map(report.evidence.map((e) => [e.hash, e]));
  const counts = Object.fromEntries(TIERS.map((t) => [t, 0])) as Record<Tier, number>;
  const rows: SummaryRow[] = [];
  for (const f of pack.findings) {
    let tier: Tier;
    if (f.code === "UNVALUED") tier = "unvalued";
    else if (f.explainedBy.length > 0) {
      const best = f.explainedBy.map((h) => ev.get(h)!.kind).sort((a, b) => RANK[b] - RANK[a])[0]!;
      tier = TIER_OF_KIND[best];
    } else if (report.evidence.some((e) => e.kind === "voucher" && f.recordIds.every((i) => e.covers.includes(i)))) tier = "voucher-not-accepted";
    else tier = "none";
    counts[tier]++;
    for (const recordId of f.recordIds) rows.push({ recordId, code: f.code, tier, explainedBy: f.explainedBy });
  }
  rows.sort((a, b) => (a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0));
  // Not the pack outcome: the engine counts an unvalued finding as explained when a voucher names it, but a movement without
  // a value cannot be compared with the limit, so it never counts as covered here.
  return { packageHash, recordsExamined: pack.examined, limitParamsHash: pack.paramsHash, covered: counts.none === 0 && counts["voucher-not-accepted"] === 0 && counts.unvalued === 0, counts, rows };
}
