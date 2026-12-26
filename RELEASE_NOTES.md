# MyCinema v4.1.1

Fixes the Windows taskbar staying visible over fullscreen playback when opening a video file directly from a folder.

### Playback & Fullscreen Fix
- **Hidden Taskbar on Direct File Launch**: Opening a movie by double-clicking it in File Explorer now lets the main window finish entering fullscreen before the player and overlay appear, preventing Windows from keeping the taskbar above the video.
- **Fullscreen Window Marking on Windows**: Updated the Windows player helper to mark the playback window stack as fullscreen via `ITaskbarList2::MarkFullscreenWindow` so the taskbar stays hidden during fullscreen playback and behaves normally in Picture-in-Picture or hidden states.

***

# MyCinema v4.1.0

Clearer auto-update awareness from download to restart, HDPlay4u inside the Browser tab with live ambient glass styling, persistent pinned tabs, fullscreen web video, and stronger push-ad blocking.

### Auto-Update Awareness
- **Live Download Progress**: When a new version is found, MyCinema continues downloading it automatically while showing a live progress bar and percentage in the sidebar (and a pulsing indicator when collapsed).
- **Persistent Ready Card & Floating Banner**: Once downloaded, the sidebar card shows the version, a short release summary, `Restart & Install`, and `Info`, alongside a dismissible bottom-right `Update Ready` banner that stays out of the way during video playback and active browsing.
- **Native Windows Notification**: Shows one desktop notification per downloaded version; clicking it brings MyCinema to the front and opens the Updates tab.
- **Install on Quit**: Downloaded updates now install automatically when you close MyCinema, and the `What's New` summary appears on the next launch.

### Cinema Browser
- **HDPlay4u Dynamic Portal**: Added the `HDPlay4u` portal pill to the Browser New Tab with automatic live mirror lookup extracted from the updated HDHub4u site, matching the existing portal refresh workflow.
- **Ambient Glass Background**: Enabled the app's global ambient glow and frosted-glass styling across the Browser tab chrome and New Tab home screen when Ambient mode is active.
- **Persistent Pinned Tabs**: Pinned browser tabs are now saved across restarts and restored lazily to keep memory usage low.
- **HTML5 Fullscreen Video**: Fullscreen video buttons inside embedded browser tabs now expand cleanly to fill the window.

### Security & Privacy
- **Stronger Push & Pop-Up Ad Blocking**: Expanded the browser blocklist for rotating in-page push, social-bar, and malvertising networks (including Adsterra, Monetag, Propeller, and ExoClick domains).
- **Notification Spam & Corner Ad Protection**: Blocked intrusive browser notification permission requests inside embedded pages and added a floating corner push-ad sweeper that leaves video players and MyCinema controls untouched.

***

# MyCinema v4.0.0

Introducing the built-in Cinema Browser tab with a Linear Studio Minimal home screen, 4-module AdBlock Shield, Title Intelligence side panel, seamless Back/Forward and mouse navigation, and deep integration across MyCinema.

### Cinema Browser Tab
- **Built-in Tabbed Browser**: Browse movies, reviews, and download portals inside MyCinema with Chrome-style shrinking tabs, `+` button placement, tab right-click menu, pin/mute/duplicate/sleep tab controls, zoom, find-in-page (`Ctrl+F`), and `2/5 RAM` automatic idle-tab hibernation.
- **Linear Studio Minimal Home Screen**: Clean single-layout start page with multi-target search (`Google`, `HDHub4u`, `Moctale`, `Letterboxd`), live download portal pills with refreshable mirror links and logo badges, customizable site shortcuts with real favicons, and an unboxed `RECENT` history strip with `All` and `Clear` actions.
- **Moctale Search Accuracy**: Updated Moctale search placeholder to prompt for release year (`e.g. King 2026`), resolving exact unambiguous matches via TMDB and falling back to auto-search when uncertain.

### Title Intelligence & App Integration
- **Contextual Side Panel**: Inspect matched TMDB movie/series details while browsing with direct Watchlist, Details, Trailer, Moctale, Letterboxd, and Google actions, plus a pin toggle to keep the panel open across tabs.
- **Seamless In-App Link Routing**: `DetailScreen` research links, `JustWatch`, and `Extras` YouTube links now open inside the Browser tab when enabled in Settings, with full Settings toggles for the Browser tab, link routing, and adblock modules.
- **Quiet Stream Detection & Download Feedback**: Contextual detected-stream indicator (`HLS` / `DASH` / `Video` / `Magnet`) for MPV streaming or downloading, plus an animated `Download Started` pulse pill.

### Privacy & AdBlock Shields
- **4-Module AdBlock Shield**: Built-in configurable `uBlock / EasyList Core`, `YouTube AdBlocker`, `Pop-Up & Redirect Guard`, and `Strict Anti-Malvertising` shields with per-site pause/resume and per-domain blocked counters.
- **Verification Notice Bar**: Helpful DRM-style notice banner on embedded login/verification pages (`moctale.in`) offering quick `Pause/Resume Shield` and `Open in Chrome/Edge` actions.

### Navigation & Stability Fixes
- **Unified Smart Back/Forward History**: Fixed duplicate initial `loadURL()` history entries and added the Browser Home Screen plus previous MyCinema page / movie `DetailScreen` to Back/Forward navigation.
- **Mouse Side-Button Support**: Integrated hardware mouse Back/Forward buttons (`XButton1` / `XButton2`) inside both embedded web pages and the Browser UI.
- **Performance & Visual Polish**: Set dark `BrowserView` background to prevent white load flashes, cleaned up idle match/search timers, debounced title matching, and improved toolbar spacing next to window controls.

***

# MyCinema v3.1.1

Cleaner startup playback without stray player windows, consistent dark styling across player overlays and popovers, and error-free bundled font loading.

### Playback & Window Stability
- **Stray Startup Video Window Fix**: Prevented the pre-warmed playback engine window from appearing as a resizable black frame on app launch before playback starts, and stripped unintended native resize chrome.

### Interface & Styling Fixes
- **Consistent Player Overlays & Popovers**: Fixed unexpected white borders and light-theme bleed inside player popups (`Sleep Timer`, `Audio & Subtitles`, `Speed`, `Aspect`), `Watch Together` cards and inputs, and the Downloads queue controls popover across Light and Dark modes.

### Security & Stability
- **Bundled Font CSP Allowance**: Allowed bundled inline `data:` fonts alongside local stylesheets in the Content Security Policy so typography loads cleanly without browser console errors.

***

# MyCinema v3.1.0

FocusTube chapter seekbars and inline collaborator subscriptions, steadier in-player Ambient Mode, and lag-free Home Hero browsing for online titles.

### FocusTube Player & Subscriptions
- **Segmented Chapter Seekbar & Seek Feedback**: Videos with description timestamps (including timestamped sections without a `0:00` entry or with range formats) now split the seekbar into chapter segments with hover chapter titles and forward/backward seek delta indicators.
- **Inline Collaborator & Channel Management**: Subscribe to collaborating creators accurately from the video owner list, assign or update channel categories directly inside the FocusTube player, and confirm unsubscribes with instant UI updates.

### Playback & Home Stability
- **Steady In-Player Ambient Mode**: Removed the Organic Breathing Pulse animation and its Settings toggle so the player's Ambient Mode glow and MPV video edge mask stay completely stable without drifting or wobbling.
- **Lag-Free Home Hero Browsing for Online Streams**: Clicking the primary button on an online streaming title in the Home Hero Carousel now opens its Details screen (`View Details`) instead of immediately starting background torrent searches and peer connections on an accidental click, while local library titles still play in one click.

***

# MyCinema v3.0.0

A major redesign of discovery, detail pages, watchlist, downloads, and theme controls across Dark and Light modes.

### Detail Screen, Cast & Discovery
- **Person Profile & Filmography Drawer**: Click any cast or crew member to view their biography, external links, and full filmography with popularity or release-date sorting and in-library badges.
- **Full Cast & Crew Modal**: Browse the complete cast and crew by department (`Directing`, `Writing`, `Music & Sound`, `Camera`, `Producers`) with instant name or role filtering, plus series `aggregate_credits` episode counts.
- **Stills & Posters Gallery + Custom Backdrops**: Explore backdrops and posters in a full-screen lightbox and set or reset a custom backdrop per title.
- **Clickable Vibes & Series Live Info**: Click any vibe tag to discover matching movies and series, view original titles and spoken languages, and check series status and next-episode countdowns.

### Downloads & Queue Control
- **Bandwidth Speed Limiter & Queue Priority**: Cap active download speed on the fly and reorder queued downloads directly in the Downloads tab.
- **Post-Download Power Actions**: Schedule Sleep, Shutdown, or App Exit after all downloads finish, complete with a theme-aware countdown confirmation modal.

### Home, Watchlist & Navigation
- **Unified Home Switchers & Typography**: Switch between Movies and Series or streaming platforms inline, with Plus Jakarta Sans headings, cleaner section spacing, and unified shimmer skeletons.
- **Unified Watchlist Grid**: View all saved titles in one grid with glowing left lane spines (`ASAP`, `Weekend`, `Someday`) and consistent colored filter pills across Light and Dark themes.
- **Instant Theme & Ambient Shortcuts**: Press `Ctrl+Shift+T` to toggle Dark/Light theme, `Ctrl+Shift+A` to cycle all seven fluid ambient shaders, and `Ctrl+Shift+M` to toggle ambient mode with a brief auto-hiding toast.

### Settings, Focus Tube & Theme Fixes
- **Settings Tabs, Live Search & Profile Editor**: Navigate Settings via top section tabs, search every setting by keyword, and customize your profile avatar cleanly.
- **Dark & Light Theme Consistency**: Fixed white-theme contrast and hover corner clipping across Detail drawers, Episodes accordion, Watchlist/Collection popovers, Video cards, and Focus Tube filter panels.
- **Download Site & Focus Tube Updates**: Updated site names (`KatmovieHD`, `HDHub4u`), improved Movies4u link resolution, and refined Focus Tube category overflow controls.

### Security & Privacy
- **Local-Only Preferences & Safe Actions**: Custom backdrops, watchlist lanes, and theme preferences are stored locally in the app profile; post-download power actions require an active countdown modal that can be cancelled before execution.

***

# MyCinema v2.4.0

In-app bug reporting from the Updates tab, seven live-preview fluid ambient shaders, end-screen trivia, multi-select quality filters, and quieter background updates.

### Bug Reporting & Feedback
- **In-App Bug Reporter**: Open **Updates > Report a Bug** anytime to describe an issue, attach up to 5 screenshots, recordings, documents, or logs (up to 8 MB combined via file picker, drag-and-drop, or Ctrl+V paste), and send it straight to the developer.
- **New Feature Indicator**: A subtle New badge on the **Updates** tab and **Report a Bug** button highlights where you can report bugs until you open it.

### Appearance & Themes
- **Seven Fluid Shader Styles**: Switch between Liquid Silk, Mesh Orbs, Aurora Mist, Horizon Eclipse, Liquid Caustics, Velvet Film Grain, and Zen Ripples with instant live preview under **Settings > Appearance**.

### Playback & Discovery
- **End-Screen Fun Facts**: Toggle optional **Fun Facts** on the video player end screen to view production, award, and box-office trivia from Wikipedia and TMDB, alongside cleaner end-of-season episode handling.
- **Multi-Select Quality Filters**: Filter multiple resolutions (2160p, 1080p, 720p, 480p) at once on movie and series detail pages with refined season and episode filter menus.
- **Sleep & Wake Player Recovery**: The MPV player overlay automatically recovers window stacking and bounds after system sleep, screen unlock, or display changes.

### Updates & Downloads
- **Background Update Flow & One-Click Installer**: App updates download quietly in the background and show a compact **Restart & Install** control in the sidebar when ready, paired with one-click Windows installation and clean download pausing on exit.

### Security & Privacy
- **Opt-In Diagnostics & Safe Attachments**: Basic system diagnostics (app version, OS, runtime versions, and memory) are opt-in with no personal files or watch history sent; attachments are validated by extension, filename, and size limit, with an email-app fallback if delivery is unavailable.

***

# MyCinema v2.3.0

Focus Tube, browsing, and playback controls receive a round of focused refinements.

### Focus Tube
- **Correct Playlist Details**: Playlist feeds now show the title and playlist name that belong to each video.
- **Clearer Focus Tube Styling**: The Focus Tube icon and title now follow the app's selected theme and accent color.
- **More Reliable Playback Toggle**: Play and pause controls keep working while the YouTube player reconnects.

### Browsing & Playback
- **Smoother Featured Carousel**: Carousel navigation now resets its progress cleanly, with clearer controls and a taller Home banner.
- **Roomier Episode Cards**: Episode lists have more space, and playback resume notices disappear sooner.

***

# MyCinema v2.2.0

Play HDCP-protected videos without toggling video decoding modes, powered by a dedicated movie playback engine alongside automatic archive extraction, smarter download matching, and player refinements.

### Playback & Video Engine
- **HDCP Playback Without Decoding Toggles**: Play HDCP-protected content right away without toggling hardware or software video decoding—Movies & Series now run on a dedicated GPU-accelerated MPV player engine while FocusTube stays buffer-free.
- **Native 4K HEVC & Surround Audio Support**: Watch 10-bit HEVC (x265) movies and switch multi-channel audio tracks (AC3, EAC3, DTS, TrueHD) natively in the upgraded player, with a fallback toggle under Settings > Application.
- **Picture-in-Picture & Minimized Dock Polish**: MPV Picture-in-Picture saves and restores compact 16:9 corner placement cleanly, with instant external file launch and a flicker-free background transition.
- **In-Player Ambient Mode & Stream Media Info**: Toggle Ambient Mode directly from the player's Quick Settings menu, view Media Info with live TMDB details during torrent streams, and inspect decoder and codec details in Video Stats.
- **Compact Subtitle Scaling**: Improved subtitle sizing, padding, and legibility when watching in minimized or Picture-in-Picture windows.

### Downloads & Archive Extraction
- **Automatic Archive Unpacking**: Downloaded `.zip`, `.rar`, `.7z`, and `.tar` packages are detected automatically and extracted into clean media folders with automatic library scanning and archive cleanup.
- **Pre-Flight Disk Space Checks**: Before extracting an archive, MyCinema verifies available storage, displays exact shortfall details if space is low, and offers a one-click Extract / Retry Extract option in the Downloads tab.
- **Smarter Title & Episode Resolution**: Popup downloads and HTTP transfers now carry media context and inspect server headers (`Content-Disposition`) so generic filenames resolve cleanly to movie/series titles, seasons, episodes, and TMDB metadata without filename collisions.

### Discovery, FocusTube & UI Polish
- **Hero Carousel Progress & Pause-on-Hover**: The active carousel dot now displays a smooth slide progress bar and pauses cleanly when hovering or focusing on the banner.
- **Smart Series Play Target**: Clicking Play on a local series detail page automatically targets the next unwatched or in-progress episode.
- **Faster FocusTube Thumbnails**: FocusTube caches working thumbnail fallbacks locally to skip repeated failed requests and eliminates redundant category refreshes during feed updates.
- **Cross-Window Theme Sync**: Theme accent and ambient settings stay synchronized between the main window and the dedicated player overlay.

### Security & Privacy
- **Safe Archive Path Validation & Cleanup**: Archive extraction validates entry paths against directory traversal, skips unsupported encrypted entries safely, and cleans up incomplete staging folders on startup and exit.
- **Authenticated Local Stream Bridge**: The local media bridge used for MPV playback validates paths against approved directories and secures stream access with a per-session token.

***

# MyCinema v2.1.1

Player fullscreen persistence on exit, streamlined Escape key navigation, and download queue series metadata refinements.

### Playback & Fullscreen Experience
- **Persistent App Fullscreen on Player Exit**: Exiting the video player via the top-left back button or Escape key now preserves the application's full-screen state instead of reverting to windowed mode.
- **Streamlined Escape Shortcut**: Pressing Escape inside the player now cleanly closes playback or restores minimized playback without unintended window resizing or fullscreen toggling.

### Downloads & Library Stability
- **Series Download Episode Matching**: Enhanced type definitions and episode number lookups across the download queue for seamless series file resolution and playback handoffs.

***

# MyCinema v2.1.0

Movies4u download portal integration, instant TMDB search caching and DoH pre-warming, chapter auto-scroll and channel handle enrichment in FocusTube, and synchronized audio and subtitle player refinements.

### Download Sites & Portals
- **Movies4u Integration**: Added Movies4u alongside HDHub4u and KatMovieHD with automated portal mirror resolution, obfuscated script link decoding, and one-click quick access in media details.
- **Dynamic Portal Mirror Fallbacks**: Upgraded download site mirror scraping with base64 script decoding and live domain health checks to guarantee active fallback links.

### FocusTube & Channel Experience
- **Active Chapter Auto-Scroll**: Player and sidebar chapter lists now automatically scroll to and highlight the currently playing chapter as playback progresses.
- **Channel Handle Enrichment & Display**: Video details and channel views now detect, persist, and display verified channel handles (@handle) with dedicated subscription badges.
- **Expanded RSS & Duration Parsing**: Enhanced video metadata resolution with ISO-8601 duration support and robust video description extraction across YouTube and Invidious sources.

### Playback & Stream Intelligence
- **Audio & Sleep Timer Resync**: Sleep timer now synchronously pauses external audio tracks alongside video playback, with hardened loading timeouts and volume synchronization.
- **Robust Subtitle Parsing & Extraction**: Subtitle parser now handles comma decimal time codes and sorts cues chronologically, while torrent streams probe embedded subtitle tracks automatically.
- **Series Episode Navigation**: Next episode previews and series playback accurately match episode rosters from local files and download queues.

### Discovery & Networking Performance
- **TMDB In-Memory Search Caching**: Search queries across Home and Download screens are cached with a 15-minute TTL and concurrent in-flight deduplication for instant results.
- **DNS Host Caching & DoH Pre-Warming**: Pre-warms TMDB DNS-over-HTTPS on startup and caches resolved hosts in the main process to eliminate 15-20 second OS DNS lookup freezes.
- **Hardware Decoding by Default**: Hardware-accelerated video decoding is now enabled by default for smoother playback and lower CPU consumption.

### Security & Privacy
- **Startup Scanner Directory Protection**: Library startup scan automatically detects and skips legacy root and system directory paths to protect system files.
- **Safe Protocol Stream Lifecycle**: Custom media streaming protocols abort and destroy active read streams immediately when navigation or requests are cancelled.

***

# MyCinema v2.0.0

Complete local Videos library overhaul with folder browsing and continuous playback queues, full YouTube Playlist support in FocusTube, Windows taskbar download progress, rate-limited high-concurrency TMDB discovery, and zero-FOUC theme initialization.

### Local Videos & Library Management
- **Folder Grouping & Multiple View Modes**: Organize your local video collection by folder directory or switch seamlessly between sleek Grid and compact List layouts.
- **Continuous Queue Playback**: Play individual videos or whole folders sequentially with an in-player Queue sidebar and smooth cross-fade auto-advancing to the next clip.
- **Batch Video Operations**: Select multiple videos at once to perform bulk actions, including batch watch status toggles and disk deletion.
- **Metadata Inspector & Custom Thumbnails**: Inspect comprehensive file details (resolution badges, file size, bitrate, codecs, exact paths), edit video titles inline, or extract fresh video thumbnail frames on demand.

### FocusTube & Playlist Subscriptions
- **YouTube Playlist Support**: Subscribe directly to YouTube playlists by link or ID with automatic InnerTube fallback fetching, category tagging, and dedicated management in Channel Manager.
- **Custom Branded Icon**: Replaced generic icons with a custom futuristic vector wireframe icon featuring a glowing laser focus indicator.
- **Live Categorized Playlist Counts**: Track your subscribed playlists and video counts dynamically across customized topic categories.

### Playback & Stream Intelligence
- **Natural Episode Sorting**: Multi-episode torrents and season packs now sort naturally with alphanumeric ordering (S01E01, S01E02... S01E10), eliminating index misalignments.
- **Interactive In-Player Queue Drawer**: Browse and jump to any upcoming episode or local video clip directly from the player's side panel.

### System & Discovery Performance
- **Windows Taskbar Download Progress**: Monitor active media downloads and app updates directly from the Windows taskbar with color-coded states (green for downloading, yellow for paused, red for error).
- **High-Concurrency TMDB Rate Limiter**: Implemented an in-flight request queue and deduplication engine for TMDB API calls, preventing 429 rate-limiting during heavy discovery refreshes.
- **Zero-FOUC Instant Theme Hydration**: Theme colors and ambient variables apply synchronously to the DOM before the first paint, completely eliminating white flashes on startup.
- **Classic Cinema Detail Screen**: The detail screen now stays locked in deep classic black (#080d16) across both light and dark themes for cinematic focus.

### Security & Privacy
- **Strict Media Frame Extraction Safeguards**: Video thumbnail regeneration and file metadata inspection validate file path containment to prevent arbitrary file execution.
- **Safe InnerTube RSS Parsing**: Playlist feed resolution uses sandboxed XML parsing and sanitizes remote channel data before writing to local SQLite storage.

***

# MyCinema v1.53.0

Smart one-click streaming with health-scored source picking, next-episode smart targeting, rich contextual download management, and independent FocusTube PiP quality control.

### Streaming & Playback Intelligence
- **Smart Source Auto-Selection**: Clicking Play now automatically evaluates torrent health scores, seed-to-peer ratios, and codecs to choose the cleanest, fastest HD stream (prioritizing 1080p sweet spots and filtering out low-grade CAM rips).
- **Intelligent Next-Episode Targeting**: Detail screen dynamically resolves your watch history to target the next unwatched episode on series (e.g. "Resume S01E03" or "Play S01E01") with live progress indicators.
- **Directory Video Auto-Resolution**: Torrent and multi-file downloads saved in directories now resolve the main video file automatically across streaming protocols and media players.
- **Auto-Enriched Media Metadata**: Partial or in-progress downloads opened in Detail view automatically enrich missing backdrops, overviews, ratings, and tags from TMDB.

### Downloads & Queue Management
- **Contextual Download Action Menu**: Upgraded the download management interface with a multi-action popup menu offering instant playback, details lookup, folder revelation, source link sharing, and safe list removal or permanent disk deletion.
- **Concurrent Queue Synchronization**: Improved background queue coordination for multi-download operations with reliable paused and queued status retention.

### FocusTube & Picture-in-Picture
- **Independent PiP Video Quality**: Added an independent quality selector for Picture-in-Picture mode in FocusTube settings, allowing lightweight data-saver playback (360p) in PiP while maintaining high-definition playback in the main window.
- **Sender-Aware Frame Messaging**: Hardened multi-window IPC routing so player commands and quality changes strictly target their respective window contexts without cross-window interference.

### Discovery & Performance
- **Instant Discovery Sync**: Added a dedicated "Sync Discovery" button with real-time spin and check animations in the Home header to manually refresh content rails on demand.
- **Authentic Hindi Series Curation**: Refined upcoming series filters to authenticate air dates via direct episode verification and filter out non-Hindi regional titles for clutter-free discovery.
- **Fluid Sidebar Animation**: Enhanced sidebar collapse and expand transitions with cubic-bezier timing and smooth download status pill indicators.

### Security & Privacy
- **Isolated Frame Script Execution**: Multi-window FocusTube player scripts strictly isolate execution contexts by sender WebContents, preventing cross-window state manipulation.
- **Safe Media Protocol Boundaries**: Local file paths in custom media and audio protocols are strictly verified for directory containment and media file formats before streaming.

***

# MyCinema v1.52.0

Native WebGL Dynamic Fluid Light ambient background, dedicated Atmospheric Studio settings switch with zero-lag playback pauses, velvety dark mode tuning, and in-app feature onboarding video.

### Visual Design & Atmospheric Studio
- **Native WebGL Dynamic Fluid Light**: Introduced a high-performance 3D liquid silk ambient mesh gradient running on a lightweight WebGL quad shader, replacing static backdrops with organic morphing waves.
- **Dedicated Settings Switch**: Added a "Dynamic Fluid Light" toggle switch under Settings > Atmospheric Cinematic Studio, letting users toggle between the new fluid shader and the classic halo glow.
- **Dynamic Color Reactivity**: Custom-calibrated curated palettes for all 12 accent themes (Emerald, Azure, Crimson, Amethyst, Solaris, Tangerine, Fuchsia, Glacier, Indigo, Voltage, Terracotta, Platinum) across both Light and Dark modes.
- **Velvety Dark Mode Calibration**: Attenuated specular crest highlights, softened contrast chasms, and lifted background pedestals to deliver deep, comfortable cinema immersion without harsh gloss or fiery hotspots.
- **Zero-Lag Playback Guard**: The WebGL fragment rendering loop automatically suspends whenever a movie or video is actively playing, ensuring 0% GPU interference during media playback.
- **In-App Onboarding Walkthrough**: Integrated an interactive high-definition feature walkthrough video directly in the What's New dialog demonstrating how to toggle and customize the new fluid light.

### Security & Privacy
- **Client-Side Shader Execution**: The WebGL fluid engine executes purely within client hardware buffers without external network calls, remote assets, or unsafe parameter injection.

***

# MyCinema v1.51.1

User-configurable hardware video decoding in FocusTube settings, strict TMDB authentic upcoming release dates, and precision A-list star power filtering.

### FocusTube Video Playback & Settings
- **Hardware Video Decoding Switch**: Added a dedicated Hardware-Accelerated Video Decoding toggle in FocusTube Settings. Defaults to buffer-safe software VP9/AV1 decoding to completely eliminate playback buffering and D3D11 texture stalls on Windows.
- **One-Click Relaunch Prompt**: Changing decoder preferences displays a seamless notification banner with a "Relaunch Now" action to apply Chromium decoding flags instantly.
- **Accurate Settings Status**: Replaced the previous misleading static acceleration badge with a live, accurate decoder status indicator.

### Discovery & TMDB Upcoming Curation
- **Authentic Release Dates Enforced**: Eliminated all artificial placeholder release dates. Shows without announced premiere dates on TMDB (such as *Asur* and *Matka King*) no longer display synthetic future dates.
- **Precision Star-Power Matching**: Refined marquee talent detection to strictly check primary lead actors and directors against curated A-list rosters, completely filtering out obscure micro-budget titles (*Delivery Boy*, *DNK*, etc.) while preserving anticipated blockbusters.
- **Fresh Discovery Snapshot**: Bumped client and backend discovery cache keys to automatically purge stale upcoming cards on app launch.

### Security & Privacy
- **Sanitized Decoder Flags & Preferences**: Hardware decoding preferences and relaunch parameters are strictly validated and handled via isolated IPC channels.

***

# MyCinema v1.51.0

Liquid glass smoked dark theme sidebar, refined ambient atmosphere, seamless media detail backdrop, unified settings cards, and enhanced anticipatory Indian cinema curation.

### Visual Design & Liquid Glass Styling
- **Smoked Liquid Glass Sidebar**: Overhauled the dark theme sidebar with multi-stop obsidian smoked translucency, specular top bevel highlights, and high-saturation refraction for an ultra-premium aesthetic.
- **Adaptive Glowing Navigation Tabs**: Active tabs now illuminate with a soft atmospheric accent halo, specular top edge, and vibrant drop shadow without any white border flash.
- **Symmetric Collapsed Navigation**: Symmetrically centered all icons and profile avatar containers within precise 48x48px boundaries in collapsed sidebar mode.
- **Unified Settings Experience**: Redesigned the Settings header banner to seamlessly match the geometry, padding, and subtle surface styling of all configuration panels in both light and dark modes.

### Media Detail & Cinematic Presentation
- **Full-Bleed Media Backdrop**: Calibrated the detail view backdrop zoom (110%-112%) and horizontal framing offset, completely eliminating the left-edge gap while preserving optimal focal composition.
- **Ambient Lighting Calibration**: Calibrated atmospheric halo diffusion, opacity, and positioning to deliver a comfortable, low-glare evening viewing experience.

### Discovery & TMDB Enrichment
- **Anticipatory Indian Cinema Curation**: Enriched upcoming Indian theatrical and streaming releases with director and top-cast credit mapping, realistic popularity gating, and sanitized release windows.
- **Fake Release Date Filter**: Filtered out unconfirmed and placeholder dates so only authentic, confirmed upcoming titles populate the Home discovery rail.

### Security & Privacy
- **Hardened Metadata & Asset Parsing**: All newly enriched TMDB credits and external backdrop URLs are strictly sanitized before passing to client presentation components.

***

# MyCinema v1.50.1

Disabled hardware video decoding in FocusTube to eliminate D3D11 buffer underflow and excessive playback buffering.

### Video Playback & Stability
- **Software Video Decoding Restored**: Replaced hardware-accelerated video decoding switches with dedicated software VP9/AV1 decoding flags (`disable-accelerated-video-decode`).
- **Buffering & Stutter Elimination**: Solved D3D11 texture binding stalls and buffer underflow on Windows, delivering continuous, freeze-free FocusTube streaming.

***

# MyCinema v1.50.0

High-signal anticipatory release curation with star-power recognition, FocusTube search suffix customization and settings hub, hardware-accelerated video decoding, and compact Picture-in-Picture playback.

### Anticipatory Cinema Curation & Star Power
- **Curated Marquee Roster**: Pan-India superstars (Rajinikanth, Prabhas, Allu Arjun, Jr NTR, Ram Charan, Thalapathy Vijay, Ajith Kumar, Suriya, Mahesh Babu, Yash, Mohanlal, Mammootty) and Bollywood icons (Shah Rukh Khan, Salman Khan, Aamir Khan, Hrithik Roshan, Ranbir Kapoor) are recognized and promoted.
- **Visionary Director Recognition**: Releases from acclaimed creators including SS Rajamouli, Prashanth Neel, Lokesh Kanagaraj, Sandeep Reddy Vanga, Shankar, Sukumar, and Mani Ratnam bypass noise gates and receive prominent placement.
- **Anticipation-Weighted Ranking**: Replaced raw calendar date sorting with a composite hype and release proximity score, ensuring eagerly anticipated blockbusters lead the shelf instead of obscure low-budget filler.
- **Strict Noise Filter**: Filtered out obscure micro-budget titles with a raised baseline popularity threshold (`>= 18.0`), keeping the Home screen focused on celebrated, buzzworthy productions.

### FocusTube Search & Settings Hub
- **Dedicated FocusTube Settings Modal**: Configure your FocusTube preferences from a clean settings dialog conveniently placed next to the channel sync controls.
- **Customizable Search Suffix**: Set a custom keyword extension (defaulting to "latest") that automatically appends when right-clicking category pills for refined YouTube search results.
- **Cleaned Filtration Banner**: Removed repetitive in-banner buttons and fixed light-mode gradients to deliver a clean, readable header.
- **Accurate Release Time Parsing**: Corrected YouTube search published time parsing and quick filters so older videos no longer erroneously show "just now".

### Video Playback & Performance
- **Hardware-Accelerated Decoding**: Enabled native Chromium GPU video decoding and zero-copy rasterization, eliminating stutter and low FPS for butter-smooth web video playback.
- **Compact Standard PiP**: Re-proportioned the floating Picture-in-Picture player to a sleek standard 16:9 footprint (`360x203`), saving screen real estate.
- **Flawless PiP Restore**: Fixed playback hitching and stream buffering when maximizing from PiP back to theater mode with atomic video re-synchronization.

### Security & Privacy
- **Sanitized Search Terms & Media Feeds**: Search query suffixes and external video embed requests are strictly sanitized and dispatched through validated main-process protocol handlers.

***

# MyCinema v1.49.0

Movie OTT release alerts, franchise collection timeline rails, recently released and upcoming discover rows, direct OTT deep links, and root-level modal layering.

### Movie OTT Release Alerts & Following
- **Follow Movies for OTT Releases**: Track upcoming and in-theater movies to receive instant notifications when they become available for streaming on digital platforms (Netflix, Prime Video, Hotstar, and more).
- **Followed Content Hubs**: Access dedicated Followed Movies and Followed Series modals with live status indicators, manual update checks, and one-click removal.
- **Unseen Drop Notifications**: Persistent sparkle badges on cards and carousels highlight newly dropped movies and episodes until viewed.

### Franchise & Universe Timelines
- **Franchise Timeline Rail**: Movie detail pages now feature a dedicated franchise carousel displaying all prequels and sequels in chronological order with release years and ratings.
- **Instant Movie Jumping**: Seamlessly explore and switch between connected franchise entries directly from the movie overview screen.

### Discover & Content Rows
- **Recently Released Rows**: Discover newly released movies and series on Home, Movies, and Series pages sorted reverse-chronologically.
- **Upcoming Cinema Previews**: Browse anticipated upcoming theatrical and digital releases with quick filters for All, Indian, and International cinema.
- **Regional Indian Language Badges**: Content cards display clear regional language tags (Hindi, Telugu, Tamil, Malayalam, Kannada, Bengali, Punjabi, Marathi) and formatted release dates.

### Streaming & Player Experience
- **Direct OTT Deep Linking**: Launch official streaming titles directly on Netflix, Prime Video, Hotstar, and other supported platforms via secure browser links.
- **Ambilight & Theater Immersion**: Polished ambilight mode with upgraded default soft halo radiance and heightened playback aura intensity.
- **FocusTube Playhead Sync**: Resilient direct frame polling recovers accurate playback time during stream buffering or PiP transitions.

### Window Controls & Modal Architecture
- **Root-Level Modal Layering**: Modals and dialogs render via React body portals with backdrop blur and elevated z-index, eliminating clipping and stacking conflicts.
- **Smart Window Controls Hover**: Refined hover intent delay (160ms) and compact trigger boundary prevent accidental activation of window control capsules.

### Security & Privacy
- **Safe External Link Execution**: All outbound streaming and provider links are sanitized and dispatched through main-process handlers to enforce protocol validation.

***

# MyCinema v1.48.0

Atmospheric Lighting & Signature Accent Studio with live interactive preview, in-player theater ambilight modes, auto-repaired download file paths, and bundled onboarding feature demo video.

### Atmospheric Lighting & Accent Studio
- **Atmospheric Studio with Live Preview**: Fine-tune dynamic ambient halo glow, diffusion spread, and saturation chroma with real-time reactive feedback in Settings > Appearance.
- **Signature Color Accents**: Personalize your cinema interface with bespoke color tones including Voltage Amber, Crimson, Cyber Teal, Neon Emerald, and Midnight Violet.
- **Decoupled Interactive Controls**: Style buttons adaptively or assign independent signature colors so controls stay sharp and legible across all themes.
- **In-Player Theater Ambilight**: Choose your preferred immersion level during video playback between Blackout, Soft Halo, or dramatic Pause Aura.
- **Organic Breathing & Ambient Details**: Optional gentle organic breathing pulse for ambient backdrops, plus matching ambient color wash on detail pages.

### Onboarding Feature Demo Video
- **Embedded Feature Demo Video**: What's New modal now features a high-definition 16:9 demo video with instant playback, custom scrubber controls, audio toggle, and fullscreen support.
- **Optimized Video Footprint**: Demo media is compressed with fast-start streaming headers, loading instantly with zero buffering or memory drag.

### Player & Streaming Polish
- **FocusTube Native Ambilight Sampling**: Ambient glow for web video player now captures native page frames with low-overhead throttles and timeout guards.
- **High-Resolution 1.5x Streaming**: Optimized buffer cushions and TCP socket management prevent hitching and audio-video drift at higher playback speeds.
- **FocusTube Backup Integrity**: User backup and restore routines now fully safeguard session history and channel metadata across devices.

### Download Engine & Library Reliability
- **Incomplete Path Auto-Repair**: Database and file system automatically detect and heal `.part` file extensions for completed downloads.
- **Scanner Pre-Filter**: Scanner ignores unfinished download fragments (`.part`, `.crdownload`, `.!ut`) until downloads are completely finalized on disk.

### Security & Privacy
- **Strict Media Protocol Boundaries**: Content Security Policy now explicitly secures media scheme endpoints (`media:`, `blob:`, `data:`) to prevent untrusted resource injection.

***

# MyCinema v1.47.0

All-new high-contrast Light Theme alongside classic Dark Mode, clickable hero carousel navigation, smart next-episode queueing, and monotonic download progress engine.

### Theme & Visual Experience
- **Light & Dark Theme Toggle**: Easily switch between a calm, warm paper Light Theme and the deep cinematic Dark Theme under Settings > Appearance.
- **Universal Theme Harmony**: Refined colors, typography, badges, and card contrast across Home, Details, Collections, Downloads, Updates, and Settings in both themes.
- **Cinema Immersion Preservation**: Video playback and theater surfaces remain locked to pure cinema dark for maximum contrast and zero distraction during viewing.
- **Floating Controls Polish**: Window controls and dialogs adapt seamlessly to light and dark backgrounds with crisp contrast.

### Home & Carousel Polish
- **Clickable Carousel Navigation**: Tap any navigation dot in the Hero Carousel to jump straight to that featured title.
- **Smart Next Episode Queuing**: Series now automatically queue the next unwatched episode in Continue Watching with distinct "Next Episode" badges and direct play actions.
- **Prioritized Resume Ordering**: Recently watched content and newly dropped episodes are sorted with higher prominence so you never lose your spot.

### Download Engine Reliability
- **Monotonic Progress Tracking**: Download progress calculation now uses authoritative HTTP byte-range and content-length headers, eliminating fluctuating percentages and erroneous size jumps.
- **Real-Time Memory Cache**: Active download state syncs instantly from memory cache to UI components without waiting on database write throttles.
- **Smooth Progress Bars**: Download cards and trays feature monotonic clamped progress animations that transition smoothly from 0% to 100%.

### Security & Privacy
- **Secure Download Cache Eviction**: Cancelling or removing downloads immediately evicts in-memory stream records and disk handles, preventing memory leaks and orphaned file fragments.

***

# MyCinema v1.46.0

Dedicated in-app updates and changelog tab, smart torrent title parsing with modular download queue, real-time download and library cleanup synchronization, and refined Focus Tube cards.

### In-App Updates & Changelog
- **Dedicated Updates Tab**: Added an Updates tab directly above Settings to browse the complete release history, search changes, filter by version, and view category tags.
- **What's New Integration**: Jump directly from the What's New dialog to the full changelog at any time with a single click.
- **Automated Changelog Synchronization**: Built an automated parser to keep in-app release logs permanently synchronized with official release notes.

### Download Queue & Smart Parsing
- **Intelligent Title Parsing**: Torrent and download names are automatically parsed into clean media titles, release years, season/episode numbers, quality, source, and audio tags.
- **Modular Download Queue**: Revamped the active downloads interface with real-time progress indicators, search filtering, and storage usage breakdowns.
- **Clean State Synchronization**: Deleting downloaded files or library entries automatically purges corresponding download records so the downloads view stays clean.
- **Reliable Download Retries**: Retrying a failed download completely resets transfer progress and speed before queuing for a fresh start.

### Focus Tube & Theater Enhancements
- **Enhanced Video Cards**: Video cards now display creator channel avatars, formatted view counts, relative timestamps, and a 3-dot context menu for quick actions.
- **Quick Card Actions**: Mark videos as watched or unwatched, copy video links, or open on YouTube directly from any card.
- **Smooth Theater Panel Transitions**: Eased sidebar collapse and expand animations to 500ms for a seamless widescreen viewing experience.

### Library Scanning & Metadata Reliability
- **Series Metadata Caching**: Scanner caches TMDB show metadata across multi-episode folders, dramatically speeding up library scans and avoiding redundant requests.
- **High-Quality Poster Selection**: Series cards prioritize official TMDB artwork over generic video snapshots.
- **Reliable Database ID Resolution**: Database operations now use transactional ID resolution to ensure robust video tracking during library updates.

### Navigation Streamline
- **Focused Sidebar**: Streamlined sidebar navigation by retiring legacy History and Favorites tabs in favor of unified Watchlist and Collections.

### Security & Privacy
- **Orphaned Metadata Cleanup**: Deleting video files purges associated download records and cache entries from local SQLite databases without retaining lingering tracker data.

***

# MyCinema v1.45.0

Seamless Focus Tube YouTube search, automatic video description and native chapter extraction, subtle 1-click channel subscription popovers, expanded ambient glow, and bug-free fullscreen transitions.

### Focus Tube Search & Playback
- **Direct YouTube Video Search**: Search directly for any YouTube video right within Focus Tube, with instant feed loading, direct watch page parsing, and automatic Invidious failover.
- **Full Video Descriptions & Chapters**: Player now extracts full video descriptions and native YouTube chapter markers, populating interactive timestamp chapters in both the sidebar and collapsible sections below the player.
- **Subtle 1-Click Channel Subscription**: Tapping Subscribe opens a lightweight, clean category picker anchored directly over the button, allowing instant 1-click channel categorization without full-screen blur or disruptions.
- **Search Queue Playback**: Playing a search result automatically enqueues the search feed so you can seamlessly play through all results without interruption.

### Theater UI & Visual Polish
- **Extended Ambient Lighting**: Deepened the vertical atmospheric glow around the theater player (`-inset-y-50 sm:-inset-y-60`) for an even richer cinematic immersion.
- **Isolated Control Stacking**: Cleaned up CSS stacking contexts so the category popover sits completely above the player controls without any visual clipping or overlap.
- **Fluid Fullscreen & Miniplayer Exits**: Fixed FLIP transition glitches when returning from fullscreen or closing the miniplayer, delivering stable, jitter-free animations.
- **Streamlined Video Cards**: Removed unnecessary subscribe buttons and tags from cards to keep the Focus Tube browsing grid clean and distraction-free.

### Security & Privacy
- **Encrypted Local Storage**: Enriched metadata and category associations are stored strictly on-device in local SQLite databases without external tracking or telemetry.

***

# MyCinema v1.44.0

Ultra-smooth Focus Tube theater experience with collapsible sidepanels, calm atmospheric ambient glow, instant queue progression on mark watched, and buttery 60FPS transitions.

### Focus Tube Theater Polish
- **Collapsible Theater Sidepanel**: Collapse the queue, chapters, and comments panel into a minimal edge tab with a single click, unlocking an ultra-wide cinematic view for immersive viewing.
- **Calm Atmospheric Glow**: Restructured ambient mode lighting with widened lateral spread and soft bottom feathering, keeping scene glow vibrant while preserving text legibility.
- **Snappy Mark-Watched Auto-Advance**: Tapping "Mark Watched" immediately jumps to the next queue item with zero latency while synchronizing watch history and counts in the background.
- **Fluid Dock & Restore Transitions**: Rebuilt mini-player minimize and restore animations with synchronized 60FPS coordinate tracking and opacity cross-fades, eliminating visual cut-offs.
- **Decluttered Interface & Clean Layout**: Removed redundant buttons, eliminated horizontal scroll overflow, and removed category dots for a cleaner, focused feed.

### Core & Stability
- **Media Protocol Query Sanitization**: Strips URL query parameters and hashes before resolving local file requests, ensuring reliable playback of stored media.
- **Development Database Isolation**: Scoped custom database override directories strictly to unpacked development runs to guarantee production builds access standard application data.

### Security & Privacy
- **Safe Protocol Resolution**: Strict URL path decoding and normalization safeguards prevent path traversal attacks across custom media protocols.

***

# MyCinema v1.43.1

Persistent user profile synchronization across dev and production, disk-backed settings storage, and background process lifecycle reliability.

### Profile & Settings Persistence
- **Disk-Backed User Profiles**: Profile name and avatar changes now save directly to disk settings through the main process, ensuring your customized name and picture persist reliably across app updates, cache clears, and dev/production switches.
- **Smart Profile Migration**: Automatically restores saved profiles from earlier sessions and whitelist registrations so the app never falls back to a blank user state.
- **Real-Time Cross-Window Sync**: Updating your username or avatar reflects instantly across all open windows, the navigation sidebar, and the home greeting without needing an app restart.

### Stability & Process Lifecycle
- **Clean Single-Instance Lifecycle**: Enhanced main-process shutdown handling to ensure no zombie or background processes remain active to hold database locks when the app window closes.

### Security & Privacy
- **Secure Avatar Storage**: Custom uploaded avatars are validated and stored locally within the protected user data directory, served via privileged media protocol with directory traversal protections.

***

# MyCinema v1.43.0

Immersive ambient mode with dynamic color glow and glossy finish, stream-adaptive video quality filtering, upload date sorting for feeds and queues, smooth bi-directional FLIP transitions, and smart playback continuity.

### Ambient Mode & Glossy Finish
- **Dynamic Ambient Lighting**: Soft-colored ambient light bleeds outward from the active video player onto the theater background, dynamically matching real-time scene colors.
- **Glossy Specular Sheen**: Layered frosted glass highlight for a premium, cinema-grade reflective finish around the video frame.
- **Temporal Color Smoothing**: Live frames blend continuously with temporal alpha interpolation, creating cinematic cross-fades across scene changes without flickering.
- **Ambient Mode Toggle**: Dedicated switch in the player settings popup to easily toggle ambient glow on or off with persistent preference.

### Stream-Adaptive Video Quality
- **Accurate Quality Filtering**: The quality selector now detects the active stream's real capabilities and only displays resolutions the video actually supports (e.g. 1080p-capped videos show up to 1080p, 4K videos show up to 4K).
- **Graceful Capping Indicators**: When your global quality target exceeds a video's ceiling, the player automatically activates the highest available stream and badges it clearly.

### Feed & Queue Chronological Sorting
- **Upload Date Ordering**: Switch between "Newest first" and "Oldest first" directly on the subscription feed and in-player queue to binge multi-part series or daily news in proper chronological order.
- **Persistent Preferences**: Your selected sorting order is saved across sessions and applied to database queries automatically.

### Symmetrical FLIP Transitions & Fullscreen Polish
- **Bi-Directional Continuity**: Entering and exiting fullscreen or docking into the corner mini-player now follows an exact, reversible FLIP animation curve with zero clipping or jitter.
- **Clean Fullscreen Takeover**: Elevated fullscreen player layer to strictly cover the main navigation sidebar, ensuring edge-to-edge immersion without sidebar overlap.

### Playback Continuity & Smart Filters
- **Persistent Playback Speed**: Your custom playback speed (1.25x, 1.5x, 2x, etc.) persists seamlessly across auto-advancing queue videos.
- **Strict Shorts Filtering**: When shorts are hidden via the feed toggle, they are completely excluded from queue auto-advance and stopped immediately.
- **In-App Test Access Whitelist**: Frictionless in-app request form for YouTube subscription import access with developer mail forwarding and instant copy fallback.

### Security & Privacy
- **Isolated Ambient Sampling**: Frame color analysis executes within an ephemeral in-memory canvas inside the embed frame, transmitting only lightweight low-resolution color buffers without exposing video data.
- **Protected Request Handlers**: Whitelist request submissions are strictly validated and dispatched through a dedicated mailer gateway without persisting user credentials or tokens.

***

# MyCinema v1.42.0

FocusTube redesign with a focused cinema watch theater, symmetrical bento video cards, authentic creator avatars, an ultra-slim category carousel, and in-browser loading progress.

### FocusTube Redesign & Watch Theater
- **Focused Watch Theater**: Embedded 16:9 widescreen cinema player with custom timeline controls and dedicated room context.
- **Chronological Up-Next Queue**: A distraction-free right-hand queue strictly showing upcoming subscriptions from the active category — zero algorithmic recommendations.
- **Persistent Playback On Completion**: The theater stays in place when a video finishes or autoplay is off, giving you full control to pick what to watch next.
- **Seamless Tab Switching**: Main sidebar stays accessible in windowed theater mode, and switching tabs automatically docks playback into a floating corner mini-player.

### Symmetrical Bento Video Cards
- **Flawless Grid Symmetry**: Replaced off-axis side buttons with a serene, balanced card layout so every video in the grid shares the same height and alignment.
- **Centered Hover Quick Actions**: Hovering over any card reveals sleek frosted-glass `▶ Play` and `✓ Watched` pill buttons centered on the thumbnail.
- **Authentic Creator Avatars**: Expanded image security policies to display true creator channel profile pictures across your entire subscription library.
- **Single-Line Truncated Titles**: Clean typography with single-line titles and unified channel, view-count, and release-time metadata.

### Feed & Navigation Polish
- **Ultra-Slim Header**: Compact single-tier navigation bar with smooth horizontal category scrolling and edge gradient fade masks.
- **Clean Filter Toggles**: High-contrast macOS-style toggle switches for "Shorts" and "Watched" with instant feed filtering.
- **Popup Browser Progress Bar**: Instant 0ms visual feedback on clicks and a sleek top progress bar for web catalogs and download mirrors.
- **Detail Screen Alignment**: Movie and series detail pages now start cleanly to the right of the sidebar with smooth sliding transitions on sidebar expand/collapse.

### Security & Privacy
- **Google User Content Whitelist**: Explicitly scoped `https://*.googleusercontent.com` and `https://*.ggpht.com` in the renderer Content-Security-Policy to safely load creator channel media without weakening general script isolation.
- **Isolated Browser Popup Scripting**: Progress bar and popup interaction handlers execute entirely within the dedicated web popup partition without touching main window credentials or media storage.

***

# MyCinema v1.41.1

Download sites that open instantly: mirrors are checked faster, blocked DNS is bypassed, and known-good links are pre-warmed at startup.

### Faster, More Reliable Site Links
- **Instant Open From Cache**: A recently verified mirror is used immediately with zero waiting, and refreshes silently in the background so nothing blocks your click.
- **Pre-Warmed At Launch**: The app quietly checks both download sites a few seconds after startup, so the first click of the session already has a working link.
- **Pre-Warmed Links Shared**: Simultaneous requests for the same site now reuse one lookup instead of repeating the same network work.
- **Last-Resort Mirrors**: If a site publishes no working mirror right now, the app falls back to a last known good address instead of opening a dead page.
- **Longer Link Trust**: Verified site links stay usable for a week instead of a few hours, which cuts down repeated re-checking on slow connections.

### Network Reliability
- **Works On Blocked DNS**: Site lookups query Google's and Cloudflare's DNS directly, so mirrors keep resolving on networks that block or hijack the default resolver.
- **Encrypted DNS In The App Window**: The in-app browser uses DNS-over-HTTPS, so pages inside MyCinema resolve the same way the link checker does.
- **Faster Timeout Chain**: Mirrors that hang no longer stall the button — checks time out in about 2.5 seconds and move straight to the next candidate.
- **Bot-Wall Friendly Checks**: Mirrors behind Cloudflare-style challenges are treated as reachable, because the in-app browser can still load them.

### Reliability
- **Popups Always Appear**: In-app browser windows now reveal themselves even if the page never signals readiness, so a lookup window no longer fails to show.
- **Fresher Shared Link File**: The published link list now accepts entries up to seven days old, so portals that rotate slowly stay usable.

### Security & Privacy
- **Known Domains Only**: Every resolved mirror is matched against each site's expected domain patterns, and app-download or promo hosts can never be chosen as a mirror.
- **Strict HTTPS Mirror Checks**: Mirror and redirect checks connect only over HTTPS with a verified hostname, so a hijacked path cannot silently redirect the lookup.
- **Local-Only Lookups**: Link checking talks only to the download portals and public DNS resolvers named in the app, and your settings override is still always honored.

***

# MyCinema v1.41.0

Browse curated download sites with built-in ad blocking, download direct media files to custom folders, navigate instantly with zero background lag, and sync downloads directly into your library.

### Curated Web Download Sites
- **Browse Inside MyCinema**: Access popular media catalogs including HDHub4u and KatMovieHD directly within the app without leaving for external browsers.
- **Live Mirror Health Checking**: Verified, multi-mirror health checker automatically tests and routes to working live domain mirrors.
- **Built-in Ad & Pop-up Blocker**: Powered by the EasyList engine and deep DOM popup interception, automatically eliminating deceptive redirect tabs, ad overlays, and malicious scripts.
- **Streamlined Navigation Bar**: Integrated navigation controls with back/forward, reload, home, external-browser fallback, and live URL inspection.

### Direct File Downloads & Custom Storage
- **Automatic Download Interceptor**: Catches direct video and archive downloads (.mp4, .mkv, .avi, .zip, etc.) directly into MyCinema's download manager with progress tracking, speed calculation, and pause/resume support.
- **Custom Download Folder**: Choose any drive or directory on your system with write-permission verification, default path resets, and real-time disk storage gauges.
- **Show In Folder**: Reveal downloaded files directly in your operating system's file explorer from the 3-dot download menu.
- **Automatic Library Detection**: Monitors your download destination and automatically scans and indexes completed movies and episodes into your local library.
- **Unified Download Queue**: Concurrency controls now coordinate both HTTP direct downloads and torrent transfers seamlessly.

### Zero-Lag Engine & Instant Home Navigation
- **Persistent Home Mounting**: The Home screen stays mounted and ready in memory instead of constantly unmounting, eliminating reload flashes and redundant network requests.
- **Smart Discovery Cache**: Caches TMDB discovery rows for 20 minutes so switching back and forth between tabs is instantaneous.
- **Carousel & Background Power Management**: Pauses auto-advancing hero carousels and background timers when tabs are hidden to conserve GPU and CPU.
- **Throttled SQLite Disk Writes**: Replaced per-chunk disk writes and full-table scans with an in-memory state cache and 5-second throttled flushes, preventing UI freezing during high-speed downloads.
- **Component Memoization**: Isolated high-frequency download progress events so browsing your library, movies, series, and watchlist remains silky smooth.

### Reliability & Performance
- **Queue Pump On HTTP Events**: Completing, pausing, or removing HTTP downloads automatically advances the queue so queued downloads start immediately.
- **Watchers On Path Changes**: Changing or resetting your download directory immediately updates file-system watchers to follow the new location.

### Security & Privacy
- **Ad & Popup Shield**: In-app webviews block third-party advertising networks, cryptominers, tracking scripts, and unwanted pop-up tabs automatically.
- **Strict Path Traversal Guard**: Download directories and shell reveal operations validate paths against safe library roots.

***

# MyCinema v1.40.0

Bring your YouTube subscriptions into Focus Tube, dock the movie player while you browse, and enjoy a tidier Focus Tube.

### YouTube Subscription Import
- **Import From Google**: The Channels manager has an Import YouTube button that opens the system browser to connect a Google account and lists every subscribed channel.
- **Review Before Saving**: The import screen shows logos, search, 50-per-page paging, and checkboxes — nothing is added until you confirm the selection.
- **File Into Categories**: Assign channels to categories before saving, or bulk-file the whole selection at once.
- **Undo Keeps You Safe**: The summary screen offers Undo for the last import, removing only channels and memberships that import created while keeping anything you watched or re-filed since.
- **Refresh With Progress**: Newly saved channels pull their latest uploads with per-channel progress, and failures stay in place with a retry instead of blocking the rest.
- **Setup Guide Included**: `docs/FOCUS_TUBE_GOOGLE_OAUTH.md` documents the Desktop-app client ID (`MAIN_VITE_FOCUS_TUBE_GOOGLE_CLIENT_ID`), test-user, quota, and secure-storage troubleshooting.

### Mini Player For Movies & Shows
- **Dock And Keep Browsing**: The player toolbar has a mini-player button that shrinks the same video into a bottom-right corner dock so playback continues while you browse MyCinema.
- **Quiet While Playing**: The dock controls fade after ~2.5s idle while playing and return on hover or tap, with a slim seek strip that stays visible for glanceable progress.
- **Escape Restores**: Pressing Escape in the dock expands back to the full player; the top bar stays hidden in dock mode since the dock has its own title and close controls.

### Focus Tube Polish
- **Calmer Header**: The Focus Tube header is rebuilt with a compact title block, live unseen count, and responsive search, Channels, and Refresh controls.
- **One Card For Controls**: Categories and stack filters (Shorts, seen, mark-all-seen) now live in a single card with a unified stack count line.
- **Comments That Never Break**: Comment avatars fall back to a stable colored initial when a photo is missing or fails to load, instead of a broken image icon.
- **Tidy Sidebar**: Description, Chapters, and sponsor-segment panels collapse individually with counts, so long pages stay scannable.
- **Single Close Control**: The Focus Tube player keeps one close button on the right; the duplicate back arrow and top mini-player button are removed.
- **Mouse-Back Closes**: Pressing the mouse side/back button closes the Focus Tube player, matching VideoPlayer and DetailScreen.

### Reliability & Performance
- **Queue Pump On HTTP Events**: Completing, pausing, or removing HTTP downloads automatically advances the queue so queued downloads start immediately.
- **Shared Feed Refresh**: Polling, imports, and retries use one feed-plus-Shorts upsert path with bounded concurrency, so one dead feed records its error without stalling the others.
- **Safe Local Saves**: Imports run in one local transaction, validate channel IDs, add memberships without replacing existing ones, and leave existing channel rows untouched.

### Security & Privacy
- **Read-Only Google Access**: Focus Tube requests only the `youtube.readonly` scope through a Desktop-app OAuth flow with PKCE, loopback callback, and state validation — no write scope and no client secret in the app.
- **Tokens Stay In Main**: Google credentials are encrypted with Electron `safeStorage` in the app user-data folder and never cross the context bridge; only reviewed channel metadata and progress counts reach the UI, and import refuses to save when no secure store is available.
- **Disconnect Revokes**: Disconnecting removes the saved credentials and attempts a Google revocation.
- **Local-Only Library Data**: Imported channels, memberships, and feed history live in the app's own local database exactly like manually added channels.

***

# MyCinema v1.39.0

File it your way: watchlist lanes, collections from any title page, and a mini player that stays put.

### Watchlist Lanes
- **ASAP, Weekend, Someday**: The bookmark on any title page now files it into a lane — tonight, the weekend, or the rainy-day stash — instead of one flat list.
- **Filter The List**: The Watchlist tab filters by lane with live counts and groups everything into Up-next, Weekend, and Someday sections.
- **Old Saves Have A Home**: Everything saved before this update rests in Someday, so nothing is lost or re-sorted behind your back. Open any title to re-file it into another lane.
- **Backups Keep Lanes**: Export and import carry each title's lane along with it.

### Collections From Any Title
- **File Without Leaving**: A new collections button on every title page lists your collections with covers and counts — tap to add or remove, and create a new collection inline without switching tabs.
- **Streamed Titles Included**: Continue Watching and trending titles file into collections by their catalog identity, not just downloaded files.

### Focus Tube
- **Tick For Watched**: Each card's bookmark is now a tick that marks the video watched (tap again to undo). Unseen-only feeds drop the card right away and update the counts.
- **Mini Player Survives Home**: A docked Focus Tube video keeps playing when you visit the Home tab, the way movies already did.

### Reliability
- **Hero Saves Stick**: Titles saved to the watchlist from Continue Watching now land there with the lane you picked, and the title page reflects what is actually saved.
- **No More Stray Zero**: Downloaded titles no longer show a stray "0" around the bookmark button.

### Security & Privacy
- **Local-Only Lanes**: Lane data lives in the app's own local database and travels with backups. This update adds no network requests, no permissions, and no data sharing.

***

# MyCinema v1.38.0

YouTube on your terms: a new Focus Tube tab built around channels you pick, with a short guided tour on first launch.

### Focus Tube (Beta)
- **A New Tab, No Algorithm**: A Focus Tube tab in the sidebar shows uploads only from channels you subscribe to, newest-first and unseen-only. Nothing is recommended and nothing autoplays.
- **Subscribe In Seconds**: The Channels manager finds channels as you type by name, @handle, ID, or pasted URL, with logos and one-tap subscribe into the category you are viewing.
- **Categories You Organize**: File channels into rooms you name, with unseen badges, double-click rename, drag-to-reorder, and two-step delete confirmation.
- **A Player That Respects The Stack**: The cinema player resumes where you left off, can autoplay the next unseen video, reads chapters from descriptions, shows comments, and skips sponsor segments automatically.
- **Opt Out Anytime**: A switch under Settings > Features hides the tab and stops all background refreshing. Categories, channels, and progress are kept for when you switch it back on.
- **A Tour On First Launch**: After the What's New card, a 5-step spotlight tour walks you from the new tab through setup to the off-switch.

### Player & Discovery
- **Scroll The Seek Bar**: Rolling the mouse wheel over the player's progress bar now jumps in small steps, with trackpad-friendly smoothing.
- **Letterboxd Lookup**: Title pages now offer a one-tap Letterboxd lookup that opens in the in-app window.
- **Your Library, Named Clearly**: Home rails now read Continue Watching and Your Library so local titles are never confused with trending rows.

### Reliability
- **Focus Tube Joins Backups**: Categories, channels, watched state, and resume positions now export and restore with the rest of your library.
- **Feeds That Retry**: Channel polling retries failed requests and refreshes missing channel logos once, so the stack fills in instead of stalling.

### Security & Privacy
- **No Account, No API Key**: Focus Tube reads public channel feeds and plays through the official YouTube embed — no stream extraction and no credentials anywhere.
- **Minimal Lookups**: Sponsor data is fetched per video ID only, and channel search runs only when you type in the Channels manager.
- **Local-Only Data**: Subscriptions, categories, and watch progress live in the app's own local database. Switching Focus Tube off stops every background request.

***

# MyCinema v1.37.0

Take control of your download queue, and get accurate sizes, honest new-episode alerts, and audio that finally stays in sync.

### Download Queue Control
- **Choose How Many Run At Once**: Set a limit in the Download tab (1, 2, 3, 5, or Unlimited). Extra downloads wait their turn instead of all fighting for your bandwidth at the same time.
- **A Real Queue, In Order**: Waiting downloads are listed oldest-first and labelled Queued #1, #2, #3, so the next one to start is always the one you added first - never a reshuffled stack.
- **Starts Itself**: When a download finishes, fails, is paused, or is removed, the next in line starts automatically. Pausing a queued item takes it out of the line; resuming puts it back.
- **Keeps Your Setting**: Your choice is remembered, respected when the app restarts, and applied to downloads started from a title's page too. Streaming while downloading never eats a download slot.

### Sizes You Can Trust
- **Season Packs Show The Whole Season**: Pack listings that advertise per-episode sizes are now added up, so a full season reads as one honest total instead of a single episode's size.
- **No More Raw Numbers**: Some trackers report sizes as unformatted byte counts; they now display as normal sizes (3.6 GB) like everywhere else.
- **Real Totals Override Estimates**: Once the app has seen a release's true size, it stops trusting the tracker's guess - so the number you see before streaming matches what actually downloads.

### New Episode Alerts That Earn It
- **No More False Alerts**: Following a series no longer instantly flags episodes that were already out. You are told about an episode only when it actually drops after you started watching.
- **Only When It's Watchable**: A new-episode banner appears only once a real source for that episode (or its season pack) can be found - no more banners that open to an empty list. If nothing is available yet, the alert waits quietly instead of disappearing forever.
- **Starting Mid-Season Is Fine**: Whether you began at episode one, binge four episodes, or stop halfway, silence is the default. The banner appears when the next episode genuinely lands.

### Audio & Playback Reliability
- **Sample-Accurate External Audio**: Non-native audio tracks (EAC3, AC3, DTS and similar) now start at the exact requested moment, fixing dialogue that ran early or late against the picture.
- **No More Audio Reload Storms**: Long streams no longer stutter through repeated audio restarts. Sync correction now escalates gradually, rides through brief buffering hitches, and stops rebuilding when restarts aren't helping.
- **Steady Audio Under Load**: If audio falls behind during a busy scene, the heaviest on-screen enhancement eases itself off until sound catches up, then switches back on its own.
- **Cold Streams Start Clean**: Opening a brand-new slow stream no longer leaves audio racing ahead of a video that hasn't rendered yet, and the visual enhancer recovers by itself if the graphics driver hiccups on startup.

### Security & Privacy
- **Fewer Simultaneous Connections**: The download limit caps how many torrents connect at once, so the app opens no more swarm connections than you asked for.
- **Less Background Lookups**: New-episode source checks now run only for a genuinely new episode instead of on every followed series, reducing routine network requests to trackers and metadata services.
- **Local-Only Settings**: Your download limit and queue order are stored in the app's own local database. No new permissions, no new data sharing, and nothing about your queue leaves your machine.

***

# MyCinema v1.36.0

Streamed shows now remember you: online resume, next-episode tracking, new-episode alerts, and whole-season binge mode.

### Online Resume
- **Streamed Titles Join Continue Watching**: Movies and episodes you stream (not download) now appear in Hero with your exact position, badge-labeled Online — no more re-searching and scrubbing to find your place.
- **One-Click Resume, Fresh Sources**: Resume reuses your last working source instantly, or quietly re-finds the healthiest one in the background while the button shows a loading state.
- **Resume Receipts**: The player confirms where you picked up ("Resuming from 42:15 · Source refreshed"), and title pages show a resume pill plus per-episode progress ticks.

### Next Up, Automatically
- **One Card Per Series**: Watched-till progress collapses into a single card that points at the next released episode ("Watched till S1 E3 · S1 E4 up next").
- **Drops Jump The Queue**: Unseen new episodes take hero position one with a NEW EPISODE badge and a Watch S2 E3 button; the hero stays lean at five cards max.
- **Quieter Badges, Louder Meaning**: NEW EPISODE, NEXT EPISODE, and ONLINE pills share one visual family so fresh drops grab your eye first.

### Follow Your Shows
- **Follow Bell**: Tap the bell on any series page to track it — or just keep watching, and meaningful watches follow automatically with a confirmation toast.
- **New-Episode Alerts**: A throttled daily check flags genuinely unwatched drops (never old episodes, never abandoned shows), with a "just dropped" strip right above the episode list.
- **Your Switches**: Separate Settings toggles for remembering online progress and for alerts — turning alerts off also clears pending flags.

### Season-Pack Binge Mode
- **One Timeline For The Whole Pack**: A season pack plays as a single virtual video with a combined duration (like /4:34:23) — seek bar, arrows, slider scrub, and PiP controls all ride across episodes.
- **No Dead Air Between Episodes**: The next file stays buffered while you watch, and playback auto-advances with a brief crossfade.
- **Unparseable Packs Still Work**: When filenames carry no episode tags, the player advances in torrent order, pins resume to the exact file, and starts at the first file instead of the largest.
- **Downloads Still Win**: If you own an episode locally, picking it leaves the stream for your file.

### Reliability
- **Smarter Source Matching**: Torrent filename parsing now handles folder-structured packs, bare episode tokens, and multi-episode files, while sample/proof stubs can no longer hijack playback.
- **Stale-Session Safe**: New bridge calls degrade gracefully if the dev preload is out of sync, instead of crashing the screen.
- **Online State In Backups**: Stream positions and followed series now export and restore with the rest of your library.

### Security & Privacy
- **Off Means Zero Writes**: Disabling online progress blocks all stream-position storage in both renderer and main process; disabling alerts stops all follow checks.
- **Local-First Data**: Positions, follows, and alert flags live only in your local database — the only network calls are the existing TMDB lookups (throttled) and torrent providers you explicitly use.
- **Validated Restores**: Imported backup rows are type-checked before touching your library, and existing rows are never overwritten by a restore.

***

# MyCinema v1.35.0

Sources got a full makeover, PiP finally gets out of your way, and scrolling feels silkier.

### Sources, Redesigned
- **Same Panel Everywhere**: The Download tab sources panel now looks and works exactly like the title-page one — same header, same filters, same cards.
- **Filters With Counts**: Language (All/Hindi), Quality (4K/1080p/720p), Season, Pack, and Episode filters are pills with live counts — no more blind dropdowns.
- **Compact Cards**: Best-match star, quality badge, seed health, HEVC/Hindi tags, and one-tap Stream or Download in half the space, with shimmer skeletons while scanning.

### Picture-in-Picture That Respects You
- **Minimizes With You**: Hitting PiP opens the floating window and minimizes MyCinema; Back to tab (or closing PiP) restores the app straight into fullscreen.
- **Skip From The Taskbar**: While PiP floats, hovering the taskbar icon gives −10s, play/pause, and +10s buttons.
- **Media Keys Too**: Play/pause, ±10s, next episode, and scrubbing work through OS media controls.

### Calmer Window Controls
- **Hidden Until Needed**: The top-right minimize/fullscreen/close capsule only appears when your cursor lingers in the corner — smaller, tighter, and never covering panel buttons.

### Smoother Scrolling
- **Only The Active Page Renders**: Background tabs no longer keep timers, images, and scroll listeners alive behind your current view.
- **Lighter Cards**: Heavy blurs, clip-paths, and oversized shadows were removed from cards and collections — same look, far less GPU work.

### Security & Privacy
- **PiP-Only Popups**: The popup guard now allows only the video PiP window; every other popup type stays denied, and external links remain https-only.
- **Same Safe Pipelines**: Downloads, shares, and media serving are unchanged — only how windows restore changed, not what files can be served.

***

# MyCinema v1.34.0

Collections arrive: hand-built lists with file-only sharing, and a watchlist that is finally just one inbox.

### Collections
- **Hand-Built Lists**: New Collections tab — create a list, pin titles from your library, and add any movie or show online via TMDB search. Hold a card to pick it up and drag it anywhere to reorder.
- **Online Titles Stay Complete**: Titles you don't own arrive as online entries that stay playable via source search, with ratings, posters, and one-tap remove.
- **Old Lists Preserved**: Existing custom watchlist categories migrate into Collections automatically, and leftover smart collections convert to manual ones — nothing you saved is lost.

### File-Only Sharing
- **Save, Then Send**: Sharing is a guided 2-step flow — save the collection as a `.json` file (Downloads preselected), then send it from step 2. No links, ever.
- **WhatsApp Opens Directly**: With WhatsApp installed, the chat picker opens straight in the app with your message pre-written — no browser detour. Otherwise it falls back to WhatsApp Web.
- **Telegram Via Web**: Telegram opens Telegram Web with one tap from the dialog, plus a copy-message button for pasting into any chat.
- **Receiver Imports In One Tap**: Shared files open through IMPORT in Collections — library matches pin automatically, unknown titles arrive as online entries.

### Simpler Watchlist
- **One Inbox Everywhere**: Removed the category picker from Home search, title pages, the Watchlist page, and Downloads — saving is now one tap into a single Watchlist.
- **Dialogs Stay Visible**: File dialogs are now parented to the app window, so save/open popups can no longer hide behind MyCinema on Windows.

### Security & Privacy
- **Validated Imports**: Shared collection files are validated (app, type, and name) before anything touches your library — invalid files are rejected with an error, never half-imported.
- **No Surprise Downloads**: Importing never downloads files; unmatched titles become online-only entries you explicitly choose to play.
- **Constrained App Opening**: The renderer can only open `https` links externally; launching the WhatsApp app goes through a dedicated main-process channel that first verifies the OS protocol registration.

***

# MyCinema v1.33.1

Correct audio language on every track switch, plus a cleaner update badge in the collapsed sidebar.

### Bug Fixes
- **Right Language, Every Track**: Switching audio tracks (e.g. English to Korean) now actually plays the selected language. Track positions and ffmpeg mapping were using two different numbering systems, so the wrong stream could play while the UI showed the right one — both now use one consistent system.
- **Collapsed Sidebar Update Badge**: The update indicator above the profile in the collapsed sidebar is now a compact icon button — a dot badge for new updates, a progress ring while downloading, and a green badge when ready — instead of cramped text that wrapped and clipped.

### Security & Privacy
- **Same Safe Audio Pipeline**: External audio still extracts through the sandboxed audio protocol with path-traversal checks — only the stream addressing changed, not what files can be served.

***

# MyCinema v1.33.0

Subtitles you can style mid-movie, search that starts fresh, and an end to the play-buffer-repeat loop on second audio tracks.

### Subtitle Appearance In Player
- **Style Without Leaving**: Change subtitle style (Default, Clean, OTT), size, and position from the new Appearance section inside Audio & Subtitles — every tap previews live on the video, no trip to Settings.
- **Matching Sync Panel**: The subtitle Sync controls (offset, ±0.25s nudge, custom ms) now share the same clean pill-and-stepper look as Appearance.

### Buffering Loop Fixed
- **Second Audio Tracks Play Smoothly**: Switching to a non-native audio track (or starting a movie whose saved track routes through the audio pipeline) no longer falls into a 1-second-play / 1-second-buffer loop on streams and downloaded files alike.
- **No More Nested Resyncs**: Programmatic seeks from track switches no longer re-trigger the external-audio sync — the player syncs once and plays.

### Search That Starts Fresh
- **Clean Search Every Time**: Opening a result from Home search clears the query, so coming back and tapping search always gives a fresh box instead of the old results.

### Security & Privacy
- **Same Safe Audio Pipeline**: External audio still extracts through the sandboxed audio protocol with path-traversal checks — only the sync triggering changed, not what files can be served.

***

# MyCinema v1.32.0

Instant streaming — press play on any source and start watching in seconds, while downloads keep working quietly in the background.

### Instant Streaming
- **Play Magnets Instantly**: Any torrent source now starts a lightweight temp stream that plays in seconds — no waiting for the full download to finish.
- **Episodes Play While Downloading**: Jump into any episode of an active download mid-way; playback starts from already-downloaded parts while the rest keeps fetching.
- **Torrent Loading Screen**: A live progress overlay with logo reveal keeps you oriented while the stream buffers, then fades away cleanly.
- **Magnets Panel In Player**: Browse and switch magnets without leaving the player, with season and episode filters for packs.

### Smarter Sources
- **HEVC-Aware Ranking**: Sources now rank by health, quality, and codec — efficient HEVC/x265 picks float to the top.

### Audio That Stays In Sync
- **Pause-Then-Sync Engine**: Track switches and seeks pause the picture, prepare the new audio, then resume both together for near-zero desync.
- **Drift Correction**: Small drift is smoothed live; large drift triggers a clean resync automatically.
- **Cleaner Audio Routing**: Native tracks play natively while external tracks route strictly through the enhancement pipeline — no more double audio.
- **Faster Seeking**: Audio streams now seek from the nearest point instead of decoding from zero, so switches feel instant.

### UI & UX Polish
- **Steadier Detail Page**: Movie capsules and vibe tags now show shimmer placeholders while loading — the Choose Source button never jumps under your cursor again.
- **Cleaner Player Controls**: Removed the rarely-used bookmark button and timeline dots for a calmer control bar.
- **Smoother Subtitles**: The subtitle renderer now follows playback events instead of running constantly — subtitles stay glued to dialogue with less overhead.

### Reliability
- **Robust Temp Cleanup**: Switching streams or closing the player stops the old torrent and deletes temp files with automatic retries — no leftover files or piled-up torrents.

### Security & Privacy
- **No Lingering Torrents**: Temp streams are destroyed and their files removed when you switch or close — torrent handles are never left running in the background.
- **Safe Local Playback**: Audio extraction blocks path traversal and only serves files that exist on disk.

***

# MyCinema v1.31.1

JioHotstar sections now load.

### Bug Fixes
- **JioHotstar Sections Fixed**: JioHotstar Movies and JioHotstar Series were stuck loading because the app was querying an outdated Hotstar provider ID that TMDB no longer serves. Updated to the current JioHotstar provider ID — both sections now load their latest popular content normally.

***

# MyCinema v1.31.0

Curated discovery — regional and OTT sections now show exactly the right content, ranked by what's hot right now.

### New Discovery Sections
- **Regional Trending**: Dedicated Indian Movies, Indian Series, Trending Kdramas, and Trending Animes sections — each filtered by country of origin so you always see authentic content.
- **OTT Platform Sections**: Netflix, Prime Video, JioHotstar, and Apple TV sections (Movies + Series) that list only titles actually available on that platform — no random cross-platform filler.

### Smarter Content Filtering
- **Accurate Content**: Every section is strictly filtered — Indian sections show Indian titles, Kdramas are Korean, Animes are Japanese animation, and OTT sections show only what's streamable on that platform. Unreleased or unavailable titles never appear.
- **Latest Trending Logic**: OTT sections now rank the newest popular releases (last 3 months) instead of decade-old classics — fresh, currently-hyped movies and shows first.

### Performance & UX
- **One-Click Section Refresh**: Every section header button now re-fetches its own latest content instantly with a single click.
- **Smoother Loading**: Content loads in staggered waves instead of all at once — faster startup, no more lag, and fewer API hiccups.

***

# MyCinema v1.30.0

Smooth episode transitions with Netflix-style cards and a perimeter progress ring.

### Features
- **Cinematic Episode Transition**: Episode switching now uses a cross-fade — the video fades out, the next episode loads, then fades back in.

### UI & UX Polish
- **Next-Episode Card**: Replaced the old skip button with a compact Netflix-style card (thumbnail + TMDB episode name + S·E info) that appears before the outro credits.
- **Perimeter Progress Ring**: A sleek progress line traces around the card's border, starting from bottom-center and completing a full lap in 12 seconds.
- **Smarter Auto-Skip**: Card shows 11s before credits start; auto-skip fires 1s into the credits. When auto-skip is off, the card stays visible through the full segment.
- **Cleaner Episode Title**: When TMDB doesn't return an episode name, the card now shows "Episode N" instead of a raw filename.

### Bug Fixes
- **Auto-Skip Actually Fires**: Fixed a race condition where the card segment went inactive at the exact same moment the skip should trigger — the skip now always fires.
- **No More Double Skips**: Added a guard ref that prevents `playNextEpisode` from being called twice during a transition.

### Reliability
- **Increased HTTP Timeouts**: Raised timeout from 10s to 30s for TMDB and network requests to reduce failures on slow connections.

***

# MyCinema v1.29.3

Gen Z minimal — cleaner, faster, no fluff.

### UI & UX Polish
- **Minimal What's New**: Stripped the dialog down to bare essentials — gradient accent bar, staggered icon list, and a gradient "Got it" button. Made for the scroll, not the slideshow.
- **Removed Dead Props**: Cleaned up unused slide-navigation props from the What's New component — less code, less debt.

### Subtitle Experience
- **Full Subtitle Overhaul (merged)**: Font size & vertical position controls, OTT-style (Netflix/Prime) option, style selection (default/clean), redesigned inline sync panel with compact single-row nudge bar, removed floating HUD pill.

### Watch Together
- **Real Names**: Participants now show actual profile names instead of "Guest 1/2". Host gets a `(Host)` badge. Join/leave notifications with 4s auto-dismiss.

### Delete Fixes
- **Delete That Actually Works**: Stops WebTorrent before deleting (fixes Windows file locking), deletes entire torrent directory, removes DB record only on success. Fixed race condition crash from concurrent `torrent.destroy()` calls.

***

# MyCinema v1.29.2

Polished update experience and a cleaner What's New dialog.

### UI & UX Polish
- **Compact Update Button**: The update button in the sidebar is now smaller, shows text labels (Update / % / Install), and uses cleaner status indicators — no more guessing what state your update is in.
- **Professional Update Cards**: Expanded update panels (available, downloading, ready) are redesigned with a subtle, professional look — clear status, version info, and a single action button.
- **Simpler What's New Dialog**: Replaced the full-screen cinematic onboarding with a compact modal that groups changes into Fixed / Improved / New categories for faster reading.

***

# MyCinema v1.29.0

Deep dive into movies and series with seamless external web integration.

### Web Integrations
- **Moctale Reviews & Google Search**: Instantly look up titles on Moctale or Google without ever leaving the app. Links open in a sleek, native popup window.
- **Smart Navigation**: Enjoy a lightning-fast, glassmorphic back button that dynamically appears when navigating within the popup, fully supporting Single Page Applications (SPAs).
- **Focus Mode**: The main app background smoothly dims and blurs when a popup is active, completely preventing accidental clicks behind the active window.

### Security & Privacy
- **Sandboxed Web Views**: External websites (Moctale/Google) load inside an isolated, secure context without access to node internals or the app's file system, protecting your local data.

***

# MyCinema v1.28.2

Patch release introducing smart caching and local persistence for movie and series vibe keywords.

### Performance & Caching
- **Persistent Local Keywords**: TMDB keywords for local library items are now saved directly to the database, ensuring they are instantly available across app restarts.
- **Smart Memory Caching**: Keywords for trending and watchlist items are now bound directly to the UI cards, instantly loading when you revisit them in the same session without hitting the API again.
- **Optimized API Usage**: Reduced unnecessary network calls to TMDB by intelligently skipping fetches when keyword data is already cached in memory or storage.

***

# MyCinema v1.28.1

Patch release focused on more accurate metadata tags and smoother transitions in the detail screen.

### UI & UX Polish
- **Better Vibe Tags**: TMDB keyword tags are now loaded seamlessly from cache, removing jumpy text placeholders.
- **Accurate Ratings**: Correctly relabeled the detail screen's movie and series ratings from IMDb to TMDB.
- **Trending Keyword Fix**: Fixed a bug where TMDB keywords weren't fetched when opening a movie or series directly from the Trending sections.

***

# MyCinema v1.28.0

Minor release focused on player stability, audio enhancements, and simpler onboarding.

### Player Experience
- **Overhauled Video Player**: Completely refactored the video player component for better performance, smoother playback, and cleaner code architecture.
- **Intro Skip**: Added support for automatically skipping TV show intros with a single click.
- **Audio Boost**: Integrated a new audio boost feature allowing users to increase volume for quiet videos natively.

### UI & UX Polish
- **Feature Guides**: Added interactive UI guides (`FeatureGuides.tsx`) to help users discover new features naturally.
- **Simplified What's New**: Replaced the cinematic onboarding slides with a clean, simple, and direct WhatsApp-style "What's New" modal dialog.

***

# MyCinema v1.27.0

Minor release focused on user personalization and premium visual upgrades across the app.

### Personalization
- **User Profile Avatars**: Added the ability to choose and display a custom profile picture in Settings and the Sidebar.

### UI & UX Polish
- **Premium Interface Upgrades**: Redesigned the Settings, Downloads, and History pages with modern glassmorphism, dynamic gradients, and refined layouts.
- **High-Resolution Artwork**: The Detail screen now utilizes higher-resolution backdrop images (1280px) for a more cinematic and immersive look.

***
# MyCinema v1.26.1

Patch release focused on fixing external audio playback rate issues, unsupported codec audio track selection, and removing the intrusive fullscreen helper tooltip.

### Video Player Experience
- **Preserved Playback Speed**: Fixed an issue where the audio playback rate would reset to normal (1.0x) speed whenever external audio tracks reloaded or seeked.
- **Better Codec Handling**: Fixed audio track selection state issues that occurred when attempting to play tracks with unsupported codecs.

### UI & UX Polish
- **Removed Intrusive Tooltip**: Removed the fullscreen helper tooltip that popped up persistently across empty spaces of the application window.

***

# MyCinema v1.26.0

Minor release focused on basic ux improvemnt. 

- **Double click to toggle fullscreen**: double click on non-content are to enter/exit full screen.
- **Compact Content Overview**: compact content overview in detailscreen page, with implementation of 'read more' button to see more.
- **Redesigned Detailscreen Page**: redesigned the detailscreen page, improved how season selection ui, download the each episode, and primary and secondary action button.


***

# MyCinema v1.25.3

Patch release focused on making putting in fullscreen and exit from fullscreen seamless.

### Visibility
- **Persistent controls**: Persistent close, minimise, maximise and fullscreen buttons.

***

# MyCinema v1.25.2

Patch release focused on making title artwork fast, cached, and consistent across Home and detail pages.

### Title Artwork
- **Persistent Title Logos**: TMDB title logos are now saved locally, so reopening MyCinema no longer repeats the same slow artwork lookup.
- **Detail Screen Logos**: Movie and series detail pages now fetch and show the same official TMDB title art used by the hero carousel.
- **Readable While Loading**: Detail pages keep the written title visible while missing logo artwork resolves in the background.

### Reliability
- **Shared Logo Cache**: Hero, detail, and trending title artwork now reuse the same cache path instead of creating separate lookup behavior.
- **Correct Local Image Types**: Cached SVG and GIF logo assets are served as images, not as fallback video content.
- **Fewer Repeat Requests**: Titles without TMDB logo art are cached briefly, avoiding repeated slow network checks for the same title.

### Security & Privacy
- **Scoped Artwork Serving**: Cached artwork stays under the existing app user-data path and is served through the same safe local media protocol.
- **Validated Logo Lookups**: Logo requests still accept only a movie or series type plus a TMDB ID through the main-process boundary.

***

# MyCinema v1.25.1

Patch release focused on calmer fullscreen controls and more cinematic hero titles.

### Fullscreen Experience
- **One Reveal Per Visit**: The fullscreen control now appears only once when the pointer reaches the top center, instead of repeatedly popping out while the pointer stays there.
- **Stays Under The Cursor**: Once revealed, the fullscreen control remains visible while the pointer is over the top edge or the control itself.

### Hero Carousel
- **TMDB Title Logos First**: Continue Watching hero titles now use TMDB logo artwork whenever it is available.
- **Readable Fallback Titles**: Written movie and series titles appear only when TMDB has no logo or the logo image cannot load.
- **Cached Logo Lookups**: Title-logo results are cached so the carousel does not repeatedly request the same artwork.

### Security & Privacy
- **Scoped Logo Requests**: The new title-logo lookup accepts only a validated movie or series type plus a TMDB ID through the existing main-process boundary.

***

# MyCinema v1.25.0

Feature release focused on making the path from finding a title to watching it feel immediate.

### Home & Discovery
- **Continue Watching Leads Home**: Home now opens around titles already in progress, while recently added movies and series stay close behind.
- **One Search Across MyCinema**: Home search now combines local library, Watchlist, and online results so users do not need to search separate screens.
- **Folder Setup Where It Matters**: New libraries can add a media folder directly from Home instead of discovering the option later in Settings.
- **Clearer Content Sections**: Recently added and trending rails now say exactly whether they contain movies, series, global titles, or India trends.

### Downloads & Playback
- **Play While Downloading**: Active torrent downloads can open in the player before the file has finished downloading.
- **Detail Page Command Center**: Title details now show the right action for the current state, including Download Best, Choose Source, download progress, and Play While Downloading.
- **Downloads Stay Visible**: A compact global tray keeps active, paused, and failed downloads visible outside the Downloads screen, with a close action when it is not needed.
- **Useful Downloads Dashboard**: The Downloads screen now shows queue status, storage, completed items, failures, and a meaningful empty state.

### Library & History
- **Faster Library Browsing**: Movies, Series, and Videos now have compact search, filter, and sort controls for larger collections.
- **Real Viewing History**: History now includes titles that were started or completed instead of duplicating only Continue Watching.
- **Cleaner Watchlist Focus**: Duplicate search controls were removed so discovery starts from the unified Home search.

### Reliability & Polish
- **Removed Downloads Disappear Promptly**: Deleting a download now refreshes download indicators across Home and other screens.
- **Torrent Audio Starts Correctly**: Play While Downloading now resets the player to the torrent video's native audio track when playback begins.
- **Calmer Fullscreen Exit Control**: The top-edge fullscreen control waits for intentional pointer dwell and no longer keeps appearing during normal playback.
- **Sidebar Brand Stays Visible**: The MyCinema name no longer gets clipped in the expanded sidebar.

### Security & Privacy
- **Active Download Streams Only**: Play While Downloading resolves an active download ID in the main process instead of accepting arbitrary renderer file paths.
- **Folder Access Remains Explicit**: The new Home setup action still uses the existing folder picker, so MyCinema scans only the media folder the user selects.

### Developer & Release Workflow
- **Documented Delivery Handoff**: The repository now documents the implementation-to-release workflow and its gate-by-gate handoff.

***

# MyCinema v1.24.0

Feature release focused on smoother fullscreen control, a tighter Watchlist, and cleaner download-source cancellation.

### Fullscreen Experience
- **Top-Center Fullscreen Control**: The fullscreen exit control now appears from the top center when the pointer reaches the top edge, matching familiar streaming and browser patterns.
- **Faster Exit Feedback**: The fullscreen control reveals more quickly and hides after use so switching fullscreen modes no longer shows the opposite action immediately under the cursor.
- **Cleaner Profile Chrome**: Premium labels were removed from the sidebar and settings profile area so the account block feels quieter and less promotional.

### Watchlist & Typography
- **Compact Watchlist Layout**: Watchlist search, category rows, and saved-title cards now use less empty space while keeping poster art visible.
- **No Cropped Cards**: Compact horizontal rows now keep enough vertical padding for badges and hover states, so ratings and poster tops are not clipped.
- **Cleaner Category Headers**: Saved-list headers no longer repeat the same bookmark icon for every category, making custom lists easier to scan.
- **Poppins App Font**: The renderer now loads Poppins locally and applies it across the app, including controls, subtitles, and player overlays.

### Download Source Reliability
- **Canceled Searches Really Stop**: Closing a movie detail screen or download-source panel now cancels the active source search instead of letting provider lookups continue in the background.
- **Abort-Aware Provider Timeouts**: Torrent-source providers now abort their in-flight network work when a search is canceled or times out.
- **Quieter DNS Fallbacks**: DNS fallback logs are hidden during normal use and only appear when `MYCINEMA_DEBUG_DNS=1` is enabled.

### Security & Privacy
- **Scoped Source Search IPC**: Torrent-source progress is tied to the active request ID, and stale or canceled source results are ignored instead of updating closed screens.
- **Network Work Ends On Cancel**: DNS fallback and HTTPS helper paths now honor cancellation signals so abandoned searches stop touching external providers.

***

# MyCinema v1.23.1

Patch release focused on making downloaded series subtitles follow every episode correctly.

### Series Subtitles
- **Whole-Series Subtitle Downloads**: Downloading an online subtitle for one series episode now checks the rest of the local series and downloads matching subtitles where available.
- **Correct Episode Loading**: Changing episodes now loads that episode's own downloaded subtitle instead of reusing the previous or last episode's subtitle.
- **Visible Download Progress**: The player now shows series subtitle progress while episodes are checked, downloaded, skipped, or missing.

### Reliability
- **Episode-Safe Subtitle Matching**: External subtitle lookup rejects mismatched episode sidecars and keeps OpenSubtitles downloads tied to the video basename they were saved for.
- **Source-Specific Subtitle Cache**: Converted subtitle files are cached by their real subtitle path, preventing `External SRT` from pointing at another episode's cached cues.

### Security & Privacy
- **Scoped Subtitle File Use**: Subtitle matching remains local and safe-path gated, with downloaded OpenSubtitles sidecars restricted to their matching episode filename.

***

# MyCinema v1.23.0

Feature release focused on smarter episode skipping, calmer player controls, and a safer signed-release path.

### Smart Episode Skipping
- **Intro, Recap, And Credits Detection**: Series episodes can now load skip ranges from TheIntroDB, IntroDB, or embedded local chapters.
- **Auto Skip For Intros And Credits**: The player can automatically jump past intros and credits while keeping recaps as a manual viewer choice.
- **Timeline Segment Markers**: Detected intro, recap, and credits sections now appear as subtle markers on the playback bar.

### Player Experience
- **OTT-Style Skip Controls**: Skip prompts now use compact bottom-right `Watch` and `Skip` actions instead of heavy centered dialogs.
- **Smoother Auto Skip Feedback**: Automatic skips use a short progress wipe and tiny confirmation receipt so the transition feels intentional.
- **Quieter Recap Prompting**: Recap controls appear briefly near the start of a recap, then get out of the way if ignored.
- **Cleaner Watch Together Controls**: Push-to-talk controls are more compact, and guests are guarded from locally overriding host playback.

### Release & Installation
- **Signed-Ready Release Workflow**: Public Windows packaging now has a signed path plus an explicit owner-approved unsigned fallback.
- **Signature Verification Script**: Signed release packaging can now check the installer and unpacked app executable signatures before publishing.
- **Safer Install Guidance**: Installation docs now direct users to official GitHub releases and explain Windows publisher warnings more clearly.

### Security & Privacy
- **Scoped Skip Metadata Lookups**: Intro and credits lookups use episode identifiers, while local chapter fallback stays behind safe file-path checks.
- **Credential Handling Stays External**: GitHub tokens and code-signing certificate secrets remain environment variables and are not stored in the repo.

***

# MyCinema v1.22.3

Patch release focused on reducing UI lag while keeping player enhancements sharp and responsive.

### Player Experience
- **Stackable Visual Enhancements**: FPS Boost, AI Sharpness, and AI Vibrance can now stay enabled together instead of one mode turning another off.
- **Sharper AI Sharpness**: Sharpness now renders at full quality when quality boosts are active, samples the current frame directly, and uses a stronger edge pass so the toggle is visibly effective.
- **Less Intrusive Buffering UI**: The buffering spinner now waits briefly before appearing, preventing tiny playback hiccups from flashing a loading indicator over the movie.
- **Fullscreen Exit Fix**: The player fullscreen/minimize button now exits the active fullscreen state in one click instead of sometimes requiring a second press.

### Performance & Responsiveness
- **Lighter Home Rendering**: Home snapshots are written after a short debounce, reducing repeated storage work during rapid row updates.
- **Lean Artwork Loading**: Hero and card images now use smaller TMDB sizes and lazy/async loading for offscreen artwork.
- **Calmer Video Rails**: Video clip previews now load metadata instead of preloading full video content in browsing views.
- **Throttled Seek Preview Work**: Seek thumbnail generation is capped so preview requests cannot pile up too aggressively.

### Library Reliability
- **Debounced Library Refreshes**: Folder scans now batch library-updated notifications instead of broadcasting after every processed file.
- **Cleaner Missing-File Pruning**: Missing local files are pruned during scanner work instead of every library read, keeping normal browsing calls lighter.

### Security & Privacy
- **Local File Work Stays Scoped**: Library pruning and seek-preview generation remain local main-process work, with preview generation limited to a small number of concurrent jobs.

***

# MyCinema v1.22.2

Patch release focused on making the in-app What's New experience accurately describe the latest release.

### What's New Popup
- **Accurate Release Story**: The first-launch popup now lists the actual v1.22 changes and v1.22.1 performance-release work instead of generic launch copy.
- **Real User-Facing Sections**: Slides now cover share links, Watch Together talk flow, source and download responsiveness, safety fixes, and player polish.
- **New Release Marker**: The popup version is now `1.22.2`, so users who already saw v1.22.1 will see the corrected release notes once.

### Release Integrity
- **Version Alignment**: Package metadata, lockfile metadata, release notes, and the in-app release key now all point to v1.22.2.
- **Experiment Branch Still Excluded**: This release continues from `master` and does not merge the separate experiment/watch-party branch.

***

# MyCinema v1.22.1

Patch release that ships the performance-improvement build as a new version after v1.22.0, keeping the experimental Watch Party branch out of this release.

### Release Focus
- **Performance Branch Release**: Merged the performance-improvement branch into `master` and released it as the new v1.22.1 build.
- **Watch Together Voice Polish**: Includes the push-to-talk Watch Together flow, isolated two-client dev profiles, and conversation pause/resume behavior from the performance branch.
- **Player & Source Responsiveness**: Ships the unified AI enhancement renderer, richer audio boost controls, throttled source progress updates, and safer media cleanup in the packaged build.

***

# MyCinema v1.22.0

Feature release focused on shareable MyCinema links, exact source handoff, smarter local libraries, seek previews, and sturdier download controls.

### Sharing & Deep Links
- **MyCinema Share Links**: Movie and series detail pages now create share links with WhatsApp, Telegram, copy-link, and copy-message actions.
- **Desktop Deep-Link Opening**: The app now registers the `mycinema://` protocol so shared movie and series links can open directly in MyCinema.
- **Exact Source Handoff**: Shared links can carry the selected source metadata, letting the receiver open the same title with the shared source pinned at the top while fresh providers refresh.
- **Public Share Worker**: Added a Cloudflare Worker share page with Open Graph metadata, poster/backdrop previews, favicon branding, and an app handoff button.

### Downloads & Source Picking
- **Share Exact Download Mirror**: Download history can now share the exact magnet/source used for a title when TMDB context is available.
- **Season Pack Filtering**: Download and detail source panels now separate season packs from episode results and add a dedicated season-pack selector.
- **Hindi Source Signals**: Source search has stronger Hindi and dual-audio detection, Hindi provider coverage, and visible Hindi result counts in the Download panel.
- **More Provider Coverage**: Source discovery adds or strengthens Torrentio Hindi, Torrentio Dual Audio, Annatar, Comet, Jackettio, Shluflix, Peerflix, Stremify, Nyaa, TorrentGalaxy, LimeTorrents, GloTorrents, 1337x Hindi, and BTDig paths.
- **Pause/Resume Stability**: Download pause and resume now use pending-state guards so stale progress events do not immediately flip the UI back.

### Player & Local Library
- **Watch Together Push-To-Talk**: Watch Together rooms now support microphone-based push-to-talk that pauses the movie while someone speaks, shares the speaker state, and resumes playback after the conversation pause.
- **Unified AI Enhancement Renderer**: FPS boost, sharpness, and vibrance now share one WebGL enhancement renderer with safer canvas cleanup and native-video fallback behavior.
- **Richer Audio Boost Profiles**: Audio Boost now includes Auto, Dialogue, Night, Laptop, and Cinema profiles with intensity controls for clearer voice and loudness tuning.
- **Seek Thumbnail Preview**: Hovering the playback progress bar now asks the main process for cached ffmpeg thumbnails instead of loading a second hidden video preview.
- **Videos Stay Videos**: The scanner now classifies personal clips, recordings, lectures, short files, and other non-release media as Videos instead of forcing them into Movies.
- **Metadata Refresh Fixes**: Rescans can refresh changed titles, types, series fields, TMDB IDs, and stale cached poster matches instead of only filling duration.
- **Backup Restore Coverage**: Backup import now accepts saved local `video` items in watchlist and favorites data.

### Home & Detail Polish
- **Separate India Rails**: Home now has separate India movie and India series rows, each backed by type-specific cache snapshots.
- **Fresher India OTT Discovery**: India trending now uses a stricter recent OTT window, origin-country filtering, and popularity sorting for movies and series separately.
- **Detail Vibe Tags**: Detail pages now derive concise vibe tags from genre, title, tagline, and overview context instead of only listing raw genres.
- **External Title Handling**: Shared or TMDB-backed external titles can open details, trailers, source search, watchlist, and favorite actions without requiring a local file.

### Security & Privacy
- **Validated Share Payloads**: Deep links validate media type, TMDB ID, and magnet-based source payloads before opening shared source data.
- **Safe Share Rendering**: The share Worker escapes rendered metadata, keeps TMDB access server-side through a Worker secret, and avoids putting the API key in shared URLs.
- **Scoped Seek Preview IPC**: Seek thumbnails use the existing safe-path check before ffmpeg touches local files.
- **Cleaner Torrent Shutdown**: Quit handling clears torrent progress timers, paused IDs, active torrents, and the WebTorrent client to reduce shutdown noise.
- **Expected Close-Abort Handling**: Known Electron close-abort errors from pending async work are logged as expected shutdown events instead of crashing the main process.

### Developer & Release
- **Two-Client Watch Party Dev Scripts**: Added separate host and guest development scripts with isolated temporary profiles for local Watch Together testing.
- **Immersive What's New Onboarding**: The release popup now uses a dedicated full-screen onboarding component with slide navigation, keyboard controls, and v1.22 messaging.
- **Protocol Packaging**: Windows builds now declare the MyCinema Link protocol in `electron-builder.yml`.
- **Share Worker Project**: Added a deployable `share-worker` project with Worker code, Wrangler config, and setup notes for the share domain.
- **Local Worker Temp Ignore**: Local `.wrangler` output is ignored so deploy cache files do not enter release commits.

***

# MyCinema v1.21.0

Feature release focused on faster source discovery, a warmer home startup, and more reliable playback controls.

### Source Discovery
- **Progressive Source Search**: Download and detail-page source panels now update as providers finish instead of waiting for every torrent source to complete.
- **Broader Provider Coverage**: Source search now checks YTS or EZTV, Torrentio, MediaFusion, KnightCrawler, 1337x, APIBay, SolidTorrents, and Bitsearch with shared filtering and de-duplication.
- **Cached Source Results**: Recent source results can appear immediately while the app refreshes providers in the background.

### Home & Discovery
- **Instant Home Snapshot**: Home restores the last populated continue-watching, recent, trending, and featured rows from local storage while fresh data loads.
- **Scrollable Trending Rails**: Trending This Week and Trending in India now use horizontal rails so more titles remain browsable without crowding the page.
- **Stronger India Trending**: India discovery now mixes watchable movies and series, regional signals, daily trending, title logos, and stale cache fallback.

### Playback & Downloads
- **Safer Boost Rendering**: FPS and quality boost canvases only take over when they are actively rendering, so native video remains visible on render failures.
- **Cleaner Audio Track Startup**: Embedded audio loading waits for video metadata and keeps native and external tracks labeled more consistently.
- **Better Download Names**: Downloads preserve the selected source title, display added-time ordering, and show paused or pending states more clearly.

### Security & Privacy
- **Scoped IPC Listeners**: Library and torrent-source progress listeners now return cleanup callbacks so pages can unsubscribe without clearing unrelated listeners.
- **Network Timeout Guardrails**: TMDB and torrent provider requests use explicit timeouts and fallback paths, reducing stuck network work without exposing secrets.
- **Safer Media Ranges**: Local media range requests now reject invalid byte ranges with a proper 416 response instead of attempting unsafe reads.

***

# MyCinema v1.20.0

Feature release focused on more resilient downloads, better source picking, watchlist category flow, and cleaner fullscreen playback.

### Downloads
- **Retry Failed Downloads**: Failed torrent downloads now show a Retry action that clears the failed session and restarts from the saved magnet.
- **Storage Overview**: The Download page now displays free and total space for the MyCinema downloads folder with a refreshable usage bar.
- **Live Search Cache**: Download search now debounces TMDB lookups, reuses recent search results, and avoids clearing the interface with repeated requests.

### Source Selection
- **Health-Based Source Sorting**: Download and detail-page source lists now use shared seed, peer, and quality scoring so healthier sources appear first.
- **Episode Filters**: Series source browsing can now narrow results by season and episode, while season packs remain available separately.
- **Speed Labels**: Source rows now show FAST, GOOD, OK, or SLOW labels based on seed availability.

### Watchlist & Library
- **Save To Category From Details**: Detail pages now let users choose an existing watchlist category or create a new one before saving a title.
- **Watchlist Refresh Fix**: The Watchlist tab refreshes after detail-page changes, so newly saved or removed titles appear without reopening the app.
- **Sharper Remote Artwork**: TMDB posters and cards now request higher-resolution image sizes for cleaner browsing.

### Playback
- **Better Fullscreen Targeting**: The player now requests fullscreen on the player shell, keeping boosted renderers and controls aligned.
- **Aspect-Ratio Contain Fix**: Contain mode now sizes the video surface from the real video aspect ratio instead of stretching every file to the viewport.
- **Subtitle Position Polish**: Subtitles move higher when controls are visible and settle lower when controls are hidden.

### Security & Privacy
- **Safer Torrent Retry Cleanup**: Retrying a failed download destroys any previous active or duplicate torrent instance before restarting it.
- **Tracker Enrichment Without Extra User Data**: Magnets are enriched with public tracker announce URLs for reliability while keeping downloads in the local MyCinema downloads folder.
- **Storage Read Errors Stay Local**: Download storage checks return local status and error text through IPC without exposing paths outside the app UI.

***

# MyCinema v1.19.3

Patch release focused on Watch Together stability and lower TMDB usage on app launch.

### Watch Together
- **Popup Dismissal Fix**: Host Party, Join, copy, disconnect, and room-code input clicks no longer bubble into the video player and close the Watch Together popup.
- **Safer Player Interaction**: Watch party controls now stay isolated from the player click handler that closes other player popups.

### Home Discovery
- **Persistent TMDB Cache**: Trending movies, trending series, India OTT rows, and India OTT provider IDs now cache to disk for 12 hours.
- **Lower Startup Traffic**: Reopening MyCinema from the shortcut reuses fresh cached TMDB lists instead of refetching them every launch.

### Security & Privacy
- **Local Cache Only**: TMDB list caches are stored in the app's local user data folder and refresh automatically after expiry or unreadable cache data.
- **Quota Protection**: Successful discovery responses are reused across restarts to reduce unnecessary TMDB API calls.

***

# MyCinema v1.19.2

Patch release focused on YouTube trailer reliability inside the desktop app.

### Trailer Playback
- **YouTube Error 153 Fix**: Trailer embeds now include a consistent app origin and referrer context to prevent the YouTube player configuration error screen.
- **Stuck Spinner Fix**: YouTube player API calls now keep their natural headers, preventing trailers from loading the correct title while staying stuck at `0:00`.
- **Cleaner Trailer Reloads**: The trailer iframe now remounts when the selected embed URL changes, avoiding stale player state after switching trailers.

### Security & Privacy
- **Scoped Embed Headers**: Only YouTube embed page requests get app `Origin` and `Referer` details; internal playback calls are no longer rewritten.
- **Safe External Fallback**: The existing YouTube button remains the external viewing path when a trailer cannot play in-app.

***

# MyCinema v1.19.0

Feature release focused on user data portability, a unified categorized watchlist, and a more compact settings experience.

### Backup & Restore
- **JSON Backup Export**: Users can export watched folders, watchlist entries, watchlist categories, and favorites to a local JSON backup file.
- **Backup Import**: Import restores saved folders, rescans existing paths, and brings back watchlist items, categories, and favorites after a reset.
- **Local-Only Control**: Backup files are written only to the location selected by the user.

### Unified Watchlist
- **One Watchlist System**: Download-page saved lists now migrate into the main Watchlist tab instead of living separately.
- **Category Rows**: The Watchlist tab now displays saved titles in category-based horizontal rows.
- **Save From Anywhere**: Home search, hero actions, Download search, and Watchlist search all save into the same categorized watchlist.

### Settings Polish
- **Compact Settings Layout**: Settings now uses smaller rows, buttons, folder entries, and headings for easier scanning.
- **Clear Backup Actions**: Import and export controls now use directionally correct icons and clearer status messages.

### Security & Privacy
- **Backup Validation**: Imports verify the MyCinema backup format before changing app data.
- **Path-Aware Restore**: Folder imports skip missing paths safely and report them instead of failing the whole restore.
- **No Media Copying**: Backups store app metadata only; movie and show files remain on the userâ€™s drives.

***

# MyCinema v1.18.0

Focused feature and safety release for immersive fullscreen startup, cleaner source filtering, trailer reliability, and safer download cleanup.

### Immersive App
- **Launch Fullscreen Setting**: MyCinema can now start directly in fullscreen, with the preference saved in app settings.
- **Top-Edge Fullscreen Control**: A compact fullscreen control appears at the top edge when launch fullscreen is enabled.
- **Settings Toggle**: The Settings page now includes an Open in Fullscreen switch so users can change startup behavior without editing files.

### Source Browsing
- **Hindi Audio Filter**: Detail page source results can now be filtered to Hindi-only releases.
- **Season Filters**: Series source results can be narrowed to season packs or a specific season.
- **Seed Health Sorting**: Source results are sorted by seed health, and filtered empty states now explain when no source matches the active filters.

### Security & Privacy
- **Stricter YouTube Embed Posture**: Trailer embeds now use an explicit origin and strict referrer behavior for more predictable browser navigation.
- **Safer Download Cleanup**: Paused download deletion now normalizes paths, narrows file targets, and falls back to matching top-level download folders instead of broad removal.
- **Library Refresh After Delete**: Removing downloaded files refreshes local library entries so stale videos disappear more reliably.

***

# MyCinema v1.17.0 ðŸš€

Focused feature release for faster discovery, smarter trailers, cleaner detail pages, and playback polish.

### ðŸ”Ž Faster Search
- **Live Home Search**: The Home search button now expands into a search bar and shows movie/series results while the user types.
- **Quick Detail Opening**: Search results already carry poster, overview, rating, year, and TMDB ID so detail pages open with useful information immediately.
- **Safer Dismissal**: Clicking outside the search panel now closes it first instead of accidentally opening the hero or a card behind it.

### ðŸŽ¬ Better Detail Pages
- **Title Logos**: Detail pages now prefer official TMDB logo artwork instead of plain text titles when a logo exists.
- **Sharper Posters, Faster Load**: Posters use a high-quality but lighter TMDB image size, improving load time without changing the vertical poster layout.
- **Moctale Shortcut**: Added a Moctale button that opens the matching movie/series page in the browser for public reviews and discussion.
- **Cleaner Badges**: Removed hardcoded 4K and audio labels that were shown on every title.

### â–¶ï¸ Smarter Trailers
- **Season-Aware Trailers**: Series trailers can switch by season from the trailer player.
- **Wrong Video Protection**: Trailer picking now avoids blocked videos, unrelated YouTube results, vertical episode clips, and episode-specific trailers.
- **Faster Trailer Switching**: Trailer results are cached and the old YouTube player is removed immediately while a new season trailer loads.

### ðŸŽ§ Playback Fixes
- **Upside-Down Video Fix**: Corrected boosted rendering paths that could display some videos upside down.
- **Popup Click Fix**: Clicking outside player menus now closes the menu without toggling play/pause.
- **Subtitle Selection Fix**: Fixed a UI glitch where subtitle Off and an external subtitle could both appear selected.
- **Better Audio Boost**: Reworked audio boost into richer profiles with bass, dialogue, air, compression, and limiting.

### ðŸªŸ Release UI
- **Compact What's New Popup**: The first-launch release popup is now smaller, centered, cleaner, and written in plain language.

***

# MyCinema v1.16.0 ðŸš€

Feature release focused on a cinematic Home experience, cleaner update control, and stronger playback polish.

### ðŸŽ¬ Home & Discovery
- **Cinematic Home Hero**: Rebuilt the Home hero into a full-bleed visual experience with tuned image framing and a more polished content layout.
- **Official TMDB Title Logos**: Hero titles now prefer TMDB logo artwork when available instead of plain text headings.
- **India OTT Trending Row**: Added a dedicated trending rail for popular India OTT releases.
- **Richer Continue Watching Cards**: Cards now surface more useful watch details by default while keeping quick actions clean.
- **Smarter Series Grouping**: Series cards now resolve around the most relevant in-progress episode state more consistently.

### ðŸ”„ Update Experience
- **Manual Update Downloads**: New app updates are detected without auto-downloading, giving users explicit control over when downloads begin.
- **Collapsed Sidebar Update Signal**: Even with the sidebar collapsed, users now see a compact update icon that reflects available, downloading, and ready states.
- **Refined What's New Modal**: First launch after installing v1.16.0 now shows a cleaner, more polished release summary modal built specifically for this version.

### ðŸŽ¥ Playback & Rendering
- **Aspect-Aware Boost Renderers**: FPS Boost and Quality Boost renderers now handle contain and cover modes more reliably across canvas sizing changes.
- **Improved External Audio Sync**: External audio tracks re-prime and re-sync more cleanly around seeks, resumes, and playback transitions.
- **Subtitle Refresh Stability**: Subtitle rendering now updates more consistently during active playback.

### ðŸ› ï¸ UI Polish
- **Refined Media Cards**: Poster and library cards now expose stronger visual detail and action clarity.
- **Hero Search Simplification**: The oversized hero search field was reduced to a compact icon treatment to preserve visual space.

***

# MyCinema v1.15.4 ðŸš€

Focused patch release for AI Boost control and player interaction polish.

### ðŸŽ¥ AI Boost
- **Separate Sharpness & Vibrance Controls**: AI Boost now lets users turn sharpness and vibrance on independently for different video situations.
- **Persisted Individual Preferences**: Sharpness and vibrance each save their own setting, with a clean migration from the older combined AI Enhance preference.
- **Shader-Level Control**: The quality renderer now passes separate uniforms for sharpening and vibrance/color processing while preserving the existing enhancement strength.

### ðŸ› ï¸ Player Fixes
- **AI Boost Menu No Longer Toggles Playback**: Opening the AI Boost pop-up or tapping its controls no longer pauses a playing video or starts a paused one.
- **Updated What's New Pop-up**: First launch after installing v1.15.4 shows a one-time summary of these AI Boost and playback improvements.

***

# MyCinema v1.15.3 ðŸš€

Focused patch release for refreshed app branding.

### ðŸŽ¬ Branding
- **New App Logo**: Updated the in-app MyCinema logo to the supplied gradient film-mark artwork.
- **New Windows App Icon**: Regenerated the packaged `.ico` app icon from the same source image for installer, desktop, and taskbar usage.
- **Consistent Release Assets**: Aligned renderer, favicon, and build resource images so the app presents one consistent identity.

***

# MyCinema v1.15.2 ðŸš€

Focused patch release for updater visibility and install reliability.

### ðŸ”„ Auto Update Fixes
- **Visible Update Progress Restored**: The in-app update panel now clearly shows when a new version is available, when it is downloading, and when it is ready to install.
- **Explicit Restart & Install Flow**: Updates no longer silently try to install on app quit. Users now get a clear restart-and-install action after download completes.
- **Safer Update Relaunch**: The install path now avoids getting blocked by unrelated quit prompts during the final restart step.

***

# MyCinema v1.15.1 ðŸš€

A massive performance and feature update focused on playback fidelity and system integration.

### ðŸ“‚ Native System Integration
- **External Playback Support**: You can now open any video file directly with MyCinema from your File Explorer. The app handles single-instance locking and transitions seamlessly to the player.
- **Smart Path Guard**: Improved security whitelisting for external files and ad-hoc media loading.

### ðŸŽ¥ AI & Hardware Enhancements
- **FPS Boost & AI Enhance**: Experience smoother motion and sharper details with integrated real-time frame interpolation and quality boost renderers.
- **GPU-Accelerated Audio**: Faster and smoother playback for videos with external audio tracks using D3D11 hardware acceleration.

### ðŸ•’ Pro Subtitle Suite
- **Online Subtitle Search**: Directly search and download subtitles from OpenSubtitles within the player interface.
- **Precise Subtitle Sync**: New timing controls to fix out-of-sync subtitles with millisecond precision (Â±ms).

### ðŸ› ï¸ Performance & Maintenance
- **Chunked Media Protocol**: Optimized 5MB chunk-based streaming for zero-lag seeking and improved I/O performance.
- **Library Auto-Pruning**: Automatically cleans up library entries for files that have been moved or deleted from your system.
- **Hindi Content Detection**: Improved heuristics for detecting and tagging Hindi language content in the library.

***

# MyCinema v1.14.0 ðŸš€

A massive update introducing collaborative watching, real-time trends, and high-fidelity audio processing.

### ðŸ¤ Watch Together (BETA)
- **Synchronized Playback**: Host a room and invite friends to watch the same video in perfect sync. Controls (play/pause/seek) are shared across all participants in real-time.
- **Room Discovery**: Simple room ID system for quick connections without complex setup.

### ðŸŽ¥ Enhanced YouTube & Media Engine
- **YouTube Deep Linking**: Integrated native URI schemes to automatically open and resume YouTube content in the official application.
- **Audio Boost Engine**: Professional-grade Web Audio API implementation with Bass Boost, Clarity Filters, and Dynamic Compression for a cinematic soundstage.

### ðŸ“ˆ Smart Dashboard & Trends
- **TMDB Integration**: The Home screen now features real-time "Trending This Week" sections for both Movies and Web Series.
- **Rich Metadata**: High-fidelity posters, ratings, and genre tags automatically fetched for your entire library.

### ðŸ•’ Pro Navigation
- **Subtitle Sync**: Added precise timing controls (Â±ms) to fix out-of-sync subtitles on the fly.
- **Online Subtitle Search**: Directly search and download subtitles from OpenSubtitles within the player.

***

# MyCinema v1.13.1 ðŸš€

- **Magnet Discovery Fixed**: Restored stable magnet fetching logic for high reliability.
- **Download Stability**: Enabled DHT for faster peer discovery and improved download speeds.

***

# MyCinema v1.6.0 ðŸš€

A monumental update that introduces true P2P downloading capabilities, completely overhauls the security model, and levels up the cinematic experience.

### ðŸŒŸ Features
- **P2P Download Engine**: Integrated WebTorrent with a beautiful side-panel UI for searching, streaming, and downloading movies and TV series effortlessly. Includes a brand-new introductory Grand Showcase tour.
- **Advanced Torrent Aggregation**: Dynamic search and filtering for High-Def releases across multiple high-performance trackers (YTS, EZTV) with node-based DNS-over-HTTPS fallback to bypass ISP blocks.
- **Persistent Download Management**: Your active, paused, and failed downloads are beautifully tracked and persist across app restarts automatically.

### ðŸ›¡ï¸ Security & Privacy Audit
- **Strict Protocol Containment**: Removed `bypassCSP` loopholes from custom media protocols to completely mitigate cross-site scripting (XSS) risks.
- **Path Traversal Protection**: Implemented rigorous whitelisting for all renderer-to-main file handlers, strictly limiting read access to user-selected libraries and application paths.
- **Safe External Links**: Validated and secured UI external links to prevent `javascript:` or `file:` URL payloads.
- **Local Network Obfuscation**: Disabled DHT and LSD in the WebTorrent configuration by default. Your IP and local network activity are completely hidden during downloads.
- **Optimized P2P Connections**: Reduced router overload by capping WebTorrent conns while injecting high-speed public trackers to maximize speed.

***

# MyCinema v1.5.0 ðŸš€

A major update that brings an all-new metadata backend, massive reliability fixes, and enhanced hardware control.

### ðŸŒŸ Features
- **TMDB Migration**: Transitioned the primary metadata provider to TMDB (The Movie Database) for more reliable, accurate, and high-quality artwork and synopses.
- **Headphone Control & Navigation**: Full integration with the MediaSession API to support play/pause from bluetooth headsets/media buttons.
- **Detail Screen Navigation**: Quick exit from the Cinematic Detail Screen utilizing standard mouse back/forward buttons.

### ðŸ› ï¸ Improvements & Fixes
- **Flawless Thumbnails**: Resolved tricky Chromium caching race conditions that blocked image rendering. Now every video securely generates a preview snapshot without silently failing.
- **Real-Time Video Scrubbing**: Removed CSS translation lag, delivering instant 1:1 timeline scrubbing while dragging the seekbar.

***

# MyCinema v1.4.0 ðŸš€

A major update bringing a cinematic experience to your desktop.

### ðŸŒŸ Features
- **Cinematic Detail Screen**: Immersive backdrop gradients, glassmorphism, and full series episode management.
- **Redesigned Video Player**: Premium side panel for audio/subtitle selection and modernized controls.
- **Intelligent Navigation**: Context-aware clicks (Detail Screen for discovery, Direct Play for resume).
- **Pro Player Controls**: Precise 0.10x speed increments, 5X fast-forward, and remapped shortcuts.
- **Mouse Navigation**: Added support for mouse "back" buttons to quickly exit the player.

### ðŸ› ï¸ Improvements & Fixes
- **ISP-Agnostic Metadata**: Integrated DNS-over-HTTPS (DoH) to bypass ISP filtering.
- **Ultra-Fast Library**: Enhanced 3-layer caching (Database, Metadata Sidecar, Disk Image) for instant loading.
- **Smart Scanner**: Improved heuristics for movie sequel detection and series identification.
- **UI Refinements**: Fixed home screen cropping, improved blur effects, and "genzy" finish-time estimates.
- **Aspect Ratio Magic**: Robust `object-fit` logic ensuring perfect playback for all content formats.

### ðŸ§¹ Maintenance
- Added "Clear Data" utility to reset application state.
- Codebase cleanup and removal of legacy components.

