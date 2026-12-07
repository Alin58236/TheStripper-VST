const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../src/core.js");

const near = (actual, expected, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < eps, `expected ${actual} ≈ ${expected}`);

const params = {
  thresholdDb: -50,
  minSilenceSec: 0.3,
  minSoundSec: 0.05,
  preSec: 0,
  postSec: 0,
};

// 0.1 s windows, so a 1 s clip has 10 windows
const levels = (pattern) => [...pattern].map((c) => (c === "x" ? -10 : -80));

test("windowLevelsDb: silence is -Infinity", () => {
  const out = core.windowLevelsDb([new Float32Array(100)], 50);
  assert.deepEqual(out, [-Infinity, -Infinity]);
});

test("windowLevelsDb: full-scale sine is about -3 dB", () => {
  const n = 4800;
  const sine = new Float32Array(n);
  for (let i = 0; i < n; i++) sine[i] = Math.sin((2 * Math.PI * i) / 48);
  const [db] = core.windowLevelsDb([sine], 4800);
  near(db, -3.0103, 0.01);
});

test("windowLevelsDb: takes the max over channels", () => {
  const quiet = new Float32Array(10).fill(0.1);
  const loud = new Float32Array(10).fill(0.5);
  const [db] = core.windowLevelsDb([quiet, loud], 10);
  near(db, 20 * Math.log10(0.5));
});

test("windowLevelsDb: partial last window uses its own frame count", () => {
  const data = new Float32Array(15);
  data.fill(0.5, 10);
  const out = core.windowLevelsDb([data], 10);
  assert.equal(out.length, 2);
  assert.equal(out[0], -Infinity);
  near(out[1], 20 * Math.log10(0.5));
});

test("detectRegions: finds a single sound region by threshold", () => {
  const r = core.detectRegions(levels("--xxxx----"), 0.1, 1, params);
  assert.equal(r.length, 1);
  near(r[0].start, 0.2);
  near(r[0].end, 0.6);
});

test("detectRegions: level equal to threshold is not sound", () => {
  const r = core.detectRegions([-50, -50], 0.1, 0.2, params);
  assert.deepEqual(r, []);
});

test("detectRegions: merges segments separated by a gap shorter than minSilence", () => {
  const r = core.detectRegions(levels("xx--xx----"), 0.1, 1, params);
  assert.equal(r.length, 1);
  near(r[0].start, 0);
  near(r[0].end, 0.6);
});

test("detectRegions: keeps segments separated by a gap longer than minSilence", () => {
  const r = core.detectRegions(levels("xx----xx--"), 0.1, 1, params);
  assert.equal(r.length, 2);
  near(r[0].end, 0.2);
  near(r[1].start, 0.6);
});

test("detectRegions: drops segments shorter than minSound", () => {
  const r = core.detectRegions(levels("x---------"), 0.1, 1, { ...params, minSoundSec: 0.15 });
  assert.deepEqual(r, []);
});

test("detectRegions: padding is applied and clamped to the range", () => {
  const r = core.detectRegions(levels("xx------xx"), 0.1, 1, {
    ...params,
    preSec: 0.05,
    postSec: 0.1,
  });
  assert.equal(r.length, 2);
  near(r[0].start, 0);
  near(r[0].end, 0.3);
  near(r[1].start, 0.75);
  near(r[1].end, 1);
});

test("detectRegions: merges regions that overlap after padding", () => {
  const r = core.detectRegions(levels("xx----xx--"), 0.1, 1, {
    ...params,
    preSec: 0.2,
    postSec: 0.2,
  });
  assert.equal(r.length, 1);
  near(r[0].start, 0);
  near(r[0].end, 1);
});

test("detectRegions: last window is clipped to the duration", () => {
  const r = core.detectRegions(levels("----xxx"), 0.1, 0.65, params);
  assert.equal(r.length, 1);
  near(r[0].start, 0.4);
  near(r[0].end, 0.65);
});

test("detectRegions: all silent gives no regions", () => {
  assert.deepEqual(core.detectRegions(levels("----------"), 0.1, 1, params), []);
  assert.deepEqual(core.detectRegions([-Infinity, -Infinity], 0.1, 0.2, params), []);
});

test("isNoOp", () => {
  assert.equal(core.isNoOp([], 1), true);
  assert.equal(core.isNoOp([{ start: 0, end: 1 }], 1), true);
  assert.equal(core.isNoOp([{ start: 0.0005, end: 0.9995 }], 1), true);
  assert.equal(core.isNoOp([{ start: 0.1, end: 1 }], 1), false);
  assert.equal(core.isNoOp([{ start: 0, end: 0.5 }], 1), false);
  assert.equal(
    core.isNoOp([{ start: 0, end: 0.4 }, { start: 0.6, end: 1 }], 1),
    false
  );
});

const markers = [
  { beat_time: 0, sample_time: 0 },
  { beat_time: 4, sample_time: 2 },
  { beat_time: 8, sample_time: 5 },
];

test("beatToSec / secToBeat: interpolate between markers", () => {
  near(core.beatToSec(markers, 2), 1);
  near(core.beatToSec(markers, 6), 3.5);
  near(core.secToBeat(markers, 1), 2);
  near(core.secToBeat(markers, 3.5), 6);
});

test("beatToSec / secToBeat: extrapolate with the edge segment slopes", () => {
  near(core.beatToSec(markers, -2), -1);
  near(core.beatToSec(markers, 10), 6.5);
  near(core.secToBeat(markers, -1), -2);
  near(core.secToBeat(markers, 6.5), 10);
});

test("beatToSec / secToBeat: sorts markers and round-trips", () => {
  const shuffled = [markers[2], markers[0], markers[1]];
  for (const beat of [-3, 0, 1.7, 4, 7.3, 12]) {
    near(core.secToBeat(shuffled, core.beatToSec(shuffled, beat)), beat);
  }
});

test("beatToSec / secToBeat: need at least 2 markers", () => {
  assert.throws(() => core.beatToSec([markers[0]], 1), Error);
  assert.throws(() => core.secToBeat([], 1), Error);
});

test("parseWarpMarkers: string, joined array, object", () => {
  const obj = { warp_markers: [{ sample_time: 0, beat_time: 0 }, { sample_time: 1, beat_time: 2 }] };
  const json = JSON.stringify(obj);
  assert.deepEqual(core.parseWarpMarkers(json), obj.warp_markers);
  assert.deepEqual(core.parseWarpMarkers([json.slice(0, 10), json.slice(10)]), obj.warp_markers);
  assert.deepEqual(core.parseWarpMarkers(obj), obj.warp_markers);
});

test("parseWarpMarkers: throws on garbage", () => {
  assert.throws(() => core.parseWarpMarkers("not json"));
  assert.throws(() => core.parseWarpMarkers({ nope: 1 }));
  assert.throws(() => core.parseWarpMarkers(undefined));
});

test("parseIdList", () => {
  assert.deepEqual(core.parseIdList(["id", 12, "id", 13]), [12, 13]);
  assert.deepEqual(core.parseIdList("id 12 id 13"), [12, 13]);
  assert.deepEqual(core.parseIdList([]), []);
  assert.deepEqual(core.parseIdList(["id", 0]), []);
  assert.deepEqual(core.parseIdList(""), []);
  assert.deepEqual(core.parseIdList(undefined), []);
});

test("clipAnalysisRange: unwarped uses loop seconds", () => {
  const clip = { warping: false, loopStart: 1.5, loopEnd: 9 };
  assert.deepEqual(core.clipAnalysisRange(clip), { startSec: 1.5, endSec: 9 });
});

test("clipAnalysisRange: warped maps loop beats through markers", () => {
  const clip = { warping: true, loopStart: 2, loopEnd: 6, warpMarkers: markers };
  const r = core.clipAnalysisRange(clip);
  near(r.startSec, 1);
  near(r.endSec, 3.5);
});

test("clipAnalysisRange: clamps to the audio file's length", () => {
  const clip = { warping: false, loopStart: -0.5, loopEnd: 12, sampleRate: 1000, sampleLength: 10000 };
  assert.deepEqual(core.clipAnalysisRange(clip), { startSec: 0, endSec: 10 });
});

test("addedIds: returns ids present only in the new list", () => {
  assert.deepEqual(core.addedIds(new Set([1, 2, 3]), [2, 3, 7, 1, 9]), [7, 9]);
  assert.deepEqual(core.addedIds(new Set([1, 2]), [1]), []);
});

test("planClipEdits: unwarped at 120 bpm", () => {
  const clip = { warping: false, loopStart: 1, loopEnd: 5, startTime: 16, tempo: 120 };
  const plan = core.planClipEdits(clip, [{ start: 1.5, end: 2 }, { start: 3, end: 4.5 }]);
  assert.equal(plan.length, 2);
  near(plan[0].loopStart, 1.5);
  near(plan[0].loopEnd, 2);
  near(plan[0].destBeat, 17);
  near(plan[0].lengthBeats, 1);
  near(plan[1].destBeat, 20);
  near(plan[1].lengthBeats, 3);
});

test("planChainSteps: region at clip start has no gap", () => {
  const steps = core.planChainSteps(1, [{ start: 1, end: 2 }], 0.05);
  assert.deepEqual(steps, [{ loopStart: 1, loopEnd: 2, gap: null }]);
});

test("planChainSteps: gaps between regions are probed", () => {
  const steps = core.planChainSteps(0, [{ start: 1, end: 2 }, { start: 3, end: 4 }], 0.05);
  assert.deepEqual(steps[0].gap, { start: 0, end: 1, probe: true });
  assert.deepEqual(steps[1].gap, { start: 2, end: 3, probe: true });
  assert.equal(steps[1].loopStart, 3);
  assert.equal(steps[1].loopEnd, 4);
});

test("planChainSteps: gaps shorter than the minimum probe are not probed", () => {
  const steps = core.planChainSteps(0, [{ start: 0.02, end: 1 }, { start: 1.1, end: 2 }], 0.05);
  assert.deepEqual(steps[0].gap, { start: 0, end: 0.02, probe: false });
  assert.deepEqual(steps[1].gap, { start: 1, end: 1.1, probe: true });
});

test("planChainSteps: touching regions have no gap", () => {
  const steps = core.planChainSteps(0, [{ start: 0, end: 1 }, { start: 1 + 1e-9, end: 2 }], 0.05);
  assert.equal(steps[0].gap, null);
  assert.equal(steps[1].gap, null);
});

test("planChainSteps: no regions yields no steps", () => {
  assert.deepEqual(core.planChainSteps(0, [], 0.05), []);
});

test("planClipEdits: warped with non-linear markers", () => {
  const clip = {
    warping: true,
    loopStart: 2,
    loopEnd: 6,
    startTime: 32,
    tempo: 120,
    warpMarkers: markers,
  };
  const plan = core.planClipEdits(clip, [{ start: 1.5, end: 2.5 }, { start: 3, end: 3.5 }]);
  near(plan[0].loopStart, 3);
  near(plan[0].loopEnd, 14 / 3);
  near(plan[0].destBeat, 33);
  near(plan[0].lengthBeats, 5 / 3);
  near(plan[1].loopStart, 16 / 3);
  near(plan[1].loopEnd, 6);
  near(plan[1].destBeat, 32 + 16 / 3 - 2);
});

test("chunkPlan: chunks are multiples of windowFrames and cover the range exactly", () => {
  const sr = 44100;
  const windowFrames = 441;
  const plan = core.chunkPlan(1.5, 61.5, sr, 20, windowFrames);
  assert.equal(plan.length, 3);
  let total = 0;
  plan.forEach((c, i) => {
    if (i < plan.length - 1) assert.equal(c.frames % windowFrames, 0);
    total += c.frames;
  });
  assert.equal(total, 60 * sr);
  near(plan[0].startMs, 1500);
  near(plan[1].startMs, 21500);
  near(plan[2].startMs, 41500);
  near(plan[0].durMs, 20000);
});

test("chunkPlan: last chunk may be partial", () => {
  const plan = core.chunkPlan(0, 25.01, 44100, 20, 441);
  assert.equal(plan.length, 2);
  assert.equal(plan[0].frames + plan[1].frames, Math.round(25.01 * 44100));
  assert.ok(plan[1].frames < plan[0].frames);
  near(plan[1].durMs, (plan[1].frames / 44100) * 1000);
});

test("chunkPlan: short range gives one chunk", () => {
  const plan = core.chunkPlan(2, 3, 48000, 20, 480);
  assert.equal(plan.length, 1);
  assert.equal(plan[0].frames, 48000);
  near(plan[0].startMs, 2000);
});

test("isAllZero", () => {
  assert.equal(core.isAllZero([-Infinity, -Infinity]), true);
  assert.equal(core.isAllZero([-Infinity, -90]), false);
  assert.equal(core.isAllZero([]), true);
});

test("formatSummary", () => {
  assert.equal(
    core.formatSummary({ clips: 12, regions: 57, silenceSec: 192, skipped: 2 }),
    "Done: 12 clips → 57 regions, 3m 12s silence removed. 2 skipped (see Max window)."
  );
  assert.equal(
    core.formatSummary({ clips: 1, regions: 2, silenceSec: 12.4, skipped: 0 }),
    "Done: 1 clip → 2 regions, 12s silence removed."
  );
  assert.equal(
    core.formatSummary({ clips: 3, regions: 9, silenceSec: 60, skipped: 0, dryRun: true }),
    "Analysis: 3 clips → 9 regions, 1m 0s silence would be removed."
  );
});

test("downsampleMax: max of each bucket", () => {
  assert.deepEqual(core.downsampleMax([1, 5, 2, 3, 9, 4], 3), [5, 3, 9]);
  assert.deepEqual(core.downsampleMax([1, 2, 3, 4, 5], 2), [2, 5]);
});

test("downsampleMax: empty input gives n -Infinity", () => {
  assert.deepEqual(core.downsampleMax([], 3), [-Infinity, -Infinity, -Infinity]);
});

test("downsampleMax: n larger than input repeats values", () => {
  assert.deepEqual(core.downsampleMax([1, 2], 4), [1, 1, 2, 2]);
  assert.equal(core.downsampleMax([7], 5).length, 5);
});

test("normalizeRegions: flat pairs in 0..1", () => {
  const out = core.normalizeRegions([{ start: 1, end: 2 }, { start: 5, end: 10 }], 10);
  assert.deepEqual(out, [0.1, 0.2, 0.5, 1]);
  assert.deepEqual(core.normalizeRegions([], 10), []);
});

test("silenceSeconds: duration minus kept", () => {
  near(core.silenceSeconds([{ start: 1, end: 2 }, { start: 5, end: 7 }], 10), 7);
  near(core.silenceSeconds([], 10), 10);
});

test("dbToUnit / unitToDb: clamp and invert", () => {
  assert.equal(core.dbToUnit(-Infinity), 0);
  assert.equal(core.dbToUnit(-120), 0);
  assert.equal(core.dbToUnit(6), 1);
  near(core.dbToUnit(-45), 0.5);
  near(core.dbToUnit(-30, -60, 0), 0.5);
  near(core.unitToDb(0.5), -45);
  assert.equal(core.unitToDb(-1), -90);
  assert.equal(core.unitToDb(2), 0);
  near(core.unitToDb(0.5, -60, 0), -30);
});

test("formatDuration is exported", () => {
  assert.equal(core.formatDuration(64), "1m 4s");
  assert.equal(core.formatDuration(8), "8s");
});

test("formatResultLines: done", () => {
  assert.deepEqual(
    core.formatResultLines({ clips: 12, regions: 57, silenceSec: 192, skipped: 2, dryRun: false }, 8.4),
    ["Done", "12 clips · 57 regions", "3m 12s silence removed", "2 skipped · 8.4s"]
  );
});

test("formatResultLines: dry run, singular, nothing skipped", () => {
  assert.deepEqual(
    core.formatResultLines({ clips: 1, regions: 1, silenceSec: 12, skipped: 0, dryRun: true }, 0.25),
    ["Analysis", "1 clip · 1 region", "12s silence would be removed", "0.3s"]
  );
});

const note = (start, duration, pitch = 60, mute = 0) => ({ note_id: 1, pitch, start_time: start, duration, velocity: 100, mute });


test("parseNotes: string, joined array, object", () => {
  const raw = { notes: [note(1, 0.5, 64), note(2, 1, 67, 1)] };
  const expected = [
    { start: 1, end: 1.5, pitch: 64, mute: false },
    { start: 2, end: 3, pitch: 67, mute: true },
  ];
  const json = JSON.stringify(raw);
  assert.deepEqual(core.parseNotes(json), expected);
  assert.deepEqual(core.parseNotes([json.slice(0, 15), json.slice(15)]), expected);
  assert.deepEqual(core.parseNotes(raw), expected);
});

test("parseNotes: empty note list", () => {
  assert.deepEqual(core.parseNotes('{"notes":[]}'), []);
});

test("parseNotes: throws on garbage", () => {
  assert.throws(() => core.parseNotes("not json"));
  assert.throws(() => core.parseNotes({ nope: 1 }));
  assert.throws(() => core.parseNotes(undefined));
});

test("msToBeats", () => {
  near(core.msToBeats(500, 120), 1);
  near(core.msToBeats(1000, 60), 1);
  near(core.msToBeats(0, 140), 0);
});

const beats = { minSilenceBeats: 0.5, preBeats: 0, postBeats: 0 };
const span = (start, end) => ({ start, end });
const notesAt = (...pairs) => pairs.map(([start, end]) => ({ start, end, pitch: 60, mute: false }));

test("midiRegions: merges overlapping and touching notes", () => {
  const r = core.midiRegions(notesAt([0, 2], [1, 3], [3, 4]), 0, 8, beats);
  assert.deepEqual(r, [span(0, 4)]);
});

test("midiRegions: sorts unordered notes", () => {
  const r = core.midiRegions(notesAt([5, 6], [0, 1]), 0, 8, beats);
  assert.deepEqual(r, [span(0, 1), span(5, 6)]);
});

test("midiRegions: merges gaps shorter than minSilence, keeps longer ones", () => {
  const r = core.midiRegions(notesAt([0, 1], [1.25, 2], [4, 5]), 0, 8, beats);
  assert.deepEqual(r, [span(0, 2), span(4, 5)]);
});

test("midiRegions: a note starting before the range and sounding into it counts, clipped", () => {
  const r = core.midiRegions(notesAt([-2, 1], [5, 6]), 0, 8, beats);
  assert.deepEqual(r, [span(0, 1), span(5, 6)]);
});

test("midiRegions: notes entirely outside the range are ignored", () => {
  const r = core.midiRegions(notesAt([-3, -1], [2, 3], [9, 10], [8, 9]), 0, 8, beats);
  assert.deepEqual(r, [span(2, 3)]);
});

test("midiRegions: clips to a range that does not start at zero", () => {
  const r = core.midiRegions(notesAt([2, 5], [9, 12]), 4, 10, beats);
  assert.deepEqual(r, [span(4, 5), span(9, 10)]);
});

test("midiRegions: padding is applied and clamped to the range", () => {
  const r = core.midiRegions(notesAt([0.5, 1], [6, 7.5]), 0, 8, { ...beats, preBeats: 1, postBeats: 1 });
  assert.deepEqual(r, [span(0, 2), span(5, 8)]);
});

test("midiRegions: regions touching after padding merge", () => {
  const r = core.midiRegions(notesAt([0, 1], [3, 4]), 0, 8, { ...beats, preBeats: 0.5, postBeats: 0.5 });
  assert.deepEqual(r, [span(0, 1.5), span(2.5, 4.5)]);
  const merged = core.midiRegions(notesAt([0, 1], [3, 4]), 0, 8, { ...beats, preBeats: 1, postBeats: 1 });
  assert.deepEqual(merged, [span(0, 5)]);
});

test("midiRegions: muted notes count as sound", () => {
  const notes = [{ start: 1, end: 2, pitch: 60, mute: true }];
  assert.deepEqual(core.midiRegions(notes, 0, 4, beats), [span(1, 2)]);
});

test("midiRegions: no notes gives no regions", () => {
  assert.deepEqual(core.midiRegions([], 0, 8, beats), []);
  assert.deepEqual(core.midiRegions(notesAt([9, 10]), 0, 8, beats), []);
});

test("midiRegions: a note covering the whole range is a no-op region", () => {
  const regions = core.midiRegions(notesAt([-1, 20]), 4, 8, beats);
  assert.deepEqual(regions, [span(4, 8)]);
  assert.equal(core.isNoOp([span(0, 4)], 4), true);
});

test("planMidiEdits: destinations keep original positions", () => {
  const clip = { loopStart: 2, loopEnd: 10, startTime: 16 };
  const plan = core.planMidiEdits(clip, [span(3, 4), span(6, 9.5)]);
  assert.deepEqual(plan, [
    { loopStart: 3, loopEnd: 4, destBeat: 17, lengthBeats: 1 },
    { loopStart: 6, loopEnd: 9.5, destBeat: 20, lengthBeats: 3.5 },
  ]);
});

test("midiPreviewNotes: normalizes x over the range and y by pitch", () => {
  const notes = [
    { start: 0, end: 2, pitch: 40, mute: false },
    { start: 4, end: 8, pitch: 60, mute: false },
    { start: 2, end: 3, pitch: 50, mute: true },
  ];
  assert.deepEqual(core.midiPreviewNotes(notes, 0, 8), [0, 0.25, 0, 0.5, 1, 1, 0.25, 0.375, 0.5]);
});

test("midiPreviewNotes: single pitch sits in the middle", () => {
  const out = core.midiPreviewNotes(notesAt([0, 4]), 0, 8);
  assert.deepEqual(out, [0, 0.5, 0.5]);
});

test("midiPreviewNotes: clips to the range and excludes outside notes", () => {
  const notes = [
    { start: -2, end: 2, pitch: 30, mute: false },
    { start: 6, end: 12, pitch: 70, mute: false },
    { start: 10, end: 12, pitch: 127, mute: false },
  ];
  assert.deepEqual(core.midiPreviewNotes(notes, 0, 8), [0, 0.25, 0, 0.75, 1, 1]);
});

test("midiPreviewNotes: no visible notes gives an empty list", () => {
  assert.deepEqual(core.midiPreviewNotes([], 0, 8), []);
  assert.deepEqual(core.midiPreviewNotes(notesAt([9, 10]), 0, 8), []);
});

test("shiftRegions: moves regions by an offset", () => {
  assert.deepEqual(core.shiftRegions([span(4, 5), span(9, 10)], -4), [span(0, 1), span(5, 6)]);
  assert.deepEqual(core.shiftRegions([], -4), []);
});

test("clipDecision: no regions means the whole clip is silent and is removed", () => {
  assert.equal(core.clipDecision([], 10), "remove");
});

test("clipDecision: one region covering the clip keeps it, anything else splits it", () => {
  assert.equal(core.clipDecision([{ start: 0, end: 10 }], 10), "keep");
  assert.equal(core.clipDecision([{ start: 0.0005, end: 9.9995 }], 10), "keep");
  assert.equal(core.clipDecision([{ start: 1, end: 10 }], 10), "split");
  assert.equal(core.clipDecision([{ start: 0, end: 4 }, { start: 6, end: 10 }], 10), "split");
});

test("formatSummary reports deleted silent clips", () => {
  assert.equal(
    core.formatSummary({ clips: 12, regions: 57, silenceSec: 192, skipped: 0, removed: 2 }),
    "Done: 12 clips → 57 regions, 3m 12s silence removed. 2 silent clips deleted."
  );
  assert.equal(
    core.formatSummary({ clips: 3, regions: 4, silenceSec: 20, skipped: 1, removed: 1, dryRun: true }),
    "Analysis: 3 clips → 4 regions, 20s silence would be removed. 1 silent clip would be deleted. 1 skipped (see Max window)."
  );
});

test("formatResultLines adds a line for deleted silent clips only when there are any", () => {
  const base = { clips: 5, regions: 9, silenceSec: 30, skipped: 0 };
  assert.equal(core.formatResultLines(base, 2).length, 4);
  const lines = core.formatResultLines({ ...base, removed: 2 }, 2);
  assert.ok(lines.includes("2 silent clips deleted"));
  const dry = core.formatResultLines({ ...base, removed: 1, dryRun: true }, 2);
  assert.ok(dry.includes("1 silent clip would be deleted"));
});

test("detailClipId: only detail_clip notifications yield a clip id", () => {
  assert.equal(core.detailClipId(["detail_clip", "id", 12]), 12);
  assert.equal(core.detailClipId("detail_clip id 12"), 12);
  assert.equal(core.detailClipId(["detail_clip", "id", 0]), 0);
  assert.equal(core.detailClipId(["id", 3]), null, "the observed object's own id is not a clip");
  assert.equal(core.detailClipId("id 3"), null);
  assert.equal(core.detailClipId([]), null);
  assert.equal(core.detailClipId(undefined), null);
});

const audioTrack = { hasAudioInput: true, hasMidiInput: false, isFoldable: false, isFrozen: false, solo: false };
const midiTrack = { ...audioTrack, hasAudioInput: false, hasMidiInput: true };

test("trackIgnoreReason: audio tracks are processed, MIDI tracks only with the MIDI toggle", () => {
  assert.equal(core.trackIgnoreReason(audioTrack, { midi: 0, scope: 0 }), null);
  assert.equal(core.trackIgnoreReason(midiTrack, { midi: 0, scope: 0 }), "MIDI track, MIDI toggle off");
  assert.equal(core.trackIgnoreReason(midiTrack, { midi: 1, scope: 0 }), null);
});

test("trackIgnoreReason: group, frozen, unsoloed and other tracks are ignored with a reason", () => {
  const all = { midi: 1, scope: 0 };
  assert.equal(core.trackIgnoreReason({ ...audioTrack, isFoldable: true }, all), "group track");
  assert.equal(core.trackIgnoreReason({ ...audioTrack, isFrozen: true }, all), "frozen");
  assert.equal(core.trackIgnoreReason({ ...audioTrack, hasAudioInput: false }, all), "not an audio or MIDI track");
  assert.equal(core.trackIgnoreReason(audioTrack, { midi: 1, scope: 1 }), "not soloed");
  assert.equal(core.trackIgnoreReason({ ...audioTrack, solo: true }, { midi: 1, scope: 1 }), null);
});

test("formatSummary reports ignored tracks next to skipped clips", () => {
  const stats = { clips: 2, regions: 5, silenceSec: 10, skipped: 0, ignored: 3 };
  assert.equal(core.formatSummary(stats), "Done: 2 clips → 5 regions, 10s silence removed. 3 tracks ignored (see Max window).");
  assert.equal(
    core.formatSummary({ ...stats, skipped: 2, ignored: 1 }),
    "Done: 2 clips → 5 regions, 10s silence removed. 2 skipped, 1 track ignored (see Max window)."
  );
});

test("formatResultLines puts ignored tracks on the last line", () => {
  const lines = core.formatResultLines({ clips: 2, regions: 5, silenceSec: 10, skipped: 1, ignored: 4 }, 3);
  assert.equal(lines[lines.length - 1], "1 skipped · 4 tracks ignored · 3.0s");
  assert.equal(core.formatResultLines({ clips: 2, regions: 5, silenceSec: 10, skipped: 0 }, 3).at(-1), "3.0s");
});
