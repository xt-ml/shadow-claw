export type OkfDiagnosticSeverity = "error" | "warning";

export interface OkfSourceRef {
  resource?: string;
  id?: string;
  title?: string;
  last_modified?: string;
  [key: string]: unknown;
}

export interface OkfGeneratedMeta {
  by?: string;
  at?: string;
  [key: string]: unknown;
}

export interface OkfVerifiedEntry {
  by?: string;
  at?: string;
  [key: string]: unknown;
}

export interface OkfBundleMeta {
  okf_version?: string;
  title?: string;
  description?: string;
  license?: string;
  [key: string]: unknown;
}

export interface OkfConceptFrontmatter {
  type: string;
  title?: string;
  description?: string;
  resource?: string;
  tags?: string[];
  sources?: OkfSourceRef[];
  generated?: OkfGeneratedMeta;
  verified?: OkfVerifiedEntry[];
  status?: string;
  stale_after?: string;
  [key: string]: unknown;
}

export interface OkfLinkRef {
  raw: string;
  targetPath: string | null;
  targetConceptId: string | null;
  anchor?: string;
  isExternal: boolean;
  isTraversal: boolean;
}

export interface OkfConceptRecord {
  id: string;
  bundleId: string;
  path: string;
  relativePath: string;
  type: string;
  title: string;
  description?: string;
  tags: string[];
  status?: string;
  staleAfter?: string;
  isStale: boolean;
  frontmatter: OkfConceptFrontmatter;
  body: string;
  links: OkfLinkRef[];
  groupId?: string;
}

export interface OkfBundleRecord {
  id: string;
  rootPath: string;
  okfVersion?: string;
  title?: string;
  description?: string;
  license?: string;
  hasIndex: boolean;
  hasLog: boolean;
  indexContent?: string;
  logContent?: string;
  concepts: OkfConceptRecord[];
  groupId?: string;
}

export interface OkfDiagnostic {
  severity: OkfDiagnosticSeverity;
  code: string;
  path: string;
  message: string;
}

export interface OkfBundleConfigEntry {
  id?: string;
  path: string;
}

export interface OkfDiscoveryResult {
  bundles: OkfBundleRecord[];
  diagnostics: OkfDiagnostic[];
}

export interface OkfValidationResult {
  valid: boolean;
  bundle: OkfBundleRecord;
  diagnostics: OkfDiagnostic[];
  staleConcepts: OkfConceptRecord[];
}
