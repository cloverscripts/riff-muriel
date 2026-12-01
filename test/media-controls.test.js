'use strict';

// mobile/media-controls.js: the Android "now playing" notification / lock-screen controls.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const path = require('path');

function setup(platform = 'android', { unrestricted = true, island = null } = {}) {
  const calls = [];
  const asked = [];
  // what went to Android Auto's side (MurielAndroidAuto)
  const autoCalls = [];
  let actionListener = null;
  let searchListener = null;
  const plugin = {
    update: (data) => { calls.push(data); return Promise.resolve(); },
    addListener: (name, cb) => {
      if (name === 'action') actionListener = cb;
      if (name === 'search') searchListener = cb;
      return Promise.resolve({ remove() {} });
    },
    syncLibrary: (data) => { autoCalls.push(['library', data]); return Promise.resolve(); },
    syncQueue: (data) => { autoCalls.push(['queue', data]); return Promise.resolve(); },
    searchResults: (data) => { autoCalls.push(['results', data]); return Promise.resolve(); },
    backgroundStatus: () => Promise.resolve({ unrestricted }),
    allowBackground: () => { asked.push('allow'); return Promise.resolve(); },
    // like an older native side when null: the call fails
    islandStatus: () => (island ? Promise.resolve(island) : Promise.reject(new Error('not implemented'))),
    allowIsland: (opts) => { asked.push(`island ${JSON.stringify(opts || {})}`); return Promise.resolve(island); },
  };
  const fakeCore = { Capacitor: { getPlatform: () => platform }, registerPlugin: () => plugin };
  const origLoad = Module._load;
  Module._load = function (request, ...rest) { return request === '@capacitor/core' ? fakeCore : origLoad.call(this, request, ...rest); };
  const file = path.join(__dirname, '../mobile/media-controls.js');
  delete require.cache[file];
  const audio = new EventTarget();
  Object.assign(audio, { paused: true, currentTime: 0, duration: NaN, playbackRate: 1 });
  const did = [];
  const state = { currentTrack: null, isPlaying: false };
  global.window = new EventTarget();
  const store = new Map();
  global.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  global.document = { hidden: false };
  window.MurielCore = {
    state, audio, thumb: (t) => t.thumbnail,
    togglePlay: () => { did.push('toggle'); state.isPlaying = !state.isPlaying; },
    next: () => did.push('next'), prev: () => did.push('prev'), seek: (s) => did.push(`seek ${s}`),
  };
  try { require(file)(); } finally { Module._load = origLoad; }
  return { calls, asked, audio, state, did, autoCalls, action: (a) => actionListener(a), search: (q) => searchListener({ query: q }) };
}

const tick = () => new Promise((r) => setTimeout(r, 120));

test('one update per song change with title, cover, length and play state', async () => {
  const { calls, audio, state } = setup();
  state.currentTrack = { title: 'Song', artist: 'Someone', duration: 200, thumbnail: 'https://i.ytimg.com/vi/a/mqdefault.jpg' };
  state.isPlaying = true;
  window.dispatchEvent(new Event('muriel:track'));
  Object.assign(audio, { currentTime: 3, duration: 201.5 });
  audio.dispatchEvent(new Event('durationchange'));
  audio.dispatchEvent(new Event('playing'));
  await tick();
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(calls[0], { title: 'Song', artist: 'Someone', album: '', artwork: 'https://i.ytimg.com/vi/a/mqdefault.jpg', duration: 201.5, position: 3, playing: true, loading: false, rate: 1, shuffle: false, repeat: 'off', island: 'auto', favorite: false, queueIndex: 0 });
});

test('the island setting goes along: the phone decides until it is picked, then on or off', async () => {
  const { calls, state } = setup();
  state.currentTrack = { title: 'T' };
  assert.strictEqual(window.MurielIsland.enabled({ defaultOn: true }), true);
  assert.strictEqual(window.MurielIsland.enabled({ defaultOn: false }), false);
  window.MurielIsland.setEnabled(true);
  await tick();
  assert.strictEqual(calls[0].island, 'on');
  assert.strictEqual(window.MurielIsland.enabled({ defaultOn: false }), true);
  window.MurielIsland.setEnabled(false);
  await tick();
  assert.strictEqual(calls[1].island, 'off');
  assert.strictEqual(window.MurielIsland.enabled({ defaultOn: true }), false);
});

test('island status survives a native side without it', async () => {
  setup();
  assert.deepStrictEqual(await window.MurielIsland.status(), {});
  assert.strictEqual(window.MurielIsland.enabled({}), false);
});

test('notifications are asked for once, after the battery question, island or not (#25)', async () => {
  const off = { supported: true, vendor: 'vivo', defaultOn: true, notifications: false, promoted: true };
  const vivo = setup('android', { unrestricted: false, island: off });
  vivo.audio.dispatchEvent(new Event('playing'));
  vivo.audio.dispatchEvent(new Event('playing'));
  await tick();
  // never opens Settings by itself
  assert.deepStrictEqual(vivo.asked, ['allow', 'island {"settings":false}']);
  // the playback notification needs them too: also asked with the island off, or before Android 16
  for (const island of [{ ...off, defaultOn: false }, { ...off, supported: false, defaultOn: false }]) {
    const other = setup('android', { island });
    other.audio.dispatchEvent(new Event('playing'));
    await tick();
    assert.deepStrictEqual(other.asked, ['island {"settings":false}']);
  }
  // notifications already allowed, or no answer from the phone: nothing to ask
  for (const island of [{ ...off, notifications: true }, {}]) {
    const other = setup('android', { island });
    other.audio.dispatchEvent(new Event('playing'));
    await tick();
    assert.deepStrictEqual(other.asked, []);
  }
});

test('the gap while the next song downloads is reported as loading, not as a pause', async () => {
  const { calls, audio, state } = setup();
  state.currentTrack = { title: 'One', duration: 100 };
  state.isPlaying = true;
  audio.dispatchEvent(new Event('playing'));
  await tick();
  // the song ends: app.js pauses, then starts loading the next one
  state.isPlaying = false;
  audio.dispatchEvent(new Event('pause'));
  state.currentTrack = { title: 'Two', duration: 100 };
  state.trackLoading = true;
  window.dispatchEvent(new Event('muriel:loading'));
  await tick();
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(calls[1].title, 'Two');
  assert.strictEqual(calls[1].playing, false);
  assert.strictEqual(calls[1].loading, true);
  state.isPlaying = true;
  state.trackLoading = false;
  audio.dispatchEvent(new Event('playing'));
  await tick();
  assert.deepStrictEqual([calls[2].playing, calls[2].loading], [true, false]);
});

test('a button press is answered with the real state, even when it changed nothing', async () => {
  const { calls, state, action } = setup();
  state.currentTrack = { title: 'T' };
  window.MurielCore.togglePlay = () => {}; // nothing to resume
  action({ action: 'play' });
  await tick();
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].playing, false);
  assert.strictEqual(calls[0].loading, false);
});

test('asks once to keep running in the background, when the first song starts', async () => {
  const restricted = setup('android', { unrestricted: false });
  restricted.audio.dispatchEvent(new Event('playing'));
  restricted.audio.dispatchEvent(new Event('playing'));
  await tick();
  assert.deepStrictEqual(restricted.asked, ['allow']);
  const fine = setup('android', { unrestricted: true });
  fine.audio.dispatchEvent(new Event('playing'));
  await tick();
  assert.deepStrictEqual(fine.asked, []);
});

test('notification buttons drive the player', () => {
  const { state, did, action } = setup();
  state.isPlaying = true;
  action({ action: 'play' });
  action({ action: 'pause' });
  action({ action: 'pause' });
  action({ action: 'next' });
  action({ action: 'prev' });
  action({ action: 'seek', position: 42 });
  assert.deepStrictEqual(did, ['toggle', 'next', 'prev', 'seek 42']);
});

test('shuffle and repeat: their state goes to the player, and its buttons toggle them', async () => {
  const { calls, state, did, action } = setup();
  state.currentTrack = { title: 'T' };
  Object.assign(window.MurielCore, {
    toggleShuffle: () => { did.push('shuffle'); state.isShuffle = !state.isShuffle; },
    // like the app's button: off, the playlist, the song
    toggleRepeat: () => { did.push('repeat'); state.repeatMode = { off: 'all', all: 'one', one: 'off' }[state.repeatMode || 'off']; },
  });
  action({ action: 'shuffle' });
  await tick();
  assert.deepStrictEqual([calls[0].shuffle, calls[0].repeat], [true, 'off']);
  action({ action: 'repeat' });
  await tick();
  assert.deepStrictEqual([calls[1].shuffle, calls[1].repeat], [true, 'all']);
  action({ action: 'repeat' });
  await tick();
  assert.strictEqual(calls[2].repeat, 'one');
  // toggled inside the app: the notification follows
  state.isShuffle = false;
  window.dispatchEvent(new Event('muriel:modes'));
  await tick();
  assert.strictEqual(calls[3].shuffle, false);
  assert.deepStrictEqual(did, ['shuffle', 'repeat', 'repeat']);
});

// ---- Android Auto ----

// a library and a player that record what they were asked to play
function autoSetup() {
  const s = setup();
  const songs = (prefix, n) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, title: `${prefix} ${i}`, artist: 'A', thumbnail: `https://i.ytimg.com/vi/${prefix}${i}/mqdefault.jpg` }));
  Object.assign(s.state, {
    favorites: songs('f', 3),
    history: songs('h', 2),
    playlists: [{ id: 'pl/1', name: 'Road trip', tracks: songs('p', 4) }],
    queue: songs('q', 5),
    queueIndex: 2,
    priorityQueue: songs('m', 1),
  });
  s.state.currentTrack = s.state.queue[2];
  s.played = [];
  Object.assign(window.MurielCore, {
    playTrack: (t, list, i, context) => s.played.push({ id: t.id, list, i, context }),
    shufflePlay: (list, context) => s.played.push({ shuffle: true, list, context }),
    isFavorite: (t) => t.id === 'f0',
    toggleFavorite: (t) => s.did.push(`fav ${t.id}`),
    base: () => 'http://127.0.0.1:1',
    // as app.js has it: the song playing, the songs queued by hand, the rest of the list
    upNext: () => [s.state.currentTrack, ...s.state.priorityQueue, ...s.state.queue.slice(s.state.queueIndex + 1)],
    playUpNext: (k) => s.played.push({ upNext: k }),
  });
  return s;
}
const waitSync = () => new Promise((r) => setTimeout(r, 1100));

test('Android Auto gets the library once, and again only when it changed', async () => {
  const { autoCalls, state } = autoSetup();
  window.dispatchEvent(new Event('muriel:library'));
  await waitSync();
  const libs = autoCalls.filter((c) => c[0] === 'library');
  assert.strictEqual(libs.length, 1);
  const lib = libs[0][1];
  assert.deepStrictEqual(lib.favorites.map((t) => t.id), ['f0', 'f1', 'f2']);
  assert.deepStrictEqual(lib.favorites[0], { id: 'f0', title: 'f 0', artist: 'A', album: '', artUrl: 'https://i.ytimg.com/vi/f0/mqdefault.jpg', durationMs: 0 });
  assert.deepStrictEqual(lib.playlists.map((p) => [p.id, p.title, p.tracks.length, p.artUrl]), [['pl/1', 'Road trip', 4, 'https://i.ytimg.com/vi/p0/mqdefault.jpg']]);
  // a song change with the same library sends nothing new
  window.dispatchEvent(new Event('muriel:track'));
  await waitSync();
  assert.strictEqual(autoCalls.filter((c) => c[0] === 'library').length, 1);
  state.favorites = state.favorites.slice(1);
  window.dispatchEvent(new Event('muriel:library'));
  await waitSync();
  assert.strictEqual(autoCalls.filter((c) => c[0] === 'library').length, 2);
});

test('the car gets the queue from the song playing on: the songs queued by hand, then the rest of the list', async () => {
  const { autoCalls } = autoSetup();
  window.dispatchEvent(new Event('muriel:queue'));
  await tick();
  await tick();
  await tick();
  const q = autoCalls.filter((c) => c[0] === 'queue').pop()[1];
  assert.strictEqual(q.index, 0);
  assert.deepStrictEqual(q.tracks.map((t) => t.id), ['q2', 'm0', 'q3', 'q4']);
});

test('a song picked in the car plays its own list from there (as a tap in the app does)', () => {
  const { action, played, state } = autoSetup();
  // MurielAutoMediaService ids: song/<list>/<index>/<song id>, the playlist id URI-encoded
  action({ action: 'playMediaId', mediaId: 'song/pl:pl%2F1/2/p2' });
  action({ action: 'playMediaId', mediaId: 'song/fav/1/f1' });
  action({ action: 'playMediaId', mediaId: 'song/recent/0/h0' });
  assert.deepStrictEqual(played.map((p) => [p.id, p.i, p.context]), [['p2', 2, 'playlist'], ['f1', 1, 'favorites'], ['h0', 0, 'history']]);
  assert.strictEqual(played[0].list, state.playlists[0].tracks);
  // the list changed since the car got it: found by the song's id
  action({ action: 'playMediaId', mediaId: 'song/fav/0/f2' });
  assert.deepStrictEqual([played[3].id, played[3].i], ['f2', 2]);
  // gone: nothing plays
  action({ action: 'playMediaId', mediaId: 'song/fav/0/nope' });
  assert.strictEqual(played.length, 4);
});

test('Shuffle play and a playlist\'s play button in the car', () => {
  const { action, played, state } = autoSetup();
  action({ action: 'playMediaId', mediaId: 'shuffle/fav' });
  action({ action: 'playMediaId', mediaId: 'shuffle/pl:pl%2F1' });
  assert.deepStrictEqual(played.map((p) => [p.shuffle, p.context]), [[true, 'favorites'], [true, 'playlist']]);
  // the play button on a playlist: from the start with shuffle off, from a random song with it on
  action({ action: 'playMediaId', mediaId: 'pl:pl%2F1' });
  assert.deepStrictEqual([played[2].id, played[2].i, played[2].context], ['p0', 0, 'playlist']);
  state.isShuffle = true;
  action({ action: 'playMediaId', mediaId: 'pl:pl%2F1' });
  assert.strictEqual(played[3].shuffle, true);
});

test('a song in the car\'s queue list plays from its place in the queue', () => {
  const { action, played } = autoSetup();
  action({ action: 'skipToQueueItem', index: 3 });
  // the same list in the car's Queue tab: song/queue/<place>/<song id>
  action({ action: 'playMediaId', mediaId: 'song/queue/1/m0' });
  // the song playing itself: nothing
  action({ action: 'skipToQueueItem', index: 0 });
  assert.deepStrictEqual(played, [{ upNext: 3 }, { upNext: 1 }]);
});

test('the car\'s heart: its state goes along, and it toggles the song playing', async () => {
  const { action, calls, did, state } = autoSetup();
  state.currentTrack = state.favorites[0];
  window.dispatchEvent(new Event('muriel:track'));
  await tick();
  assert.strictEqual(calls[0].favorite, true);
  assert.strictEqual(calls[0].queueIndex, 0);
  action({ action: 'favorite' });
  assert.deepStrictEqual(did, ['fav f0']);
});

test('a search in the car without the internet looks through the library, and its results play', async () => {
  const s = autoSetup();
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true, writable: true });
  try {
    await s.search('p 1');
    const results = s.autoCalls.filter((c) => c[0] === 'results').pop()[1].results;
    assert.deepStrictEqual(results.map((t) => t.id), ['p1']);
    s.action({ action: 'playMediaId', mediaId: 'song/search/0/p1' });
    assert.deepStrictEqual([s.played[0].id, s.played[0].context], ['p1', 'search']);
  } finally {
    if (had) Object.defineProperty(globalThis, 'navigator', had);
    else delete globalThis.navigator;
  }
});

test('does nothing outside Android', async () => {
  const { calls, state } = setup('ios');
  state.currentTrack = { title: 'T' };
  window.dispatchEvent(new Event('muriel:track'));
  await tick();
  assert.strictEqual(calls.length, 0);
});

test.after(() => { delete global.window; delete global.localStorage; delete global.document; });
