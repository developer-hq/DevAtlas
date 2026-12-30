import React, { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { useI18n } from './i18n.js';
import { confirmDialog } from './confirm.js';
import PathAutocompleteInput from './PathAutocompleteInput.jsx';

const EMPTY_HOST = {
  alias: '',
  hostName: '',
  user: 'root',
  port: 22,
  identityFile: '',
  proxyJump: '',
  password: '',
};

/**
 * VS Code Remote-SSH + Port Forwarding Manager Modal.
 *
 * Tabs:
 *  1. hosts   — Reads & edits ~/.ssh/config directly, tests connection, browses remote folders,
 *               and opens any remote folder as a native DevAtlas SSH Remote workspace.
 *  2. ports   — Manages dynamic SSH Local Port Forwards (`127.0.0.1:local -> remoteHost:remotePort`),
 *               scans live remote listening ports via `ss`/`netstat`, and opens forwarded URLs in browser.
 */
export default function SshRemoteModal({
  open,
  initialTab = 'hosts',
  sshStatus,
  onConnected,
  onDisconnected,
  onStatusChange,
  onOpenInNewWindow,
  onNotify,
  onClose,
}) {
  const { isEn } = useI18n();
  const [tab, setTab] = useState(initialTab);
  const [hosts, setHosts] = useState([]);
  const [configFile, setConfigFile] = useState('');
  const [loading, setLoading] = useState(false);

  // Add / Edit host form
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_HOST);
  const [testingAlias, setTestingAlias] = useState('');
  const [testResult, setTestResult] = useState(null);

  // Remote folder picker state
  const [browsingHost, setBrowsingHost] = useState(null); // host object + password
  const [remotePath, setRemotePath] = useState('~');
  const [remoteParent, setRemoteParent] = useState('');
  const [remoteRoots, setRemoteRoots] = useState([]);
  const [remoteEntries, setRemoteEntries] = useState([]);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteError, setRemoteError] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [passwordInput, setPasswordInput] = useState('');
  const [newDirOpen, setNewDirOpen] = useState(false);
  const [newDirName, setNewDirName] = useState('');

  // Port forwarding tab state
  const [forwards, setForwards] = useState([]);
  const [autoForwardEnabled, setAutoForwardEnabled] = useState(
    sshStatus?.autoForwardEnabled !== false
  );
  const [autoFwdBusy, setAutoFwdBusy] = useState(false);
  const [fwdHost, setFwdHost] = useState('');
  const [fwdRemotePort, setFwdRemotePort] = useState('');
  const [fwdLocalPort, setFwdLocalPort] = useState('');
  const [fwdRemoteHost, setFwdRemoteHost] = useState('127.0.0.1');
  const [fwdLabel, setFwdLabel] = useState('');
  const [fwdBusy, setFwdBusy] = useState(false);
  const [scannedPorts, setScannedPorts] = useState([]);
  const [scanning, setScanning] = useState(false);

  const onStatusChangeRef = React.useRef(onStatusChange);
  const onNotifyRef = React.useRef(onNotify);
  onStatusChangeRef.current = onStatusChange;
  onNotifyRef.current = onNotify;

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getSshStatus();
      if (Array.isArray(res?.hosts)) setHosts(res.hosts);
      if (res?.configFile) setConfigFile(res.configFile);
      if (Array.isArray(res?.forwards)) setForwards(res.forwards);
      if (typeof res?.autoForwardEnabled === 'boolean') {
        setAutoForwardEnabled(res.autoForwardEnabled);
      }
      if (res?.session?.host) setFwdHost((prev) => prev || res.session.host);
      onStatusChangeRef.current?.(res);
    } catch (err) {
      onNotifyRef.current?.(err.message || '加载 SSH 配置失败', 'error');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab || 'hosts');
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    loadStatus();
  }, [open, loadStatus]);

  useEffect(() => {
    if (Array.isArray(sshStatus?.forwards)) setForwards(sshStatus.forwards);
    if (typeof sshStatus?.autoForwardEnabled === 'boolean') {
      setAutoForwardEnabled(sshStatus.autoForwardEnabled);
    }
    if (sshStatus?.session?.host) setFwdHost((prev) => prev || sshStatus.session.host);
  }, [sshStatus]);

  const loadRemoteDir = useCallback(async (hostObj, dirPath = '') => {
    if (!hostObj) return;
    setRemoteLoading(true);
    setRemoteError('');
    try {
      const res = await api.listRemoteDir({
        alias: hostObj.alias,
        host: hostObj.alias || hostObj.hostName,
        hostName: hostObj.hostName,
        user: hostObj.user,
        port: hostObj.port,
        identityFile: hostObj.identityFile,
        proxyJump: hostObj.proxyJump,
        password: hostObj.password || '',
        path: dirPath,
      });
      setRemotePath(res.current || dirPath || '~');
      setRemoteParent(res.parent || '');
      setRemoteRoots(Array.isArray(res.roots) ? res.roots : []);
      setRemoteEntries(Array.isArray(res.entries) ? res.entries : []);
    } catch (err) {
      setRemoteError(err.message || '读取远端目录失败');
    } finally {
      setRemoteLoading(false);
    }
  }, []);

  if (!open) return null;

  const activeSession = sshStatus?.session || null;

  const handleSaveHost = async (e) => {
    e.preventDefault();
    try {
      const res = await api.saveSshHost(form);
      if (Array.isArray(res?.hosts)) setHosts(res.hosts);
      setFormOpen(false);
      setForm(EMPTY_HOST);
      onNotify?.(isEn ? 'Saved to ~/.ssh/config' : '已保存到 ~/.ssh/config', 'ok');
    } catch (err) {
      onNotify?.(err.message || '保存失败', 'error');
    }
  };

  const handleDeleteHost = async (alias) => {
    const ok = await confirmDialog(
      isEn ? `Remove Host "${alias}" from ~/.ssh/config?` : `从 ~/.ssh/config 移除主机「${alias}」？`,
      { danger: true }
    );
    if (!ok) return;
    try {
      const res = await api.deleteSshHost(alias);
      if (Array.isArray(res?.hosts)) setHosts(res.hosts);
      onNotify?.(isEn ? 'Host removed' : '已移除主机配置', 'ok');
    } catch (err) {
      onNotify?.(err.message || '删除失败', 'error');
    }
  };

  const handleTestHost = async (hostObj) => {
    setTestingAlias(hostObj.alias || hostObj.hostName);
    setTestResult(null);
    try {
      const res = await api.testSshHost({
        ...hostObj,
        password: passwordInput || hostObj.password || '',
      });
      setTestResult({ ok: true, host: hostObj.alias || hostObj.hostName, info: res });
      onNotify?.(
        isEn
          ? `Connected to ${res.host} (${res.nodeVersion || 'no node'})`
          : `连接成功：${res.host}（Node ${res.nodeVersion || '未检测'}）`,
        'ok'
      );
    } catch (err) {
      setTestResult({ ok: false, host: hostObj.alias || hostObj.hostName, error: err.message });
      onNotify?.(err.message || 'SSH 测试失败', 'error');
    } finally {
      setTestingAlias('');
    }
  };

  const handleOpenFolderBrowser = (hostObj) => {
    const enriched = { ...hostObj, password: passwordInput || hostObj.password || '' };
    setBrowsingHost(enriched);
    setRemotePath('~');
    setRemoteEntries([]);
    setRemoteError('');
    loadRemoteDir(enriched, '~');
  };

  const handleConnectRemote = async (hostObj, targetRoot, stopRunning = false) => {
    setConnecting(true);
    setRemoteError('');
    try {
      const res = await api.connectSsh({
        alias: hostObj.alias,
        host: hostObj.alias || hostObj.hostName,
        hostName: hostObj.hostName,
        user: hostObj.user,
        port: hostObj.port,
        identityFile: hostObj.identityFile,
        proxyJump: hostObj.proxyJump,
        password: hostObj.password || passwordInput || '',
        remoteRoot: targetRoot || '~',
        stopRunning,
      });
      onNotify?.(
        isEn
          ? `Connected to SSH ${res.session.host}:${res.session.remoteRoot}`
          : `已连接 SSH 远端：${res.session.host}:${res.session.remoteRoot}`,
        'ok'
      );
      setBrowsingHost(null);
      onConnected?.(res);
      onClose?.();
    } catch (err) {
      if (err?.status === 409 && err?.data?.requiresConfirm) {
        const ok = await confirmDialog(
          err.message ||
            (isEn
              ? 'Stop running local terminals and switch to SSH?'
              : '切换至 SSH 远端工作区将停止当前本地运行中的终端，继续？')
        );
        if (ok) {
          setConnecting(false);
          return handleConnectRemote(hostObj, targetRoot, true);
        }
      } else {
        setRemoteError(err.message || 'SSH 连接失败');
        onNotify?.(err.message || 'SSH 连接失败', 'error');
      }
    } finally {
      setConnecting(false);
    }
  };

  const handleCreateRemoteDir = async () => {
    const name = newDirName.trim();
    if (!name || !browsingHost || !remotePath) return;
    try {
      const res = await api.mkdirRemoteDir({
        ...browsingHost,
        parent: remotePath,
        name,
      });
      setNewDirOpen(false);
      setNewDirName('');
      await loadRemoteDir(browsingHost, res.path || remotePath);
    } catch (err) {
      setRemoteError(err.message || '创建远端目录失败');
    }
  };

  const handleAddForward = async (override = null) => {
    const remotePort = Number(override?.remotePort ?? fwdRemotePort);
    const localPort = Number(override?.localPort ?? (fwdLocalPort || remotePort));
    const targetHost = override?.host || fwdHost || activeSession?.host || hosts[0]?.alias;
    if (!targetHost) {
      onNotify?.(isEn ? 'Select an SSH host first' : '请先选择 SSH 主机', 'error');
      return;
    }
    if (!remotePort || remotePort < 1 || remotePort > 65535) {
      onNotify?.(isEn ? 'Enter a valid remote port' : '请输入有效的远端端口号（1-65535）', 'error');
      return;
    }
    setFwdBusy(true);
    try {
      const res = await api.addSshForward({
        host: targetHost,
        localPort,
        remoteHost: override?.remoteHost || fwdRemoteHost || '127.0.0.1',
        remotePort,
        label: override?.label || fwdLabel || `${targetHost}:${remotePort}`,
      });
      if (Array.isArray(res?.forwards)) setForwards(res.forwards);
      if (!override) {
        setFwdRemotePort('');
        setFwdLocalPort('');
        setFwdLabel('');
      }
      onNotify?.(
        isEn
          ? `Forwarded 127.0.0.1:${localPort} -> ${remotePort}`
          : `端口转发已开启：127.0.0.1:${localPort} → 远端 ${remotePort}`,
        'ok'
      );
    } catch (err) {
      onNotify?.(err.message || '端口转发失败', 'error');
    } finally {
      setFwdBusy(false);
    }
  };

  const handleRemoveForward = async (id) => {
    try {
      const res = await api.removeSshForward(id);
      if (Array.isArray(res?.forwards)) setForwards(res.forwards);
      onNotify?.(isEn ? 'Forward stopped' : '已停止该端口转发', 'ok');
    } catch (err) {
      onNotify?.(err.message || '停止失败', 'error');
    }
  };

  const handleScanPorts = async () => {
    const targetHost = fwdHost || activeSession?.host || hosts[0]?.alias;
    if (!targetHost) {
      onNotify?.(isEn ? 'Select an SSH host first' : '请先选择 SSH 主机', 'error');
      return;
    }
    setScanning(true);
    try {
      const res = await api.scanRemotePorts({ host: targetHost });
      setScannedPorts(Array.isArray(res?.ports) ? res.ports : []);
    } catch (err) {
      onNotify?.(err.message || '扫描远端端口失败', 'error');
    } finally {
      setScanning(false);
    }
  };

  const handleToggleAutoForward = async () => {
    const next = !autoForwardEnabled;
    setAutoFwdBusy(true);
    try {
      const res = await api.setSshAutoForward(next);
      const actual = typeof res?.autoForwardEnabled === 'boolean' ? res.autoForwardEnabled : next;
      setAutoForwardEnabled(actual);
      onNotify?.(
        actual
          ? isEn
            ? 'Auto port forwarding enabled (like VS Code)'
            : '已开启远端新端口自动转发（类 VS Code）'
          : isEn
            ? 'Auto port forwarding paused'
            : '已关闭远端新端口自动转发',
        'ok'
      );
    } catch (err) {
      onNotify?.(err.message || '切换失败', 'error');
    } finally {
      setAutoFwdBusy(false);
    }
  };

  const handleDisconnect = async () => {
    try {
      const res = await api.disconnectSsh();
      onNotify?.(isEn ? 'Disconnected from SSH remote' : '已断开 SSH 远端并切回本地工作区', 'ok');
      onDisconnected?.(res);
      onClose?.();
    } catch (err) {
      onNotify?.(err.message || '断开失败', 'error');
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal ssh-modal"
        data-testid="ssh-remote-modal"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <div>
            <span className="modal-kicker">REMOTE-SSH · WORKSPACE &amp; PORT FORWARDING</span>
            <h2>{isEn ? 'SSH Remote & Port Forwarding' : '原生 SSH 远端工作区与端口转发'}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            ✕
          </button>
        </header>

        {activeSession && (
          <div className={`ssh-active-bar is-${activeSession.status}`}>
            <div className="ssh-active-info">
              <span className={`fe-ssh-dot is-${activeSession.status}`} />
              <strong>
                SSH: {activeSession.user ? `${activeSession.user}@` : ''}
                {activeSession.host}
              </strong>
              <code>{activeSession.remoteRoot}</code>
              {activeSession.remoteInfo?.nodeVersion && (
                <span className="ssh-chip">Node {activeSession.remoteInfo.nodeVersion}</span>
              )}
              {activeSession.localPort > 0 && (
                <span className="ssh-chip">Tunnel :{activeSession.localPort}</span>
              )}
            </div>
            <div className="ssh-active-actions">
              {activeSession.status !== 'connected' && (
                <button
                  type="button"
                  className="btn tiny primary"
                  onClick={async () => {
                    try {
                      await api.reconnectSsh();
                      await loadStatus();
                      onNotify?.(isEn ? 'Reconnected!' : '已重连 SSH 远端', 'ok');
                    } catch (err) {
                      onNotify?.(err.message, 'error');
                    }
                  }}
                >
                  ↻ {isEn ? 'Reconnect' : '一键重连'}
                </button>
              )}
              <button type="button" className="btn tiny danger" onClick={handleDisconnect}>
                {isEn ? 'Disconnect -> Local' : '断开并切回本地'}
              </button>
            </div>
          </div>
        )}

        <div className="ssh-tabs">
          <button
            type="button"
            className={`ssh-tab ${tab === 'hosts' ? 'is-active' : ''}`}
            data-testid="ssh-tab-hosts"
            onClick={() => setTab('hosts')}
          >
            🖥️ {isEn ? 'SSH Hosts' : 'SSH 服务器'} ({hosts.length})
          </button>
          <button
            type="button"
            className={`ssh-tab ${tab === 'ports' ? 'is-active' : ''}`}
            data-testid="ssh-tab-ports"
            onClick={() => setTab('ports')}
          >
            🔀 {isEn ? 'Port Forwarding' : '端口转发'} ({forwards.filter((f) => f.status === 'active').length})
          </button>
        </div>

        <div className="modal-body ssh-modal-body">
          {tab === 'hosts' && (
            <>
              {browsingHost ? (
                <div className="ssh-browser" data-testid="ssh-remote-browser">
                  <div className="ssh-browser-head">
                    <button
                      type="button"
                      className="btn tiny"
                      onClick={() => setBrowsingHost(null)}
                      disabled={connecting}
                    >
                      ← {isEn ? 'Back to Hosts' : '返回主机列表'}
                    </button>
                    <strong>
                      {browsingHost.alias || browsingHost.hostName} ·{' '}
                      {isEn ? 'Pick Remote Folder' : '选择远端工作目录'}
                    </strong>
                  </div>

                  <div className="ssh-browser-path">
                    {remoteRoots.map((r) => (
                      <button
                        key={r.path}
                        type="button"
                        className="btn tiny"
                        onClick={() => loadRemoteDir(browsingHost, r.path)}
                      >
                        {r.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="btn tiny"
                      disabled={!remoteParent || remoteLoading}
                      onClick={() => loadRemoteDir(browsingHost, remoteParent)}
                    >
                      ↑ {isEn ? 'Up' : '上级'}
                    </button>
                    <PathAutocompleteInput
                      mode="remote"
                      sshHost={browsingHost}
                      value={remotePath}
                      onChange={setRemotePath}
                      onSubmit={(p) => loadRemoteDir(browsingHost, p)}
                      submitOnSelect
                      placeholder="/home/user/project"
                      testId="ssh-path-input"
                    />
                    <button
                      type="button"
                      className="btn tiny"
                      onClick={() => loadRemoteDir(browsingHost, remotePath)}
                    >
                      {isEn ? 'Go' : '前往'}
                    </button>
                    <button
                      type="button"
                      className="btn tiny"
                      onClick={() => {
                        setNewDirOpen((v) => !v);
                        setNewDirName('');
                      }}
                    >
                      +📁
                    </button>
                  </div>

                  {newDirOpen && (
                    <div className="ssh-newdir-row">
                      <input
                        autoFocus
                        value={newDirName}
                        placeholder={isEn ? 'New remote folder name' : '输入新远端文件夹名'}
                        onChange={(e) => setNewDirName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleCreateRemoteDir();
                          if (e.key === 'Escape') setNewDirOpen(false);
                        }}
                      />
                      <button type="button" className="btn tiny primary" onClick={handleCreateRemoteDir}>
                        {isEn ? 'Create' : '创建'}
                      </button>
                    </div>
                  )}

                  {remoteError && <div className="ssh-error">{remoteError}</div>}

                  <div className="ssh-browser-list">
                    {remoteLoading ? (
                      <div className="ssh-empty">{isEn ? 'Loading remote directory…' : '正在读取远端目录…'}</div>
                    ) : remoteEntries.length === 0 ? (
                      <div className="ssh-empty">{isEn ? 'No subdirectories' : '此目录下无子文件夹'}</div>
                    ) : (
                      remoteEntries.map((entry) => (
                        <button
                          key={entry.path}
                          type="button"
                          className="ssh-dir-row"
                          onClick={() => loadRemoteDir(browsingHost, entry.path)}
                        >
                          <span>📁 {entry.name}</span>
                          <span className="ssh-dir-tags">
                            {entry.isGitRepo && <em className="ssh-chip">git</em>}
                            {entry.hasDotDevatlas && <em className="ssh-chip is-gold">.devatlas</em>}
                          </span>
                        </button>
                      ))
                    )}
                  </div>

                  <div className="ssh-browser-foot">
                    <code>{remotePath}</code>
                    <div className="ssh-browser-foot-btns">
                      {onOpenInNewWindow && (
                        <button
                          type="button"
                          className="btn"
                          disabled={connecting || !remotePath}
                          data-testid="ssh-open-newwin-btn"
                          onClick={() => {
                            onOpenInNewWindow({
                              ssh: {
                                alias: browsingHost.alias,
                                host: browsingHost.alias || browsingHost.hostName,
                                hostName: browsingHost.hostName,
                                user: browsingHost.user,
                                port: browsingHost.port,
                                identityFile: browsingHost.identityFile,
                                proxyJump: browsingHost.proxyJump,
                                password: browsingHost.password || passwordInput || '',
                                remoteRoot: remotePath || '~',
                              },
                            });
                            onClose?.();
                          }}
                        >
                          🪟 {isEn ? 'Open in New Window' : '在新窗口打开'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn primary"
                        disabled={connecting || !remotePath}
                        onClick={() => handleConnectRemote(browsingHost, remotePath)}
                      >
                        {connecting
                          ? isEn
                            ? 'Bootstrapping Remote Server…'
                            : '正在引导并连接远端 DevAtlas…'
                          : isEn
                            ? 'Open Remote Workspace'
                            : '当前窗口打开'}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <div className="ssh-hosts-toolbar">
                    <span className="ssh-config-note" title={configFile}>
                      {isEn
                        ? `Synced with ~/.ssh/config (shared with VS Code Remote-SSH)`
                        : `直接复用本机 ~/.ssh/config（与 VS Code Remote-SSH 互通）`}
                    </span>
                    <div className="ssh-toolbar-btns">
                      <input
                        type="password"
                        className="ssh-pass-input"
                        value={passwordInput}
                        onChange={(e) => setPasswordInput(e.target.value)}
                        placeholder={isEn ? 'Session password (optional, RAM only)' : '临时密码（可选，仅存内存）'}
                      />
                      <button
                        type="button"
                        className="btn tiny primary"
                        data-testid="ssh-add-host-btn"
                        onClick={() => {
                          setForm(EMPTY_HOST);
                          setFormOpen((v) => !v);
                        }}
                      >
                        + {isEn ? 'Add SSH Host' : '新增 SSH 主机'}
                      </button>
                    </div>
                  </div>

                  {formOpen && (
                    <form className="ssh-host-form" onSubmit={handleSaveHost} data-testid="ssh-host-form">
                      <div className="ssh-form-grid">
                        <label>
                          <span>{isEn ? 'Alias (Host)' : '主机别名 (Host)'} *</span>
                          <input
                            required
                            value={form.alias}
                            placeholder="my-gpu-server"
                            onChange={(e) => setForm((p) => ({ ...p, alias: e.target.value }))}
                          />
                        </label>
                        <label>
                          <span>{isEn ? 'HostName / IP' : '地址 / IP (HostName)'} *</span>
                          <input
                            required
                            value={form.hostName}
                            placeholder="192.168.1.100"
                            onChange={(e) => setForm((p) => ({ ...p, hostName: e.target.value }))}
                          />
                        </label>
                        <label>
                          <span>{isEn ? 'User' : '用户名 (User)'}</span>
                          <input
                            value={form.user}
                            placeholder="root / ubuntu"
                            onChange={(e) => setForm((p) => ({ ...p, user: e.target.value }))}
                          />
                        </label>
                        <label>
                          <span>{isEn ? 'Port' : '端口 (Port)'}</span>
                          <input
                            type="number"
                            min={1}
                            max={65535}
                            value={form.port}
                            onChange={(e) => setForm((p) => ({ ...p, port: Number(e.target.value) || 22 }))}
                          />
                        </label>
                        <label>
                          <span>{isEn ? 'IdentityFile (optional)' : '私钥路径（可选）'}</span>
                          <input
                            value={form.identityFile}
                            placeholder="~/.ssh/id_ed25519"
                            onChange={(e) => setForm((p) => ({ ...p, identityFile: e.target.value }))}
                          />
                        </label>
                        <label>
                          <span>{isEn ? 'ProxyJump (bastion, optional)' : '跳板机 ProxyJump（可选）'}</span>
                          <input
                            value={form.proxyJump}
                            placeholder="bastion-host"
                            onChange={(e) => setForm((p) => ({ ...p, proxyJump: e.target.value }))}
                          />
                        </label>
                      </div>
                      <div className="ssh-form-actions">
                        <button type="button" className="btn tiny" onClick={() => setFormOpen(false)}>
                          {isEn ? 'Cancel' : '取消'}
                        </button>
                        <button type="submit" className="btn tiny primary">
                          {isEn ? 'Save to ~/.ssh/config' : '保存到 ~/.ssh/config'}
                        </button>
                      </div>
                    </form>
                  )}

                  {testResult && (
                    <div className={`ssh-test-banner ${testResult.ok ? 'is-ok' : 'is-err'}`}>
                      {testResult.ok ? (
                        <>
                          ✓ <strong>{testResult.host}</strong> · {testResult.info.uname} · Node{' '}
                          {testResult.info.nodeVersion || '未找到'} · Python3{' '}
                          {testResult.info.python3Path ? '✓' : '✕'} · HOME={testResult.info.home}
                        </>
                      ) : (
                        <>
                          ✕ <strong>{testResult.host}</strong>: {testResult.error}
                        </>
                      )}
                    </div>
                  )}

                  <div className="ssh-host-list" data-testid="ssh-host-list">
                    {loading ? (
                      <div className="ssh-empty">{isEn ? 'Loading hosts…' : '正在读取 ~/.ssh/config…'}</div>
                    ) : hosts.length === 0 ? (
                      <div className="ssh-empty">
                        {isEn
                          ? 'No hosts in ~/.ssh/config yet. Click "+ Add SSH Host" above.'
                          : '尚未在 ~/.ssh/config 检测到主机，点击上方「+ 新增 SSH 主机」即可添加。'}
                      </div>
                    ) : (
                      hosts.map((h) => (
                        <article className="ssh-host-card" key={h.alias}>
                          <div className="ssh-host-info">
                            <strong>{h.alias}</strong>
                            <code>
                              {h.user ? `${h.user}@` : ''}
                              {h.hostName}
                              {h.port && h.port !== 22 ? `:${h.port}` : ''}
                            </code>
                            {h.proxyJump && <span className="ssh-chip">Jump: {h.proxyJump}</span>}
                            {h.identityFile && <span className="ssh-chip">Key</span>}
                          </div>
                          <div className="ssh-host-actions">
                            <button
                              type="button"
                              className="btn tiny"
                              disabled={testingAlias === h.alias}
                              onClick={() => handleTestHost(h)}
                            >
                              {testingAlias === h.alias ? '…' : isEn ? 'Test' : '测试'}
                            </button>
                            <button
                              type="button"
                              className="btn tiny primary"
                              onClick={() => handleOpenFolderBrowser(h)}
                            >
                              📂 {isEn ? 'Browse & Connect' : '选目录连接'}
                            </button>
                            <button
                              type="button"
                              className="icon-btn small"
                              title={isEn ? 'Edit' : '编辑'}
                              onClick={() => {
                                setForm({ ...EMPTY_HOST, ...h });
                                setFormOpen(true);
                              }}
                            >
                              ✎
                            </button>
                            <button
                              type="button"
                              className="icon-btn small"
                              title={isEn ? 'Delete' : '删除'}
                              onClick={() => handleDeleteHost(h.alias)}
                            >
                              ×
                            </button>
                          </div>
                        </article>
                      ))
                    )}
                  </div>
                </>
              )}
            </>
          )}

          {tab === 'ports' && (
            <div className="ssh-ports-panel" data-testid="ssh-ports-panel">
              <div className="ssh-autofwd-bar">
                <div className="ssh-autofwd-desc">
                  <strong>
                    ⚡ {isEn ? 'Auto Port Forwarding & Local Browser Open' : '远端新端口自动转发 & 本地默认浏览器直开'}
                  </strong>
                  <span>
                    {isEn
                      ? 'Automatically forwards new remote listeners (Vite / Next / FastAPI / Jupyter) to 127.0.0.1 and intercepts Ctrl+Click & remote $BROWSER URLs.'
                      : '自动监听远端新启服务端口并转发到本机 127.0.0.1；终端 Ctrl+点击或远端 CLI 调用 $BROWSER 打开 localhost/外链时，自动转发并在本机默认浏览器打开。'}
                  </span>
                </div>
                <button
                  type="button"
                  className={`ssh-autofwd-toggle ${autoForwardEnabled ? 'is-on' : ''}`}
                  disabled={autoFwdBusy}
                  data-testid="ssh-autofwd-toggle"
                  onClick={handleToggleAutoForward}
                >
                  {autoForwardEnabled
                    ? isEn
                      ? 'Auto-Forward: ON'
                      : '自动转发：开'
                    : isEn
                      ? 'Auto-Forward: OFF'
                      : '自动转发：关'}
                </button>
              </div>

              <div className="ssh-ports-form">
                <select
                  className="cli-select"
                  value={fwdHost || activeSession?.host || hosts[0]?.alias || ''}
                  onChange={(e) => setFwdHost(e.target.value)}
                >
                  {activeSession && !hosts.some((h) => h.alias === activeSession.host) && (
                    <option value={activeSession.host}>{activeSession.host} (active)</option>
                  )}
                  {hosts.map((h) => (
                    <option key={h.alias} value={h.alias}>
                      {h.alias} ({h.hostName})
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  placeholder={isEn ? 'Remote Port (e.g. 3000)' : '远端端口 (如 3000)'}
                  value={fwdRemotePort}
                  onChange={(e) => setFwdRemotePort(e.target.value)}
                />
                <input
                  type="number"
                  placeholder={isEn ? 'Local Port (optional)' : '本地端口 (默认同远端)'}
                  value={fwdLocalPort}
                  onChange={(e) => setFwdLocalPort(e.target.value)}
                />
                <input
                  placeholder={isEn ? 'Label (optional)' : '备注 (如 Vite Dev)'}
                  value={fwdLabel}
                  onChange={(e) => setFwdLabel(e.target.value)}
                />
                <button
                  type="button"
                  className="btn tiny primary"
                  disabled={fwdBusy}
                  onClick={() => handleAddForward()}
                >
                  {fwdBusy ? '…' : isEn ? '+ Forward' : '+ 转发端口'}
                </button>
                <button
                  type="button"
                  className="btn tiny"
                  disabled={scanning}
                  onClick={handleScanPorts}
                >
                  {scanning ? '…' : isEn ? '🔍 Scan Remote Ports' : '🔍 扫描远端监听端口'}
                </button>
              </div>

              {scannedPorts.length > 0 && (
                <div className="ssh-scanned-box">
                  <span className="ssh-config-note">
                    {isEn ? 'Detected listening ports on remote:' : '探测到的远端活跃端口（点击一键转发）：'}
                  </span>
                  <div className="ssh-scanned-chips">
                    {scannedPorts.map((p) => (
                      <button
                        key={p.port}
                        type="button"
                        className="btn tiny"
                        onClick={() =>
                          handleAddForward({
                            remotePort: p.port,
                            localPort: p.port,
                            label: p.process ? `${p.process} (${p.port})` : `:${p.port}`,
                          })
                        }
                      >
                        + :{p.port} {p.process ? `(${p.process})` : ''}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="ssh-forwards-list">
                {forwards.length === 0 ? (
                  <div className="ssh-empty">
                    {isEn
                      ? 'No active port forwards yet. Forward remote dev servers (3000 / 5173 / 8000) to open them directly in your local browser.'
                      : '暂无端口转发。把远端服务器的 3000 / 5173 / 8000 等端口转发到本地，即可直接在本机浏览器访问预览。'}
                  </div>
                ) : (
                  forwards.map((f) => (
                    <div className={`ssh-forward-row is-${f.status}`} key={f.id}>
                      <span className={`fe-ssh-dot is-${f.status === 'active' ? 'connected' : 'disconnected'}`} />
                      <div className="ssh-forward-meta">
                        <div className="ssh-forward-title">
                          <strong>{f.label}</strong>
                          {f.auto && <span className="ssh-chip is-auto">AUTO</span>}
                        </div>
                        <code>
                          127.0.0.1:{f.localPort} → {f.host} ({f.remoteHost}:{f.remotePort})
                        </code>
                        {f.error && <span className="ssh-err-text">{f.error}</span>}
                      </div>
                      <div className="ssh-forward-actions">
                        <a
                          className="btn tiny primary"
                          href={f.url}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          ↗ {f.url}
                        </a>
                        <button
                          type="button"
                          className="btn tiny danger"
                          onClick={() => handleRemoveForward(f.id)}
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
