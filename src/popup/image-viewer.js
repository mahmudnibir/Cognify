(() => {
  const DATABASE_NAME = 'cognify-notes';
  const DATABASE_VERSION = 2;
  const elements = {};
  const params = new URLSearchParams(window.location.search);
  const selectedNoteId = params.get('id') || '';
  let showDeviceImage = params.get('device') === '1';
  const searchQuery = (params.get('query') || '').trim().toLocaleLowerCase();
  const folderFilter = params.get('folder') || '';
  const sortOrder = ['updated-asc', 'title-asc', 'title-desc'].includes(params.get('sort'))
    ? params.get('sort')
    : 'updated-desc';

  let databasePromise;
  let notes = [];
  let folders = [];
  let visibleNotes = [];
  let currentIndex = -1;
  let deviceImageObjectUrl = null;
  let deviceImageLoadId = 0;

  function openDatabase() {
    if (databasePromise) return databasePromise;
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('notes')) {
          database.createObjectStore('notes', { keyPath: 'id' });
        }
        if (!database.objectStoreNames.contains('folders')) {
          database.createObjectStore('folders', { keyPath: 'id' });
        }
        if (!database.objectStoreNames.contains('settings')) {
          database.createObjectStore('settings', { keyPath: 'id' });
        }
      };
      request.onsuccess = () => {
        const database = request.result;
        database.onversionchange = () => {
          database.close();
          databasePromise = null;
        };
        resolve(database);
      };
      request.onerror = () => reject(request.error || new Error('Could not open the local notes database.'));
      request.onblocked = () => reject(new Error('The local notes database is blocked by another Cognify window. Close other Cognify tabs or panels and reopen the viewer.'));
    });
    return databasePromise;
  }

  function readAll(storeName) {
    return openDatabase().then((database) => new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readonly');
      const request = transaction.objectStore(storeName).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error(`Could not read ${storeName}.`));
      transaction.onabort = () => reject(transaction.error || new Error(`Could not read ${storeName}.`));
    }));
  }

  function writeNote(note) {
    return openDatabase().then((database) => new Promise((resolve, reject) => {
      const transaction = database.transaction('notes', 'readwrite');
      transaction.objectStore('notes').put(note);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error('Could not save the note.'));
      transaction.onabort = () => reject(transaction.error || new Error('Could not save the note.'));
    }));
  }

  function deleteNote(id) {
    return openDatabase().then((database) => new Promise((resolve, reject) => {
      const transaction = database.transaction('notes', 'readwrite');
      transaction.objectStore('notes').delete(id);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error('Could not delete the note.'));
      transaction.onabort = () => reject(transaction.error || new Error('Could not delete the note.'));
    }));
  }

  function showStatus(message) {
    elements.status.textContent = message;
  }

  function formatCapturedDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    }).format(date);
  }

  function sanitizeImageFolderName(value) {
    let name = String(value || '')
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
      .replace(/[. ]+$/g, '')
      .trim()
      .slice(0, 80);
    if (!name || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) name = `Folder-${name || 'Notes'}`;
    return name;
  }

  function getNoteImageSubdirectory(note) {
    if (!note.folderId) return 'Unfiled';
    const folder = folders.find((entry) => entry.id === note.folderId);
    if (!folder) throw new Error('The saved Notes folder for this image could not be found.');

    let name = sanitizeImageFolderName(folder.name);
    const normalizedName = name.toLocaleLowerCase();
    const hasNameCollision = folders
      .filter((entry) => sanitizeImageFolderName(entry.name).toLocaleLowerCase() === normalizedName).length > 1;
    if (normalizedName === 'unfiled' || hasNameCollision) {
      let hash = 2166136261;
      for (let index = 0; index < folder.id.length; index += 1) {
        hash = Math.imul(hash ^ folder.id.charCodeAt(index), 16777619);
      }
      name = `${name.slice(0, 68)}-${(hash >>> 0).toString(16).padStart(8, '0')}`;
    }
    return name;
  }

  async function readDeviceImageFile(note, settings) {
    const setting = settings.find((entry) => entry.id === 'image-directory');
    const directoryHandle = setting && setting.handle;
    if (!directoryHandle || typeof directoryHandle.getDirectoryHandle !== 'function') {
      throw new Error('No image folder is selected. Choose one in Advanced settings.');
    }
    if (typeof note.imageFileName !== 'string' || !/^[a-zA-Z0-9_-]+\.(?:jpg|png|webp)$/.test(note.imageFileName)) {
      throw new Error('This note has no saved image copy. Choose an image folder in Advanced settings to copy it.');
    }
    const permission = await directoryHandle.queryPermission({ mode: 'read' });
    if (permission !== 'granted') {
      throw new Error('Folder access expired. Reopen Notes and choose the image folder again in Advanced settings.');
    }

    const imageFolderName = typeof note.imageFileFolder === 'string'
      && sanitizeImageFolderName(note.imageFileFolder) === note.imageFileFolder
      ? note.imageFileFolder
      : getNoteImageSubdirectory(note);
    const imageFolder = await directoryHandle.getDirectoryHandle(imageFolderName);
    const imageHandle = await imageFolder.getFileHandle(note.imageFileName);
    return imageHandle.getFile();
  }

  function loadDeviceImage(note) {
    const loadId = ++deviceImageLoadId;
    readAll('settings')
      .then((settings) => readDeviceImageFile(note, settings))
      .then((file) => {
        if (loadId !== deviceImageLoadId) return;
        const nextObjectUrl = URL.createObjectURL(file);
        if (deviceImageObjectUrl) URL.revokeObjectURL(deviceImageObjectUrl);
        deviceImageObjectUrl = nextObjectUrl;
        elements.image.src = nextObjectUrl;
        showStatus(`Showing the image file saved on this device: ${note.imageFileFolder || getNoteImageSubdirectory(note)} / ${note.imageFileName}`);
      })
      .catch((error) => {
        if (loadId !== deviceImageLoadId) return;
        showStatus(`Could not open the saved device image: ${error.message}`);
      });
  }

  function filterNotes() {
    const folderNames = new Map(folders.map((folder) => [folder.id, folder.name]));
    return notes
      .filter((note) => !folderFilter || note.folderId === folderFilter)
      .filter((note) => {
        if (!searchQuery) return true;
        const searchableText = [
          note.title,
          note.note,
          note.sourceTitle,
          note.sourceUrl,
          ...(Array.isArray(note.tags) ? note.tags : []),
          folderNames.get(note.folderId) || ''
        ].join(' ').toLocaleLowerCase();
        return searchableText.includes(searchQuery);
      })
      .sort((left, right) => {
        if (sortOrder === 'title-asc') return (left.title || '').localeCompare(right.title || '');
        if (sortOrder === 'title-desc') return (right.title || '').localeCompare(left.title || '');
        const leftDate = Date.parse(left.updatedAt || left.createdAt);
        const rightDate = Date.parse(right.updatedAt || right.createdAt);
        const leftTime = Number.isFinite(leftDate) ? leftDate : 0;
        const rightTime = Number.isFinite(rightDate) ? rightDate : 0;
        return sortOrder === 'updated-asc' ? leftTime - rightTime : rightTime - leftTime;
      });
  }

  function renderViewer() {
    const note = visibleNotes[currentIndex];
    const hasNote = Boolean(note);
    elements.image.hidden = !hasNote;
    elements.empty.hidden = hasNote;
    elements.previous.disabled = !hasNote || currentIndex <= 0;
    elements.next.disabled = !hasNote || currentIndex >= visibleNotes.length - 1;
    elements.menuToggle.disabled = !hasNote;
    elements.title.textContent = hasNote ? note.title || 'Untitled note' : '';
    elements.position.textContent = hasNote ? `${currentIndex + 1} of ${visibleNotes.length}` : '';
    const description = hasNote ? String(note.note || note.sourceTitle || '').trim() : '';
    elements.description.textContent = description;
    elements.description.hidden = !description;
    const capturedDate = hasNote ? formatCapturedDate(note.createdAt || note.updatedAt) : '';
    elements.capturedDate.textContent = capturedDate ? `Captured ${capturedDate}` : '';
    elements.capturedDate.hidden = !capturedDate;
    elements.image.alt = hasNote ? note.title || 'Screenshot note' : '';
    if (hasNote) {
      elements.image.src = note.imageDataUrl;
      if (showDeviceImage) loadDeviceImage(note);
      elements.emptyTitle.textContent = '';
      elements.emptyMessage.textContent = '';
    }
  }

  function closeMenu() {
    elements.menu.hidden = true;
    elements.menuToggle.setAttribute('aria-expanded', 'false');
  }

  function showCurrentDeviceImage() {
    const note = visibleNotes[currentIndex];
    if (!note) return;
    showDeviceImage = true;
    closeMenu();
    showStatus('Opening the image saved on this device...');
    loadDeviceImage(note);
  }

  function moveViewer(direction) {
    const nextIndex = currentIndex + direction;
    if (nextIndex < 0 || nextIndex >= visibleNotes.length) return;
    currentIndex = nextIndex;
    closeMenu();
    showStatus('');
    renderViewer();
  }

  function updateFolderOptions(currentFolderId) {
    const options = [new Option('Unfiled', ''), ...folders.map((folder) => new Option(folder.name, folder.id))];
    elements.folder.replaceChildren(...options);
    elements.folder.value = folders.some((folder) => folder.id === currentFolderId) ? currentFolderId : '';
  }

  function openEditor(focusText) {
    const note = visibleNotes[currentIndex];
    if (!note) return;

    elements.editTitle.value = note.title || '';
    elements.editText.value = note.note || '';
    elements.editTags.value = Array.isArray(note.tags) ? note.tags.join(', ') : '';
    elements.editorStatus.textContent = '';
    elements.editorStatus.classList.remove('error');
    updateFolderOptions(note.folderId || '');
    closeMenu();
    elements.editorDialog.showModal();
    if (focusText) elements.editText.focus();
    else elements.editTitle.focus();
  }

  function parseTags(value) {
    return [...new Set(value.split(',').map((tag) => tag.trim()).filter(Boolean))]
      .slice(0, 20)
      .map((tag) => tag.slice(0, 40));
  }

  async function saveEditor() {
    const currentNote = visibleNotes[currentIndex];
    if (!currentNote) return;
    const title = elements.editTitle.value.trim();
    if (!title) {
      elements.editorStatus.textContent = 'Add a title before saving.';
      elements.editorStatus.classList.add('error');
      elements.editTitle.focus();
      return;
    }

    const updatedNote = {
      ...currentNote,
      title: title.slice(0, 120),
      note: elements.editText.value.trim().slice(0, 4000),
      folderId: elements.folder.value || '',
      tags: parseTags(elements.editTags.value),
      updatedAt: new Date().toISOString()
    };

    try {
      await writeNote(updatedNote);
      notes = notes.map((note) => note.id === updatedNote.id ? updatedNote : note);
      visibleNotes = visibleNotes.map((note) => note.id === updatedNote.id ? updatedNote : note);
      elements.editorDialog.close();
      renderViewer();
      showStatus('Note saved on this device.');
    } catch (error) {
      elements.editorStatus.textContent = `Could not save note: ${error.message}`;
      elements.editorStatus.classList.add('error');
    }
  }

  async function removeCurrentNote() {
    const note = visibleNotes[currentIndex];
    if (!note || !window.confirm(`Delete "${note.title || 'this note'}"? This cannot be undone.`)) return;
    closeMenu();
    try {
      await deleteNote(note.id);
      notes = notes.filter((item) => item.id !== note.id);
      visibleNotes = visibleNotes.filter((item) => item.id !== note.id);
      if (currentIndex >= visibleNotes.length) currentIndex = visibleNotes.length - 1;
      showStatus('Note deleted.');
      if (!visibleNotes.length) {
        elements.emptyTitle.textContent = 'No images left';
        elements.emptyMessage.textContent = 'There are no more notes in this view.';
      }
      renderViewer();
    } catch (error) {
      showStatus(`Could not delete note: ${error.message}`);
    }
  }

  function closeViewerTab() {
    chrome.tabs.getCurrent((tab) => {
      const error = chrome.runtime.lastError;
      if (error || !tab || typeof tab.id !== 'number') {
        showStatus(`Could not close the viewer tab${error ? `: ${error.message}` : '.'}`);
        return;
      }
      chrome.tabs.remove(tab.id, () => {
        const removeError = chrome.runtime.lastError;
        if (removeError) showStatus(`Could not close the viewer tab: ${removeError.message}`);
      });
    });
  }

  function initialize() {
    const ids = {
      image: 'viewerImage',
      empty: 'viewerEmpty',
      emptyTitle: 'viewerEmptyTitle',
      emptyMessage: 'viewerEmptyMessage',
      title: 'viewerTitle',
      description: 'viewerDescription',
      capturedDate: 'viewerCapturedDate',
      position: 'viewerPosition',
      menuToggle: 'viewerMenuToggle',
      menu: 'viewerMenu',
      showDeviceImage: 'viewerShowDeviceImage',
      editNote: 'viewerEditNote',
      addText: 'viewerAddText',
      deleteNote: 'viewerDeleteNote',
      previous: 'viewerPrevious',
      next: 'viewerNext',
      close: 'viewerClose',
      status: 'viewerStatus',
      editorDialog: 'viewerEditorDialog',
      editorClose: 'viewerEditorClose',
      editTitle: 'viewerEditTitle',
      editText: 'viewerEditText',
      folder: 'viewerEditFolder',
      editTags: 'viewerEditTags',
      editorStatus: 'viewerEditorStatus',
      editorCancel: 'viewerEditorCancel',
      editorSave: 'viewerEditorSave'
    };
    Object.keys(ids).forEach((key) => {
      elements[key] = document.getElementById(ids[key]);
    });

    elements.menuToggle.addEventListener('click', () => {
      elements.menu.hidden = !elements.menu.hidden;
      elements.menuToggle.setAttribute('aria-expanded', String(!elements.menu.hidden));
    });
    elements.showDeviceImage.addEventListener('click', showCurrentDeviceImage);
    elements.editNote.addEventListener('click', () => openEditor(false));
    elements.addText.addEventListener('click', () => openEditor(true));
    elements.deleteNote.addEventListener('click', removeCurrentNote);
    elements.previous.addEventListener('click', () => moveViewer(-1));
    elements.next.addEventListener('click', () => moveViewer(1));
    elements.close.addEventListener('click', closeViewerTab);
    elements.editorClose.addEventListener('click', () => elements.editorDialog.close());
    elements.editorCancel.addEventListener('click', () => elements.editorDialog.close());
    elements.editorSave.addEventListener('click', saveEditor);
    elements.image.addEventListener('error', () => {
      showStatus('Could not display this saved image.');
    });
    document.addEventListener('click', (event) => {
      if (!event.target.closest('.viewer-menu, .viewer-menu-toggle')) closeMenu();
    });
    document.addEventListener('keydown', (event) => {
      if (elements.editorDialog.open) return;
      if (event.key === 'Escape' && !elements.menu.hidden) {
        event.preventDefault();
        closeMenu();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        moveViewer(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        moveViewer(1);
      }
    });

    Promise.all([readAll('notes'), readAll('folders')]).then(([allNotes, allFolders]) => {
      notes = allNotes;
      folders = allFolders;
      visibleNotes = filterNotes();
      currentIndex = visibleNotes.findIndex((note) => note.id === selectedNoteId);
      if (currentIndex < 0 && selectedNoteId) {
        const selectedNote = notes.find((note) => note.id === selectedNoteId);
        if (selectedNote) {
          visibleNotes.unshift(selectedNote);
          currentIndex = 0;
        }
      }
      if (currentIndex < 0 && visibleNotes.length) currentIndex = 0;
      renderViewer();
      if (!visibleNotes.length) {
        elements.emptyTitle.textContent = 'No image to show';
        elements.emptyMessage.textContent = 'The selected screenshot could not be found.';
      }
    }).catch((error) => {
      elements.empty.hidden = false;
      elements.emptyTitle.textContent = 'Could not load notes';
      elements.emptyMessage.textContent = error.message;
      showStatus(`Could not load local notes: ${error.message}`);
    });
  }

  window.addEventListener('pagehide', () => {
    deviceImageLoadId += 1;
    if (deviceImageObjectUrl) URL.revokeObjectURL(deviceImageObjectUrl);
  });

  document.addEventListener('DOMContentLoaded', initialize, { once: true });
})();
