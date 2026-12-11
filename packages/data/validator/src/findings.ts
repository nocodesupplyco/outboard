export type Severity = "error" | "warning";

export interface Finding {
  severity: Severity;
  /** Rule id, e.g. "claims/unknown-ref". */
  rule: string;
  /** Corpus-relative file path the finding is about. */
  file: string;
  /** Block id / JSON path context inside the file, when applicable. */
  path?: string;
  message: string;
}

export function formatFinding(f: Finding): string {
  const where = f.path ? `${f.file} › ${f.path}` : f.file;
  return `${f.severity === "error" ? "✖" : "⚠"} [${f.rule}] ${where}: ${f.message}`;
}

export function countErrors(findings: Finding[]): number {
  return findings.filter((f) => f.severity === "error").length;
}
