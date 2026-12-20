/* ==========================================================================
   iPod Classic — Vanilla JS Music Player
   Sections:
   1. STATE
   2. STORAGE
   3. AUDIO ENGINE & MEDIA SESSION
   4. LIBRARY LOADER & ID3
   5. UI SCREENS & NAVIGATION
   6. WHEEL INPUT & KEYBOARD
   7. PWA REGISTRATION & INIT
   ========================================================================== */

(() => {
  'use strict';

  // ========================================================================
  // 1. STATE
  // ========================================================================
  const STORAGE_KEY = 'ipod_classic_state_v1';
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('');

  const state = {
    library: [],
    trackMap: new Map(),
    queue: [],
    queueIndex: -1,
    isPlaying: false,
    shuffle: false,
    loop: 'off', // 'off' | 'all' | 'one'
    volume: 0.8,
    theme: 'classic-white',
    favorites: new Set(),
    playlists: [], // [{ id, name, tracks: [trackId] }]
    menuStack: [],
    scrubbing: false,
    volumeTimer: null,
    toastTimer: null,
    wheelLetterIdx: 0,
    searchQuery: '',
    hasUserGesture: false,
    coverCache: new Map(),
  };

  // DOM References
  const dom = {
    statusTitle: document.getElementById('statusTitle'),
    statusPlayIcon: document.getElementById('statusPlayIcon'),
    screenViewport: document.getElementById('screenViewport'),
    screenToast: document.getElementById('screenToast'),
    clickWheel: document.getElementById('clickWheel'),
    btnMenu: document.getElementById('btnMenu'),
    btnNext: document.getElementById('btnNext'),
    btnPrev: document.getElementById('btnPrev'),
    btnPlay: document.getElementById('btnPlay'),
    btnCenter: document.getElementById('btnCenter'),
    waShuffle: document.getElementById('waShuffle'),
    waLoop: document.getElementById('waLoop'),
    waFav: document.getElementById('waFav'),
    waAddPlaylist: document.getElementById('waAddPlaylist'),
    desktopList: document.getElementById('desktopLibraryList'),
    desktopSearch: document.getElementById('desktopSearchInput'),
    libraryCount: document.getElementById('libraryCount'),
  };

  // ========================================================================
  // 2. STORAGE
  // ========================================================================
  function loadStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.favorites)) {
        state.favorites = new Set(parsed.favorites);
      }
      if (Array.isArray(parsed.playlists)) {
        state.playlists = parsed.playlists;
      }
      if (typeof parsed.volume === 'number') {
        state.volume = Math.min(1, Math.max(0, parsed.volume));
      }
      if (typeof parsed.shuffle === 'boolean') {
        state.shuffle = parsed.shuffle;
      }
      if (['off', 'all', 'one'].includes(parsed.loop)) {
        state.loop = parsed.loop;
      }
      if (['classic-white', 'black', 'dark-mode'].includes(parsed.theme)) {
        state.theme = parsed.theme;
      }
      return parsed;
    } catch {
      return {};
    }
  }

  function saveStorage() {
    try {
      const currentTrack = getCurrentTrack();
      const payload = {
        favorites: Array.from(state.favorites),
        playlists: state.playlists,
        volume: state.volume,
        shuffle: state.shuffle,
        loop: state.loop,
        theme: state.theme,
        lastTrackId: currentTrack ? currentTrack.id : null,
        lastPosition: audio.currentTime || 0,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }

  function applyTheme(theme) {
    state.theme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.content = theme === 'classic-white' ? '#e6e8ec' : '#181a1f';
    }
    saveStorage();
  }

  // ========================================================================
  // 3. AUDIO ENGINE & MEDIA SESSION
  // ========================================================================
  const audio = new Audio();
  audio.preload = 'metadata';
  audio.volume = state.volume;

  let audioCtx = null;
  function playWheelClick() {
    try {
      if (!audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (Ctx) audioCtx = new Ctx();
      }
      if (!audioCtx || audioCtx.state === 'suspended') return;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1100, audioCtx.currentTime);
      gain.gain.setValueAtTime(0.03, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.018);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.02);
    } catch {
      // Ignore Web Audio errors
    }
    if (navigator.vibrate) {
      navigator.vibrate(5);
    }
  }

  function showToast(msg, duration = 2400) {
    dom.screenToast.textContent = msg;
    dom.screenToast.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      dom.screenToast.hidden = true;
    }, duration);
  }

  function getCurrentTrack() {
    if (state.queueIndex < 0 || state.queueIndex >= state.queue.length) return null;
    return state.trackMap.get(state.queue[state.queueIndex]) || null;
  }

  function loadTrackAt(index, autoplay = true) {
    if (state.queue.length === 0) return;
    const wrapped = ((index % state.queue.length) + state.queue.length) % state.queue.length;
    state.queueIndex = wrapped;
    const track = getCurrentTrack();
    if (!track) return;

    audio.src = encodeTrackUrl(track.file);
    audio.load();
    readID3Cover(track);
    updateMediaSession(track);
    renderDesktopLibraryHighlight();
    refreshNowPlayingUI();
    saveStorage();

    if (autoplay && state.hasUserGesture) {
      audio.play().catch(() => {
        // Autoplay blocked or file error handled by audio error event
      });
    }
  }

  function playQueue(trackIds, startIndex = 0) {
    if (!trackIds || trackIds.length === 0) {
      showToast('No tracks to play');
      return;
    }
    state.hasUserGesture = true;
    state.queue = [...trackIds];
    if (state.shuffle) {
      const startId = state.queue[startIndex];
      const rest = state.queue.filter((_, i) => i !== startIndex);
      for (let i = rest.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [rest[i], rest[j]] = [rest[j], rest[i]];
      }
      state.queue = [startId, ...rest];
      loadTrackAt(0, true);
    } else {
      loadTrackAt(startIndex, true);
    }
    openNowPlaying();
  }

  function togglePlayPause() {
    state.hasUserGesture = true;
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    if (!audio.src && state.library.length > 0) {
      playQueue(state.library.map(t => t.id), 0);
      return;
    }
    if (audio.paused) {
      audio.play().catch(() => showToast("Can't play this file"));
    } else {
      audio.pause();
    }
  }

  function nextTrack(fromEnded = false) {
    if (state.queue.length === 0) return;
    if (fromEnded && state.loop === 'one') {
      audio.currentTime = 0;
      audio.play().catch(() => {});
      return;
    }
    if (state.shuffle && state.queue.length > 1) {
      let nextIdx;
      do {
        nextIdx = Math.floor(Math.random() * state.queue.length);
      } while (nextIdx === state.queueIndex);
      loadTrackAt(nextIdx, true);
      return;
    }
    const nextIdx = state.queueIndex + 1;
    if (nextIdx >= state.queue.length) {
      if (state.loop === 'all') {
        loadTrackAt(0, true);
      } else if (fromEnded) {
        state.isPlaying = false;
        updateStatusBar();
      } else {
        loadTrackAt(0, true);
      }
    } else {
      loadTrackAt(nextIdx, true);
    }
  }

  function prevTrack() {
    if (state.queue.length === 0) return;
    if (audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }
    const prevIdx = state.queueIndex - 1;
    if (prevIdx < 0) {
      loadTrackAt(state.queue.length - 1, true);
    } else {
      loadTrackAt(prevIdx, true);
    }
  }

  function setVolume(val) {
    state.volume = Math.min(1, Math.max(0, val));
    audio.volume = state.volume;
    saveStorage();
    const volWrap = document.getElementById('npVolumeWrap');
    const volFill = document.getElementById('npVolumeFill');
    if (volWrap && volFill) {
      volFill.style.width = `${Math.round(state.volume * 100)}%`;
      volWrap.classList.add('visible');
      clearTimeout(state.volumeTimer);
      state.volumeTimer = setTimeout(() => volWrap.classList.remove('visible'), 1500);
    }
  }

  function toggleShuffle() {
    state.shuffle = !state.shuffle;
    saveStorage();
    showToast(`Shuffle: ${state.shuffle ? 'On' : 'Off'}`, 1400);
    refreshNowPlayingUI();
  }

  function cycleLoop() {
    const order = ['off', 'all', 'one'];
    state.loop = order[(order.indexOf(state.loop) + 1) % order.length];
    saveStorage();
    const labels = { off: 'Loop: Off', all: 'Loop: All', one: 'Loop: One' };
    showToast(labels[state.loop], 1400);
    refreshNowPlayingUI();
  }

  function toggleFavorite(trackId) {
    if (!trackId) return;
    if (state.favorites.has(trackId)) {
      state.favorites.delete(trackId);
      showToast('Removed from Favorites', 1400);
    } else {
      state.favorites.add(trackId);
      showToast('Added to Favorites', 1400);
    }
    saveStorage();
    refreshNowPlayingUI();
  }

  audio.addEventListener('play', () => {
    state.isPlaying = true;
    updateStatusBar();
  });

  audio.addEventListener('pause', () => {
    state.isPlaying = false;
    updateStatusBar();
    saveStorage();
  });

  audio.addEventListener('ended', () => {
    nextTrack(true);
  });

  audio.addEventListener('timeupdate', () => {
    updateProgressUI();
  });

  audio.addEventListener('error', () => {
    showToast("Can't play this file");
    if (state.queue.length > 1) {
      setTimeout(() => nextTrack(false), 1200);
    }
  });

  function updateMediaSession(track) {
    if (!('mediaSession' in navigator) || !track) return;
    const cover = state.coverCache.get(track.id) || track.cover || getPlaceholderCover(track);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist || 'Unknown Artist',
      album: track.album || 'iPod Classic',
      artwork: [{ src: cover, sizes: '512x512', type: 'image/png' }],
    });
    navigator.mediaSession.setActionHandler('play', () => togglePlayPause());
    navigator.mediaSession.setActionHandler('pause', () => togglePlayPause());
    navigator.mediaSession.setActionHandler('previoustrack', () => prevTrack());
    navigator.mediaSession.setActionHandler('nexttrack', () => nextTrack(false));
    navigator.mediaSession.setActionHandler('seekto', (details) => {
      if (typeof details.seekTime === 'number' && !isNaN(audio.duration)) {
        audio.currentTime = details.seekTime;
      }
    });
  }

  // ========================================================================
  // 4. LIBRARY LOADER & ID3
  // ========================================================================
  function parseFilename(filePath) {
    const base = filePath.split('/').pop().replace(/\.[^/.]+$/, '');
    const dash = base.indexOf(' - ');
    if (dash > 0) {
      return { artist: base.slice(0, dash).trim(), title: base.slice(dash + 3).trim() };
    }
    return { artist: '', title: base.replace(/_/g, ' ').trim() };
  }

  function getPlaceholderCover(track) {
    const letter = (track.title || '?')[0].toUpperCase();
    const hue = Math.abs(track.title.split('').reduce((a, c) => a + c.charCodeAt(0), 0)) % 360;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="hsl(${hue},55%,45%)"/>
        <stop offset="100%" stop-color="hsl(${(hue + 40) % 360},60%,25%)"/>
      </linearGradient></defs>
      <rect width="200" height="200" fill="url(#g)"/>
      <text x="100" y="118" font-family="sans-serif" font-size="84" font-weight="bold" fill="rgba(255,255,255,0.88)" text-anchor="middle">${letter}</text>
    </svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  async function readID3Cover(track) {
    if (track.cover || state.coverCache.has(track.id)) return;
    try {
      const url = encodeTrackUrl(track.file);
      const res = await fetch(url, { headers: { Range: 'bytes=0-262143' } });
      if (!res.ok) return;
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.length < 10 || buf[0] !== 0x49 || buf[1] !== 0x44 || buf[2] !== 0x33) return; // "ID3"

      const version = buf[3];
      let offset = 10;
      while (offset + 10 <= buf.length) {
        const frameId = String.fromCharCode(buf[offset], buf[offset + 1], buf[offset + 2], buf[offset + 3]);
        if (!/^[A-Z0-9]{4}$/.test(frameId)) break;
        const frameSize = version >= 4
          ? ((buf[offset + 4] & 0x7f) << 21) | ((buf[offset + 5] & 0x7f) << 14) | ((buf[offset + 6] & 0x7f) << 7) | (buf[offset + 7] & 0x7f)
          : (buf[offset + 4] << 24) | (buf[offset + 5] << 16) | (buf[offset + 6] << 8) | buf[offset + 7];
        if (frameSize <= 0 || offset + 10 + frameSize > buf.length) break;

        if (frameId === 'APIC') {
          let p = offset + 10;
          const end = p + frameSize;
          const enc = buf[p++];
          let mime = '';
          while (p < end && buf[p] !== 0) mime += String.fromCharCode(buf[p++]);
          p++; // skip null
          p++; // skip picture type
          if (enc === 1 || enc === 2) {
            while (p + 1 < end && !(buf[p] === 0 && buf[p + 1] === 0)) p += 2;
            p += 2;
          } else {
            while (p < end && buf[p] !== 0) p++;
            p++;
          }
          if (p < end) {
            const blob = new Blob([buf.slice(p, end)], { type: mime || 'image/jpeg' });
            const objUrl = URL.createObjectURL(blob);
            state.coverCache.set(track.id, objUrl);
            refreshNowPlayingUI();
            updateMediaSession(track);
          }
          return;
        }
        offset += 10 + frameSize;
      }
    } catch {
      // Fallback placeholder already used
    }
  }

  async function loadLibrary() {
    try {
      const res = await fetch('tracks.json');
      if (!res.ok) throw new Error('Failed to load tracks.json');
      const raw = await res.json();
      state.library = raw.map((item) => {
        const parsed = parseFilename(item.file);
        const track = {
          id: item.file,
          file: item.file,
          title: item.title || parsed.title,
          artist: item.artist || parsed.artist || 'Unknown Artist',
          album: item.album || 'Unknown Album',
          cover: item.cover || '',
        };
        state.trackMap.set(track.id, track);
        return track;
      });
    } catch {
      state.library = [];
      showToast('Could not load tracks.json');
    }
    renderDesktopLibrary();
  }

  // ========================================================================
  // 5. UI SCREENS & NAVIGATION
  // ========================================================================
  function formatTime(sec) {
    if (!isFinite(sec) || sec < 0) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  function updateStatusBar() {
    const top = state.menuStack[state.menuStack.length - 1];
    dom.statusTitle.textContent = top ? top.title : 'iPod';
    dom.statusPlayIcon.textContent = state.isPlaying ? '▶' : (audio.src ? '❚❚' : '');
  }

  function buildMainMenu() {
    return {
      id: 'main',
      title: 'iPod',
      selectedIndex: 0,
      items: [
        { label: 'Now Playing', hasArrow: true, action: () => openNowPlaying() },
        { label: 'Music', hasArrow: true, action: () => pushMenu(buildMusicMenu()) },
        { label: 'Favorites', hasArrow: true, action: () => pushMenu(buildFavoritesMenu()) },
        { label: 'Playlists', hasArrow: true, action: () => pushMenu(buildPlaylistsMenu()) },
        {
          label: 'Shuffle Songs',
          hasArrow: false,
          action: () => {
            state.shuffle = true;
            saveStorage();
            playQueue(state.library.map(t => t.id), Math.floor(Math.random() * Math.max(1, state.library.length)));
          },
        },
        { label: 'Settings', hasArrow: true, action: () => pushMenu(buildSettingsMenu()) },
      ],
    };
  }

  function buildMusicMenu() {
    return {
      id: 'music',
      title: 'Music',
      selectedIndex: 0,
      items: [
        { label: 'All Songs', hasArrow: true, action: () => pushMenu(buildAllSongsMenu()) },
        { label: 'Artists', hasArrow: true, action: () => pushMenu(buildArtistsMenu()) },
        { label: 'Albums', hasArrow: true, action: () => pushMenu(buildAlbumsMenu()) },
        { label: 'Search', hasArrow: true, action: () => pushMenu(buildSearchMenu()) },
      ],
    };
  }

  function buildAllSongsMenu(tracks = state.library, title = 'All Songs') {
    const ids = tracks.map(t => t.id);
    return {
      id: 'songs',
      title,
      selectedIndex: 0,
      items: tracks.map((t, idx) => ({
        label: t.title,
        hasArrow: false,
        action: () => playQueue(ids, idx),
      })),
    };
  }

  function sortGroupNames(names, unknownLabel) {
    return names.sort((a, b) => {
      if (a === unknownLabel) return 1;
      if (b === unknownLabel) return -1;
      return a.localeCompare(b, undefined, { sensitivity: 'base' });
    });
  }

  function buildArtistsMenu() {
    const map = new Map();
    for (const t of state.library) {
      if (!map.has(t.artist)) map.set(t.artist, []);
      map.get(t.artist).push(t);
    }
    const artists = sortGroupNames(Array.from(map.keys()), 'Unknown Artist');
    return {
      id: 'artists',
      title: 'Artists',
      selectedIndex: 0,
      items: artists.map(artist => {
        const list = map.get(artist);
        return {
          label: `${artist} (${list.length})`,
          hasArrow: true,
          action: () => pushMenu(buildAllSongsMenu(list, artist)),
        };
      }),
    };
  }

  function buildAlbumsMenu() {
    const map = new Map();
    for (const t of state.library) {
      if (!map.has(t.album)) map.set(t.album, []);
      map.get(t.album).push(t);
    }
    const albums = sortGroupNames(Array.from(map.keys()), 'Unknown Album');
    return {
      id: 'albums',
      title: 'Albums',
      selectedIndex: 0,
      items: albums.map(album => {
        const list = map.get(album);
        return {
          label: `${album} (${list.length})`,
          hasArrow: true,
          action: () => pushMenu(buildAllSongsMenu(list, album)),
        };
      }),
    };
  }

  function buildFavoritesMenu() {
    const favTracks = Array.from(state.favorites).map(id => state.trackMap.get(id)).filter(Boolean);
    return buildAllSongsMenu(favTracks, 'Favorites');
  }

  function buildPlaylistsMenu() {
    const items = [
      {
        label: '+ New Playlist',
        hasArrow: false,
        action: () => {
          openCreatePlaylistModal((name) => {
            state.playlists.push({ id: `pl_${Date.now()}`, name, tracks: [] });
            saveStorage();
            replaceTopMenu(buildPlaylistsMenu());
          });
        },
      },
      ...state.playlists.map((pl, idx) => ({
        label: `${pl.name} (${pl.tracks.length})`,
        hasArrow: true,
        action: () => pushMenu(buildPlaylistDetailMenu(idx)),
      })),
    ];
    return { id: 'playlists', title: 'Playlists', selectedIndex: 0, items };
  }

  function buildPlaylistDetailMenu(plIndex) {
    const pl = state.playlists[plIndex];
    if (!pl) return buildPlaylistsMenu();
    const items = [
      {
        label: '▶ Play Playlist',
        hasArrow: false,
        action: () => playQueue(pl.tracks, 0),
      },
      {
        label: '+ Add Current Song',
        hasArrow: false,
        action: () => {
          const cur = getCurrentTrack();
          if (!cur) return showToast('No song playing');
          if (!pl.tracks.includes(cur.id)) {
            pl.tracks.push(cur.id);
            saveStorage();
            showToast('Added to playlist');
            replaceTopMenu(buildPlaylistDetailMenu(plIndex));
          }
        },
      },
      {
        label: 'Rename Playlist',
        hasArrow: false,
        action: () => {
          openCreatePlaylistModal((name) => {
            pl.name = name;
            saveStorage();
            replaceTopMenu(buildPlaylistDetailMenu(plIndex));
          }, document.activeElement, { title: 'Rename playlist', initialValue: pl.name, submitLabel: 'Save', toastText: 'Playlist renamed' });
        },
      },
      {
        label: 'Delete Playlist',
        hasArrow: false,
        action: () => {
          state.playlists.splice(plIndex, 1);
          saveStorage();
          popMenu();
          replaceTopMenu(buildPlaylistsMenu());
        },
      },
      ...pl.tracks.map((id, trackIdx) => {
        const t = state.trackMap.get(id);
        return {
          label: t ? t.title : id,
          hasArrow: false,
          action: () => playQueue(pl.tracks, trackIdx),
        };
      }),
    ];
    return { id: `pl_${pl.id}`, title: pl.name, selectedIndex: 0, items };
  }

  function buildSearchMenu() {
    return {
      id: 'search',
      title: 'Search',
      type: 'search',
      selectedIndex: 0,
      items: [],
    };
  }

  function buildSettingsMenu() {
    return {
      id: 'settings',
      title: 'Settings',
      selectedIndex: 0,
      items: [
        { label: `Theme: Classic White`, hasArrow: false, action: () => applyTheme('classic-white') },
        { label: `Theme: Black`, hasArrow: false, action: () => applyTheme('black') },
        { label: `Theme: Dark Mode`, hasArrow: false, action: () => applyTheme('dark-mode') },
        {
          label: `Shuffle: ${state.shuffle ? 'On' : 'Off'}`,
          hasArrow: false,
          action: () => { toggleShuffle(); replaceTopMenu(buildSettingsMenu()); },
        },
        {
          label: `Loop: ${state.loop.toUpperCase()}`,
          hasArrow: false,
          action: () => { cycleLoop(); replaceTopMenu(buildSettingsMenu()); },
        },
      ],
    };
  }

  function openNowPlaying() {
    const top = state.menuStack[state.menuStack.length - 1];
    if (top && top.type === 'now-playing') return;
    pushMenu({ id: 'now-playing', title: 'Now Playing', type: 'now-playing', selectedIndex: 0, items: [] });
  }

  function pushMenu(menu) {
    state.menuStack.push(menu);
    renderView(menu, 'forward');
  }

  function popMenu() {
    if (state.menuStack.length <= 1) return;
    state.menuStack.pop();
    const top = state.menuStack[state.menuStack.length - 1];
    renderView(top, 'back');
  }

  function replaceTopMenu(menu) {
    state.menuStack[state.menuStack.length - 1] = menu;
    renderView(menu, 'none');
  }

  function renderView(menu, direction = 'none') {
    updateStatusBar();
    const viewEl = document.createElement('div');
    viewEl.className = 'screen-view';

    if (menu.type === 'now-playing') {
      viewEl.appendChild(createNowPlayingEl());
    } else if (menu.type === 'search') {
      viewEl.appendChild(createSearchEl(menu));
    } else {
      viewEl.appendChild(createListEl(menu));
    }

    const oldView = dom.screenViewport.firstElementChild;
    if (direction === 'none' || !oldView) {
      dom.screenViewport.innerHTML = '';
      dom.screenViewport.appendChild(viewEl);
      return;
    }

    const enterFrom = direction === 'forward' ? '100%' : '-100%';
    const exitTo = direction === 'forward' ? '-100%' : '100%';
    viewEl.style.transform = `translateX(${enterFrom})`;
    dom.screenViewport.appendChild(viewEl);

    requestAnimationFrame(() => {
      viewEl.style.transform = 'translateX(0)';
      oldView.style.transform = `translateX(${exitTo})`;
      setTimeout(() => {
        if (oldView.parentNode === dom.screenViewport) {
          oldView.remove();
        }
      }, 230);
    });
  }

  function createListEl(menu) {
    const ul = document.createElement('ul');
    ul.className = 'menu-list';
    ul.setAttribute('role', 'listbox');

    if (!menu.items || menu.items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'menu-empty';
      empty.textContent = 'No items';
      ul.appendChild(empty);
      return ul;
    }

    const frag = document.createDocumentFragment();
    menu.items.forEach((item, idx) => {
      const li = document.createElement('li');
      li.className = `menu-item${idx === menu.selectedIndex ? ' active' : ''}`;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', idx === menu.selectedIndex ? 'true' : 'false');

      const labelSpan = document.createElement('span');
      labelSpan.className = 'menu-item-label';
      if (item.label.length > 26) {
        labelSpan.classList.add('marquee');
        const inner = document.createElement('span');
        inner.textContent = `${item.label}   •   ${item.label}`;
        labelSpan.appendChild(inner);
      } else {
        labelSpan.textContent = item.label;
      }
      li.appendChild(labelSpan);

      if (item.hasArrow) {
        const arrow = document.createElement('span');
        arrow.className = 'menu-item-arrow';
        arrow.textContent = '›';
        li.appendChild(arrow);
      }

      li.addEventListener('click', () => {
        menu.selectedIndex = idx;
        updateListSelection(ul, menu.selectedIndex);
        if (item.action) item.action();
      });

      frag.appendChild(li);
    });
    ul.appendChild(frag);
    requestAnimationFrame(() => scrollActiveIntoView(ul, menu.selectedIndex));
    return ul;
  }

  function updateListSelection(ul, selectedIndex) {
    const children = ul.children;
    for (let i = 0; i < children.length; i++) {
      const isSel = i === selectedIndex;
      children[i].classList.toggle('active', isSel);
      children[i].setAttribute('aria-selected', isSel ? 'true' : 'false');
    }
    scrollActiveIntoView(ul, selectedIndex);
  }

  function scrollActiveIntoView(ul, idx) {
    const active = ul.children[idx];
    if (active) active.scrollIntoView({ block: 'nearest' });
  }

  function createSearchEl(menu) {
    const wrap = document.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.height = '100%';

    const bar = document.createElement('div');
    bar.className = 'screen-search-bar';

    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'screen-search-input';
    input.placeholder = 'Type or scroll wheel letter...';
    input.value = state.searchQuery;

    const hint = document.createElement('div');
    hint.className = 'wheel-picker-hint';
    hint.innerHTML = `<span>Wheel Letter: <strong id="wheelLetter">${LETTERS[state.wheelLetterIdx]}</strong></span><span>Tap Center to add</span>`;

    bar.appendChild(input);
    bar.appendChild(hint);
    wrap.appendChild(bar);

    const listContainer = document.createElement('div');
    listContainer.style.flex = '1';
    listContainer.style.overflow = 'hidden';
    listContainer.style.display = 'flex';
    wrap.appendChild(listContainer);

    const refreshResults = () => {
      const q = state.searchQuery.trim().toLowerCase();
      const matches = q
        ? state.library.filter(t =>
            t.title.toLowerCase().includes(q) ||
            t.artist.toLowerCase().includes(q) ||
            t.album.toLowerCase().includes(q)
          ).slice(0, 80)
        : state.library.slice(0, 50);
      const ids = matches.map(t => t.id);
      menu.items = matches.map((t, idx) => ({
        label: `${t.title} — ${t.artist}`,
        hasArrow: false,
        action: () => playQueue(ids, idx),
      }));
      menu.selectedIndex = 0;
      listContainer.innerHTML = '';
      listContainer.appendChild(createListEl(menu));
    };

    input.addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      refreshResults();
    });

    refreshResults();
    return wrap;
  }

  function createNowPlayingEl() {
    const track = getCurrentTrack();
    const wrap = document.createElement('div');
    wrap.className = 'now-playing';
    wrap.id = 'nowPlayingView';

    const coverSrc = track
      ? (state.coverCache.get(track.id) || track.cover || getPlaceholderCover(track))
      : getPlaceholderCover({ title: 'iPod' });

    const isFav = track && state.favorites.has(track.id);

    wrap.innerHTML = `
      <div class="np-top">
        <img class="np-art" id="npArt" src="${coverSrc}" alt="Album Art">
        <div class="np-meta">
          <div class="np-title" id="npTitle">${track ? escapeHtml(track.title) : 'No Track'}</div>
          <div class="np-artist" id="npArtist">${track ? escapeHtml(track.artist) : 'Select a song'}</div>
          <div class="np-album" id="npAlbum">${track ? escapeHtml(track.album) : ''}</div>
        </div>
      </div>
      <div class="np-bars">
        <div class="np-progress-wrap${state.scrubbing ? ' scrubbing' : ''}" id="npProgressWrap">
          <div class="bar-track"><div class="bar-fill" id="npProgressFill"></div></div>
          <div class="np-times">
            <span id="npElapsed">0:00</span>
            <span id="npRemaining">-0:00</span>
          </div>
        </div>
        <div class="np-volume-wrap" id="npVolumeWrap">
          <span>🔊</span>
          <div class="bar-track"><div class="bar-fill" id="npVolumeFill" style="width:${Math.round(state.volume * 100)}%"></div></div>
        </div>
      </div>
    `;

    requestAnimationFrame(() => updateProgressUI());
    return wrap;
  }

  function refreshNowPlayingUI() {
    const view = document.getElementById('nowPlayingView');
    if (!view) return;
    const track = getCurrentTrack();
    const art = document.getElementById('npArt');
    const title = document.getElementById('npTitle');
    const artist = document.getElementById('npArtist');
    const album = document.getElementById('npAlbum');
    const shuf = document.getElementById('npShuffle');
    const loop = document.getElementById('npLoop');
    const fav = document.getElementById('npFav');

    if (track) {
      if (art) art.src = state.coverCache.get(track.id) || track.cover || getPlaceholderCover(track);
      if (title) title.textContent = track.title;
      if (artist) artist.textContent = track.artist;
      if (album) album.textContent = track.album;
      const isFav = state.favorites.has(track.id);
      if (fav) {
        fav.textContent = isFav ? '❤️' : '🤍';
        fav.classList.toggle('active', isFav);
      }
    }
    if (shuf) shuf.classList.toggle('active', state.shuffle);
    if (loop) {
      loop.textContent = state.loop === 'one' ? '🔂' : '🔁';
      loop.classList.toggle('active', state.loop !== 'off');
    }
    if (dom.waShuffle) dom.waShuffle.classList.toggle('active', state.shuffle);
    if (dom.waLoop) {
      dom.waLoop.classList.toggle('active', state.loop !== 'off');
      dom.waLoop.title = state.loop === 'one' ? 'Loop: One' : (state.loop === 'all' ? 'Loop: All' : 'Loop: Off');
    }
    if (dom.waFav) {
      const isFav = track && state.favorites.has(track.id);
      dom.waFav.classList.toggle('active', !!isFav);
      const path = dom.waFav.querySelector('path');
      if (path) path.setAttribute('fill', isFav ? 'currentColor' : 'none');
    }
  }

  function updateProgressUI() {
    const fill = document.getElementById('npProgressFill');
    const elapsed = document.getElementById('npElapsed');
    const remaining = document.getElementById('npRemaining');
    if (!fill || !elapsed || !remaining) return;
    const dur = audio.duration || 0;
    const cur = audio.currentTime || 0;
    const pct = dur > 0 ? (cur / dur) * 100 : 0;
    fill.style.width = `${pct}%`;
    elapsed.textContent = formatTime(cur);
    remaining.textContent = `-${formatTime(Math.max(0, dur - cur))}`;
  }

  function encodeTrackUrl(filePath) {
    if (/^https?:\/\//i.test(filePath)) return filePath;
    return filePath.split('/').map(encodeURIComponent).join('/');
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  // Desktop Side Library
  function renderDesktopLibrary(filter = '') {
    if (!dom.desktopList) return;
    const q = filter.trim().toLowerCase();
    const filtered = q
      ? state.library.filter(t =>
          t.title.toLowerCase().includes(q) ||
          t.artist.toLowerCase().includes(q) ||
          t.album.toLowerCase().includes(q)
        )
      : state.library;

    dom.libraryCount.textContent = `${filtered.length} songs`;
    dom.desktopList.innerHTML = '';

    const frag = document.createDocumentFragment();
    const ids = filtered.map(t => t.id);
    const current = getCurrentTrack();

    // Cap initial DOM render at 500 if unfiltered, or render all if filtered
    const slice = filtered.slice(0, 500);
    slice.forEach((track, idx) => {
      const li = document.createElement('li');
      li.className = `library-row${current && current.id === track.id ? ' playing' : ''}`;
      li.dataset.id = track.id;
      li.innerHTML = `<span class="library-row-title">${escapeHtml(track.title)}</span><span class="library-row-artist">${escapeHtml(track.artist)}</span>`;
      li.addEventListener('click', () => playQueue(ids, idx));
      frag.appendChild(li);
    });
    dom.desktopList.appendChild(frag);
  }

  function renderDesktopLibraryHighlight() {
    if (!dom.desktopList) return;
    const current = getCurrentTrack();
    const rows = dom.desktopList.children;
    for (let i = 0; i < rows.length; i++) {
      rows[i].classList.toggle('playing', current && rows[i].dataset.id === current.id);
    }
  }

  if (dom.desktopSearch) {
    dom.desktopSearch.addEventListener('input', (e) => renderDesktopLibrary(e.target.value));
  }

  // ========================================================================
  // 6. WHEEL INPUT & KEYBOARD
  // ========================================================================
  function handleWheelStep(delta) {
    playWheelClick();
    const top = state.menuStack[state.menuStack.length - 1];
    if (!top) return;

    if (top.type === 'now-playing') {
      if (state.scrubbing && isFinite(audio.duration)) {
        audio.currentTime = Math.min(audio.duration, Math.max(0, audio.currentTime + delta * 3));
        updateProgressUI();
      } else {
        setVolume(state.volume + delta * 0.04);
      }
      return;
    }

    if (top.type === 'search') {
      state.wheelLetterIdx = (state.wheelLetterIdx + delta + LETTERS.length) % LETTERS.length;
      const letterEl = document.getElementById('wheelLetter');
      if (letterEl) letterEl.textContent = LETTERS[state.wheelLetterIdx];
      return;
    }

    if (!top.items || top.items.length === 0) return;
    top.selectedIndex = Math.min(top.items.length - 1, Math.max(0, top.selectedIndex + delta));
    const ul = dom.screenViewport.querySelector('.menu-list');
    if (ul) updateListSelection(ul, top.selectedIndex);
  }

  // Rotational touch/mouse drag on click wheel
  let isDraggingWheel = false;
  let lastAngle = null;
  let angleAccum = 0;
  const STEP_RAD = 0.28;

  function getAngle(clientX, clientY) {
    const rect = dom.clickWheel.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    return Math.atan2(clientY - cy, clientX - cx);
  }

  dom.clickWheel.addEventListener('pointerdown', (e) => {
    if (e.target === dom.btnCenter) return;
    isDraggingWheel = true;
    lastAngle = getAngle(e.clientX, e.clientY);
    angleAccum = 0;
  });

  window.addEventListener('pointermove', (e) => {
    if (!isDraggingWheel || lastAngle === null) return;
    const angle = getAngle(e.clientX, e.clientY);
    let diff = angle - lastAngle;
    if (diff > Math.PI) diff -= Math.PI * 2;
    if (diff < -Math.PI) diff += Math.PI * 2;
    lastAngle = angle;
    angleAccum += diff;

    if (Math.abs(angleAccum) >= STEP_RAD) {
      const steps = Math.trunc(angleAccum / STEP_RAD);
      angleAccum -= steps * STEP_RAD;
      handleWheelStep(steps);
    }
  });

  window.addEventListener('pointerup', () => {
    isDraggingWheel = false;
    lastAngle = null;
    angleAccum = 0;
  });

  dom.clickWheel.addEventListener('wheel', (e) => {
    e.preventDefault();
    handleWheelStep(e.deltaY > 0 ? 1 : -1);
  }, { passive: false });

  // Wheel Buttons
  dom.btnMenu.addEventListener('click', () => {
    playWheelClick();
    state.scrubbing = false;
    popMenu();
  });

  dom.btnPlay.addEventListener('click', () => {
    playWheelClick();
    togglePlayPause();
  });

  if (dom.waShuffle) dom.waShuffle.addEventListener('click', () => { playWheelClick(); toggleShuffle(); });
  if (dom.waLoop) dom.waLoop.addEventListener('click', () => { playWheelClick(); cycleLoop(); });
  if (dom.waFav) dom.waFav.addEventListener('click', () => { playWheelClick(); toggleFavorite(getCurrentTrack()?.id); });
  // ========================================================================
  // CREATE PLAYLIST MODAL
  // ========================================================================
  function openCreatePlaylistModal(onCreated, triggerEl = document.activeElement, opts = {}) {
    const modal = document.getElementById('createPlaylistModal');
    const titleEl = document.getElementById('createPlaylistTitle');
    const input = document.getElementById('cpInput');
    const errorEl = document.getElementById('cpError');
    const counterEl = document.getElementById('cpCounter');
    const createBtn = document.getElementById('cpCreateBtn');
    const cancelBtn = document.getElementById('cpCancelBtn');
    const closeBtn = document.getElementById('cpCloseBtn');

    if (!modal || !input) return;

    const initial = opts.initialValue || '';
    if (titleEl) titleEl.textContent = opts.title || 'Create playlist';
    createBtn.textContent = opts.submitLabel || 'Create';
    input.value = initial;
    errorEl.textContent = '';
    counterEl.textContent = `${initial.length}/50`;
    createBtn.disabled = initial.trim().length === 0;

    document.body.classList.add('modal-open');
    modal.hidden = false;
    requestAnimationFrame(() => {
      modal.classList.add('open');
      input.focus();
    });

    const focusables = [closeBtn, input, cancelBtn, createBtn];

    function close() {
      modal.classList.remove('open');
      document.body.classList.remove('modal-open');
      cleanup();
      setTimeout(() => {
        modal.hidden = true;
        if (triggerEl && typeof triggerEl.focus === 'function') {
          triggerEl.focus();
        }
      }, 180);
    }

    function submit() {
      const trimmed = input.value.trim();
      if (!trimmed) {
        errorEl.textContent = 'Please enter a playlist name.';
        return;
      }
      const duplicate = state.playlists.some(
        (p) => p.name.toLowerCase() === trimmed.toLowerCase()
      );
      if (duplicate) {
        errorEl.textContent = 'A playlist with this name already exists.';
        return;
      }
      close();
      if (onCreated) onCreated(trimmed);
      showToast(opts.toastText || 'Playlist created');
    }

    function onInput() {
      const len = input.value.length;
      counterEl.textContent = `${len}/50`;
      errorEl.textContent = '';
      createBtn.disabled = input.value.trim().length === 0;
    }

    function onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (!createBtn.disabled) submit();
      } else if (e.key === 'Tab') {
        const idx = focusables.indexOf(document.activeElement);
        if (e.shiftKey) {
          if (idx <= 0) {
            e.preventDefault();
            focusables[focusables.length - 1].focus();
          }
        } else if (idx === focusables.length - 1) {
          e.preventDefault();
          focusables[0].focus();
        }
      }
    }

    function onBackdropClick(e) {
      if (e.target === modal) close();
    }

    function cleanup() {
      input.removeEventListener('input', onInput);
      modal.removeEventListener('keydown', onKeyDown);
      modal.removeEventListener('click', onBackdropClick);
      cancelBtn.removeEventListener('click', close);
      closeBtn.removeEventListener('click', close);
      createBtn.removeEventListener('click', submit);
    }

    input.addEventListener('input', onInput);
    modal.addEventListener('keydown', onKeyDown);
    modal.addEventListener('click', onBackdropClick);
    cancelBtn.addEventListener('click', close);
    closeBtn.addEventListener('click', close);
    createBtn.addEventListener('click', submit);
  }

  function openAddToPlaylistModal(track, triggerEl = document.activeElement) {
    const modal = document.getElementById('addToPlaylistModal');
    const listEl = document.getElementById('apList');
    const closeBtn = document.getElementById('apCloseBtn');
    const cancelBtn = document.getElementById('apCancelBtn');
    const newBtn = document.getElementById('apNewBtn');
    if (!modal || !listEl) return;

    listEl.innerHTML = '';
    state.playlists.forEach((pl) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'modal-playlist-item';
      btn.innerHTML = `<span>${escapeHtml(pl.name)}</span><span>${pl.tracks.length}</span>`;
      btn.addEventListener('click', () => {
        if (!pl.tracks.includes(track.id)) {
          pl.tracks.push(track.id);
          saveStorage();
        }
        close();
        showToast(`Added to "${pl.name}"`);
      });
      li.appendChild(btn);
      listEl.appendChild(li);
    });

    document.body.classList.add('modal-open');
    modal.hidden = false;
    requestAnimationFrame(() => modal.classList.add('open'));

    function close() {
      modal.classList.remove('open');
      document.body.classList.remove('modal-open');
      cleanup();
      setTimeout(() => {
        modal.hidden = true;
        if (triggerEl && typeof triggerEl.focus === 'function') triggerEl.focus();
      }, 180);
    }

    function onNew() {
      close();
      openCreatePlaylistModal((name) => {
        state.playlists.push({ id: `pl_${Date.now()}`, name, tracks: [track.id] });
        saveStorage();
      }, triggerEl);
    }

    function onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    }

    function onBackdrop(e) {
      if (e.target === modal) close();
    }

    function cleanup() {
      modal.removeEventListener('keydown', onKeyDown);
      modal.removeEventListener('click', onBackdrop);
      closeBtn.removeEventListener('click', close);
      cancelBtn.removeEventListener('click', close);
      newBtn.removeEventListener('click', onNew);
    }

    modal.addEventListener('keydown', onKeyDown);
    modal.addEventListener('click', onBackdrop);
    closeBtn.addEventListener('click', close);
    cancelBtn.addEventListener('click', close);
    newBtn.addEventListener('click', onNew);
  }

  if (dom.waAddPlaylist) {
    dom.waAddPlaylist.addEventListener('click', () => {
      playWheelClick();
      const cur = getCurrentTrack();
      if (!cur) return showToast('No song playing');
      if (state.playlists.length === 0) {
        openCreatePlaylistModal((name) => {
          state.playlists.push({ id: `pl_${Date.now()}`, name, tracks: [cur.id] });
          saveStorage();
        }, dom.waAddPlaylist);
        return;
      }
      openAddToPlaylistModal(cur, dom.waAddPlaylist);
    });
  }

  // Hold Next/Prev to seek
  let seekInterval = null;
  let didHoldSeek = false;

  function setupHoldSeek(btn, dir, tapAction) {
    btn.addEventListener('pointerdown', () => {
      didHoldSeek = false;
      seekInterval = setTimeout(() => {
        didHoldSeek = true;
        seekInterval = setInterval(() => {
          if (isFinite(audio.duration)) {
            audio.currentTime = Math.min(audio.duration, Math.max(0, audio.currentTime + dir * 4));
          }
        }, 180);
      }, 450);
    });
    const end = () => {
      clearTimeout(seekInterval);
      clearInterval(seekInterval);
      if (!didHoldSeek) {
        playWheelClick();
        tapAction();
      }
      didHoldSeek = false;
    };
    btn.addEventListener('pointerup', end);
    btn.addEventListener('pointerleave', () => {
      clearTimeout(seekInterval);
      clearInterval(seekInterval);
    });
  }

  setupHoldSeek(dom.btnNext, 1, () => nextTrack(false));
  setupHoldSeek(dom.btnPrev, -1, () => prevTrack());

  // Center Button: Tap = Select / Toggle Scrubbing, Long Press = Favorite
  let centerTimer = null;
  let centerLongPressed = false;

  dom.btnCenter.addEventListener('pointerdown', () => {
    centerLongPressed = false;
    centerTimer = setTimeout(() => {
      centerLongPressed = true;
      const cur = getCurrentTrack();
      if (cur) toggleFavorite(cur.id);
    }, 550);
  });

  dom.btnCenter.addEventListener('pointerup', () => {
    clearTimeout(centerTimer);
    if (centerLongPressed) return;
    playWheelClick();
    const top = state.menuStack[state.menuStack.length - 1];
    if (!top) return;

    if (top.type === 'now-playing') {
      state.scrubbing = !state.scrubbing;
      const prog = document.getElementById('npProgressWrap');
      if (prog) prog.classList.toggle('scrubbing', state.scrubbing);
      return;
    }

    if (top.type === 'search') {
      const input = dom.screenViewport.querySelector('.screen-search-input');
      if (input) {
        state.searchQuery += LETTERS[state.wheelLetterIdx].toLowerCase();
        input.value = state.searchQuery;
        input.dispatchEvent(new Event('input'));
      }
      return;
    }

    const item = top.items && top.items[top.selectedIndex];
    if (item && item.action) item.action();
  });

  // Keyboard Shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    switch (e.code) {
      case 'Space':
        e.preventDefault();
        togglePlayPause();
        break;
      case 'ArrowRight':
        e.preventDefault();
        nextTrack(false);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        prevTrack();
        break;
      case 'ArrowUp':
        e.preventDefault();
        handleWheelStep(-1);
        break;
      case 'ArrowDown':
        e.preventDefault();
        handleWheelStep(1);
        break;
      case 'KeyM':
      case 'Escape':
      case 'Backspace':
        e.preventDefault();
        popMenu();
        break;
      case 'KeyF':
        e.preventDefault();
        toggleFavorite(getCurrentTrack()?.id);
        break;
      case 'KeyS':
        e.preventDefault();
        toggleShuffle();
        break;
      case 'KeyL':
        e.preventDefault();
        cycleLoop();
        break;
      case 'Enter':
        e.preventDefault();
        dom.btnCenter.dispatchEvent(new Event('pointerup'));
        break;
    }
  });

  // ========================================================================
  // 7. PWA REGISTRATION & INIT
  // ========================================================================
  async function init() {
    const saved = loadStorage();
    applyTheme(state.theme);

    await loadLibrary();

    state.menuStack = [buildMainMenu()];
    renderView(state.menuStack[0], 'none');

    // Restore last track & position without autoplaying
    if (saved.lastTrackId && state.trackMap.has(saved.lastTrackId)) {
      state.queue = state.library.map(t => t.id);
      const idx = state.queue.indexOf(saved.lastTrackId);
      if (idx >= 0) {
        loadTrackAt(idx, false);
        if (typeof saved.lastPosition === 'number' && saved.lastPosition > 0) {
          audio.addEventListener('loadedmetadata', () => {
            if (saved.lastPosition < audio.duration) {
              audio.currentTime = saved.lastPosition;
            }
          }, { once: true });
        }
      }
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }

    window.addEventListener('pagehide', saveStorage);
    window.addEventListener('beforeunload', saveStorage);
  }

  init();
})();
