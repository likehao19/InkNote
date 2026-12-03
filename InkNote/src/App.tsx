import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { readText as readClipboardText, writeText as writeClipboardText } from "@tauri-apps/plugin-clipboard-manager";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { message as nativeMessage } from "@tauri-apps/plugin-dialog";
import { disable as disableAutostart, enable as enableAutostart, isEnabled as isAutostartEnabled } from "@tauri-apps/plugin-autostart";
import { Eye, Pencil } from "lucide-react";
import type { AiSelectionSnapshot, EditorRef } from "./components/Editor";
import type { SettingsCategory } from "./components/Settings";
import Titlebar from "./components/Titlebar";
import DocumentTabs from "./components/DocumentTabs";
import { loadSession, restoreSession, saveSessionDraft, startSessionBackup, type SessionTab } from "./lib/sessionRecovery";
import Sidebar, { type SidebarTab } from "./components/Sidebar";
import { SidebarPanel } from "./components/SidebarPanel";
import StatusBar from "./components/StatusBar";
import Toast from "./components/Toast";
import type { UpdateProgressState } from "./components/UpdateProgress";
import WelcomePanel from "./components/WelcomePanel";
import * as api from "./lib/tauri";
import { initPlatform } from "./lib/platform";
import { setConfirmHandler } from "./lib/confirmBridge";
import { readEditorViewState, type EditorViewState } from "./lib/editorViewState";
import { setEditorBridge, type PromptRequest } from "./lib/editorBridge";
import {
  addRecentFile,
  clearRecentFiles,
  getRecentFiles,
  remapRecentFiles,
  removeRecentFile,
  removeRecentFilesUnder,
  trimRecentFiles,
} from "./lib/recent";
import {
  getWorkspaceFolders,
  setWorkspaceFolders,
  getLastFile,
  clearLastFile,
  remapLastFile,
  clearLastFileUnder,
  setLastFile,
  getSidebarTab,
  setSidebarTab as persistSidebarTab,
  type SavedSidebarTab,
} from "./lib/workspace";
import { apply as applyTheme, getThemePref, resolveTheme, setThemePref, type ThemePref } from "./lib/theme";
import {
  applyMarkdownTheme,
  getMarkdownTheme,
  isMarkdownTheme,
  setMarkdownTheme,
  type MarkdownTheme,
} from "./lib/markdownTheme";
import { getLocale, setLocale, t, type Locale } from "./lib/i18n";
import {
  applyEditorLayoutPrefs,
  getConfirmDelete,
  getConfirmDiscard,
  getDefaultEditorMode,
  getDefaultSidebarTab,
  getEditorWidthPreset,
  getFocusMaxWidth,
  getFontSize,
  getLineHeight,
  getLineNumbers,
  getRecentFilesLimit,
  getRestoreLastFolder,
  getRestoreLastFile,
  getEditorZoom,
  getExternalOpenReadOnly,
  getAutoAddDocumentFolder,
  getNewDocumentMetadata,
  getMetadataTitle,
  getMetadataAuthor,
  setEditorZoom as persistEditorZoom,
  setExternalOpenReadOnly as persistExternalOpenReadOnly,
  setAutoAddDocumentFolder as persistAutoAddDocumentFolder,
  setNewDocumentMetadata as persistNewDocumentMetadata,
  setMetadataTitle as persistMetadataTitle,
  setMetadataAuthor as persistMetadataAuthor,
  getFontFamily,
  setFontFamily as persistFontFamily,
  getMonoFontFamily,
  setMonoFontFamily as persistMonoFontFamily,
  setRestoreLastFile as persistRestoreLastFile,
  getShowStatusBar,
  getSidebarVisiblePref,
  getSpellCheck,
  getTabSize,
  getTypewriterPadding,
  getWordWrap,
  setConfirmDelete as persistConfirmDelete,
  setConfirmDiscard as persistConfirmDiscard,
  setDefaultEditorMode,
  setDefaultSidebarTab,
  setEditorWidthPreset as persistEditorWidthPreset,
  setFocusMaxWidth as persistFocusMaxWidth,
  setFontSize as persistFontSize,
  setLineHeight as persistLineHeight,
  setLineNumbers as persistLineNumbers,
  setRecentFilesLimit as persistRecentFilesLimit,
  setRestoreLastFolder as persistRestoreLastFolder,
  setShowStatusBar as persistShowStatusBar,
  setSidebarVisiblePref,
  setSidebarWidth as persistSidebarWidth,
  getSidebarWidth,
  setSpellCheck as persistSpellCheck,
  setTabSize as persistTabSize,
  setTypewriterPadding as persistTypewriterPadding,
  setWordWrap as persistWordWrap,
  type DefaultEditorMode,
  type EditorWidthPreset,
} from "./lib/preferences";
import { formatFrontMatter } from "./lib/frontmatter";
import { dirOf, isValidEntryName, joinPath, basename, relativePath, remapPath, isPathUnder } from "./lib/paths";
import { sameDocumentPath, useTabsStore, type TabDoc } from "./store/useTabsStore";
import type { EditorAction } from "./editor";
import { setTableInsertRequestHandler } from "./editor/tableInsertBridge";
import { useToast } from "./lib/useToast";
import { countWords, estimateReadMinutes } from "./lib/wordCount";
import { nextUpdatePercent } from "./lib/updateProgress";
import {
  clearPendingImages,
  commitPendingImages,
  pendingImageDataUrls,
  preparePendingImages,
  rollbackPendingImages,
  restorePendingImages,
  snapshotPendingImages,
  type PendingImageSnapshot,
} from "./lib/pendingImages";
import { removeTreeExpansion } from "./lib/treeState";
import { extractMarkdownOutline } from "./lib/markdownOutline";
import { findLinkedHeading } from "./editor/previewLinks";
import { NATIVE_MENU_EVENT, setupMacNativeMenu } from "./lib/nativeMenu";
import { invalidateWorkspaceFileCache } from "./lib/workspaceSearch";
import { flushSettingsStore } from "./lib/settingsStore";
import { formatError } from "./lib/errors";
import { scheduleIdleTask } from "./lib/startup";
import {
  cleanupRemovedManagedImages,
  prepareManagedImagesForSaveAs,
  removeDocumentWithManagedImages,
  transferDocumentWithManagedImages,
  type DocumentTransferMode,
  type FileConflictAction,
} from "./lib/documentAssets";
import { rewriteManagedImageReferences } from "./lib/imageAssets";
import { UTF8_TEXT_ENCODING } from "./lib/textEncoding";
import { getAiConfig, saveAiConfig, type AiConfig } from "./lib/ai";
import {
  APP_SHORTCUT_ACTIONS,
  getDefaultShortcutMap,
  getShortcutMap,
  matchesShortcut,
  setShortcutMap as persistShortcutMap,
  type ShortcutMap,
} from "./lib/shortcuts";

const Editor = lazy(() => import("./components/Editor"));
const Settings = lazy(() => import("./components/Settings"));
const ReloadDialog = lazy(() => import("./components/ReloadDialog"));
const TableSizePicker = lazy(() => import("./components/TableSizePicker"));
const ConfirmDialog = lazy(() => import("./components/ConfirmDialog"));
const LinkInsertDialog = lazy(() => import("./components/LinkInsertDialog"));
const ImageInsertDialog = lazy(() => import("./components/ImageInsertDialog"));
const ShortcutsDialog = lazy(() => import("./components/ShortcutsDialog"));
const AboutDialog = lazy(() => import("./components/AboutDialog"));
const GlobalSearchDialog = lazy(() => import("./components/GlobalSearchDialog"));
const QuickOpenDialog = lazy(() => import("./components/QuickOpenDialog"));
const DocumentSearchDialog = lazy(() => import("./components/DocumentSearchDialog"));
const PromptDialog = lazy(() => import("./components/PromptDialog"));
const FileConflictDialog = lazy(() => import("./components/FileConflictDialog"));
const AiDialog = lazy(() => import("./components/AiDialog"));

function formatLocalDate(timestamp: number): string {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export default function App() {
  const sessionBackupRef = useRef<ReturnType<typeof startSessionBackup> | null>(null);
  const sessionReadyRef = useRef<Promise<void>>(Promise.resolve());
  const deferredSessionTabs = useRef<SessionTab[]>([]);
  const sessionDraftChoice = useRef<((choice: "save" | "discard" | "cancel") => void) | null>(null);
  const [sessionDraftPrompt, setSessionDraftPrompt] = useState<SessionTab | null>(null);
  const editorRef = useRef<EditorRef>(null);
  const editorRefs = useRef(new Map<string, EditorRef>());
  const tabCloseRunningRef = useRef(false);
  const saveChoiceRef = useRef<((choice: "save" | "discard" | "cancel") => void) | null>(null);
  const [saveChoiceName, setSaveChoiceName] = useState<string | null>(null);
  const scrollAfterLoadRef = useRef<number | null>(null);
  const linkedHeadingRef = useRef<{ tabId: string; line: number } | null>(null);
  const [linkHistory, setLinkHistory] = useState<{ id: string; path: string; line: number }[]>([]);
  const closedDocs = useRef<{
    index: number;
    viewState?: EditorViewState;
    fileIdentity?: string;
    path: string | null;
    content: string;
    diskContent: string;
    dirty: boolean;
    mode: TabDoc["mode"];
    encoding: TabDoc["encoding"];
    externalDocument: boolean;
    documentEditable: boolean;
    sampleDocument: boolean;
    pendingImages: PendingImageSnapshot[];
  }[]>([]);
  const { message: toastMessage, toastKind, show, showSuccess, showError } = useToast();
  const updateRunningRef = useRef(false);
  const updateCheckRunningRef = useRef(false);
  const automaticUpdateCheckStartedRef = useRef(false);
  const availableUpdateRef = useRef<Update | null>(null);
  const closingRef = useRef(false);
  const fileLoadRequestRef = useRef(0);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgressState | null>(null);
  const confirmResolveRef = useRef<((v: boolean) => void) | null>(null);
  const linkResolveRef = useRef<((v: { text: string; url: string } | null) => void) | null>(null);
  const imageResolveRef = useRef<((v: { alt: string; path: string } | null) => void) | null>(null);
  const fileConflictResolveRef = useRef<((v: FileConflictAction | "cancel") => void) | null>(null);
  const promptResolveRef = useRef<((v: string | null) => void) | null>(null);
  const {
    tabs,
    activeId,
    focusMode,
    typewriterMode,
    openTab,
    newTab,
    closeTab,
    activateTab,
    moveTabBefore,
    setDocumentOptions,
    restoreTab,
    updateContent,
    setMode,
    markSaved,
    loadFromDisk,
    setPath,
    getActive,
    toggleFocusMode,
    toggleTypewriterMode,
  } = useTabsStore();

  const active = getActive();
  const activeTabId = active?.id ?? activeId;
  useLayoutEffect(() => {
    editorRef.current = editorRefs.current.get(activeTabId) ?? null;
  }, [activeTabId]);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsCategory, setSettingsCategory] = useState<SettingsCategory>("general");
  const openSettings = useCallback((category: SettingsCategory = "general") => {
    setSettingsCategory(category);
    setSettingsOpen(true);
  }, []);
  const [aiConfig, setAiConfigState] = useState<AiConfig>(getAiConfig);
  const [aiDialog, setAiDialog] = useState<{
    tabId: string;
    selection: AiSelectionSnapshot;
  } | null>(null);
  const [launchAtLogin, setLaunchAtLogin] = useState<boolean | null>(null);
  const [systemSettingsBusy, setSystemSettingsBusy] = useState(false);
  const [shortcutMap, setShortcutMap] = useState<ShortcutMap>(getShortcutMap);
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>(getSidebarTab);
  const [sidebarVisible, setSidebarVisible] = useState(getSidebarVisiblePref);
  const [sidebarStartupVisible, setSidebarStartupVisible] = useState(getSidebarVisiblePref);
  const [startupPending, setStartupPending] = useState(true);
  const dirWatchChainRef = useRef<Promise<void>>(Promise.resolve());
  const fileWatchChainRef = useRef<Promise<void>>(Promise.resolve());
  const externalChecksRef = useRef(new Map<string, number>());
  const externalSyncRef = useRef({ active: true, epoch: 0 });
  useLayoutEffect(() => {
    externalSyncRef.current.active = true;
    return () => {
      externalSyncRef.current.active = false;
      externalSyncRef.current.epoch++;
    };
  }, []);
  const [sidebarWidth, setSidebarWidth] = useState(getSidebarWidth);
  const [folderPaths, setFolderPaths] = useState<string[]>([]);
  const [dirTick, setDirTick] = useState(0);
  const [recentFiles, setRecentFiles] = useState(getRecentFiles);
  const [reloadPrompt, setReloadPrompt] = useState<{ id: string; path: string; disk: api.TextFileContent } | null>(null);
  const currentPrompt = useRef(reloadPrompt);
  useLayoutEffect(() => { currentPrompt.current = reloadPrompt; }, [reloadPrompt]);
  useLayoutEffect(() => {
    setReloadPrompt(null);
  }, [activeTabId]);
  useEffect(() => {
    if (active?.externalStatus !== "conflict") setReloadPrompt(null);
  }, [active?.externalStatus]);
  const [tablePickerOpen, setTablePickerOpen] = useState(false);
  const [confirmMessage, setConfirmMessage] = useState<string | null>(null);
  const [linkDialogText, setLinkDialogText] = useState<string | null>(null);
  const [imageDialog, setImageDialog] = useState<{ alt: string; path: string } | null>(null);
  const [promptDialog, setPromptDialog] = useState<PromptRequest | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [quickOpenOpen, setQuickOpenOpen] = useState(false);
  const [documentSearch, setDocumentSearch] = useState<{ open: boolean; replace: boolean; query: string }>({
    open: false,
    replace: false,
    query: "",
  });
  const [fileRevealRequest, setFileRevealRequest] = useState<{ path: string; id: number } | null>(null);
  const fileRevealIdRef = useRef(0);
  const [fileRenameRequest, setFileRenameRequest] = useState<{ path: string; id: number } | null>(null);
  const fileRenameIdRef = useRef(0);
  const [treeDropTarget, setTreeDropTarget] = useState<string | null>(null);
  const [importConflict, setImportConflict] = useState<{ path: string; targetDir: string } | null>(null);
  const handleRenameRequestHandled = useCallback((id: number) => {
    setFileRenameRequest((request) => request?.id === id ? null : request);
  }, []);

  const [canReopenClosed, setCanReopenClosed] = useState(false);
  const [cursorLine, setCursorLine] = useState(1);
  const [viewportRange, setViewportRange] = useState({ from: 1, to: 1 });
  const [locale, setLocaleState] = useState<Locale>(getLocale);
  const [theme, setTheme] = useState<ThemePref>(getThemePref);
  const [markdownTheme, setMarkdownThemeState] = useState<MarkdownTheme>(getMarkdownTheme);
  const handleMarkdownTheme = useCallback((next: MarkdownTheme) => {
    setMarkdownThemeState(next);
    setMarkdownTheme(next);
  }, []);
  const [fontSize, setFontSize] = useState(getFontSize);
  const [lineHeight, setLineHeight] = useState(getLineHeight);
  const [editorWidthPreset, setEditorWidthPreset] = useState<EditorWidthPreset>(getEditorWidthPreset);
  const [focusMaxWidth, setFocusMaxWidth] = useState(getFocusMaxWidth);
  const [restoreLastFolder, setRestoreLastFolder] = useState(getRestoreLastFolder);
  const [restoreLastFile, setRestoreLastFile] = useState(getRestoreLastFile);
  const [fontFamily, setFontFamilyState] = useState(getFontFamily);
  const [monoFontFamily, setMonoFontFamilyState] = useState(getMonoFontFamily);
  const [editorZoom, setEditorZoomState] = useState(getEditorZoom);
  const [confirmDiscard, setConfirmDiscard] = useState(getConfirmDiscard);
  const [confirmDelete, setConfirmDelete] = useState(getConfirmDelete);
  const [recentFilesLimit, setRecentFilesLimit] = useState(getRecentFilesLimit);
  const [defaultSidebarTab, setDefaultSidebarTabState] = useState<SavedSidebarTab>(getDefaultSidebarTab);
  const [defaultEditorMode, setDefaultEditorModeState] = useState<DefaultEditorMode>(getDefaultEditorMode);
  const [lineNumbers, setLineNumbers] = useState(getLineNumbers);
  const [wordWrap, setWordWrap] = useState(getWordWrap);
  const [tabSize, setTabSize] = useState(getTabSize);
  const [spellCheck, setSpellCheck] = useState(getSpellCheck);
  const [externalOpenReadOnly, setExternalOpenReadOnly] = useState(getExternalOpenReadOnly);
  const [autoAddDocumentFolder, setAutoAddDocumentFolder] = useState(getAutoAddDocumentFolder);
  const [newDocumentMetadata, setNewDocumentMetadata] = useState(getNewDocumentMetadata);
  const [metadataTitle, setMetadataTitle] = useState(getMetadataTitle);
  const [metadataAuthor, setMetadataAuthor] = useState(getMetadataAuthor);
  const externalDocument = active?.externalDocument ?? false;
  const documentEditable = active?.documentEditable ?? true;
  const welcomeDismissed = active?.welcomeDismissed ?? false;
  const setDocumentEditable = useCallback((value: boolean) => {
    setDocumentOptions(useTabsStore.getState().activeId, { documentEditable: value });
  }, [setDocumentOptions]);

  const showOutlineForExternalOpen = useCallback(() => {
    if (!getSidebarVisiblePref()) return;
    const editorState = useTabsStore.getState();
    if (editorState.focusMode) editorState.toggleFocusMode();
    setSidebarTab("outline");
    setSidebarVisible(true);
  }, []);
  const [typewriterPadding, setTypewriterPadding] = useState(getTypewriterPadding);
  const [showStatusBar, setShowStatusBar] = useState(getShowStatusBar);

  const createNewDocumentContent = useCallback(() => {
    if (!newDocumentMetadata) return "";
    return formatFrontMatter({
      title: metadataTitle,
      author: metadataAuthor,
      date: formatLocalDate(Date.now()),
    });
  }, [newDocumentMetadata, metadataTitle, metadataAuthor]);

  const finishImportedFile = useCallback((path: string, rename: boolean) => {
    setDirTick((value) => value + 1);
    if (rename) {
      setFileRenameRequest({ path, id: ++fileRenameIdRef.current });
      show(t(locale, "toast.fileImportedRename"));
    } else {
      showSuccess(t(locale, "toast.fileImported"));
    }
  }, [locale, show, showSuccess]);

  const askFileConflict = useCallback((path: string, targetDir: string) => (
    new Promise<FileConflictAction | "cancel">((resolve) => {
      fileConflictResolveRef.current = resolve;
      setImportConflict({ path, targetDir });
    })
  ), []);

  const resolveImportConflict = useCallback((action: FileConflictAction | "cancel") => {
    fileConflictResolveRef.current?.(action);
    fileConflictResolveRef.current = null;
    setImportConflict(null);
  }, []);

  const handleTransferPath = useCallback(async (
    path: string,
    targetDir: string,
    mode: "copy" | "cut",
  ): Promise<string | null> => {
    const transferMode: DocumentTransferMode = mode === "cut" ? "move" : "copy";
    try {
      return await transferDocumentWithManagedImages(path, targetDir, transferMode);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== t(locale, "error.fileExists")) throw error;
      const action = await askFileConflict(path, targetDir);
      if (action === "cancel") return null;
      const transferredPath = await transferDocumentWithManagedImages(path, targetDir, transferMode, action);
      if (action === "rename") {
        setFileRenameRequest({ path: transferredPath, id: ++fileRenameIdRef.current });
      }
      return transferredPath;
    }
  }, [locale, askFileConflict]);

  const fileName = useMemo(() => {
    if (!active?.path) return t(locale, "title.untitled");
    return active.path.split(/[\\/]/).pop() || active.path;
  }, [active?.path, locale]);

  const setTitle = useCallback((path: string | null) => {
    const name = path
      ? path.split(/[\\/]/).pop() || path
      : t(locale, "title.untitled");
    const brand = locale === "zh" ? "墨笺 InkNote" : "InkNote";
    getCurrentWindow().setTitle(`${name} — ${brand}`);
  }, [locale]);

  const askConfirm = useCallback((message: string) => {
    return new Promise<boolean>((resolve) => {
      confirmResolveRef.current = resolve;
      setConfirmMessage(message);
    });
  }, []);

  const resolveConfirm = useCallback((ok: boolean) => {
    confirmResolveRef.current?.(ok);
    confirmResolveRef.current = null;
    setConfirmMessage(null);
  }, []);

  const followRenamedTab = useCallback((id: string, oldPath: string, newPath: string) => {
    const state = useTabsStore.getState();
    if (!state.tabs.some((tab) => tab.id === id && tab.path === oldPath)
      || state.tabs.some((tab) => tab.id !== id && tab.path && sameDocumentPath(tab.path, newPath))) return false;
    setPath(id, newPath);
    remapRecentFiles(oldPath, newPath);
    remapLastFile(oldPath, newPath);
    setRecentFiles(getRecentFiles());
    setDirTick((value) => value + 1);
    return true;
  }, [setPath]);

  const addDocumentFolderToWorkspace = useCallback((path: string) => {
    if (!getAutoAddDocumentFolder() || !/\.(md|markdown)$/i.test(path)) return;
    const parent = /^(.*[\\/])[^\\/]+$/.exec(path)?.[1];
    if (!parent) return;
    const folder = /^(?:[a-z]:)?[\\/]$/i.test(parent) ? parent : parent.slice(0, -1);
    const coversFolder = (root: string) => {
      const prefix = root.replace(/[\\/]+$/, "");
      return sameDocumentPath(prefix + "/", folder.slice(0, prefix.length) + "/")
        && (folder.length === prefix.length || /[\\/]/.test(folder.charAt(prefix.length)));
    };
    setFolderPaths((current) => {
      if (current.some(coversFolder)) return current;
      const saved = getWorkspaceFolders();
      const visible = getRestoreLastFolder() ? saved : current;
      const existing = saved.find(coversFolder);
      if (existing) return visible.includes(existing) ? visible : [...visible, existing];
      setWorkspaceFolders([...saved, folder]);
      return [...visible, folder];
    });
  }, []);

  const scrollToLinkedHeading = useCallback((tabId: string, line: number) => {
    requestAnimationFrame(() => {
      if (useTabsStore.getState().activeId === tabId) editorRefs.current.get(tabId)?.scrollToLine(line);
    });
  }, []);

  const loadFile = useCallback(
    async (path: string, options: { external?: boolean; restore?: boolean; linkAnchor?: string } = {}) => {
      const request = ++fileLoadRequestRef.current;
      linkedHeadingRef.current = null;
      const jump = (id: string, content: string) => {
        if (!options.linkAnchor || request !== fileLoadRequestRef.current) return;
        const line = findLinkedHeading(content, options.linkAnchor);
        if (!line) return;
        if (editorRefs.current.has(id)) scrollToLinkedHeading(id, line);
        else linkedHeadingRef.current = { tabId: id, line };
      };
      const existing = useTabsStore.getState().tabs.find((tab) => tab.path && sameDocumentPath(tab.path, path));
      if (existing) {
        activateTab(existing.id);
        jump(existing.id, existing.content);
        addRecentFile(path);
        setRecentFiles(getRecentFiles());
        return true;
      }
      const external = options.external === true;
      try {
        const file = await api.readTextFile(path);
        const renamed = file.fileIdentity ? useTabsStore.getState().tabs.find((tab) =>
          tab.path && !sameDocumentPath(tab.path, path) && tab.fileIdentity === file.fileIdentity) : undefined;
        if (renamed?.path) {
          const found = await api.findRenamedFile(renamed.path, file.fileIdentity!);
          if (found && sameDocumentPath(found, path)) followRenamedTab(renamed.id, renamed.path, path);
        }
        const openedId = openTab(path, file.content, file.encoding, file.fileIdentity, request === fileLoadRequestRef.current);
        if (external && externalOpenReadOnly) setMode(openedId, "preview");
        setDocumentOptions(openedId, { externalDocument: external, documentEditable: !(external && externalOpenReadOnly) });
        if (!options.restore) addDocumentFolderToWorkspace(path);
        addRecentFile(path);
        setRecentFiles(getRecentFiles());
        if (useTabsStore.getState().activeId === openedId) {
          jump(openedId, useTabsStore.getState().getActive()?.content ?? file.content);
          setTitle(path);
          if (!external) setLastFile(path);
        }
        return true;
      } catch (e) {
        if (request !== fileLoadRequestRef.current) return false;
        removeRecentFile(path);
        if (!external && getLastFile() === path) clearLastFile();
        setRecentFiles(getRecentFiles());
        showError(options.linkAnchor !== undefined && e instanceof api.MissingFileError
          ? new Error(t(getLocale(), "error.linkedDocumentMissing", { path }))
          : e);
        return false;
      }
    },
    [openTab, activateTab, setDocumentOptions, setMode, setTitle, showError, externalOpenReadOnly, followRenamedTab, addDocumentFolderToWorkspace, scrollToLinkedHeading],
  );

  const goBackToLink = useCallback(async () => {
    const origin = linkHistory[linkHistory.length - 1];
    if (!origin) return;
    const tab = useTabsStore.getState().tabs.find((item) => item.id === origin.id);
    if (tab) {
      fileLoadRequestRef.current++;
      activateTab(tab.id);
    } else {
      const opening = loadFile(origin.path);
      const request = fileLoadRequestRef.current;
      if (!await opening || request !== fileLoadRequestRef.current) return;
    }
    const id = useTabsStore.getState().activeId;
    if (editorRefs.current.has(id)) scrollToLinkedHeading(id, origin.line);
    else linkedHeadingRef.current = { tabId: id, line: origin.line };
    setLinkHistory((history) => history.filter((item) => item !== origin));
  }, [linkHistory, activateTab, loadFile, scrollToLinkedHeading]);

  const openFileAtLine = useCallback(
    async (path: string, line: number) => {
      const tab = getActive();
      if (tab?.path === path) {
        requestAnimationFrame(() => editorRef.current?.scrollToLine(line));
        return true;
      }
      scrollAfterLoadRef.current = line;
      const loaded = await loadFile(path);
      if (!loaded) scrollAfterLoadRef.current = null;
      return loaded;
    },
    [getActive, loadFile],
  );

  const openFile = useCallback(async () => {
    const p = await api.openFileDialog();
    if (p) await loadFile(p);
  }, [loadFile]);

  const addWorkspaceFolders = useCallback((selected: string[]) => {
    if (!selected.length) return;
    setFolderPaths((current) => {
      const next = getRestoreLastFolder() ? getWorkspaceFolders() : [...current];
      for (const path of selected) {
        if (!next.some((folder) => sameDocumentPath(folder, path))) next.push(path);
      }
      setWorkspaceFolders(next);
      return next;
    });
    setSidebarVisible(true);
    setSidebarTab("files");
    persistSidebarTab("files");
  }, []);

  const openFolder = useCallback(async () => {
    addWorkspaceFolders(await api.openFolderDialog());
  }, [addWorkspaceFolders]);

  const handleRemoveWorkspaceFolder = useCallback((path: string) => {
    removeTreeExpansion(path);
    setFolderPaths((current) => {
      const next = current.filter((folder) => folder !== path);
      setWorkspaceFolders(next);
      return next;
    });
  }, []);

  const saveTab = useCallback(
    async (tabId?: string): Promise<string | null> => {
      const tab = tabId ? useTabsStore.getState().tabs.find((t) => t.id === tabId) : getActive();
      if (!tab) return null;
      let path = tab.path;
      if (!path) {
        path = await api.saveFileDialog();
        if (!path) return null;
      }
      if (useTabsStore.getState().tabs.some((other) => other.id !== tab.id && other.path && sameDocumentPath(other.path, path!))) {
        showError(new Error(t(locale, "tabs.pathOpen")));
        return null;
      }
      let preparedImages: Awaited<ReturnType<typeof preparePendingImages>> = [];
      let documentWritten = false;
      try {
        if (tab.path) {
          const disk = await api.readTextFile(tab.path);
          if (disk.content !== tab.diskContent) {
            useTabsStore.getState().setExternalStatus(tab.id, "conflict");
            if (useTabsStore.getState().activeId === tab.id) setReloadPrompt({ id: tab.id, path, disk });
            throw new Error(t(locale, "error.externalConflict"));
          }
        }
        // 先把未落盘的粘贴图片写出去，再写文档 —— 顺序反了会先触发一次
        // 「图片文件不存在」的重建
        preparedImages = await preparePendingImages(path, tab.content, tab.id);
        const fileIdentity = await api.writeTextFile(path, tab.content, tab.encoding, tab.path ? tab.diskContent : undefined);
        documentWritten = true;
        commitPendingImages(preparedImages);
        markSaved(tab.id, path, tab.content, tab.encoding, fileIdentity);
        editorRefs.current.get(tab.id)?.refreshPreview();
        if (tab.path && tab.path === path) {
          try {
            await cleanupRemovedManagedImages(path, tab.diskContent, tab.content);
          } catch (error) {
            showError(error);
          }
        }
        addRecentFile(path);
        setRecentFiles(getRecentFiles());
        if (useTabsStore.getState().activeId === tab.id) {
          setTitle(path);
          setLastFile(path);
        }
        showSuccess(t(locale, "toast.saved"));
        return path;
      } catch (e) {
        if (e instanceof api.MissingFileError) useTabsStore.getState().setExternalStatus(tab.id, "unavailable");
        if (!documentWritten) await rollbackPendingImages(preparedImages);
        showError(e);
        return null;
      }
    },
    [getActive, markSaved, setTitle, showError, showSuccess, locale],
  );

  const saveAs = useCallback(async () => {
    const tab = getActive();
    if (!tab) return;
    const p = await api.saveFileDialog(tab.path ?? undefined);
    if (!p) return;
    if (useTabsStore.getState().tabs.some((other) => other.id !== tab.id && other.path && sameDocumentPath(other.path, p))) {
      showError(new Error(t(locale, "tabs.pathOpen")));
      return;
    }
    let managedImages: Awaited<ReturnType<typeof prepareManagedImagesForSaveAs>> | null = null;
    let preparedImages: Awaited<ReturnType<typeof preparePendingImages>> = [];
    let documentWritten = false;
    try {
      managedImages = await prepareManagedImagesForSaveAs(tab.path, p, tab.content);
      preparedImages = await preparePendingImages(p, managedImages.content, tab.id);
      const fileIdentity = await api.writeTextFile(p, managedImages.content, UTF8_TEXT_ENCODING);
      documentWritten = true;
      commitPendingImages(preparedImages);
      editorRefs.current.get(tab.id)?.refreshPreview();
      const currentTab = useTabsStore.getState().tabs.find((candidate) => candidate.id === tab.id);
      if (currentTab) {
        const currentContent = rewriteManagedImageReferences(currentTab.content, managedImages.replacements);
        if (currentContent !== currentTab.content) updateContent(tab.id, currentContent);
      }
      markSaved(tab.id, p, managedImages.content, UTF8_TEXT_ENCODING, fileIdentity);
      addRecentFile(p);
      setRecentFiles(getRecentFiles());
      if (useTabsStore.getState().activeId === tab.id) {
        setTitle(p);
        setLastFile(p);
      }
      showSuccess(t(locale, "toast.saved"));
    } catch (e) {
      if (!documentWritten) {
        await rollbackPendingImages(preparedImages);
        await managedImages?.rollback();
      }
      showError(e);
    }
  }, [getActive, markSaved, setTitle, showError, showSuccess, locale, updateContent]);

  const exportHtml = useCallback(async () => {
    const tab = getActive();
    if (!tab) return;
    const path = await api.saveHtmlDialog();
    if (!path) return;
    try {
      const { markdownToHtml } = await import("./render/export");
      const pendingImages = await pendingImageDataUrls();
      const html = await markdownToHtml(tab.content, resolveTheme(), locale, tab.path, true, markdownTheme, pendingImages);
      await api.writeFile(path, html);
      showSuccess(t(locale, "toast.exported"));
    } catch (e) {
      showError(e);
    }
  }, [getActive, showError, showSuccess, locale, markdownTheme]);

  const exportPdf = useCallback(async () => {
    const tab = getActive();
    if (!tab) return;
    const sourceName = tab.path ? basename(tab.path) : "document.md";
    const defaultPath = sourceName.replace(/\.(?:md|markdown|txt)$/i, "") + ".pdf";
    const path = await api.savePdfDialog(defaultPath);
    if (!path) return;
    try {
      const { markdownToHtml } = await import("./render/export");
      const pendingImages = await pendingImageDataUrls();
      const html = await markdownToHtml(tab.content, resolveTheme(), locale, tab.path, true, markdownTheme, pendingImages);
      await api.exportPdf(path, html);
      showSuccess(t(locale, "toast.exported"));
    } catch (e) {
      showError(e);
    }
  }, [getActive, locale, markdownTheme, showError, showSuccess]);

  const handleNewFile = useCallback(async () => {
    fileLoadRequestRef.current++;
    clearLastFile();
    newTab(createNewDocumentContent());
    setTitle(null);
    show(t(locale, "toast.newDocument"));
  }, [newTab, createNewDocumentContent, setTitle, show, locale]);

  const askSaveChanges = useCallback((tab: TabDoc) => new Promise<"save" | "discard" | "cancel">((resolve) => {
    saveChoiceRef.current = resolve;
    setSaveChoiceName(tab.path ? basename(tab.path) : t(locale, "title.untitled"));
  }), [locale]);

  const resolveSaveChoice = (choice: "save" | "discard" | "cancel") => {
    saveChoiceRef.current?.(choice);
    saveChoiceRef.current = null;
    setSaveChoiceName(null);
  };

  const resolveSessionDraft = async (tab: SessionTab): Promise<SessionTab | "discard" | null> => {
    if (closingRef.current) return null;
    const choice = await new Promise<"save" | "discard" | "cancel">((resolve) => {
      sessionDraftChoice.current = resolve;
      setSessionDraftPrompt(tab);
    });
    if (choice === "discard") return "discard";
    if (choice === "cancel") return null;
    try {
      const path = await api.saveFileDialog(tab.path ? basename(tab.path) : undefined);
      if (!path) return null;
      if (useTabsStore.getState().tabs.some((item) => item.path && sameDocumentPath(item.path, path))) {
        throw new Error(t(getLocale(), "tabs.pathOpen"));
      }
      return await saveSessionDraft(tab, path);
    } catch (error) {
      showError(error);
      return null;
    }
  };

  const resolveSessionDraftChoice = (choice: "save" | "discard" | "cancel") => {
    sessionDraftChoice.current?.(choice);
    sessionDraftChoice.current = null;
    setSessionDraftPrompt(null);
  };

  const prepareForUpdate = useCallback(async () => {
    await sessionReadyRef.current;
    await flushSettingsStore();
    const restoreDrafts = getRestoreLastFile();
    for (const tab of useTabsStore.getState().tabs) {
      if (tab.dirty && (tab.path || tab.sampleDocument || !restoreDrafts) && !(await saveTab(tab.id))) return false;
    }
    if (restoreDrafts) {
      if (!sessionBackupRef.current) throw new Error(t(getLocale(), "error.sessionBackupUnavailable"));
      await sessionBackupRef.current.flush();
    }
    return !useTabsStore.getState().tabs.some((tab) => tab.dirty && (tab.path || tab.sampleDocument || !restoreDrafts));
  }, [saveTab]);

  const handleCloseFile = useCallback(async (id?: string | string[]) => {
    if (tabCloseRunningRef.current || closingRef.current) return;
    tabCloseRunningRef.current = true;
    try {
      const ids = Array.isArray(id) ? id : [id ?? useTabsStore.getState().activeId];
      for (const targetId of ids) {
        let tab = useTabsStore.getState().tabs.find((item) => item.id === targetId);
        if (!tab) continue;
        if (tab.dirty) {
          const choice = await askSaveChanges(tab);
          if (choice === "cancel") return;
          if (choice === "save") {
            if (!(await saveTab(tab.id))) return;
            const current = useTabsStore.getState().tabs.find((item) => item.id === tab!.id);
            if (!current || current.dirty) return;
            tab = current;
          }
        }
        const closedSnapshot = {
          index: useTabsStore.getState().tabs.findIndex((item) => item.id === targetId),
          viewState: readEditorViewState(tab.id) ?? tab.viewState,
          fileIdentity: tab.fileIdentity,
          path: tab.path,
          content: tab.content,
          diskContent: tab.diskContent,
          dirty: tab.dirty,
          mode: tab.mode,
          encoding: tab.encoding,
          externalDocument: tab.externalDocument,
          documentEditable: tab.documentEditable,
          sampleDocument: tab.sampleDocument,
          pendingImages: snapshotPendingImages(tab.id),
        };
        fileLoadRequestRef.current++;
        clearPendingImages(tab.id);
        if (tab.path || tab.content.trim()) {
          closedDocs.current.push(closedSnapshot);
          if (closedDocs.current.length > 20) closedDocs.current.shift();
          setCanReopenClosed(true);
        }
        closeTab(tab.id);
      }
    } finally {
      tabCloseRunningRef.current = false;
    }
  }, [closeTab, saveTab, askSaveChanges]);

  const handleReopenClosed = useCallback(async () => {
    const snap = closedDocs.current.pop();
    if (!snap) {
      show(t(locale, "toast.nothingToReopen"));
      return;
    }
    fileLoadRequestRef.current++;
    const existing = snap.path && useTabsStore.getState().tabs.find((tab) => tab.path && sameDocumentPath(tab.path, snap.path!));
    const restoredId = restoreTab(snap);
    if (!existing) {
      const position = useTabsStore.getState().tabs[snap.index];
      if (position) moveTabBefore(restoredId, position.id);
      restorePendingImages(snap.pendingImages, restoredId);
      setDocumentOptions(restoredId, { externalDocument: snap.externalDocument, documentEditable: snap.documentEditable, sampleDocument: snap.sampleDocument });
    }
    setCanReopenClosed(closedDocs.current.length > 0);
    setTitle(snap.path);
    if (snap.path && !snap.externalDocument) setLastFile(snap.path);
    show(t(locale, "toast.reopened"));
  }, [restoreTab, moveTabBefore, setDocumentOptions, setTitle, show, locale]);

  const handleRenamePath = useCallback(
    async (path: string, newName: string, _isDir: boolean) => {
      const base = basename(path);
      if (!newName || newName === base) return false;
      if (!isValidEntryName(newName)) {
        showError(new Error(t(locale, "error.invalidFileName")));
        return false;
      }
      const parent = dirOf(path);
      const newPath = joinPath(parent, newName);
      try {
        await api.renamePath(path, newName);
        remapRecentFiles(path, newPath);
        remapLastFile(path, newPath);
        // 只换路径：重命名不该把「未保存」状态抹掉
        for (const tab of useTabsStore.getState().tabs) {
          if (tab.path && isPathUnder(tab.path, path)) setPath(tab.id, remapPath(tab.path, path, newPath));
        }
        setDirTick((t) => t + 1);
        setRecentFiles(getRecentFiles());
        return true;
      } catch (e) {
        showError(e);
        return false;
      }
    },
    [setPath, showError, locale],
  );

  const handleMovePath = useCallback((oldPath: string, newPath: string) => {
    remapRecentFiles(oldPath, newPath);
    remapLastFile(oldPath, newPath);
    for (const tab of useTabsStore.getState().tabs) {
      if (tab.path && isPathUnder(tab.path, oldPath)) setPath(tab.id, remapPath(tab.path, oldPath, newPath));
    }
    setRecentFiles(getRecentFiles());
  }, [setPath]);

  const handleDeletePath = useCallback(
    async (path: string, isDir: boolean) => {
      const name = basename(path);
      if (confirmDelete) {
        const msg = isDir
          ? t(locale, "confirm.deleteFolder", { name })
          : t(locale, "confirm.deleteFile", { name });
        const ok = await askConfirm(msg);
        if (!ok) return false;
      }
      const affected = useTabsStore.getState().tabs.filter((tab) => tab.path === path || (isDir && tab.path && isPathUnder(tab.path, path)));
      if (affected.some((tab) => tab.dirty) && confirmDiscard) {
        const ok = await askConfirm(t(locale, "confirm.discard"));
        if (!ok) return false;
      }
      if (affected.length) fileLoadRequestRef.current++;
      try {
        if (!isDir && /\.(md|markdown|txt)$/i.test(path)) await removeDocumentWithManagedImages(path);
        else await api.removePath(path);
        removeRecentFilesUnder(path);
        clearLastFileUnder(path);
        for (const tab of affected) {
          clearPendingImages(tab.id);
          closeTab(tab.id);
        }
        setDirTick((t) => t + 1);
        setRecentFiles(getRecentFiles());
        return true;
      } catch (e) {
        showError(e);
        return false;
      }
    },
    [confirmDelete, confirmDiscard, locale, showError, askConfirm, closeTab],
  );

  const handleCreateFileInFolder = useCallback(
    async (parentDir: string, name: string) => {
      if (!isValidEntryName(name)) {
        showError(new Error(t(locale, "error.invalidFileName")));
        return;
      }
      const path = joinPath(parentDir, name);
      try {
        await api.createFile(parentDir, name, createNewDocumentContent());
        setDirTick((t) => t + 1);
        await loadFile(path);
      } catch (e) {
        showError(e);
      }
    },
    [loadFile, showError, createNewDocumentContent, locale],
  );

  const handleCreateFolderInDir = useCallback(
    async (parentDir: string, name: string) => {
      if (!isValidEntryName(name)) {
        showError(new Error(t(locale, "error.invalidFileName")));
        return;
      }
      try {
        await api.createDir(parentDir, name);
        setDirTick((t) => t + 1);
      } catch (e) {
        showError(e);
      }
    },
    [showError, locale],
  );

  const handleModeChange = useCallback(
    (mode: "preview" | "source") => {
      if (activeTabId) setMode(activeTabId, mode);
    },
    [activeTabId, setMode],
  );

  const toggleEditorMode = useCallback(() => {
    if (!documentEditable) {
      show(t(locale, "toast.previewMode"));
      return;
    }
    const tab = getActive();
    if (!tab || !activeTabId) return;
    setMode(activeTabId, tab.mode === "preview" ? "source" : "preview");
  }, [documentEditable, show, locale, getActive, activeTabId, setMode]);

  const handleSidebarTab = useCallback((tab: SidebarTab) => {
    if (focusMode) toggleFocusMode();
    setSidebarVisible(true);
    setSidebarTab(tab);
    persistSidebarTab(tab);
  }, [focusMode, toggleFocusMode]);

  const openWorkspaceSearchResult = useCallback((path: string, line: number) => {
    void openFileAtLine(path, line).then((opened) => {
      if (!opened) return;
      if (focusMode) toggleFocusMode();
      setSidebarVisible(true);
      setSidebarTab("files");
      persistSidebarTab("files");
      setFileRevealRequest({ path, id: ++fileRevealIdRef.current });
    });
  }, [focusMode, openFileAtLine, toggleFocusMode]);

  const handleRemoveRecent = useCallback((path: string) => {
    removeRecentFile(path);
    setRecentFiles(getRecentFiles());
  }, []);

  const openDocumentSearch = useCallback((replace: boolean) => {
    const query = editorRef.current?.getSelectedText().trim() ?? "";
    setDocumentSearch({ open: true, replace, query });
  }, []);

  const runEditorAction = useCallback((action: EditorAction) => {
    if (action === "find" || action === "findReplace") {
      openDocumentSearch(action === "findReplace");
      return;
    }
    if (!documentEditable && !["copy", "selectAll", "copyHtml"].includes(action)) {
      show(t(locale, "toast.previewReadOnly"));
      return;
    }
    editorRef.current?.runAction(action);
  }, [openDocumentSearch, documentEditable, show, locale]);

  useEffect(() => {
    setTableInsertRequestHandler(() => setTablePickerOpen(true));
    return () => setTableInsertRequestHandler(null);
  }, []);

  const handleTableSizeSelect = useCallback((rows: number, cols: number) => {
    editorRef.current?.insertTable(rows, cols);
    setTablePickerOpen(false);
  }, []);

  const handleExternalChange = useCallback(async (reviewId?: string) => {
    if (!externalSyncRef.current.active) return;
    const epoch = externalSyncRef.current.epoch;
    await Promise.all(useTabsStore.getState().tabs.map(async (tab) => {
      if (!tab.path) return;
      let path = tab.path;
      const check = (externalChecksRef.current.get(tab.id) ?? 0) + 1;
      externalChecksRef.current.set(tab.id, check);
      const currentTab = () => externalSyncRef.current.active && externalSyncRef.current.epoch === epoch
        && externalChecksRef.current.get(tab.id) === check
        ? useTabsStore.getState().tabs.find((item) => item.id === tab.id && item.path === path) : undefined;
      try {
        let disk: api.TextFileContent;
        try {
          disk = await api.readTextFile(path);
        } catch (error) {
          if (!(error instanceof api.MissingFileError) || !tab.fileIdentity) throw error;
          const renamedPath = await api.findRenamedFile(path, tab.fileIdentity);
          if (!renamedPath || !currentTab()) throw error;
          disk = await api.readTextFile(renamedPath);
          if (disk.fileIdentity !== tab.fileIdentity || !currentTab()
            || !followRenamedTab(tab.id, path, renamedPath)) throw error;
          path = renamedPath;
        }
        const current = currentTab();
        if (!current || api.isSelfWritePending(path, disk.content)) return;
        const store = useTabsStore.getState();
        if (disk.content === current.content) {
          store.markSaved(tab.id, path, disk.content, disk.encoding, disk.fileIdentity);
        } else if (disk.content === current.diskContent) {
          store.setExternalStatus(tab.id, undefined);
        } else if (current.dirty) {
          store.setExternalStatus(tab.id, "conflict");
          if (store.activeId === tab.id) {
            setReloadPrompt((previous) => current.externalStatus !== "conflict" || reviewId === tab.id || previous?.id === tab.id
              ? { id: tab.id, path, disk } : previous);
          }
        } else {
          loadFromDisk(tab.id, path, disk.content, disk.encoding, disk.fileIdentity);
          if (store.activeId === tab.id) show(t(locale, "toast.externalReload"));
        }
      } catch {
        const current = currentTab();
        if (!current) return;
        useTabsStore.getState().setExternalStatus(tab.id, "unavailable");
        if (useTabsStore.getState().activeId === tab.id && current.externalStatus !== "unavailable") {
          showError(new Error(t(locale, "error.externalFileMissing")));
        }
      }
    }));
  }, [loadFromDisk, show, showError, locale, followRenamedTab]);

  const reloadFromDisk = useCallback(async () => {
    const tab = getActive();
    if (!tab?.path || reloadPrompt?.id !== tab.id || reloadPrompt.path !== tab.path) return;
    try {
      const disk = await api.readTextFile(tab.path);
      const current = getActive();
      if (current?.id !== tab.id || current.path !== tab.path || currentPrompt.current?.id !== tab.id) return;
      if (disk.content !== reloadPrompt.disk.content || current.content !== tab.content) {
        setReloadPrompt({ id: tab.id, path: tab.path, disk });
        show(t(locale, "reload.changedAgain"));
        return;
      }
      loadFromDisk(tab.id, tab.path, disk.content, disk.encoding, disk.fileIdentity);
      setReloadPrompt(null);
      show(t(locale, "toast.reloaded"));
    } catch (error) {
      showError(error);
    }
  }, [getActive, reloadPrompt, loadFromDisk, show, showError, locale]);

  const handleOpenSample = useCallback(async () => {
    const request = ++fileLoadRequestRef.current;
    try {
      const res = await fetch("/sample.md");
      if (!res.ok) throw new Error(`Could not load sample document (${res.status})`);
      const text = await res.text();
      if (request !== fileLoadRequestRef.current) return;
      const tabId = newTab(text);
      setDocumentOptions(tabId, { documentEditable: false, sampleDocument: true });
      markSaved(tabId, undefined, text);
      setMode(tabId, "preview");
      setTitle(null);
    } catch (e) {
      if (request === fileLoadRequestRef.current) showError(e);
    }
  }, [newTab, setDocumentOptions, markSaved, setMode, setTitle, showError]);

  const handleDroppedMarkdown = useCallback(
    async (content: string, path?: string) => {
      if (path) {
        await loadFile(path, { external: true });
        return;
      }
      fileLoadRequestRef.current++;
      clearLastFile();
      newTab();
      const tab = getActive();
      if (tab) updateContent(tab.id, content);
      setTitle(null);
    },
    [loadFile, newTab, getActive, updateContent, setTitle],
  );

  const handleToggleFocus = useCallback(() => {
    const next = !focusMode;
    toggleFocusMode();
    if (next) show(t(locale, "toast.focusHint"));
  }, [focusMode, toggleFocusMode, show, locale]);

  const handleToggleTypewriter = useCallback(() => {
    const next = !typewriterMode;
    toggleTypewriterMode();
    if (next) show(t(locale, "toast.typewriterHint"));
  }, [typewriterMode, toggleTypewriterMode, show, locale]);

  const reportUpdateCheck = useCallback(async (message: string, kind: "info" | "success" | "error" = "info") => {
    if (api.isMac) {
      await nativeMessage(message, {
        title: t(locale, "menu.checkUpdates"),
        kind: kind === "error" ? "error" : "info",
        okLabel: t(locale, "dialog.ok"),
      }).catch(showError);
    } else {
      show(message, kind);
    }
  }, [locale, show, showError]);

  const checkForUpdates = useCallback(async (announce: boolean) => {
    if (updateRunningRef.current || updateCheckRunningRef.current) {
      if (announce) await reportUpdateCheck(t(locale, "update.inProgress"));
      return;
    }
    if (availableUpdateRef.current) {
      const version = availableUpdateRef.current.version;
      setUpdateProgress({ phase: "available", version, percent: 0, downloaded: 0, total: 0 });
      if (announce) await reportUpdateCheck(t(locale, "update.ready", { v: version }));
      return;
    }

    updateCheckRunningRef.current = true;
    try {
      if (!(await api.supportsInAppUpdate())) {
        setUpdateProgress(null);
        if (announce) await reportUpdateCheck(t(locale, "update.unsupportedPackage"));
        return;
      }
      if (announce) {
        setUpdateProgress({ phase: "checking", percent: 0, downloaded: 0, total: 0 });
      }
      const update = await check({ timeout: 30_000 });
      if (!update) {
        setUpdateProgress(null);
        if (announce) await reportUpdateCheck(t(locale, "update.latest"), "success");
        return;
      }
      availableUpdateRef.current = update;
      setUpdateProgress({
        phase: "available",
        version: update.version,
        percent: 0,
        downloaded: 0,
        total: 0,
      });
      if (announce) await reportUpdateCheck(t(locale, "update.ready", { v: update.version }));
    } catch (error) {
      setUpdateProgress(null);
      if (announce) await reportUpdateCheck(formatError(error), "error");
      else console.warn("Automatic update check failed", error);
    } finally {
      updateCheckRunningRef.current = false;
    }
  }, [locale, reportUpdateCheck]);

  const handleCheckUpdates = useCallback(async () => {
    await checkForUpdates(true);
  }, [checkForUpdates]);

  const handleInstallUpdate = useCallback(async () => {
    if (updateRunningRef.current) {
      show(t(locale, "update.inProgress"));
      return;
    }
    const update = availableUpdateRef.current;
    if (!update) {
      await checkForUpdates(true);
      return;
    }

    updateRunningRef.current = true;
    let installed = false;
    try {
      if (!(await prepareForUpdate())) return;

      let downloaded = 0;
      let total = 0;
      let percent = 0;
      setUpdateProgress({
        phase: "downloading",
        version: update.version,
        percent,
        downloaded,
        total,
      });
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") {
          downloaded = 0;
          total = event.data.contentLength ?? 0;
          percent = 0;
          setUpdateProgress({
            phase: "downloading",
            version: update.version,
            percent,
            downloaded,
            total,
          });
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          percent = nextUpdatePercent(downloaded, total, percent);
          setUpdateProgress({
            phase: "downloading",
            version: update.version,
            percent,
            downloaded,
            total,
          });
        } else if (event.event === "Finished") {
          setUpdateProgress({
            phase: "installing",
            version: update.version,
            percent: 100,
            downloaded,
            total,
          });
        }
      });
      installed = true;
      availableUpdateRef.current = null;
      setUpdateProgress({
        phase: "installing",
        version: update.version,
        percent: 100,
        downloaded,
        total,
      });
      showSuccess(t(locale, "update.installed"));
      if (!(await prepareForUpdate())) {
        setUpdateProgress(null);
        return;
      }
      await relaunch();
    } catch (error) {
      setUpdateProgress(installed
        ? null
        : {
            phase: "available",
            version: update.version,
            percent: 0,
            downloaded: 0,
            total: 0,
          });
      showError(error);
    } finally {
      updateRunningRef.current = false;
    }
  }, [checkForUpdates, locale, prepareForUpdate, show, showError, showSuccess]);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      if (automaticUpdateCheckStartedRef.current) return;
      automaticUpdateCheckStartedRef.current = true;
      void checkForUpdates(false);
    }, 8_000);
    const interval = window.setInterval(() => {
      void checkForUpdates(false);
    }, 6 * 60 * 60 * 1000);
    return () => {
      window.clearTimeout(timeout);
      window.clearInterval(interval);
    };
  }, [checkForUpdates]);

  // 初始化 effect 里用到的回调放进 ref：直接进依赖数组的话，saveTab 依赖 tabs，
  // 每敲一个字符整个 effect 就会重挂一次（重复注册监听、关掉文件监听、重载文件）
  const bootRef = useRef({
    loadFile,
    openFile,
    saveTab,
    saveAs,
    exportHtml,
    exportPdf,
    handleExternalChange,
    handleToggleFocus,
    handleToggleTypewriter,
    handleCheckUpdates,
    handleNewFile,
    handleCloseFile,
    handleReopenClosed,
    openFolder,
    runEditorAction,
    toggleEditorMode,
    handleSidebarTab,
  });
  bootRef.current = {
    loadFile,
    openFile,
    saveTab,
    saveAs,
    exportHtml,
    exportPdf,
    handleExternalChange,
    handleToggleFocus,
    handleToggleTypewriter,
    handleCheckUpdates,
    handleNewFile,
    handleCloseFile,
    handleReopenClosed,
    openFolder,
    runEditorAction,
    toggleEditorMode,
    handleSidebarTab,
  };

  useEffect(() => {
    return scheduleIdleTask(() => {
      void setupMacNativeMenu(locale, shortcutMap).catch(showError);
    });
  }, [locale, shortcutMap, showError]);

  useEffect(() => {
    if (!settingsOpen) return;
    let disposed = false;
    setLaunchAtLogin(null);
    void isAutostartEnabled()
      .then((enabled) => {
        if (!disposed) setLaunchAtLogin(enabled);
      })
      .catch((error) => {
        if (!disposed) showError(error);
      });
    return () => { disposed = true; };
  }, [settingsOpen, showError]);

  const handleLaunchAtLogin = useCallback(async (enabled: boolean) => {
    if (systemSettingsBusy) return;
    setSystemSettingsBusy(true);
    try {
      if (enabled) await enableAutostart();
      else await disableAutostart();
      const actual = await isAutostartEnabled();
      setLaunchAtLogin(actual);
      showSuccess(t(locale, actual ? "toast.launchAtLoginOn" : "toast.launchAtLoginOff"));
    } catch (error) {
      showError(error);
    } finally {
      setSystemSettingsBusy(false);
    }
  }, [locale, showError, showSuccess, systemSettingsBusy]);

  const handleConfigureMarkdownDefault = useCallback(async () => {
    if (systemSettingsBusy) return;
    setSystemSettingsBusy(true);
    try {
      const result = await api.configureMarkdownDefaultApp();
      showSuccess(t(locale, result === "opened-settings"
        ? "toast.defaultMarkdownSettingsOpened"
        : "toast.defaultMarkdownConfigured"));
    } catch (error) {
      showError(error);
    } finally {
      setSystemSettingsBusy(false);
    }
  }, [locale, showError, showSuccess, systemSettingsBusy]);

  useEffect(() => {
    initPlatform();
    applyTheme();
    applyMarkdownTheme();
    applyEditorLayoutPrefs();
    let disposed = false;
    let cancelWorkspaceValidation: (() => void) | undefined;
    let ready = false;
    const pendingOpens: string[] = [];
    let finishSessionReady!: () => void;
    sessionReadyRef.current = new Promise<void>((resolve) => { finishSessionReady = resolve; });
    const un: Array<() => void> = [];
    const track = (p: Promise<() => void>) => {
      void p.then((f) => {
        // 清理可能早于 listen 解析完成，这里补一次
        if (disposed) f();
        else un.push(f);
      });
    };

    const handleOpenFile = (p: string) => {
      if (!disposed) {
        if (!ready) { pendingOpens.push(p); return; }
        void bootRef.current.loadFile(p, { external: true });
      }
    };
    let externalChangeTimer: ReturnType<typeof setTimeout> | undefined;
    track(api.onFileChanged(() => {
      clearTimeout(externalChangeTimer);
      externalChangeTimer = setTimeout(() => {
        if (!disposed) void bootRef.current.handleExternalChange();
      }, 120);
    }));
    track(api.onMenu((action) => {
      if (disposed) return;
      const b = bootRef.current;
      switch (action) {
        case "settings": setSettingsOpen(true); break;
        case "open": void b.openFile(); break;
        case "save": void b.saveTab(); break;
        case "save-as": void b.saveAs(); break;
        case "export-html": void b.exportHtml(); break;
        case "export-pdf": void b.exportPdf(); break;
        case "toggle-sidebar": setSidebarVisible((v) => !v); break;
        case "focus-mode": b.handleToggleFocus(); break;
        case "typewriter-mode": b.handleToggleTypewriter(); break;
      }
    }));
    const onNativeMenu = (event: Event) => {
      const action = (event as CustomEvent<string>).detail;
      const b = bootRef.current;
      const focused = document.activeElement;
      if (action === "editor:pastePlain" && focused?.matches('textarea, input[type="search"], input[type="text"], input:not([type])')) {
        void readClipboardText().then((text) => {
          if (document.activeElement === focused) document.execCommand("insertText", false, text);
        }).catch(() => {});
        return;
      }
      if (action.startsWith("editor:")) {
        b.runEditorAction(action.slice("editor:".length) as EditorAction);
        return;
      }
      if (action.startsWith("theme:")) {
        const nextTheme = action.slice("theme:".length);
        if (isMarkdownTheme(nextTheme)) {
          setMarkdownThemeState(nextTheme);
          setMarkdownTheme(nextTheme);
        }
        return;
      }
      switch (action) {
        case "new": void b.handleNewFile(); break;
        case "open": void b.openFile(); break;
        case "open-folder": void b.openFolder(); break;
        case "quick-open": setQuickOpenOpen(true); break;
        case "close-file": void b.handleCloseFile(); break;
        case "reopen-closed": void b.handleReopenClosed(); break;
        case "save": void b.saveTab(); break;
        case "save-as": void b.saveAs(); break;
        case "export-html": void b.exportHtml(); break;
        case "export-pdf": void b.exportPdf(); break;
        case "settings": openSettings("general"); break;
        case "settings-appearance": openSettings("appearance"); break;
        case "about": setAboutOpen(true); break;
        case "shortcuts": setShortcutsOpen(true); break;
        case "check-updates": void b.handleCheckUpdates(); break;
        case "search-files": setGlobalSearchOpen(true); break;
        case "find": openDocumentSearch(false); break;
        case "find-replace": openDocumentSearch(true); break;
        case "toggle-sidebar": setSidebarVisible((value) => !value); break;
        case "toggle-mode": b.toggleEditorMode(); break;
        case "focus-mode": b.handleToggleFocus(); break;
        case "typewriter-mode": b.handleToggleTypewriter(); break;
        case "fullscreen": void getCurrentWindow().isFullscreen().then((value) => getCurrentWindow().setFullscreen(!value)); break;
        case "sidebar-files": b.handleSidebarTab("files"); break;
        case "sidebar-outline": b.handleSidebarTab("outline"); break;
        case "sidebar-recent": b.handleSidebarTab("recent"); break;
      }
    };
    window.addEventListener(NATIVE_MENU_EVENT, onNativeMenu);
    void api.onOpenFile(handleOpenFile).then((f) => {
      if (disposed) {
        f();
        return;
      }
      un.push(f);
      return api.getStartupFile().then(async (p) => {
        if (disposed) return;
        const startupOpens = [...(p ? [p] : []), ...pendingOpens.splice(0)];
        ready = true;
        await Promise.all(startupOpens.map((path) => bootRef.current.loadFile(path, { external: true })));
        if (disposed) return;
        const restoreRequest = fileLoadRequestRef.current;
        let restored = false;
        try {
          if (getRestoreLastFile()) {
            const snapshot = await loadSession();
            if (disposed) return;
            if (snapshot) {
              const recovered = await restoreSession(snapshot, startupOpens[startupOpens.length - 1] ?? null, () => disposed, resolveSessionDraft,
                () => restoreRequest === fileLoadRequestRef.current);
              if (disposed) return;
              deferredSessionTabs.current = recovered.deferredTabs;
              restored = true;
              for (const path of recovered.recoveredPaths) show(t(getLocale(), "toast.sessionDraftSaved", { path }));
              for (const path of recovered.unavailablePaths) show(t(getLocale(), "toast.sessionFileUnavailable", { path }));
            }
          }
        } catch (error) {
          if (!disposed) showError(error);
        }
        if (disposed) return;
        sessionBackupRef.current = startSessionBackup(getRestoreLastFile, () => deferredSessionTabs.current);
        ready = true;
        finishSessionReady();
        if (getRestoreLastFolder()) {
          const savedFolders = getWorkspaceFolders();
          cancelWorkspaceValidation = scheduleIdleTask(() => {
            void Promise.all(
              savedFolders.map(async (folder) => {
                try {
                  await api.listDir(folder);
                  return folder;
                } catch {
                  return null;
                }
              }),
            ).then((folders) => {
              if (disposed) return;
              const invalid = new Set(savedFolders.filter((_, index) => folders[index] === null));
              setFolderPaths(() => {
                const saved = getWorkspaceFolders();
                const next = saved.filter((folder) => !invalid.has(folder));
                if (next.length !== saved.length) setWorkspaceFolders(next);
                return next;
              });
            });
          });
        }
        if (!startupOpens.length && !restored && restoreRequest === fileLoadRequestRef.current
          && !useTabsStore.getState().getActive()?.path && getRestoreLastFile()) {
          const last = getLastFile();
          if (last) await bootRef.current.loadFile(last, { restore: true });
        }
      });
    }).catch((error) => {
      if (!disposed) showError(error);
    }).finally(() => {
      finishSessionReady();
      if (!disposed) {
        ready = true;
        setStartupPending(false);
      }
    });

    return () => {
      disposed = true;
      sessionDraftChoice.current?.("cancel");
      clearTimeout(externalChangeTimer);
      sessionDraftChoice.current = null;
      finishSessionReady();
      sessionBackupRef.current?.stop();
      sessionBackupRef.current = null;
      cancelWorkspaceValidation?.();
      un.forEach((f) => f());
      window.removeEventListener(NATIVE_MENU_EVENT, onNativeMenu);
      api.unwatchFile();
    };
    // 只在挂载时执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (theme !== "system") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const refresh = () => applyTheme();
    media.addEventListener("change", refresh);
    return () => media.removeEventListener("change", refresh);
  }, [theme]);

  useEffect(() => {
    setConfirmHandler((msg) => askConfirm(msg));
    return () => setConfirmHandler(null);
  }, [askConfirm]);

  useEffect(() => {
    setEditorBridge({
      confirm: (msg) => askConfirm(msg),
      prompt: (req) =>
        new Promise((resolve) => {
          promptResolveRef.current = resolve;
          setPromptDialog(req);
        }),
      pickLink: (defaultText) =>
        new Promise((resolve) => {
          linkResolveRef.current = resolve;
          setLinkDialogText(defaultText);
        }),
      pickImage: (defaultAlt, defaultPath = "") =>
        new Promise((resolve) => {
          imageResolveRef.current = resolve;
          setImageDialog({ alt: defaultAlt, path: defaultPath });
        }),
      requestSave: () => saveTab(),
      requestSearch: openDocumentSearch,
      openDocumentLink: async (path, anchor, line) => {
        const source = useTabsStore.getState().getActive();
        if (!source?.path) return;
        const origin = { id: source.id, path: source.path, line };
        const opening = loadFile(path, { linkAnchor: anchor });
        const request = fileLoadRequestRef.current;
        if (await opening && request === fileLoadRequestRef.current) {
          setLinkHistory((history) => [...history.slice(-49), origin]);
        }
      },
      showError,
      showMessage: (msg) => show(msg),
    });
    return () => setEditorBridge(null);
  }, [askConfirm, saveTab, openDocumentSearch, loadFile, showError, show]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let hoverRequest = 0;
    const win = getCurrentWindow();
    const scaleFactor = win.scaleFactor();
    const directoryAt = async (position: { x: number; y: number }) => {
      const factor = await scaleFactor;
      const element = document.elementFromPoint(position.x / factor, position.y / factor);
      return element?.closest<HTMLElement>("[data-tree-drop-dir]")?.dataset.treeDropDir ?? null;
    };
    const updateDropTarget = async (position: { x: number; y: number }) => {
      const request = ++hoverRequest;
      const target = await directoryAt(position);
      if (!disposed && request === hoverRequest) setTreeDropTarget(target);
    };

    void win.onDragDropEvent(({ payload }) => {
      if (disposed) return;
      if (payload.type === "enter" || payload.type === "over") {
        void updateDropTarget(payload.position);
      } else if (payload.type === "leave") {
        hoverRequest++;
        setTreeDropTarget(null);
      } else if (payload.type === "drop") {
        hoverRequest++;
        setTreeDropTarget(null);
        void directoryAt(payload.position).then(async (targetDir) => {
          const entries = await Promise.all(payload.paths.map(async (path) => {
            try {
              return { path, isDirectory: await api.isDirectory(path) };
            } catch (error) {
              if (!disposed) showError(error);
              return null;
            }
          }));
          if (disposed) return;
          addWorkspaceFolders(entries.flatMap((entry) => entry?.isDirectory ? [entry.path] : []));
          const path = entries.find((entry) => entry && !entry.isDirectory && /\.(md|markdown|txt)$/i.test(entry.path))?.path;
          if (!path) return;
          if (targetDir) {
            try {
              const copiedPath = await handleTransferPath(path, targetDir, "copy");
              if (copiedPath) finishImportedFile(copiedPath, basename(copiedPath) !== basename(path));
            } catch (error) {
              showError(error);
            }
            return;
          }
          await loadFile(path, { external: true });
        }).catch((error) => { if (!disposed) showError(error); });
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [loadFile, finishImportedFile, handleTransferPath, showError, addWorkspaceFolders]);

  const closeRequestRef = useRef<() => Promise<void>>(async () => undefined);
  closeRequestRef.current = async () => {
    const win = getCurrentWindow();
    if (closingRef.current || tabCloseRunningRef.current) return;
    closingRef.current = true;
    try {
      await flushSettingsStore();
      resolveSessionDraftChoice("cancel");
      await sessionReadyRef.current;
      const discarded = new Map<string, string>();
      for (const tab of useTabsStore.getState().tabs) {
        if (!tab.dirty) continue;
        if (tab.path) {
          if (!(await saveTab(tab.id))) { activateTab(tab.id); return; }
          continue;
        }
        activateTab(tab.id);
        const choice = await askSaveChanges(tab);
        if (choice === "cancel") return;
        if (choice === "discard") discarded.set(tab.id, tab.content);
        else if (!(await saveTab(tab.id))) return;
      }
      if (useTabsStore.getState().tabs.some((tab) => tab.dirty && discarded.get(tab.id) !== tab.content)) return;
      for (const id of discarded.keys()) useTabsStore.getState().closeTab(id);
      if (getRestoreLastFile() && !sessionBackupRef.current) throw new Error(t(locale, "error.sessionBackupUnavailable"));
      await sessionBackupRef.current?.flush();
      await win.destroy();
    } catch (error) {
      showError(error);
    } finally {
      closingRef.current = false;
    }
  };

  useEffect(() => {
    const win = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void win.onCloseRequested((event) => {
      event.preventDefault();
      void closeRequestRef.current();
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const modalOpen =
      settingsOpen ||
      reloadPrompt ||
      tablePickerOpen ||
      confirmMessage ||
      saveChoiceName !== null ||
      sessionDraftPrompt !== null ||
      linkDialogText !== null ||
      imageDialog !== null ||
      promptDialog ||
      importConflict ||
      shortcutsOpen ||
      aboutOpen ||
      globalSearchOpen ||
      quickOpenOpen ||
      documentSearch.open;

    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest("[data-shortcut-recorder]")) return;
      const action = APP_SHORTCUT_ACTIONS.find((candidate) => matchesShortcut(e, shortcutMap[candidate]));
      if (!action) return;
      if (action === "globalSearch") {
        e.preventDefault();
        e.stopPropagation();
        if (modalOpen && !globalSearchOpen) return;
        setGlobalSearchOpen(true);
        return;
      }
      if (action === "findReplace") {
        e.preventDefault();
        e.stopPropagation();
        if (modalOpen && !documentSearch.open) return;
        if (documentSearch.open) {
          setDocumentSearch((current) => ({ ...current, replace: true }));
        } else {
          openDocumentSearch(true);
        }
        return;
      }
      if (action === "find") {
        e.preventDefault();
        e.stopPropagation();
        if (modalOpen && !documentSearch.open) return;
        if (!documentSearch.open) openDocumentSearch(false);
        return;
      }
      if (modalOpen || (action === "linkBack" && !linkHistory.length)) return;
      e.preventDefault();
      switch (action) {
        case "linkBack": void goBackToLink(); break;
        case "quickOpen": setQuickOpenOpen(true); break;
        case "toggleSidebar": setSidebarVisible((value) => !value); break;
        case "toggleMode": toggleEditorMode(); break;
        case "reopenClosed": void handleReopenClosed(); break;
        case "saveAs": void saveAs(); break;
        case "save": void saveTab(); break;
        case "open": void openFile(); break;
        case "new": void handleNewFile(); break;
        case "closeFile": void handleCloseFile(); break;
        case "focusMode": handleToggleFocus(); break;
        case "typewriterMode": handleToggleTypewriter(); break;
        case "fullscreen": void getCurrentWindow().isFullscreen().then((fs) => getCurrentWindow().setFullscreen(!fs)); break;
        case "zoomIn": {
          const next = Math.min(150, getEditorZoom() + 10);
          persistEditorZoom(next);
          setEditorZoomState(next);
          applyEditorLayoutPrefs();
          break;
        }
        case "zoomOut": {
          const next = Math.max(80, getEditorZoom() - 10);
          persistEditorZoom(next);
          setEditorZoomState(next);
          applyEditorLayoutPrefs();
          break;
        }
        case "settings": setSettingsOpen(true); break;
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [
    goBackToLink, linkHistory.length,
    saveTab,
    saveAs,
    openFile,
    handleNewFile,
    handleCloseFile,
    handleReopenClosed,
    handleToggleFocus,
    handleToggleTypewriter,
    toggleEditorMode,
    settingsOpen,
    reloadPrompt,
    tablePickerOpen,
    confirmMessage,
    saveChoiceName,
    sessionDraftPrompt,
    linkDialogText,
    imageDialog,
    promptDialog,
    importConflict,
    shortcutsOpen,
    aboutOpen,
    globalSearchOpen,
    quickOpenOpen,
    documentSearch.open,
    openDocumentSearch,
    shortcutMap,
  ]);

  useEffect(() => {
    const paths = [...folderPaths];
    dirWatchChainRef.current = dirWatchChainRef.current
      .catch(() => undefined)
      .then(() => (paths.length ? api.watchDirs(paths) : api.unwatchDir()))
      .catch(showError);
  }, [folderPaths, showError]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    api.onDirChanged(() => {
      if (!disposed) setDirTick((t) => t + 1);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    return () => {
      disposed = true;
      unlisten?.();
      dirWatchChainRef.current = dirWatchChainRef.current
        .catch(() => undefined)
        .then(() => api.unwatchDir())
        .catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    persistFontSize(fontSize);
    persistLineHeight(lineHeight);
    persistEditorWidthPreset(editorWidthPreset);
    persistFocusMaxWidth(focusMaxWidth);
    persistTypewriterPadding(typewriterPadding);
    applyEditorLayoutPrefs();
  }, [fontSize, lineHeight, editorWidthPreset, focusMaxWidth, typewriterPadding]);

  useEffect(() => {
    persistRestoreLastFolder(restoreLastFolder);
  }, [restoreLastFolder]);

  useEffect(() => {
    persistRestoreLastFile(restoreLastFile);
  }, [restoreLastFile]);

  useEffect(() => {
    persistFontFamily(fontFamily);
    applyEditorLayoutPrefs();
  }, [fontFamily]);

  useEffect(() => {
    persistMonoFontFamily(monoFontFamily);
    applyEditorLayoutPrefs();
  }, [monoFontFamily]);

  useEffect(() => {
    persistEditorZoom(editorZoom);
    applyEditorLayoutPrefs();
  }, [editorZoom]);

  useEffect(() => {
    persistConfirmDiscard(confirmDiscard);
  }, [confirmDiscard]);

  useEffect(() => {
    persistConfirmDelete(confirmDelete);
  }, [confirmDelete]);

  useEffect(() => {
    persistRecentFilesLimit(recentFilesLimit);
    trimRecentFiles(recentFilesLimit);
    setRecentFiles(getRecentFiles());
  }, [recentFilesLimit]);

  useEffect(() => {
    persistSidebarWidth(sidebarWidth);
  }, [sidebarWidth]);

  useEffect(() => {
    persistLineNumbers(lineNumbers);
  }, [lineNumbers]);

  useEffect(() => {
    persistWordWrap(wordWrap);
  }, [wordWrap]);

  useEffect(() => {
    persistTabSize(tabSize);
  }, [tabSize]);

  useEffect(() => {
    persistSpellCheck(spellCheck);
  }, [spellCheck]);

  useEffect(() => {
    persistShowStatusBar(showStatusBar);
  }, [showStatusBar]);

  useEffect(() => {
    persistExternalOpenReadOnly(externalOpenReadOnly);
  }, [externalOpenReadOnly]);

  useEffect(() => {
    invalidateWorkspaceFileCache();
  }, [dirTick, folderPaths, recentFiles]);

  useEffect(() => {
    setTitle(active?.path ?? null);
    if (active?.path) {
      if (!active.externalDocument && !active.sampleDocument) setLastFile(active.path);
    } else {
      clearLastFile();
    }
    if (active?.externalStatus === "unavailable") showError(new Error(t(locale, "error.externalFileMissing")));
    void handleExternalChange(active?.id);
  }, [active?.id, active?.path, setTitle, showError, handleExternalChange]);

  const watchedPathsKey = JSON.stringify(tabs.flatMap((tab) => tab.path ? [tab.path] : []).sort());
  useEffect(() => {
    const paths = JSON.parse(watchedPathsKey) as string[];
    fileWatchChainRef.current = fileWatchChainRef.current.catch(() => undefined)
      .then(() => paths.length ? api.watchFiles(paths) : api.unwatchFile())
      .then(() => handleExternalChange()).catch(showError);
  }, [watchedPathsKey, handleExternalChange, showError]);

  useEffect(() => {
    const checkFiles = () => { if (!document.hidden) void handleExternalChange(); };
    window.addEventListener("focus", checkFiles);
    document.addEventListener("visibilitychange", checkFiles);
    return () => {
      window.removeEventListener("focus", checkFiles);
      document.removeEventListener("visibilitychange", checkFiles);
    };
  }, [handleExternalChange]);

  const stats = useMemo(() => {
    const text = active?.content ?? "";
    const words = countWords(text);
    return {
      words,
      chars: text.length,
      lines: text.split("\n").length,
      readMin: estimateReadMinutes(words, locale),
    };
  }, [active?.content, locale]);

  const outline = useMemo(
    () => extractMarkdownOutline(active?.content ?? ""),
    [active?.content],
  );

  useEffect(() => {
    if (!externalDocument || !active?.id || !active.path) return;
    // 外部文件冷启动时，等文档内容进入活动标签后再显示大纲。
    // 这避免侧边栏先于 Zustand 文档状态提交而短暂保留空大纲，且不阻塞首屏。
    showOutlineForExternalOpen();
  }, [externalDocument, active?.id, showOutlineForExternalOpen]);

  const setDocumentAccessMode = useCallback((editable: boolean) => {
    if (documentEditable === editable) return;
    if (editable) editorRef.current?.resetContent(active?.content ?? "");
    if (!editable && activeTabId) setMode(activeTabId, "preview");
    setDocumentEditable(editable);
    show(t(locale, editable ? "toast.editMode" : "toast.previewMode"));
  }, [documentEditable, active?.content, activeTabId, setMode, show, locale]);

  const emptyEditor = !welcomeDismissed && !active?.path && !active?.content.trim();
  const showWelcome = emptyEditor && !startupPending;
  const showDocumentAccessControl = Boolean(active && !emptyEditor);
  const wasWelcomeRef = useRef(showWelcome);

  useEffect(() => {
    if (showWelcome) {
      wasWelcomeRef.current = true;
      return;
    }
    if (wasWelcomeRef.current) {
      wasWelcomeRef.current = false;
      requestAnimationFrame(() => {
        const host = document.querySelector(".editor-host .cm-content");
        if (host instanceof HTMLElement) host.focus();
      });
    }
  }, [showWelcome]);

  useEffect(() => {
    if (showWelcome || !active) return;
    const line = scrollAfterLoadRef.current;
    if (!line) return;
    scrollAfterLoadRef.current = null;
    requestAnimationFrame(() => {
      editorRef.current?.scrollToLine(line);
    });
  }, [showWelcome, active?.path, active?.id]);

  const activeOutlineLine = useMemo(() => {
    if (!outline.length) return null;
    const cursorVisible = cursorLine >= viewportRange.from && cursorLine <= viewportRange.to;
    const refLine = cursorVisible ? cursorLine : viewportRange.from;
    let best = outline[0].line;
    for (const h of outline) {
      if (h.line <= refLine) best = h.line;
      else break;
    }
    return best;
  }, [outline, cursorLine, viewportRange]);

  const handleCopyPath = useCallback(async (path = getActive()?.path) => {
    if (!path) return;
    try {
      await writeClipboardText(path);
      show(t(locale, "toast.pathCopied"));
    } catch (e) {
      showError(e);
    }
  }, [getActive, show, showError, locale]);

  const scrollToHeading = useCallback((line: number) => {
    editorRef.current?.scrollToLine(line);
  }, []);

  const previewSearchMatch = useCallback((match: { from: number; to: number } | null) => {
    editorRef.current?.previewSearchMatch(match);
  }, []);

  const appClass = [
    "app",
    focusMode ? "focus-mode" : "",
    typewriterMode ? "typewriter-mode" : "",
  ].filter(Boolean).join(" ");

  return (
    <div className={appClass}>
      <Titlebar
        locale={locale}
        fileName={fileName}
        dirty={active?.dirty ?? false}
        focusMode={focusMode}
        typewriterMode={typewriterMode}
        sidebarVisible={sidebarVisible}
        sidebarTab={sidebarTab}
        editorMode={active?.mode ?? "preview"}
        documentEditable={documentEditable}
        markdownTheme={markdownTheme}
        updateState={updateProgress}
        onOpen={openFile}
        onOpenFolder={openFolder}
        onNewFile={handleNewFile}
        onCloseFile={() => void handleCloseFile()}
        onSave={() => saveTab()}
        onSaveAs={saveAs}
        onExportHtml={exportHtml}
        onExportPdf={exportPdf}
        onEditorAction={runEditorAction}
        onToggleSidebar={() => setSidebarVisible((v) => !v)}
        onSidebarTab={handleSidebarTab}
        onSetEditorMode={handleModeChange}
        onToggleEditorMode={toggleEditorMode}
        onToggleFocus={handleToggleFocus}
        onToggleTypewriter={handleToggleTypewriter}
        onOpenSettings={() => openSettings("general")}
        onOpenAppearanceSettings={() => openSettings("appearance")}
        onSelectMarkdownTheme={handleMarkdownTheme}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onCheckUpdates={() => void handleCheckUpdates()}
        onInstallUpdate={() => void handleInstallUpdate()}
        onOpenAbout={() => setAboutOpen(true)}
        onGlobalSearch={() => setGlobalSearchOpen(true)}
        onQuickOpen={() => setQuickOpenOpen(true)}
        onOpenRecent={(p) => void loadFile(p)}
        onReopenClosed={() => void handleReopenClosed()}
        canReopenClosed={canReopenClosed}
        recentFiles={recentFiles}
      />
      <div className="app-body">
        {sidebarVisible && !focusMode && (
          <SidebarPanel
            locale={locale}
            width={sidebarWidth}
            onWidthChange={setSidebarWidth}
            onHide={() => setSidebarVisible(false)}
          >
            <Sidebar
              locale={locale}
              tab={sidebarTab}
              onTab={handleSidebarTab}
              folderPaths={folderPaths}
              dirTick={dirTick}
              onOpenPath={(p) => loadFile(p)}
              onRefreshTree={() => setDirTick((t) => t + 1)}
              onCreateFileInDir={folderPaths.length ? handleCreateFileInFolder : undefined}
              onCreateFolderInDir={folderPaths.length ? handleCreateFolderInDir : undefined}
              onRenamePath={folderPaths.length ? handleRenamePath : undefined}
              onTransferPath={folderPaths.length ? handleTransferPath : undefined}
              onMovePath={folderPaths.length ? handleMovePath : undefined}
              onDeletePath={handleDeletePath}
              onRemoveFolder={handleRemoveWorkspaceFolder}
              outline={outline}
              activeOutlineLine={activeOutlineLine}
              onOutlineClick={scrollToHeading}
              currentPath={active?.path ?? null}
              recentFiles={recentFiles}
              onRemoveRecent={handleRemoveRecent}
              onOpenFolder={() => void openFolder()}
              onError={showError}
              revealRequest={fileRevealRequest}
              renameRequest={fileRenameRequest}
              onRenameRequestHandled={handleRenameRequestHandled}
              dropTargetDir={treeDropTarget}
            />
          </SidebarPanel>
        )}
        <main className={`main${showDocumentAccessControl ? " has-document-access-control" : ""}`}>
          {!focusMode && <DocumentTabs tabs={tabs} activeId={activeTabId} locale={locale}
            onMove={moveTabBefore} onBack={linkHistory.length ? goBackToLink : undefined}
            onCopyPath={(path) => void handleCopyPath(path)}
            onSelect={(id) => {
              fileLoadRequestRef.current++;
              activateTab(id);
              const tab = useTabsStore.getState().tabs.find((item) => item.id === id);
              if (tab?.externalStatus === "conflict") void handleExternalChange(tab.id);
              else if (tab?.externalStatus) showError(new Error(t(locale, "error.externalFileMissing")));
            }} onClose={(id) => void handleCloseFile(id)} onCloseMany={(ids) => void handleCloseFile(ids)} onNew={() => void handleNewFile()} />}
          {showDocumentAccessControl && (
            <button
              type="button"
              className="document-access-control"
              onClick={() => setDocumentAccessMode(!documentEditable)}
              title={t(locale, documentEditable ? "documentAccess.preview" : "documentAccess.edit")}
              aria-label={t(locale, documentEditable ? "documentAccess.preview" : "documentAccess.edit")}
            >
              {documentEditable
                ? <Eye size={17} strokeWidth={1.8} aria-hidden="true" />
                : <Pencil size={16} strokeWidth={1.8} aria-hidden="true" />}
            </button>
          )}
          {showWelcome && (
            <WelcomePanel
              locale={locale}
              recentFiles={recentFiles}
              onNew={() => void handleNewFile()}
              onOpen={() => void openFile()}
              onOpenFolder={() => void openFolder()}
              onOpenSample={() => void handleOpenSample()}
              onOpenRecent={(p) => void loadFile(p)}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          )}
          <div className="document-editors" style={showWelcome ? { display: "none" } : undefined}>
          {tabs.filter((tab) => tab.welcomeDismissed || tab.path || tab.content).map((tab) => (
            <div key={`${tab.id}:${tab.revision}`} role="tabpanel" id={`panel-${tab.id}`} aria-labelledby={`tab-${tab.id}`}
              aria-hidden={tab.id !== activeTabId} className={`document-editor-panel${tab.id !== activeTabId ? " is-inactive" : ""}`}>
            <Suspense fallback={<div className="editor-loading" aria-hidden="true" />}>
              <Editor
                ref={(value) => {
                  if (value) editorRefs.current.set(tab.id, value);
                  else editorRefs.current.delete(tab.id);
                  const pending = linkedHeadingRef.current;
                  if (value && pending?.tabId === tab.id) {
                    linkedHeadingRef.current = null;
                    scrollToLinkedHeading(tab.id, pending.line);
                  }
                  if (useTabsStore.getState().activeId === tab.id) editorRef.current = value;
                }}
                documentId={tab.id}
                initialViewState={tab.viewState}
                active={tab.id === activeTabId}
                locale={locale}
                value={tab.content}
                mode={tab.mode}
                filePath={tab.path}
                typewriter={typewriterMode}
                lineNumbers={lineNumbers}
                wordWrap={wordWrap}
                tabSize={tabSize}
                spellCheck={spellCheck}
                readOnly={!tab.documentEditable}
                aiEnabled={aiConfig.enabled}
                onAiRequest={(selection) => setAiDialog({ tabId: tab.id, selection })}
                onChange={(content) => { if (tab.documentEditable) updateContent(tab.id, content); }}
                onModeChange={(mode) => setMode(tab.id, mode)}
                onCursorLine={(line) => { if (useTabsStore.getState().activeId === tab.id) setCursorLine(line); }}
                onViewportRange={(from, to) => { if (useTabsStore.getState().activeId === tab.id) setViewportRange({ from, to }); }}
                onOpenMarkdown={(content, path) => void handleDroppedMarkdown(content, path)}
              />
            </Suspense>
            </div>
          ))}
          </div>
        </main>
      </div>
      {showStatusBar && (
        <StatusBar
          locale={locale}
          mode={active?.mode ?? "preview"}
          stats={stats}
          path={active?.path ?? null}
          dirty={active?.dirty ?? false}
          cursorLine={cursorLine}
          focusMode={focusMode}
          typewriterMode={typewriterMode}
          onCopyPath={() => void handleCopyPath()}
        />
      )}
      <Toast message={toastMessage} kind={toastKind} />
      <Suspense fallback={null}>
        {sessionDraftPrompt && <ConfirmDialog locale={locale}
          message={t(locale, "session.unavailableDraft", { path: sessionDraftPrompt.path ?? "" })}
          confirmLabel={t(locale, "menu.saveAs")}
          alternativeLabel={t(locale, "tabs.discard")}
          onConfirm={() => resolveSessionDraftChoice("save")}
          onAlternative={() => resolveSessionDraftChoice("discard")}
          onCancel={() => resolveSessionDraftChoice("cancel")} />}
        {saveChoiceName !== null && <ConfirmDialog locale={locale}
          message={t(locale, "tabs.saveChanges", { name: saveChoiceName })}
          confirmLabel={t(locale, "menu.save")}
          alternativeLabel={t(locale, "tabs.discard")}
          onConfirm={() => resolveSaveChoice("save")}
          onAlternative={() => resolveSaveChoice("discard")}
          onCancel={() => resolveSaveChoice("cancel")} />}
        {settingsOpen && (
          <Settings
            initialCategory={settingsCategory}
            onClose={() => setSettingsOpen(false)}
            values={{
              locale,
              theme,
              markdownTheme,
              restoreLastFolder,
              restoreLastFile,
              confirmDiscard,
              confirmDelete,
              recentFilesLimit,
              sidebarVisible: sidebarStartupVisible,
              defaultSidebarTab,
              defaultEditorMode,
              fontSize,
              lineHeight,
              fontFamily,
              monoFontFamily,
              editorZoom,
              editorWidthPreset,
              focusMaxWidth,
              lineNumbers,
              wordWrap,
              tabSize,
              spellCheck,
              typewriterPadding,
              showStatusBar,
              externalOpenReadOnly,
              autoAddDocumentFolder,
              newDocumentMetadata,
              metadataTitle,
              metadataAuthor,
              launchAtLogin,
              systemSettingsBusy,
              shortcutMap,
              aiConfig,
            }}
            handlers={{
              onLocale: (next) => {
                setLocaleState(next);
                setLocale(next);
              },
              onTheme: (next) => {
                setTheme(next);
                setThemePref(next);
              },
              onMarkdownTheme: handleMarkdownTheme,
              onRestoreLastFolder: setRestoreLastFolder,
              onAutoAddDocumentFolder: (on) => {
                persistAutoAddDocumentFolder(on);
                setAutoAddDocumentFolder(on);
              },
              onRestoreLastFile: setRestoreLastFile,
              onConfirmDiscard: setConfirmDiscard,
              onConfirmDelete: setConfirmDelete,
              onRecentFilesLimit: setRecentFilesLimit,
              onClearRecent: () => {
                clearRecentFiles();
                setRecentFiles([]);
              },
              onSidebarVisible: (visible) => {
                setSidebarStartupVisible(visible);
                setSidebarVisiblePref(visible);
                setSidebarVisible(visible);
              },
              onDefaultSidebarTab: (tab) => {
                setDefaultSidebarTabState(tab);
                setDefaultSidebarTab(tab);
                setSidebarTab(tab);
                persistSidebarTab(tab);
              },
              onDefaultEditorMode: (mode) => {
                setDefaultEditorModeState(mode);
                setDefaultEditorMode(mode);
              },
              onFontSize: setFontSize,
              onLineHeight: setLineHeight,
              onFontFamily: setFontFamilyState,
              onMonoFontFamily: setMonoFontFamilyState,
              onEditorZoom: setEditorZoomState,
              onEditorWidthPreset: setEditorWidthPreset,
              onFocusMaxWidth: setFocusMaxWidth,
              onLineNumbers: setLineNumbers,
              onWordWrap: setWordWrap,
              onTabSize: setTabSize,
              onSpellCheck: setSpellCheck,
              onTypewriterPadding: setTypewriterPadding,
              onShowStatusBar: setShowStatusBar,
              onExternalOpenReadOnly: setExternalOpenReadOnly,
              onNewDocumentMetadata: (on) => {
                setNewDocumentMetadata(on);
                persistNewDocumentMetadata(on);
                show(t(locale, on ? "toast.newDocumentMetadataOn" : "toast.newDocumentMetadataOff"));
              },
              onMetadataTitle: (value) => {
                setMetadataTitle(value);
                persistMetadataTitle(value);
              },
              onMetadataAuthor: (value) => {
                setMetadataAuthor(value);
                persistMetadataAuthor(value);
              },
              onLaunchAtLogin: (enabled) => void handleLaunchAtLogin(enabled),
              onConfigureMarkdownDefault: () => void handleConfigureMarkdownDefault(),
              onShortcutMap: (next) => {
                setShortcutMap(next);
                persistShortcutMap(next);
              },
              onResetShortcuts: () => {
                const next = getDefaultShortcutMap();
                setShortcutMap(next);
                persistShortcutMap(next);
                showSuccess(t(locale, "toast.shortcutsReset"));
              },
              onAiConfig: (next) => {
                setAiConfigState(next);
                saveAiConfig(next);
              },
            }}
          />
        )}
        {aiDialog && (
          <AiDialog
            locale={locale}
            config={aiConfig}
            selection={aiDialog.selection}
            readOnly={!tabs.find((tab) => tab.id === aiDialog.tabId)?.documentEditable}
            onApply={(result, insertBelow) => (
              editorRefs.current.get(aiDialog.tabId)?.applyAiResult(aiDialog.selection, result, insertBelow) ?? false
            )}
            onClose={() => setAiDialog(null)}
          />
        )}
        {reloadPrompt && active?.id === reloadPrompt.id && active.path === reloadPrompt.path && active.externalStatus === "conflict" && (
          <ReloadDialog
            path={reloadPrompt.path} local={active.content} disk={reloadPrompt.disk.content}
            locale={locale}
            onReload={reloadFromDisk}
            onDismiss={() => setReloadPrompt(null)}
          />
        )}
        {tablePickerOpen && (
          <TableSizePicker
            open
            locale={locale}
            onSelect={handleTableSizeSelect}
            onCancel={() => setTablePickerOpen(false)}
          />
        )}
        {confirmMessage && (
          <ConfirmDialog
            locale={locale}
            message={confirmMessage}
            onConfirm={() => resolveConfirm(true)}
            onCancel={() => resolveConfirm(false)}
          />
        )}
        {importConflict && (
          <FileConflictDialog
            locale={locale}
            fileName={basename(importConflict.path)}
            onOverwrite={() => void resolveImportConflict("overwrite")}
            onRename={() => void resolveImportConflict("rename")}
            onCancel={() => void resolveImportConflict("cancel")}
          />
        )}
        {linkDialogText !== null && (
          <LinkInsertDialog
            locale={locale}
            defaultText={linkDialogText}
            onConfirm={(text, url) => {
              linkResolveRef.current?.({ text, url });
              linkResolveRef.current = null;
              setLinkDialogText(null);
            }}
            onCancel={() => {
              linkResolveRef.current?.(null);
              linkResolveRef.current = null;
              setLinkDialogText(null);
            }}
          />
        )}
        {imageDialog !== null && (
          <ImageInsertDialog
            locale={locale}
            defaultAlt={imageDialog.alt}
            defaultPath={imageDialog.path}
            onBrowse={async () => {
              const picked = await api.openImageDialog();
              if (!picked) return null;
              const tab = getActive();
              if (tab?.path) return relativePath(dirOf(tab.path), picked);
              return picked;
            }}
            onConfirm={(alt, path) => {
              imageResolveRef.current?.({ alt, path });
              imageResolveRef.current = null;
              setImageDialog(null);
            }}
            onCancel={() => {
              imageResolveRef.current?.(null);
              imageResolveRef.current = null;
              setImageDialog(null);
            }}
          />
        )}
        {promptDialog && (
          <PromptDialog
            locale={locale}
            title={promptDialog.title}
            label={promptDialog.label}
            defaultValue={promptDialog.defaultValue}
            placeholder={promptDialog.placeholder}
            onConfirm={(value) => {
              promptResolveRef.current?.(value);
              promptResolveRef.current = null;
              setPromptDialog(null);
            }}
            onCancel={() => {
              promptResolveRef.current?.(null);
              promptResolveRef.current = null;
              setPromptDialog(null);
            }}
          />
        )}
        {shortcutsOpen && (
          <ShortcutsDialog locale={locale} shortcutMap={shortcutMap} onClose={() => setShortcutsOpen(false)} />
        )}
        {aboutOpen && (
          <AboutDialog locale={locale} onClose={() => setAboutOpen(false)} />
        )}
        {documentSearch.open && (
          <DocumentSearchDialog
            locale={locale}
            content={active?.content ?? ""}
            editable={documentEditable}
            initialReplace={documentSearch.replace}
            initialQuery={documentSearch.query}
            onPreviewMatch={previewSearchMatch}
            onReplaceContent={(content, line) => {
              if (active) updateContent(active.id, content);
              requestAnimationFrame(() => scrollToHeading(line));
            }}
            onClose={() => setDocumentSearch({ open: false, replace: false, query: "" })}
          />
        )}
        {globalSearchOpen && (
          <GlobalSearchDialog
            locale={locale}
            folderPaths={folderPaths}
            onOpenResult={openWorkspaceSearchResult}
            onOpenFolder={() => void openFolder()}
            onClose={() => setGlobalSearchOpen(false)}
          />
        )}
        {quickOpenOpen && (
          <QuickOpenDialog
            locale={locale}
            folderPaths={folderPaths}
            recentFiles={recentFiles}
            currentPath={active?.path ?? null}
            onOpen={(p) => void loadFile(p)}
            onClose={() => setQuickOpenOpen(false)}
          />
        )}
      </Suspense>
    </div>
  );
}
