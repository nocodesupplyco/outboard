export {
  type Fingerprints,
  fingerprint,
  keyIsDistinguishing,
  textFingerprint,
  typedFingerprint,
} from "./fingerprint.js";
export {
  DEFAULT_SIMILARITY_FLOOR,
  type MatchPass,
  type MatchRecord,
  type MatchScope,
  type ReconcileOptions,
  type ReconcileReport,
  type ReconcileResult,
  type RenameRecord,
  type UnresolvedReason,
  type UnresolvedRecord,
  reconcile,
} from "./reconcile.js";
export {
  comparableText,
  diceSimilarity,
  ownText,
  subtreeText,
  tokens,
} from "./similarity.js";
export { type WalkNode, type WalkResult, isContainer, walk } from "./walk.js";
