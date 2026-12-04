import { useState, useRef, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';

type Message = {
  role: 'user' | 'ai';
  content: string;
};

const API_BASE = import.meta.env.VITE_API_BASE || 'http://127.0.0.1:8000';

function App() {
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [documents, setDocuments] = useState<string[]>([]);

  const abortControllerRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  // 1. 自动滚动到底部
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // 2. 获取文档列表
  const fetchDocuments = async () => {
    try {
      const res = await fetch(`${API_BASE}/documents`);
      const data = await res.json();
      setDocuments(data);
    } catch (error) {
      console.error('获取文档列表失败', error);
    }
  };

  useEffect(() => {
    fetchDocuments();
  }, []);

  // 3. 处理文件上传
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('file', file);

    try {
      alert('正在上传并向量化文件，请稍候...');
      const res = await fetch(`${API_BASE}/upload`, {
        method: 'POST',
        body: formData,
      });

      if (!res.ok) throw new Error('上传失败');

      alert('上传并解析成功！');
      fetchDocuments(); // 刷新左侧文档列表
    } catch (error) {
      console.error(error);
      alert('上传失败，请检查后端控制台报错');
    } finally {
      // 清空 input 的值，允许重复上传同名文件
      e.target.value = '';
    }
  };

  // 4. 统一的追加函数
  const appendToLast = (chunk: string) => {
    if (!chunk) return;
    setMessages((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.slice();
      const last = next[next.length - 1];
      next[next.length - 1] = { ...last, content: last.content + chunk };
      return next;
    });
  };

  // 5. 发送消息（RAG 聊天）
  const sendMessage = async () => {
    const userMessage = input.trim();
    if (!userMessage || isLoading) return;

    setInput('');

    // 👇 核心修改：提取出当前的对话历史（排除掉即将加入的空 AI 消息）
    const currentHistory = messages.map((msg) => ({
      role: msg.role,
      content: msg.content,
    }));

    setMessages((prev) => [
      ...prev,
      { role: 'user', content: userMessage },
      { role: 'ai', content: '' },
    ]);
    setIsLoading(true);

    abortControllerRef.current = new AbortController();

    try {
      const response = await fetch(`${API_BASE}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // 👇 把 history 一起传过去
        body: JSON.stringify({
          message: userMessage,
          history: currentHistory,
        }),
        signal: abortControllerRef.current.signal,
      });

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
            setIsLoading(false);
            return;
          }

          let chunk = raw;
          try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed.v === 'string') chunk = parsed.v;
          } catch {
            // 兼容非 JSON 格式
          }
          appendToLast(chunk);
        }
      }
    } catch (error: any) {
      if (error.name === 'AbortError') {
        console.log('用户中断了生成');
      } else {
        console.error('请求出错:', error);
        appendToLast('\n\n> ⚠️ 网络错误，请检查后端是否已启动。');
      }
    } finally {
      setIsLoading(false);
    }
  };

  // 1. 新增一个删除函数
  const handleDeleteDoc = async (filename: string) => {
    if (!confirm(`确定要删除文档 ${filename} 吗？`)) return;
    try {
      await fetch(`${API_BASE}/documents/${filename}`, { method: 'DELETE' });
      fetchDocuments(); // 刷新列表
    } catch (error) {
      alert('删除失败');
    }
  };

  const stopGeneration = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
  };

  return (
    <div
      style={{
        padding: '20px',
        maxWidth: '800px',
        margin: '0 auto',
        fontFamily: 'sans-serif',
      }}
    >
      <h2 style={{ textAlign: 'center' }}>AI 全栈聊天助手</h2>
      {/* 顶部：知识库管理区域 */}
      <div style={{ marginBottom: '15px' }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '10px',
          }}
        >
          <strong style={{ fontSize: '16px' }}>📚 知识库管理</strong>
          <label
            style={{
              cursor: 'pointer',
              background: '#10b981',
              color: 'white',
              padding: '6px 12px',
              borderRadius: '6px',
              fontSize: '14px',
            }}
          >
            + 上传文档 (.txt / .pdf)
            <input
              type="file"
              accept=".txt,.pdf"
              onChange={handleFileUpload}
              style={{ display: 'none' }}
            />
          </label>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
          {documents.length === 0 && (
            <span style={{ color: '#9ca3af', fontSize: '14px' }}>
              暂无文档，请先上传
            </span>
          )}
          {documents.map((doc) => (
            <div
              key={doc}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                background: '#eff6ff',
                border: '1px solid #bfdbfe',
                padding: '4px 10px',
                borderRadius: '20px',
                fontSize: '13px',
                color: '#1e3a8a',
              }}
            >
              {doc}
              <span
                onClick={() => handleDeleteDoc(doc)}
                style={{
                  cursor: 'pointer',
                  color: '#ef4444',
                  fontWeight: 'bold',
                }}
                title="删除文档"
              >
                ×
              </span>
            </div>
          ))}
        </div>
      </div>
      {/* 聊天记录区域 */}
      <div
        style={{
          border: '1px solid #e5e7eb',
          borderRadius: '8px',
          height: '500px',
          overflowY: 'auto',
          padding: '20px',
          backgroundColor: '#f9fafb',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {messages.length === 0 && (
          <div
            style={{
              color: '#9ca3af',
              textAlign: 'center',
              marginTop: '200px',
            }}
          >
            上传文档后，问我任何相关问题吧！
          </div>
        )}

        {messages.map((msg, index) => (
          <div
            key={index}
            style={{
              display: 'flex',
              justifyContent: msg.role === 'user' ? 'flex-end' : 'flex-start',
              marginBottom: '15px',
            }}
          >
            <div
              style={{
                background: msg.role === 'user' ? '#3b82f6' : '#ffffff',
                color: msg.role === 'user' ? '#ffffff' : '#1f2937',
                padding: '10px 15px',
                borderRadius: '12px',
                maxWidth: '70%',
                boxShadow:
                  msg.role === 'ai' ? '0 1px 2px rgba(0,0,0,0.05)' : 'none',
                whiteSpace: msg.role === 'user' ? 'pre-wrap' : 'normal',
                lineHeight: '1.5',
                overflowWrap: 'anywhere',
              }}
            >
              {msg.role === 'ai' ? (
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    table({ children }) {
                      return (
                        <div style={{ overflowX: 'auto' }}>
                          <table
                            style={{
                              borderCollapse: 'collapse',
                              width: '100%',
                              margin: '10px 0',
                            }}
                          >
                            {children}
                          </table>
                        </div>
                      );
                    },
                    th({ children }) {
                      return (
                        <th
                          style={{
                            border: '1px solid #d1d5db',
                            padding: '8px',
                            backgroundColor: '#f3f4f6',
                            textAlign: 'left',
                          }}
                        >
                          {children}
                        </th>
                      );
                    },
                    td({ children }) {
                      return (
                        <td
                          style={{
                            border: '1px solid #d1d5db',
                            padding: '8px',
                          }}
                        >
                          {children}
                        </td>
                      );
                    },
                    code({ className, children, ...props }: any) {
                      const match = /language-(\w+)/.exec(className || '');
                      const text = String(children).replace(/\n$/, '');
                      const isBlock = !!match || text.includes('\n');

                      return isBlock ? (
                        <SyntaxHighlighter
                          style={oneDark}
                          language={match ? match[1] : 'text'}
                          PreTag="div"
                          {...props}
                        >
                          {text}
                        </SyntaxHighlighter>
                      ) : (
                        <code className={className} {...props}>
                          {children}
                        </code>
                      );
                    },
                  }}
                >
                  {msg.content}
                </ReactMarkdown>
              ) : (
                msg.content
              )}
            </div>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
      {/* 输入区域 */}
      <div style={{ marginTop: '20px', display: 'flex', gap: '10px' }}>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && sendMessage()}
          placeholder="输入你的问题... (按 Enter 发送)"
          style={{
            flex: 1,
            padding: '12px',
            borderRadius: '8px',
            border: '1px solid #d1d5db',
            fontSize: '16px',
            outline: 'none',
          }}
          disabled={isLoading}
        />
        {isLoading ? (
          <button
            onClick={stopGeneration}
            style={{
              padding: '12px 24px',
              background: '#ef4444',
              color: 'white',
              border: 'none',
              borderRadius: '8px',
              cursor: 'pointer',
              fontSize: '16px',
            }}
          >
            停止
          </button>
        ) : (
          <button
            onClick={sendMessage}
            style={{
              padding: '12px 24px',
              background: '#3b82f6',
              color: 'white',
              border: 'none',
              borderRadius: '8px',
              cursor: 'pointer',
              fontSize: '16px',
            }}
          >
            发送
          </button>
        )}
      </div>
    </div>
  );
}

export default App;
