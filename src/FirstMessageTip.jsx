import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api.js';

const cache = new Map();
const FADE_MS = 200;

export function useFirstMessageTip() {
  const [tip, setTip] = useState(null);
  const timerRef = useRef(0);
  const hideTimerRef = useRef(0);
  const removeTimerRef = useRef(0);
  const tokenRef = useRef(0);

  const clearTimers = useCallback(() => {
    window.clearTimeout(timerRef.current);
    window.clearTimeout(hideTimerRef.current);
    window.clearTimeout(removeTimerRef.current);
  }, []);

  const keepOpen = useCallback(() => {
    window.clearTimeout(hideTimerRef.current);
    window.clearTimeout(removeTimerRef.current);
    setTip((prev) => (prev && prev.leaving ? { ...prev, leaving: false } : prev));
  }, []);

  const hideNow = useCallback(() => {
    clearTimers();
    tokenRef.current += 1;
    setTip((prev) => (prev ? { ...prev, leaving: true } : prev));
    removeTimerRef.current = window.setTimeout(() => setTip(null), FADE_MS);
  }, [clearTimers]);

  const scheduleHide = useCallback(
    (delay = FADE_MS) => {
      window.clearTimeout(hideTimerRef.current);
      window.clearTimeout(removeTimerRef.current);
      hideTimerRef.current = window.setTimeout(() => {
        tokenRef.current += 1;
        setTip((prev) => (prev ? { ...prev, leaving: true } : prev));
        removeTimerRef.current = window.setTimeout(() => setTip(null), FADE_MS);
      }, delay);
    },
    []
  );

  const show = useCallback(
    (convId, element) => {
      if (!convId || !element) return;
      clearTimers();
      tokenRef.current += 1;
      const token = tokenRef.current;
      const rect = element.getBoundingClientRect();
      const cached = cache.get(convId);
      setTip({
        id: convId,
        rect,
        text: cached || '',
        loading: cached === undefined,
        error: '',
        leaving: false,
      });
      timerRef.current = window.setTimeout(async () => {
        if (tokenRef.current !== token) return;
        try {
          const result = await api.firstMessage(convId);
          if (tokenRef.current !== token) return;
          const text = result.text || '';
          cache.set(convId, text);
          setTip((prev) => (prev && prev.id === convId ? { ...prev, text, loading: false } : prev));
        } catch (error) {
          if (tokenRef.current !== token) return;
          setTip((prev) =>
            prev && prev.id === convId ? { ...prev, loading: false, error: error.message } : prev
          );
        }
      }, 120);
    },
    [clearTimers]
  );

  useEffect(() => {
    if (!tip) return undefined;
    const close = (event) => {
      const target = event && event.target;
      if (target instanceof Element && target.closest('.first-msg-tip')) return;
      hideNow();
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [tip, hideNow]);

  useEffect(
    () => () => {
      window.clearTimeout(timerRef.current);
      window.clearTimeout(hideTimerRef.current);
      window.clearTimeout(removeTimerRef.current);
    },
    []
  );

  return { tip, show, keepOpen, scheduleHide };
}

export function FirstMessageBubble({ tip, onKeepOpen, onScheduleHide }) {
  if (!tip) return null;
  const width = Math.min(360, window.innerWidth - 24);
  const left = Math.max(12, Math.min(tip.rect.left, window.innerWidth - width - 12));
  const estimated = 190;
  let top = tip.rect.bottom + 8;
  if (top + estimated > window.innerHeight - 12) {
    top = Math.max(12, tip.rect.top - estimated - 8);
  }
  const bubbleTop = Math.max(12, Math.min(top, window.innerHeight - 120));
  return createPortal(
    <div
      className={`first-msg-tip${tip.leaving ? ' leaving' : ''}`}
      style={{ left, top: bubbleTop, width }}
      role="tooltip"
      onMouseEnter={() => onKeepOpen && onKeepOpen()}
      onMouseLeave={() => onScheduleHide && onScheduleHide(200)}
    >
      <div className="first-msg-kicker">
        第一条人类消息
        {tip.loading && <i className="first-msg-loading" />}
      </div>
      <div className="first-msg-body">
        {tip.loading ? '正在读取会话记录…' : tip.error || tip.text || '这个对话还没有人类消息'}
      </div>
      <div className="first-msg-foot">移开 0.2s 后雾化消失 · 可移入滚动</div>
    </div>,
    document.body
  );
}
