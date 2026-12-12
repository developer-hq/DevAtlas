'use strict';

/**
 * DevAtlas Multi-CLI & Project-Local Skill Discovery, Search, and Per-Card Resolution Engine.
 *
 * Groups discovered skills into dedicated CLI/Tool Cells:
 *  1. `local`  — Project Directory Local Skills (<project>/skills, .agents/skills, .claude/skills, .codex/skills, .devatlas/skills)
 *  2. `claude` — Claude Code Global Skills (~/.claude/skills, ~/.claude/plugins)
 *  3. `agy`    — Antigravity Global Skills (~/.gemini/config/skills, plugins, builtin)
 *  4. `codex`  — Codex CLI Global Skills (~/.codex/skills, ~/.codex/plugins)
 *  5. `dsh`    — DSH Global Skills (~/.dsh/skills, ~/.dsh/local-plugins, ~/.dsh/dsh-market)
 *  6. `agents` — Universal Agent Skills (~/.agents/skills, ~/.cursor/skills, ~/.orca/skills)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const CACHE_TTL_MS = 4500;
const MAX_NODE_SKILLS = 24;

function slashPath(p) {
  return String(p || '').replace(/\\/g, '/');
}

function getCellSpecs(projectRoot, homeDir = os.homedir()) {
  const root = projectRoot ? path.resolve(projectRoot) : '';
  const home = homeDir || os.homedir();
  return [
    {
      id: 'local',
      short: 'LOCAL',
      label: '项目本地 Skill',
      labelEn: 'Project Local Skills',
      color: '#e8b45f',
      scope: 'local',
      roots: root
        ? [
            { dir: path.join(root, 'skills'), maxDepth: 2 },
            { dir: path.join(root, '.agents', 'skills'), maxDepth: 2 },
            { dir: path.join(root, '.agent', 'skills'), maxDepth: 2 },
            { dir: path.join(root, '.claude', 'skills'), maxDepth: 2 },
            { dir: path.join(root, '.codex', 'skills'), maxDepth: 2 },
            { dir: path.join(root, '.devatlas', 'skills'), maxDepth: 2 },
          ]
        : [],
    },
    {
      id: 'claude',
      short: 'CC',
      label: 'Claude Code 全局',
      labelEn: 'Claude Code Global',
      color: '#f59e0b',
      scope: 'global',
      roots: [
        { dir: path.join(home, '.claude', 'skills'), maxDepth: 2 },
        { dir: path.join(home, '.claude', 'plugins'), maxDepth: 4 },
      ],
    },
    {
      id: 'agy',
      short: 'AGY',
      label: 'Antigravity (AGY) 全局',
      labelEn: 'Antigravity (AGY) Global',
      color: '#6fcf97',
      scope: 'global',
      roots: [
        { dir: path.join(home, '.gemini', 'config', 'skills'), maxDepth: 2 },
        { dir: path.join(home, '.gemini', 'config', 'plugins'), maxDepth: 4 },
        {
          dir: path.join(home, '.gemini', 'antigravity', 'builtin', 'skills'),
          maxDepth: 2,
          builtin: true,
        },
      ],
    },
    {
      id: 'codex',
      short: 'CDX',
      label: 'Codex CLI 全局',
      labelEn: 'Codex CLI Global',
      color: '#6aa9f0',
      scope: 'global',
      roots: [
        { dir: path.join(home, '.codex', 'skills'), maxDepth: 3 },
        { dir: path.join(home, '.codex', 'plugins'), maxDepth: 4 },
      ],
    },
    {
      id: 'dsh',
      short: 'DSH',
      label: 'DSH 全局',
      labelEn: 'DSH Global',
      color: '#b79bf0',
      scope: 'global',
      roots: [
        { dir: path.join(home, '.dsh', 'skills'), maxDepth: 2 },
        { dir: path.join(home, '.dsh', 'local-plugins'), maxDepth: 4 },
        { dir: path.join(home, '.dsh', 'dsh-market'), maxDepth: 4 },
      ],
    },
    {
      id: 'agents',
      short: 'AGENTS',
      label: '通用 Agent (.agents / Orca / Cursor)',
      labelEn: 'Universal (.agents / Orca / Cursor)',
      color: '#62c6c9',
      scope: 'global',
      roots: [
        { dir: path.join(home, '.agents', 'skills'), maxDepth: 2 },
        { dir: path.join(home, '.cursor', 'skills'), maxDepth: 2 },
        { dir: path.join(home, '.orca', 'skills'), maxDepth: 2 },
      ],
    },
  ];
}

/**
 * Lightweight YAML frontmatter parser for SKILL.md (`name`, `description`, `tags`).
 */
function parseSkillMarkdown(filePath) {
  let raw = '';
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(8192);
    const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    raw = buf.slice(0, bytes).toString('utf8');
  } catch {
    return { name: '', description: '' };
  }

  const folderName = path.basename(path.dirname(filePath));
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
  if (!fmMatch) {
    const firstHeading = /^#\s+(.+)$/m.exec(raw);
    const bodySnippet = raw
      .replace(/^#.*$/gm, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 260);
    return {
      name: folderName,
      title: firstHeading ? firstHeading[1].trim() : folderName,
      description: bodySnippet,
    };
  }

  const block = fmMatch[1];
  let name = '';
  let description = '';

  const nameLine = /^name:\s*(.+)$/m.exec(block);
  if (nameLine) {
    name = nameLine[1].trim().replace(/^['"]|['"]$/g, '');
  }

  // Handle multi-line YAML block scalars (`>-`, `>`, `|-`, `|`) or single-line strings
  const descBlockMatch = /^description:\s*[>|]-?\s*\r?\n((?:[ \t]+.+\r?\n?)+)/m.exec(block);
  if (descBlockMatch) {
    description = descBlockMatch[1]
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .join(' ');
  } else {
    const descSingle = /^description:\s*(.+)$/m.exec(block);
    if (descSingle) {
      description = descSingle[1].trim().replace(/^['"]|['"]$/g, '');
    }
  }

  return {
    name: name || folderName,
    description: description.slice(0, 420),
  };
}

function walkForSkillFiles(dir, maxDepth, currentDepth = 0, out = []) {
  if (currentDepth > maxDepth) return out;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }

  const directSkill = entries.find(
    (e) => (e.isFile() || e.isSymbolicLink()) && e.name.toLowerCase() === 'skill.md'
  );
  if (directSkill && currentDepth >= 1) {
    out.push(path.join(dir, directSkill.name));
    return out; // Do not recurse into sub-references inside an already found skill
  }

  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    let isDir = entry.isDirectory();
    if (!isDir && entry.isSymbolicLink()) {
      try {
        isDir = fs.statSync(full).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (isDir) {
      walkForSkillFiles(full, maxDepth, currentDepth + 1, out);
    }
  }
  return out;
}

let cachedCatalog = null;
let cachedAt = 0;
let cachedRoot = '';

function normalizeSkillIds(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const val = String(item == null ? '' : item).trim().slice(0, 120);
    if (!val) continue;
    const key = val.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(val);
    if (out.length >= MAX_NODE_SKILLS) break;
  }
  return out;
}

function scanAllSkills({ projectRoot = '', force = false } = {}) {
  const normRoot = projectRoot ? path.resolve(projectRoot) : '';
  const now = Date.now();
  if (
    !force &&
    cachedCatalog &&
    cachedRoot === normRoot &&
    now - cachedAt < CACHE_TTL_MS
  ) {
    return cachedCatalog;
  }

  const cellSpecs = getCellSpecs(normRoot);
  const allSkills = [];
  const cells = [];

  for (const cell of cellSpecs) {
    const seenInCell = new Set();
    const cellSkills = [];

    for (const rootSpec of cell.roots) {
      if (!rootSpec.dir || !fs.existsSync(rootSpec.dir)) continue;
      const files = walkForSkillFiles(rootSpec.dir, rootSpec.maxDepth || 2);
      for (const file of files) {
        const parsed = parseSkillMarkdown(file);
        const folderName = path.basename(path.dirname(file));
        const skillName = parsed.name || folderName;
        const dedupeKey = skillName.toLowerCase();
        if (seenInCell.has(dedupeKey)) continue;
        seenInCell.add(dedupeKey);

        const isSystem =
          Boolean(rootSpec.builtin) ||
          slashPath(file).toLowerCase().includes('/.system/');

        let realPathNorm = slashPath(file);
        try {
          realPathNorm = slashPath(fs.realpathSync(file));
        } catch {}

        const item = {
          id: `${cell.id}:${skillName}`,
          name: skillName,
          folderName,
          description: parsed.description || '',
          source: cell.id,
          sourceShort: cell.short,
          sourceLabel: cell.label,
          sourceLabelEn: cell.labelEn,
          color: cell.color,
          scope: cell.scope,
          isBuiltin: isSystem,
          skillFile: slashPath(file),
          skillDir: slashPath(path.dirname(file)),
          realSkillFile: realPathNorm,
        };
        cellSkills.push(item);
        allSkills.push(item);
      }
    }

    cellSkills.sort((a, b) => {
      if (a.isBuiltin !== b.isBuiltin) return a.isBuiltin ? 1 : -1;
      return a.name.localeCompare(b.name);
    });

    cells.push({
      id: cell.id,
      short: cell.short,
      label: cell.label,
      labelEn: cell.labelEn,
      color: cell.color,
      scope: cell.scope,
      roots: cell.roots.map((r) => slashPath(r.dir)),
      totalCount: cellSkills.length,
      count: cellSkills.length,
      skills: cellSkills,
    });
  }

  cachedCatalog = { projectRoot: slashPath(normRoot), cells, skills: allSkills };
  cachedRoot = normRoot;
  cachedAt = now;
  return cachedCatalog;
}

function matchesQuery(skill, tokens) {
  if (!tokens.length) return true;
  const hay = [
    skill.id,
    skill.name,
    skill.folderName,
    skill.description,
    skill.source,
    skill.sourceShort,
    skill.sourceLabel,
    skill.sourceLabelEn,
    skill.skillFile,
  ]
    .join(' ')
    .toLowerCase();
  return tokens.every((tok) => hay.includes(tok));
}

function listSkills({ projectRoot = '', query = '', force = false } = {}) {
  const catalog = scanAllSkills({ projectRoot, force });
  const q = String(query || '').trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];

  if (!tokens.length) {
    return {
      ok: true,
      query: '',
      total: catalog.skills.length,
      matched: catalog.skills.length,
      cells: catalog.cells,
      skills: catalog.skills,
    };
  }

  let matchedCount = 0;
  const filteredCells = catalog.cells.map((cell) => {
    const filtered = cell.skills.filter((s) => matchesQuery(s, tokens));
    matchedCount += filtered.length;
    return {
      ...cell,
      count: filtered.length,
      skills: filtered,
    };
  });

  return {
    ok: true,
    query: String(query || '').trim(),
    total: catalog.skills.length,
    matched: matchedCount,
    cells: filteredCells,
    skills: filteredCells.flatMap((c) => c.skills),
  };
}

const SOURCE_PRIORITY = ['local', 'agy', 'claude', 'codex', 'dsh', 'agents'];

/**
 * Resolve an array of skill selectors (either `source:name` like `agy:remotion-best-practices`
 * or bare skill names like `sound-effects`) to concrete discovered skill metadata objects.
 */
function resolveNodeSkills(selectors, { projectRoot = '' } = {}) {
  const list = normalizeSkillIds(selectors);
  if (!list.length) return [];
  const catalog = scanAllSkills({ projectRoot });
  const byId = new Map(catalog.skills.map((s) => [s.id.toLowerCase(), s]));
  const resolved = [];
  const seenReal = new Set();

  for (const raw of list) {
    const key = raw.toLowerCase();
    let hit = byId.get(key) || null;
    if (!hit) {
      const bare = key.includes(':') ? key.split(':').slice(1).join(':') : key;
      for (const src of SOURCE_PRIORITY) {
        const candidate =
          byId.get(`${src}:${bare}`) ||
          catalog.skills.find(
            (s) =>
              s.source === src &&
              (s.name.toLowerCase() === bare || s.folderName.toLowerCase() === bare)
          );
        if (candidate) {
          hit = candidate;
          break;
        }
      }
    }
    if (hit) {
      const dedupeKey = `${hit.name.toLowerCase()}|${hit.realSkillFile.toLowerCase()}`;
      if (!seenReal.has(dedupeKey)) {
        seenReal.add(dedupeKey);
        resolved.push(hit);
      }
    } else {
      resolved.push({
        id: raw,
        name: raw.includes(':') ? raw.split(':').slice(1).join(':') : raw,
        description: '',
        source: raw.includes(':') ? raw.split(':')[0] : 'custom',
        sourceShort: (raw.includes(':') ? raw.split(':')[0] : 'SKILL').toUpperCase(),
        skillFile: '',
        skillDir: '',
        missing: true,
      });
    }
  }
  return resolved;
}

/**
 * Sync/link a global skill into `<projectRoot>/.agents/skills/<folderName>` so it becomes
 * available in the project's `local` cell as well.
 */
function syncSkillToProjectLocal(skillSelector, projectRoot) {
  if (!projectRoot) throw new Error('项目根目录未配置');
  const hits = resolveNodeSkills([skillSelector], { projectRoot });
  const skill = hits[0];
  if (!skill || skill.missing || !skill.skillDir || !fs.existsSync(skill.skillDir)) {
    throw new Error(`未找到可同步的 Skill: ${skillSelector}`);
  }
  const destRoot = path.join(path.resolve(projectRoot), '.agents', 'skills');
  fs.mkdirSync(destRoot, { recursive: true });
  const destDir = path.join(destRoot, skill.folderName || skill.name);
  if (!fs.existsSync(destDir)) {
    try {
      fs.symlinkSync(
        path.resolve(skill.skillDir),
        destDir,
        process.platform === 'win32' ? 'junction' : 'dir'
      );
    } catch {
      fs.cpSync(path.resolve(skill.skillDir), destDir, { recursive: true });
    }
  }
  // Invalidate cache so immediate refresh sees it in `local`
  cachedAt = 0;
  return {
    ok: true,
    localDir: slashPath(destDir),
    localId: `local:${skill.name}`,
  };
}

module.exports = {
  MAX_NODE_SKILLS,
  normalizeSkillIds,
  scanAllSkills,
  listSkills,
  resolveNodeSkills,
  syncSkillToProjectLocal,
};
