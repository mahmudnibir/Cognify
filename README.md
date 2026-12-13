# Cognify – YouTube Focus & Playback Controls

> A browser extension for screenshot notes and YouTube playback control, bookmarks, focus, and intentional screen-time management.

**Version** 1.0.0 &nbsp;·&nbsp; **Manifest** V3 &nbsp;·&nbsp; **Author** [Mahmud Nibir](https://github.com/mahmudnibir)

![Views](https://visitor-badge.laobi.icu/badge?page_id=mahmudnibir.yt-extension-enhanced)

---

## Features

| Feature | Description |
|---|---|
| Speed Control | YouTube playback speed from 0.25× to 16× with a labeled scale |
| Side Panel | Keep Cognify's controls, bookmarks, and settings open beside the current tab |
| Bookmark Library | Save timestamp bookmarks with notes; search, filter, sort, and organize videos into manual or rule-based smart collections. Add a note or collection immediately after saving, see channel/duration and collection details on cards, and sync, share, import, or export bookmark data |
| Screenshot Notes | Capture and annotate page regions, organize them with titles, notes, tags, and folders, then browse full-size images in a dedicated tab with arrow-key navigation and note actions |
| Ad Skip | Automatically skips YouTube advertisements |
| SponsorBlock | Auto-skip sponsor segments via community data |
| Content Filters | Hide comments, shorts, description, or suggested videos |
| Focus Mode | Hides the sidebar navigation while watching to reduce distractions |
| Auto Theater Mode | Automatically switches to theater view on video load |
| Auto Fullscreen | Automatically enters fullscreen when playback starts |
| Default Volume | Enforce a set volume level on every video load |
| Auto Subtitles | Automatically enable closed captions on video load |
| Sleep Timer | Pause playback after a set number of minutes |
| Screen Time Limits | Daily watch-time cap with a warning and auto-pause |
| Loop Segment (A→B) | Set A and B loop points with `[` / `]` keys; the video continuously repeats the marked section. Clear with `\` or the popup button |
| Timestamp Share Links | Copy a shareable YouTube URL at the exact timestamp of any bookmark directly from the bookmarks panel; links open at that precise moment |
| Watched Progress Tags | Automatic red progress bars on video thumbnails for partially-watched videos; progress is silently tracked every 5 seconds |
| Keyboard Shortcuts | Fully customizable hotkeys for all controls |
| Voice Modes | 8 real-time audio modes: Normal, Chipmunk, Pikachu, Naruto, Doraemon, Bass Boost, Robot, Echo |
| Feature Guide | `?` button opens a scrollable guide listing all setting descriptions grouped by section |

---

## Installation

1. Clone or download this repository
2. Use Chrome 116 or newer, then navigate to `chrome://extensions`
3. Enable **Developer mode** (top-right toggle)
4. Click **Load unpacked** and select the project folder

---

## Permissions

| Permission | Reason |
|---|---|
| `storage` | Persist bookmarks, settings, and statistics |
| `tabs` | Detect when the active tab leaves YouTube so watch-time tracking stops accurately |
| `sidePanel` | Open Cognify's dashboard beside the current tab |
| `scripting` | Start the user-requested region selector for screenshot notes |
| All sites (`<all_urls>`) | Capture the visible tab for screenshot notes; YouTube pages also use playback controls and watch-time tracking |

---

## Usage

Click the **Cognify** extension icon or press **Ctrl+Shift+Y** to open Cognify in the side panel. To use a popup instead, turn off **Open in side panel** in **Settings → Personalization**. Review or remap the shortcut at `chrome://extensions/shortcuts`. Settings sync across Chrome sessions; screenshot notes and images are stored locally and are not synced. The temporary region selector is injected into the active page only after you click **Capture**. YouTube playback features use YouTube host access.

### Bookmarks

The side panel opens to **Bookmarks**, where you can search, filter, and sort saved videos; newest saves appear first by default. On a YouTube watch page, use **Save timestamp** to bookmark the current playback position, then optionally add a note or assign its video to a collection. Open a timestamp's actions to edit its note or time; deleted bookmarks can be restored with **Undo**. Save your current search and filter rules as a smart collection to keep matching videos grouped automatically; use **Manage bookmarks** to delete the selected smart collection.

### Screenshot Notes

Open **Notes**, click **Capture**, and drag over a page region. The surrounding area blurs while you select; afterward, add annotations, a title, note, tags, and a folder. The gallery shows square image thumbnails with the title, a short description, and capture date. Click a thumbnail to open it in the dedicated viewer, then use the on-screen arrows or left/right arrow keys to browse matching notes. The viewer's three-dot menu lets you edit details, add or edit the text note, delete the note, or **Show in device** to open its saved PC image in the viewer. Chrome cannot reveal that file in File Explorer.

Use the folder selector to switch Notes folders. The breadcrumb shows the selected PC image folder and current Notes folder; **New folder** beside the selector creates a Notes folder. In **Advanced settings → Local screenshot image folder**, choose or change the PC folder for image copies. Existing and future screenshots are copied into subfolders matching their Notes folders. Chrome stores the note data and image originals locally; it does not expose the selected folder's full path. Use the Notes three-dot menu to export or import a JSON backup. Notes search is available from the search icon, and the filter menu lets you choose a sort order. Notes JSON backups include the note data, but the selected-folder image copies are not included in the general settings backup.

### Controls and settings

The **Controls** tab contains playback and focus options. **Settings** contains screen-time limits, keyboard shortcuts, and preferences.

---

## License

MIT © [Mahmud Nibir](https://github.com/mahmudnibir)
