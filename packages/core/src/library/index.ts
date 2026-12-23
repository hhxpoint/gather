export * from './types';
export { LIBRARY_SCHEMA_VERSION, migrateSchema } from './schema';
export { LibraryStore } from './library-store';
export { migrateLegacyJsonStores, LEGACY_MIGRATION_SETTING_KEY } from './legacy-migration';
export type { LegacyMigrationResult } from './legacy-migration';
export type { AiMessageRecord, AiConversationSummary } from './library-store';
export type { ImportPdfInput, ImportPdfResult } from './store-papers';
export type { MergePapersResult } from './store-merge';
export type { CollectionPatch, TagSelectorFilter } from './store-taxonomy';
export type { LibraryStoreOptions } from './store-core';
export { checkLibraryRootSafety, isCorruptionError } from './store-core';
export { resolveManagedFile, managedRelativePath } from './files';
export {
  buildSnippet,
  snippetSegments,
  detectCloudSyncPath,
  extractIdentifiersFromText,
  normalizeArxivId,
  normalizeDoi,
  normalizeTitleKey,
  splitSearchTerms,
} from './util';
