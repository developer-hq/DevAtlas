const ai = require('./ai');
const { registry } = require('./cli/registry');
const store = require('./store');
const workdoc = require('./workdoc');

const jobs = new Map();
const FIELDS = ['discussed', 'steps', 'blocker', 'next'];

function isEnglish() {
  try {
    return store.getLanguage(store.get()) === 'en';
  } catch {
    return false;
  }
}

function brief(value, max) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function buildPrompt(node, conv, transcript, cliLabel = 'Claude Code') {
  const card = node.taskCard || {};
  let doc = '';
  try {
    doc = workdoc.read(node).content;
  } catch {}
  const taskDoc = brief(doc, 4000);
  const en = isEnglish();
  if (en) {
    return [
      `You maintain task cards for a project. Update this task group's task card based on the ${cliLabel} transcript below.`,
      '',
      `Project: ${store.get().project?.name || 'DevAtlas'}`,
      `Task group: ${node.title}`,
      `Chat: ${conv.title}`,
      '',
      'Current task card (JSON):',
      JSON.stringify(
        {
          why: card.why || '',
          discussed: card.discussed || '',
          steps: card.steps || '',
          progress: card.progress || '',
          blocker: card.blocker || '',
          next: card.next || '',
          percent: Number(card.percent) || 0,
        },
        null,
        2
      ),
      taskDoc ? `\nTask workdoc (excerpt):\n${taskDoc}` : '',
      '',
      'Transcript (user request):',
      brief(transcript.user, 9000) || '(none)',
      '',
      `Transcript (${cliLabel} reply / conclusions):`,
      brief(transcript.assistant, 9000) || '(none)',
      '',
      'Requirements:',
      '1. Summarize only what actually happened in the transcript; do not invent completed items.',
      '2. summary should be 40-120 words describing what this round did and what the conclusion was.',
      '3. discussed / steps / blocker / next are the updated task-card fields based on this round; keep the original meaning when unchanged.',
      '4. percent is an integer from 0 to 100 based on real completion; do not inflate it. If this was discussion only and nothing landed, do not raise it noticeably.',
      '5. Output only one JSON object — no Markdown code fence, no explanation.',
      '',
      'Output format:',
      '{"summary":"...","discussed":"...","steps":"...","blocker":"...","next":"...","percent":0}',
    ]
      .filter(Boolean)
      .join('\n');
  }
  return [
    `你是一个项目任务卡的维护者。请根据下面的 ${cliLabel} 会话记录，更新这个任务组的任务卡。`,
    '',
    `项目：${store.get().project?.name || 'DevAtlas'}`,
    `任务组：${node.title}`,
    `对话：${conv.title}`,
    '',
    '当前任务卡（JSON）：',
    JSON.stringify(
      {
        why: card.why || '',
        discussed: card.discussed || '',
        steps: card.steps || '',
        progress: card.progress || '',
        blocker: card.blocker || '',
        next: card.next || '',
        percent: Number(card.percent) || 0,
      },
      null,
      2
    ),
    taskDoc ? `\n任务工作文档（节选）：\n${taskDoc}` : '',
    '',
    '会话记录（用户需求）：',
    brief(transcript.user, 9000) || '（无）',
    '',
    `会话记录（${cliLabel} 的回复/结论）：`,
    brief(transcript.assistant, 9000) || '（无）',
    '',
    '要求：',
    '1. 只根据记录里真实发生的内容总结，不要编造完成项。',
    '2. summary 用 80–160 个中文字，说明这轮做了什么、结论是什么。',
    '3. discussed / steps / blocker / next 是根据这轮结果更新后的任务卡字段；没有变化也要保留原意。',
    '4. percent 是 0–100 的整数，根据真实完成度判断，不要虚报；如果只是讨论、没有落地，不要明显提高。',
    '5. 只输出一个 JSON 对象，不要 Markdown 代码块，不要解释。',
    '',
    '输出格式：',
    '{"summary":"...","discussed":"...","steps":"...","blocker":"...","next":"...","percent":0}',
  ]
    .filter(Boolean)
    .join('\n');
}

function mark(conv, patch) {
  return store.updateConversation(conv.id, patch);
}

async function run(convId, { broadcast } = {}) {
  const found = store.findConversation(convId);
  if (!found) return { ok: false, error: isEnglish() ? 'Chat not found' : '对话不存在' };
  // Bash 终端、全局主 Chat 与入口澄清 Agent 不绑定单个任务卡，跳过自动总结。
  if (found.isMaster || found.isIntake || found.conv.cliType === 'shell') return { ok: false, skipped: true };
  const { node, conv } = found;
  const sessionId = conv.sessionId;
  const provider = registry.get(conv.cliType);
  const transcript = provider.readTranscript(ptyCwd(node), sessionId, 12000);
  const total = (transcript.user || '').length + (transcript.assistant || '').length;
  if (!transcript.found || total < 8) {
    const en = isEnglish();
    mark(conv, {
      summaryState: 'error',
      summaryError: en
        ? 'This session does not have enough transcript to summarize'
        : '本次会话没有足够可总结的对话记录',
    });
    broadcast?.({ type: 'state', state: store.get() });
    broadcast?.({
      type: 'notice',
      level: 'info',
      message: en
        ? 'Nothing summarizable was produced this round; the task card is unchanged'
        : '这次没有产生可总结的对话，任务卡保持不变',
    });
    return { ok: false, error: en ? 'No summarizable transcript' : '没有可总结的记录' };
  }

  mark(conv, { summaryState: 'summarizing', summaryError: '' });
  broadcast?.({ type: 'state', state: store.get() });

  try {
    const settings = store.get().settings || {};
    const res = await ai.runCli(buildPrompt(node, conv, transcript, provider.label), settings, {
      cliType: conv.cliType,
      cwd: ptyCwd(node),
      timeoutMs: 120000,
    });
    const raw = ai.extractJSON(res.text || res.output);
    const summary = brief(raw.summary, 600);
    if (!summary) {
      throw new Error(isEnglish() ? 'AI did not return a summary' : 'AI 没有返回 summary');
    }

    const card = { ...(node.taskCard || {}) };
    for (const field of FIELDS) {
      const value = brief(raw[field], 2000);
      if (value) card[field] = value;
      else if (field === 'blocker' && raw[field] === '') {
        card[field] = isEnglish() ? 'None' : '无';
      }
    }
    const percent = Number(raw.percent);
    if (Number.isFinite(percent)) {
      card.percent = Math.max(0, Math.min(100, Math.round(percent)));
    }
    store.updateNode(node.id, { taskCard: card });
    mark(conv, {
      summaryState: 'done',
      summary,
      summaryAt: new Date().toISOString(),
    });
    store.saveNow();
    broadcast?.({ type: 'state', state: store.get() });
    const en = isEnglish();
    broadcast?.({
      type: 'notice',
      level: 'success',
      message: en
        ? `Task card auto-updated: ${brief(summary, 42)}${summary.length > 42 ? '…' : ''} (${card.percent || 0}%)`
        : `任务卡已自动更新：${brief(summary, 42)}${summary.length > 42 ? '…' : ''}（进度 ${card.percent || 0}%）`,
    });
    return { ok: true, summary, percent: card.percent };
  } catch (error) {
    mark(conv, {
      summaryState: 'error',
      summaryError: brief(error.message, 400),
    });
    store.saveNow();
    broadcast?.({ type: 'state', state: store.get() });
    broadcast?.({
      type: 'notice',
      level: 'error',
      message: isEnglish()
        ? `Auto-summary failed: ${brief(error.message, 120)}`
        : `自动总结失败：${brief(error.message, 120)}`,
    });
    return { ok: false, error: error.message };
  }
}

function ptyCwd(node) {
  const root = store.get().project?.root || store.PROJECT_ROOT;
  const cwd = String(node.cwd || '').trim();
  if (!cwd) return root;
  try {
    const path = require('path');
    return path.isAbsolute(cwd) ? cwd : path.resolve(root, cwd);
  } catch {
    return root;
  }
}

function schedule(convId, { broadcast, delay = 1400 } = {}) {
  const found = store.findConversation(convId);
  if (found && (found.isMaster || found.isIntake || found.conv.cliType === 'shell')) return { ok: false, skipped: true };
  if (jobs.has(convId)) return false;
  jobs.set(convId, true);
  setTimeout(async () => {
    try {
      await run(convId, { broadcast });
    } finally {
      jobs.delete(convId);
    }
  }, delay).unref();
  return true;
}

module.exports = { schedule, run, buildPrompt };
