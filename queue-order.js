// Shuffle and the queue the way Spotify does it. No DOM: app.js keeps the queue, test/queue-order.test.js runs this.
//
// Two queues, as on Spotify:
//  - the priority queue: the songs queued by hand (Play next / Add to queue). They play first, in the order they
//    were queued, and shuffle never touches them.
//  - the list that was started (the "context": a playlist, an album, favorites...), in the order it plays: with
//    shuffle on, a shuffled copy of it. The list is kept as it is beside it, so turning shuffle off goes on in the
//    list's own order from the song playing.
// When the priority queue is empty, the list goes on from where it was.
//
// Previous goes back through the songs heard before (app.js, playPrev).
(function () {
  // Fisher-Yates, in place
  function shuffle(arr, rnd) {
    const r = typeof rnd === 'function' ? rnd : Math.random;
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      const t = arr[i];
      arr[i] = arr[j];
      arr[j] = t;
    }
    return arr;
  }

  // where `track` is in `list`: the same object first (a song can be in a list twice), then the same song
  function find(list, track, same) {
    if (!track || !Array.isArray(list)) return -1;
    const i = list.indexOf(track);
    if (i >= 0 || typeof same !== 'function') return i;
    return list.findIndex((t) => same(t, track));
  }

  // A list started from one of its songs. Shuffle off: the list as it is, from that song. Shuffle on: that
  // song first, then the others in a random order (tapping a song on Spotify with shuffle on does that).
  function startOrder(list, startIndex, on, rnd) {
    const l = Array.isArray(list) ? list.slice() : [];
    const at = startIndex >= 0 && startIndex < l.length ? startIndex : 0;
    if (!on || l.length < 2) return { queue: l, index: l.length ? at : -1 };
    const picked = l[at];
    const rest = l.filter((_, i) => i !== at);
    return { queue: [picked, ...shuffle(rest, rnd)], index: 0 };
  }

  // Shuffle turned on while a song plays (as Spotify does): the song playing goes on at the top of the list, then
  // the rest of the list in a random order, every song once. index -1 (nothing of the list played yet): all of it.
  function shuffleOn({ queue, index, context, same, rnd }) {
    const q = Array.isArray(queue) ? queue : [];
    const ctx = Array.isArray(context) ? context : q;
    if (index < 0 || index >= q.length) return { queue: shuffle(ctx.slice(), rnd), index: -1 };
    const cur = q[index];
    const rest = ctx.slice();
    const i = find(rest, cur, same);
    if (i >= 0) rest.splice(i, 1);
    return { queue: [cur, ...shuffle(rest, rnd)], index: 0 };
  }

  // Shuffle turned off: the list comes back whole in its own order, at the song playing (a song that isn't in the
  // list stays, right after the last song of the list that played before it)
  function shuffleOff({ queue, index, context, same }) {
    const q = Array.isArray(queue) ? queue : [];
    if (!Array.isArray(context) || !context.length) return { queue: q, index };
    if (index < 0 || index >= q.length) return { queue: context.slice(), index: -1 };
    const cur = q[index];
    const at = find(context, cur, same);
    if (at >= 0) return { queue: [...context.slice(0, at), cur, ...context.slice(at + 1)], index: at };
    let anchor = -1;
    for (let i = index - 1; i >= 0 && anchor < 0; i--) anchor = find(context, q[i], same);
    return { queue: [...context.slice(0, anchor + 1), cur, ...context.slice(anchor + 1)], index: anchor + 1 };
  }

  // Repeat (the whole list) at the end of a shuffled queue: the list again, in a new order that doesn't
  // start with the song that just ended
  function newRound(context, last, same, rnd) {
    const order = shuffle(Array.isArray(context) ? context.slice() : [], rnd);
    const isLast = (t) => t === last || (typeof same === 'function' && last && same(t, last));
    if (order.length > 1 && last && isLast(order[0])) {
      const r = typeof rnd === 'function' ? rnd : Math.random;
      const j = 1 + Math.floor(r() * (order.length - 1));
      const t = order[0];
      order[0] = order[j];
      order[j] = t;
    }
    return order;
  }

  // A song queued by hand into the priority queue (changed in place). Play next: at the front (moved there if it is
  // queued already). Add to queue: at the end, unless it is queued already (false then).
  function addToPriority(priority, entry, playNext, same) {
    if (!Array.isArray(priority) || !entry) return false;
    const isIt = (t) => t === entry || (typeof same === 'function' && same(t, entry));
    if (playNext) {
      for (let i = priority.length - 1; i >= 0; i--) if (isIt(priority[i])) priority.splice(i, 1);
      priority.unshift(entry);
      return true;
    }
    if (priority.some(isIt)) return false;
    priority.push(entry);
    return true;
  }

  // What plays after the song playing, in order: the priority queue, then the rest of the list
  function upNext(queue, index, priority) {
    const q = Array.isArray(queue) ? queue : [];
    return [...(Array.isArray(priority) ? priority : []), ...q.slice(Math.max(-1, index) + 1)];
  }

  // Where the k-th song of upNext() is: { priority: i } or { queue: i } (null past the end)
  function upNextAt(queue, index, priority, k) {
    const p = Array.isArray(priority) ? priority.length : 0;
    if (!(k >= 0)) return null;
    if (k < p) return { priority: k };
    const i = Math.max(-1, index) + 1 + (k - p);
    return Array.isArray(queue) && i < queue.length ? { queue: i } : null;
  }

  // For saving: the list as positions in the queue where it can (a shuffled queue holds every song of it),
  // so a long playlist isn't stored twice. Songs that aren't in the queue are kept whole.
  function packContext(queue, context) {
    if (!Array.isArray(context)) return null;
    const pos = new Map();
    (queue || []).forEach((t, i) => { if (t && !pos.has(t)) pos.set(t, i); });
    return context.map((t) => (pos.has(t) ? pos.get(t) : t));
  }

  function unpackContext(queue, packed) {
    if (!Array.isArray(packed)) return null;
    const q = Array.isArray(queue) ? queue : [];
    return packed.map((v) => (typeof v === 'number' ? q[v] : v)).filter((t) => t && typeof t === 'object');
  }

  const api = { shuffle, find, startOrder, shuffleOn, shuffleOff, newRound, addToPriority, upNext, upNextAt, packContext, unpackContext };
  if (typeof module !== 'undefined') module.exports = api;
  else window.MurielQueueOrder = api;
})();
