export type ShortcutScope = 'overlay' | 'reader' | 'library' | 'global';

export interface ShortcutDef {
  id: string;
  combo: string;
  scope: ShortcutScope;
  group: string;
  description: string;
  allowInInput?: boolean;
  /** Handled by native application menu accelerator; ignored by renderer keydown. */
  menuOwned?: boolean;
}

export interface KeyEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  target?: unknown;
}

const NAMED_KEYS: Record<string, string> = {
  ' ': 'Space',
  Spacebar: 'Space',
  Escape: 'Escape',
  Esc: 'Escape',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
};

export function isImeComposing(e: Pick<KeyEventLike, 'isComposing' | 'keyCode' | 'key'>): boolean {
  return e.isComposing === true || e.keyCode === 229 || e.key === 'Process';
}

export function shouldIgnoreEnterAfterComposition(key: string, nowMs: number, lastCompositionEndMs: number): boolean {
  return key === 'Enter' && lastCompositionEndMs > 0 && nowMs - lastCompositionEndMs >= 0 && nowMs - lastCompositionEndMs < 10;
}

export function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: unknown;
    type?: unknown;
    isContentEditable?: unknown;
    closest?: (sel: string) => unknown;
  };
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = typeof el.type === 'string' ? el.type.toLowerCase() : 'text';
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color'].includes(type);
  }
  if (el.isContentEditable === true) return true;
  if (typeof el.closest === 'function') {
    try {
      if (el.closest('[contenteditable="true"], [contenteditable=""], [role="textbox"], .cm-editor')) return true;
    } catch {
      // Non-DOM mock target.
    }
  }
  return false;
}

export function normalizeCombo(e: KeyEventLike): string {
  const mod = Boolean(e.ctrlKey || e.metaKey);
  const alt = Boolean(e.altKey);
  const shift = Boolean(e.shiftKey);
  let key = e.key;
  if (key === 'Control' || key === 'Meta' || key === 'Alt' || key === 'Shift') return '';
  if (NAMED_KEYS[key]) key = NAMED_KEYS[key];
  else if (key.length === 1) key = key.toUpperCase();
  if (key === '+' && shift) key = '+';
  const parts: string[] = [];
  if (mod) parts.push('Mod');
  if (alt) parts.push('Alt');
  if (shift && key !== '?') parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

export function normalizeComboString(raw: string): string {
  const parts = raw.split('+').map(p => p.trim()).filter(Boolean);
  const out: string[] = [];
  if (parts.some(p => p === 'Mod' || p === 'Ctrl' || p === 'Cmd' || p === 'CmdOrCtrl' || p === 'Control')) out.push('Mod');
  if (parts.some(p => p === 'Alt' || p === 'Option')) out.push('Alt');
  if (parts.some(p => p === 'Shift')) out.push('Shift');
  const mods = new Set(['Mod', 'Ctrl', 'Cmd', 'CmdOrCtrl', 'Control', 'Alt', 'Option', 'Shift']);
  const keys = parts.filter(p => !mods.has(p));
  if (keys.length !== 1) return '';
  let k = keys[0];
  k = NAMED_KEYS[k] ?? (k.length === 1 && k !== '+' ? k.toUpperCase() : k);
  if (k === '?') return [...out.filter(m => m !== 'Shift'), '?'].join('+');
  return [...out, k].join('+');
}

export const SHORTCUT_DEFS: ShortcutDef[] = [
  { id: 'window.new', combo: 'Mod+N', scope: 'global', group: '窗口与标签', description: '新建窗口（共享同一文献库）', menuOwned: true, allowInInput: true },
  { id: 'window.newShift', combo: 'Mod+Shift+N', scope: 'global', group: '窗口与标签', description: '新建窗口', menuOwned: true, allowInInput: true },
  { id: 'tab.new', combo: 'Mod+T', scope: 'global', group: '窗口与标签', description: '打开文库标签页', menuOwned: true },
  { id: 'tab.reopen', combo: 'Mod+Shift+T', scope: 'global', group: '窗口与标签', description: '重新打开刚关闭的标签页', menuOwned: true },
  { id: 'tab.close', combo: 'Mod+W', scope: 'global', group: '窗口与标签', description: '关闭当前标签页', menuOwned: true },
  { id: 'tab.next', combo: 'Ctrl+Tab', scope: 'global', group: '窗口与标签', description: '切换到下一个标签页', allowInInput: true },
  { id: 'tab.prev', combo: 'Ctrl+Shift+Tab', scope: 'global', group: '窗口与标签', description: '切换到上一个标签页', allowInInput: true },

  { id: 'palette.open', combo: 'Mod+K', scope: 'global', group: '全局', description: '命令面板 / 快速打开论文', allowInInput: true },
  { id: 'app.search', combo: 'Mod+Shift+F', scope: 'global', group: '全局', description: '聚焦文献库搜索', allowInInput: true },
  { id: 'app.settings', combo: 'Mod+,', scope: 'global', group: '全局', description: '打开设置', allowInInput: true },
  { id: 'app.help', combo: '?', scope: 'global', group: '全局', description: '快捷键速查' },
  { id: 'cite.copyBib', combo: 'Mod+Shift+C', scope: 'global', group: '引用与导出', description: '复制书目引用', allowInInput: true },
  { id: 'cite.copyInText', combo: 'Mod+Shift+A', scope: 'global', group: '引用与导出', description: '复制文内引用' },

  { id: 'overlay.escape', combo: 'Escape', scope: 'overlay', group: '视图', description: '逐层关闭菜单/弹窗/气泡或取消选择', allowInInput: true },
  { id: 'left.toggle', combo: 'Mod+B', scope: 'global', group: '视图', description: '折叠/展开文献库左栏', allowInInput: true },

  { id: 'library.preview', combo: 'Space', scope: 'library', group: '文献库', description: '空格快览所选文献' },
  { id: 'library.open', combo: 'Enter', scope: 'library', group: '文献库', description: '在当前标签打开所选文献' },
  { id: 'library.openNewWindow', combo: 'Shift+Enter', scope: 'library', group: '文献库', description: '在新窗口中打开所选文献' },
  { id: 'library.openSplit', combo: 'Mod+Enter', scope: 'library', group: '文献库', description: '向右分屏对照阅读所选文献' },
  { id: 'library.delete', combo: 'Delete', scope: 'library', group: '文献库', description: '移入回收站（可撤销）' },
  { id: 'library.findLocal', combo: 'Mod+F', scope: 'library', group: '文献库', description: '页内快速筛选条目', allowInInput: true },

  { id: 'reader.find', combo: 'Mod+F', scope: 'reader', group: '阅读器', description: '页内查找', allowInInput: true },
  { id: 'reader.leftSidebar', combo: '[', scope: 'reader', group: '阅读器', description: '开关左侧目录/缩略图栏' },
  { id: 'reader.rightSidebar', combo: ']', scope: 'reader', group: '阅读器', description: '开关右侧笔记/批注栏' },
  { id: 'reader.highlight', combo: 'Alt+1', scope: 'reader', group: '阅读器', description: '将选中文本设为高亮' },
  { id: 'reader.underline', combo: 'Alt+2', scope: 'reader', group: '阅读器', description: '将选中文本设为下划线' },
  { id: 'reader.note', combo: 'Alt+3', scope: 'reader', group: '阅读器', description: '为选中内容添加便签批注' },
  { id: 'reader.area', combo: 'Alt+4', scope: 'reader', group: '阅读器', description: '框选区域批注模式' },
  { id: 'reader.translate', combo: 'T', scope: 'reader', group: '阅读器', description: '翻译选中文本' },

  { id: 'app.undo', combo: 'Mod+Z', scope: 'global', group: '编辑', description: '撤销上一步文献库操作（输入框内为文本撤销）', allowInInput: true },
];

export class ShortcutRegistry {
  private readonly byScopeAndCombo = new Map<string, ShortcutDef>();
  readonly defs: readonly ShortcutDef[];

  constructor(defs: readonly ShortcutDef[] = SHORTCUT_DEFS) {
    for (const def of defs) {
      const norm = normalizeComboString(def.combo);
      if (!norm) throw new Error(`快捷键 ${def.id} 组合键无效：${def.combo}`);
      if (norm === 'Mod+Space') throw new Error(`快捷键 ${def.id} 禁止使用 Ctrl/Cmd+Space（与系统输入法冲突）`);
      const key = `${def.scope}::${norm}`;
      if (this.byScopeAndCombo.has(key)) {
        throw new Error(`快捷键冲突：${def.scope} 作用域下 ${norm} 同时分配给 ${this.byScopeAndCombo.get(key)!.id} 和 ${def.id}`);
      }
      this.byScopeAndCombo.set(key, { ...def, combo: norm });
    }
    this.defs = defs.map(d => this.byScopeAndCombo.get(`${d.scope}::${normalizeComboString(d.combo)}`)!);
  }

  resolve(e: KeyEventLike, activeScopes: ShortcutScope[], opts: { fromMenu?: boolean } = {}): ShortcutDef | null {
    if (!opts.fromMenu && isImeComposing(e)) return null;
    const combo = normalizeCombo(e);
    if (!combo) return null;
    const inInput = isEditableTarget(e.target);
    for (const scope of activeScopes) {
      const def = this.byScopeAndCombo.get(`${scope}::${combo}`);
      if (!def) continue;
      if (!opts.fromMenu && def.menuOwned) continue;
      if (opts.fromMenu && !def.menuOwned) continue;
      if (inInput && !def.allowInInput) continue;
      return def;
    }
    return null;
  }

  byId(id: string): ShortcutDef | null {
    return this.defs.find(d => d.id === id) ?? null;
  }

  grouped(): Array<{ group: string; items: ShortcutDef[] }> {
    const groups = new Map<string, ShortcutDef[]>();
    for (const d of this.defs) {
      const arr = groups.get(d.group) ?? [];
      arr.push(d);
      groups.set(d.group, arr);
    }
    return [...groups.entries()].map(([group, items]) => ({ group, items }));
  }
}

export const shortcutRegistry = new ShortcutRegistry();

export function activeScopesForState(state: { overlayOpen: boolean; activeTabKind: 'library' | 'paper' | 'settings' | 'special' }): ShortcutScope[] {
  const scopes: ShortcutScope[] = [];
  if (state.overlayOpen) scopes.push('overlay');
  if (state.activeTabKind === 'paper') scopes.push('reader');
  if (state.activeTabKind === 'library') scopes.push('library');
  scopes.push('global');
  return scopes;
}
