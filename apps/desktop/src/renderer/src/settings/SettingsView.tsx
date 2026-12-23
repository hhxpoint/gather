import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { FolderOpen, RefreshCw, ShieldCheck } from 'lucide-react';
import { CITATION_STYLE_OPTIONS, type CitationStyleId } from '@gather/core';
import type { AiConfigInfo, TranslateSettings } from '../../../shared/ipc';
import { Segmented, Spinner, Switch } from '../components/primitives';
import { errorMessage } from '../lib/errors';
import { formatBytes } from '../lib/format';
import { useWorkspace } from '../store/workspace';

const DEFAULT_TRANSLATE: TranslateSettings = {
  engine: 'auto',
  targetLang: 'zh-CHS',
  sourceLang: 'auto',
  glossary: {},
  keepOriginalTerms: [],
  customBaseUrl: '',
  customModel: '',
};

const LANGS = [
  ['zh-CHS', '简体中文'],
  ['zh-CHT', '繁体中文'],
  ['en', 'English'],
  ['ja', '日本語'],
] as const;

export function SettingsView(): ReactNode {
  const ws = useWorkspace();
  const [translate, setTranslate] = useState<TranslateSettings>(DEFAULT_TRANSLATE);
  const [ai, setAi] = useState<AiConfigInfo | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [testResult, setTestResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [glossaryDraft, setGlossaryDraft] = useState({ term: '', translation: '' });
  const [keepTermsDraft, setKeepTermsDraft] = useState('');
  const [cloudConfirm, setCloudConfirm] = useState(false);
  const [pendingRoot, setPendingRoot] = useState<string | null>(null);

  useEffect(() => {
    void window.gather.settings.get<TranslateSettings>('translateSettings').then(t => {
      if (t) setTranslate({ ...DEFAULT_TRANSLATE, ...t });
    }).catch(() => undefined);
    void window.gather.ai.getConfig().then(setAi).catch(() => undefined);
  }, []);

  const saveTranslate = (patch: Partial<TranslateSettings>): void => {
    const next = { ...translate, ...patch };
    setTranslate(next);
    void window.gather.settings.set('translateSettings', next).catch(err => ws.toast(errorMessage(err)));
  };

  const saveAi = async (clearKey?: boolean): Promise<void> => {
    if (!ai) return;
    setBusy(true);
    try {
      const next = await window.gather.ai.saveConfig({
        profileId: ai.settings.profileId,
        baseUrl: ai.settings.baseUrl,
        model: ai.settings.model,
        apiKey: apiKey.trim() || undefined,
        clearKey,
      });
      setAi(next);
      setApiKey('');
      setTestResult(null);
      ws.toast(clearKey ? '已清除 API Key' : 'AI 配置已保存');
    } catch (err) {
      ws.toast(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const testConnection = async (): Promise<void> => {
    setBusy(true);
    setTestResult(null);
    try {
      const res = await window.gather.ai.testConnection({
        baseUrl: ai?.settings.baseUrl,
        model: ai?.settings.model,
        apiKey: apiKey.trim() || undefined,
      });
      setTestResult(`连接成功：${res.model} · ${res.latencyMs}ms · ${res.preview}`);
    } catch (err) {
      setTestResult(`连接失败：${errorMessage(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const pickLibraryRoot = async (): Promise<void> => {
    try {
      const { path } = await window.gather.settings.pickLibraryRoot();
      if (!path || path === ws.bootstrap.libraryRoot) return;
      setPendingRoot(path);
      setCloudConfirm(false);
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  };

  const confirmSwitchRoot = async (): Promise<void> => {
    if (!pendingRoot) return;
    try {
      const res = await window.gather.settings.setLibraryRoot(pendingRoot, cloudConfirm);
      ws.toast(`文献库已切换至 ${res.libraryRoot}`);
      setPendingRoot(null);
      setCloudConfirm(false);
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  };

  const glossaryEntries = Object.entries(translate.glossary);

  return (
    <div className="settings-view">
      <div className="settings-inner">
        <h1>设置</h1>
        <div className="settings-sub">Gather {ws.bootstrap.appVersion} · 设置对同一文献库的所有窗口生效。</div>

        <div className="settings-group">
          <h2>外观</h2>
          <div className="setting-row">
            <div>
              <div className="label">主题</div>
              <div className="desc">深色主题会同步窗口边框与托盘提示色。</div>
            </div>
            <Segmented
              value={ws.uiPrefs.theme}
              options={[{ value: 'light', label: '浅色' }, { value: 'dark', label: '深色' }]}
              onChange={v => ws.setUiPrefs({ theme: v })}
            />
          </div>
          <div className="setting-row">
            <div>
              <div className="label">列表密度</div>
              <div className="desc">紧凑行高 32px，舒适行高 56px 并显示两行标题。</div>
            </div>
            <Segmented
              value={ws.uiPrefs.density}
              options={[{ value: 'compact', label: '紧凑' }, { value: 'comfortable', label: '舒适' }]}
              onChange={v => ws.setUiPrefs({ density: v })}
            />
          </div>
          <div className="setting-row">
            <div className="label">默认引用样式</div>
            <select
              className="select"
              value={ws.uiPrefs.citationStyle}
              onChange={e => ws.setUiPrefs({ citationStyle: e.target.value as CitationStyleId })}
            >
              {CITATION_STYLE_OPTIONS.filter(s => s.kind === 'entry').map(s => (
                <option key={s.id} value={s.id}>{s.label}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="settings-group">
          <h2>翻译</h2>
          <div className="setting-row">
            <div className="label">引擎</div>
            <select className="select" value={translate.engine} onChange={e => saveTranslate({ engine: e.target.value as TranslateSettings['engine'] })}>
              <option value="auto">自动（多引擎回退）</option>
              <option value="edge">Edge</option>
              <option value="mymemory">MyMemory</option>
              <option value="openai">OpenAI 兼容（需 API Key）</option>
            </select>
          </div>
          <div className="setting-row">
            <div className="label">目标语言</div>
            <select className="select" value={translate.targetLang} onChange={e => saveTranslate({ targetLang: e.target.value })}>
              {LANGS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
          </div>
          <div className="setting-row">
            <div className="label">源语言</div>
            <select className="select" value={translate.sourceLang} onChange={e => saveTranslate({ sourceLang: e.target.value })}>
              <option value="auto">自动检测</option>
              <option value="en">English</option>
              <option value="ja">日本語</option>
            </select>
          </div>
          {translate.engine === 'openai' ? (
            <div className="setting-col">
              <div className="setting-row">
                <div className="label">自定义端点 Base URL</div>
                <input
                  className="text-input"
                  style={{ width: 260 }}
                  value={translate.customBaseUrl}
                  onChange={e => setTranslate(prev => ({ ...prev, customBaseUrl: e.target.value }))}
                  onBlur={() => saveTranslate({})}
                  placeholder="https://api.deepseek.com/v1"
                />
              </div>
              <div className="setting-row">
                <div className="label">模型</div>
                <input
                  className="text-input"
                  style={{ width: 260 }}
                  value={translate.customModel}
                  onChange={e => setTranslate(prev => ({ ...prev, customModel: e.target.value }))}
                  onBlur={() => saveTranslate({})}
                  placeholder="deepseek-chat"
                />
              </div>
              <div className="hint-text">翻译走 AI 侧配置里保存的 API Key；端点仅支持 http/https 且经过内网地址校验。</div>
            </div>
          ) : null}
          <div className="setting-col">
            <div className="label">术语表（原词 → 译法，翻译时强制替换）</div>
            <div className="kv-list">
              {glossaryEntries.map(([term, tr]) => (
                <div key={term} className="kv-item">
                  <span className="tr-term">{term}</span>
                  <span>→</span>
                  <span style={{ color: 'var(--text-1)' }}>{tr}</span>
                  <button
                    className="icon-btn"
                    title="删除"
                    onClick={() => {
                      const next = { ...translate.glossary };
                      delete next[term];
                      saveTranslate({ glossary: next });
                    }}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
            <div className="glossary-row">
              <input
                className="text-input"
                placeholder="原词，如 Transformer"
                value={glossaryDraft.term}
                onChange={e => setGlossaryDraft(d => ({ ...d, term: e.target.value }))}
              />
              <input
                className="text-input"
                placeholder="译法，如 变换器"
                value={glossaryDraft.translation}
                onChange={e => setGlossaryDraft(d => ({ ...d, translation: e.target.value }))}
              />
              <button
                className="btn"
                onClick={() => {
                  const term = glossaryDraft.term.trim();
                  const tr = glossaryDraft.translation.trim();
                  if (!term || !tr) return;
                  saveTranslate({ glossary: { ...translate.glossary, [term]: tr } });
                  setGlossaryDraft({ term: '', translation: '' });
                }}
              >
                添加
              </button>
            </div>
          </div>
          <div className="setting-col">
            <div className="label">保留原词（不翻译的模型 / 数据集名，每行一个）</div>
            <textarea
              className="textarea"
              style={{ width: '100%', minHeight: 80, fontFamily: 'var(--font-mono)', fontSize: 12 }}
              value={keepTermsDraft.length > 0 ? keepTermsDraft : translate.keepOriginalTerms.join('\n')}
              onChange={e => setKeepTermsDraft(e.target.value)}
              onBlur={() => {
                const list = keepTermsDraft.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
                saveTranslate({ keepOriginalTerms: list });
                setKeepTermsDraft('');
              }}
              placeholder={'BERT\nImageNet\nCIFAR-10'}
            />
          </div>
        </div>

        <div className="settings-group">
          <h2>AI 伴读</h2>
          {ai ? (
            <>
              <div className="setting-row">
                <div className="label">服务商预设</div>
                <select
                  className="select"
                  value={ai.settings.profileId}
                  onChange={e => {
                    const preset = ai.presets.find(p => p.id === e.target.value);
                    setAi({
                      ...ai,
                      settings: {
                        profileId: e.target.value,
                        baseUrl: preset?.baseUrl ?? ai.settings.baseUrl,
                        model: preset?.defaultModel ?? ai.settings.model,
                      },
                    });
                  }}
                >
                  {ai.presets.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
                  <option value="custom">自定义</option>
                </select>
              </div>
              <div className="setting-row">
                <div className="label">Base URL</div>
                <input
                  className="text-input"
                  style={{ width: 300 }}
                  value={ai.settings.baseUrl}
                  onChange={e => setAi({ ...ai, settings: { ...ai.settings, baseUrl: e.target.value } })}
                />
              </div>
              <div className="setting-row">
                <div className="label">模型</div>
                <input
                  className="text-input"
                  style={{ width: 300 }}
                  value={ai.settings.model}
                  onChange={e => setAi({ ...ai, settings: { ...ai.settings, model: e.target.value } })}
                />
              </div>
              <div className="setting-col">
                <div className="label">API Key</div>
                <input
                  className="text-input"
                  type="password"
                  style={{ width: 300 }}
                  value={apiKey}
                  onChange={e => setApiKey(e.target.value)}
                  placeholder={ai.hasApiKey ? '已保存（不回显），输入新值可更换' : '未设置'}
                  autoComplete="off"
                />
                <div className="hint-text">
                  <ShieldCheck size={12} strokeWidth={1.5} style={{ verticalAlign: -2, marginRight: 4 }} />
                  {ws.bootstrap.safeStorageAvailable
                    ? 'Key 使用系统凭据加密后保存在本机数据库，界面不回显明文。'
                    : '当前环境不支持系统级加密存储，请谨慎填写。'}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <button className="btn primary" disabled={busy} onClick={() => void saveAi()}>保存配置</button>
                <button className="btn" disabled={busy} onClick={() => void testConnection()}>测试连接</button>
                {ai.hasApiKey ? <button className="btn ghost" disabled={busy} onClick={() => void saveAi(true)}>清除 Key</button> : null}
              </div>
              {testResult ? <div className="hint-text" style={{ marginTop: 8 }}>{testResult}</div> : null}
            </>
          ) : (
            <div className="hint-text">正在加载 AI 配置…</div>
          )}
        </div>

        <div className="settings-group">
          <h2>存储与文献库</h2>
          <div className="setting-row">
            <div>
              <div className="label">新 PDF 的导入方式</div>
              <div className="desc">管理：复制进文献库统一管理；链接：保留原位置，仅登记路径。</div>
            </div>
            <Segmented
              value={ws.bootstrap.importMode}
              options={[{ value: 'managed', label: '管理' }, { value: 'linked', label: '链接' }]}
              onChange={v => {
                void window.gather.app.setImportMode(v).then(() => {
                  setBootstrapImportMode(v);
                }).catch(err => ws.toast(errorMessage(err)));
              }}
            />
          </div>
          <div className="setting-row">
            <div>
              <div className="label">当前文献库</div>
              <div className="desc" style={{ overflowWrap: 'anywhere' }}>{ws.bootstrap.libraryRoot || ws.bootstrap.defaultLibraryRoot}</div>
              <div className="desc">统计：{ws.stats ? `${ws.stats.activePapers} 篇文献 · ${ws.stats.annotations} 条批注 · 库文件 ${formatBytes(ws.stats.dbSizeBytes)}` : '…'}</div>
            </div>
            <button className="btn" onClick={() => void pickLibraryRoot()}>
              <FolderOpen size={15} strokeWidth={1.5} /> 更改位置…
            </button>
          </div>
          {pendingRoot ? (
            <div className="setting-col">
              <div className="hint-text">将切换文献库到：<span style={{ color: 'var(--text-1)' }}>{pendingRoot}</span></div>
              <label className="kv-item">
                <input
                  type="checkbox"
                  checked={cloudConfirm}
                  onChange={e => setCloudConfirm(e.target.checked)}
                  style={{ accentColor: 'var(--accent)' }}
                />
                我确认该目录位于本地磁盘（网盘同步目录可能导致数据库损坏）
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn" onClick={() => setPendingRoot(null)}>取消</button>
                <button className="btn primary" disabled={!cloudConfirm} onClick={() => void confirmSwitchRoot()}>切换文献库</button>
              </div>
            </div>
          ) : null}
          <div className="setting-row">
            <div>
              <div className="label">导入时自动联网补全元数据</div>
              <div className="desc">关闭后仍可在详情栏手动「检索候选」。</div>
            </div>
            <Switch
              label="自动联网补全元数据"
              on={ws.uiPrefs.autoLookupMetadata}
              onChange={v => ws.setUiPrefs({ autoLookupMetadata: v })}
            />
          </div>
          <div className="setting-row">
            <div>
              <div className="label">全文索引</div>
              <div className="desc">空闲时后台解析未索引的 PDF，用于全文搜索与速览；解析不会修改原文件。</div>
            </div>
            {ws.indexStatus.running ? (
              <button className="btn" onClick={ws.cancelIndexer}>
                取消（{ws.indexStatus.done}/{ws.indexStatus.total}）
              </button>
            ) : (
              <button className="btn" onClick={ws.startIndexer}>
                <RefreshCw size={15} strokeWidth={1.5} /> 立即扫描
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  function setBootstrapImportMode(_mode: 'managed' | 'linked'): void {
    ws.toast('导入方式已更新');
  }
}
