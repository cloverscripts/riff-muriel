'use strict';

const test = require('node:test');
const assert = require('node:assert');

const QO = require('../queue-order');

const songs = (n) => Array.from({ length: n }, (_, i) => ({ id: 's' + i }));
const ids = (list) => list.map((t) => t.id);
const same = (a, b) => !!a && !!b && a.id === b.id;
// a fixed "random" so the tests don't depend on luck
function seeded(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

test('shuffle keeps every song once', () => {
  const list = songs(50);
  const out = QO.shuffle(list.slice(), seeded(1));
  assert.strictEqual(out.length, 50);
  assert.deepStrictEqual(ids(out).sort(), ids(list).sort());
  assert.notDeepStrictEqual(ids(out), ids(list));
});

test('starting a list with shuffle off plays it in order from the song tapped', () => {
  const list = songs(5);
  const r = QO.startOrder(list, 2, false);
  assert.strictEqual(r.index, 2);
  assert.deepStrictEqual(ids(r.queue), ids(list));
  assert.notStrictEqual(r.queue, list);
});

test('starting a list with shuffle on plays the song tapped first, then the rest shuffled', () => {
  const list = songs(20);
  const r = QO.startOrder(list, 7, true, seeded(2));
  assert.strictEqual(r.index, 0);
  assert.strictEqual(r.queue[0], list[7]);
  assert.strictEqual(r.queue.length, 20);
  assert.deepStrictEqual(ids(r.queue).sort(), ids(list).sort());
});

test('turning shuffle on puts the song playing on top, then the rest of the list shuffled', () => {
  const list = songs(10);
  const r = QO.shuffleOn({ queue: list.slice(), index: 3, context: list, same, rnd: seeded(3) });
  assert.strictEqual(r.index, 0);
  assert.strictEqual(r.queue[0], list[3]);
  // then the whole list but the song playing, shuffled, each song once
  const rest = r.queue.slice(1);
  assert.strictEqual(rest.length, 9);
  assert.ok(!rest.includes(list[3]));
  assert.deepStrictEqual(ids(rest).sort(), ids(list.filter((t) => t !== list[3])).sort());
  assert.notDeepStrictEqual(ids(rest), ids(list.filter((t) => t !== list[3])));
});

test('turning shuffle on or off before any song of the list played reorders all of it', () => {
  const list = songs(8);
  const on = QO.shuffleOn({ queue: list.slice(), index: -1, context: list, same, rnd: seeded(6) });
  assert.strictEqual(on.index, -1);
  assert.deepStrictEqual(ids(on.queue).sort(), ids(list).sort());
  assert.notDeepStrictEqual(ids(on.queue), ids(list));
  const off = QO.shuffleOff({ queue: on.queue, index: -1, context: list, same });
  assert.strictEqual(off.index, -1);
  assert.deepStrictEqual(ids(off.queue), ids(list));
});

test('turning shuffle off brings the list back whole, at the song playing', () => {
  const list = songs(8);
  const on = QO.shuffleOn({ queue: list.slice(), index: 2, context: list, same, rnd: seeded(4) });
  // two songs later in the shuffled order
  const playing = on.queue[2];
  const off = QO.shuffleOff({ queue: on.queue, index: 2, context: list, same });
  assert.deepStrictEqual(ids(off.queue), ids(list));
  assert.strictEqual(off.index, list.indexOf(playing));
  assert.strictEqual(off.queue[off.index], playing);
});

test('shuffle on and off again gives back the list order, never a song twice', () => {
  const list = songs(12);
  let q = { queue: list.slice(), index: 5 };
  for (let k = 0; k < 5; k++) {
    q = QO.shuffleOn({ queue: q.queue, index: q.index, context: list, same, rnd: seeded(10 + k) });
    assert.strictEqual(new Set(q.queue).size, q.queue.length);
    // two songs on
    q.index = Math.min(q.index + 2, q.queue.length - 1);
    const playing = q.queue[q.index];
    q = QO.shuffleOff({ queue: q.queue, index: q.index, context: list, same });
    assert.deepStrictEqual(ids(q.queue), ids(list));
    assert.strictEqual(q.queue[q.index], playing);
  }
});

test('a new round never starts with the song that just ended', () => {
  const list = songs(4);
  for (let seed = 1; seed < 200; seed++) {
    const order = QO.newRound(list, list[2], same, seeded(seed));
    assert.strictEqual(order.length, 4);
    assert.notStrictEqual(order[0], list[2]);
  }
  assert.deepStrictEqual(ids(QO.newRound([list[0]], list[0], same)), ['s0']);
});

test('Play next goes to the front of the priority queue, Add to queue to its end', () => {
  const p = [];
  const a = { id: 'a' }, b = { id: 'b' }, c = { id: 'c' };
  assert.strictEqual(QO.addToPriority(p, a, false, same), true);
  assert.strictEqual(QO.addToPriority(p, b, false, same), true);
  assert.strictEqual(QO.addToPriority(p, c, true, same), true);
  assert.deepStrictEqual(ids(p), ['c', 'a', 'b']);
  // Add to queue of a song queued already: left where it is
  assert.strictEqual(QO.addToPriority(p, { id: 'a' }, false, same), false);
  assert.deepStrictEqual(ids(p), ['c', 'a', 'b']);
  // Play next of a song queued already: moved to the front, once
  assert.strictEqual(QO.addToPriority(p, { id: 'b' }, true, same), true);
  assert.deepStrictEqual(ids(p), ['b', 'c', 'a']);
});

test('the priority queue plays first, in its order, whichever way shuffle is set', () => {
  const list = songs(10);
  const mine = [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }];
  const priority = mine.slice();
  // playing s4 of the list in order, then shuffle on and off: the priority queue stays as it was
  let q = { queue: list.slice(), index: 4 };
  q = QO.shuffleOn({ queue: q.queue, index: q.index, context: list, same, rnd: seeded(8) });
  assert.deepStrictEqual(ids(QO.upNext(q.queue, q.index, priority).slice(0, 3)), ['m1', 'm2', 'm3']);
  q = QO.shuffleOff({ queue: q.queue, index: q.index, context: list, same });
  assert.deepStrictEqual(ids(QO.upNext(q.queue, q.index, priority)), ['m1', 'm2', 'm3', 's5', 's6', 's7', 's8', 's9']);
  assert.deepStrictEqual(priority, mine);
});

test('a place in Up next is found in the priority queue or in the list', () => {
  const list = songs(6);
  const priority = [{ id: 'm1' }, { id: 'm2' }];
  assert.deepStrictEqual(QO.upNextAt(list, 2, priority, 0), { priority: 0 });
  assert.deepStrictEqual(QO.upNextAt(list, 2, priority, 1), { priority: 1 });
  assert.deepStrictEqual(QO.upNextAt(list, 2, priority, 2), { queue: 3 });
  assert.deepStrictEqual(QO.upNextAt(list, 2, priority, 4), { queue: 5 });
  assert.strictEqual(QO.upNextAt(list, 2, priority, 5), null);
  assert.deepStrictEqual(QO.upNextAt(list, -1, [], 0), { queue: 0 });
});

test('the list is saved as positions in the queue and comes back the same', () => {
  const list = songs(6);
  const extra = { id: 'gone' };
  const context = [...list, extra];
  const on = QO.shuffleOn({ queue: list.slice(), index: 0, context: list, same, rnd: seeded(5) });
  const packed = QO.packContext(on.queue, context);
  assert.ok(packed.slice(0, 6).every((v) => typeof v === 'number'));
  assert.strictEqual(packed[6], extra);
  // after a save and load the objects are copies: positions still point at the right songs
  const queue2 = JSON.parse(JSON.stringify(on.queue));
  const back = QO.unpackContext(queue2, JSON.parse(JSON.stringify(packed)));
  assert.deepStrictEqual(ids(back), ids(context));
  assert.strictEqual(back[0], queue2[packed[0]]);
});
