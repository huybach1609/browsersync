import { useEffect, useState, useCallback, useTransition, useRef } from 'react';
import './App.css';
import {
  clearWebDavCursors,
  getLastSyncTimestamp,
  getPendingQueue,
  getSettings,
  isValidWebDavSyncPath,
  isWebDavConfigured,
  saveSettings,
  setLastSyncTimestamp,
} from '@/services/storage';
import {
  BookmarkItem,
  SyncMode,
  SyncSettings,
  WebDavSettings,
  WebDavTestResult,
} from '@/services/types';
import {
  clearWebDavBookmarkCursors,
  extractHostname,
  findActiveBookmarkByUrl,
  getAllBookmarks,
  getChromeFaviconUrl,
  getPendingBookmarkOps,
  normalizeBookmarkUrl,
} from '@/services/bookmarkStorage';
import { checkHealth, loginUser, registerUser } from '@/services/api';
import {
  Language,
  TranslationKey,
  getStoredLanguage,
  getTranslation,
  setStoredLanguage,
} from '@/services/i18n';
import {
  RefreshCw,
  Laptop,
  Server,
  Clock,
  Layers,
  User,
  LogOut,
  Sliders,
  CheckCircle2,
  AlertCircle,
  Activity,
  RotateCcw,
  Cloud,
  Wifi,
  PanelRightOpen,
  Bookmark,
  BookmarkPlus,
  BookmarkCheck,
  SlidersHorizontal,
  Pencil,
  Trash2,
  Globe,
} from 'lucide-react';

function getWebDavHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname || rawUrl;
  } catch {
    return rawUrl || '—';
  }
}

export default function App() {
  const [settings, setSettings] = useState<SyncSettings | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [lastSyncTime, setLastSyncTime] = useState<number>(0);
  const [isSyncing, setIsSyncing] = useState(false);
  const [serverOnline, setServerOnline] = useState<boolean | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ type: 'error' | 'success'; text: string } | null>(null);
  const [language, setLanguage] = useState<Language>('vi');

  // Mode & Auth/WebDAV form states
  const [selectedMode, setSelectedMode] = useState<SyncMode>('backend');
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [serverUrl, setServerUrl] = useState('http://localhost:5000');
  const [deviceName, setDeviceName] = useState('');

  const [webdavUrl, setWebdavUrl] = useState('');
  const [webdavUsername, setWebdavUsername] = useState('');
  const [webdavPassword, setWebdavPassword] = useState('');
  const [webdavSyncPath, setWebdavSyncPath] = useState('/browsersync');
  const [isTestingWebdav, setIsTestingWebdav] = useState(false);

  // Bookmark Quick-Save states
  const [currentTab, setCurrentTab] = useState<{
    url: string;
    title: string;
    windowId?: number;
  } | null>(null);
  const [currentBookmark, setCurrentBookmark] = useState<BookmarkItem | null>(null);
  const [bookmarkCount, setBookmarkCount] = useState(0);
  const [bookmarkPendingCount, setBookmarkPendingCount] = useState(0);
  const [isBookmarkFormOpen, setIsBookmarkFormOpen] = useState(false);
  const [isSavingBookmark, setIsSavingBookmark] = useState(false);
  const [faviconFailed, setFaviconFailed] = useState(false);
  const [bmTitle, setBmTitle] = useState('');
  const [bmFolder, setBmFolder] = useState('');
  const [bmTags, setBmTags] = useState('');
  const [bmNote, setBmNote] = useState('');

  // UI Tabs for logged in view: 'status' | 'settings'
  const [activeTab, setActiveTab] = useState<'status' | 'settings'>('status');
  const [, startTransition] = useTransition();
  const healthCheckSeqRef = useRef(0);
  const currentTabUrlRef = useRef<string | undefined>(undefined);

  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) => {
      return getTranslation(language, key, params);
    },
    [language]
  );

  const checkBackendHealth = useCallback((url: string) => {
    const seq = ++healthCheckSeqRef.current;
    checkHealth(url).then((isUp) => {
      if (seq === healthCheckSeqRef.current) {
        setServerOnline(isUp);
      }
    });
  }, []);

  const checkWebDavHealth = useCallback((override?: WebDavSettings) => {
    const seq = ++healthCheckSeqRef.current;
    chrome.runtime.sendMessage(
      override
        ? { type: 'TEST_WEBDAV_CONNECTION', webdav: override }
        : { type: 'TEST_WEBDAV_CONNECTION' },
      (res?: WebDavTestResult) => {
        if (seq !== healthCheckSeqRef.current) return;
        if (chrome.runtime.lastError) {
          setServerOnline(false);
          return;
        }
        setServerOnline(Boolean(res?.ok));
      }
    );
  }, []);

  const refreshBookmarkState = useCallback(async (tabUrl?: string) => {
    const [allBookmarks, pendingOps, matched] = await Promise.all([
      getAllBookmarks(),
      getPendingBookmarkOps(),
      tabUrl ? findActiveBookmarkByUrl(tabUrl) : Promise.resolve(null),
    ]);
    setBookmarkCount(allBookmarks.length);
    setBookmarkPendingCount(Object.keys(pendingOps).length);
    setCurrentBookmark(matched);
  }, []);

  const loadAll = useCallback(
    async (options?: { showStoredError?: boolean }) => {
      const [s, queue, lastSync, storedLang, statusData, tabs] = await Promise.all([
        getSettings(),
        getPendingQueue(),
        getLastSyncTimestamp(),
        getStoredLanguage(),
        chrome.storage.local.get('browsersync_status'),
        chrome.tabs?.query
          ? chrome.tabs.query({ active: true, currentWindow: true }).catch(() => [])
          : Promise.resolve([]),
      ]);

      const activeTab = tabs[0];
      const tabInfo = activeTab
        ? {
            url: activeTab.url || '',
            title: activeTab.title || '',
            windowId: activeTab.windowId,
          }
        : null;
      currentTabUrlRef.current = tabInfo?.url;

      const storedStatus = statusData?.browsersync_status as
        | { isSyncing?: boolean; lastSyncStatus?: string; lastError?: string }
        | undefined;

      startTransition(() => {
        setSettings(s);
        setSelectedMode(s.syncMode);
        setServerUrl(s.serverUrl);
        setDeviceName(s.deviceName);
        setWebdavUrl(s.webdav.url);
        setWebdavUsername(s.webdav.username);
        setWebdavPassword(s.webdav.password);
        setWebdavSyncPath(s.webdav.syncPath || '/browsersync');
        setPendingCount(queue.length);
        setLastSyncTime(lastSync);
        setLanguage(storedLang);
        setIsSyncing(Boolean(storedStatus?.isSyncing));
        setCurrentTab(tabInfo);
        setFaviconFailed(false);
        if (
          options?.showStoredError &&
          storedStatus?.lastSyncStatus === 'error' &&
          storedStatus?.lastError
        ) {
          setStatusMsg({ type: 'error', text: String(storedStatus.lastError) });
        }
      });

      await refreshBookmarkState(tabInfo?.url);

      setServerOnline(null);
      if (s.syncMode === 'webdav') {
        if (isWebDavConfigured(s)) {
          checkWebDavHealth();
        }
      } else if (s.serverUrl) {
        checkBackendHealth(s.serverUrl);
      }
    },
    [checkBackendHealth, checkWebDavHealth, refreshBookmarkState]
  );

  useEffect(() => {
    loadAll({ showStoredError: true });

    const listener = (changes: { [key: string]: chrome.storage.StorageChange }) => {
      if (changes.browsersync_pending_queue) {
        const arr = (changes.browsersync_pending_queue.newValue as any[]) || [];
        setPendingCount(arr.length);
      }
      if (changes.browsersync_last_sync_timestamp) {
        setLastSyncTime((changes.browsersync_last_sync_timestamp.newValue as number) || 0);
      }
      if (changes.browsersync_status) {
        const val = changes.browsersync_status.newValue as any;
        if (val) {
          setIsSyncing(Boolean(val.isSyncing));
        }
      }
      if (changes.browsersync_lang) {
        const newLang = changes.browsersync_lang.newValue;
        if (newLang === 'vi' || newLang === 'en') {
          setLanguage(newLang);
        }
      }
      if (changes.browsersync_bookmarks || changes.browsersync_bookmark_pending_ops) {
        void refreshBookmarkState(currentTabUrlRef.current);
      }
    };

    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [loadAll, refreshBookmarkState]);

  const buildWebDavCandidate = (): WebDavSettings => ({
    url: webdavUrl.trim(),
    username: webdavUsername.trim(),
    password: webdavPassword,
    syncPath: webdavSyncPath.trim() || '/browsersync',
  });

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    try {
      const auth = await loginUser(serverUrl, username, password);
      const updated = await saveSettings({
        syncMode: 'backend',
        token: auth.token,
        username: auth.username,
        serverUrl: serverUrl,
      });
      setSettings(updated);
      setActiveTab('status');
      setStatusMsg({ type: 'success', text: t('welcomeBack', { username: auth.username }) });
      loadAll();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message });
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    try {
      const auth = await registerUser(serverUrl, username, password);
      const updated = await saveSettings({
        syncMode: 'backend',
        token: auth.token,
        username: auth.username,
        serverUrl: serverUrl,
      });
      setSettings(updated);
      setActiveTab('status');
      setStatusMsg({ type: 'success', text: t('registerSuccess', { username: auth.username }) });
      loadAll();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message });
    }
  };

  const validateWebDavCandidate = (candidate: WebDavSettings): string | null => {
    if (!isValidWebDavSyncPath(candidate.syncPath)) {
      return t('webdavInvalidPath');
    }
    if (!isWebDavConfigured({ webdav: candidate })) {
      return t('webdavNotConfigured');
    }
    return null;
  };

  const resetCursorsIfWebDavTargetChanged = async (candidate: WebDavSettings) => {
    if (!settings) return;
    const prevUrl = settings.webdav.url.trim();
    const prevPath = settings.webdav.syncPath.trim() || '/browsersync';
    if (prevUrl !== candidate.url || prevPath !== candidate.syncPath) {
      await Promise.all([
        clearWebDavCursors(),
        clearWebDavBookmarkCursors(),
        setLastSyncTimestamp(0),
      ]);
    }
  };

  const handleConnectWebDav = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    const candidate = buildWebDavCandidate();
    const validationErr = validateWebDavCandidate(candidate);
    if (validationErr) {
      setStatusMsg({ type: 'error', text: validationErr });
      return;
    }

    try {
      await resetCursorsIfWebDavTargetChanged(candidate);
      const updated = await saveSettings({
        syncMode: 'webdav',
        webdav: candidate,
      });
      setSettings(updated);
      setActiveTab('status');
      setStatusMsg({ type: 'success', text: t('webdavConnectedSuccess') });
      loadAll();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message });
    }
  };

  const handleTestWebDav = () => {
    const candidate = buildWebDavCandidate();
    const validationErr = validateWebDavCandidate(candidate);
    if (validationErr) {
      setStatusMsg({ type: 'error', text: validationErr });
      return;
    }

    setIsTestingWebdav(true);
    setStatusMsg(null);
    chrome.runtime.sendMessage(
      { type: 'TEST_WEBDAV_CONNECTION', webdav: candidate },
      (res?: WebDavTestResult) => {
        setIsTestingWebdav(false);
        if (chrome.runtime.lastError) {
          setStatusMsg({
            type: 'error',
            text: chrome.runtime.lastError.message || t('connectionFailed'),
          });
          return;
        }

        const ok = Boolean(res?.ok);
        if (settings?.syncMode === 'webdav') {
          setServerOnline(ok);
        }
        setStatusMsg({
          type: ok ? 'success' : 'error',
          text: ok ? t('connectionSuccess') : res?.message || t('connectionFailed'),
        });
      }
    );
  };

  const handleDisconnect = async () => {
    if (settings?.syncMode === 'webdav') {
      const updated = await saveSettings({ webdav: { password: '' } });
      setSettings(updated);
      setWebdavPassword('');
    } else {
      const updated = await saveSettings({ token: null, username: null });
      setSettings(updated);
    }
    setServerOnline(null);
    setStatusMsg(null);
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    try {
      if (selectedMode === 'webdav') {
        const candidate = buildWebDavCandidate();
        const validationErr = validateWebDavCandidate(candidate);
        if (validationErr) {
          setStatusMsg({ type: 'error', text: validationErr });
          return;
        }

        await resetCursorsIfWebDavTargetChanged(candidate);
        const updated = await saveSettings({
          syncMode: 'webdav',
          deviceName,
          webdav: candidate,
        });
        await setStoredLanguage(language);
        setSettings(updated);
        checkWebDavHealth(candidate);
      } else {
        const updated = await saveSettings({
          syncMode: 'backend',
          serverUrl,
          deviceName,
        });
        await setStoredLanguage(language);
        setSettings(updated);
        checkBackendHealth(serverUrl);
      }
      setStatusMsg({ type: 'success', text: t('settingsSaved') });
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message });
    }
  };

  const handleLanguageToggle = async (newLang: Language) => {
    setLanguage(newLang);
    await setStoredLanguage(newLang);
  };

  const handleManualSync = () => {
    setIsSyncing(true);
    setStatusMsg(null);
    chrome.runtime.sendMessage({ type: 'TRIGGER_SYNC' }, (response) => {
      setIsSyncing(false);
      if (chrome.runtime.lastError) {
        setStatusMsg({
          type: 'error',
          text: chrome.runtime.lastError.message || t('syncFailed'),
        });
        return;
      }
      if (response && response.success) {
        setStatusMsg({
          type: 'success',
          text: t('syncSuccess', { count: response.count || 0 }),
        });
        loadAll();
      } else {
        setStatusMsg({
          type: 'error',
          text: response?.message || t('syncFailed'),
        });
      }
    });
  };

  const handleResetSync = () => {
    if (!confirm(t('pullAllConfirm'))) return;
    setIsSyncing(true);
    setStatusMsg(null);
    chrome.runtime.sendMessage({ type: 'RESET_SYNC' }, (response) => {
      setIsSyncing(false);
      if (chrome.runtime.lastError) {
        setStatusMsg({
          type: 'error',
          text: chrome.runtime.lastError.message || t('syncFailed'),
        });
        return;
      }
      if (response && response.success) {
        setStatusMsg({
          type: 'success',
          text: t('syncAllSuccess', { count: response.count || 0 }),
        });
        loadAll();
      } else {
        setStatusMsg({
          type: 'error',
          text: response?.message || t('syncFailed'),
        });
      }
    });
  };

  const handleOpenSidePanel = () => {
    if (!chrome.sidePanel?.open) return;
    if (currentTab?.windowId !== undefined) {
      void chrome.sidePanel.open({ windowId: currentTab.windowId }).catch((err) => {
        console.warn('[SidePanel] Failed to open:', err);
      });
      return;
    }
    chrome.windows?.getCurrent?.((win) => {
      if (win?.id !== undefined) {
        void chrome.sidePanel.open({ windowId: win.id }).catch((err) => {
          console.warn('[SidePanel] Failed to open:', err);
        });
      }
    });
  };

  const openBookmarkForm = () => {
    setBmTitle(currentBookmark?.title || currentTab?.title || '');
    setBmFolder(currentBookmark?.folder || '');
    setBmTags(currentBookmark?.tags.join(', ') || '');
    setBmNote(currentBookmark?.note || '');
    setIsBookmarkFormOpen(true);
  };

  const handleQuickSaveBookmark = () => {
    if (!currentTab?.url) return;
    setIsSavingBookmark(true);
    setStatusMsg(null);

    chrome.runtime.sendMessage(
      {
        type: 'SAVE_BOOKMARK',
        flashBadge: true,
        bookmark: {
          url: currentTab.url,
          title: currentTab.title || currentTab.url,
        },
      },
      (res) => {
        setIsSavingBookmark(false);
        if (chrome.runtime.lastError || !res?.success) {
          setStatusMsg({
            type: 'error',
            text: res?.message || chrome.runtime.lastError?.message || t('bookmarkSaveFailed'),
          });
          return;
        }
        setCurrentBookmark(res.bookmark ?? null);
        setStatusMsg({ type: 'success', text: t('bookmarkSavedSuccess') });
        void refreshBookmarkState(currentTab.url);
      }
    );
  };

  const handleSaveBookmarkDetails = (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentTab?.url) return;
    setIsSavingBookmark(true);
    setStatusMsg(null);

    const parsedTags = bmTags
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    chrome.runtime.sendMessage(
      {
        type: 'SAVE_BOOKMARK',
        flashBadge: true,
        bookmark: {
          id: currentBookmark?.id,
          url: currentTab.url,
          title: bmTitle.trim() || currentTab.title || currentTab.url,
          folder: bmFolder,
          tags: parsedTags,
          note: bmNote,
        },
      },
      (res) => {
        setIsSavingBookmark(false);
        if (chrome.runtime.lastError || !res?.success) {
          setStatusMsg({
            type: 'error',
            text: res?.message || chrome.runtime.lastError?.message || t('bookmarkSaveFailed'),
          });
          return;
        }
        const wasUpdate = Boolean(currentBookmark);
        setCurrentBookmark(res.bookmark ?? null);
        setIsBookmarkFormOpen(false);
        setStatusMsg({
          type: 'success',
          text: wasUpdate ? t('bookmarkUpdatedSuccess') : t('bookmarkSavedSuccess'),
        });
        void refreshBookmarkState(currentTab.url);
      }
    );
  };

  const handleDeleteCurrentBookmark = () => {
    if (!currentBookmark) return;
    setIsSavingBookmark(true);
    setStatusMsg(null);

    chrome.runtime.sendMessage(
      { type: 'DELETE_BOOKMARK', id: currentBookmark.id },
      (res) => {
        setIsSavingBookmark(false);
        if (chrome.runtime.lastError || !res?.success) {
          setStatusMsg({
            type: 'error',
            text: res?.message || chrome.runtime.lastError?.message || t('bookmarkSaveFailed'),
          });
          return;
        }
        setCurrentBookmark(null);
        setIsBookmarkFormOpen(false);
        setStatusMsg({ type: 'success', text: t('bookmarkDeletedSuccess') });
        void refreshBookmarkState(currentTab?.url);
      }
    );
  };

  const formatTimestamp = (ts: number) => {
    if (!ts || ts === 0) return t('neverSynced');
    const locale = language === 'vi' ? 'vi-VN' : 'en-US';
    return new Date(ts).toLocaleTimeString(locale, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  };

  if (!settings) {
    return <div className="popup-container" />;
  }

  const isConnected =
    settings.syncMode === 'webdav' ? isWebDavConfigured(settings) : Boolean(settings.token);

  const validCurrentUrl = currentTab?.url ? normalizeBookmarkUrl(currentTab.url) : null;
  const currentFavicon = validCurrentUrl ? getChromeFaviconUrl(validCurrentUrl, 32) : '';

  return (
    <div className="popup-container">
      {/* Header */}
      <header className="header">
        <div className="header-brand">
          <span className="header-title">{t('appName')}</span>
          <span className="header-badge">v{chrome.runtime?.getManifest?.()?.version || '0.0.1'}</span>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className="btn-icon-header"
            onClick={handleOpenSidePanel}
            title={t('openBookmarksPanel')}
          >
            <PanelRightOpen size={14} strokeWidth={1.75} />
          </button>
          {isConnected ? (
            <button
              className="btn-icon-logout"
              onClick={handleDisconnect}
              title={settings.syncMode === 'webdav' ? t('disconnectButton') : t('logoutButton')}
            >
              <LogOut size={13} strokeWidth={1.75} />
              <span>{settings.syncMode === 'webdav' ? t('disconnectButton') : t('logoutButton')}</span>
            </button>
          ) : null}
        </div>
      </header>

      {statusMsg ? (
        <div className={`alert alert-${statusMsg.type}`}>
          {statusMsg.type === 'success' ? (
            <CheckCircle2 size={13} strokeWidth={2} />
          ) : (
            <AlertCircle size={13} strokeWidth={2} />
          )}
          <span>{statusMsg.text}</span>
        </div>
      ) : null}

      {/* Quick-Save Current Page Card (works offline & unconfigured) */}
      <section className="quick-save-card">
        {!validCurrentUrl ? (
          <div className="quick-save-disabled">
            <Bookmark size={14} strokeWidth={1.75} />
            <span>{t('bookmarkInternalPage')}</span>
          </div>
        ) : (
          <>
            <div className="quick-save-top">
              <div className="quick-save-page">
                {currentFavicon && !faviconFailed ? (
                  <img
                    src={currentFavicon}
                    alt=""
                    width={16}
                    height={16}
                    className="quick-save-favicon"
                    onError={() => setFaviconFailed(true)}
                  />
                ) : (
                  <Globe size={15} strokeWidth={1.75} className="quick-save-favicon-fallback" />
                )}
                <div className="quick-save-meta">
                  <div className="quick-save-title" title={currentBookmark?.title || currentTab?.title}>
                    {currentBookmark?.title || currentTab?.title || validCurrentUrl}
                  </div>
                  <div className="quick-save-host">{extractHostname(validCurrentUrl)}</div>
                </div>
              </div>
              {currentBookmark ? (
                <span className="bookmark-saved-badge">
                  <BookmarkCheck size={12} strokeWidth={2} />
                  <span>{t('bookmarkSavedBadge')}</span>
                </span>
              ) : null}
            </div>

            {!isBookmarkFormOpen ? (
              <div className="quick-save-actions">
                {currentBookmark ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary btn-compact"
                      onClick={openBookmarkForm}
                      disabled={isSavingBookmark}
                    >
                      <Pencil size={12} strokeWidth={1.75} />
                      <span>{t('bookmarkEdit')}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-compact btn-danger-subtle"
                      onClick={handleDeleteCurrentBookmark}
                      disabled={isSavingBookmark}
                    >
                      <Trash2 size={12} strokeWidth={1.75} />
                      <span>{t('bookmarkDelete')}</span>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn btn-primary btn-compact"
                      onClick={handleQuickSaveBookmark}
                      disabled={isSavingBookmark}
                    >
                      <BookmarkPlus size={13} strokeWidth={1.75} />
                      <span>{t('saveBookmark')}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-compact btn-compact-icon"
                      onClick={openBookmarkForm}
                      disabled={isSavingBookmark}
                      title={t('bookmarkDetails')}
                    >
                      <SlidersHorizontal size={13} strokeWidth={1.75} />
                      <span>{t('bookmarkDetails')}</span>
                    </button>
                  </>
                )}
              </div>
            ) : (
              <form onSubmit={handleSaveBookmarkDetails} className="quick-save-form">
                <input
                  className="form-input form-input-compact"
                  value={bmTitle}
                  onChange={(e) => setBmTitle(e.target.value)}
                  placeholder={t('bookmarkTitlePlaceholder')}
                />
                <div className="quick-save-form-row">
                  <input
                    className="form-input form-input-compact"
                    value={bmFolder}
                    onChange={(e) => setBmFolder(e.target.value)}
                    placeholder={t('bookmarkFolderPlaceholder')}
                  />
                  <input
                    className="form-input form-input-compact"
                    value={bmTags}
                    onChange={(e) => setBmTags(e.target.value)}
                    placeholder={t('bookmarkTagsPlaceholder')}
                  />
                </div>
                <input
                  className="form-input form-input-compact"
                  value={bmNote}
                  onChange={(e) => setBmNote(e.target.value)}
                  placeholder={t('bookmarkNotePlaceholder')}
                />
                <div className="quick-save-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-compact"
                    onClick={() => setIsBookmarkFormOpen(false)}
                    disabled={isSavingBookmark}
                  >
                    {t('bookmarkCancel')}
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary btn-compact"
                    disabled={isSavingBookmark}
                  >
                    {t('bookmarkSaveChanges')}
                  </button>
                </div>
              </form>
            )}
          </>
        )}
      </section>

      {!isConnected ? (
        <>
          {/* Mode Switcher */}
          <div className="tabs">
            <button
              type="button"
              className={`tab-btn ${selectedMode === 'backend' ? 'active' : ''}`}
              onClick={() => {
                setSelectedMode('backend');
                setStatusMsg(null);
              }}
            >
              <Server size={13} strokeWidth={1.75} />
              <span>{t('modeBackend')}</span>
            </button>
            <button
              type="button"
              className={`tab-btn ${selectedMode === 'webdav' ? 'active' : ''}`}
              onClick={() => {
                setSelectedMode('webdav');
                setStatusMsg(null);
              }}
            >
              <Cloud size={13} strokeWidth={1.75} />
              <span>{t('modeWebdav')}</span>
            </button>
          </div>

          {selectedMode === 'backend' ? (
            <>
              <div className="tabs">
                <button
                  type="button"
                  className={`tab-btn ${authMode === 'login' ? 'active' : ''}`}
                  onClick={() => {
                    setAuthMode('login');
                    setStatusMsg(null);
                  }}
                >
                  {t('loginTab')}
                </button>
                <button
                  type="button"
                  className={`tab-btn ${authMode === 'register' ? 'active' : ''}`}
                  onClick={() => {
                    setAuthMode('register');
                    setStatusMsg(null);
                  }}
                >
                  {t('registerTab')}
                </button>
              </div>

              <form
                onSubmit={authMode === 'login' ? handleLogin : handleRegister}
                className="form-stack"
              >
                <div className="form-group">
                  <label>{t('serverUrlLabel')}</label>
                  <input
                    className="form-input"
                    value={serverUrl}
                    onChange={(e) => setServerUrl(e.target.value)}
                    placeholder={t('serverUrlPlaceholder')}
                    required
                  />
                </div>

                <div className="form-group">
                  <label>{t('usernameLabel')}</label>
                  <input
                    className="form-input"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder={t('usernamePlaceholder')}
                    required
                  />
                </div>

                <div className="form-group">
                  <label>{t('passwordLabel')}</label>
                  <input
                    className="form-input"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t('passwordPlaceholder')}
                    required
                  />
                </div>

                <button type="submit" className="btn btn-primary" style={{ marginTop: '4px' }}>
                  {authMode === 'login' ? t('loginButton') : t('registerButton')}
                </button>
              </form>
            </>
          ) : (
            <form onSubmit={handleConnectWebDav} className="form-stack">
              <div className="form-group">
                <label>{t('webdavUrl')}</label>
                <input
                  className="form-input"
                  value={webdavUrl}
                  onChange={(e) => setWebdavUrl(e.target.value)}
                  placeholder={t('webdavUrlPlaceholder')}
                  required
                />
              </div>

              <div className="form-group">
                <label>{t('webdavUser')}</label>
                <input
                  className="form-input"
                  value={webdavUsername}
                  onChange={(e) => setWebdavUsername(e.target.value)}
                  placeholder={t('webdavUserPlaceholder')}
                  required
                />
              </div>

              <div className="form-group">
                <label>{t('webdavPass')}</label>
                <input
                  className="form-input"
                  type="password"
                  value={webdavPassword}
                  onChange={(e) => setWebdavPassword(e.target.value)}
                  placeholder={t('webdavPassPlaceholder')}
                  required
                />
                <span className="form-hint">{t('webdavPassHint')}</span>
              </div>

              <div className="form-group">
                <label>{t('webdavPath')}</label>
                <input
                  className="form-input"
                  value={webdavSyncPath}
                  onChange={(e) => setWebdavSyncPath(e.target.value)}
                  placeholder={t('webdavPathPlaceholder')}
                />
              </div>

              <div className="actions-row" style={{ marginTop: '4px' }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleTestWebDav}
                  disabled={isTestingWebdav}
                >
                  <Wifi size={13} strokeWidth={1.75} />
                  <span>{isTestingWebdav ? t('testing') : t('testConnection')}</span>
                </button>
                <button type="submit" className="btn btn-primary" disabled={isTestingWebdav}>
                  {t('connectWebdavButton')}
                </button>
              </div>
            </form>
          )}
        </>
      ) : (
        <>
          <div className="tabs">
            <button
              type="button"
              className={`tab-btn ${activeTab === 'status' ? 'active' : ''}`}
              onClick={() => setActiveTab('status')}
            >
              <Activity size={13} strokeWidth={1.75} />
              <span>{t('statusTab')}</span>
            </button>
            <button
              type="button"
              className={`tab-btn ${activeTab === 'settings' ? 'active' : ''}`}
              onClick={() => {
                setSelectedMode(settings.syncMode);
                setServerUrl(settings.serverUrl);
                setDeviceName(settings.deviceName);
                setWebdavUrl(settings.webdav.url);
                setWebdavUsername(settings.webdav.username);
                setWebdavPassword(settings.webdav.password);
                setWebdavSyncPath(settings.webdav.syncPath || '/browsersync');
                setActiveTab('settings');
              }}
            >
              <Sliders size={13} strokeWidth={1.75} />
              <span>{t('settingsTab')}</span>
            </button>
          </div>

          {activeTab === 'status' ? (
            <>
              <div className="status-card">
                <div className="status-row">
                  <span className="status-label">
                    {settings.syncMode === 'webdav' ? (
                      <Cloud size={14} strokeWidth={1.75} />
                    ) : (
                      <Server size={14} strokeWidth={1.75} />
                    )}
                    <span>{t('syncMethod')}</span>
                  </span>
                  <span className="status-val">
                    {settings.syncMode === 'webdav' ? t('modeWebdav') : t('modeBackend')}
                  </span>
                </div>

                {settings.syncMode === 'webdav' ? (
                  <div className="status-row">
                    <span className="status-label">
                      <Cloud size={14} strokeWidth={1.75} />
                      <span>{t('webdavHost')}</span>
                    </span>
                    <span
                      className="status-val status-val-truncate"
                      title={settings.webdav.url}
                    >
                      {getWebDavHostname(settings.webdav.url)}
                    </span>
                  </div>
                ) : (
                  <div className="status-row">
                    <span className="status-label">
                      <User size={14} strokeWidth={1.75} />
                      <span>{t('account')}</span>
                    </span>
                    <span className="status-val">{settings.username}</span>
                  </div>
                )}

                <div className="status-row">
                  <span className="status-label">
                    <Laptop size={14} strokeWidth={1.75} />
                    <span>{t('device')}</span>
                  </span>
                  <span className="status-val">{settings.deviceName}</span>
                </div>

                <div className="status-row">
                  <span className="status-label">
                    <Wifi size={14} strokeWidth={1.75} />
                    <span>{t('server')}</span>
                  </span>
                  <span className="status-val">
                    {serverOnline === null ? (
                      <span style={{ color: 'var(--text-tertiary)' }}>{t('checking')}</span>
                    ) : serverOnline ? (
                      <>
                        <span className="status-dot online" />
                        <span>{t('active')}</span>
                      </>
                    ) : (
                      <>
                        <span className="status-dot offline" />
                        <span style={{ color: 'var(--status-error)' }}>{t('disconnected')}</span>
                      </>
                    )}
                  </span>
                </div>

                <div className="status-row">
                  <span className="status-label">
                    <Clock size={14} strokeWidth={1.75} />
                    <span>{t('lastSync')}</span>
                  </span>
                  <span className="status-val">{formatTimestamp(lastSyncTime)}</span>
                </div>

                <div className="status-row">
                  <span className="status-label">
                    <Layers size={14} strokeWidth={1.75} />
                    <span>{t('pending')}</span>
                  </span>
                  <span className="status-val">
                    {pendingCount} {t('items')}
                  </span>
                </div>

                <div className="status-row">
                  <span className="status-label">
                    <Bookmark size={14} strokeWidth={1.75} />
                    <span>{t('bookmarks')}</span>
                  </span>
                  <span className="status-val">
                    {bookmarkCount} {t('items')}
                    {bookmarkPendingCount > 0 ? (
                      <span className="status-subtext">
                        ({t('bookmarkPendingSuffix', { count: bookmarkPendingCount })})
                      </span>
                    ) : null}
                  </span>
                </div>
              </div>

              <div className="actions-row">
                <button
                  className="btn btn-primary"
                  onClick={handleManualSync}
                  disabled={isSyncing}
                >
                  <RefreshCw
                    size={14}
                    strokeWidth={1.75}
                    className={isSyncing ? 'animate-spin' : ''}
                  />
                  <span>{isSyncing ? t('syncing') : t('syncNow')}</span>
                </button>
                <button
                  className="btn btn-secondary"
                  onClick={handleResetSync}
                  disabled={isSyncing}
                  title={t('pullAllTitle')}
                >
                  <RotateCcw size={14} strokeWidth={1.75} />
                  <span>{t('pullAll')}</span>
                </button>
              </div>
            </>
          ) : (
            <form onSubmit={handleSaveSettings} className="form-stack">
              <div className="form-group">
                <label>{t('syncMode')}</label>
                <div className="tabs" style={{ background: 'var(--bg-input)' }}>
                  <button
                    type="button"
                    className={`tab-btn ${selectedMode === 'backend' ? 'active' : ''}`}
                    onClick={() => {
                      setSelectedMode('backend');
                      setStatusMsg(null);
                    }}
                  >
                    <Server size={13} strokeWidth={1.75} />
                    <span>{t('modeBackend')}</span>
                  </button>
                  <button
                    type="button"
                    className={`tab-btn ${selectedMode === 'webdav' ? 'active' : ''}`}
                    onClick={() => {
                      setSelectedMode('webdav');
                      setStatusMsg(null);
                    }}
                  >
                    <Cloud size={13} strokeWidth={1.75} />
                    <span>{t('modeWebdav')}</span>
                  </button>
                </div>
              </div>

              <div className="form-group">
                <label>{t('deviceNameLabel')}</label>
                <input
                  className="form-input"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  placeholder={t('deviceNamePlaceholder')}
                  required
                />
              </div>

              {selectedMode === 'backend' ? (
                <div className="form-group">
                  <label>{t('serverUrlLabel')}</label>
                  <input
                    className="form-input"
                    value={serverUrl}
                    onChange={(e) => setServerUrl(e.target.value)}
                    placeholder={t('serverUrlPlaceholder')}
                    required
                  />
                </div>
              ) : (
                <>
                  <div className="form-group">
                    <label>{t('webdavUrl')}</label>
                    <input
                      className="form-input"
                      value={webdavUrl}
                      onChange={(e) => setWebdavUrl(e.target.value)}
                      placeholder={t('webdavUrlPlaceholder')}
                      required
                    />
                  </div>

                  <div className="form-group">
                    <label>{t('webdavUser')}</label>
                    <input
                      className="form-input"
                      value={webdavUsername}
                      onChange={(e) => setWebdavUsername(e.target.value)}
                      placeholder={t('webdavUserPlaceholder')}
                      required
                    />
                  </div>

                  <div className="form-group">
                    <label>{t('webdavPass')}</label>
                    <input
                      className="form-input"
                      type="password"
                      value={webdavPassword}
                      onChange={(e) => setWebdavPassword(e.target.value)}
                      placeholder={t('webdavPassPlaceholder')}
                      required
                    />
                    <span className="form-hint">{t('webdavPassHint')}</span>
                  </div>

                  <div className="form-group">
                    <label>{t('webdavPath')}</label>
                    <input
                      className="form-input"
                      value={webdavSyncPath}
                      onChange={(e) => setWebdavSyncPath(e.target.value)}
                      placeholder={t('webdavPathPlaceholder')}
                    />
                  </div>

                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleTestWebDav}
                    disabled={isTestingWebdav}
                  >
                    <Wifi size={13} strokeWidth={1.75} />
                    <span>{isTestingWebdav ? t('testing') : t('testConnection')}</span>
                  </button>
                </>
              )}

              <div className="form-group">
                <label>{t('languageLabel')}</label>
                <div className="tabs" style={{ background: 'var(--bg-input)' }}>
                  <button
                    type="button"
                    className={`tab-btn ${language === 'vi' ? 'active' : ''}`}
                    onClick={() => handleLanguageToggle('vi')}
                  >
                    Tiếng Việt (VI)
                  </button>
                  <button
                    type="button"
                    className={`tab-btn ${language === 'en' ? 'active' : ''}`}
                    onClick={() => handleLanguageToggle('en')}
                  >
                    English (EN)
                  </button>
                </div>
              </div>

              <div className="form-group">
                <label>{t('deviceIdLabel')}</label>
                <input
                  className="form-input"
                  value={settings.deviceId}
                  readOnly
                  disabled
                  style={{ fontSize: '11px', color: 'var(--text-tertiary)' }}
                />
              </div>

              <button type="submit" className="btn btn-primary">
                {t('saveSettingsButton')}
              </button>
            </form>
          )}
        </>
      )}

      <footer className="footer-text">
        {t('appName')} • {t('tagline')}
      </footer>
    </div>
  );
}
