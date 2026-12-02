/**
 * JSON form of review input and review results (CE-31, CE-36).
 *
 * A bigint is written as `{"$bigint":"n"}`, the same form `canon` uses for hashing, so a report read back from JSON
 * hashes to the same package hash. Plain JSON numbers are refused wherever the engine expects an integer: an exporter
 * must never send an amount as a floating-point number.
 *
 * The input file is what an accounting system exports (Business 20 first). It holds the records, evidence, sources,
 * statements and accounts. The packs, parameters and policy are not in it: they belong to whoever asks the question.
 */
import type { ReviewInput } from "./engine.ts";

export const REVIEW_INPUT_FORMAT = "ce.review-input.v1";

/** JSON text with every bigint as `{"$bigint":"n"}`. */
export function toJson(value: unknown, indent?: number): string {
  return JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? { $bigint: v.toString() } : v), indent);
}

/** Parse JSON text, turning every `{"$bigint":"n"}` back into a bigint. Throws on malformed bigints. */
export function fromJson(text: string): unknown {
  return JSON.parse(text, (_k, v) => {
    if (v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 1 && "$bigint" in v) {
      const s = (v as { $bigint: unknown }).$bigint;
      if (typeof s !== "string" || !/^-?(0|[1-9][0-9]*)$/.test(s)) throw new SyntaxError(`malformed bigint ${JSON.stringify(s)}`);
      return BigInt(s);
    }
    return v;
  });
}

/** What the exporter says about the file. Informational: none of it enters the commitment. */
export interface ExportMeta {
  producer: string; // e.g. "business20"
  exportVersion: string; // the producer's own name for its export, e.g. "b20.ce.review-input.v1"
  periodFrom: bigint; // unix seconds, inclusive
  periodTo: bigint; // unix seconds, exclusive
  entity?: string; // an identifier the producer chooses for the business, e.g. an organisation number
}

export type ExportedInput = Pick<ReviewInput, "records" | "evidence" | "sources" | "statements" | "accounts">;

const BIGINT_RECORD_FIELDS = ["time", "amount"] as const;
const BIGINT_STATEMENT_FIELDS = ["from", "to", "opening", "closing"] as const;

/**
 * Read an exported input file. Checks the format and that integers are bigints; the engine checks everything else
 * (record shape, hashes, sources, statements) when the review runs, and fails closed there.
 */
export function parseReviewInput(text: string): { meta: ExportMeta; input: ExportedInput } {
  const v = fromJson(text) as Record<string, unknown>;
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Error("the input must be a JSON object");
  if (v.formatVersion !== REVIEW_INPUT_FORMAT) throw new Error(`formatVersion must be ${REVIEW_INPUT_FORMAT}`);
  const allowed = ["formatVersion", "meta", "records", "evidence", "sources", "statements", "accounts"];
  for (const k of Object.keys(v)) if (!allowed.includes(k)) throw new Error(`unexpected field ${k}`);

  const m = v.meta as Record<string, unknown> | undefined;
  if (m === undefined || m === null || typeof m !== "object") throw new Error("meta is required");
  if (typeof m.producer !== "string" || m.producer.length === 0) throw new Error("meta.producer must be text");
  if (typeof m.exportVersion !== "string" || m.exportVersion.length === 0) throw new Error("meta.exportVersion must be text");
  if (typeof m.periodFrom !== "bigint" || typeof m.periodTo !== "bigint" || m.periodTo <= m.periodFrom) throw new Error("meta.periodFrom and periodTo must be bigints with from < to");
  if (m.entity !== undefined && typeof m.entity !== "string") throw new Error("meta.entity must be text");
  const meta: ExportMeta = { producer: m.producer, exportVersion: m.exportVersion, periodFrom: m.periodFrom, periodTo: m.periodTo, entity: m.entity as string | undefined };

  for (const k of ["records", "sources", "accounts"]) if (!Array.isArray(v[k])) throw new Error(`${k} must be a list`);
  for (const k of ["evidence", "statements"]) if (v[k] !== undefined && !Array.isArray(v[k])) throw new Error(`${k} must be a list`);

  const records = v.records as Record<string, unknown>[];
  for (const r of records) {
    for (const f of BIGINT_RECORD_FIELDS) if (typeof r?.[f] !== "bigint") throw new Error(`record ${String(r?.id)}: ${f} must be a bigint`);
    if (r.valueNokOre !== undefined && typeof r.valueNokOre !== "bigint") throw new Error(`record ${String(r.id)}: valueNokOre must be a bigint`);
    if (r.time !== undefined && ((r.time as bigint) < meta.periodFrom || (r.time as bigint) >= meta.periodTo)) throw new Error(`record ${String(r.id)} is dated outside the export period`);
  }
  for (const s of (v.statements ?? []) as Record<string, unknown>[]) {
    for (const f of BIGINT_STATEMENT_FIELDS) if (typeof s?.[f] !== "bigint") throw new Error(`statement ${String(s?.id)}: ${f} must be a bigint`);
  }
  return {
    meta,
    input: {
      records: records as unknown as ExportedInput["records"],
      evidence: v.evidence as ExportedInput["evidence"],
      sources: v.sources as ExportedInput["sources"],
      statements: v.statements as ExportedInput["statements"],
      accounts: v.accounts as string[],
    },
  };
}
