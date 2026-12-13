(() => {
  const DATABASE_NAME = 'cognify-notes';
  const DATABASE_VERSION = 2;
  const IMAGE_DIRECTORY_SETTING_ID = 'image-directory';
  const EXPORT_FORMAT = 'cognify-notes';
  const MAX_IMPORT_BYTES = 50 * 1024 * 1024;
  const MAX_DRAWING_HISTORY = 50;
  const IMAGE_DATA_URL_PATTERN = /^data:image\/(?:png|jpeg|webp);base64,/;
  const DEFAULT_NOTE_SORT = 'updated-desc';

  let databasePromise;
  let notes = [];
  let folders = [];
  let imageDirectoryHandle = null;
  let imageDirectorySyncComplete = false;
  let pendingCapture = null;
  let sortOrder = DEFAULT_NOTE_SORT;
  let editorNoteId = null;
  let editorImage = null;
  let editorSourceImage = null;
  let editorSourceUrl = '';
  let editorSourceTitle = '';
  let editorStrokes = [];
  let currentStroke = null;
  let undoStrokes = [];
  let redoStrokes = [];

  const elements = {};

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
      request.onblocked = () => reject(new Error('The local notes database is blocked by another Cognify window. Close other Cognify tabs or panels and reopen Notes.'));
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

  function writeRecords(storeName, records) {
    return openDatabase().then((database) => new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readwrite');
      const store = transaction.objectStore(storeName);
      records.forEach((record) => store.put(record));
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error(`Could not save ${storeName}.`));
      transaction.onabort = () => reject(transaction.error || new Error(`Could not save ${storeName}.`));
    }));
  }

  function clearNotesDatabase() {
    return openDatabase().then((database) => new Promise((resolve, reject) => {
      const transaction = database.transaction(['notes', 'folders', 'settings'], 'readwrite');
      transaction.objectStore('notes').clear();
      transaction.objectStore('folders').clear();
      transaction.objectStore('settings').delete(IMAGE_DIRECTORY_SETTING_ID);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error('Could not clear local notes.'));
      transaction.onabort = () => reject(transaction.error || new Error('Could not clear local notes.'));
    }));
  }

  window.CognifyNotes = Object.freeze({ clearAll: clearNotesDatabase });

  function setStatus(message, type = '') {
    elements.status.textContent = message;
    elements.status.classList.toggle('error', type === 'error');
  }

  function setImageDirectoryStatus(message, type = '') {
    elements.imageDirectoryStatus.textContent = message;
    elements.imageDirectoryStatus.classList.toggle('error', type === 'error');
    setStatus(message, type);
  }

  function updateImageDirectoryLabel() {
    const folderName = imageDirectoryHandle ? imageDirectoryHandle.name : 'No image folder';
    elements.imageDirectoryName.textContent = folderName;
    elements.imageDirectoryName.title = imageDirectoryHandle
      ? `Image files are saved in "${folderName}". Chrome does not expose the full folder path.`
      : 'Choose an image folder in Advanced settings.';
    elements.activeFolder.parentElement.setAttribute(
      'aria-label',
      `Image folder ${folderName} / ${elements.activeFolder.textContent}`
    );
    elements.imageDirectoryStatus.textContent = imageDirectoryHandle
      ? imageDirectorySyncComplete
        ? `Selected: ${folderName}. Existing and new note images are copied into matching subfolders.`
        : `Selected: ${folderName}. New images are copied there; choose again to finish copying existing notes.`
      : 'No folder selected. Notes remain in Chrome until you choose a folder.';
    elements.imageDirectoryStatus.classList.remove('error');
    elements.chooseImageDirectory.textContent = imageDirectoryHandle ? 'Change folder' : 'Choose folder';
    elements.chooseImageDirectory.title = imageDirectoryHandle
      ? 'Choose a different folder for screenshot images'
      : 'Choose where screenshot image files are saved';
  }

  async function loadImageDirectorySetting() {
    const settings = await readAll('settings');
    const setting = settings.find((entry) => entry.id === IMAGE_DIRECTORY_SETTING_ID);
    const handle = setting && setting.handle;
    imageDirectoryHandle = handle && typeof handle.getFileHandle === 'function' ? handle : null;
    imageDirectorySyncComplete = Boolean(imageDirectoryHandle && setting.initialSyncComplete);
    updateImageDirectoryLabel();
  }

  function requestImageDirectoryPermission(handle) {
    if (!handle || typeof handle.requestPermission !== 'function') return null;
    try {
      return handle.requestPermission({ mode: 'readwrite' }).then(
        (permission) => ({ permission }),
        (error) => ({ error })
      );
    } catch (error) {
      return Promise.resolve({ error });
    }
  }

  async function ensureImageDirectoryPermission(handle, permissionRequest = null, requestIfNeeded = true) {
    const requestResult = permissionRequest ? await permissionRequest : null;
    if (requestResult && requestResult.error) throw requestResult.error;
    let permission = requestResult
      ? requestResult.permission
      : await handle.queryPermission({ mode: 'readwrite' });
    if (permission !== 'granted' && requestIfNeeded && typeof handle.requestPermission === 'function') {
      permission = await handle.requestPermission({ mode: 'readwrite' });
    }
    if (permission !== 'granted') {
      throw new Error('Folder access was not granted. Choose the image folder again to reconnect it.');
    }
  }

  function createImageFileName(note, extension) {
    const title = String(note.title || 'note')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'note';
    return `cognify-${title}-${crypto.randomUUID()}.${extension}`;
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

  function getNoteImageSubdirectory(note, noteFolders) {
    if (!note.folderId) return 'Unfiled';
    const folder = noteFolders.find((entry) => entry.id === note.folderId);
    if (!folder) throw new Error(`The Notes folder for "${note.title}" could not be found.`);

    let name = sanitizeImageFolderName(folder.name);
    const normalizedName = name.toLocaleLowerCase();
    const hasNameCollision = noteFolders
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

  async function writeNoteImageFile(note, directoryHandle, noteFolders = folders) {
    const imageData = /^data:(image\/(?:jpeg|png|webp));base64,([a-zA-Z0-9+/=]+)$/.exec(note.imageDataUrl);
    if (!imageData) throw new Error('The saved note image has invalid data.');
    const binary = atob(imageData[2]);
    const imageBytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      imageBytes[index] = binary.charCodeAt(index);
    }
    const imageBlob = new Blob([imageBytes], { type: imageData[1] });
    const extension = {
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp'
    }[imageBlob.type];
    if (!extension) throw new Error('This note uses an unsupported image format.');

    const currentFileName = typeof note.imageFileName === 'string'
      && new RegExp(`^[a-zA-Z0-9_-]+\\.${extension}$`).test(note.imageFileName)
      ? note.imageFileName
      : '';
    const fileName = currentFileName || createImageFileName(note, extension);
    const imageFolderName = getNoteImageSubdirectory(note, noteFolders);
    const imageFolderHandle = await directoryHandle.getDirectoryHandle(imageFolderName, { create: true });
    const fileHandle = await imageFolderHandle.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(imageBlob);
      await writable.close();
    } catch (error) {
      try {
        await writable.abort();
      } catch (abortError) {
        throw new Error(`${error.message}; also could not cancel the incomplete file write: ${abortError.message}`);
      }
      throw error;
    }

    if (note.imageFileName !== fileName || note.imageFileFolder !== imageFolderName) {
      note.imageFileName = fileName;
      note.imageFileFolder = imageFolderName;
      await writeRecords('notes', [note]);
    }
    const cachedNote = notes.find((entry) => entry.id === note.id);
    if (cachedNote) {
      cachedNote.imageFileName = fileName;
      cachedNote.imageFileFolder = imageFolderName;
    }
  }

  async function copyNoteImagesToDirectory(directoryHandle, notesToCopy, noteFolders = folders) {
    let copied = 0;
    for (const note of notesToCopy) {
      setImageDirectoryStatus(`Saving image ${copied + 1} of ${notesToCopy.length}...`);
      try {
        await writeNoteImageFile(note, directoryHandle, noteFolders);
      } catch (error) {
        throw new Error(`Copied ${copied} of ${notesToCopy.length} images; "${note.title}" failed: ${error.message}`);
      }
      copied += 1;
    }
    return copied;
  }

  async function chooseImageDirectory() {
    if (typeof window.showDirectoryPicker !== 'function') {
      setImageDirectoryStatus('This browser does not support choosing a local image folder.', 'error');
      return;
    }

    closeNotesMenu();
    closeFilterMenu();
    elements.chooseImageDirectory.disabled = true;
    try {
      const directoryHandle = await window.showDirectoryPicker({
        id: 'cognify-notes-images',
        mode: 'readwrite'
      });
      await ensureImageDirectoryPermission(directoryHandle);
      await writeRecords('settings', [{
        id: IMAGE_DIRECTORY_SETTING_ID,
        handle: directoryHandle,
        initialSyncComplete: false
      }]);
      imageDirectoryHandle = directoryHandle;
      imageDirectorySyncComplete = false;
      updateImageDirectoryLabel();

      const [allNotes, allFolders] = await Promise.all([readAll('notes'), readAll('folders')]);
      const copied = await copyNoteImagesToDirectory(directoryHandle, allNotes, allFolders);
      imageDirectorySyncComplete = true;
      await writeRecords('settings', [{
        id: IMAGE_DIRECTORY_SETTING_ID,
        handle: directoryHandle,
        initialSyncComplete: true
      }]);
      updateImageDirectoryLabel();
      const imageLabel = copied === 1 ? 'image' : 'images';
      setImageDirectoryStatus(
        allNotes.length
          ? `Copied ${copied} note ${imageLabel} to "${directoryHandle.name}". Future notes will also be copied there.`
          : `Image folder "${directoryHandle.name}" is ready for future notes.`
      );
    } catch (error) {
      if (error.name === 'AbortError') {
        setImageDirectoryStatus('Image folder selection canceled.');
      } else {
        setImageDirectoryStatus(`Could not save note images to the selected folder: ${error.message}`, 'error');
      }
    } finally {
      elements.chooseImageDirectory.disabled = false;
    }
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

  function updateFolderSelects() {
    const currentFilter = elements.folderFilter.value;
    const filterOptions = [new Option('All folders', ''), ...folders.map((folder) => new Option(folder.name, folder.id))];
    elements.folderFilter.replaceChildren(...filterOptions);
    if (folders.some((folder) => folder.id === currentFilter)) {
      elements.folderFilter.value = currentFilter;
    }

    const currentEditorFolder = elements.editorFolder.value;
    const editorOptions = [new Option('Unfiled', ''), ...folders.map((folder) => new Option(folder.name, folder.id))];
    elements.editorFolder.replaceChildren(...editorOptions);
    if (folders.some((folder) => folder.id === currentEditorFolder)) {
      elements.editorFolder.value = currentEditorFolder;
    }
    updateFolderPickerOptions();
  }

  function updateFolderPickerOptions() {
    const options = [...elements.folderFilter.options].map((folderOption) => {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'cognify-select-option';
      option.setAttribute('role', 'option');
      option.dataset.value = folderOption.value;
      option.setAttribute('aria-selected', String(folderOption.value === elements.folderFilter.value));
      option.textContent = folderOption.textContent;
      option.addEventListener('click', () => {
        elements.folderFilter.value = folderOption.value;
        closeFolderPicker();
        renderNotes();
        elements.folderTrigger.focus();
      });
      return option;
    });
    elements.folderOptions.replaceChildren(...options);
  }

  function updateActiveFolderIndicator() {
    const activeFolderId = elements.editorDialog.open ? elements.editorFolder.value : elements.folderFilter.value;
    const selectedFolder = folders.find((folder) => folder.id === activeFolderId);
    const folderName = selectedFolder ? selectedFolder.name : 'Unfiled';
    const selectedOption = elements.folderFilter.selectedOptions[0];
    elements.folderLabel.textContent = selectedOption ? selectedOption.textContent : 'All folders';
    elements.folderOptions.querySelectorAll('[role="option"]').forEach((option) => {
      option.setAttribute('aria-selected', String(option.dataset.value === elements.folderFilter.value));
    });
    elements.activeFolder.textContent = folderName;
    elements.activeFolder.parentElement.setAttribute(
      'aria-label',
      `Image folder ${elements.imageDirectoryName.textContent} / ${folderName}`
    );
  }

  function closeFolderPicker() {
    elements.folderOptions.hidden = true;
    elements.folderPicker.classList.remove('open');
    elements.folderTrigger.setAttribute('aria-expanded', 'false');
  }

  function createNoteCard(note) {
    const card = document.createElement('article');
    card.className = 'notes-card';

    const openButton = document.createElement('button');
    openButton.className = 'notes-card-open';
    openButton.type = 'button';
    const description = String(note.note || note.sourceTitle || '').trim();
    const capturedDate = formatCapturedDate(note.createdAt || note.updatedAt);
    openButton.setAttribute(
      'aria-label',
      `View image: ${note.title || 'Untitled note'}${description ? `. ${description}` : ''}${capturedDate ? `. Captured ${capturedDate}` : ''}`
    );
    openButton.addEventListener('click', () => openImageViewer(note));

    const image = document.createElement('img');
    image.className = 'notes-card-image';
    image.src = note.imageDataUrl;
    image.alt = '';
    image.loading = 'lazy';
    openButton.append(image);

    const info = document.createElement('span');
    info.className = 'notes-card-info';
    const title = document.createElement('span');
    title.className = 'notes-card-title';
    title.textContent = note.title || 'Untitled note';
    info.append(title);
    if (description) {
      const descriptionElement = document.createElement('span');
      descriptionElement.className = 'notes-card-description';
      descriptionElement.textContent = description;
      info.append(descriptionElement);
    }
    if (capturedDate) {
      const dateElement = document.createElement('span');
      dateElement.className = 'notes-card-date';
      dateElement.textContent = capturedDate;
      info.append(dateElement);
    }
    openButton.append(info);

    card.append(openButton);
    return card;
  }

  function openImageViewer(note) {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.tabs) {
      setStatus('The full-size image viewer is available when Cognify is running as a Chrome extension.', 'error');
      return;
    }

    const params = new URLSearchParams({
      id: note.id,
      query: elements.search.value.trim(),
      folder: elements.folderFilter.value,
      sort: sortOrder
    });
    const url = `${chrome.runtime.getURL('src/popup/image-viewer.html')}?${params}`;
    chrome.tabs.create({ url }, () => {
      const error = chrome.runtime.lastError;
      if (error) setStatus(`Could not open image viewer: ${error.message}`, 'error');
    });
  }

  function renderNotes() {
    const query = elements.search.value.trim().toLocaleLowerCase();
    const folderFilter = elements.folderFilter.value;
    const folderNames = new Map(folders.map((folder) => [folder.id, folder.name]));
    const filteredNotes = notes
      .filter((note) => !folderFilter || note.folderId === folderFilter)
      .filter((note) => {
        if (!query) return true;
        const searchableText = [
          note.title,
          note.note,
          note.sourceTitle,
          note.sourceUrl,
          ...(Array.isArray(note.tags) ? note.tags : []),
          folderNames.get(note.folderId) || ''
        ].join(' ').toLocaleLowerCase();
        return searchableText.includes(query);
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

    updateFilterButtonState();
    updateActiveFolderIndicator();
    elements.count.textContent = `${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`;
    elements.list.replaceChildren(...filteredNotes.map((note) => createNoteCard(note)));
    const noNotesExist = notes.length === 0;
    elements.emptyState.hidden = filteredNotes.length > 0;
    elements.list.hidden = filteredNotes.length === 0;
    if (noNotesExist) {
      elements.emptyTitle.textContent = 'No notes yet';
      elements.emptyDescription.textContent = 'Capture a page region to save an idea, detail, or reference for later.';
      elements.emptyCapture.hidden = false;
    } else if (filteredNotes.length === 0) {
      elements.emptyTitle.textContent = 'No matching notes';
      elements.emptyDescription.textContent = 'Try a different search or folder.';
      elements.emptyCapture.hidden = true;
    }
  }

  async function refreshNotes() {
    [notes, folders] = await Promise.all([readAll('notes'), readAll('folders')]);
    updateFolderSelects();
    renderNotes();
  }

  function loadImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Could not load the captured image.'));
      image.src = dataUrl;
    });
  }

  function drawEditorImage() {
    if (!editorImage) return;
    const canvas = elements.canvas;
    const context = canvas.getContext('2d');
    canvas.width = editorImage.naturalWidth;
    canvas.height = editorImage.naturalHeight;
    context.drawImage(editorImage, 0, 0);

    editorStrokes.forEach((stroke) => drawStroke(context, stroke));
    updateDrawingButtons();
  }

  function updateDrawingButtons() {
    elements.undoDrawing.disabled = undoStrokes.length === 0;
    elements.redoDrawing.disabled = redoStrokes.length === 0;
    elements.clearDrawing.disabled = editorStrokes.length === 0;
  }

  function recordDrawingState() {
    undoStrokes.push(editorStrokes.slice());
    if (undoStrokes.length > MAX_DRAWING_HISTORY) undoStrokes.shift();
    redoStrokes = [];
  }

  function undoDrawing() {
    if (!undoStrokes.length || currentStroke) return;
    redoStrokes.push(editorStrokes.slice());
    editorStrokes = undoStrokes.pop();
    drawEditorImage();
  }

  function redoDrawing() {
    if (!redoStrokes.length || currentStroke) return;
    undoStrokes.push(editorStrokes.slice());
    editorStrokes = redoStrokes.pop();
    drawEditorImage();
  }

  function drawStroke(context, stroke) {
    if (!stroke.points || stroke.points.length === 0) return;
    context.save();
    context.strokeStyle = stroke.color || '#ff3b30';
    context.fillStyle = stroke.color || '#ff3b30';
    context.lineWidth = Math.max(2, (stroke.width || 0.006) * elements.canvas.width);
    context.lineCap = 'round';
    context.lineJoin = 'round';
    if (stroke.points.length === 1) {
      const point = stroke.points[0];
      context.beginPath();
      context.arc(point.x * elements.canvas.width, point.y * elements.canvas.height, context.lineWidth / 2, 0, Math.PI * 2);
      context.fill();
    } else {
      context.beginPath();
      context.moveTo(stroke.points[0].x * elements.canvas.width, stroke.points[0].y * elements.canvas.height);
      stroke.points.slice(1).forEach((point) => {
        context.lineTo(point.x * elements.canvas.width, point.y * elements.canvas.height);
      });
      context.stroke();
    }
    context.restore();
  }

  function drawStrokeSegment(context, stroke, previousPoint, point) {
    context.save();
    context.strokeStyle = stroke.color;
    context.lineWidth = Math.max(2, (stroke.width || 0.006) * elements.canvas.width);
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.beginPath();
    context.moveTo(previousPoint.x * elements.canvas.width, previousPoint.y * elements.canvas.height);
    context.lineTo(point.x * elements.canvas.width, point.y * elements.canvas.height);
    context.stroke();
    context.restore();
  }

  async function openEditor(note = null, capture = null) {
    editorNoteId = note ? note.id : null;
    editorStrokes = note && Array.isArray(note.strokes) ? structuredClone(note.strokes) : [];
    undoStrokes = [];
    redoStrokes = [];
    currentStroke = null;
    elements.penColor.value = '#ff3b30';
    const sourceDataUrl = note
      ? note.sourceImageDataUrl || note.imageDataUrl
      : capture.dataUrl;

    try {
      editorImage = await loadImage(sourceDataUrl);
      editorSourceImage = sourceDataUrl;
      editorSourceUrl = note ? (note.sourceUrl || '') : (capture.url || '');
      editorSourceTitle = note ? (note.sourceTitle || '') : (capture.title || '');
      elements.editorTitle.textContent = note ? 'Edit note' : 'New note';
      elements.source.textContent = note
        ? (note.sourceTitle || note.sourceUrl || '')
        : (capture.title || capture.url || 'Captured page region');
      elements.title.value = note ? note.title : '';
      elements.body.value = note ? note.note : '';
      elements.tags.value = note && Array.isArray(note.tags) ? note.tags.join(', ') : '';
      elements.editorFolder.value = note
        ? (note.folderId || '')
        : (folders.some((folder) => folder.id === elements.folderFilter.value) ? elements.folderFilter.value : '');
      drawEditorImage();
      elements.editorDialog.showModal();
      updateActiveFolderIndicator();
      if (!note) elements.title.focus();
    } catch (error) {
      setStatus(`Could not open note editor: ${error.message}`, 'error');
    }
  }

  function getCanvasPoint(event) {
    const rect = elements.canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height))
    };
  }

  function parseTags(value) {
    return [...new Set(value.split(',').map((tag) => tag.trim()).filter(Boolean))]
      .slice(0, 20)
      .map((tag) => tag.slice(0, 40));
  }

  async function saveEditorNote() {
    const title = elements.title.value.trim();
    if (!title) {
      setStatus('Add a title before saving.', 'error');
      elements.title.focus();
      return;
    }

    try {
      const existing = notes.find((note) => note.id === editorNoteId);
      const now = new Date().toISOString();
      const note = {
        id: editorNoteId || crypto.randomUUID(),
        title: title.slice(0, 120),
        note: elements.body.value.trim().slice(0, 4000),
        tags: parseTags(elements.tags.value),
        folderId: elements.editorFolder.value || '',
        sourceUrl: editorSourceUrl,
        sourceTitle: editorSourceTitle,
        sourceImageDataUrl: editorSourceImage,
        imageDataUrl: elements.canvas.toDataURL('image/jpeg', 0.9),
        imageFileName: existing ? (existing.imageFileName || '') : '',
        strokes: editorStrokes,
        createdAt: existing ? existing.createdAt : now,
        updatedAt: now
      };

      const directoryHandle = imageDirectoryHandle;
      const permissionRequest = requestImageDirectoryPermission(directoryHandle);
      await writeRecords('notes', [note]);
      elements.editorDialog.close();
      await refreshNotes();
      if (!directoryHandle) {
        setStatus('Note saved in Chrome. Choose an image folder to also save image files on your PC.');
        return;
      }
      try {
        await ensureImageDirectoryPermission(directoryHandle, permissionRequest);
        await writeNoteImageFile(note, directoryHandle);
        setStatus(`Note saved in Chrome and image copied to "${directoryHandle.name}".`);
      } catch (error) {
        setStatus(`Note saved in Chrome, but its image could not be copied to "${directoryHandle.name}": ${error.message}`, 'error');
      }
    } catch (error) {
      setStatus(`Could not save note: ${error.message}`, 'error');
    }
  }

  function openFolderDialog() {
    closeNotesMenu();
    closeFilterMenu();
    elements.folderName.value = '';
    elements.folderDialog.showModal();
    elements.folderName.focus();
  }

  async function createFolder() {
    const name = elements.folderName.value.trim().slice(0, 60);
    if (!name) {
      elements.folderName.focus();
      return;
    }
    if (folders.some((folder) => folder.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      setStatus('A folder with that name already exists.', 'error');
      return;
    }
    try {
      await writeRecords('folders', [{
        id: crypto.randomUUID(),
        name,
        createdAt: new Date().toISOString()
      }]);
      elements.folderDialog.close();
      await refreshNotes();
      elements.folderFilter.value = folders.find((folder) => folder.name === name).id;
      renderNotes();
      setStatus(`Folder "${name}" created.`);
    } catch (error) {
      setStatus(`Could not create folder: ${error.message}`, 'error');
    }
  }

  function closeNotesMenu() {
    elements.menu.hidden = true;
    elements.menuButton.setAttribute('aria-expanded', 'false');
  }

  function closeFilterMenu() {
    elements.filterMenu.hidden = true;
    elements.filterButton.setAttribute('aria-expanded', 'false');
  }

  function setSearchPanelOpen(isOpen) {
    elements.searchPanel.hidden = !isOpen;
    elements.searchToggle.setAttribute('aria-expanded', String(isOpen));
    if (isOpen) elements.search.focus();
  }

  function updateFilterButtonState() {
    const hasSearch = Boolean(elements.search.value.trim());
    const activeFilters = Number(sortOrder !== DEFAULT_NOTE_SORT);
    elements.searchToggle.classList.toggle('has-active-filter', hasSearch);
    elements.filterButton.classList.toggle('has-active-filter', activeFilters > 0);
    elements.filterButton.setAttribute('aria-pressed', String(activeFilters > 0));
    elements.filterButton.setAttribute(
      'aria-label',
      activeFilters ? `Filter and sort notes, ${activeFilters} active` : 'Filter and sort notes'
    );
  }

  function downloadExport(payload) {
    const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = `cognify-notes-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }

  async function exportNotes() {
    closeNotesMenu();
    closeFilterMenu();
    try {
      const [allNotes, allFolders] = await Promise.all([readAll('notes'), readAll('folders')]);
      if (allNotes.length === 0 && allFolders.length === 0) {
        setStatus('There are no notes or folders to export.');
        return;
      }
      downloadExport({
        format: EXPORT_FORMAT,
        version: 1,
        exportedAt: new Date().toISOString(),
        folders: allFolders,
        notes: allNotes
      });
      setStatus('Notes exported as a local JSON file.');
    } catch (error) {
      setStatus(`Could not export notes: ${error.message}`, 'error');
    }
  }

  function validateImport(payload) {
    if (!payload || payload.format !== EXPORT_FORMAT || payload.version !== 1) {
      throw new Error('This file is not a supported Cognify Notes export.');
    }
    if (!Array.isArray(payload.folders) || !Array.isArray(payload.notes)) {
      throw new Error('The notes export is missing its folders or notes list.');
    }
    if (payload.folders.length > 500 || payload.notes.length > 5000) {
      throw new Error('The export contains too many notes or folders.');
    }

    const importedFolders = payload.folders.map((folder) => {
      if (!folder || typeof folder.id !== 'string' || typeof folder.name !== 'string' || !folder.id || !folder.name.trim()) {
        throw new Error('The export contains an invalid folder.');
      }
      return {
        id: folder.id.slice(0, 100),
        name: folder.name.trim().slice(0, 60),
        createdAt: typeof folder.createdAt === 'string' ? folder.createdAt : new Date().toISOString()
      };
    });

    const folderIds = new Set(importedFolders.map((folder) => folder.id));
    const importedNotes = payload.notes.map((note) => {
      if (!note || typeof note.id !== 'string' || typeof note.title !== 'string'
        || typeof note.imageDataUrl !== 'string' || !IMAGE_DATA_URL_PATTERN.test(note.imageDataUrl)
        || typeof note.sourceImageDataUrl !== 'string' || !IMAGE_DATA_URL_PATTERN.test(note.sourceImageDataUrl)) {
        throw new Error('The export contains a note with invalid image data.');
      }
      if (note.folderId && !folderIds.has(note.folderId)) {
        throw new Error('A note refers to a folder that is not included in the export.');
      }
      const tags = Array.isArray(note.tags) ? note.tags : [];
      if (tags.length > 100 || tags.some((tag) => typeof tag !== 'string')) {
        throw new Error('The export contains invalid note tags.');
      }
      const sourceStrokes = Array.isArray(note.strokes) ? note.strokes : [];
      if (sourceStrokes.length > 200) {
        throw new Error('The export contains too many drawing strokes in a note.');
      }
      const strokes = sourceStrokes.map((stroke) => {
        if (!stroke || !Array.isArray(stroke.points) || stroke.points.length === 0 || stroke.points.length > 5000) {
          throw new Error('The export contains an invalid drawing stroke.');
        }
        const points = stroke.points.map((point) => {
          if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)
            || point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) {
            throw new Error('The export contains an invalid drawing point.');
          }
          return { x: point.x, y: point.y };
        });
        return {
          color: typeof stroke.color === 'string' && /^#[0-9a-f]{6}$/i.test(stroke.color) ? stroke.color : '#ff3b30',
          width: Number.isFinite(stroke.width) ? Math.min(0.03, Math.max(0.001, stroke.width)) : 0.006,
          points
        };
      });
      return {
        id: note.id.slice(0, 100),
        title: note.title.slice(0, 120),
        note: typeof note.note === 'string' ? note.note.slice(0, 4000) : '',
        tags: tags.slice(0, 20).map((tag) => tag.slice(0, 40)),
        folderId: note.folderId || '',
        sourceUrl: typeof note.sourceUrl === 'string' ? note.sourceUrl.slice(0, 2000) : '',
        sourceTitle: typeof note.sourceTitle === 'string' ? note.sourceTitle.slice(0, 300) : '',
        imageDataUrl: note.imageDataUrl,
        sourceImageDataUrl: note.sourceImageDataUrl,
        strokes,
        createdAt: typeof note.createdAt === 'string' ? note.createdAt : new Date().toISOString(),
        updatedAt: typeof note.updatedAt === 'string' ? note.updatedAt : new Date().toISOString()
      };
    });

    return { importedFolders, importedNotes };
  }

  async function importNotes(file) {
    if (!file) return;
    closeNotesMenu();
    closeFilterMenu();
    if (file.size > MAX_IMPORT_BYTES) {
      setStatus('This notes file is larger than 50 MB and cannot be imported.', 'error');
      return;
    }
    const directoryHandle = imageDirectoryHandle;
    try {
      const parsed = JSON.parse(await file.text());
      const { importedFolders, importedNotes } = validateImport(parsed);
      const database = await openDatabase();
      await new Promise((resolve, reject) => {
        const transaction = database.transaction(['notes', 'folders'], 'readwrite');
        const noteStore = transaction.objectStore('notes');
        const folderStore = transaction.objectStore('folders');
        importedFolders.forEach((folder) => folderStore.put(folder));
        importedNotes.forEach((note) => noteStore.put(note));
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error || new Error('Could not import notes.'));
        transaction.onabort = () => reject(transaction.error || new Error('Could not import notes.'));
      });
      await refreshNotes();
      elements.search.value = '';
      elements.folderFilter.value = '';
      renderNotes();
      if (!directoryHandle) {
        setStatus(`Imported ${importedNotes.length} ${importedNotes.length === 1 ? 'note' : 'notes'}.`);
        return;
      }
      try {
        await ensureImageDirectoryPermission(directoryHandle, null, false);
        const copied = await copyNoteImagesToDirectory(directoryHandle, importedNotes);
        const noteLabel = importedNotes.length === 1 ? 'note' : 'notes';
        const imageLabel = copied === 1 ? 'image' : 'images';
        setImageDirectoryStatus(`Imported ${importedNotes.length} ${noteLabel} and copied ${copied} ${imageLabel} to "${directoryHandle.name}".`);
      } catch (error) {
        setImageDirectoryStatus(`Imported notes into Chrome, but image copies could not be saved to "${directoryHandle.name}": ${error.message}`, 'error');
      }
    } catch (error) {
      setStatus(`Could not import notes: ${error.message}`, 'error');
    } finally {
      elements.importFile.value = '';
    }
  }

  function cropCapture(dataUrl, rect, viewportWidth, viewportHeight) {
    return loadImage(dataUrl).then((image) => {
      if (!rect || ![rect.x, rect.y, rect.width, rect.height, viewportWidth, viewportHeight].every(Number.isFinite)
        || viewportWidth <= 0 || viewportHeight <= 0 || rect.width <= 0 || rect.height <= 0) {
        throw new Error('The selected region has invalid dimensions.');
      }
      const scaleX = image.naturalWidth / viewportWidth;
      const scaleY = image.naturalHeight / viewportHeight;
      const left = Math.max(0, Math.round(rect.x * scaleX));
      const top = Math.max(0, Math.round(rect.y * scaleY));
      const right = Math.min(image.naturalWidth, Math.round((rect.x + rect.width) * scaleX));
      const bottom = Math.min(image.naturalHeight, Math.round((rect.y + rect.height) * scaleY));
      const width = right - left;
      const height = bottom - top;
      if (width < 2 || height < 2) throw new Error('The selected region is too small.');

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(image, left, top, width, height, 0, 0, width, height);
      return canvas.toDataURL('image/jpeg', 0.92);
    });
  }

  function installRegionCaptureOverlay() {
    const existing = document.getElementById('cognify-region-capture-overlay');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'cognify-region-capture-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Select a region to save as a note');
    Object.assign(overlay.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '2147483647',
      cursor: 'crosshair',
      background: 'transparent',
      userSelect: 'none',
      touchAction: 'none'
    });

    const blurPanes = Array.from({ length: 4 }, () => {
      const pane = document.createElement('div');
      pane.setAttribute('aria-hidden', 'true');
      Object.assign(pane.style, {
        position: 'absolute',
        display: 'none',
        overflow: 'hidden',
        background: 'rgba(8, 10, 16, .22)',
        webkitBackdropFilter: 'blur(6px) brightness(.68) saturate(.82)',
        backdropFilter: 'blur(6px) brightness(.68) saturate(.82)',
        pointerEvents: 'none'
      });
      return pane;
    });

    const message = document.createElement('div');
    message.textContent = 'Drag to select a region · Esc to cancel';
    Object.assign(message.style, {
      position: 'absolute',
      top: '18px',
      left: '50%',
      padding: '11px 17px',
      border: '1px solid rgba(255,255,255,.18)',
      borderRadius: '999px',
      background: 'rgba(24,26,32,.7)',
      color: '#fff',
      font: '500 13px/1.3 system-ui, sans-serif',
      boxShadow: '0 12px 32px rgba(0,0,0,.28)',
      webkitBackdropFilter: 'blur(18px) saturate(145%)',
      backdropFilter: 'blur(18px) saturate(145%)',
      transform: 'translateX(-50%)',
      pointerEvents: 'none'
    });
    const selection = document.createElement('div');
    Object.assign(selection.style, {
      position: 'absolute',
      display: 'none',
      border: '2px solid #ff9188',
      borderRadius: '4px',
      background: 'rgba(255,255,255,.035)',
      boxShadow: '0 0 0 1px rgba(255,145,136,.24)',
      pointerEvents: 'none'
    });
    const cancelButton = document.createElement('button');
    cancelButton.type = 'button';
    cancelButton.textContent = 'Cancel';
    Object.assign(cancelButton.style, {
      position: 'absolute',
      top: '18px',
      right: '18px',
      padding: '10px 16px',
      border: '1px solid rgba(255,255,255,.2)',
      borderRadius: '999px',
      background: 'rgba(24,26,32,.72)',
      color: '#fff',
      font: '500 12px system-ui, sans-serif',
      cursor: 'pointer',
      boxShadow: '0 12px 32px rgba(0,0,0,.28)',
      webkitBackdropFilter: 'blur(18px) saturate(145%)',
      backdropFilter: 'blur(18px) saturate(145%)'
    });
    overlay.append(...blurPanes, message, selection, cancelButton);
    document.documentElement.append(overlay);

    let startX = 0;
    let startY = 0;
    let selecting = false;
    const updateBlurPanes = (rect = null) => {
      blurPanes.forEach((pane) => { pane.style.display = 'none'; });
      if (!rect || rect.width <= 0 || rect.height <= 0) {
        Object.assign(blurPanes[0].style, {
          left: '0',
          top: '0',
          width: `${window.innerWidth}px`,
          height: `${window.innerHeight}px`,
          display: 'block'
        });
        return;
      }

      const right = rect.left + rect.width;
      const bottom = rect.top + rect.height;
      const paneRects = [
        { left: 0, top: 0, width: window.innerWidth, height: rect.top },
        { left: 0, top: bottom, width: window.innerWidth, height: window.innerHeight - bottom },
        { left: 0, top: rect.top, width: rect.left, height: rect.height },
        { left: right, top: rect.top, width: window.innerWidth - right, height: rect.height }
      ];
      paneRects.forEach((paneRect, index) => {
        const pane = blurPanes[index];
        if (paneRect.width <= 0 || paneRect.height <= 0) return;
        Object.assign(pane.style, {
          left: `${paneRect.left}px`,
          top: `${paneRect.top}px`,
          width: `${paneRect.width}px`,
          height: `${paneRect.height}px`,
          display: 'block'
        });
      });
    };
    updateBlurPanes();
    const send = (payload) => {
      chrome.runtime.sendMessage(payload, () => void chrome.runtime.lastError);
    };
    const removeOverlay = () => overlay.remove();
    const cancel = () => {
      removeOverlay();
      send({ type: 'cognifyNotesCaptureCancelled' });
    };
    const updateSelection = (event) => {
      const left = Math.min(startX, event.clientX);
      const top = Math.min(startY, event.clientY);
      selection.style.left = `${left}px`;
      selection.style.top = `${top}px`;
      selection.style.width = `${Math.abs(event.clientX - startX)}px`;
      selection.style.height = `${Math.abs(event.clientY - startY)}px`;
      updateBlurPanes({
        left,
        top,
        width: Math.abs(event.clientX - startX),
        height: Math.abs(event.clientY - startY)
      });
    };

    overlay.addEventListener('pointerdown', (event) => {
      if (event.target === cancelButton) return;
      if (event.button !== 0) return;
      event.preventDefault();
      startX = event.clientX;
      startY = event.clientY;
      selecting = true;
      selection.style.display = 'block';
      updateSelection(event);
      overlay.setPointerCapture(event.pointerId);
    });
    overlay.addEventListener('pointermove', (event) => {
      if (selecting) updateSelection(event);
    });
    overlay.addEventListener('pointerup', (event) => {
      if (!selecting) return;
      selecting = false;
      updateSelection(event);
      const rect = {
        x: Math.min(startX, event.clientX),
        y: Math.min(startY, event.clientY),
        width: Math.abs(event.clientX - startX),
        height: Math.abs(event.clientY - startY)
      };
      if (rect.width < 8 || rect.height < 8) {
        selection.style.display = 'none';
        updateBlurPanes();
        message.textContent = 'Select a larger region · Esc to cancel';
        return;
      }
      const result = {
        type: 'cognifyNotesRegionSelected',
        rect,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight
      };
      removeOverlay();
      send(result);
    });
    cancelButton.addEventListener('click', (event) => {
      event.stopPropagation();
      cancel();
    });
    overlay.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancel();
      }
    });
    overlay.tabIndex = -1;
    overlay.focus();
  }

  function removeRegionCaptureOverlay() {
    document.getElementById('cognify-region-capture-overlay')?.remove();
  }

  function cancelPendingCapture(message, removeOverlay) {
    if (!pendingCapture) return;
    const previousCapture = pendingCapture;
    pendingCapture = null;
    elements.captureButton.disabled = false;
    setStatus(message);
    if (removeOverlay) {
      chrome.scripting.executeScript({
        target: { tabId: previousCapture.tabId },
        func: removeRegionCaptureOverlay
      }, () => void chrome.runtime.lastError);
    }
  }

  function startCapture() {
    if (pendingCapture) return;
    closeNotesMenu();
    closeFilterMenu();
    setStatus('');
    if (typeof chrome === 'undefined' || !chrome.tabs || !chrome.scripting) {
      setStatus('Page capture is available when Cognify is running as a Chrome extension.', 'error');
      return;
    }
    elements.captureButton.disabled = true;
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const queryError = chrome.runtime.lastError;
      if (queryError) {
        elements.captureButton.disabled = false;
        setStatus(`Could not access the current tab: ${queryError.message}`, 'error');
        return;
      }
      const tab = tabs && tabs[0];
      if (!tab || typeof tab.id !== 'number' || typeof tab.windowId !== 'number') {
        elements.captureButton.disabled = false;
        setStatus('Open a webpage before capturing a note.', 'error');
        return;
      }

      chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }, (dataUrl) => {
        const captureError = chrome.runtime.lastError;
        if (captureError || !dataUrl) {
          elements.captureButton.disabled = false;
          setStatus(`Could not capture this tab: ${captureError ? captureError.message : 'No screenshot was returned.'}`, 'error');
          return;
        }

        pendingCapture = {
          tabId: tab.id,
          dataUrl,
          url: tab.url || '',
          title: tab.title || '',
          viewportWidth: 0,
          viewportHeight: 0
        };
        chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: installRegionCaptureOverlay
        }, () => {
          const injectionError = chrome.runtime.lastError;
          if (injectionError) {
            pendingCapture = null;
            elements.captureButton.disabled = false;
            setStatus(`Could not start region selection: ${injectionError.message}`, 'error');
            return;
          }
          setStatus('Drag on the webpage to select the area for your note.');
        });
      });
    });
  }

  async function handleCaptureMessage(message, sender) {
    if (!pendingCapture || !sender.tab || sender.tab.id !== pendingCapture.tabId) return;
    if (message.type === 'cognifyNotesCaptureCancelled') {
      pendingCapture = null;
      elements.captureButton.disabled = false;
      setStatus('Capture cancelled.');
      return;
    }
    if (message.type !== 'cognifyNotesRegionSelected') return;

    const capture = pendingCapture;
    pendingCapture = null;
    elements.captureButton.disabled = false;
    try {
      const croppedImage = await cropCapture(
        capture.dataUrl,
        message.rect,
        Number(message.viewportWidth),
        Number(message.viewportHeight)
      );
      await openEditor(null, {
        dataUrl: croppedImage,
        title: capture.title,
        url: capture.url
      });
    } catch (error) {
      setStatus(`Could not prepare the selected region: ${error.message}`, 'error');
    }
  }

  function initializeNotes() {
    const ids = {
      captureButton: 'notesCaptureButton',
      emptyCapture: 'notesEmptyCaptureButton',
      count: 'notesCount',
      menuButton: 'notesMenuButton',
      menu: 'notesMenu',
      searchToggle: 'notesSearchToggle',
      searchPanel: 'notesSearchPanel',
      searchClose: 'notesSearchClose',
      filterButton: 'notesFilterButton',
      filterMenu: 'notesFilterMenu',
      quickNewFolder: 'notesQuickNewFolder',
      chooseImageDirectory: 'notesChooseImageDirectory',
      imageDirectoryName: 'notesImageDirectoryName',
      imageDirectoryStatus: 'notesImageDirectoryStatus',
      folderPicker: 'notesFolderPicker',
      folderTrigger: 'notesFolderTrigger',
      folderLabel: 'notesFolderLabel',
      folderOptions: 'notesFolderOptions',
      export: 'notesExportButton',
      import: 'notesImportButton',
      importFile: 'notesImportFile',
      search: 'notesSearch',
      folderFilter: 'notesFolderFilter',
      activeFolder: 'notesActiveFolder',
      sortOrder: 'notesSortOrder',
      status: 'notesStatus',
      emptyState: 'notesEmptyState',
      emptyTitle: 'notesEmptyTitle',
      emptyDescription: 'notesEmptyDescription',
      list: 'notesList',
      editorDialog: 'notesEditorDialog',
      editorTitle: 'notesEditorTitle',
      source: 'notesEditorSource',
      editorClose: 'notesEditorClose',
      canvas: 'notesCanvas',
      penColor: 'notesPenColor',
      undoDrawing: 'notesUndoDrawing',
      redoDrawing: 'notesRedoDrawing',
      clearDrawing: 'notesClearDrawing',
      title: 'notesTitle',
      body: 'notesBody',
      editorFolder: 'notesEditorFolder',
      tags: 'notesTags',
      editorCancel: 'notesEditorCancel',
      editorSave: 'notesEditorSave',
      folderDialog: 'notesFolderDialog',
      folderName: 'notesFolderName',
      folderCancel: 'notesFolderCancel',
      folderSave: 'notesFolderSave'
    };
    Object.keys(ids).forEach((key) => {
      elements[key] = document.getElementById(ids[key]);
    });

    elements.search.addEventListener('input', renderNotes);
    elements.folderFilter.addEventListener('change', renderNotes);
    elements.editorFolder.addEventListener('change', updateActiveFolderIndicator);
    elements.editorDialog.addEventListener('close', updateActiveFolderIndicator);
    elements.folderTrigger.addEventListener('click', (event) => {
      event.stopPropagation();
      const shouldOpen = elements.folderOptions.hidden;
      elements.folderOptions.hidden = !shouldOpen;
      elements.folderPicker.classList.toggle('open', shouldOpen);
      elements.folderTrigger.setAttribute('aria-expanded', String(shouldOpen));
    });
    elements.folderOptions.addEventListener('click', (event) => event.stopPropagation());
    elements.quickNewFolder.addEventListener('click', openFolderDialog);
    elements.chooseImageDirectory.addEventListener('click', chooseImageDirectory);
    elements.sortOrder.addEventListener('change', () => {
      sortOrder = elements.sortOrder.value;
      renderNotes();
    });
    elements.captureButton.addEventListener('click', startCapture);
    elements.emptyCapture.addEventListener('click', startCapture);
    elements.searchToggle.addEventListener('click', () => {
      if (elements.searchPanel.hidden) setSearchPanelOpen(true);
      else elements.search.focus();
    });
    elements.searchClose.addEventListener('click', () => {
      setSearchPanelOpen(false);
      elements.searchToggle.focus();
    });
    elements.filterButton.addEventListener('click', () => {
      const shouldOpen = elements.filterMenu.hidden;
      closeNotesMenu();
      elements.filterMenu.hidden = !shouldOpen;
      elements.filterButton.setAttribute('aria-expanded', String(shouldOpen));
    });
    elements.menuButton.addEventListener('click', () => {
      closeFilterMenu();
      elements.menu.hidden = !elements.menu.hidden;
      elements.menuButton.setAttribute('aria-expanded', String(!elements.menu.hidden));
    });
    elements.export.addEventListener('click', exportNotes);
    elements.import.addEventListener('click', () => {
      closeNotesMenu();
      elements.importFile.click();
    });
    elements.importFile.addEventListener('change', () => importNotes(elements.importFile.files[0]));
    elements.editorClose.addEventListener('click', () => elements.editorDialog.close());
    elements.editorCancel.addEventListener('click', () => elements.editorDialog.close());
    elements.editorSave.addEventListener('click', saveEditorNote);
    elements.undoDrawing.addEventListener('click', undoDrawing);
    elements.redoDrawing.addEventListener('click', redoDrawing);
    elements.clearDrawing.addEventListener('click', () => {
      if (!editorStrokes.length) return;
      recordDrawingState();
      editorStrokes = [];
      drawEditorImage();
    });
    elements.folderCancel.addEventListener('click', () => elements.folderDialog.close());
    elements.folderSave.addEventListener('click', createFolder);
    document.addEventListener('click', (event) => {
      if (!elements.folderPicker.contains(event.target)) closeFolderPicker();
    });

    elements.canvas.addEventListener('pointerdown', (event) => {
      if (!editorImage) return;
      event.preventDefault();
      if (editorStrokes.length >= 200) {
        setStatus('This note has reached the drawing limit.', 'error');
        return;
      }
      recordDrawingState();
      const point = getCanvasPoint(event);
      currentStroke = { color: elements.penColor.value, width: 0.006, points: [point] };
      editorStrokes.push(currentStroke);
      updateDrawingButtons();
      elements.canvas.setPointerCapture(event.pointerId);
      drawStroke(elements.canvas.getContext('2d'), currentStroke);
    });
    elements.canvas.addEventListener('pointermove', (event) => {
      if (!currentStroke) return;
      const point = getCanvasPoint(event);
      const previous = currentStroke.points[currentStroke.points.length - 1];
      if (Math.hypot(point.x - previous.x, point.y - previous.y) < 0.001) return;
      if (currentStroke.points.length < 5000) {
        currentStroke.points.push(point);
        drawStrokeSegment(elements.canvas.getContext('2d'), currentStroke, previous, point);
      }
    });
    elements.canvas.addEventListener('pointerup', () => {
      currentStroke = null;
    });
    elements.canvas.addEventListener('pointercancel', () => {
      currentStroke = null;
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || elements.editorDialog.open || elements.folderDialog.open) return;
      if (!elements.folderOptions.hidden) {
        closeFolderPicker();
        elements.folderTrigger.focus();
      } else if (!elements.filterMenu.hidden) {
        closeFilterMenu();
        elements.filterButton.focus();
      } else if (!elements.menu.hidden) {
        closeNotesMenu();
        elements.menuButton.focus();
      } else if (!elements.searchPanel.hidden) {
        setSearchPanelOpen(false);
        elements.searchToggle.focus();
      }
    });
    document.addEventListener('keydown', (event) => {
      if (!elements.editorDialog.open || !(event.ctrlKey || event.metaKey)) return;
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"]')) return;

      const key = event.key.toLowerCase();
      if (key === 'z' && event.shiftKey) {
        event.preventDefault();
        redoDrawing();
      } else if (key === 'y') {
        event.preventDefault();
        redoDrawing();
      } else if (key === 'z') {
        event.preventDefault();
        undoDrawing();
      }
    });
    document.addEventListener('click', (event) => {
      if (!event.target.closest('.notes-menu-wrap')) closeNotesMenu();
      if (!event.target.closest('.notes-filter-wrap')) closeFilterMenu();
    });
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener((message, sender) => {
        if (message && (message.type === 'cognifyNotesRegionSelected' || message.type === 'cognifyNotesCaptureCancelled')) {
          void handleCaptureMessage(message, sender);
        }
      });
      chrome.tabs.onActivated.addListener((activeInfo) => {
        if (pendingCapture && activeInfo.tabId !== pendingCapture.tabId) {
          cancelPendingCapture('Capture cancelled because the active tab changed.', true);
        }
      });
      chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
        if (pendingCapture && tabId === pendingCapture.tabId && changeInfo.url) {
          cancelPendingCapture('Capture cancelled because the page changed.', true);
        }
      });
      chrome.tabs.onRemoved.addListener((tabId) => {
        if (pendingCapture && tabId === pendingCapture.tabId) {
          cancelPendingCapture('Capture cancelled because the page was closed.', false);
        }
      });
    }

    Promise.all([refreshNotes(), loadImageDirectorySetting()]).catch((error) => {
      setStatus(`Could not load Notes or image folder settings: ${error.message}`, 'error');
    });
  }

  document.addEventListener('DOMContentLoaded', initializeNotes, { once: true });
})();
