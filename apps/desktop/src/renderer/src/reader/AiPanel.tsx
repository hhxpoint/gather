import type { ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, Settings2, SquareDashed, Trash2 } from 'lucide-react';
import type { AiConversationSummary, AiMessageRecord } from '../../../shared/ipc';
import { splitCitationSegments } from '@gather/core';
import type { SelectionHandoff } from './TranslatePanel';
import { Spinner } from '../components/primitives';
import { errorMessage } from '../lib/errors';
import { useWorkspace } from '../store/workspace';
import type { ParsedStructureCache } from '../../../shared/ipc';

interface AiPanelProps {
  paperId: string;
  paperTitle: string;
  structure: ParsedStructureCache | null;
  handoff: SelectionHandoff | null;
  onJumpPage(pageIndex: number): void;
  onOpenSettings(): void;
}

type ChatMsg = { role: 'user' | 'assistant'; content: string; conversationId?: string };

export function AiPanel(props: AiPanelProps): ReactNode {
  const ws = useWorkspace();
  const { paperId, structure } = props;
  const [config, setConfig] = useState<{ hasApiKey: boolean; safeStorageAvailable: boolean } | null>(null);
  const [conversations, setConversations] = useState<AiConversationSummary[]>([]);
  const [conversationId, setConversationId] = useState<string>('');
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState<{ requestId: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [overview, setOverview] = useState<{ notice: string; groups: Array<{ heading: string; points: Array<{ text: string; pageIndex: number | null }> }> } | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const convRef = useRef('');
  convRef.current = conversationId;

  useEffect(() => {
    void window.gather.ai.getConfig().then(c => {
      setConfig({ hasApiKey: c.hasApiKey, safeStorageAvailable: c.safeStorageAvailable });
    }).catch(() => setConfig({ hasApiKey: false, safeStorageAvailable: false }));
  }, []);

  const loadConversations = useCallback(async () => {
    try {
      const list = await window.gather.ai.conversations(paperId);
      setConversations(list);
    } catch { /* ignore */ }
  }, [paperId]);

  const loadMessages = useCallback(async (cid: string) => {
    if (!cid) return;
    try {
      const rows: AiMessageRecord[] = await window.gather.ai.messages(cid);
      setMessages(rows.map(r => ({ role: r.role === 'assistant' ? 'assistant' : 'user', content: r.content })));
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    void loadConversations();
    setMessages([]);
    setOverview(null);
  }, [paperId, loadConversations]);

  /* local rule-based overview when no key configured */
  useEffect(() => {
    if (!config || config.hasApiKey) return;
    if (overview || overviewLoading) return;
    if (!structure) return;
    setOverviewLoading(true);
    void window.gather.ai.localOverview({
      title: props.paperTitle,
      abstract: structure.abstract,
      keywords: structure.keywords,
      sections: structure.sections,
      keySentences: structure.keySentences,
      captions: structure.captions,
    }).then(o => {
      setOverview({ notice: o.notice, groups: o.groups });
    }).catch(() => setOverview(null)).finally(() => setOverviewLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, structure, overview, overviewLoading]);

  const scrollToListEnd = useCallback(() => {
    requestAnimationFrame(() => {
      const el = listRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }, []);

  const ask = useCallback(async (question: string, opts?: { mode?: 'qa' | 'explain' | 'summary'; selectedText?: string; focusPageIndex?: number }) => {
    if (!question.trim() && !opts?.selectedText) return;
    let cid = convRef.current;
    if (!cid) {
      cid = crypto.randomUUID();
      setConversationId(cid);
      convRef.current = cid;
    }
    const requestId = crypto.randomUUID();
    const history = messages.slice(-8).map(m => ({ role: m.role, content: m.content }));
    setMessages(prev => [...prev, { role: 'user', content: question }]);
    setStreaming({ requestId, text: '' });
    setBusy(true);
    scrollToListEnd();
    try {
      const res = await window.gather.ai.ask({
        requestId,
        paperId,
        conversationId: cid,
        question,
        history,
        mode: opts?.mode ?? 'qa',
        selectedText: opts?.selectedText,
        focusPageIndex: opts?.focusPageIndex,
      });
      setMessages(prev => [...prev, { role: 'assistant', content: res.text }]);
    } catch (err) {
      setMessages(prev => [...prev, { role: 'assistant', content: `（请求失败：${errorMessage(err)}）` }]);
    } finally {
      setStreaming(null);
      setBusy(false);
      void loadConversations();
      void loadMessages(cid);
      scrollToListEnd();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadConversations, loadMessages, messages, paperId, scrollToListEnd]);

  /* streaming chunks */
  useEffect(() => {
    const offChunk = window.gather.ai.onChunk(ev => {
      setStreaming(prev => (prev && prev.requestId === ev.requestId ? { ...prev, text: prev.text + ev.delta } : prev));
      scrollToListEnd();
    });
    const offDone = window.gather.ai.onDone(ev => {
      setStreaming(prev => {
        if (prev && prev.requestId === ev.requestId) {
          setMessages(msgs => [...msgs, { role: 'assistant', content: ev.text }]);
          setBusy(false);
          return null;
        }
        return prev;
      });
    });
    return () => {
      offChunk();
      offDone();
    };
  }, [scrollToListEnd]);

  /* explain handoff */
  useEffect(() => {
    if (!props.handoff || props.handoff.kind !== 'explain') return;
    void ask(`请解释这段选文的含义与上下文：\n\n「${props.handoff.text}」`, {
      mode: 'explain',
      selectedText: props.handoff.text,
      focusPageIndex: props.handoff.pageIndex,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.handoff?.key]);

  const newConversation = (): void => {
    setConversationId('');
    convRef.current = '';
    setMessages([]);
    setStreaming(null);
  };

  const hasKey = config?.hasApiKey === true;

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', gap: 4, alignItems: 'center', padding: '6px 8px', flex: 'none', flexWrap: 'wrap' }}>
        <select
          className="select"
          style={{ flex: 1, minWidth: 100 }}
          value={conversationId}
          onChange={e => {
            setConversationId(e.target.value);
            convRef.current = e.target.value;
            if (e.target.value) void loadMessages(e.target.value);
            else setMessages([]);
          }}
        >
          <option value="">新对话</option>
          {conversations.map(c => <option key={c.conversationId} value={c.conversationId}>{c.title || '未命名对话'}</option>)}
        </select>
        <button className="icon-btn" title="新建对话" onClick={newConversation}><Plus size={15} strokeWidth={1.5} /></button>
        {conversationId ? (
          <button
            className="icon-btn"
            title="删除当前对话"
            onClick={() => {
              void (async () => {
                const ok = await ws.confirm({ title: '删除对话', message: '删除后无法恢复。', confirmLabel: '删除', danger: true });
                if (!ok) return;
                try {
                  await window.gather.ai.deleteConversation(conversationId);
                  newConversation();
                  void loadConversations();
                } catch (err) {
                  ws.toast(errorMessage(err));
                }
              })();
            }}
          >
            <Trash2 size={13} strokeWidth={1.5} />
          </button>
        ) : null}
      </div>

      <div className="rail-panel-scroll fade-edges" ref={listRef} style={{ flex: 1, minHeight: 0 }}>
        {!hasKey ? (
          <div style={{ padding: '8px 8px 0' }}>
            <div className="banner" style={{ marginBottom: 8 }}>
              <span className="grow">未配置 AI 服务，以下为<b>本地规则速览</b>（非大模型生成）。</span>
              <button className="link" onClick={props.onOpenSettings}>
                <Settings2 size={12} strokeWidth={1.5} style={{ verticalAlign: -2 }} /> 去配置
              </button>
            </div>
            {overviewLoading ? <div style={{ padding: 8 }}><Spinner /> 正在生成本地速览…</div> : null}
            {overview ? (
              <>
                <div className="hint-text" style={{ padding: '0 8px 8px' }}>{overview.notice}</div>
                {overview.groups.map((g, gi) => (
                  <div key={gi} style={{ padding: '4px 8px 10px', borderBottom: '1px solid var(--border)' }}>
                    <div style={{ fontWeight: 500, fontSize: 13, color: 'var(--text-1)', marginBottom: 4 }}>{g.heading}</div>
                    {g.points.map((p, pi) => (
                      <button
                        key={pi}
                        className="overview-point"
                        onClick={() => {
                          if (p.pageIndex !== null) props.onJumpPage(p.pageIndex);
                        }}
                      >
                        <span>{p.text}</span>
                        {p.pageIndex !== null ? <span className="pg">P.{p.pageIndex + 1}</span> : null}
                      </button>
                    ))}
                  </div>
                ))}
              </>
            ) : null}
            {!overviewLoading && !overview ? (
              <div className="hint-text" style={{ padding: 8 }}>
                需要解析完成后才能生成本地速览；或在设置里配置 API Key / Ollama 获得完整问答能力。
              </div>
            ) : null}
          </div>
        ) : null}

        {hasKey && messages.length === 0 && !streaming ? (
          <div className="hint-text" style={{ padding: 10 }}>
            试试问：「这篇论文的核心贡献是什么？」「方法 3.2 节在做什么？」；也可以在 PDF 里选中文字点「解释」。
          </div>
        ) : null}

        {messages.map((m, i) => (
          <div key={i} className={`ai-msg ${m.role}`}>
            <div className="role-tag">{m.role === 'user' ? '我' : 'AI'}</div>
            {m.role === 'user' ? (
              <div className="bubble-text">{m.content}</div>
            ) : (
              <div className="reading-prose" style={{ fontSize: 13.5, lineHeight: 1.9 }}>
                {renderCitations(m.content, props.onJumpPage)}
              </div>
            )}
          </div>
        ))}
        {streaming ? (
          <div className="ai-msg assistant">
            <div className="role-tag">AI（生成中…）</div>
            <div className="reading-prose" style={{ fontSize: 13.5, lineHeight: 1.9 }}>
              {renderCitations(streaming.text, props.onJumpPage)}
              <Spinner />
            </div>
          </div>
        ) : null}
      </div>

      {streaming ? (
        <div style={{ padding: '0 8px', flex: 'none' }}>
          <button className="btn small" onClick={() => void window.gather.ai.stop(streaming.requestId)}>
            <SquareDashed size={13} strokeWidth={1.5} /> 停止生成
          </button>
        </div>
      ) : null}

      <div className="ai-input-bar">
        <textarea
          value={input}
          placeholder={hasKey ? '问点什么…（Enter 发送）' : '配置 AI 后可对论文提问'}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              const q = input.trim();
              if (!q) return;
              setInput('');
              void ask(q);
            }
          }}
        />
        <button className="btn" disabled={busy || !input.trim()} onClick={() => {
          const q = input.trim();
          if (!q) return;
          setInput('');
          void ask(q);
        }}>
          发送
        </button>
      </div>
    </div>
  );
}

function renderCitations(text: string, onJumpPage: (pageIndex: number) => void): ReactNode {
  const segments = splitCitationSegments(text);
  return segments.map((seg, i) =>
    seg.type === 'text' ? (
      <span key={i}>{seg.text}</span>
    ) : (
      <button key={i} className="cite-btn" title={`跳到第 ${seg.pageNumber} 页`} onClick={() => onJumpPage(seg.pageIndex)}>
        [p.{seg.pageNumber}]
      </button>
    ),
  );
}
