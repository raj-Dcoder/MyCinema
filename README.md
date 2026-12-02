<div align="center">
  <img src="build/icon.png" alt="MyCinema Logo" width="110" />
  <h1>MyCinema</h1>
  <p><strong>A cinematic, offline-first desktop media library and player for movies, TV series, trailers, subtitles, and distraction-free watching.</strong></p>

  <p>
    <a href="https://github.com/raj-Dcoder/MyCinema/releases">
      <img src="https://img.shields.io/badge/version-2.3.0-blue?style=for-the-badge" alt="Version 2.3.0" />
    </a>
    <img src="https://img.shields.io/badge/platform-Windows-0078D6?style=for-the-badge&logo=windows" alt="Platform Windows" />
    <img src="https://img.shields.io/badge/Electron-29-47848F?style=for-the-badge&logo=electron" alt="Electron" />
    <img src="https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react" alt="React" />
    <img src="https://img.shields.io/badge/license-ISC-green?style=for-the-badge" alt="License ISC" />
  </p>

  <p>
    <a href="#-download--installation">Download</a> •
    <a href="#-key-features">Features</a> •
    <a href="#-quick-start">Quick Start</a> •
    <a href="#%EF%B8%8F-development-setup">Development</a> •
    <a href="#-contributing">Contributing</a>
  </p>
</div>

---

## What is MyCinema?

**MyCinema** turns your local movie and TV show folders into a sleek, Netflix-inspired desktop OTT experience. Powered by **Electron**, **React**, **SQLite**, and a dedicated **MPV + FFmpeg** playback engine, it organizes your media automatically, fetches rich metadata and posters, tracks your watch progress, and plays 4K/HEVC files smoothly offline.

<div align="center">
  <img src="docs/screenshots/home.jpg" alt="MyCinema Home & Continue Watching" width="100%" />
</div>

---

## 📸 Screenshots

<table>
  <tr>
    <td align="center">
      <img src="docs/screenshots/movies.jpg" alt="Movies Library" width="100%" /><br />
      <sub><strong>Movies Library</strong> — Clean poster grid with filters & watch status</sub>
    </td>
    <td align="center">
      <img src="docs/screenshots/detail.jpg" alt="Title Detail View" width="100%" /><br />
      <sub><strong>Detail View</strong> — TMDB ratings, genres, trailers & sources</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/screenshots/episodes-sources.jpg" alt="Episodes & Sources" width="100%" /><br />
      <sub><strong>Episodes & Sources</strong> — Season/quality filters & instant stream/save</sub>
    </td>
    <td align="center">
      <img src="docs/screenshots/watchlist.jpg" alt="Your Watchlist" width="100%" /><br />
      <sub><strong>Watchlist</strong> — Priority lanes (ASAP, Weekend, Someday)</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/screenshots/collections.jpg" alt="Collections" width="100%" /><br />
      <sub><strong>Collections</strong> — Hand-built & custom grouped lists</sub>
    </td>
    <td align="center">
      <img src="docs/screenshots/downloads.jpg" alt="Downloads Manager" width="100%" /><br />
      <sub><strong>Downloads Manager</strong> — Queue, speed, disk space & one-click Play</sub>
    </td>
  </tr>
</table>

---

## ✨ Key Features

### 🎬 Smart Local Media Library
- **Automatic Folder Scanning:** Recursively scans your local directories for video files (`.mp4`, `.mkv`, `.avi`, `.mov`, `.webm`) and supports opening media directly via Windows file associations.
- **Movies & Series Detection:** Automatically parses filenames (e.g. `S01E01` patterns), groups TV episodes by season, and targets the next unwatched or in-progress episode.
- **TMDB Metadata & Posters:** Fetches posters, descriptions, ratings, and cast/media info via TMDB.
- **Collections & Watchlist:** Organize titles into custom collections and bookmark what to watch next.

### 🎥 Dedicated MPV Playback Engine
- **High-Performance Playback:** Built around a GPU-accelerated **MPV** player engine with native **4K HEVC (x265)** support.
- **Multi-Audio & Subtitles:** Switch multi-channel audio tracks (`AC3`, `EAC3`, `DTS`, `TrueHD`) and load or search subtitles (with **OpenSubtitles** support).
- **Continue Watching & PiP:** Saves playback progress locally in SQLite, supports **Picture-in-Picture (PiP)** with remembered placement, and includes **Ambient Mode** & live **Video Stats**.

### 📺 FocusTube (Distraction-Free Viewing)
- **Clean YouTube Experience:** Watch curated feeds and playlists without clutter, complete with **SponsorBlock** integration and a persistent mini-player across tabs.

### ⬇️ Built-in Download Manager & Archive Unpacking
- **HTTP & Torrent Support:** Manage downloads directly inside the app with popup ad-blocking (`@ghostery/adblocker-electron`).
- **Auto-Extraction:** Automatically detects and extracts `.zip`, `.rar`, `.7z`, and `.tar` archives into clean media folders with pre-flight disk space checks and automatic library indexing.

### 🎨 Customization & Auto-Updates
- **Theming:** Switch themes, accent colors, and ambient lighting effects synced across windows.
- **In-App Updates:** Powered by `electron-updater` with release notes and update checks via GitHub Releases.

---

## 📥 Download & Installation

### For Users (Windows)
1. Go to the [**GitHub Releases**](https://github.com/raj-Dcoder/MyCinema/releases) page.
2. Download the latest `MyCinema-Setup-X.X.X.exe` installer.
3. Run the installer and follow the setup wizard.

> **Windows SmartScreen Note:** For unsigned builds, Windows may show *"Windows protected your PC"*. Click **More info** → **Run anyway**. See [INSTALLATION_GUIDE.md](INSTALLATION_GUIDE.md) for detailed steps.

---

## 🚀 Quick Start

1. Launch **MyCinema**.
2. Click **Add Folder** in the sidebar and select the root folder containing your movies or TV series.
3. Let background indexing organize your library and fetch metadata.
4. Pick a title, hit **Play**, and resume anytime from **Continue Watching**.

---

## 🛠️ Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Desktop Shell** | Electron 29, `electron-vite`, `electron-builder`, `electron-updater` |
| **Frontend** | React 19, TypeScript, Tailwind CSS, Framer Motion, Lucide React |
| **Media Engine** | `mpv`, `ffmpeg-static`, `ffprobe-static`, `fluent-ffmpeg` |
| **Database** | SQLite (`better-sqlite3`) |
| **Integrations** | TMDB API, OpenSubtitles API, SponsorBlock, WebTorrent, PeerJS, Ghostery Adblocker |

---

## ⚙️ Development Setup

### Prerequisites
- **Node.js** (v18+ or v20+ recommended) & **npm**
- **Git**

### 1. Clone & Install
```bash
git clone https://github.com/raj-Dcoder/MyCinema.git
cd MyCinema
npm install
```

### 2. Environment Variables
Create a `.env` file in the project root and configure the API keys you want to use:

```env
# Required for movie/series posters, metadata, and details
MAIN_VITE_TMDB_API_KEY=your_tmdb_api_key

# Optional: For searching and downloading subtitles
MAIN_VITE_OPENSUBTITLES_API_KEY=your_opensubtitles_api_key

# Optional: For FocusTube YouTube/Google playlist import
MAIN_VITE_FOCUS_TUBE_GOOGLE_CLIENT_ID=your_google_client_id
```

### 3. Run in Development
```bash
# Standard dev mode (uses an isolated .tmp-dev-profile)
npm run dev

# Multi-client dev mode (host & guest profiles)
npm run dev:host
npm run dev:guest
```

### 4. Build & Package
```bash
# Build main, preload, and renderer bundles
npm run build

# Create a local unsigned Windows installer (output in dist/)
npm run dist:local
```

> **Public Releases:** Code signing is recommended for public Windows installers (`npm run dist` / `npm run release:publish`). See `docs/WINDOWS_CODE_SIGNING.md` and `RELEASE_GUIDE.md` for details.

---

## 📁 Project Structure

```text
MyCinema/
├── build/                 # App icons and build resources
├── docs/                  # Delivery workflow, release & signing guides
├── resources/             # Bundled binaries (e.g. mpv.exe)
├── scripts/               # Build, signature verification & update sync scripts
├── src/
│   ├── main/              # Electron main process (SQLite, scanner, MPV, TMDB, FocusTube, downloads)
│   ├── preload/           # Context bridge between main and renderer
│   └── renderer/          # React frontend (pages, components, themes, player UI)
├── electron-builder.yml   # Packaging, file associations, and GitHub publish config
└── package.json
```

---

## 📄 Documentation & Release Notes

- [RELEASE_NOTES.md](RELEASE_NOTES.md) — Detailed changelog for every release (`v2.3.0`, `v2.2.0`, and earlier).
- [INSTALLATION_GUIDE.md](INSTALLATION_GUIDE.md) — Help with Windows SmartScreen & browser download prompts.
- [docs/DELIVERY_WORKFLOW.md](docs/DELIVERY_WORKFLOW.md) — Project delivery workflow for bugs, features, and verification.
- [docs/release/00-release-map.md](docs/release/00-release-map.md) — Release checklist and publishing map.

---

## 🤝 Contributing

Contributions, bug reports, and feature ideas are welcome!

1. Check existing [Issues](https://github.com/raj-Dcoder/MyCinema/issues) before opening a new one.
2. Fork the repository and create a feature branch (`git checkout -b feat/your-feature`).
3. Follow the workflow in [docs/DELIVERY_WORKFLOW.md](docs/DELIVERY_WORKFLOW.md).
4. Open a Pull Request with a clear summary of your changes and test results.

---

## 📜 License

This project is licensed under the **ISC License** — see `package.json` for details.

> **Disclaimer:** MyCinema is a local media library and playback application. Users are responsible for ensuring they have the legal rights to any media files they organize, stream, or download.
