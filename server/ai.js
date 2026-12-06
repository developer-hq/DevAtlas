const store = require('./store');
const { registry } = require('./cli/registry');

const PALETTE = ['#e8b45f', '#6fcf97', '#e07a8b', '#6aa9f0', '#b79bf0', '#8b9bb4'];
const FIELDS = ['why', 'discussed', 'steps', 'progress', 'blocker', 'next'];

function isEnglish() {
  try {
    return store.getLanguage(store.get()) === 'en';
  } catch {
    return false;
  }
}

function brief(value, max = 200) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function projectSummary(en = isEnglish()) {
  const state = store.get();
  const groups = (state.nodes || [])
    .map((node) => {
      const card = node.taskCard || {};
      if (en) {
        return `- ${node.title}${node.subtitle ? ` (${node.subtitle})` : ''}: ${card.percent || 0}%${card.next ? `, next “${brief(card.next, 80)}”` : ''}`;
      }
      return `- ${node.title}${node.subtitle ? ` (${node.subtitle})` : ''}：进度 ${card.percent || 0}%${card.next ? `，下一步「${brief(card.next, 80)}」` : ''}`;
    })
    .join('\n');
  if (en) {
    return `Project: ${state.project.name}\nRoot: ${state.project.root}\nExisting task groups:\n${groups || '(none)'}`;
  }
  return `项目：${state.project.name}\n根目录：${state.project.root}\n现有任务组：\n${groups || '（暂无）'}`;
}

function buildPrompt({ kind, userPrompt, node }) {
  const en = isEnglish();
  const taskShape = en
    ? `{
  "why": "Why this work matters, 1-3 sentences",
  "discussed": "Conclusions already discussed/confirmed; may be empty",
  "steps": "How to do it, as executable numbered steps 1. 2. 3. on separate lines",
  "progress": "Current progress notes; may be empty",
  "blocker": "Current blocker; empty string if none",
  "next": "The next concrete action in one sentence",
  "percent": 0
}`
    : `{
  "why": "为什么要做，1-3 句",
  "discussed": "已经讨论/确认的结论，可为空",
  "steps": "怎么做，用 1. 2. 3. 分行的可执行步骤",
  "progress": "当前进度记录，可为空",
  "blocker": "当前阻塞，没有就空字符串",
  "next": "下一步具体动作，一句话",
  "percent": 0
}`;
  const groupShape = en
    ? `{
  "title": "Task group name in English, at most 5 words",
  "subtitle": "2-4 English words, ALL CAPS",
  "color": "choose one from ${PALETTE.join(' ')}",
  "why": "Why this work matters, 1-3 sentences",
  "discussed": "Conclusions already discussed/confirmed; may be empty",
  "steps": "How to do it, as executable numbered steps 1. 2. 3. on separate lines",
  "progress": "Current progress notes; may be empty",
  "blocker": "Current blocker; empty string if none",
  "next": "The next concrete action in one sentence",
  "percent": 0,
  "conversations": ["1-3 suggested chat titles"]
}`
    : `{
  "title": "任务组中文名，不超过 10 个字",
  "subtitle": "2-4 个英文单词，全大写",
  "color": "从 ${PALETTE.join(' ')} 里选一个",
  "why": "为什么要做，1-3 句",
  "discussed": "已经讨论/确认的结论，可为空",
  "steps": "怎么做，用 1. 2. 3. 分行的可执行步骤",
  "progress": "当前进度记录，可为空",
  "blocker": "当前阻塞，没有就空字符串",
  "next": "下一步具体动作，一句话",
  "percent": 0,
  "conversations": ["建议开 1-3 个对话标题"]
}`;
  const target = en
    ? node
      ? `## Current Task Group\n- Title: ${node.title}\n- Subtitle: ${node.subtitle || ''}\n- Existing task card: ${JSON.stringify(node.taskCard || {})}`
      : '## Current Task Group\n(Create a new task group)'
    : node
      ? `## 当前任务组\n- 标题：${node.title}\n- 副标题：${node.subtitle || ''}\n- 已有任务卡：${JSON.stringify(node.taskCard || {})}`
      : '## 当前任务组\n（新建一个任务组）';

  if (en) {
    return `You are the planning assistant for the DevAtlas agent atlas. Based on the project context and the user's description, ${
      node ? 'complete the task card for the current task group' : 'create an independently executable task group'
    }.

${projectSummary(true)}

${target}

## User request
${userPrompt}

## Output requirements
Output only one JSON object — no markdown code fence, no explanation.
Field structure:
${node ? taskShape : groupShape}

Rules:
1. Write everything in English (except subtitle); be specific and executable, no fluff.
2. steps must be multi-line numbered steps; next must be a single action you can do immediately.
3. percent is an integer from 0 to 100; for a new task group, conversations must contain 1-3 short titles.
4. Do not output any characters other than the JSON.`;
  }

  return `你是 DevAtlas 开发图谱的规划助手。根据项目上下文和用户描述，${node ? '补全当前任务组的任务卡' : '新建一个可独立推进的任务组'}。

${projectSummary()}

${target}

## 用户描述
${userPrompt}

## 输出要求
只输出一个 JSON 对象，不要 markdown 代码块，不要解释。
字段结构：
${node ? taskShape : groupShape}

规则：
1. 全部用中文（subtitle 除外）；具体、可执行，不要空话。
2. steps 必须是多行编号步骤；next 必须是一句话能立刻做的动作。
3. percent 是 0-100 的整数；新建任务组的 conversations 给 1-3 个短标题。
4. 不要输出除 JSON 之外的任何字符。`;
}

/**
 * 调用指定（或默认可用）CLI 的无头模式。
 * 返回 { output, text, provider }：output 为原始 stdout，text 为 provider 解析后的正文。
 */
async function runCli(prompt, settings = {}, { cliType, cwd, timeoutMs = 120000 } = {}) {
  const provider = registry.resolveAvailable(
    cliType || settings?.defaultCli || 'claude',
    settings
  );
  const output = await provider.runHeadless(prompt, settings, { cwd, timeoutMs });
  return { output, text: provider.extractResult(output), provider };
}

// 向后兼容：旧调用方仍按 Claude 无头输出取原始 stdout。
function runClaude(prompt, settings, timeoutMs = 120000) {
  return runCli(prompt, settings, { cliType: 'claude', timeoutMs }).then((res) => res.output);
}

function extractResult(output) {
  const raw = String(output ?? '').trim();
  if (!raw) return raw;
  try {
    const envelope = JSON.parse(raw);
    if (envelope && typeof envelope === 'object') {
      // Claude: { result }；AGY: { response } / { structured_output }。
      if (typeof envelope.result === 'string') return envelope.result;
      if (envelope.response != null) return String(envelope.response);
      if (envelope.structured_output && typeof envelope.structured_output === 'object') {
        return JSON.stringify(envelope.structured_output);
      }
      if (envelope.result != null) {
        return typeof envelope.result === 'string'
          ? envelope.result
          : JSON.stringify(envelope.result);
      }
    }
  } catch {}
  return raw;
}

function extractJSON(text) {
  let value = String(text || '').trim();
  try {
    const envelope = JSON.parse(value);
    if (envelope && typeof envelope === 'object') {
      if (envelope.structured_output && typeof envelope.structured_output === 'object') {
        return envelope.structured_output;
      }
      if (typeof envelope.structured_output === 'string') {
        value = envelope.structured_output.trim();
      } else if (typeof envelope.result === 'string') {
        value = envelope.result.trim();
      } else if (envelope.response != null) {
        value = String(envelope.response).trim();
      } else if (envelope.result != null) {
        value = JSON.stringify(envelope.result);
      }
    }
  } catch {}
  value = value.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const start = value.indexOf('{');
  const end = value.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new Error(isEnglish() ? 'AI did not return JSON' : 'AI 没有返回 JSON');
  }
  const slice = value.slice(start, end + 1);
  try {
    return JSON.parse(slice);
  } catch {
    throw new Error(
      isEnglish() ? 'Failed to parse the JSON returned by AI' : 'AI 返回的 JSON 解析失败'
    );
  }
}

function text(value, max = 2000) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function normalizeCard(raw) {
  const card = {};
  for (const field of FIELDS) card[field] = text(raw?.[field]);
  const percent = Number(raw?.percent);
  card.percent = Number.isFinite(percent) ? Math.max(0, Math.min(100, Math.round(percent))) : 0;
  return card;
}

function normalizeGroup(raw) {
  const title = text(raw?.title, 40).trim();
  if (!title) {
    throw new Error(
      isEnglish() ? 'The task group returned by AI is missing a title' : 'AI 返回的任务组缺少标题'
    );
  }
  const color = PALETTE.includes(String(raw?.color).toLowerCase()) ? String(raw?.color).toLowerCase() : undefined;
  const conversations = Array.isArray(raw?.conversations)
    ? raw.conversations.map((item) => text(item, 60).trim()).filter(Boolean).slice(0, 3)
    : [];
  return {
    title,
    subtitle: (text(raw?.subtitle, 32).trim() || 'NEW GROUP').toUpperCase(),
    color,
    taskCard: normalizeCard(raw),
    conversations,
  };
}

async function generate({ kind = 'group', userPrompt, node, cliType }) {
  const prompt = userPrompt?.trim();
  if (!prompt) throw new Error(isEnglish() ? 'Describe the task to generate first' : '请先描述要生成的任务');
  const settings = store.get().settings || {};
  const res = await runCli(buildPrompt({ kind, userPrompt: prompt, node }), settings, {
    cliType: cliType || settings.defaultCli,
    cwd: store.get().project?.root,
  });
  const raw = extractJSON(res.text || res.output);
  return kind === 'task' || node
    ? { taskCard: normalizeCard(raw) }
    : normalizeGroup(raw);
}

module.exports = {
  generate,
  buildPrompt,
  extractJSON,
  extractResult,
  normalizeGroup,
  normalizeCard,
  PALETTE,
  runCli,
  runClaude,
};
