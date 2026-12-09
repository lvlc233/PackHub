// 作者层的公开入口：加载意图、编译、build、check、import。
// 不在这一层做的事：CLI 参数解析（apps/local）、GUI。

export { parseIntent, loadIntentFile, type LoadedIntent } from './intent.ts';
export { compileIntent, fileNameOf, type CompileOptions, type CompileResult } from './compile.ts';
export {
  materialize,
  materializeTemp,
  build,
  hashText,
  type MaterializeOptions,
  type MaterializeResult,
  type BuildResult,
  type BuildStamp,
} from './build.ts';
export {
  checkPack,
  READ_EVIDENCE,
  type CheckOptions,
  type CheckResult,
  type CheckStatus,
  type HostCheck,
  type Target,
  type TargetResult,
} from './check.ts';
export { importV0, type ImportResult } from './import.ts';
export { planIntent, verifyIntent, type PreviewOptions, type PreviewResult, type VerifyIntentResult } from './preview.ts';
export { updateIntent, type UpdateIntentResult } from './intent-store.ts';
export { newPack, addPart, wirePart, removePart, setEntry, clearEntry, editPart, removeEdit, explainPack, describeEdit, type NewPackOptions, type AddPartOptions, type EditPartOptions, type RemovePartOptions, type SetEntryOptions, type ClearEntryOptions, type RemoveEditOptions, type MutationResult, type ExplainResult } from './scaffold.ts';
export {
  ingest,
  ingestScan,
  inspectSource,
  scanSources,
  detectKind,
  type IngestOptions,
  type IngestProposal,
  type IngestResult,
  type ScanOptions,
} from './ingest.ts';
export { shipPack, type ShipOptions, type ShipResult, type Receipt } from './ship.ts';
export { diffPack, type DiffResult } from './diff.ts';
export { compareV0, type CompareResult } from './compare.ts';
export { IssueList, type AuthorIssue } from './errors.ts';
export {
  AUTHOR_API_VERSION,
  PART_KINDS,
  type CapabilityForm,
  type DocRole,
  type Intent,
  type IntentCheck,
  type IntentCommand,
  type IntentDataDir,
  type IntentExclude,
  type IntentIntegration,
  type IntentPack,
  type IntentPart,
  type IntentPatch,
  type IntentTune,
  type PartKind,
  type ResolvedPart,
} from './types.ts';
