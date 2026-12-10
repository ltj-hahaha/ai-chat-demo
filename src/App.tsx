import { useState, useRef, useEffect } from 'react';
import type { ChangeEvent, KeyboardEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';

type Citation = {
  id: number;
  filename: string;
  snippet?: string;
  page?: number;
};

// rehype-sanitize 白名单：仅额外放行 <cite data-id>，其余 HTML 一律过滤，防止 XSS
const sanitizeSchema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), 'cite'],
  attributes: {
    ...defaultSchema.attributes,
    cite: ['dataId'],
  },
};

type Message = {
  role: 'user' | 'ai';
  content: string;
  citations?: Citation[];
  error?: string;
};

type Conversation = {
  id: string;
  title: string;
  messages: Message[];
  createdAt: number;
  updatedAt: number;
};

const API_BASE = import.meta.env.VITE_API_BASE || 'http://127.0.0.1:8000';
const STORAGE_KEY = 'ai-chat.conversations.v1';

const SUGGESTIONS = [
  '这份文档的核心内容是什么？',
  '文本切分策略如何设置？',
  '为什么选择 bge-m3 向量模型？',
];

/* ============ 会话存储 ============ */

function createConversation(): Conversation {
  const id =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    id,
    title: '新对话',
    messages: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

function loadConversations(): Conversation[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const data = JSON.parse(raw);
    if (!Array.isArray(data)) return [];

    return data
      .filter((c) => c && typeof c.id === 'string' && Array.isArray(c.messages))
      .map((c) => ({
        id: c.id,
        title: typeof c.title === 'string' && c.title ? c.title : '新对话',
        createdAt: typeof c.createdAt === 'number' ? c.createdAt : Date.now(),
        updatedAt: typeof c.updatedAt === 'number' ? c.updatedAt : Date.now(),
        messages: c.messages.filter(
          (m: Message) =>
            m && (m.role === 'user' || m.role === 'ai') && typeof m.content === 'string',
        ),
      }));
  } catch {
    return [];
  }
}

function formatTime(ts: number): string {
  const date = new Date(ts);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }
  return date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}

/* ============ Markdown 渲染 ============ */

const MARKDOWN_COMPONENTS = {
  table({ children }: any) {
    return (
      <div className="table-wrap">
        <table>{children}</table>
      </div>
    );
  },
  code({ className, children, ...props }: any) {
    const match = /language-(\w+)/.exec(className || '');
    const text = String(children).replace(/\n$/, '');
    const isBlock = !!match || text.includes('\n');

    return isBlock ? (
      <div className="code-block">
        <SyntaxHighlighter
          style={oneDark}
          language={match ? match[1] : 'text'}
          PreTag="div"
          customStyle={{ margin: 0, borderRadius: 10, fontSize: 13, padding: 14 }}
          {...props}
        >
          {text}
        </SyntaxHighlighter>
      </div>
    ) : (
      <code className={className} {...props}>
        {children}
      </code>
    );
  },
};

function MarkdownContent({
  content,
  citations,
  onCiteClick,
}: {
  content: string;
  citations: Citation[];
  onCiteClick?: (citation: Citation) => void;
}) {
  const citeMap = new Map<number, Citation>(citations.map((c) => [c.id, c]));

  // 把正文中的 [n] 引用标记替换为可渲染的 <cite> 标签（仅替换真实存在于 citations 中的编号）
  const processed =
    citations.length > 0
      ? content.replace(/\[(\d+)\](?![(:])/g, (match, idStr: string) => {
          const id = Number(idStr);
          if (citeMap.has(id)) return `<cite data-id="${id}">[${id}]</cite>`;
          return match;
        })
      : content;

  const components = {
    ...MARKDOWN_COMPONENTS,
    cite: ({ node }: any) => {
      const id = Number(node?.properties?.dataId);
      const cite = citeMap.get(id);
      return (
        <button
          type="button"
          className="cite-ref"
          title={cite ? `[${id}] ${cite.filename}` : `[${id}]`}
          onClick={cite ? () => onCiteClick?.(cite) : undefined}
        >
          [{id}]
        </button>
      );
    },
  };

  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, [rehypeSanitize, sanitizeSchema]]}
        components={components as any}
      >
        {processed}
      </ReactMarkdown>
    </div>
  );
}

/* ============ 主组件 ============ */

function App() {
  const [conversations, setConversations] = useState<Conversation[]>(() => {
    const loaded = loadConversations();
    return loaded.length ? loaded : [createConversation()];
  });
  const [activeId, setActiveId] = useState<string>(() => conversations[0].id);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [documents, setDocuments] = useState<string[]>([]);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showJump, setShowJump] = useState(false);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [isInterrupted, setIsInterrupted] = useState(false);
  const [citationModal, setCitationModal] = useState<{
    filename: string;
    cites: Citation[];
  } | null>(null);
  const [kbOpen, setKbOpen] = useState(false);
  const [convSearch, setConvSearch] = useState('');

  const abortControllerRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const activeConversation =
    conversations.find((c) => c.id === activeId) ?? conversations[0];
  const messages = activeConversation?.messages ?? [];
  const sortedConversations = [...conversations].sort(
    (a, b) => b.updatedAt - a.updatedAt,
  );

  // 搜索过滤
  const keyword = convSearch.trim().toLowerCase();
  const filteredConversations = keyword
    ? sortedConversations.filter((c) => c.title.toLowerCase().includes(keyword))
    : sortedConversations;

  // 按「今天 / 昨天 / 更早」分组
  const groupedConversations = (() => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterday = new Date(today.getTime() - 86400000);
    const groups: { label: string; items: Conversation[] }[] = [
      { label: '今天', items: [] },
      { label: '昨天', items: [] },
      { label: '更早', items: [] },
    ];
    for (const c of filteredConversations) {
      const d = new Date(c.updatedAt);
      const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
      if (day >= today) groups[0].items.push(c);
      else if (day >= yesterday) groups[1].items.push(c);
      else groups[2].items.push(c);
    }
    return groups.filter((g) => g.items.length > 0);
  })();

  // 1. 持久化会话（轻防抖，流式输出时不至于高频写盘）
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(conversations));
      } catch (error) {
        console.error('保存对话失败', error);
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [conversations]);

  // 2. 新消息时自动滚动（仅当用户停留在底部附近）
  useEffect(() => {
    const el = listRef.current;
    if (!el || !isNearBottom) return;
    el.scrollTop = el.scrollHeight;
    setShowJump(false);
  }, [messages, activeId, isNearBottom]);

  // 3. textarea 高度自适应
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 116)}px`;
  }, [input]);

  // 4. 更新指定会话
  const updateConversation = (
    id: string,
    updater: (conv: Conversation) => Conversation,
  ) => {
    setConversations((prev) =>
      prev.map((c) =>
        c.id === id ? { ...updater(c), updatedAt: Date.now() } : c,
      ),
    );
  };

  // 5. 获取文档列表
  const fetchDocuments = async () => {
    try {
      const res = await fetch(`${API_BASE}/documents`);
      const data = await res.json();
      const list = Array.isArray(data) ? data : [];
      setDocuments(
        list.filter((d: unknown) => typeof d === 'string' && d.trim() !== ''),
      );
    } catch (error) {
      console.error('获取文档列表失败', error);
    }
  };

  useEffect(() => {
    fetchDocuments();
  }, []);

  // 6. 处理文件上传
  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('file', file);

    setUploading(true);
    try {
      const res = await fetch(`${API_BASE}/upload`, {
        method: 'POST',
        body: formData,
      });

      if (!res.ok) throw new Error('上传失败');
      await fetchDocuments();
    } catch (error) {
      console.error(error);
      alert('上传失败，请检查后端控制台报错');
    } finally {
      setUploading(false);
      e.target.value = ''; // 允许重复上传同名文件
    }
  };

  // 7. 追加流式内容到当前会话最后一条消息
  const appendToLast = (chunk: string) => {
    if (!chunk) return;
    updateConversation(activeId, (conv) => {
      if (conv.messages.length === 0) return conv;
      const msgs = conv.messages.slice();
      const last = msgs[msgs.length - 1];
      msgs[msgs.length - 1] = { ...last, content: last.content + chunk };
      return { ...conv, messages: msgs };
    });
  };

  // 7.1 把错误记录到最后一条消息（不写入正文，便于独立展示与重试）
  const setLastError = (message: string) => {
    updateConversation(activeId, (conv) => {
      if (conv.messages.length === 0) return conv;
      const msgs = conv.messages.slice();
      const last = msgs[msgs.length - 1];
      msgs[msgs.length - 1] = { ...last, error: message };
      return { ...conv, messages: msgs };
    });
  };

  const readChatStream = async (response: Response) => {
    if (!response.body) throw new Error('No response body');
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split('\n\n');
      buffer = frames.pop() || '';

      for (const frame of frames) {
        const line = frame.trim();
        if (!line.startsWith('data:')) continue;

        const raw = line.slice(5).trim();
        if (raw === '[DONE]') {
          setIsInterrupted(false);
          setIsLoading(false);
          return;
        }

        try {
          const parsed = JSON.parse(raw);
          if (parsed?.type === 'citations') {
            // 过滤空文件名 / 非法编号的引用，避免出现空白芯片
            const data = (Array.isArray(parsed.data) ? parsed.data : []).filter(
              (c: any) =>
                c &&
                typeof c.id === 'number' &&
                typeof c.filename === 'string' &&
                c.filename.trim() !== '',
            );
            updateConversation(activeId, (conv) => {
              if (conv.messages.length === 0) return conv;
              const msgs = conv.messages.slice();
              const last = msgs[msgs.length - 1];
              if (last && last.role === 'ai') {
                msgs[msgs.length - 1] = { ...last, citations: data };
              }
              return { ...conv, messages: msgs };
            });
            continue;
          }
          if (parsed && typeof parsed.v === 'string') {
            appendToLast(parsed.v);
          } else if (typeof parsed === 'string') {
            appendToLast(parsed);
          }
        } catch {
          appendToLast(raw);
        }
      }
    }
  };

  // 8. 发送消息（RAG 流式聊天）
  const sendRequest = async (
    userMessage: string,
    history: { role: string; content: string }[],
  ) => {
    const conversationId = activeConversation.id;
    setIsInterrupted(false);

    updateConversation(conversationId, (conv) => ({
      ...conv,
      title:
        conv.messages.length === 0 ? userMessage.slice(0, 24) : conv.title,
      messages: [
        ...conv.messages,
        { role: 'user' as const, content: userMessage },
        { role: 'ai' as const, content: '' },
      ],
    }));
    setIsLoading(true);
    setIsNearBottom(true);
    abortControllerRef.current = new AbortController();

    try {
      const response = await fetch(`${API_BASE}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: userMessage, history }),
        signal: abortControllerRef.current.signal,
      });

      await readChatStream(response);
    } catch (error: any) {
      if (error.name === 'AbortError') {
        console.log('用户中断了生成');
      } else {
        console.error('请求出错:', error);
        setLastError('服务连接失败，请确认后端已启动后重试');
      }
    } finally {
      setIsLoading(false);
    }
  };

  const sendMessage = () => {
    const userMessage = input.trim();
    if (!userMessage || isLoading || !activeConversation) return;
    setInput('');
    const history = activeConversation.messages.map((msg) => ({
      role: msg.role,
      content: msg.content,
    }));
    void sendRequest(userMessage, history);
  };

  // 9. 删除文档
  const handleDeleteDoc = async (filename: string) => {
    if (!confirm(`确定要删除文档 ${filename} 吗？`)) return;
    try {
      await fetch(`${API_BASE}/documents/${encodeURIComponent(filename)}`, {
        method: 'DELETE',
      });
      fetchDocuments();
    } catch {
      alert('删除失败');
    }
  };

  const stopGeneration = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      setIsInterrupted(true);
    }
  };

  const continueRequest = async (
    history: { role: string; content: string }[],
  ) => {
    setIsInterrupted(false);

    // 追加一条空 AI 消息用于接收续写内容
    updateConversation(activeConversation.id, (conv) => ({
      ...conv,
      messages: [...conv.messages, { role: 'ai', content: '' }],
    }));
    setIsLoading(true);
    setIsNearBottom(true);
    abortControllerRef.current = new AbortController();

    try {
      const response = await fetch(`${API_BASE}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: '[CONTINUE_GENERATION]',
          history,
        }),
        signal: abortControllerRef.current.signal,
      });

      await readChatStream(response);
    } catch (error: any) {
      if (error.name !== 'AbortError') {
        console.error('继续生成出错:', error);
        setLastError('继续生成失败，请重试');
      }
    } finally {
      setIsLoading(false);
    }
  };

  const continueGeneration = () => {
    if (isLoading || messages.length === 0 || !activeConversation) return;
    const history = activeConversation.messages.map((msg) => ({
      role: msg.role,
      content: msg.content,
    }));
    void continueRequest(history);
  };

  // 9.1 重试失败的消息：区分「重发问题」与「继续生成」两种场景
  const retry = () => {
    if (isLoading || !activeConversation) return;
    const msgs = activeConversation.messages;
    const last = msgs[msgs.length - 1];
    if (!last || last.role !== 'ai' || !last.error) return;

    // 失败消息之前的所有消息（不含失败的那条空 AI 消息）
    const prevMsgs = msgs.slice(0, -1);
    // 判断失败消息是否紧跟一条用户消息 → 是则为「发送失败」，重发该问题
    const lastUserIdx = prevMsgs.map((m) => m.role).lastIndexOf('user');
    const prevIsUser = lastUserIdx === prevMsgs.length - 1;

    // 先移除失败的 AI 消息
    updateConversation(activeConversation.id, (conv) => ({
      ...conv,
      messages: conv.messages.slice(0, -1),
    }));

    if (prevIsUser && lastUserIdx >= 0) {
      const question = prevMsgs[lastUserIdx].content;
      const history = prevMsgs
        .slice(0, lastUserIdx)
        .map((m) => ({ role: m.role, content: m.content }));
      void sendRequest(question, history);
    } else {
      const history = prevMsgs.map((m) => ({ role: m.role, content: m.content }));
      void continueRequest(history);
    }
  };

  /* ============ 会话操作 ============ */

  const selectConversation = (id: string) => {
    if (isLoading) return;
    setActiveId(id);
    setInput('');
    setCopiedIndex(null);
    setIsNearBottom(true);
    setIsInterrupted(false);
    setSidebarOpen(false);
  };

  const newConversation = () => {
    if (isLoading) return;
    // 当前已是空对话时直接复用，避免列表堆满空白会话
    if (activeConversation && activeConversation.messages.length === 0) {
      setSidebarOpen(false);
      textareaRef.current?.focus();
      return;
    }
    const conv = createConversation();
    setConversations((prev) => [conv, ...prev]);
    setActiveId(conv.id);
    setInput('');
    setCopiedIndex(null);
    setIsNearBottom(true);
    setIsInterrupted(false);
    setSidebarOpen(false);
    textareaRef.current?.focus();
  };

  const deleteConversation = (id: string) => {
    if (isLoading) return;
    const target = conversations.find((c) => c.id === id);
    if (!target) return;
    if (!confirm(`确定删除对话「${target.title}」吗？此操作不可恢复。`)) return;

    const next = conversations.filter((c) => c.id !== id);
    if (next.length === 0) {
      const conv = createConversation();
      setConversations([conv]);
      setActiveId(conv.id);
    } else {
      setConversations(next);
      if (id === activeId) {
        const latest = [...next].sort((a, b) => b.updatedAt - a.updatedAt)[0];
        setActiveId(latest.id);
      }
    }
  };

  const clearCurrentConversation = () => {
    if (isLoading || !activeConversation || messages.length === 0) return;
    if (!confirm('确定清空当前对话的全部消息吗？')) return;
    updateConversation(activeConversation.id, (conv) => ({
      ...conv,
      title: '新对话',
      messages: [],
    }));
    setInput('');
    setCopiedIndex(null);
    setIsInterrupted(false);
  };

  /* ============ 其他交互 ============ */

  const copyMessage = async (text: string, index: number) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIndex(index);
      setTimeout(() => setCopiedIndex(null), 1500);
    } catch (error) {
      console.error('复制失败', error);
    }
  };

  const checkNearBottom = () => {
    const el = listRef.current;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 96;
  };

  const handleScroll = () => {
    const atBottom = checkNearBottom();
    setIsNearBottom(atBottom);
    setShowJump(!atBottom);
  };

  const scrollToBottom = () => {
    const el = listRef.current;
    if (!el) return;
    setIsNearBottom(true);
    setShowJump(false);
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      sendMessage();
    }
  };

  const pickSuggestion = (text: string) => {
    setInput(text);
    textareaRef.current?.focus();
  };

  return (
    <div className="app-shell">
      {/* 历史会话侧栏 */}
      <aside className={`sidebar${sidebarOpen ? ' open' : ''}`}>
        <div className="sidebar-head">
          <div className="sidebar-brand">
            <span className="brand-title">AI 全栈聊天助手</span>
            <span className="brand-sub">RAG 知识库问答</span>
          </div>
          <button
            type="button"
            className="icon-btn sidebar-close"
            onClick={() => setSidebarOpen(false)}
            aria-label="收起侧栏"
          >
            ×
          </button>
        </div>

        <input
          type="text"
          className="conv-search"
          placeholder="搜索对话…"
          value={convSearch}
          onChange={(e) => setConvSearch(e.target.value)}
        />

        <button
          type="button"
          className="new-chat-btn"
          onClick={newConversation}
          disabled={isLoading}
        >
          ＋ 新建对话
        </button>

        <div className="conv-list">
          {groupedConversations.length === 0 ? (
            <div className="conv-empty">未找到相关对话</div>
          ) : (
            groupedConversations.map((group) => (
              <div className="conv-group" key={group.label}>
                <div className="conv-group-label">{group.label}</div>
                {group.items.map((conv) => {
                  const turns = conv.messages.filter((m) => m.role === 'user').length;
                  return (
                    <div
                      key={conv.id}
                      className={`conv-item${conv.id === activeId ? ' active' : ''}`}
                    >
                      <button
                        type="button"
                        className="conv-main"
                        onClick={() => selectConversation(conv.id)}
                        disabled={isLoading && conv.id !== activeId}
                        title={conv.title}
                      >
                        <span className="conv-title">{conv.title}</span>
                        <span className="conv-meta">
                          {turns > 0 ? `${turns} 轮 · ` : ''}
                          {formatTime(conv.updatedAt)}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="conv-delete"
                        onClick={() => deleteConversation(conv.id)}
                        disabled={isLoading}
                        title="删除对话"
                        aria-label={`删除对话 ${conv.title}`}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <button
          type="button"
          className="clear-btn"
          onClick={clearCurrentConversation}
          disabled={isLoading || messages.length === 0}
        >
          清空当前对话
        </button>
      </aside>

      {sidebarOpen && (
        <div className="sidebar-mask" onClick={() => setSidebarOpen(false)} />
      )}

      <div className="app">
        {/* 顶部工具条：移动端菜单 + 知识库折叠开关 */}
        <div className="app-toolbar">
          <button
            type="button"
            className="icon-btn menu-btn"
            onClick={() => setSidebarOpen(true)}
            aria-label="打开对话记录"
          >
            ☰
          </button>
          <button
            type="button"
            className="kb-toggle"
            onClick={() => setKbOpen((v) => !v)}
            aria-expanded={kbOpen}
          >
            <span className="kb-icon">📚</span>
            <span>知识库</span>
            {documents.length > 0 && (
              <span className="kb-count">{documents.length}</span>
            )}
            <span className={`kb-arrow${kbOpen ? ' open' : ''}`}>▸</span>
          </button>
        </div>

        {/* 知识库管理（默认折叠） */}
        {kbOpen && (
          <section className="kb-panel">
            <div className="kb-head">
              <span className="kb-title">
                <span className="kb-icon">📚</span>
                <span>已上传 {documents.length} 个文档</span>
              </span>
              <label className={`upload-btn${uploading ? ' is-busy' : ''}`}>
                {uploading ? '上传中…' : '+ 上传文档'}
                <input
                  type="file"
                  accept=".txt,.pdf"
                  onChange={handleFileUpload}
                  disabled={uploading}
                />
              </label>
            </div>

          <div className="doc-list">
            {documents.length === 0 ? (
              <span className="doc-empty">暂无文档，请先上传 .txt 或 .pdf 文件</span>
            ) : (
              documents.map((doc) => (
                <span key={doc} className="doc-chip" title={doc}>
                  <span className="doc-name">{doc}</span>
                  <button
                    type="button"
                    className="doc-remove"
                    onClick={() => handleDeleteDoc(doc)}
                    title="删除文档"
                    aria-label={`删除 ${doc}`}
                  >
                    ×
                  </button>
                </span>
              ))
            )}
          </div>
        </section>
        )}

        {/* 聊天记录 */}
        <div className="chat-wrap">
          <main className="chat" ref={listRef} onScroll={handleScroll}>
          {messages.length === 0 ? (
            <div className="empty">
              <div className="empty-icon">💬</div>
              <p className="empty-text">上传文档后，问我任何相关问题吧</p>
              <div className="suggestions">
                {SUGGESTIONS.map((text) => (
                  <button
                    type="button"
                    key={text}
                    className="suggestion"
                    onClick={() => pickSuggestion(text)}
                  >
                    {text}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg, index) => {
              const isLast = index === messages.length - 1;
              const isStreaming = isLoading && isLast;
              const isThinking = isStreaming && !msg.content;

              // 按文件名去重，并保留每个文件对应的完整引用对象
              const groupedCitations = msg.citations
                ? Array.from(
                    msg.citations.reduce((acc, c) => {
                      if (!acc.has(c.filename)) acc.set(c.filename, []);
                      acc.get(c.filename)!.push(c);
                      return acc;
                    }, new Map<string, Citation[]>()),
                  )
                : [];

              if (msg.role === 'user') {
                return (
                  <div className="msg-row user" key={index}>
                    <div className="bubble user">{msg.content}</div>
                  </div>
                );
              }

              return (
                <div className="msg-row ai" key={index}>
                  <div className="avatar">AI</div>
                  <div className="bubble ai">
                    {isThinking ? (
                      <div className="typing" aria-label="正在思考">
                        <i />
                        <i />
                        <i />
                      </div>
                    ) : (
                      <>
                        <MarkdownContent
                          content={msg.content}
                          citations={msg.citations ?? []}
                          onCiteClick={(c) =>
                            setCitationModal({ filename: c.filename, cites: [c] })
                          }
                        />
                        {isStreaming && <span className="caret" />}

                        {/* 错误提示条 + 重试 */}
                        {msg.error && !isStreaming && (
                          <div className="msg-error">
                            <span className="msg-error-text">⚠️ {msg.error}</span>
                            <button
                              type="button"
                              className="retry-btn"
                              onClick={retry}
                            >
                              ↻ 重试
                            </button>
                          </div>
                        )}

                        {/* 渲染引用来源（按文件名去重展示） */}
                        {!msg.error && groupedCitations.length > 0 && (
                          <div className="citations">
                            <span className="citations-label">📎 参考来源</span>
                            {groupedCitations.map(([filename, cites]) => (
                              <button
                                key={filename}
                                type="button"
                                className="citation-chip"
                                title={`${filename}（引用编号：${cites
                                  .map((c) => c.id)
                                  .join('、')}）`}
                                onClick={() =>
                                  setCitationModal({ filename, cites })
                                }
                              >
                                <span className="citation-icon">📄</span>
                                <span className="citation-name">{filename}</span>
                                {cites.length > 1 && (
                                  <span className="citation-count">{cites.length}</span>
                                )}
                              </button>
                            ))}
                          </div>
                        )}

                        {/* 工具行（继续生成 / 复制） */}
                        {!isStreaming && !msg.error && (
                          <div className="msg-tools">
                            {isInterrupted && isLast && (
                              <button
                                type="button"
                                className="continue-btn"
                                onClick={continueGeneration}
                              >
                                ▶ 继续生成
                              </button>
                            )}
                            <button
                              type="button"
                              className="copy-btn"
                              onClick={() => copyMessage(msg.content, index)}
                            >
                              {copiedIndex === index ? '✓ 已复制' : '⧉ 复制'}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
          </main>

        {showJump && (
          <button
            type="button"
            className="jump-btn"
            onClick={scrollToBottom}
            aria-label="回到底部"
          >
            ↓ 回到底部
          </button>
        )}
      </div>

        {/* 输入区域 */}
        <footer className="composer">
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="输入你的问题…（Enter 发送，Shift + Enter 换行）"
            rows={1}
          />
          {isLoading ? (
            <button
              type="button"
              className="action-btn stop"
              onClick={stopGeneration}
            >
              停止
            </button>
          ) : (
            <button
              type="button"
              className="action-btn send"
              onClick={sendMessage}
              disabled={!input.trim()}
            >
              发送
            </button>
          )}
        </footer>
      </div>

      {/* 引用来源弹窗 */}
      {citationModal && (
        <div className="modal-mask" onClick={() => setCitationModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <span className="modal-title">📄 {citationModal.filename}</span>
              <button
                type="button"
                className="modal-close"
                onClick={() => setCitationModal(null)}
                aria-label="关闭"
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              {citationModal.cites.map((c) => (
                <div className="snippet" key={c.id}>
                  <div className="snippet-head">
                    <span className="snippet-id">[{c.id}]</span>
                    {c.page != null && (
                      <span className="snippet-page">第 {c.page} 页</span>
                    )}
                  </div>
                  {c.snippet ? (
                    <p className="snippet-text">{c.snippet}</p>
                  ) : (
                    <p className="snippet-empty">（暂无原文片段）</p>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
