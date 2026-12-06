import React from 'react';
import { getLang, translate } from './i18n.js';

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null, info: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    // 保留堆栈，页面不再直接变白，用户可以直接把这段贴回来。
    const isEn = getLang() === 'en';
    console.error(isEn ? '[DevAtlas] Render failed' : '[DevAtlas] 页面渲染失败', error, info);
    this.setState({ info });
  }

  render() {
    const { error, info } = this.state;
    if (!error) return this.props.children;
    const lang = getLang();
    const isEn = lang === 'en';
    return (
      <div className="crash-screen">
        <div className="crash-card">
          <div className="crash-kicker">DEVATLAS · RENDER ERROR</div>
          <h1>{isEn ? 'The UI crashed, but your services and terminals are safe' : '页面渲染崩了，但服务和终端还在'}</h1>
          <p>
            {isEn
              ? 'Click “Reload” to bring the canvas back. If it keeps crashing after a refresh, send the error below to the developer — your task groups, chats and terminal processes are all saved on the server.'
              : '先点「重新加载」恢复画板。如果一刷新还是崩，把下面这段错误发给开发者；你的任务组、对话和终端进程都已经保存在服务端。'}
          </p>
          <div className="crash-actions">
            <button type="button" onClick={() => window.location.reload()}>
              {translate(lang, 'common.reload')}
            </button>
            <button
              type="button"
              className="ghost"
              onClick={() => {
                const text = `${error?.stack || error}\n\n${info?.componentStack || ''}`;
                navigator.clipboard?.writeText(text).catch(() => {});
              }}
            >
              {isEn ? 'Copy Error' : '复制错误'}
            </button>
          </div>
          <pre className="crash-stack">
            {String(error?.stack || error)}
            {info?.componentStack || ''}
          </pre>
        </div>
      </div>
    );
  }
}
