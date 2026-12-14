// 入口按模块分组再导出；调用方（cli / start / 测试）只从这里取。
export { instanceLock, withInstanceLock } from './lock.ts';
export { BASELINE, baselineFromState, readBaseline, writeBaseline } from './baseline.ts';
export type { Baseline, BaselineFile } from './baseline.ts';
export { nowIso } from './time.ts';

export { API_VERSION, RECORD, readRecord, readRecordResult, recordFile } from './records.ts';
export type { InstanceRecord, InstanceStatus, RecordRead } from './records.ts';

export { writeInstance } from './recordWrite.ts';

export { quarantineInstance, failInstance } from './quarantine.ts';

export {
  activeMapPath,
  findInstanceByRoot,
  listInstances,
  readActiveMap,
  readInstance,
  requireInstance,
  scanInstances,
  writeActiveMap,
} from './catalog.ts';
export type { InstanceScan } from './catalog.ts';

// assertNameFree / assertHarness 是 create 与 migrate 的包内共用实现，定义在 validators.ts，不对外导出。
export { adoptInstance, createInstance, defaultHomeName, packSlug, seedHome } from './create.ts';
export type { AdoptOptions, CreateInstanceOptions } from './create.ts';

export { removeInstance } from './remove.ts';
export type { RemoveOptions, RemoveResult } from './remove.ts';

export { rebaselineInstance, updateInstance } from './update.ts';
export type { UpdateInstanceResult } from './update.ts';

// 任务书：纯逻辑与渲染契约都在这里，harness 插件将来只读 BookView。
export {
  BOOK_API_VERSION,
  BOOK_STATE_API_VERSION,
  BOOK_PART_NAME,
  BOOK_STATE_FILE,
  BOOK_HTML_FILE,
  advance as advanceBook,
  bookView,
  checkEvidence,
  currentStage,
  emptyState,
  findBookFile,
  parseBook,
  parseState,
  readBook,
  readState,
  renderHtml,
  renderText,
  statePath,
  writeHtml,
  writeState,
} from './book.ts';
export type {
  Book,
  BookEvent,
  BookEvidence,
  BookStage,
  BookState,
  BookView,
  EvidenceFailure,
  AdvanceResult,
  StageStatus,
} from './book.ts';

// 工具依赖与个人配置：包只声明需要什么，值只写工具原生路径。
export {
  TOOL_MANIFEST_NAME,
  TOOL_STATE_API_VERSION,
  expandHome,
  findToolFile,
  inspectTool,
  readToolManifest,
  renderToolStatus,
  writeConfigValues,
} from './tool.ts';
export type {
  ToolDecl,
  ToolField,
  ToolManifest,
  ToolStatus,
  FieldStatus,
  FieldState,
} from './tool.ts';

export { cloneInstance, migrateInstance, renameInstance } from './migrate.ts';
export type { MigrateOptions, MigrateResult } from './migrate.ts';

export { exportTemplate, readTemplate, writeTemplate } from './template.ts';
export type { InstanceTemplate } from './template.ts';
