// Android "now playing" controls: the notification, lock screen, quick-settings media player, headset buttons and
// Android Auto. Android's WebView doesn't turn navigator.mediaSession into system controls the way iOS does, so the
// song and play state go to a native media session (android/.../MediaControlsPlugin.java) and its buttons come back
// here. Android Auto plays through that same session; its lists (favorites, playlists, recent, queue) and its search
// come from here too (android/.../auto/, plugin MurielAndroidAuto).
const { Capacitor, registerPlugin } = require('@capacitor/core');

module.exports = function mediaControls() {
  if (Capacitor.getPlatform() !== 'android') return;
  const plugin = registerPlugin('MurielMedia');
  const autoPlugin = registerPlugin('MurielAndroidAuto');
  // a native side without one of these (an older build) just doesn't get it
  const tryCall = (p, method, arg) => { try { return Promise.resolve(p[method](arg)).catch(() => {}); } catch (e) { return Promise.resolve(); } };
  const auto = {
    syncLibrary: (lib) => tryCall(autoPlugin, 'syncLibrary', lib),
    syncQueue: (q) => tryCall(autoPlugin, 'syncQueue', q),
    searchResults: (r) => tryCall(autoPlugin, 'searchResults', r),
    addListener: (name, cb) => { try { autoPlugin.addListener(name, cb); } catch (e) {} },
  };
  // (through globalThis: the delayed syncs below may run once the page is going away)
  const core = () => (globalThis.window ? globalThis.window.MurielCore : null);
  let pending = 0;
  // The song in the island at the top of the screen (Android 16+, a "Live Update" beside the playback notification;
  // see MediaControlsPlugin). 'on' / 'off' once picked in Settings; until then the phone's default: on for vivo,
  // whose Origin Island won't take Muriel's playback notification itself.
  const ISLAND = 'muriel_android_island';
  const islandMode = () => { const v = localStorage.getItem(ISLAND); return v === 'on' || v === 'off' ? v : 'auto'; };

  // ---- the car's lists (android/.../auto/MediaIds.java reads and makes the same ids) ----
  const songId = (t) => (!t ? '' : String(t.id || t.url || `${t.platform || 'yt'}:${t.title || ''}|${t.artist || ''}`));
  // the car shows covers from the web only (ArtworkProvider fetches them)
  function artOf(t) {
    if (!t) return '';
    let art = '';
    try { art = (core().thumb && core().thumb(t)) || t.thumbnail || ''; } catch (e) { art = t.thumbnail || ''; }
    return /^https:\/\//.test(art) ? art : '';
  }
  const autoSong = (t) => ({
    id: songId(t),
    title: String(t.title || ''),
    artist: String(t.artist || ''),
    album: String(t.album || ''),
    artUrl: artOf(t),
    durationMs: Math.round((Number(t.duration) || 0) * 1000),
  });
  const autoSongs = (list) => (Array.isArray(list) ? list.filter(Boolean).map(autoSong) : []);
  function playlistArt(pl) {
    if (pl && /^https:\/\//.test(pl.cover || '')) return pl.cover;
    for (const t of (pl && pl.tracks) || []) { const a = artOf(t); if (a) return a; }
    return '';
  }
  // the songs found by the car's last search, which its results point at ("song/search/<n>/...")
  let searchResults = [];

  // the list a car id names, as the app would play it (with the context the app gives it, for shuffle)
  function listFor(name) {
    const st = core().state;
    if (name === 'fav') return { list: st.favorites || [], context: 'favorites' };
    if (name === 'recent') return { list: st.history || [], context: 'history' };
    // the queue as it plays from now on: the song playing, the songs queued by hand, the rest of the list
    if (name === 'queue') return { list: upNext(), context: 'queue' };
    if (name === 'search') return { list: searchResults, context: 'search' };
    if (name.startsWith('pl:')) {
      const id = decode(name.slice(3));
      const pl = (st.playlists || []).find((p) => String(p.id || p.name || '') === id);
      return pl ? { list: pl.tracks || [], context: 'playlist' } : null;
    }
    return null;
  }
  const upNext = () => {
    const c = core();
    if (c && typeof c.upNext === 'function') return c.upNext();
    const st = (c && c.state) || {};
    return (st.queue || []).slice(Math.max(0, st.queueIndex));
  };
  // a place in upNext() picked in the car: that song plays from there (nothing is reordered)
  function playUpNext(i) {
    const c = core();
    if (typeof c.playUpNext === 'function') { c.playUpNext(i); return; }
    const st = c.state;
    const at = Math.max(0, st.queueIndex) + i;
    if (st.queue && st.queue[at]) c.playTrack(st.queue[at], st.queue, at, 'queue');
  }
  const decode = (s) => { try { return decodeURIComponent(s); } catch (e) { return s; } };
  // a song the library search found (no page answered): looked up anywhere in the library by its id
  function findInLibrary(id) {
    const st = core().state;
    const pools = [st.favorites, st.history, st.queue, ...(st.playlists || []).map((p) => p.tracks)];
    for (const pool of pools) {
      const t = (pool || []).find((x) => songId(x) === id);
      if (t) return t;
    }
    return null;
  }

  // What the car asked to play (see MediaIds.java). A song plays with its list after it, so Next goes on through
  // that list, shuffled with shuffle on, as when it is tapped in the app.
  function playMediaId(mediaId) {
    const c = core();
    const parts = String(mediaId || '').split('/');
    if (parts[0] === 'shuffle') {
      const l = listFor(parts.slice(1).join('/'));
      if (l && l.list.length) c.shufflePlay(l.list, l.context);
      return;
    }
    if (parts[0].startsWith('pl:') && parts.length === 1) {
      // the play button on a playlist: from the start, or from a random song with shuffle on
      const l = listFor(parts[0]);
      if (!l || !l.list.length) return;
      if (c.state.isShuffle) c.shufflePlay(l.list, l.context);
      else c.playTrack(l.list[0], l.list, 0, l.context);
      return;
    }
    if (parts[0] !== 'song' || parts.length < 4) return;
    const id = decode(parts.slice(3).join('/'));
    if (parts[1] === 'lib') {
      const t = findInLibrary(id);
      if (t) c.playTrack(t, [t], 0);
      return;
    }
    const l = listFor(parts[1]);
    if (!l) return;
    let i = Number(parts[2]);
    // the list changed since the car got it: the song is looked up by its id
    if (!(i >= 0 && l.list[i] && songId(l.list[i]) === id)) i = l.list.findIndex((t) => songId(t) === id);
    if (i < 0) return;
    // the queue as it is: a song picked there plays from its place, nothing is reordered
    if (parts[1] === 'queue') { playUpNext(i); return; }
    c.playTrack(l.list[i], l.list, i, l.context);
  }

  // A search in the car (typed, or said): online like the app's own search, else the library by title and artist
  async function search(query) {
    const q = String(query || '').trim();
    const c = core();
    const st = c && c.state;
    if (!q || !st) return [];
    if (navigator.onLine !== false && typeof c.base === 'function') {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 6000);
        const res = await fetch(`${c.base()}/api/search?q=${encodeURIComponent(q)}&platform=${encodeURIComponent(st.platform || 'youtube')}&limit=20`, { signal: ctrl.signal });
        clearTimeout(timer);
        const data = await res.json();
        if (data && data.success && Array.isArray(data.tracks) && data.tracks.length) return data.tracks;
      } catch (e) {}
    }
    const ql = q.toLowerCase();
    const seen = new Set();
    const out = [];
    const pool = [...(st.favorites || []), ...(st.history || []), ...(st.playlists || []).flatMap((p) => (p && p.tracks) || [])];
    for (const t of pool) {
      const id = songId(t);
      if (!id || seen.has(id) || !`${t.title || ''} ${t.artist || ''}`.toLowerCase().includes(ql)) continue;
      seen.add(id);
      out.push(t);
      if (out.length >= 25) break;
    }
    return out;
  }

  // "Play ... on Muriel": the first song found, with the rest of the results after it. Nothing said: what was playing.
  async function playFromSearch(query) {
    const c = core();
    if (!String(query || '').trim()) {
      if (c.state.currentTrack && !c.state.isPlaying) c.togglePlay();
      else if (!c.state.currentTrack && (c.state.favorites || []).length) c.shufflePlay(c.state.favorites, 'favorites');
      return;
    }
    const found = await search(query);
    searchResults = found;
    if (found[0]) c.playTrack(found[0], found, 0, 'search');
  }

  // The library for the car's lists. Sent when it changes (and kept by the app for when the car opens Muriel
  // without the page), not on every song.
  let libTimer = 0;
  let lastLibrary = '';
  function syncLibrary() {
    clearTimeout(libTimer);
    libTimer = setTimeout(() => {
      const st = core() && core().state;
      if (!st) return;
      const lib = {
        favorites: autoSongs(st.favorites),
        recent: autoSongs((st.history || []).slice(0, 100)),
        playlists: (st.playlists || []).map((pl) => ({
          id: String(pl.id || pl.name || ''),
          title: String(pl.name || ''),
          artUrl: playlistArt(pl),
          tracks: autoSongs(pl.tracks),
        })),
      };
      const json = JSON.stringify(lib);
      if (json === lastLibrary) return;
      lastLibrary = json;
      auto.syncLibrary(lib).catch(() => {});
    }, 1000);
  }

  // The queue from the song playing on, in the order it plays: the songs queued by hand first, then the rest of the
  // list (shuffled with shuffle on). The car's queue button; an item's id is its place here (0: the song playing).
  let queueTimer = 0;
  let lastQueue = '';
  function syncQueue() {
    clearTimeout(queueTimer);
    queueTimer = setTimeout(() => {
      const st = core() && core().state;
      if (!st) return;
      const tracks = autoSongs(upNext().slice(0, 100));
      const key = tracks.map((t) => t.id).join('\n');
      if (key === lastQueue) return;
      lastQueue = key;
      auto.syncQueue({ tracks, index: 0 }).catch(() => {});
    }, 300);
  }

  // The line of the lyrics being sung, for the car's screen and the lock screen (MediaControlsPlugin.metadata)
  let lyricIdx = -2;
  let lyricTrack = null;
  function syncLyricLine() {
    const c = core();
    const st = c && c.state;
    const a = c && c.audio;
    if (!st || !a) return;
    if (st.currentTrack !== lyricTrack) { lyricTrack = st.currentTrack; lyricIdx = -2; }
    const lines = Array.isArray(st.syncedLyrics) ? st.syncedLyrics : [];
    const cur = a.currentTime || 0;
    let idx = -1;
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i] && Number(lines[i].time);
      if (!Number.isFinite(t) || t < 0) continue;
      if (t <= cur) idx = i; else break;
    }
    if (idx === lyricIdx) return;
    lyricIdx = idx;
    const text = (l) => (l ? String(l.text || '').replace(/<[^>]+>/g, '').trim() : '');
    tryCall(plugin, 'updateLyricLine', { line: idx >= 0 ? text(lines[idx]) : '', next: idx >= 0 ? text(lines[idx + 1]) : '' });
  }

  function send() {
    pending = 0;
    const c = core();
    const t = c && c.state.currentTrack;
    const a = c && c.audio;
    if (!t || !a) return;
    let art = '';
    try { art = (c.thumb && c.thumb(t)) || t.thumbnail || ''; } catch (e) { art = t.thumbnail || ''; }
    const duration = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : Number(t.duration) || 0;
    plugin.update({
      title: t.title || '',
      artist: t.artist || '',
      album: t.album || '',
      artwork: /^https:\/\//.test(art) ? art : '',
      duration,
      position: Math.min(a.currentTime || 0, duration || Infinity),
      playing: !!c.state.isPlaying,
      // between two songs nothing plays, but Muriel still has to stay in the foreground (see MediaControlsPlugin)
      loading: !c.state.isPlaying && !!c.state.trackLoading,
      rate: a.playbackRate || 1,
      shuffle: !!c.state.isShuffle,
      repeat: c.state.repeatMode || (c.state.isRepeat ? 'one' : 'off'), // 'off', 'all' or 'one'
      island: islandMode(),
      // the heart in Android Auto, and the song marked in its queue list
      favorite: !!(c.isFavorite && c.isFavorite(t)),
      queueIndex: 0, // the song playing is the first one of the car's queue (syncQueue)
    }).catch(() => {});
  }
  // several events arrive together on a song change; send once
  const update = () => { if (!pending) pending = setTimeout(send, 80); };

  // For the island row in Settings (mobile-ui.js). status(): { supported (Android 16+), vendor ('vivo', 'oplus',
  // 'xiaomi', 'samsung', 'honor' or 'other'), defaultOn, notifications (allowed), promoted (the phone's switch for
  // live updates) }. allow(): asks for notifications or opens that switch, whichever is missing; resolves with status.
  const ask = (method, ...args) => Promise.resolve().then(() => plugin[method](...args)).then((s) => s || {}).catch(() => ({}));
  const island = window.MurielIsland = {
    status: () => ask('islandStatus'),
    enabled: (status) => (islandMode() === 'auto' ? !!(status && status.defaultOn) : islandMode() === 'on'),
    setEnabled: (on) => { localStorage.setItem(ISLAND, on ? 'on' : 'off'); update(); },
    allow: (opts) => ask('allowIsland', opts),
    // back from the phone's settings: a switch turned on there shows the island right away
    refresh: () => update(),
  };

  // Some phones stop apps in the background to save battery, music or not. For the "Play in the background"
  // row in Settings (mobile-ui.js), and asked once by itself when the first song starts.
  const background = window.MurielBackground = {
    allowed: () => plugin.backgroundStatus().then((r) => !!(r && r.unrestricted)).catch(() => true),
    // resolves with the answer once the system dialog is closed
    allow: () => plugin.allowBackground().then((r) => !!(r && r.unrestricted)).catch(() => false),
  };
  const ASKED = 'muriel_bg_asked';
  // Android 13+ shows an app's notifications only once it asked for them; many phones hide the playback notification
  // too, and then there is no play button after a game or a call took the music (#25). The island needs them as
  // well. Asked once, after the battery question (the key is older than this: phones asked for the island aren't
  // asked again). Before Android 13 notifications are on unless turned off, and then this does nothing.
  const NOTIFY_ASKED = 'muriel_island_asked';
  const askNotificationsOnce = () => island.status().then((s) => {
    if (s.notifications !== false || localStorage.getItem(NOTIFY_ASKED) || document.hidden) return;
    localStorage.setItem(NOTIFY_ASKED, '1');
    return island.allow({ settings: false });
  });
  const askOnce = () => {
    const first = localStorage.getItem(ASKED) || document.hidden ? Promise.resolve()
      : (localStorage.setItem(ASKED, '1'), background.allowed().then((ok) => { if (!ok) return background.allow(); }));
    first.then(askNotificationsOnce).catch(() => {});
  };

  function hook() {
    const c = core();
    if (!c || !c.audio) return;
    window.addEventListener('muriel:track', () => { update(); syncQueue(); syncLibrary(); });
    window.addEventListener('muriel:loading', update);
    window.addEventListener('muriel:modes', () => { update(); syncQueue(); });
    window.addEventListener('muriel:queue', () => { update(); syncQueue(); });
    // favorites (the heart follows) and playlists
    window.addEventListener('muriel:library', () => { update(); syncLibrary(); });
    window.addEventListener('muriel:lyrics', () => { lyricIdx = -2; syncLyricLine(); });
    ['playing', 'pause', 'seeked', 'ratechange', 'durationchange', 'ended'].forEach((ev) => c.audio.addEventListener(ev, update));
    c.audio.addEventListener('timeupdate', syncLyricLine);
    c.audio.addEventListener('seeked', () => { lyricIdx = -2; syncLyricLine(); });
    c.audio.addEventListener('playing', askOnce, { once: true });
    plugin.addListener('action', ({ action, position, mediaId, query, index } = {}) => {
      const cc = core();
      const st = cc.state;
      if (action === 'play') { if (!st.isPlaying) cc.togglePlay(); }
      else if (action === 'pause') { if (st.isPlaying) cc.togglePlay(); }
      else if (action === 'next') cc.next();
      else if (action === 'prev') cc.prev();
      else if (action === 'seek' && Number.isFinite(position)) cc.seek(position);
      else if (action === 'shuffle') cc.toggleShuffle();
      else if (action === 'repeat') cc.toggleRepeat();
      else if (action === 'favorite') { if (st.currentTrack) cc.toggleFavorite(st.currentTrack); }
      // Android Auto: a song or Shuffle play picked in its lists, a song in its queue list, a voice request
      else if (action === 'playMediaId') playMediaId(mediaId);
      else if (action === 'skipToQueueItem') {
        const i = Number(index);
        if (Number.isInteger(i) && i > 0) playUpNext(i);
      } else if (action === 'playFromSearch') playFromSearch(query);
      // the native side already counts play / next / previous as playing; if nothing started, it hears so
      update();
    });
    auto.addListener('search', async ({ query } = {}) => {
      let found = [];
      try { found = await search(query); } catch (e) {}
      searchResults = found;
      auto.searchResults({ results: autoSongs(found.slice(0, 25)) }).catch(() => {});
    });
    syncLibrary();
    syncQueue();
  }
  if (window.MurielCore) hook(); else window.addEventListener('muriel:ready', hook, { once: true });
};
