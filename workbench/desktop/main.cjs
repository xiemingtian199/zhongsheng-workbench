const { app, BrowserWindow, Tray, Menu, nativeImage, shell, screen, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const {
  PRESET_SERVERS,
  normalizeServerUrl,
  formatServerLabel,
  loadServerConfig,
  saveServerConfig,
  probeServer,
  resolveServerTarget,
} = require('./server-resolver.cjs');

const APP_ID = 'com.shanxin.zhongsheng.desktop';
const APP_TITLE = '众生之门';
const ENV_TARGET_URL = normalizeServerUrl(process.env.ZHONGSHENG_URL || '');

app.setAppUserModelId(APP_ID);
app.setName(APP_TITLE);

// 单实例锁：避免多开，重复启动时唤醒已有窗口
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let settingsWindow = null;
let tray = null;
let isQuitting = false;
let hasShownTrayBalloon = false;
let serverConfig = { mode: 'auto', manualUrl: '', customUrls: [] };
let activeUrl = ENV_TARGET_URL || PRESET_SERVERS[0].url;
let activeConnected = false;
let connectSeq = 0;

function getStateFile() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function getServerConfigFile() {
  return path.join(app.getPath('userData'), 'server-config.json');
}

function loadWindowState() {
  try {
    const raw = fs.readFileSync(getStateFile(), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return parsed;
    }
  } catch {
    // ignore
  }
  return null;
}

function saveWindowState(win) {
  if (!win || win.isDestroyed()) return;
  try {
    const isMaximized = win.isMaximized();
    const bounds = isMaximized ? win.getNormalBounds() : win.getBounds();
    fs.writeFileSync(
      getStateFile(),
      JSON.stringify({ ...bounds, isMaximized }, null, 2),
      'utf8'
    );
  } catch {
    // ignore
  }
}

function getIconPath(filename) {
  return path.join(__dirname, 'assets', filename);
}

function showAndFocusWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  mainWindow.focus();
}

function getSafeWindowBounds() {
  const workArea = screen.getPrimaryDisplay().workArea;
  const defaultWidth = Math.min(1440, Math.max(1024, workArea.width - 80));
  const defaultHeight = Math.min(920, Math.max(700, workArea.height - 80));

  const saved = loadWindowState();
  if (!saved || typeof saved.width !== 'number' || typeof saved.height !== 'number') {
    return {
      width: defaultWidth,
      height: defaultHeight,
      isMaximized: false,
    };
  }

  const width = Math.max(900, Math.min(saved.width, workArea.width));
  const height = Math.max(620, Math.min(saved.height, workArea.height));

  // 检查上次保存坐标是否仍在当前任意显示器可视区域内
  const displays = screen.getAllDisplays();
  const visible = displays.some((d) => {
    const b = d.workArea;
    return (
      typeof saved.x === 'number' &&
      typeof saved.y === 'number' &&
      saved.x + 80 >= b.x &&
      saved.x <= b.x + b.width - 80 &&
      saved.y >= b.y - 20 &&
      saved.y <= b.y + b.height - 80
    );
  });

  if (visible) {
    return {
      x: saved.x,
      y: saved.y,
      width,
      height,
      isMaximized: Boolean(saved.isMaximized),
    };
  }

  return {
    width,
    height,
    isMaximized: Boolean(saved.isMaximized),
  };
}

function isSameOriginWithActive(url) {
  if (!url || !activeUrl) return false;
  try {
    return new URL(url).origin === new URL(activeUrl).origin;
  } catch {
    return url.startsWith(activeUrl);
  }
}

function loadOfflinePage(win, targetUrl) {
  if (!win || win.isDestroyed()) return;
  const current = win.webContents.getURL() || '';
  if (current.startsWith('file://') && current.includes('offline.html')) {
    return;
  }
  win.loadFile(path.join(__dirname, 'offline.html'), {
    query: {
      target: targetUrl || activeUrl,
      mode: ENV_TARGET_URL ? 'env' : serverConfig.mode,
    },
  });
}

async function loadWorkbenchOrOffline(win, { forceReload = false } = {}) {
  if (!win || win.isDestroyed()) return;
  const seq = ++connectSeq;
  const result = await resolveServerTarget({
    envUrl: ENV_TARGET_URL,
    config: serverConfig,
  });

  if (seq !== connectSeq || !win || win.isDestroyed()) return;

  activeUrl = result.url || activeUrl;
  activeConnected = Boolean(result.ok);
  updateTrayMenu();

  if (result.ok) {
    const currentUrl = win.webContents.getURL() || '';
    if (!forceReload && isSameOriginWithActive(currentUrl) && !currentUrl.startsWith('file://')) {
      return;
    }
    win.loadURL(activeUrl).catch(() => {
      if (!win.isDestroyed()) {
        activeConnected = false;
        updateTrayMenu();
        loadOfflinePage(win, activeUrl);
      }
    });
  } else {
    loadOfflinePage(win, activeUrl);
  }
}

function applyServerConfig(nextConfig) {
  serverConfig = saveServerConfig(getServerConfigFile(), nextConfig);
  updateTrayMenu();
  if (mainWindow && !mainWindow.isDestroyed()) {
    loadWorkbenchOrOffline(mainWindow, { forceReload: true });
  }
  return serverConfig;
}

function openSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }

  const iconPath = getIconPath('icon.ico');
  settingsWindow = new BrowserWindow({
    title: '服务器地址 · 众生之门',
    width: 460,
    height: 520,
    resizable: false,
    minimizable: false,
    maximizable: false,
    parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
    modal: false,
    show: false,
    backgroundColor: '#141820',
    autoHideMenuBar: true,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  settingsWindow.setMenuBarVisibility(false);
  settingsWindow.once('ready-to-show', () => {
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.show();
      settingsWindow.focus();
    }
  });
  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
  settingsWindow.loadFile(path.join(__dirname, 'settings.html'));
}

function buildContextMenu(params, webContents) {
  const template = [];
  if (params.isEditable) {
    template.push(
      { label: '撤销', role: 'undo', enabled: params.editFlags.canUndo },
      { label: '重做', role: 'redo', enabled: params.editFlags.canRedo },
      { type: 'separator' },
      { label: '剪切', role: 'cut', enabled: params.editFlags.canCut },
      { label: '复制', role: 'copy', enabled: params.editFlags.canCopy },
      { label: '粘贴', role: 'paste', enabled: params.editFlags.canPaste },
      { label: '全选', role: 'selectAll', enabled: params.editFlags.canSelectAll }
    );
  } else if (params.selectionText && params.selectionText.trim()) {
    template.push({ label: '复制', role: 'copy' });
  }

  if (params.linkURL) {
    if (template.length) template.push({ type: 'separator' });
    template.push({
      label: '在浏览器中打开链接',
      click: () => shell.openExternal(params.linkURL),
    });
  }

  if (template.length) template.push({ type: 'separator' });
  if (webContents.canGoBack()) {
    template.push({
      label: '返回上一页',
      click: () => webContents.goBack(),
    });
  }
  template.push(
    {
      label: '刷新页面',
      click: () => webContents.reload(),
    },
    {
      label: '重新连接工作台',
      click: () => loadWorkbenchOrOffline(mainWindow, { forceReload: true }),
    },
    {
      label: '切换服务器地址…',
      click: () => openSettingsWindow(),
    }
  );

  return Menu.buildFromTemplate(template);
}

function createMainWindow() {
  const bounds = getSafeWindowBounds();
  const iconPath = getIconPath('icon.ico');

  mainWindow = new BrowserWindow({
    title: APP_TITLE,
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: 860,
    minHeight: 580,
    show: false,
    backgroundColor: '#141820',
    autoHideMenuBar: true,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  // 隐藏顶部英文菜单栏，同时保留常见快捷键
  mainWindow.setMenuBarVisibility(false);

  mainWindow.once('ready-to-show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (bounds.isMaximized) {
      mainWindow.maximize();
    }
    mainWindow.show();
    mainWindow.focus();
  });

  // 防止网页标题覆盖或保持清晰
  mainWindow.on('page-title-updated', (event, title) => {
    if (!title || !title.includes('众生之门')) {
      event.preventDefault();
      mainWindow.setTitle(APP_TITLE);
    }
  });

  // 外部链接及同源附件/报告文件用系统默认浏览器打开，避免顶掉工作台主窗口
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSameOriginWithActive(url)) {
      let pathname = '';
      try {
        pathname = new URL(url).pathname || '';
      } catch {
        pathname = '';
      }
      const isStaticOrAttachment =
        /^\/(?:api\/uploads|uploads|reports)\//i.test(pathname) ||
        /\.(?:html?|md|markdown|txt|sql|json|csv|tsv|log|ya?ml|xml|png|jpe?g|gif|webp|svg|bmp|pdf|zip|7z|tar|gz|xlsx?|docx?|pptx?|mp4|webm|mp3|wav)$/i.test(pathname);
      if (isStaticOrAttachment) {
        shell.openExternal(url);
        return { action: 'deny' };
      }
      mainWindow.loadURL(url);
      return { action: 'deny' };
    }
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // 仅允许工作台同源主界面或内置兜底页导航，外链及静态报告/附件跳系统浏览器
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isSameOriginWithActive(url)) {
      let pathname = '';
      try {
        pathname = new URL(url).pathname || '';
      } catch {
        pathname = '';
      }
      if (/^\/(?:api\/uploads|uploads|reports)\//i.test(pathname)) {
        event.preventDefault();
        shell.openExternal(url);
      }
      return;
    }
    if (url.startsWith('file://')) {
      return;
    }
    if (/^https?:\/\//i.test(url)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  // 服务重启或网络中断时自动切入深色重连兜底页
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, _errorDesc, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    if (errorCode === -3) return; // ERR_ABORTED
    if (validatedURL && validatedURL.startsWith('file://')) return;
    activeConnected = false;
    updateTrayMenu();
    loadOfflinePage(mainWindow, activeUrl);
  });

  // 右键菜单
  mainWindow.webContents.on('context-menu', (_event, params) => {
    const menu = buildContextMenu(params, mainWindow.webContents);
    menu.popup({ window: mainWindow });
  });

  // 常用快捷键：F5/Ctrl+R 刷新，F12/Ctrl+Shift+I 开发者工具，Ctrl+W 收起到托盘（防误关）
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const ctrl = input.control || input.meta;
    if (input.key === 'F5' || (ctrl && input.key.toLowerCase() === 'r')) {
      event.preventDefault();
      if (input.shift) {
        mainWindow.webContents.reloadIgnoringCache();
      } else {
        mainWindow.webContents.reload();
      }
      return;
    }
    if (input.key === 'F12' || (ctrl && input.shift && input.key.toLowerCase() === 'i')) {
      event.preventDefault();
      mainWindow.webContents.toggleDevTools();
      return;
    }
    if (input.alt && input.key === 'ArrowLeft') {
      if (mainWindow.webContents.canGoBack()) {
        event.preventDefault();
        mainWindow.webContents.goBack();
      }
      return;
    }
    if (input.alt && input.key === 'ArrowRight') {
      if (mainWindow.webContents.canGoForward()) {
        event.preventDefault();
        mainWindow.webContents.goForward();
      }
      return;
    }
    if (ctrl && input.key.toLowerCase() === 'w') {
      event.preventDefault();
      hideToTray();
    }
  });

  // 点右上角 × 默认缩到系统托盘，绝不误关
  mainWindow.on('close', (event) => {
    if (isQuitting) {
      saveWindowState(mainWindow);
      return;
    }
    event.preventDefault();
    saveWindowState(mainWindow);
    hideToTray();
  });

  mainWindow.on('resize', () => saveWindowState(mainWindow));
  mainWindow.on('move', () => saveWindowState(mainWindow));

  loadWorkbenchOrOffline(mainWindow, { forceReload: true });
}

function hideToTray() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.hide();
  if (!hasShownTrayBalloon && tray && typeof tray.displayBalloon === 'function') {
    hasShownTrayBalloon = true;
    tray.displayBalloon({
      title: APP_TITLE,
      content: '已收起至右下角系统托盘，点击图标可随时唤出；右键托盘可切换地址或退出。',
      iconType: 'info',
      noSound: true,
    });
  }
}

function buildServerSubmenu() {
  const items = [];
  if (ENV_TARGET_URL) {
    items.push({
      label: `环境变量锁定：${ENV_TARGET_URL}`,
      enabled: false,
    });
    items.push({ type: 'separator' });
  }

  items.push({
    label: '自动探测（本机 → 局域网 → EasyTier）',
    type: 'radio',
    checked: !ENV_TARGET_URL && serverConfig.mode === 'auto',
    enabled: !ENV_TARGET_URL,
    click: () => {
      applyServerConfig({ mode: 'auto', manualUrl: serverConfig.manualUrl });
    },
  });

  items.push({ type: 'separator' });

  for (const preset of PRESET_SERVERS) {
    items.push({
      label: `${preset.label} (${preset.url.replace(/^https?:\/\//i, '')})`,
      type: 'radio',
      checked: !ENV_TARGET_URL && serverConfig.mode === 'manual' && serverConfig.manualUrl === preset.url,
      enabled: !ENV_TARGET_URL,
      click: () => {
        applyServerConfig({ mode: 'manual', manualUrl: preset.url });
      },
    });
  }

  for (const customUrl of serverConfig.customUrls || []) {
    items.push({
      label: `自定义 (${customUrl.replace(/^https?:\/\//i, '')})`,
      type: 'radio',
      checked: !ENV_TARGET_URL && serverConfig.mode === 'manual' && serverConfig.manualUrl === customUrl,
      enabled: !ENV_TARGET_URL,
      click: () => {
        applyServerConfig({ mode: 'manual', manualUrl: customUrl });
      },
    });
  }

  items.push({ type: 'separator' });
  items.push({
    label: '自定义服务器地址…',
    click: () => openSettingsWindow(),
  });

  return items;
}

function updateTrayMenu() {
  if (!tray) return;
  const loginSettings = app.getLoginItemSettings();
  const isAutoLaunch = Boolean(loginSettings.openAtLogin);
  const statusText = activeConnected
    ? `当前：${formatServerLabel(activeUrl)}`
    : `未连接：${formatServerLabel(activeUrl)}`;

  tray.setToolTip(`众生之门 · ${statusText}`);

  const menu = Menu.buildFromTemplate([
    {
      label: statusText,
      enabled: false,
    },
    { type: 'separator' },
    {
      label: '打开众生之门',
      click: () => showAndFocusWindow(),
    },
    {
      label: '刷新工作台',
      click: () => {
        showAndFocusWindow();
        if (mainWindow && !mainWindow.isDestroyed()) {
          loadWorkbenchOrOffline(mainWindow, { forceReload: true });
        }
      },
    },
    {
      label: '切换服务器地址',
      submenu: buildServerSubmenu(),
    },
    { type: 'separator' },
    {
      label: '开机自动启动',
      type: 'checkbox',
      checked: isAutoLaunch,
      click: (item) => {
        app.setLoginItemSettings({
          openAtLogin: item.checked,
        });
        updateTrayMenu();
      },
    },
    {
      label: '开发者工具',
      click: () => {
        showAndFocusWindow();
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.toggleDevTools();
        }
      },
    },
    { type: 'separator' },
    {
      label: '退出众生之门',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
}

function createTray() {
  const trayIconPath = getIconPath('tray.png');
  const fallbackIconPath = getIconPath('icon.ico');
  const iconFile = fs.existsSync(trayIconPath) ? trayIconPath : fallbackIconPath;
  const image = nativeImage.createFromPath(iconFile);

  tray = new Tray(image);
  tray.setToolTip('众生之门 · 多 Agent 协作工作台');
  updateTrayMenu();

  tray.on('click', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createMainWindow();
      return;
    }
    if (mainWindow.isVisible() && mainWindow.isFocused()) {
      mainWindow.hide();
    } else {
      showAndFocusWindow();
    }
  });

  tray.on('double-click', () => {
    showAndFocusWindow();
  });
}

ipcMain.handle('zhongsheng:retry-connect', async () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    await loadWorkbenchOrOffline(mainWindow, { forceReload: false });
  }
  return { ok: activeConnected, activeUrl };
});

ipcMain.handle('zhongsheng:get-server-state', () => {
  return {
    config: serverConfig,
    presets: PRESET_SERVERS,
    activeUrl,
    activeConnected,
    activeLabel: formatServerLabel(activeUrl),
    envUrl: ENV_TARGET_URL,
  };
});

ipcMain.handle('zhongsheng:test-server-url', async (_event, rawUrl) => {
  return probeServer(rawUrl, 2500);
});

ipcMain.handle('zhongsheng:save-server-config', (_event, payload) => {
  if (payload?.mode === 'manual') {
    const normalized = normalizeServerUrl(payload.manualUrl || '');
    if (!normalized) {
      return { ok: false, error: '服务器地址格式无效，请输入如 http://10.0.0.2:3847' };
    }
    applyServerConfig({ mode: 'manual', manualUrl: normalized });
    return { ok: true, config: serverConfig };
  }
  applyServerConfig({ mode: 'auto', manualUrl: serverConfig.manualUrl });
  return { ok: true, config: serverConfig };
});

ipcMain.handle('zhongsheng:open-server-settings', () => {
  openSettingsWindow();
});

ipcMain.handle('zhongsheng:close-settings-window', () => {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.close();
  }
});

app.on('second-instance', () => {
  showAndFocusWindow();
});

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('window-all-closed', () => {
  if (isQuitting) {
    app.quit();
  }
});

app.whenReady().then(() => {
  serverConfig = loadServerConfig(getServerConfigFile());
  Menu.setApplicationMenu(null);
  createTray();
  createMainWindow();
});
