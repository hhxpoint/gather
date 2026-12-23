import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { replaceFileAtomicallySync } from './atomic-write';

export interface SavedTabDescriptor {
  id: string;
  kind: 'library' | 'paper' | 'settings';
  paperId?: string;
  title?: string;
  pinned?: boolean;
}

export interface SavedSessionTabs {
  tabs: SavedTabDescriptor[];
  activeIndex: number;
  updatedAt: string;
}

export interface BootstrapConfig {
  version: 1;
  libraryRootOverride: string | null;
  allowCloudLibrary: boolean;
  importMode: 'managed' | 'linked';
  sessionTabs: SavedSessionTabs | null;
}

export const DEFAULT_BOOTSTRAP_CONFIG: BootstrapConfig = {
  version: 1,
  libraryRootOverride: null,
  allowCloudLibrary: false,
  importMode: 'managed',
  sessionTabs: null,
};

export function bootstrapConfigPath(userDataDir: string): string {
  return join(userDataDir, 'app-settings.json');
}

function cleanPath(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!t || t.length > 1024 || t.includes('\0')) return null;
  return t;
}

function sanitizeSessionTabs(v: unknown): SavedSessionTabs | null {
  if (!v || typeof v !== 'object') return null;
  const raw = v as { tabs?: unknown; activeIndex?: unknown; updatedAt?: unknown };
  if (!Array.isArray(raw.tabs)) return null;
  const tabs: SavedTabDescriptor[] = [];
  for (const item of raw.tabs.slice(0, 200)) {
    if (!item || typeof item !== 'object') continue;
    const t = item as Record<string, unknown>;
    if (t.kind !== 'library' && t.kind !== 'paper' && t.kind !== 'settings') continue;
    if (typeof t.id !== 'string' || !t.id) continue;
    tabs.push({
      id: t.id.slice(0, 128),
      kind: t.kind,
      paperId: typeof t.paperId === 'string' ? t.paperId.slice(0, 128) : undefined,
      title: typeof t.title === 'string' ? t.title.slice(0, 300) : undefined,
      pinned: t.pinned === true,
    });
  }
  if (!tabs.length) return null;
  const ai = typeof raw.activeIndex === 'number' && Number.isInteger(raw.activeIndex) ? raw.activeIndex : 0;
  return {
    tabs,
    activeIndex: Math.min(tabs.length - 1, Math.max(0, ai)),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

export function loadBootstrapConfig(userDataDir: string): BootstrapConfig {
  const path = bootstrapConfigPath(userDataDir);
  if (!existsSync(path)) return { ...DEFAULT_BOOTSTRAP_CONFIG };
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_BOOTSTRAP_CONFIG };
    return {
      version: 1,
      libraryRootOverride: cleanPath(raw.libraryRootOverride),
      allowCloudLibrary: raw.allowCloudLibrary === true,
      importMode: raw.importMode === 'linked' ? 'linked' : 'managed',
      sessionTabs: sanitizeSessionTabs(raw.sessionTabs),
    };
  } catch {
    return { ...DEFAULT_BOOTSTRAP_CONFIG };
  }
}

export function saveBootstrapConfig(userDataDir: string, config: BootstrapConfig): void {
  mkdirSync(userDataDir, { recursive: true });
  const clean: BootstrapConfig = {
    version: 1,
    libraryRootOverride: cleanPath(config.libraryRootOverride),
    allowCloudLibrary: config.allowCloudLibrary === true,
    importMode: config.importMode === 'linked' ? 'linked' : 'managed',
    sessionTabs: sanitizeSessionTabs(config.sessionTabs),
  };
  replaceFileAtomicallySync(bootstrapConfigPath(userDataDir), `${JSON.stringify(clean, null, 2)}\n`);
}
