import React, { useMemo, useState } from 'react';
import { useI18n } from './i18n.js';

const SOURCE_PRIORITY = ['local', 'agy', 'claude', 'codex', 'dsh', 'agents'];

export const CELL_STYLE_META = {
  local: { icon: '📁', short: 'LOCAL', color: '#e8b45f', badgeClass: 'cell-local' },
  claude: { icon: '🟠', short: 'CC', color: '#f59e0b', badgeClass: 'cell-claude' },
  agy: { icon: '🟢', short: 'AGY', color: '#6fcf97', badgeClass: 'cell-agy' },
  codex: { icon: '🔵', short: 'CDX', color: '#6aa9f0', badgeClass: 'cell-codex' },
  dsh: { icon: '🟣', short: 'DSH', color: '#b79bf0', badgeClass: 'cell-dsh' },
  agents: { icon: '⚪', short: 'AGENTS', color: '#62c6c9', badgeClass: 'cell-agents' },
};

/**
 * Resolve an array of skill selectors (`source:name` or bare `name`) against the loaded catalog
 * for badge rendering on NodeCard & Inspector.
 */
export function resolveMountedSkills(selectors, catalog) {
  const list = Array.isArray(selectors) ? selectors.filter(Boolean) : [];
  if (!list.length) return [];
  const all = Array.isArray(catalog?.skills) ? catalog.skills : [];
  const byId = new Map(all.map((item) => [String(item.id).toLowerCase(), item]));

  return list.map((raw) => {
    const key = String(raw).trim();
    const lower = key.toLowerCase();
    let hit = byId.get(lower) || null;
    if (!hit) {
      const bare = lower.includes(':') ? lower.split(':').slice(1).join(':') : lower;
      for (const src of SOURCE_PRIORITY) {
        const candidate =
          byId.get(`${src}:${bare}`) ||
          all.find(
            (s) =>
              s.source === src &&
              (String(s.name).toLowerCase() === bare ||
                String(s.folderName || '').toLowerCase() === bare)
          );
        if (candidate) {
          hit = candidate;
          break;
        }
      }
    }
    if (hit) {
      return {
        selector: key,
        id: hit.id,
        name: hit.name,
        description: hit.description || '',
        source: hit.source,
        sourceShort: hit.sourceShort || CELL_STYLE_META[hit.source]?.short || 'SKILL',
        color: hit.color || CELL_STYLE_META[hit.source]?.color || '#e8b45f',
        skillFile: hit.skillFile || '',
        isBuiltin: Boolean(hit.isBuiltin),
      };
    }
    const parts = key.includes(':') ? key.split(':') : ['custom', key];
    const src = parts[0].toLowerCase();
    const name = parts.slice(1).join(':') || key;
    return {
      selector: key,
      id: key,
      name,
      description: '',
      source: src,
      sourceShort: CELL_STYLE_META[src]?.short || src.toUpperCase().slice(0, 6),
      color: CELL_STYLE_META[src]?.color || '#8b9bb4',
      skillFile: '',
      missing: true,
    };
  });
}

function getSkillMountStatus(cellSkill, targetSelectors, catalog) {
  const list = Array.isArray(targetSelectors) ? targetSelectors : [];
  const skillIdLower = String(cellSkill.id).toLowerCase();
  const skillNameLower = String(cellSkill.name).toLowerCase();

  for (const raw of list) {
    const lower = String(raw || '').trim().toLowerCase();
    if (!lower) continue;
    if (lower === skillIdLower) {
      return { mounted: true, exact: true, selector: raw };
    }
    if (!lower.includes(':') && lower === skillNameLower) {
      const resolved = resolveMountedSkills([raw], catalog)[0];
      if (resolved && String(resolved.id).toLowerCase() === skillIdLower) {
        return { mounted: true, exact: true, selector: raw };
      }
      return { mounted: false, sameNameOtherSource: true, selector: raw };
    }
    if (lower.includes(':') && lower.split(':').slice(1).join(':') === skillNameLower) {
      return { mounted: false, sameNameOtherSource: true, selector: raw };
    }
  }
  return { mounted: false, exact: false, selector: null };
}

export function toggleSkillSelector(currentSelectors, cellSkill, catalog) {
  const list = Array.isArray(currentSelectors) ? [...currentSelectors] : [];
  const status = getSkillMountStatus(cellSkill, list, catalog);
  const nameLower = String(cellSkill.name).toLowerCase();
  const idLower = String(cellSkill.id).toLowerCase();

  if (status.mounted) {
    return list.filter((raw) => {
      const lower = String(raw || '').trim().toLowerCase();
      if (lower === idLower) return false;
      if (!lower.includes(':') && lower === nameLower) return false;
      return true;
    });
  }

  // Replace any other-source selector of the same skill name, then add explicit `source:name` id
  const cleaned = list.filter((raw) => {
    const lower = String(raw || '').trim().toLowerCase();
    const bare = lower.includes(':') ? lower.split(':').slice(1).join(':') : lower;
    return bare !== nameLower;
  });
  cleaned.push(cellSkill.id);
  return cleaned;
}

function filterCatalogCells(catalog, queryText) {
  const cells = Array.isArray(catalog?.cells) ? catalog.cells : [];
  const q = String(queryText || '').trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  if (!tokens.length) {
    return {
      cells,
      matched: cells.reduce((sum, c) => sum + (c.skills?.length || 0), 0),
      total: catalog?.total || cells.reduce((sum, c) => sum + (c.totalCount || c.skills?.length || 0), 0),
    };
  }
  let matched = 0;
  const nextCells = cells.map((cell) => {
    const filtered = (cell.skills || []).filter((skill) => {
      const hay = [
        skill.id,
        skill.name,
        skill.folderName,
        skill.description,
        skill.source,
        skill.sourceShort,
        skill.sourceLabel,
        skill.skillFile,
      ]
        .join(' ')
        .toLowerCase();
      return tokens.every((tok) => hay.includes(tok));
    });
    matched += filtered.length;
    return {
      ...cell,
      count: filtered.length,
      skills: filtered,
    };
  });
  return {
    cells: nextCells,
    matched,
    total: catalog?.total || cells.reduce((sum, c) => sum + (c.totalCount || 0), 0),
  };
}

/**
 * Project Directory Sidebar Card:
 * Embedded directly in the Project Directory panel (`Inspector.jsx` when no node is selected).
 * Provides Global Skill Search + per-CLI/Tool Cells (`local`, `claude`, `agy`, `codex`, `dsh`, `agents`)
 * and lets users mount skills directly onto Project Pinned or any Task Card.
 */
export function ProjectSkillLibraryCard({
  state,
  catalog,
  loading,
  onRefresh,
  onSyncLocal,
  onToggleNodeSkill,
  onToggleProjectSkill,
  onOpenModal,
}) {
  const { isEn } = useI18n();
  const [query, setQuery] = useState('');
  const [targetId, setTargetId] = useState('__project__');
  const [collapsedCells, setCollapsedCells] = useState({});
  const [hideBuiltin, setHideBuiltin] = useState(false);

  const nodes = state?.nodes || [];
  const targetNode = targetId !== '__project__' ? nodes.find((n) => n.id === targetId) || null : null;
  const activeSelectors = targetNode
    ? targetNode.skills || []
    : state?.project?.pinnedSkills || [];

  const filtered = useMemo(() => {
    const base = filterCatalogCells(catalog, query);
    if (!hideBuiltin) return base;
    let matched = 0;
    const cells = base.cells.map((cell) => {
      const list = (cell.skills || []).filter((s) => !s.isBuiltin);
      matched += list.length;
      return { ...cell, count: list.length, skills: list };
    });
    return { ...base, cells, matched };
  }, [catalog, query, hideBuiltin]);

  const handleToggleSkill = (skill) => {
    if (targetNode) {
      onToggleNodeSkill?.(targetNode.id, skill);
    } else {
      onToggleProjectSkill?.(skill);
    }
  };

  return (
    <div className="project-skill-card" data-testid="project-skill-library-card">
      <div className="psc-head">
        <div className="psc-title-wrap">
          <span className="psc-kicker">SKILL LIBRARY · 多源 SKILL 库</span>
          <div className="psc-title-row">
            <strong>{isEn ? 'Local & Global CLI Skills' : '本地与全局 CLI Skill 库'}</strong>
            <span className="psc-total-badge">
              {filtered.matched}/{filtered.total}
            </span>
          </div>
        </div>
        <div className="psc-head-actions">
          <button
            type="button"
            className="btn tiny"
            disabled={loading}
            title={isEn ? 'Rescan local & global skill directories' : '重新扫描项目本地与全局 CLI Skill 目录'}
            onClick={() => onRefresh?.(true)}
          >
            {loading ? '…' : '↻'}
          </button>
          <button
            type="button"
            className="btn tiny ai-chip"
            title={isEn ? 'Open full multi-cell Skill Library matrix' : '展开大图谱多 Cell Skill 库矩阵'}
            onClick={() => onOpenModal?.(targetNode ? targetNode.id : null, query)}
          >
            ⤢ {isEn ? 'Matrix' : '全库'}
          </button>
        </div>
      </div>

      <div className="psc-search-row">
        <input
          type="search"
          className="psc-search-input"
          data-testid="project-skill-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={
            isEn
              ? 'Search local & global skills (name, CLI, topic)...'
              : '搜索全局与本地 Skill（名称 / 描述 / CLI）...'
          }
        />
        {query && (
          <button
            type="button"
            className="psc-search-clear"
            onClick={() => setQuery('')}
            title={isEn ? 'Clear search' : '清空搜索'}
          >
            ×
          </button>
        )}
      </div>

      <div className="psc-target-row">
        <span className="psc-target-label">{isEn ? 'Mount to:' : '点击挂载到：'}</span>
        <select
          className="psc-target-select"
          data-testid="project-skill-target"
          value={targetNode ? targetNode.id : '__project__'}
          onChange={(event) => setTargetId(event.target.value)}
        >
          <option value="__project__">
            ★ {isEn ? 'Project Pinned Skills' : '项目常用收藏'} ({(state?.project?.pinnedSkills || []).length})
          </option>
          {nodes.map((n) => (
            <option key={n.id} value={n.id}>
              ▣ {n.title} ({(n.skills || []).length} skills)
            </option>
          ))}
        </select>
        <label className="psc-builtin-toggle" title={isEn ? 'Hide built-in system skills' : '隐藏系统内置 Skill'}>
          <input
            type="checkbox"
            checked={hideBuiltin}
            onChange={(e) => setHideBuiltin(e.target.checked)}
          />
          <span>{isEn ? 'Custom' : '仅自定义'}</span>
        </label>
      </div>

      <div className="psc-cells" data-testid="project-skill-cells">
        {filtered.cells.map((cell) => {
          const meta = CELL_STYLE_META[cell.id] || CELL_STYLE_META.agents;
          const isCollapsed = Boolean(collapsedCells[cell.id]);
          const skills = cell.skills || [];
          return (
            <div
              key={cell.id}
              className={`skill-cell skill-cell--compact ${meta.badgeClass} ${isCollapsed ? 'is-collapsed' : ''}`}
              data-cell-id={cell.id}
              style={{ '--cell-color': cell.color || meta.color }}
            >
              <button
                type="button"
                className="skill-cell-head"
                onClick={() =>
                  setCollapsedCells((prev) => ({ ...prev, [cell.id]: !prev[cell.id] }))
                }
              >
                <span className="skill-cell-dot" />
                <span className="skill-cell-short">{cell.short || meta.short}</span>
                <span className="skill-cell-title">
                  {isEn ? cell.labelEn || cell.label : cell.label}
                </span>
                <span className="skill-cell-count">{skills.length}</span>
                <span className="skill-cell-caret">{isCollapsed ? '▸' : '▾'}</span>
              </button>

              {!isCollapsed && (
                <div className="skill-cell-body">
                  {skills.length === 0 ? (
                    <div className="skill-cell-empty">
                      {query
                        ? isEn
                          ? 'No matching skills in this CLI cell'
                          : '该 CLI Cell 无匹配项'
                        : cell.id === 'local'
                          ? isEn
                            ? 'No project-local skills yet (click ↓ on any global skill to sync)'
                            : '当前项目暂无本地 Skill（点击下方全局 Skill 右侧 ↓ 可一键同步到本地）'
                          : isEn
                            ? 'No skills detected'
                            : '未检测到 Skill'}
                    </div>
                  ) : (
                    <div className="skill-pill-list">
                      {skills.map((skill) => {
                        const status = getSkillMountStatus(skill, activeSelectors, catalog);
                        return (
                          <div
                            key={skill.id}
                            className={`skill-chip-row ${status.mounted ? 'is-mounted' : ''} ${
                              status.sameNameOtherSource ? 'is-alt-mounted' : ''
                            }`}
                          >
                            <button
                              type="button"
                              className="skill-chip-btn"
                              onClick={() => handleToggleSkill(skill)}
                              title={`${skill.name} [${skill.sourceShort}]\n${skill.description || ''}\n${skill.skillFile}`}
                            >
                              <span className="skill-chip-check">
                                {status.mounted ? '✓' : '+'}
                              </span>
                              <span className="skill-chip-name">{skill.name}</span>
                              {skill.isBuiltin && (
                                <span className="skill-chip-sys">SYS</span>
                              )}
                            </button>
                            {cell.id !== 'local' && (
                              <button
                                type="button"
                                className="skill-chip-sync"
                                title={
                                  isEn
                                    ? 'Link into project local (.agents/skills)'
                                    : '一键同步/软链到项目本地 (.agents/skills)'
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSyncLocal?.(skill.id);
                                }}
                              >
                                ↓
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Full-Screen Multi-Cell Bento Grid Modal:
 * Allows searching across all local & global CLI skill libraries (`local`, `claude`, `agy`, `codex`, `dsh`, `agents`)
 * where each CLI/Tool sits in its own visual Cell, and configuring per-Task-Card skill loading.
 */
export function SkillLibraryModal({
  open,
  initialTargetNodeId = null,
  initialQuery = '',
  state,
  catalog,
  loading,
  onClose,
  onRefresh,
  onSyncLocal,
  onUpdateNodeSkills,
  onUpdateProjectSkills,
}) {
  const { isEn } = useI18n();
  const [query, setQuery] = useState(initialQuery || '');
  const [targetId, setTargetId] = useState(initialTargetNodeId || '__project__');
  const [hideBuiltin, setHideBuiltin] = useState(false);

  React.useEffect(() => {
    if (open) {
      setTargetId(initialTargetNodeId || '__project__');
      if (initialQuery) setQuery(initialQuery);
    }
  }, [open, initialTargetNodeId, initialQuery]);

  const nodes = state?.nodes || [];
  const targetNode = targetId !== '__project__' ? nodes.find((n) => n.id === targetId) || null : null;
  const activeSelectors = targetNode
    ? targetNode.skills || []
    : state?.project?.pinnedSkills || [];

  const mountedResolved = useMemo(
    () => resolveMountedSkills(activeSelectors, catalog),
    [activeSelectors, catalog]
  );

  const filtered = useMemo(() => {
    const base = filterCatalogCells(catalog, query);
    if (!hideBuiltin) return base;
    let matched = 0;
    const cells = base.cells.map((cell) => {
      const list = (cell.skills || []).filter((s) => !s.isBuiltin);
      matched += list.length;
      return { ...cell, count: list.length, skills: list };
    });
    return { ...base, cells, matched };
  }, [catalog, query, hideBuiltin]);

  if (!open) return null;

  const commitSelectors = (nextList) => {
    if (targetNode) {
      onUpdateNodeSkills?.(targetNode.id, nextList);
    } else {
      onUpdateProjectSkills?.(nextList);
    }
  };

  const handleToggle = (skill) => {
    const next = toggleSkillSelector(activeSelectors, skill, catalog);
    commitSelectors(next);
  };

  const handleRemoveSelector = (selector) => {
    commitSelectors(activeSelectors.filter((s) => s !== selector));
  };

  return (
    <div className="modal-backdrop skill-modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal skill-library-modal"
        data-testid="skill-library-modal"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-head skill-modal-head">
          <div>
            <span className="modal-kicker">
              SKILL MATRIX · 按任务卡精准加载 & 多 CLI 全局搜索
            </span>
            <h2>
              {targetNode
                ? isEn
                  ? `Task Card Skills · ${targetNode.title}`
                  : `配置任务卡专属 Skills · 「${targetNode.title}」`
                : isEn
                  ? 'Project Local & Global CLI Skill Library'
                  : '项目目录与多 CLI 全局 Skill 库'}
            </h2>
          </div>
          <div className="skill-modal-head-tools">
            <button
              type="button"
              className="btn tiny"
              disabled={loading}
              onClick={() => onRefresh?.(true)}
            >
              ↻ {isEn ? 'Rescan' : '刷新扫描'}
            </button>
            <button type="button" className="icon-btn" onClick={onClose}>
              ✕
            </button>
          </div>
        </header>

        <div className="skill-modal-toolbar">
          <div className="skill-modal-target">
            <span>{isEn ? 'Target:' : '挂载目标：'}</span>
            <select
              value={targetNode ? targetNode.id : '__project__'}
              onChange={(event) => setTargetId(event.target.value)}
            >
              <option value="__project__">
                ★ {isEn ? 'Project Pinned Skills' : '项目常用收藏 (Project Pinned)'}
              </option>
              {nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  ▣ {n.title} ({(n.skills || []).length} skills)
                </option>
              ))}
            </select>
          </div>

          <div className="skill-modal-search">
            <input
              type="search"
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={
                isEn
                  ? 'Global search across Local / Claude Code / AGY / Codex / DSH / .agents...'
                  : '全局搜索 Local / Claude Code / AGY / Codex / DSH / .agents 中的所有 Skill...'
              }
            />
          </div>

          <label className="psc-builtin-toggle">
            <input
              type="checkbox"
              checked={hideBuiltin}
              onChange={(event) => setHideBuiltin(event.target.checked)}
            />
            <span>{isEn ? 'Hide Builtin' : '隐藏系统内置'}</span>
          </label>
        </div>

        <div className="skill-modal-mounted-bar">
          <span className="smm-label">
            {targetNode
              ? isEn
                ? `Loaded into “${targetNode.title}” (${mountedResolved.length}):`
                : `本卡已挂载 (${mountedResolved.length})：`
              : isEn
                ? `Project Pinned (${mountedResolved.length}):`
                : `项目已收藏 (${mountedResolved.length})：`}
          </span>
          <div className="smm-list">
            {mountedResolved.length === 0 ? (
              <span className="smm-empty">
                {isEn
                  ? 'None selected — click any skill in the CLI cells below to load it into this Task Card.'
                  : '暂未挂载专属 Skill（保持纯净轻量上下文）— 点击下方任意 CLI Cell 中的 Skill 即可挂载。'}
              </span>
            ) : (
              mountedResolved.map((item) => (
                <span
                  key={item.selector}
                  className="smm-pill"
                  style={{ '--pill-color': item.color }}
                  title={item.skillFile || item.id}
                >
                  <i>{item.sourceShort}</i>
                  <strong>{item.name}</strong>
                  <button
                    type="button"
                    onClick={() => handleRemoveSelector(item.selector)}
                    title={isEn ? 'Remove' : '移除'}
                  >
                    ×
                  </button>
                </span>
              ))
            )}
          </div>
          {mountedResolved.length > 0 && (
            <button
              type="button"
              className="btn tiny"
              onClick={() => commitSelectors([])}
            >
              {isEn ? 'Clear All' : '清空'}
            </button>
          )}
        </div>

        <div className="skill-bento-grid">
          {filtered.cells.map((cell) => {
            const meta = CELL_STYLE_META[cell.id] || CELL_STYLE_META.agents;
            const skills = cell.skills || [];
            return (
              <section
                key={cell.id}
                className={`skill-bento-cell ${meta.badgeClass}`}
                data-bento-cell={cell.id}
                style={{ '--cell-color': cell.color || meta.color }}
              >
                <header className="sbc-head">
                  <div className="sbc-head-main">
                    <span className="skill-cell-dot" />
                    <span className="skill-cell-short">{cell.short || meta.short}</span>
                    <h3>{isEn ? cell.labelEn || cell.label : cell.label}</h3>
                  </div>
                  <span className="sbc-count">
                    {skills.length} / {cell.totalCount ?? skills.length}
                  </span>
                </header>
                <div className="sbc-roots" title={(cell.roots || []).join('\n')}>
                  {(cell.roots || [])[0] || ''}
                </div>
                <div className="sbc-list">
                  {skills.length === 0 ? (
                    <div className="skill-cell-empty">
                      {query
                        ? isEn
                          ? 'No matches in this cell'
                          : '无匹配 Skill'
                        : isEn
                          ? 'No skills in this directory'
                          : '该目录暂无 Skill'}
                    </div>
                  ) : (
                    skills.map((skill) => {
                      const status = getSkillMountStatus(skill, activeSelectors, catalog);
                      return (
                        <div
                          key={skill.id}
                          className={`sbc-item ${status.mounted ? 'is-mounted' : ''}`}
                        >
                          <button
                            type="button"
                            className="sbc-item-main"
                            onClick={() => handleToggle(skill)}
                            title={skill.skillFile}
                          >
                            <div className="sbc-item-top">
                              <span className="sbc-check">{status.mounted ? '✓' : '+'}</span>
                              <strong>{skill.name}</strong>
                              {skill.isBuiltin && <span className="skill-chip-sys">BUILTIN</span>}
                              {status.sameNameOtherSource && !status.mounted && (
                                <span className="skill-chip-alt">
                                  {isEn ? 'other source active' : '其他源已选'}
                                </span>
                              )}
                            </div>
                            {skill.description && (
                              <p className="sbc-desc">{skill.description}</p>
                            )}
                          </button>
                          {cell.id !== 'local' && (
                            <button
                              type="button"
                              className="sbc-sync-btn"
                              title={
                                isEn
                                  ? 'Sync/link to project local (.agents/skills)'
                                  : '同步/软链到当前项目本地 (.agents/skills)'
                              }
                              onClick={() => onSyncLocal?.(skill.id)}
                            >
                              ↓ Local
                            </button>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </section>
            );
          })}
        </div>

        <footer className="modal-foot skill-modal-foot">
          <span className="skill-modal-note">
            {isEn
              ? 'Mounted skills are injected into task-card system prompts and staged into AGY session workspaces.'
              : '每个任务卡仅注入其勾选的专属 Skill（写入会话系统提示词并自动挂载至 AGY 会话工作区），互不污染上下文。'}
          </span>
          <button type="button" className="btn primary" onClick={onClose}>
            {isEn ? 'Done' : '完成配置'}
          </button>
        </footer>
      </div>
    </div>
  );
}
