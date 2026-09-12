import { useEffect, useState, useCallback, useTransition } from 'react';
import './App.css';
import { SyncSettings } from '@/services/types';
import {
  getLastSyncTimestamp,
  getPendingQueue,
  getSettings,
  saveSettings,
} from '@/services/storage';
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
  Globe,
} from 'lucide-react';

export default function App() {
  const [settings, setSettings] = useState<SyncSettings | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [lastSyncTime, setLastSyncTime] = useState<number>(0);
  const [isSyncing, setIsSyncing] = useState(false);
  const [serverOnline, setServerOnline] = useState<boolean | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ type: 'error' | 'success'; text: string } | null>(null);
  const [language, setLanguage] = useState<Language>('vi');

  // Auth form states
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [serverUrl, setServerUrl] = useState('http://localhost:5000');
  const [deviceName, setDeviceName] = useState('');

  // UI Tabs for logged in view: 'status' | 'settings'
  const [activeTab, setActiveTab] = useState<'status' | 'settings'>('status');
  const [, startTransition] = useTransition();

  // Helper for translations
  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) => {
      return getTranslation(language, key, params);
    },
    [language]
  );

  // Vercel Best Practice (async-parallel): Parallelize independent async reads
  const loadAll = useCallback(async () => {
    const [s, queue, lastSync, storedLang] = await Promise.all([
      getSettings(),
      getPendingQueue(),
      getLastSyncTimestamp(),
      getStoredLanguage(),
    ]);

    startTransition(() => {
      setSettings(s);
      setServerUrl(s.serverUrl);
      setDeviceName(s.deviceName);
      setPendingCount(queue.length);
      setLastSyncTime(lastSync);
      setLanguage(storedLang);
    });

    // Check server health non-blocking
    if (s.serverUrl) {
      checkHealth(s.serverUrl).then((isUp) => {
        setServerOnline(isUp);
      });
    }
  }, []);

  useEffect(() => {
    loadAll();

    // Vercel Best Practice (client-event-listeners): Deduplicated storage listener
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
    };

    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [loadAll]);

  // Vercel Best Practice (js-early-exit): Early returns in handlers
  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    try {
      const auth = await loginUser(serverUrl, username, password);
      const updated = await saveSettings({
        token: auth.token,
        username: auth.username,
        serverUrl: serverUrl,
      });
      setSettings(updated);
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
        token: auth.token,
        username: auth.username,
        serverUrl: serverUrl,
      });
      setSettings(updated);
      setStatusMsg({ type: 'success', text: t('registerSuccess', { username: auth.username }) });
      loadAll();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message });
    }
  };

  const handleLogout = async () => {
    const updated = await saveSettings({ token: null, username: null });
    setSettings(updated);
    setStatusMsg(null);
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    try {
      const updated = await saveSettings({
        serverUrl: serverUrl,
        deviceName: deviceName,
      });
      await setStoredLanguage(language);
      setSettings(updated);
      checkHealth(serverUrl).then(setServerOnline);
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

  const formatTimestamp = (ts: number) => {
    if (!ts || ts === 0) return t('neverSynced');
    const locale = language === 'vi' ? 'vi-VN' : 'en-US';
    return new Date(ts).toLocaleTimeString(locale, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  };

  return (
    <div className="popup-container">
      {/* Header */}
      <header className="header">
        <div className="header-brand">
          <span className="header-title">{t('appName')}</span>
          <span className="header-badge">v{chrome.runtime?.getManifest?.()?.version || '0.0.1'}</span>
        </div>
        {settings?.token ? (
          <button className="btn-icon-logout" onClick={handleLogout} title={t('logoutButton')}>
            <LogOut size={13} strokeWidth={1.75} />
            <span>{t('logoutButton')}</span>
          </button>
        ) : null}
      </header>

      {/* Vercel Best Practice (rendering-conditional-render): Use ternary for conditionals */}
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

      {/* NOT LOGGED IN: Login / Register Form */}
      {!settings?.token ? (
        <>
          <div className="tabs">
            <button
              className={`tab-btn ${authMode === 'login' ? 'active' : ''}`}
              onClick={() => {
                setAuthMode('login');
                setStatusMsg(null);
              }}
            >
              {t('loginTab')}
            </button>
            <button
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
            style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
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
        /* LOGGED IN VIEW */
        <>
          <div className="tabs">
            <button
              className={`tab-btn ${activeTab === 'status' ? 'active' : ''}`}
              onClick={() => setActiveTab('status')}
            >
              <Activity size={13} strokeWidth={1.75} />
              <span>{t('statusTab')}</span>
            </button>
            <button
              className={`tab-btn ${activeTab === 'settings' ? 'active' : ''}`}
              onClick={() => setActiveTab('settings')}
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
                    <User size={14} strokeWidth={1.75} />
                    <span>{t('account')}</span>
                  </span>
                  <span className="status-val">{settings.username}</span>
                </div>

                <div className="status-row">
                  <span className="status-label">
                    <Laptop size={14} strokeWidth={1.75} />
                    <span>{t('device')}</span>
                  </span>
                  <span className="status-val">{settings.deviceName}</span>
                </div>

                <div className="status-row">
                  <span className="status-label">
                    <Server size={14} strokeWidth={1.75} />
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
            <form
              onSubmit={handleSaveSettings}
              style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
            >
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
