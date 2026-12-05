import React, { useEffect, useRef, useState } from 'react';

function percentOf(items) {
  if (!items.length) return 0;
  return Math.round((items.filter((item) => item.done).length / items.length) * 100);
}

export default function TodoList({
  todos = [],
  groups = [],
  open = true,
  onToggleOpen,
  onAdd,
  onMoveTodo,
  onToggle,
  onUpdate,
  onDelete,
  onReorder,
  onClearDone,
  onAddGroup,
  onRenameGroup,
  onDeleteGroup,
  busy = false,
}) {
  const [draft, setDraft] = useState('');
  const [groupDraft, setGroupDraft] = useState('');
  const [addingGroupId, setAddingGroupId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [editingText, setEditingText] = useState('');
  const [editingGroupId, setEditingGroupId] = useState(null);
  const [editingGroupTitle, setEditingGroupTitle] = useState('');
  const [collapsed, setCollapsed] = useState(() => new Set());
  const [dragId, setDragId] = useState(null);
  const [dragOverGroup, setDragOverGroup] = useState(null);
  const editRef = useRef(null);
  const addRef = useRef(null);
  const groupEditRef = useRef(null);

  const list = groups.length
    ? groups
    : [{ id: 'default', title: '收件箱', createdAt: null }];
  const grouped = list.map((group) => {
    const items = todos.filter((todo) => todo.groupId === group.id);
    return { ...group, items, percent: percentOf(items) };
  });
  const doneCount = todos.filter((todo) => todo.done).length;
  const overall = percentOf(todos);

  useEffect(() => {
    if (editingId && !todos.some((todo) => todo.id === editingId)) {
      setEditingId(null);
    }
  }, [editingId, todos]);

  useEffect(() => {
    if (editingId && editRef.current) {
      editRef.current.focus();
      editRef.current.select();
    }
  }, [editingId]);

  useEffect(() => {
    if (addingGroupId && addRef.current) addRef.current.focus();
  }, [addingGroupId]);

  useEffect(() => {
    if (editingGroupId && groupEditRef.current) {
      groupEditRef.current.focus();
      groupEditRef.current.select();
    }
  }, [editingGroupId]);

  function toggleCollapsed(groupId) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  }

  function submitDraft(event, groupId) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    onAdd(text, groupId);
    setDraft('');
    setAddingGroupId(null);
  }

  function submitGroup(event) {
    event.preventDefault();
    const title = groupDraft.trim();
    if (!title || busy) return;
    onAddGroup(title);
    setGroupDraft('');
  }

  function beginEdit(todo) {
    setEditingId(todo.id);
    setEditingText(todo.text);
  }

  function commitEdit() {
    if (!editingId) return;
    const text = editingText.trim();
    const current = todos.find((todo) => todo.id === editingId);
    if (current && text && text !== current.text) onUpdate(editingId, { text });
    setEditingId(null);
    setEditingText('');
  }

  function beginGroupEdit(group) {
    setEditingGroupId(group.id);
    setEditingGroupTitle(group.title);
  }

  function commitGroupEdit() {
    if (!editingGroupId) return;
    const title = editingGroupTitle.trim();
    const current = groups.find((group) => group.id === editingGroupId);
    if (current && title && title !== current.title) onRenameGroup(editingGroupId, title);
    setEditingGroupId(null);
    setEditingGroupTitle('');
  }

  function handleDrop(groupId, beforeId) {
    const moving = dragId;
    setDragId(null);
    setDragOverGroup(null);
    if (!moving || !onMoveTodo) return;
    const current = todos.find((todo) => todo.id === moving);
    if (!current) return;
    if (current.groupId === groupId) {
      if (beforeId === moving) return;
      const groupItems = todos
        .filter((todo) => todo.groupId === groupId && todo.id !== moving)
        .map((todo) => todo.id);
      let index = groupItems.length;
      if (beforeId) {
        const found = groupItems.indexOf(beforeId);
        if (found >= 0) index = found;
      }
      groupItems.splice(index, 0, moving);
      onReorder(groupItems, groupId);
      return;
    }
    onMoveTodo(moving, groupId, beforeId || null);
  }

  function removeGroup(group) {
    const count = group.items.length;
    const message = count
      ? `删除分组「${group.title}」以及里面的 ${count} 条待办？`
      : `删除分组「${group.title}」？`;
    if (window.confirm(message)) onDeleteGroup(group.id);
  }

  return (
    <section className={`rail-todos ${open ? '' : 'is-collapsed'}`}>
      <button
        type="button"
        className="todo-head"
        onClick={onToggleOpen}
        title={open ? '收起 TODO' : '展开 TODO'}
        aria-expanded={open}
      >
        <span className="rail-kicker">TODO · 手动备忘</span>
        <span className="todo-head-right">
          <span className="todo-count">
            {doneCount}/{todos.length}
          </span>
          <span className="todo-chevron">{open ? '▾' : '▸'}</span>
        </span>
      </button>

      {open && (
        <>
          <div className="todo-overall" title={`总完成度 ${overall}%`}>
            <div className="todo-progress">
              <span style={{ width: `${overall}%` }} />
            </div>
            <span className="todo-overall-label">{overall}%</span>
          </div>

          <div className="todo-groups">
            {grouped.map((group) => {
              const isCollapsed = collapsed.has(group.id);
              const over = dragOverGroup === group.id;
              return (
                <div
                  key={group.id}
                  className={`todo-group ${over ? 'is-drop-target' : ''} ${
                    isCollapsed ? 'is-collapsed' : ''
                  }`}
                  onDragOver={(event) => {
                    if (!dragId) return;
                    event.preventDefault();
                    event.stopPropagation();
                    setDragOverGroup(group.id);
                  }}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget)) {
                      setDragOverGroup((value) => (value === group.id ? null : value));
                    }
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    handleDrop(group.id, null);
                  }}
                >
                  <div className="todo-group-head">
                    <button
                      type="button"
                      className="todo-group-chevron"
                      onClick={() => toggleCollapsed(group.id)}
                      title={isCollapsed ? '展开分组' : '收起分组'}
                      aria-expanded={!isCollapsed}
                    >
                      {isCollapsed ? '▸' : '▾'}
                    </button>
                    {editingGroupId === group.id ? (
                      <input
                        ref={groupEditRef}
                        className="todo-group-title-edit"
                        value={editingGroupTitle}
                        maxLength={40}
                        onChange={(event) => setEditingGroupTitle(event.target.value)}
                        onBlur={commitGroupEdit}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            commitGroupEdit();
                          } else if (event.key === 'Escape') {
                            event.preventDefault();
                            setEditingGroupId(null);
                          }
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        className="todo-group-title"
                        title="双击重命名分组"
                        onDoubleClick={() => beginGroupEdit(group)}
                      >
                        {group.title}
                      </button>
                    )}
                    <span className="todo-group-count">{group.items.length}</span>
                    <button
                      type="button"
                      className="todo-group-add"
                      title={`在「${group.title}」添加待办`}
                      onClick={() => {
                        setAddingGroupId(group.id);
                        setDraft('');
                        setCollapsed((prev) => {
                          const next = new Set(prev);
                          next.delete(group.id);
                          return next;
                        });
                      }}
                    >
                      +
                    </button>
                    <button
                      type="button"
                      className="todo-group-del"
                      title="删除分组"
                      onClick={() => removeGroup(group)}
                    >
                      ×
                    </button>
                  </div>

                  {!isCollapsed && (
                    <>
                      <div className="todo-group-progress">
                        <span style={{ width: `${group.percent}%` }} />
                      </div>
                      <div className="todo-group-body">
                        {group.items.map((todo) => (
                          <div
                            key={todo.id}
                            className={`todo-row ${todo.done ? 'is-done' : ''} ${
                              dragId === todo.id ? 'is-dragging' : ''
                            }`}
                            draggable={editingId !== todo.id}
                            onDragStart={(event) => {
                              setDragId(todo.id);
                              event.dataTransfer.effectAllowed = 'move';
                              event.dataTransfer.setData('text/plain', todo.id);
                            }}
                            onDragOver={(event) => {
                              if (!dragId) return;
                              event.preventDefault();
                              event.stopPropagation();
                              setDragOverGroup(group.id);
                            }}
                            onDrop={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              handleDrop(group.id, todo.id);
                            }}
                            onDragEnd={() => {
                              setDragId(null);
                              setDragOverGroup(null);
                            }}
                          >
                            <button
                              type="button"
                              className="todo-check"
                              onClick={() => onToggle(todo.id, !todo.done)}
                              title={todo.done ? '标记未完成' : '标记完成'}
                              aria-label={todo.done ? '标记未完成' : '标记完成'}
                            >
                              {todo.done ? '✓' : ''}
                            </button>
                            {editingId === todo.id ? (
                              <input
                                ref={editRef}
                                className="todo-edit"
                                value={editingText}
                                maxLength={300}
                                onChange={(event) => setEditingText(event.target.value)}
                                onBlur={commitEdit}
                                onKeyDown={(event) => {
                                  if (event.key === 'Enter') {
                                    event.preventDefault();
                                    commitEdit();
                                  } else if (event.key === 'Escape') {
                                    event.preventDefault();
                                    setEditingId(null);
                                  }
                                }}
                              />
                            ) : (
                              <button
                                type="button"
                                className="todo-text"
                                title="双击编辑，拖拽到其他分组"
                                onDoubleClick={() => beginEdit(todo)}
                              >
                                {todo.text}
                              </button>
                            )}
                            <button
                              type="button"
                              className="todo-del"
                              onClick={() => onDelete(todo.id)}
                              title="删除这条待办"
                              aria-label="删除"
                            >
                              ×
                            </button>
                          </div>
                        ))}

                        {addingGroupId === group.id && (
                          <form
                            className="todo-add inline"
                            onSubmit={(event) => submitDraft(event, group.id)}
                          >
                            <input
                              ref={addRef}
                              value={draft}
                              onChange={(event) => setDraft(event.target.value)}
                              placeholder="添加一条待办，Enter 保存"
                              maxLength={300}
                              disabled={busy}
                              onKeyDown={(event) => {
                                if (event.key === 'Escape') {
                                  event.preventDefault();
                                  setAddingGroupId(null);
                                  setDraft('');
                                }
                              }}
                            />
                            <button type="submit" disabled={!draft.trim() || busy} title="保存">
                              +
                            </button>
                          </form>
                        )}

                        {!group.items.length && !addingGroupId && dragId && (
                          <p className="todo-empty">放开，放到「{group.title}」</p>
                        )}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>

          <form className="todo-group-add-form" onSubmit={submitGroup}>
            <input
              value={groupDraft}
              onChange={(event) => setGroupDraft(event.target.value)}
              placeholder="+ 新建分组，Enter 保存"
              maxLength={40}
              disabled={busy}
            />
            <button type="submit" disabled={!groupDraft.trim() || busy} title="新建分组">
              +
            </button>
          </form>

          <div className="todo-foot">
            <span>拖拽到分组 · 双击编辑</span>
            {doneCount > 0 && (
              <button type="button" onClick={() => onClearDone()} title="清除所有已完成">
                清除已完成
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
