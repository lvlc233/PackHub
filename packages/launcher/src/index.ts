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

// 任务书：格式与状态在 kernel（消费侧共用），安装根上的读写与渲染在这里。
export {
  BOOK_STATE_FILE,
  BOOK_HTML_FILE,
  advance as advanceBook,
  booksDir,
  bookView,
  checkEvidence,
  confirm as confirmBook,
  locateBooks,
  pickBook,
  progressOf,
  readState,
  renderHtml,
  renderText,
  resetProgress,
  statePath,
  viewOf,
  writeHtml,
  writeState,
} from './book.ts';
export type { LocatedBook, EvidenceFailure, AdvanceResult } from './book.ts';
export {
  BOOK_API_VERSION,
  BOOK_STATE_API_VERSION,
  parseBook,
  parseBookState,
  emptyBookState,
  currentStage,
  type Book,
  type BookBy,
  type BookEvent,
  type BookEvidence,
  type BookProgress,
  type BookStage,
  type BookStageView,
  type BookStateFile,
  type BookView,
  type StageStatus,
} from '@packhub/kernel';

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
