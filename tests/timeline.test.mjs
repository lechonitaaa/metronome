// Run with: node --test tests/
import assert from "node:assert/strict";
import { test } from "node:test";

import { accentPattern, generate, generateSimple, sectionStarts, songDuration } from "../js/timeline.js";

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} !== ${b}`);
const beatsOf = (song, opts) => [...generate(song, opts)].filter((e) => e.kind === "beat");

const song = {
  countIn: 1,
  sections: [
    { name: "Verse", bars: 2, beats: 4, bpm: 120 },
    { name: "Bridge", bars: 2, beats: 4, bpm: 90 },
  ],
};

test("a tempo change lands exactly on the bar line, with no gap", () => {
  const beats = beatsOf(song, { countIn: 0 });
  assert.equal(beats.length, 16);
  // Last click of the verse lasts exactly one beat at 120, then the bridge starts.
  close(beats[8].t - beats[7].t, 0.5);
  assert.equal(beats[8].sectionStart, true);
  assert.equal(beats[8].section, 1);
  close(beats[9].t - beats[8].t, 60 / 90);
});

test("count-in plays one bar at the tempo of the starting section", () => {
  const beats = beatsOf(song, {});
  assert.equal(beats.filter((b) => b.section === -1).length, 4);
  close(beats[1].t - beats[0].t, 0.5);
  assert.equal(beats[4].section, 0);
  close(beats[4].t, 2);
});

test("starting from a later section counts in at that section's tempo", () => {
  const beats = beatsOf(song, { from: 1 });
  close(beats[1].t - beats[0].t, 60 / 90);
  assert.equal(beats[4].section, 1);
});

test("the song duration matches the generated end time", () => {
  const events = [...generate(song, { countIn: 0 })];
  close(events.at(-1).t, songDuration(song));
  assert.equal(events.at(-1).kind, "end");
  close(sectionStarts(song)[1], 4);
});

test("a ramp changes tempo click by click and reaches the target at the next section", () => {
  const ramp = { countIn: 0, sections: [{ name: "Slow down", bars: 1, beats: 4, bpm: 120, bpmEnd: 80 }] };
  const bpms = beatsOf(ramp).map((b) => b.bpm);
  assert.deepEqual(bpms, [120, 110, 100, 90]);
});

test("looping a section repeats it until the loop is switched off", () => {
  const opts = { countIn: 0, loopSection: 0 };
  const seen = [];
  for (const e of generate(song, opts)) {
    if (e.kind === "end") break;
    seen.push(e.section);
    if (seen.length === 8 * 3) opts.loopSection = null; // after 3 passes through the verse
    if (seen.length > 200) assert.fail("did not leave the loop");
  }
  assert.equal(seen.filter((s) => s === 0).length, 24);
  assert.equal(seen.filter((s) => s === 1).length, 8);
});

test("the scale option slows everything down live", () => {
  const opts = { countIn: 0, scale: 1 };
  const it = generate(song, opts);
  const a = it.next().value;
  opts.scale = 0.5;
  const b = it.next().value;
  const c = it.next().value;
  close(b.t - a.t, 0.5);
  close(c.t - b.t, 1);
});

test("accent grouping 2+2+3 puts medium clicks on the group starts", () => {
  assert.deepEqual(accentPattern({ beats: 7, accents: "2+2+3" }), [
    "strong", "weak", "medium", "weak", "medium", "weak", "weak",
  ]);
  assert.deepEqual(accentPattern({ beats: 4, accents: "2+3" }), ["strong", "weak", "weak", "weak"]);
});

const three = {
  countIn: 0,
  sections: [
    { name: "A", bars: 4, beats: 4, bpm: 120 },
    { name: "B", bars: 4, beats: 4, bpm: 120 },
    { name: "C", bars: 2, beats: 4, bpm: 60 },
  ],
};

test("a queued jump waits for the next bar line and keeps the time flowing", () => {
  const opts = { countIn: 0, jumpTo: null };
  const it = generate(three, opts);
  const seen = [];
  for (let i = 0; i < 6; i++) seen.push(it.next().value); // bar 1 + two clicks of bar 2
  opts.jumpTo = 2;
  for (let i = 0; i < 6; i++) seen.push(it.next().value);
  assert.deepEqual(seen.slice(6, 8).map((e) => e.section), [0, 0]); // finishes bar 2 of section A
  const landing = seen[8];
  assert.equal(landing.section, 2);
  assert.equal(landing.bar, 1);
  assert.equal(landing.beat, 0);
  assert.equal(landing.sectionStart, true);
  close(landing.t - seen[7].t, 0.5); // the last click of A still lasts one beat of A
  close(seen[9].t - landing.t, 1); // then C runs at 60 BPM
  assert.equal(opts.jumpTo, null);
});

test("jumping to the section already at its first click does nothing", () => {
  const opts = { countIn: 0, jumpTo: 0 };
  const first = generate(three, opts).next().value;
  assert.equal(first.section, 0);
  assert.equal(first.beat, 0);
});

test("the simple metronome follows live tempo changes", () => {
  const opts = { bpm: 120, beats: 3, accent: true };
  const it = generateSimple(opts);
  const a = it.next().value;
  opts.bpm = 60;
  const b = it.next().value;
  const c = it.next().value;
  const d = it.next().value;
  close(b.t - a.t, 0.5);
  close(c.t - b.t, 1);
  assert.deepEqual([a, b, c, d].map((e) => e.beat), [0, 1, 2, 0]);
  assert.equal(a.accent, "strong");
  assert.equal(b.accent, "weak");
});

test("simple metronome: a tempo change waits for the next bar when changeOn is bar", () => {
  const opts = { bpm: 120, beats: 4, accent: true, changeOn: "bar" };
  const gen = generateSimple(opts);
  const bpms = [];
  for (let i = 0; i < 8; i++) {
    const ev = gen.next().value;
    if (i === 1) opts.bpm = 60; // changed mid-bar
    bpms.push(ev.bpm);
  }
  assert.deepEqual(bpms, [120, 120, 120, 120, 60, 60, 60, 60]);
});

test("simple metronome: a tempo change applies on the next beat by default", () => {
  const opts = { bpm: 120, beats: 4, accent: true };
  const gen = generateSimple(opts);
  const bpms = [];
  for (let i = 0; i < 4; i++) {
    const ev = gen.next().value;
    if (i === 1) opts.bpm = 60;
    bpms.push(ev.bpm);
  }
  assert.deepEqual(bpms, [120, 120, 60, 60]);
});
