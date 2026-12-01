import { readFileSync, writeFileSync } from 'node:fs';

const raw = readFileSync('app.js', 'utf8');
writeFileSync('app.js.bak', raw, 'utf8');

const hasCrlf = raw.includes('\r\n');
let norm = raw.replace(/\r\n/g, '\n');

function replaceRange(startMarker, endMarker, replacement, label) {
  const s = norm.indexOf(startMarker);
  const e = s === -1 ? -1 : norm.indexOf(endMarker, s);
  if (s === -1 || e === -1) {
    throw new Error(`Blocco non trovato: ${label}`);
  }
  norm = norm.slice(0, s) + replacement + norm.slice(e);
}

// 1. Pulisci il doppio shuffleArrayInPlace / applyQueueShuffle
replaceRange(
  '  function shuffleArrayInPlace(arr) {',
  "  // A song that can't be played",
  `  function shuffleArrayInPlace(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function applyQueueShuffle(on) {
    const q = state.queue || [];
    if (q.length < 2) return;
    const cur = (state.queueIndex >= 0 && state.queueIndex < q.length) ? q[state.queueIndex] : state.currentTrack;

    if (on) {
      if (!Array.isArray(state.unshuffledQueue) || !state.unshuffledQueue.length) {
        state.unshuffledQueue = [...q];
      }
      const rest = cur ? q.filter((_, i) => i !== state.queueIndex) : [...q];
      shuffleArrayInPlace(rest);
      state.queue = cur ? [cur, ...rest] : rest;
      state.queueIndex = cur ? 0 : -1;
      state.queueHistory = state.queueIndex >= 0 ? [state.queueIndex] : [];
    } else if (Array.isArray(state.unshuffledQueue) && state.unshuffledQueue.length) {
      const restored = [...state.unshuffledQueue];
      state.unshuffledQueue = null;
      let idx = cur ? restored.indexOf(cur) : -1;
      if (idx === -1 && cur) idx = restored.findIndex(t => isSameTrack(t, cur));
      state.queue = restored;
      state.queueIndex = idx >= 0 ? idx : 0;
      state.queueHistory = [state.queueIndex];
    }

    shuffleBag.queue = state.queue;
    shuffleBag.played = new Set(cur ? [cur] : []);
    shuffleBag.next = [];
    shuffleBag.planned = null;
    state.nextTrackPrefetched = false;
    updateQueueBadge();
    if (state.isRightPanelOpen && state.drawerTab === 'queue') renderQueueView();
  }
`,
  'shuffle helpers'
);

// 2. Sistema if (queueList) dentro playTrack
replaceRange(
  '    if (queueList) {\n      state.queue = [...queueList];',
  '\n    updateQueueBadge();',
  `    if (queueList) {
      if (context === 'queue') {
        state.queue = queueList === state.queue ? state.queue : [...queueList];
        if (startIndex >= 0 && startIndex < state.queue.length && isSameTrack(state.queue[startIndex], track)) {
          state.queueIndex = startIndex;
        } else {
          let idx = state.queue.indexOf(track);
          if (idx === -1) idx = state.queue.findIndex(t => isSameTrack(t, track));
          state.queueIndex = idx;
        }
      } else {
        state.unshuffledQueue = [...queueList];
        if (state.isShuffle && context !== 'wave' && queueList.length > 1) {
          let pickedIdx = (startIndex >= 0 && startIndex < queueList.length && isSameTrack(queueList[startIndex], track))
            ? startIndex
            : queueList.findIndex(t => isSameTrack(t, track));
          const picked = pickedIdx >= 0 ? queueList[pickedIdx] : track;
          const rest = queueList.filter((_, i) => i !== pickedIdx);
          shuffleArrayInPlace(rest);
          state.queue = [picked, ...rest];
          state.queueIndex = 0;
        } else {
          state.queue = [...queueList];
          if (startIndex >= 0 && startIndex < state.queue.length && isSameTrack(state.queue[startIndex], track)) {
            state.queueIndex = startIndex;
          } else {
            state.queueIndex = state.queue.findIndex(t => isSameTrack(t, track));
          }
        }
      }
      if (state.queueIndex === -1) {
        state.queue.unshift(track);
        state.queueIndex = 0;
      }
      shuffleBag.queue = state.queue;
      shuffleBag.played = new Set([state.queue[state.queueIndex]]);
      shuffleBag.next = [];
      shuffleBag.planned = null;
      state.queueHistory = [state.queueIndex];
    } else {
      let existingIndex = state.queue.indexOf(track);
      if (existingIndex === -1) existingIndex = state.queue.findIndex(t => isSameTrack(t, track));
      if (existingIndex === -1) {
        state.queue.push(track);
        state.queueIndex = state.queue.length - 1;
      } else {
        state.queueIndex = existingIndex;
      }
      state.queueHistory = [state.queueIndex];
    }`,
  'playTrack queueList'
);

// 3. Sistema playNextSong()
replaceRange(
  '  function playNextSong() {',
  '\n\n  function playPrev() {',
  `  function playNextSong() {
    if (state.queue.length === 0) return;

    if (!state._isNaturalEnding && state.myWaveActive && state.currentTrack) {
      const cur = (el.nativeAudio && typeof el.nativeAudio.currentTime === 'number') ? el.nativeAudio.currentTime : 0;
      if (cur < 12 && typeof recordWaveSkip === 'function') {
        recordWaveSkip(state.currentTrack);
        state._skipRecordedFor = (typeof getTrackCanonicalId === 'function' ? getTrackCanonicalId(state.currentTrack) : '') || state.currentTrack.id;
      }
    }

    let nextIdx = state.queueIndex + 1;
    while (nextIdx < state.queue.length && isBlocked(state.queue[nextIdx])) nextIdx++;
    if (nextIdx >= state.queue.length) {
      if (state.myWaveActive && typeof extendMyWaveQueue === 'function') {
        const tok = state.loadToken;
        setTrackLoading(true);
        const done = () => { if (tok === state.loadToken) setTrackLoading(false); };
        extendMyWaveQueue().then(added => {
          if (added && tok === state.loadToken && state.queueIndex + 1 < state.queue.length) {
            playNext();
          } else done();
        }, done);
        return;
      }
      if (state.isShuffle && state.queue.length > 2) {
        const cur = state.queue[state.queueIndex];
        const rest = state.queue.filter((_, i) => i !== state.queueIndex);
        shuffleArrayInPlace(rest);
        state.queue = cur ? [cur, ...rest] : rest;
        nextIdx = cur && state.queue.length > 1 ? 1 : 0;
        while (nextIdx < state.queue.length && isBlocked(state.queue[nextIdx])) nextIdx++;
        if (nextIdx >= state.queue.length) nextIdx = 0;
        updateQueueBadge();
      } else {
        nextIdx = 0;
        while (nextIdx < state.queueIndex && isBlocked(state.queue[nextIdx])) nextIdx++;
      }
    }
    state.queueIndex = nextIdx;
    recordPlayedIndex(nextIdx);
    playTrack(state.queue[nextIdx]);

    if (state.myWaveActive && state.queueIndex >= state.queue.length - 3 && typeof extendMyWaveQueue === 'function') {
      extendMyWaveQueue();
    }
  }`,
  'playNextSong'
);

// 4. Sistema setShuffle(on)
replaceRange(
  '  function setShuffle(on) {',
  '\n  if (el.btnShuffle) {',
  `  function setShuffle(on) {
    const next = !!on;
    const changed = state.isShuffle !== next;
    state.isShuffle = next;
    localStorage.setItem('muriel_shuffle', state.isShuffle ? '1' : '0');
    if (el.btnShuffle) el.btnShuffle.classList.toggle('active', state.isShuffle);
    if (el.btnTvkShuffle) {
      el.btnTvkShuffle.classList.toggle('active', state.isShuffle);
      el.btnTvkShuffle.setAttribute('aria-pressed', String(state.isShuffle));
    }
    if (changed) applyQueueShuffle(state.isShuffle);
    window.dispatchEvent(new Event('muriel:modes'));
  }`,
  'setShuffle'
);

// 5. Eventi Android Auto su preferiti e playlist
if (!norm.includes("updateFavoritesBadge();\n    window.dispatchEvent(new Event('muriel:library'))")) {
  norm = norm.replace(
    '    updateFavoritesBadge();\n    updateFavoriteIcon();',
    "    updateFavoritesBadge();\n    window.dispatchEvent(new Event('muriel:library'));\n    updateFavoriteIcon();"
  );
}
if (!norm.includes("function renderPlaylistsList() {\n    window.dispatchEvent(new Event('muriel:library'))")) {
  norm = norm.replace(
    '  function renderPlaylistsList() {\n    renderHomePlaylists();',
    "  function renderPlaylistsList() {\n    window.dispatchEvent(new Event('muriel:library'));\n    renderHomePlaylists();"
  );
}

writeFileSync('app.js', hasCrlf ? norm.replace(/\n/g, '\r\n') : norm, 'utf8');
console.log('app.js sistemato con successo!');