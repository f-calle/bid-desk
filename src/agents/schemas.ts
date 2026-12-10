import { z } from "zod";

// Output contracts for the agents. Every finding carries a citation, and
// citations are checked in code against the page text (see citations.ts).

export const Citation = z.strictObject({
  document_id: z.number().int(),
  page_number: z.number().int().min(1),
  verbatim_quote: z.string().min(12).max(600),
});
export type Citation = z.infer<typeof Citation>;

export const Verdict = z.enum(["GO", "CONDITIONAL_GO", "NO_GO"]);

export const RequirementCategory = z.enum([
  "legal",
  "financiera",
  "tecnica",
  "experiencia",
  "garantia",
  "plazo",
  "otro",
]);

export const VaultEvidence = z.strictObject({
  vault_field: z.string(),
  value_seen: z.string().nullable(),
});

export const HardBlocker = z.strictObject({
  title: z.string(),
  category: RequirementCategory,
  requirement: z.string(),
  why_blocking: z.string(),
  subsanable: z.literal(false),
  vault_evidence: VaultEvidence.nullable(),
  citation: Citation,
});

export const FixableGap = z.strictObject({
  title: z.string(),
  category: RequirementCategory,
  requirement: z.string(),
  action_needed: z.string(),
  fix_by: z.iso.date().nullable(),
  vault_evidence: VaultEvidence.nullable(),
  citation: Citation,
});

export const KeyDate = z.strictObject({
  label: z.string(),
  value: z.string(),
  citation: Citation,
});

export const Guarantee = z.strictObject({
  kind: z.string(),
  terms: z.string(),
  citation: Citation,
});

export const AuditResult = z.strictObject({
  verdict: Verdict,
  fit_score: z.number().int().min(0).max(100),
  summary_es: z.string().max(800),
  legal_regime: z.enum(["Ley 47-25", "Ley 340-06"]),
  hard_blockers: z.array(HardBlocker),
  fixable_gaps: z.array(FixableGap),
  key_dates: z.array(KeyDate),
  guarantees: z.array(Guarantee),
  not_found: z.array(z.string()),
});
export type AuditResult = z.infer<typeof AuditResult>;

export const ClarificationKind = z.enum([
  "ambiguedad",
  "contradiccion",
  "especificacion_restrictiva",
  "marca_sin_equivalente",
  "informacion_faltante",
]);

export const ClarificationQuestion = z.strictObject({
  kind: ClarificationKind,
  issue_summary: z.string(),
  question_es: z.string(),
  legal_basis: z.string().nullable(),
  citations: z.array(Citation).min(1),
});

export const ClarificationDraft = z.strictObject({
  questions: z.array(ClarificationQuestion).max(15),
  questions_deadline: KeyDate.nullable(),
});
export type ClarificationDraft = z.infer<typeof ClarificationDraft>;

// Built by SQL, never by the model.
export const PriceBenchmarkRow = z.strictObject({
  subclase_unspsc: z.string(),
  descripcion_articulo: z.string(),
  unidad_medida: z.string(),
  sample_size: z.number().int(),
  min_unit_price: z.number().nullable(),
  median_unit_price: z.number().nullable(),
  max_unit_price: z.number().nullable(),
  window_months: z.number().int(),
  low_confidence: z.boolean(),
});
export type PriceBenchmarkRow = z.infer<typeof PriceBenchmarkRow>;
