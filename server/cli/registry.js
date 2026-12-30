const { BaseCliProvider } = require('./BaseCliProvider');

// AI_CLI_ORDER 只包含能执行 headless AI 的 CLI；`shell` 永不参与 AI 生成。首选 agy。
const AI_CLI_ORDER = ['agy', 'claude', 'codex'];
const CLI_ORDER = ['agy', 'claude', 'codex', 'shell'];

const FALLBACK_META = {
  claude: { label: 'Claude Code', shortLabel: 'CC' },
  agy: { label: 'Antigravity CLI', shortLabel: 'AGY' },
  codex: { label: 'Codex CLI', shortLabel: 'CDX' },
  shell: { label: 'Bash 终端', shortLabel: 'SH' },
};

const PROVIDER_EXPORTS = {
  claude: 'ClaudeProvider',
  agy: 'AgyProvider',
  codex: 'CodexProvider',
  shell: 'ShellProvider',
};

// 延迟加载，Phase 2 实现对应模块后再注册进 registry。
const LOADERS = {
  claude: () => require('../claude-function'),
  agy: () => require('../agy-function'),
  codex: () => require('../codex-function'),
  shell: () => require('../shell-function'),
};

function isValidCliType(value) {
  return CLI_ORDER.includes(String(value || '').trim().toLowerCase());
}

function normalizeCliType(value) {
  const id = String(value || '').trim().toLowerCase();
  return CLI_ORDER.includes(id) ? id : 'agy';
}

function toProvider(candidate) {
  if (!candidate) return null;
  if (candidate instanceof BaseCliProvider) return candidate;
  if (typeof candidate === 'function') {
    try {
      const instance = new candidate();
      return instance instanceof BaseCliProvider ? instance : null;
    } catch {
      return null;
    }
  }
  if (typeof candidate === 'object' && typeof candidate.id === 'string' && candidate.id) {
    return candidate;
  }
  return null;
}

function resolveProviderExport(mod, id) {
  if (!mod) return null;
  if (typeof mod !== 'object' && typeof mod !== 'function') return toProvider(mod);
  const candidates = [];
  if (mod.provider) candidates.push(mod.provider);
  const named = PROVIDER_EXPORTS[id];
  if (named && mod[named]) candidates.push(mod[named]);
  if (mod.default) candidates.push(mod.default);
  if (mod[id]) candidates.push(mod[id]);
  candidates.push(mod);
  for (const candidate of candidates) {
    const provider = toProvider(candidate);
    if (provider) return provider;
  }
  return null;
}

class CliRegistry {
  constructor() {
    this.providers = new Map();
    this.loaders = new Map(Object.entries(LOADERS));
  }

  register(provider) {
    if (!provider || typeof provider !== 'object' || !provider.id) {
      throw new Error('CliRegistry: provider must expose a string id');
    }
    const id = String(provider.id).trim().toLowerCase();
    this.providers.set(id, provider);
    return provider;
  }

  _load(id) {
    if (this.providers.has(id)) return this.providers.get(id);
    const loader = this.loaders.get(id);
    if (!loader) return null;
    const mod = loader();
    const provider = resolveProviderExport(mod, id);
    if (provider) this.register(provider);
    return provider;
  }

  get(cliType) {
    const id = normalizeCliType(cliType);
    if (!this.loaders.has(id) && !this.providers.has(id)) {
      throw new Error(`CliRegistry: unknown CLI type "${cliType}"`);
    }
    let provider = null;
    try {
      provider = this._load(id);
    } catch (error) {
      throw new Error(`CliRegistry: failed to load provider "${id}": ${error.message}`);
    }
    if (!provider) {
      throw new Error(`CliRegistry: provider "${id}" is not available (missing or invalid module export)`);
    }
    return provider;
  }

  has(cliType) {
    if (!isValidCliType(cliType)) return false;
    const id = normalizeCliType(cliType);
    if (this.providers.has(id)) return true;
    try {
      return Boolean(this._load(id));
    } catch {
      return false;
    }
  }

  list() {
    return CLI_ORDER.map((id) => this.providers.get(id)).filter(Boolean);
  }

  listMeta() {
    return CLI_ORDER.map((id) => {
      const provider = this.providers.get(id);
      const fallback = FALLBACK_META[id];
      return {
        id,
        label: (provider && provider.label) || fallback.label,
        shortLabel: (provider && provider.shortLabel) || fallback.shortLabel,
      };
    });
  }

  clearAllCaches() {
    for (const provider of this.providers.values()) {
      if (typeof provider.clearCache === 'function') provider.clearCache();
    }
  }

  detectAll(settings = {}, { recheck = false, projectRoot = '' } = {}) {
    const list = [];
    const byId = {};
    for (const id of CLI_ORDER) {
      let provider = null;
      try {
        provider = this.get(id);
      } catch (error) {
        const fallback = FALLBACK_META[id];
        const entry = {
          id,
          label: fallback.label,
          shortLabel: fallback.shortLabel,
          found: false,
          cli: null,
          version: null,
          error: error.message,
          trusted: false,
          isAiCli: AI_CLI_ORDER.includes(id),
        };
        list.push(entry);
        byId[id] = entry;
        continue;
      }
      if (recheck && typeof provider.clearCache === 'function') provider.clearCache();
      const info = provider.detect(provider.getCliOverride(settings));
      const trusted = projectRoot ? provider.isTrusted(projectRoot) : false;
      const entry = {
        id: provider.id,
        label: provider.label,
        shortLabel: provider.shortLabel,
        ...info,
        trusted,
        isAiCli: provider.isAiCli !== false,
      };
      list.push(entry);
      byId[id] = entry;
    }
    const hasAnyAiCli = AI_CLI_ORDER.some((id) => Boolean(byId[id] && byId[id].found));
    return { list, byId, projectRoot, hasAnyAiCli };
  }

  resolveAvailable(preferredType, settings = {}) {
    // AI 生成/命名/总结永远只在 AI CLI 里选择；`shell` 仅用于交互式终端。
    let preferred = normalizeCliType(preferredType);
    if (!AI_CLI_ORDER.includes(preferred)) preferred = 'claude';
    const preferredProvider = this.get(preferred);
    const preferredOverride = preferredProvider.getCliOverride(settings);
    if (preferredProvider.detect(preferredOverride).found) return preferredProvider;
    for (const id of AI_CLI_ORDER) {
      if (id === preferred) continue;
      let provider = null;
      try {
        provider = this.get(id);
      } catch {
        continue;
      }
      const override = provider.getCliOverride(settings);
      if (provider.detect(override).found) return provider;
    }
    return preferredProvider;
  }
}

const registry = new CliRegistry();

module.exports = {
  CliRegistry,
  registry,
  AI_CLI_ORDER,
  CLI_ORDER,
  normalizeCliType,
  isValidCliType,
};
