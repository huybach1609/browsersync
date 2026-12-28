import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './App.css';
import {
  exportBookmarksToJson,
  exportBookmarksToNetscapeHtml,
  importBookmarksToLocal,
  parseImportedBookmarks,
} from '@/services/bookmarkPortability';
import {
  extractHostname,
  getAllBookmarks,
  getChromeFaviconUrl,
  normalizeBookmarkUrl,
  queryBookmarks,
} from '@/services/bookmarkStorage';
import {
  getStoredLanguage,
  getTranslation,
  Language,
  TranslationKey,
} from '@/services/i18n';
import { getSettings } from '@/services/storage';
import { BookmarkItem } from '@/services/types';
import {
  AlertCircle,
  Bookmark,
  BookmarkPlus,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Folder,
  Globe,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';

function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export default function App() {
  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>([]);
  const [language, setLanguage] = useState<Language>('vi');
  const [isSyncing, setIsSyncing] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedFolder, setSelectedFolder] = useState('');
  const [selectedTag, setSelectedTag] = useState('');
  const [canSaveCurrentTab, setCanSaveCurrentTab] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'error' | 'success'; text: string } | null>(
    null
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [failedFavicons, setFailedFavicons] = useState<Record<string, boolean>>({});

  // Inline edit states
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editFolder, setEditFolder] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editNote, setEditNote] = useState('');

  // 5-second Undo toast state
  const [undoItem, setUndoItem] = useState<BookmarkItem | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);

  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      getTranslation(language, key, params),
    [language]
  );

  const refreshActiveTabState = useCallback(async () => {
    if (!chrome.tabs?.query) return;
    try {
      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      setCanSaveCurrentTab(Boolean(activeTab?.url && normalizeBookmarkUrl(activeTab.url)));
    } catch {
      setCanSaveCurrentTab(false);
    }
  }, []);

  const loadData = useCallback(async () => {
    const [items, storedLang, statusData] = await Promise.all([
      getAllBookmarks(),
      getStoredLanguage(),
      chrome.storage.local.get('browsersync_status'),
    ]);
    const storedStatus = statusData?.browsersync_status as { isSyncing?: boolean } | undefined;
    setBookmarks(items);
    setLanguage(storedLang);
    setIsSyncing(Boolean(storedStatus?.isSyncing));
    void refreshActiveTabState();
  }, [refreshActiveTabState]);

  useEffect(() => {
    void loadData();

    const onStorageChanged = (changes: { [key: string]: chrome.storage.StorageChange }) => {
      if (changes.browsersync_bookmarks) {
        void getAllBookmarks().then(setBookmarks);
      }
      if (changes.browsersync_status) {
        const val = changes.browsersync_status.newValue as { isSyncing?: boolean } | undefined;
        if (val) setIsSyncing(Boolean(val.isSyncing));
      }
      if (changes.browsersync_lang) {
        const newLang = changes.browsersync_lang.newValue;
        if (newLang === 'vi' || newLang === 'en') {
          setLanguage(newLang);
        }
      }
    };

    const onTabActivated = () => {
      void refreshActiveTabState();
    };
    const onTabUpdated = (
      _tabId: number,
      changeInfo: { url?: string; status?: string },
      tab: chrome.tabs.Tab
    ) => {
      if (tab.active && (changeInfo.url || changeInfo.status === 'complete')) {
        void refreshActiveTabState();
      }
    };

    chrome.storage.onChanged.addListener(onStorageChanged);
    chrome.tabs?.onActivated?.addListener(onTabActivated);
    chrome.tabs?.onUpdated?.addListener(onTabUpdated);

    return () => {
      chrome.storage.onChanged.removeListener(onStorageChanged);
      chrome.tabs?.onActivated?.removeListener(onTabActivated);
      chrome.tabs?.onUpdated?.removeListener(onTabUpdated);
    };
  }, [loadData, refreshActiveTabState]);

  // Global keyboard shortcuts: `/` focuses search, `Esc` clears & blurs
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditingInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT');

      if (e.key === '/' && !isEditingInput && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'Escape') {
        if (menuOpen) {
          setMenuOpen(false);
          return;
        }
        if (editingId) {
          setEditingId(null);
          return;
        }
        if (document.activeElement === searchInputRef.current || search) {
          setSearch('');
          searchInputRef.current?.blur();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingId, menuOpen, search]);

  // Close export/import dropdown on outside click
  useEffect(() => {
    if (!menuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [menuOpen]);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    };
  }, []);

  const folders = useMemo(() => {
    const set = new Set<string>();
    for (const bm of bookmarks) {
      if (bm.folder) set.add(bm.folder);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [bookmarks]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const bm of bookmarks) {
      for (const tag of bm.tags) {
        set.add(tag);
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [bookmarks]);

  const filteredBookmarks = useMemo(
    () =>
      queryBookmarks(bookmarks, {
        search,
        folder: selectedFolder || undefined,
        tag: selectedTag || undefined,
      }),
    [bookmarks, search, selectedFolder, selectedTag]
  );

  const hasActiveFilters = Boolean(search.trim() || selectedFolder || selectedTag);

  const handleSaveCurrentPage = async () => {
    setStatusMsg(null);
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!activeTab?.url || !normalizeBookmarkUrl(activeTab.url)) {
      setStatusMsg({ type: 'error', text: t('bookmarkInternalPage') });
      return;
    }

    chrome.runtime.sendMessage(
      {
        type: 'SAVE_BOOKMARK',
        flashBadge: true,
        bookmark: {
          url: activeTab.url,
          title: activeTab.title || activeTab.url,
        },
      },
      (res) => {
        if (chrome.runtime.lastError || !res?.success) {
          setStatusMsg({
            type: 'error',
            text: res?.message || chrome.runtime.lastError?.message || t('bookmarkSaveFailed'),
          });
          return;
        }
        setStatusMsg({ type: 'success', text: t('bookmarkSavedSuccess') });
        void getAllBookmarks().then(setBookmarks);
      }
    );
  };

  const handleSyncNow = () => {
    setIsSyncing(true);
    setStatusMsg(null);
    chrome.runtime.sendMessage({ type: 'SYNC_BOOKMARKS' }, (res) => {
      setIsSyncing(false);
      if (chrome.runtime.lastError || !res?.success) {
        setStatusMsg({
          type: 'error',
          text: res?.message || chrome.runtime.lastError?.message || t('syncFailed'),
        });
        return;
      }
      setStatusMsg({ type: 'success', text: t('syncSuccess', { count: res.count || 0 }) });
      void getAllBookmarks().then(setBookmarks);
    });
  };

  const startEdit = (bm: BookmarkItem) => {
    setEditingId(bm.id);
    setEditTitle(bm.title);
    setEditFolder(bm.folder);
    setEditTags(bm.tags.join(', '));
    setEditNote(bm.note);
  };

  const handleSaveEdit = (e: React.FormEvent, bm: BookmarkItem) => {
    e.preventDefault();
    setStatusMsg(null);
    const parsedTags = editTags
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    chrome.runtime.sendMessage(
      {
        type: 'SAVE_BOOKMARK',
        bookmark: {
          id: bm.id,
          url: bm.url,
          title: editTitle.trim() || bm.url,
          folder: editFolder,
          tags: parsedTags,
          note: editNote,
        },
      },
      (res) => {
        if (chrome.runtime.lastError || !res?.success) {
          setStatusMsg({
            type: 'error',
            text: res?.message || chrome.runtime.lastError?.message || t('bookmarkSaveFailed'),
          });
          return;
        }
        setEditingId(null);
        setStatusMsg({ type: 'success', text: t('bookmarkUpdatedSuccess') });
        void getAllBookmarks().then(setBookmarks);
      }
    );
  };

  const handleDelete = (bm: BookmarkItem) => {
    setStatusMsg(null);
    chrome.runtime.sendMessage({ type: 'DELETE_BOOKMARK', id: bm.id }, (res) => {
      if (chrome.runtime.lastError || !res?.success) {
        setStatusMsg({
          type: 'error',
          text: res?.message || chrome.runtime.lastError?.message || t('bookmarkSaveFailed'),
        });
        return;
      }
      if (editingId === bm.id) setEditingId(null);
      setUndoItem(bm);
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      undoTimerRef.current = setTimeout(() => {
        setUndoItem(null);
      }, 5000);
      void getAllBookmarks().then(setBookmarks);
    });
  };

  const handleUndoDelete = () => {
    if (!undoItem) return;
    const targetId = undoItem.id;
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoItem(null);

    chrome.runtime.sendMessage({ type: 'RESTORE_BOOKMARK', id: targetId }, (res) => {
      if (chrome.runtime.lastError || !res?.success) {
        setStatusMsg({
          type: 'error',
          text: res?.message || chrome.runtime.lastError?.message || t('bookmarkSaveFailed'),
        });
        return;
      }
      setStatusMsg({ type: 'success', text: t('bookmarkRestoredSuccess') });
      void getAllBookmarks().then(setBookmarks);
    });
  };

  const handleCopyUrl = async (bm: BookmarkItem) => {
    try {
      await navigator.clipboard.writeText(bm.url);
      setCopiedId(bm.id);
      setTimeout(() => {
        setCopiedId((prev) => (prev === bm.id ? null : prev));
      }, 1500);
    } catch {
      // Clipboard API unavailable
    }
  };

  const handleOpenUrl = (url: string) => {
    if (chrome.tabs?.create) {
      void chrome.tabs.create({ url });
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleExportJson = () => {
    setMenuOpen(false);
    const json = exportBookmarksToJson(bookmarks);
    const dateStamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(`browsersync-bookmarks-${dateStamp}.json`, json, 'application/json');
  };

  const handleExportHtml = () => {
    setMenuOpen(false);
    const html = exportBookmarksToNetscapeHtml(bookmarks);
    const dateStamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(`browsersync-bookmarks-${dateStamp}.html`, html, 'text/html');
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    setMenuOpen(false);
    if (!file) return;

    setStatusMsg(null);
    try {
      const content = await file.text();
      const entries = parseImportedBookmarks(content, file.name);
      if (entries.length === 0) {
        setStatusMsg({ type: 'error', text: t('importEmpty') });
        return;
      }
      const settings = await getSettings();
      const { importedCount } = await importBookmarksToLocal(entries, settings.deviceId);
      setStatusMsg({ type: 'success', text: t('importSuccess', { count: importedCount }) });
      await getAllBookmarks().then(setBookmarks);
      chrome.runtime.sendMessage({ type: 'SYNC_BOOKMARKS' }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      setStatusMsg({ type: 'error', text: t('importFailed') });
    }
  };

  return (
    <div className="sp-shell">
      <div className="sp-topbar">
        <header className="sp-header">
          <div className="sp-brand">
            <Bookmark size={15} strokeWidth={1.75} />
            <span className="sp-title">{t('sidePanelTitle')}</span>
            <span className="sp-count-badge">{t('bookmarkCount', { count: bookmarks.length })}</span>
          </div>

          <div className="sp-header-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleSaveCurrentPage}
              disabled={!canSaveCurrentTab}
              title={canSaveCurrentTab ? t('saveCurrentPage') : t('bookmarkInternalPage')}
            >
              <BookmarkPlus size={13} strokeWidth={1.75} />
              <span>{t('saveCurrentPage')}</span>
            </button>

            <button
              type="button"
              className="btn btn-secondary btn-icon"
              onClick={handleSyncNow}
              disabled={isSyncing}
              title={isSyncing ? t('syncing') : t('syncNow')}
            >
              <RefreshCw
                size={14}
                strokeWidth={1.75}
                className={isSyncing ? 'animate-spin' : ''}
              />
            </button>

            <div className="sp-menu-wrap" ref={menuWrapRef}>
              <button
                type="button"
                className="btn btn-secondary btn-icon"
                onClick={() => setMenuOpen((prev) => !prev)}
                title={t('exportImport')}
              >
                <Download size={14} strokeWidth={1.75} />
              </button>

              {menuOpen ? (
                <div className="sp-menu-dropdown">
                  <button type="button" className="sp-menu-item" onClick={handleExportJson}>
                    <Download size={13} strokeWidth={1.75} />
                    <span>{t('exportJson')}</span>
                  </button>
                  <button type="button" className="sp-menu-item" onClick={handleExportHtml}>
                    <Download size={13} strokeWidth={1.75} />
                    <span>{t('exportHtml')}</span>
                  </button>
                  <button
                    type="button"
                    className="sp-menu-item"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={13} strokeWidth={1.75} />
                    <span>{t('importFile')}</span>
                  </button>
                </div>
              ) : null}

              <input
                ref={fileInputRef}
                type="file"
                accept=".json,.html,.htm,application/json,text/html"
                style={{ display: 'none' }}
                onChange={handleImportFile}
              />
            </div>
          </div>
        </header>

        <div className="sp-controls">
          <div className="sp-search-row">
            <div className="sp-search-box">
              <Search size={13} strokeWidth={1.75} className="sp-search-icon" />
              <input
                ref={searchInputRef}
                className="sp-input sp-search-input"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('searchBookmarksPlaceholder')}
              />
              {search ? (
                <button
                  type="button"
                  className="sp-search-clear"
                  onClick={() => setSearch('')}
                  aria-label="Clear"
                >
                  <X size={13} strokeWidth={1.75} />
                </button>
              ) : null}
            </div>
          </div>

          <div className="sp-filter-row">
            <select
              className="sp-select"
              value={selectedFolder}
              onChange={(e) => setSelectedFolder(e.target.value)}
            >
              <option value="">{t('allFolders')}</option>
              <option value="__uncategorized__">{t('uncategorizedFolder')}</option>
              {folders.map((folder) => (
                <option key={folder} value={folder}>
                  {folder}
                </option>
              ))}
            </select>

            {hasActiveFilters ? (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setSearch('');
                  setSelectedFolder('');
                  setSelectedTag('');
                }}
              >
                {t('clearFilters')}
              </button>
            ) : null}
          </div>

          {allTags.length > 0 ? (
            <div className="sp-tags-strip">
              {allTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className={`sp-tag-chip ${selectedTag === tag ? 'active' : ''}`}
                  onClick={() => setSelectedTag((prev) => (prev === tag ? '' : tag))}
                >
                  #{tag}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>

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

      <div className="sp-list">
        {filteredBookmarks.length === 0 ? (
          <div className="sp-empty">
            <Bookmark size={20} strokeWidth={1.5} />
            <div className="sp-empty-title">
              {bookmarks.length === 0 ? t('noBookmarksTitle') : t('noMatchingBookmarks')}
            </div>
            {bookmarks.length === 0 ? (
              <div className="sp-empty-hint">{t('noBookmarksHint')}</div>
            ) : null}
          </div>
        ) : (
          filteredBookmarks.map((bm) => {
            const faviconSrc = getChromeFaviconUrl(bm.url, 32);
            const showFavicon = faviconSrc && !failedFavicons[bm.id];
            const isEditing = editingId === bm.id;

            return (
              <article key={bm.id} className="sp-card">
                <div className="sp-card-top">
                  <div className="sp-card-main">
                    {showFavicon ? (
                      <img
                        src={faviconSrc}
                        alt=""
                        width={16}
                        height={16}
                        className="sp-favicon"
                        onError={() =>
                          setFailedFavicons((prev) => ({ ...prev, [bm.id]: true }))
                        }
                      />
                    ) : (
                      <Globe size={15} strokeWidth={1.75} className="sp-favicon-fallback" />
                    )}

                    <div className="sp-card-text">
                      <button
                        type="button"
                        className="sp-card-title"
                        onClick={() => handleOpenUrl(bm.url)}
                        title={bm.url}
                      >
                        {bm.title}
                      </button>
                      <div className="sp-card-host" title={bm.url}>
                        {extractHostname(bm.url)}
                      </div>
                    </div>
                  </div>

                  <div className="sp-card-actions">
                    <button
                      type="button"
                      className="sp-action-btn"
                      onClick={() => handleOpenUrl(bm.url)}
                      title={t('openInNewTab')}
                    >
                      <ExternalLink size={13} strokeWidth={1.75} />
                    </button>
                    <button
                      type="button"
                      className="sp-action-btn"
                      onClick={() => handleCopyUrl(bm)}
                      title={copiedId === bm.id ? t('urlCopied') : t('copyUrl')}
                    >
                      {copiedId === bm.id ? (
                        <Check size={13} strokeWidth={2} color="#10b981" />
                      ) : (
                        <Copy size={13} strokeWidth={1.75} />
                      )}
                    </button>
                    <button
                      type="button"
                      className="sp-action-btn"
                      onClick={() => (isEditing ? setEditingId(null) : startEdit(bm))}
                      title={t('bookmarkEdit')}
                    >
                      <Pencil size={13} strokeWidth={1.75} />
                    </button>
                    <button
                      type="button"
                      className="sp-action-btn danger"
                      onClick={() => handleDelete(bm)}
                      title={t('bookmarkDelete')}
                    >
                      <Trash2 size={13} strokeWidth={1.75} />
                    </button>
                  </div>
                </div>

                {(bm.folder || bm.tags.length > 0) && !isEditing ? (
                  <div className="sp-card-meta">
                    {bm.folder ? (
                      <span className="sp-folder-pill">
                        <Folder size={11} strokeWidth={1.75} />
                        <span>{bm.folder}</span>
                      </span>
                    ) : null}
                    {bm.tags.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        className={`sp-tag-chip ${selectedTag === tag ? 'active' : ''}`}
                        onClick={() => setSelectedTag((prev) => (prev === tag ? '' : tag))}
                      >
                        #{tag}
                      </button>
                    ))}
                  </div>
                ) : null}

                {bm.note && !isEditing ? <p className="sp-card-note">{bm.note}</p> : null}

                {isEditing ? (
                  <form onSubmit={(e) => handleSaveEdit(e, bm)} className="sp-edit-form">
                    <input
                      className="sp-input"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      placeholder={t('bookmarkTitlePlaceholder')}
                    />
                    <div className="sp-edit-row">
                      <input
                        className="sp-input"
                        value={editFolder}
                        onChange={(e) => setEditFolder(e.target.value)}
                        placeholder={t('bookmarkFolderPlaceholder')}
                      />
                      <input
                        className="sp-input"
                        value={editTags}
                        onChange={(e) => setEditTags(e.target.value)}
                        placeholder={t('bookmarkTagsPlaceholder')}
                      />
                    </div>
                    <input
                      className="sp-input"
                      value={editNote}
                      onChange={(e) => setEditNote(e.target.value)}
                      placeholder={t('bookmarkNotePlaceholder')}
                    />
                    <div className="sp-edit-actions">
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => setEditingId(null)}
                      >
                        {t('bookmarkCancel')}
                      </button>
                      <button type="submit" className="btn btn-primary">
                        {t('bookmarkSaveChanges')}
                      </button>
                    </div>
                  </form>
                ) : null}
              </article>
            );
          })
        )}
      </div>

      {undoItem ? (
        <div className="sp-toast">
          <span>{t('bookmarkDeletedSuccess')}</span>
          <button type="button" className="btn btn-primary" onClick={handleUndoDelete}>
            {t('undo')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
