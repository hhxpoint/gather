import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import { IPC_CHANNELS, type GatherApi, type IpcEnvelope } from '../shared/ipc';

async function invoke<T>(channel: string, payload?: unknown): Promise<T> {
  const res = (payload === undefined
    ? await ipcRenderer.invoke(channel)
    : await ipcRenderer.invoke(channel, payload)) as IpcEnvelope<T>;
  if (res && res.ok) return res.data;
  const message = res && !res.ok ? res.error.message : '操作失败，请重试。';
  const err = new Error(message) as Error & { code?: string; current?: unknown };
  if (res && !res.ok) {
    err.code = res.error.code;
    err.current = res.error.current;
  } else {
    err.code = 'INTERNAL';
  }
  throw err;
}

function on<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api: GatherApi = {
  app: {
    bootstrap: () => invoke(IPC_CHANNELS.bootstrap),
    newWindow: opts => invoke(IPC_CHANNELS.newWindow, opts ?? {}),
    closeWindow: () => invoke(IPC_CHANNELS.closeWindow),
    setImportMode: mode => invoke(IPC_CHANNELS.setImportMode, { mode }),
    saveSessionTabs: session => invoke(IPC_CHANNELS.saveSessionTabs, { session }),
    onMenuAction: cb => on<string>(IPC_CHANNELS.menuAction, cb),
    onDeepLink: cb => on(IPC_CHANNELS.deepLink, cb),
    onOpenPapers: cb => on(IPC_CHANNELS.openPapers, cb),
    onLibraryRootChanged: cb => on<string>(IPC_CHANNELS.libraryRootChanged, cb),
  },
  library: {
    search: opts => invoke(IPC_CHANNELS.search, { opts }),
    getPaper: id => invoke(IPC_CHANNELS.getPaper, { id }),
    listPapersByIds: ids => invoke(IPC_CHANNELS.listPapersByIds, { ids }),
    createPaper: input => {
      const { digest, collectionIds, tags, starred, ...meta } = input;
      return invoke(IPC_CHANNELS.createPaper, { input: meta, digest, collectionIds, tags, starred });
    },
    updatePaper: (id, patch, expectedVersion) => invoke(IPC_CHANNELS.updatePaper, { id, patch, expectedVersion }),
    softDelete: ids => invoke(IPC_CHANNELS.softDelete, { ids }),
    restoreTrash: ids => invoke(IPC_CHANNELS.restoreTrash, { ids }),
    permanentDelete: (ids, confirmed) => invoke(IPC_CHANNELS.permanentDelete, { ids, confirmed }),
    undo: batchId => invoke(IPC_CHANNELS.undo, { batchId }),
    undoState: () => invoke(IPC_CHANNELS.undoState),
    stats: () => invoke(IPC_CHANNELS.stats),
    resolvePaperId: id => invoke(IPC_CHANNELS.resolvePaperId, { id }),
    importPaths: (paths, opts) => invoke(IPC_CHANNELS.importPaths, { paths, opts }),
    importDialog: opts => invoke(IPC_CHANNELS.importDialog, { opts }),
    importFolderDialog: opts => invoke(IPC_CHANNELS.importFolderDialog, { opts }),
    importText: (text, format, opts) => invoke(IPC_CHANNELS.importText, { text, format, opts }),
    importTextDialog: opts => invoke(IPC_CHANNELS.importTextDialog, { opts }),
    importCandidate: (candidate, opts) => {
      const { downloadPdf, ...rest } = opts ?? {};
      return invoke(IPC_CHANNELS.importCandidate, { candidate, downloadPdf, opts: rest });
    },
    exportFormats: (paperIds, format) => invoke(IPC_CHANNELS.exportFormats, { paperIds, format }),
    saveTextFile: (content, defaultName, filters) => invoke(IPC_CHANNELS.saveTextFile, { content, defaultName, filters }),
    saveParsedStructure: (paperId, input) => invoke(IPC_CHANNELS.saveParsedStructure, { paperId, ...input }),
    onLibraryChanged: cb => on(IPC_CHANNELS.libraryChanged, cb),
  },
  pdf: {
    source: paperId => invoke(IPC_CHANNELS.pdfSource, { paperId }),
    repair: paperId => invoke(IPC_CHANNELS.pdfRepair, { paperId }),
    loadStructure: digest => invoke(IPC_CHANNELS.pdfLoadStructure, { digest }),
    saveStructure: (digest, structure, sourceSize) => invoke(IPC_CHANNELS.pdfSaveStructure, { digest, structure, sourceSize }),
  },
  annotations: {
    list: paperId => invoke(IPC_CHANNELS.annList, { paperId }),
    create: (paperId, input) => invoke(IPC_CHANNELS.annCreate, { paperId, input }),
    update: (id, patch, expectedVersion) => invoke(IPC_CHANNELS.annUpdate, { id, patch, expectedVersion }),
    remove: ids => invoke(IPC_CHANNELS.annDelete, { ids }),
    restore: ids => invoke(IPC_CHANNELS.annRestore, { ids }),
    deepLinkTarget: (annotationId, requestedPaperId) => invoke(IPC_CHANNELS.annDeepLinkTarget, { annotationId, requestedPaperId }),
  },
  notes: {
    read: paperId => invoke(IPC_CHANNELS.noteRead, { paperId }),
    write: (paperId, content, expectedNoteVersion) => invoke(IPC_CHANNELS.noteWrite, { paperId, content, expectedNoteVersion }),
    exportMarkdown: (paperId, content) => invoke(IPC_CHANNELS.noteExportMarkdown, { paperId, content }),
    reveal: paperId => invoke(IPC_CHANNELS.noteReveal, { paperId }),
    onExternalChange: cb => on(IPC_CHANNELS.noteExternalChange, cb),
  },
  reading: {
    get: paperId => invoke(IPC_CHANNELS.readingGet, { paperId }),
    save: (paperId, state) => invoke(IPC_CHANNELS.readingSave, { paperId, state }),
  },
  collections: {
    list: withCounts => invoke(IPC_CHANNELS.listCollections, { withCounts }),
    create: input => invoke(IPC_CHANNELS.createCollection, input),
    update: (id, patch) => invoke(IPC_CHANNELS.updateCollection, { id, patch }),
    remove: id => invoke(IPC_CHANNELS.deleteCollection, { id }),
    addPapers: (paperIds, collectionIds) => invoke(IPC_CHANNELS.addToCollections, { paperIds, collectionIds }),
    removePapers: (paperIds, collectionIds) => invoke(IPC_CHANNELS.removeFromCollections, { paperIds, collectionIds }),
  },
  tags: {
    list: () => invoke(IPC_CHANNELS.listTags),
    selector: filter => invoke(IPC_CHANNELS.tagSelector, { filter }),
    add: (paperIds, tagNames) => invoke(IPC_CHANNELS.addTags, { paperIds, tagNames }),
    remove: (paperIds, tagIds) => invoke(IPC_CHANNELS.removeTags, { paperIds, tagIds }),
    setColor: (tagId, color) => invoke(IPC_CHANNELS.setTagColor, { tagId, color }),
    rename: (tagId, name) => invoke(IPC_CHANNELS.renameTag, { tagId, name }),
    removeTag: tagId => invoke(IPC_CHANNELS.deleteTag, { tagId }),
  },
  duplicates: {
    find: () => invoke(IPC_CHANNELS.findDuplicates),
    merge: (targetId, sourceIds) => invoke(IPC_CHANNELS.mergePapers, { targetId, sourceIds }),
  },
  cite: {
    preview: (paperIds, style) => invoke(IPC_CHANNELS.citePreview, { paperIds, style }),
    copy: opts => invoke(IPC_CHANNELS.citeCopy, opts),
  },
  meta: {
    lookup: (query, opts) => invoke(IPC_CHANNELS.metaLookup, { query, type: opts?.type }),
    lookupForPaper: paperId => invoke(IPC_CHANNELS.metaLookupForPaper, { paperId }),
    applyCandidate: (paperId, candidate, opts) => invoke(IPC_CHANNELS.metaApplyCandidate, {
      paperId,
      candidate,
      downloadPdf: opts?.downloadPdf,
      expectedVersion: opts?.expectedVersion,
    }),
    downloadPdf: (paperId, url) => invoke(IPC_CHANNELS.metaDownloadPdf, { paperId, url }),
    attachPdfDialog: paperId => invoke(IPC_CHANNELS.metaAttachPdfDialog, { paperId }),
    onDownloadProgress: cb => on(IPC_CHANNELS.metaDownloadProgress, cb),
  },
  translate: {
    translate: input => invoke(IPC_CHANNELS.trTranslate, input),
    cancel: requestId => invoke(IPC_CHANNELS.trCancel, { requestId }),
    translateBlocks: input => invoke(IPC_CHANNELS.trBlocks, input),
    cancelBlocks: requestId => invoke(IPC_CHANNELS.trBlocksCancel, { requestId }),
    onBlockDelta: cb => on(IPC_CHANNELS.trBlocksDelta, cb),
    onBlockDone: cb => on(IPC_CHANNELS.trBlocksDone, cb),
  },
  ai: {
    getConfig: () => invoke(IPC_CHANNELS.aiConfig),
    saveConfig: input => invoke(IPC_CHANNELS.aiSaveConfig, input),
    testConnection: input => invoke(IPC_CHANNELS.aiTestConnection, input ?? {}),
    localOverview: input => invoke(IPC_CHANNELS.aiLocalOverview, input),
    ask: input => invoke(IPC_CHANNELS.aiAsk, input),
    stop: requestId => invoke(IPC_CHANNELS.aiStop, { requestId }),
    conversations: paperId => invoke(IPC_CHANNELS.aiConversations, { paperId }),
    messages: conversationId => invoke(IPC_CHANNELS.aiMessages, { conversationId }),
    deleteConversation: conversationId => invoke(IPC_CHANNELS.aiDeleteConversation, { conversationId }),
    onChunk: cb => on(IPC_CHANNELS.aiChunk, cb),
    onDone: cb => on(IPC_CHANNELS.aiDone, cb),
  },
  settings: {
    get: key => invoke(IPC_CHANNELS.settingsGet, { key }),
    getMany: keys => invoke(IPC_CHANNELS.settingsGetMany, { keys }),
    set: (key, value) => invoke(IPC_CHANNELS.settingsSet, { key, value }),
    delete: key => invoke(IPC_CHANNELS.settingsDelete, { key }),
    setLibraryRoot: (newPath, allowCloudLibrary) => invoke(IPC_CHANNELS.setLibraryRoot, { newPath, allowCloudLibrary }),
    pickLibraryRoot: () => invoke(IPC_CHANNELS.pickLibraryRoot),
    onSettingsChanged: cb => on(IPC_CHANNELS.settingsChanged, cb),
  },
  shell: {
    openExternal: url => invoke(IPC_CHANNELS.openExternal, { url }),
  },
  files: {
    getPathForFile: file => webUtils.getPathForFile(file),
  },
};

contextBridge.exposeInMainWorld('gather', api);

export type { GatherApi } from '../shared/ipc';
