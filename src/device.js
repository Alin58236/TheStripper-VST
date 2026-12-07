inlets = 1;
outlets = 2;

const OUT_VIEW = 0;
const OUT_BUFFER = 1;
const BUFFER_CHANNELS = 2;
const WINDOW_SEC = 0.01;
const CHUNK_SEC = 20;
const READ_TIMEOUT_MS = 15000;
const SCRATCH_OFFSET_BEATS = 16;
const POSITION_EPS_BEATS = 1e-3;
const LENGTH_TOLERANCE_BEATS = 0.01;
const MIN_PROBE_SEC = 0.05;
const CHAIN_END_EPS_SEC = 1e-6;
const AUDIO_FILE = /\.(wav|wave|aif|aiff)$/i;
const ENVELOPE_POINTS = 380;
const ENVELOPE_FLOOR_DB = -120;
const EMPTY_HINT = "Select a clip to preview";

const settings = {
  thresholdDb: -64,
  minSilenceMs: 150,
  minSoundMs: 200,
  preMs: 40,
  postMs: 100,
  scope: 0,
  midi: 0,
};

let buf = null;
let job = null;
let preview = null;
let previewClipId = 0;
let detailApi = null;
const engine = { current: null, pending: null };
const liveTasks = new Set();

// ---- messages from the patcher ----

function init() {
  const name = "stripsil_" + Date.now() + "_" + Math.floor(Math.random() * 1e6);
  outlet(OUT_BUFFER, "set", name);
  buf = new Buffer(name);
  detailApi = new LiveAPI(onDetailClip, "live_set view");
  detailApi.property = "detail_clip";
  midi(savedMidiToggle());
  setStatus("Ready");
}

function savedMidiToggle() {
  try {
    return Number(this.patcher.getnamed("MIDI").getvalueof()) === 1 ? 1 : 0;
  } catch (error) {
    post("The Stripper: could not read MIDI toggle, assuming off (" + error.message + ")\n");
    return 0;
  }
}

function threshold(value) {
  settings.thresholdDb = value;
  outlet(OUT_VIEW, "threshold", value);
  sendRegions();
}

function minsilence(value) {
  settings.minSilenceMs = value;
  sendRegions();
}

function minsound(value) {
  settings.minSoundMs = value;
  sendRegions();
}

function prepad(value) {
  settings.preMs = value;
  sendRegions();
}

function postpad(value) {
  settings.postMs = value;
  sendRegions();
}

function scope(value) {
  settings.scope = value;
}

function midi(value) {
  settings.midi = value;
  outlet(OUT_VIEW, "midienabled", value);
}

function analyze() {
  startJob(true);
}

function strip() {
  startJob(false);
}

function loaded() {
  defer(onBufferLoaded);
}

// ---- task helpers ----

function defer(fn, ms = 0) {
  const task = new Task(() => {
    liveTasks.delete(task);
    runGuarded(fn);
  });
  liveTasks.add(task);
  task.schedule(ms);
  return task;
}

function cancelTask(task) {
  task.cancel();
  liveTasks.delete(task);
}

function runGuarded(fn) {
  try {
    fn();
  } catch (error) {
    abortJob(error);
  }
}

function setStatus(text) {
  outlet(OUT_VIEW, "status", text);
}

function abortJob(error) {
  post("The Stripper error: " + error.message + "\n");
  if (job) {
    cancelAnalysis();
    clearPendingAnalysis();
  }
  job = null;
  setStatus("Error: " + error.message);
}

// ---- job lifecycle ----

function startJob(dryRun) {
  if (job) return setStatus("Busy…");
  if (!buf) return setStatus("Not ready");
  runGuarded(() => {
    const song = new LiveAPI("live_set");
    post(`${dryRun ? "Analyze" : "Strip"}: collecting tracks\n`);
    const { work, ignored } = collectWork(song);
    job = {
      dryRun,
      tempo: song.get("tempo")[0],
      tempoAutomated: isTempoAutomated(),
      queue: work,
      index: 0,
      tracks: new Map(),
      startedAt: Date.now(),
      stats: { clips: 0, regions: 0, silenceSec: 0, skipped: 0, removed: 0, ignored, dryRun },
    };
    cancelAnalysis();
    clearPendingAnalysis();
    if (!dryRun) clearPreview();
    post(`${dryRun ? "Analyze" : "Strip"}: ${job.queue.length} candidate clips, ${ignored} tracks ignored\n`);
    outlet(OUT_VIEW, "progress", 0, "Collecting clips");
    defer(processNext);
  });
}

function finishJob() {
  const { stats } = job;
  const elapsedSec = (Date.now() - job.startedAt) / 1000;
  const summary = formatSummary(stats);
  post(`${summary} Total time ${elapsedSec.toFixed(1)}s\n`);
  outlet(OUT_VIEW, "results", stats.clips, stats.regions, stats.silenceSec, stats.skipped, elapsedSec, stats.dryRun ? 1 : 0, stats.removed, stats.ignored);
  setStatus(summary);
  job = null;
}

function sendJobProgress(name, chunkFrac) {
  const total = job.queue.length;
  const verb = job.dryRun ? "Analyzing" : "Stripping";
  outlet(OUT_VIEW, "progress", (job.index - 1 + chunkFrac) / total, `${verb} ${job.index}/${total} · ${name}`);
}

function isTempoAutomated() {
  const tempo = new LiveAPI("live_set master_track mixer_device song_tempo");
  return tempo.get("automation_state")[0] != 0;
}

function readTrackInfo(track) {
  return {
    name: String(track.get("name")[0]),
    hasAudioInput: track.get("has_audio_input")[0] == 1,
    hasMidiInput: track.get("has_midi_input")[0] == 1,
    isFoldable: track.get("is_foldable")[0] == 1,
    isFrozen: track.get("is_frozen")[0] == 1,
    solo: track.get("solo")[0] == 1,
  };
}

function collectWork(song) {
  const work = [];
  let ignored = 0;
  for (const trackId of parseIdList(song.get("tracks"))) {
    const track = new LiveAPI("id " + trackId);
    const info = readTrackInfo(track);
    const reason = trackIgnoreReason(info, settings);
    if (reason) {
      ignored++;
      post(`track "${info.name}": ignored (${reason})\n`);
      continue;
    }
    const clipIds = parseIdList(track.get("arrangement_clips"));
    if (clipIds.length === 0) post(`track "${info.name}": no Arrangement clips (Session View clips aren't processed)\n`);
    for (const clipId of clipIds) work.push({ trackId, clipId });
  }
  return { work, ignored };
}

function processNext() {
  if (!job) return;
  if (job.index >= job.queue.length) return finishJob();
  const item = job.queue[job.index++];
  let clip;
  try {
    clip = readClip(item.clipId, job.tempo);
  } catch (error) {
    return skipClip(item, "could not read clip: " + error.message);
  }
  sendJobProgress(clip.name, 0);
  const reason = skipReason(clip);
  if (reason) return skipClip(item, reason);
  if (clip.midi) return processMidiClip(item, clip);
  beginAnalysis(item, clip);
}

function skipClip(item, reason) {
  post(`clip ${item.clipId}: skipped (${reason})\n`);
  job.stats.skipped++;
  defer(processNext);
}

// ---- clip reading ----

function readClip(clipId, tempo) {
  const api = new LiveAPI("id " + clipId);
  const clip = { id: clipId, name: String(api.get("name")[0]), audio: api.get("is_audio_clip")[0] == 1 };
  clip.midi = !clip.audio;
  if (clip.midi) return readMidiClip(api, clip, tempo);
  clip.path = String(api.get("file_path")[0]).replace(/\\/g, "/");
  clip.warping = api.get("warping")[0] == 1;
  readClipBounds(api, clip);
  clip.sampleRate = api.get("sample_rate")[0];
  clip.sampleLength = api.get("sample_length")[0];
  clip.tempo = tempo;
  clip.warpMarkers = clip.warping ? parseWarpMarkers(api.get("warp_markers")) : [];
  return clip;
}

function readClipBounds(api, clip) {
  clip.looping = api.get("looping")[0] == 1;
  clip.loopStart = api.get("loop_start")[0];
  clip.loopEnd = api.get("loop_end")[0];
  clip.startMarker = api.get("start_marker")[0];
  clip.endMarker = api.get("end_marker")[0];
  clip.startTime = api.get("start_time")[0];
  clip.endTime = api.get("end_time")[0];
}

function readMidiClip(api, clip, tempo) {
  readClipBounds(api, clip);
  clip.tempo = tempo;
  clip.notes = parseNotes(api.call("get_all_notes_extended"));
  return clip;
}

function skipReason(clip, forPreview = false) {
  if (clip.midi) return midiSkipReason(clip, forPreview);
  if (!clip.audio) return "not an audio clip";
  if (clip.looping && !forPreview) return "looped clip";
  if (!AUDIO_FILE.test(clip.path)) return "unsupported file type";
  if (clip.warping && clip.warpMarkers.length < 2) return "fewer than 2 warp markers";
  return null;
}

function midiSkipReason(clip, forPreview) {
  if (forPreview) return null;
  if (settings.midi != 1) return "MIDI disabled";
  if (clip.looping) return "looped clip";
  return null;
}

// ---- analysis engine (one buffer read in flight; shared by jobs and preview) ----

function requestAnalysis(request) {
  if (engine.current) {
    if (engine.pending) safely(engine.pending.onError, "superseded");
    engine.pending = request;
    return;
  }
  startAnalysis(request);
}

function cancelAnalysis() {
  if (engine.current) engine.current.cancelled = true;
}

function clearPendingAnalysis() {
  engine.pending = null;
}

function safely(fn, ...args) {
  try {
    fn(...args);
  } catch (error) {
    post("The Stripper callback error: " + error.message + "\n");
  }
}

function startNextAnalysis() {
  if (engine.current || !engine.pending) return;
  const request = engine.pending;
  engine.pending = null;
  startAnalysis(request);
}

function startAnalysis(request) {
  const { clip } = request;
  try {
    const range = clipAnalysisRange(clip);
    const windowFrames = Math.round(WINDOW_SEC * clip.sampleRate);
    const chunks = chunkPlan(range.startSec, range.endSec, clip.sampleRate, CHUNK_SEC, windowFrames);
    if (chunks.length === 0) throw new Error("empty analysis range");
    engine.current = {
      request, range, windowFrames, chunks,
      next: 0, levels: [], waiting: false, timeout: null, cancelled: false,
    };
    const maxFrames = Math.max(...chunks.map((chunk) => chunk.frames));
    buf.send("sizeinsamps", maxFrames, BUFFER_CHANNELS);
    readNextChunk();
  } catch (error) {
    failCurrent(error.message, request);
  }
}

function readNextChunk() {
  const current = engine.current;
  if (current.next >= current.chunks.length) return completeAnalysis(current);
  const chunk = current.chunks[current.next];
  current.waiting = true;
  current.timeout = defer(onReadTimeout, READ_TIMEOUT_MS);
  buf.send("read", current.request.clip.path, chunk.startMs, chunk.durMs);
}

function onReadTimeout() {
  const current = engine.current;
  if (!current || !current.waiting) return;
  current.waiting = false;
  if (current.cancelled) return dropCurrent();
  failCurrent("read timeout");
}

function onBufferLoaded() {
  const current = engine.current;
  if (!current || !current.waiting) return;
  current.waiting = false;
  cancelTask(current.timeout);
  if (current.cancelled) return dropCurrent();
  try {
    const chunk = current.chunks[current.next++];
    current.levels = current.levels.concat(windowLevelsDb(readChannels(chunk.frames), current.windowFrames));
  } catch (error) {
    return failCurrent(error.message);
  }
  safely(current.request.onProgress, current.next / current.chunks.length);
  readNextChunk();
}

function readChannels(frames) {
  const channels = [];
  const count = Math.min(2, buf.channelcount());
  for (let ch = 1; ch <= count; ch++) channels.push(buf.peek(ch, 0, frames));
  return channels;
}

function completeAnalysis(current) {
  engine.current = null;
  const { range, windowFrames, levels, request } = current;
  const info = {
    range,
    windowSec: windowFrames / request.clip.sampleRate,
    durationSec: range.endSec - range.startSec,
  };
  safely(request.onDone, levels, info);
  startNextAnalysis();
}

function failCurrent(reason, request = engine.current.request) {
  engine.current = null;
  safely(request.onError, reason);
  startNextAnalysis();
}

function dropCurrent() {
  engine.current = null;
  startNextAnalysis();
}

// ---- job analysis ----

function beginAnalysis(item, clip) {
  const thisJob = job;
  const startedAt = Date.now();
  const forJob = (fn) => (...args) => {
    if (job === thisJob) runGuarded(() => fn(...args));
  };
  requestAnalysis({
    clip,
    onProgress: forJob((frac) => sendJobProgress(clip.name, frac)),
    onDone: forJob((levels, info) => finishClipAnalysis(item, clip, levels, info, Date.now() - startedAt)),
    onError: forJob((reason) => skipClip(item, reason)),
  });
}

function finishClipAnalysis(item, clip, levels, info, analysisMs) {
  if (isAllZero(levels) && !isReadableFile(clip.path)) return skipClip(item, "could not read audio");

  const { range, windowSec, durationSec } = info;
  const regions = detectRegions(levels, windowSec, durationSec, regionParams());
  const decision = clipDecision(regions, durationSec);
  if (decision === "keep") return skipClip(item, "nothing to strip");
  if (decision === "remove") return removeSilentClip(item, clip, durationSec, analysisMs);

  const fileRegions = regions.map((r) => ({ start: r.start + range.startSec, end: r.end + range.startSec }));
  finishClip(item, clip, () => stripAudioClip(item.trackId, clip, fileRegions), regions.length, silenceSeconds(regions, durationSec), analysisMs);
}

function stripAudioClip(trackId, clip, fileRegions) {
  if (needsTempoChain(clip)) return stripClipChained(trackId, clip, fileRegions);
  stripClip(trackId, clip, planClipEdits(clip, fileRegions));
}

function needsTempoChain(clip) {
  return !clip.warping && job.tempoAutomated;
}

function finishClip(item, clip, edit, regionCount, silenceSec, analysisMs) {
  const editStartedAt = Date.now();
  if (!job.dryRun) {
    try {
      edit();
    } catch (error) {
      return skipClip(item, "edit failed: " + error.message);
    }
  }
  recordClip(clip, regionCount, silenceSec, `analysis ${analysisMs}ms, edit ${Date.now() - editStartedAt}ms`);
  defer(processNext);
}

function removeSilentClip(item, clip, durationSec, analysisMs) {
  const editStartedAt = Date.now();
  if (!job.dryRun) {
    try {
      deleteClip(trackContext(item.trackId), clip.id);
    } catch (error) {
      return skipClip(item, "delete failed: " + error.message);
    }
  }
  job.stats.clips++;
  job.stats.removed++;
  job.stats.silenceSec += durationSec;
  const action = job.dryRun ? "would be deleted" : "deleted";
  post(`clip ${clip.id}: entirely silent, ${action} — analysis ${analysisMs}ms, edit ${Date.now() - editStartedAt}ms\n`);
  defer(processNext);
}

function isReadableFile(path) {
  try {
    const file = new File(path, "read");
    const readable = file.isopen && file.eof > 0;
    file.close();
    return readable;
  } catch (error) {
    return false;
  }
}

function processMidiClip(item, clip) {
  const startedAt = Date.now();
  const { start, end } = midiRange(clip);
  const regions = midiRegions(clip.notes, start, end, midiParams(clip.tempo));
  if (isNoOp(shiftRegions(regions, -start), end - start)) return skipClip(item, "nothing to strip");
  const silenceSec = beatsToSeconds(silenceSeconds(regions, end - start), clip.tempo);
  finishClip(item, clip, () => stripClip(item.trackId, clip, planMidiEdits(clip, regions)), regions.length, silenceSec, Date.now() - startedAt);
}

function regionParams() {
  return {
    thresholdDb: settings.thresholdDb,
    minSilenceSec: settings.minSilenceMs / 1000,
    minSoundSec: settings.minSoundMs / 1000,
    preSec: settings.preMs / 1000,
    postSec: settings.postMs / 1000,
  };
}

function midiRange(clip) {
  return { start: clip.loopStart, end: clip.loopEnd };
}

function midiParams(tempo) {
  return {
    minSilenceBeats: msToBeats(settings.minSilenceMs, tempo),
    preBeats: msToBeats(settings.preMs, tempo),
    postBeats: msToBeats(settings.postMs, tempo),
  };
}

function beatsToSeconds(beats, tempo) {
  return (beats * 60) / tempo;
}

function recordClip(clip, regionCount, silenceSec, timing) {
  job.stats.clips++;
  job.stats.regions += regionCount;
  job.stats.silenceSec += silenceSec;
  const mode = job.dryRun ? " (dry run)" : "";
  post(`clip ${clip.id}: ${regionCount} regions, ${silenceSec.toFixed(2)}s silence${mode} — ${timing}\n`);
}

// ---- preview ----

function onDetailClip(args) {
  const clipId = detailClipId(args);
  if (!clipId) return;
  defer(() => showPreview(clipId));
}

function clearPreview() {
  preview = null;
  previewClipId = 0;
}

function sendEmpty(text) {
  outlet(OUT_VIEW, "empty", text);
}

function showPreview(clipId) {
  if (job || !buf || clipId === previewClipId) return;
  clearPreview();
  previewClipId = clipId;
  cancelAnalysis();
  clearPendingAnalysis();
  let clip;
  try {
    clip = readClip(clipId);
  } catch (error) {
    return sendEmpty("Could not read clip");
  }
  const reason = skipReason(clip, true);
  if (reason) return sendEmpty(reason === "not an audio clip" ? EMPTY_HINT : "Can't preview: " + reason);
  if (clip.midi) return showMidiPreview(clip);

  const isCurrent = () => previewClipId === clipId && !job;
  outlet(OUT_VIEW, "loading", 0, clip.name);
  requestAnalysis({
    clip,
    onProgress: (frac) => isCurrent() && outlet(OUT_VIEW, "loading", frac, clip.name),
    onDone: (levels, info) => isCurrent() && onPreviewLoaded(clip, levels, info),
    onError: (failure) => failure !== "superseded" && isCurrent() && sendEmpty("Could not load: " + failure),
  });
}

function showMidiPreview(clip) {
  clip.tempo = new LiveAPI("live_set").get("tempo")[0];
  const { start, end } = midiRange(clip);
  const notes = midiPreviewNotes(clip.notes, start, end);
  if (notes.length === 0) return sendEmpty("No notes in clip");
  preview = { kind: "midi", clipId: clip.id, notes: clip.notes, rangeStart: start, rangeEnd: end, tempo: clip.tempo };
  outlet(OUT_VIEW, "clip", beatsToSeconds(end - start, clip.tempo), clip.name);
  outlet(OUT_VIEW, "midinotes", ...notes);
  sendRegions();
}

function onPreviewLoaded(clip, levels, info) {
  if (isAllZero(levels) && !isReadableFile(clip.path)) return sendEmpty("Could not read audio");
  preview = { kind: "audio", clipId: clip.id, levels, windowSec: info.windowSec, durationSec: info.durationSec };
  const envelope = downsampleMax(levels, ENVELOPE_POINTS).map((db) => Math.max(db, ENVELOPE_FLOOR_DB));
  outlet(OUT_VIEW, "clip", info.durationSec, clip.name);
  outlet(OUT_VIEW, "envelope", ...envelope);
  sendRegions();
}

function sendRegions() {
  if (!preview) return;
  if (preview.kind === "midi") return sendMidiRegions();
  const regions = detectRegions(preview.levels, preview.windowSec, preview.durationSec, regionParams());
  outlet(
    OUT_VIEW,
    "regions",
    regions.length,
    silenceSeconds(regions, preview.durationSec),
    ...normalizeRegions(regions, preview.durationSec)
  );
}

function sendMidiRegions() {
  const { notes, rangeStart, rangeEnd, tempo } = preview;
  const length = rangeEnd - rangeStart;
  const regions = midiRegions(notes, rangeStart, rangeEnd, midiParams(tempo));
  outlet(
    OUT_VIEW,
    "regions",
    regions.length,
    beatsToSeconds(silenceSeconds(regions, length), tempo),
    ...normalizeRegions(shiftRegions(regions, -rangeStart), length)
  );
}

// ---- editing ----

function stripClip(trackId, clip, plan) {
  stripWithScratch(trackId, clip, (ctx, scratch, scratchId, created) => {
    for (const item of plan) {
      shapeScratch(scratch, clip, item);
      created.push(duplicateClip(ctx, scratchId, item.destBeat));
    }
  });
}

function stripClipChained(trackId, clip, fileRegions) {
  let endBeat = clip.startTime;
  stripWithScratch(trackId, clip, (ctx, scratch, scratchId, created) => {
    endBeat = placeChain(ctx, scratch, scratchId, clip, fileRegions, created);
  });
  const lastEnd = fileRegions[fileRegions.length - 1].end;
  const drift = Math.abs(endBeat - clip.endTime);
  if (Math.abs(lastEnd - clip.loopEnd) < CHAIN_END_EPS_SEC && drift > LENGTH_TOLERANCE_BEATS) {
    post(`clip ${clip.id}: tempo-map placement drifted by ${drift.toFixed(4)} beats\n`);
  }
}

function stripWithScratch(trackId, clip, place) {
  const ctx = trackContext(trackId);
  const scratchId = duplicateClip(ctx, clip.id, ctx.scratchPos);
  deleteClip(ctx, clip.id);
  const scratch = new LiveAPI("id " + scratchId);
  const created = [];
  try {
    place(ctx, scratch, scratchId, created);
    deleteClip(ctx, scratchId);
  } catch (error) {
    restoreClip(ctx, trackId, scratch, scratchId, clip, created, error);
  }
}

function placeChain(ctx, scratch, scratchId, clip, fileRegions, created) {
  let cursor = clip.startTime;
  let beatsPerSec = job.tempo / 60;
  for (const step of planChainSteps(clip.loopStart, fileRegions, MIN_PROBE_SEC)) {
    if (step.gap) cursor = advanceOverGap(ctx, scratch, scratchId, clip, created, step.gap, cursor, beatsPerSec);
    shapeScratch(scratch, clip, { loopStart: step.loopStart, loopEnd: step.loopEnd, lengthBeats: null });
    const id = duplicateClip(ctx, scratchId, cursor);
    created.push(id);
    const placed = new LiveAPI("id " + id);
    const startBeat = placed.get("start_time")[0];
    cursor = placed.get("end_time")[0];
    beatsPerSec = (cursor - startBeat) / (step.loopEnd - step.loopStart);
  }
  return cursor;
}

function advanceOverGap(ctx, scratch, scratchId, clip, created, gap, cursor, beatsPerSec) {
  if (!gap.probe) return cursor + (gap.end - gap.start) * beatsPerSec;
  shapeScratch(scratch, clip, { loopStart: gap.start, loopEnd: gap.end, lengthBeats: null });
  const probeId = duplicateClip(ctx, scratchId, cursor);
  created.push(probeId);
  const endBeat = new LiveAPI("id " + probeId).get("end_time")[0];
  deleteClip(ctx, probeId);
  created.splice(created.indexOf(probeId), 1);
  return endBeat;
}

function trackContext(trackId) {
  let ctx = job.tracks.get(trackId);
  if (!ctx) {
    const api = new LiveAPI("id " + trackId);
    const ids = arrangementClipIds(api);
    const maxEnd = ids.reduce((max, id) => Math.max(max, new LiveAPI("id " + id).get("end_time")[0]), 0);
    ctx = { api, ids: new Set(ids), scratchPos: Math.ceil(maxEnd) + SCRATCH_OFFSET_BEATS };
    job.tracks.set(trackId, ctx);
  }
  return ctx;
}

function shapeScratch(scratch, clip, item) {
  setLoopSpan(scratch, clip, item.loopStart, item.loopEnd);
  if (usesBeatMarkers(clip)) setMarkerSpan(scratch, clip, item.loopStart, item.loopEnd);
  if (item.lengthBeats == null) return;
  const actual = scratch.get("end_time")[0] - scratch.get("start_time")[0];
  if (Math.abs(actual - item.lengthBeats) > LENGTH_TOLERANCE_BEATS) {
    throw new Error(
      `length mismatch: expected ${item.lengthBeats} beats, got ${actual} ` +
        `(loop ${scratch.get("loop_start")[0]}..${scratch.get("loop_end")[0]}, ` +
        `markers ${scratch.get("start_marker")[0]}..${scratch.get("end_marker")[0]})`
    );
  }
}

function usesBeatMarkers(clip) {
  return clip.midi || clip.warping;
}

function setSpan(api, startProp, endProp, start, end, ceiling) {
  api.set(endProp, Math.max(ceiling, end));
  api.set(startProp, start);
  api.set(endProp, end);
}

function setLoopSpan(api, clip, start, end) {
  setSpan(api, "loop_start", "loop_end", start, end, clip.loopEnd);
}

function setMarkerSpan(api, clip, start, end) {
  setSpan(api, "start_marker", "end_marker", start, end, clip.endMarker);
}

function restoreClip(ctx, trackId, scratch, scratchId, clip, created, cause) {
  post("Edit error, restoring clip " + clip.id + ": " + cause.message + "\n");
  try {
    created.forEach((id) => deleteClip(ctx, id));
    setLoopSpan(scratch, clip, clip.loopStart, clip.loopEnd);
    if (usesBeatMarkers(clip)) setMarkerSpan(scratch, clip, clip.startMarker, clip.endMarker);
    duplicateClip(ctx, scratchId, clip.startTime);
    deleteClip(ctx, scratchId);
  } catch (restoreError) {
    job.tracks.delete(trackId);
    const bar = Math.floor(ctx.scratchPos / 4) + 1;
    post("Restore failed: " + restoreError.message + "\n");
    throw new Error(`${cause.message}; restore failed, original left as scratch clip at bar ${bar}`);
  }
  throw new Error(cause.message + " (original restored)");
}

function duplicateClip(ctx, clipId, beat) {
  ctx.api.call("duplicate_clip_to_arrangement", "id", clipId, beat);
  const current = arrangementClipIds(ctx.api);
  const added = addedIds(ctx.ids, current);
  ctx.ids = new Set(current);
  const match = added.find(
    (id) => Math.abs(new LiveAPI("id " + id).get("start_time")[0] - beat) < POSITION_EPS_BEATS
  );
  if (!match) throw new Error(`duplicated clip not found at beat ${beat} (${added.length} new ids)`);
  return match;
}

function deleteClip(ctx, clipId) {
  ctx.api.call("delete_clip", "id", clipId);
  ctx.ids.delete(clipId);
}

function arrangementClipIds(track) {
  return parseIdList(track.get("arrangement_clips"));
}
