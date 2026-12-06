import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api.js';
import { useI18n } from './i18n.js';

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
  const { t } = useI18n();
  if (!tip) return null;
  const width = Math.min(300, window.innerWidth - 24);
  // Prefer the open space beside the row: to its right when it fits, otherwise
  // to its left. This keeps the amber bubble off the row itself and off the
  // neighbouring cards, so the first prompt is never clipped by the card edge.
  let left = tip.rect.right + 12;
  if (left + width > window.innerWidth - 12) {
    left = tip.rect.left - width - 12;
  }
  if (left < 12) {
    left = Math.max(12, Math.min(tip.rect.left, window.innerWidth - width - 12));
  }
  const estimated = 170;
  let top = tip.rect.top - 4;
  if (top + estimated > window.innerHeight - 12) {
    top = Math.max(12, window.innerHeight - estimated - 12);
  }
  const bubbleTop = Math.max(12, top);
  return createPortal(
    <div
      className={`first-msg-tip${tip.leaving ? ' leaving' : ''}`}
      style={{ left, top: bubbleTop, width }}
      role="tooltip"
      onMouseEnter={() => onKeepOpen && onKeepOpen()}
      onMouseLeave={() => onScheduleHide && onScheduleHide(200)}
    >
      <div className="first-msg-kicker">
        {t('node.firstPrompt')}
        {tip.loading && <i className="first-msg-loading" />}
      </div>
      <div className="first-msg-body">
        {tip.loading
          ? t('node.firstPromptLoading')
          : tip.error || tip.text || t('node.firstPromptEmpty')}
      </div>
      <div className="first-msg-foot">{t('node.firstPromptFade')}</div>
    </div>,
    document.body
  );
}
