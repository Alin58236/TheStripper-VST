const TOUCH_EPS_SEC = 1e-9;
const CHAIN_GAP_EPS_SEC = 1e-6;

function windowLevelsDb(channels, windowFrames) {
  const total = channels.length ? channels[0].length : 0;
  const levels = [];
  for (let start = 0; start < total; start += windowFrames) {
    const end = Math.min(start + windowFrames, total);
    let maxRms = 0;
    for (const data of channels) {
      let sum = 0;
      for (let i = start; i < end; i++) sum += data[i] * data[i];
      maxRms = Math.max(maxRms, Math.sqrt(sum / (end - start)));
    }
    levels.push(20 * Math.log10(maxRms));
  }
  return levels;
}

function soundSegments(levelsDb, windowSec, durationSec, thresholdDb) {
  const segments = [];
  let current = null;
  levelsDb.forEach((level, i) => {
    if (level > thresholdDb) {
      const start = i * windowSec;
      const end = Math.min((i + 1) * windowSec, durationSec);
      if (current) current.end = end;
      else {
        current = { start, end };
        segments.push(current);
      }
    } else {
      current = null;
    }
  });
  return segments;
}

function mergeSegments(segments, shouldMerge) {
  const merged = [];
  for (const segment of segments) {
    const last = merged[merged.length - 1];
    if (last && shouldMerge(last, segment)) last.end = Math.max(last.end, segment.end);
    else merged.push({ start: segment.start, end: segment.end });
  }
  return merged;
}

function detectRegions(levelsDb, windowSec, durationSec, p) {
  const segments = soundSegments(levelsDb, windowSec, durationSec, p.thresholdDb);
  const joined = mergeSegments(segments, (a, b) => b.start - a.end < p.minSilenceSec);
  const kept = joined.filter((s) => s.end - s.start >= p.minSoundSec);
  const padded = kept.map((s) => ({
    start: Math.max(0, s.start - p.preSec),
    end: Math.min(durationSec, s.end + p.postSec),
  }));
  return mergeSegments(padded, (a, b) => b.start <= a.end + TOUCH_EPS_SEC);
}

function isNoOp(regions, durationSec, epsSec = 0.001) {
  if (regions.length === 0) return true;
  if (regions.length > 1) return false;
  return regions[0].start <= epsSec && regions[0].end >= durationSec - epsSec;
}

function clipDecision(regions, durationSec) {
  if (regions.length === 0) return "remove";
  return isNoOp(regions, durationSec) ? "keep" : "split";
}

function sortedMarkers(markers, key) {
  if (!Array.isArray(markers) || markers.length < 2) {
    throw new Error("At least 2 warp markers are required");
  }
  return [...markers].sort((a, b) => a[key] - b[key]);
}

function interpolate(markers, value, fromKey, toKey) {
  const sorted = sortedMarkers(markers, fromKey);
  let i = 0;
  while (i < sorted.length - 2 && value > sorted[i + 1][fromKey]) i++;
  const a = sorted[i];
  const b = sorted[i + 1];
  const slope = (b[toKey] - a[toKey]) / (b[fromKey] - a[fromKey]);
  return a[toKey] + (value - a[fromKey]) * slope;
}

function beatToSec(markers, beat) {
  return interpolate(markers, beat, "beat_time", "sample_time");
}

function secToBeat(markers, sec) {
  return interpolate(markers, sec, "sample_time", "beat_time");
}

function parseWarpMarkers(raw) {
  let value = Array.isArray(raw) ? raw.join("") : raw;
  if (typeof value === "string") value = JSON.parse(value);
  if (!value || !Array.isArray(value.warp_markers)) {
    throw new Error("Unrecognized warp_markers format");
  }
  return value.warp_markers;
}

function parseIdList(raw) {
  const tokens = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/\s+/) : [];
  return tokens
    .filter((t) => t !== "id" && t !== "")
    .map(Number)
    .filter((n) => Number.isFinite(n) && n !== 0);
}

function trackIgnoreReason(track, settings) {
  if (track.isFoldable) return "group track";
  if (track.isFrozen) return "frozen";
  if (!track.hasAudioInput && !track.hasMidiInput) return "not an audio or MIDI track";
  if (!track.hasAudioInput && settings.midi != 1) return "MIDI track, MIDI toggle off";
  if (settings.scope == 1 && !track.solo) return "not soloed";
  return null;
}

function detailClipId(args) {
  const tokens = Array.isArray(args) ? args : typeof args === "string" ? args.split(/\s+/) : [];
  if (tokens[0] !== "detail_clip") return null;
  const id = Number(tokens[tokens.indexOf("id") + 1]);
  return tokens.includes("id") && Number.isFinite(id) ? id : null;
}

function addedIds(knownIds, currentIds) {
  return currentIds.filter((id) => !knownIds.has(id));
}

function clipAnalysisRange(clip) {
  const range = clip.warping
    ? { startSec: beatToSec(clip.warpMarkers, clip.loopStart), endSec: beatToSec(clip.warpMarkers, clip.loopEnd) }
    : { startSec: clip.loopStart, endSec: clip.loopEnd };
  const fileSec = clip.sampleLength && clip.sampleRate ? clip.sampleLength / clip.sampleRate : Infinity;
  return { startSec: Math.max(0, range.startSec), endSec: Math.min(fileSec, range.endSec) };
}

function planClipEdits(clip, regionsFileSec) {
  return regionsFileSec.map(({ start, end }) => {
    if (!clip.warping) {
      const beatsPerSec = clip.tempo / 60;
      return {
        loopStart: start,
        loopEnd: end,
        destBeat: clip.startTime + (start - clip.loopStart) * beatsPerSec,
        lengthBeats: (end - start) * beatsPerSec,
      };
    }
    const beatStart = secToBeat(clip.warpMarkers, start);
    const beatEnd = secToBeat(clip.warpMarkers, end);
    return {
      loopStart: beatStart,
      loopEnd: beatEnd,
      destBeat: clip.startTime + (beatStart - clip.loopStart),
      lengthBeats: beatEnd - beatStart,
    };
  });
}

function planChainSteps(loopStartSec, regionsFileSec, minProbeSec) {
  let prevEnd = loopStartSec;
  return regionsFileSec.map(({ start, end }) => {
    const gapSec = start - prevEnd;
    const gap = gapSec > CHAIN_GAP_EPS_SEC ? { start: prevEnd, end: start, probe: gapSec >= minProbeSec } : null;
    prevEnd = end;
    return { loopStart: start, loopEnd: end, gap };
  });
}

function parseNotes(raw) {
  let value = Array.isArray(raw) ? raw.join("") : raw;
  if (typeof value === "string") value = JSON.parse(value);
  if (!value || !Array.isArray(value.notes)) throw new Error("Unrecognized notes format");
  return value.notes.map((n) => ({
    start: n.start_time,
    end: n.start_time + n.duration,
    pitch: n.pitch,
    mute: Boolean(n.mute),
  }));
}

function msToBeats(ms, tempo) {
  return (ms / 1000) * (tempo / 60);
}

function visibleNotes(notes, rangeStart, rangeEnd) {
  return notes
    .filter((n) => n.end > rangeStart && n.start < rangeEnd)
    .map((n) => ({ ...n, start: Math.max(n.start, rangeStart), end: Math.min(n.end, rangeEnd) }))
    .filter((n) => n.end > n.start);
}

function midiRegions(notes, rangeStart, rangeEnd, p) {
  const intervals = visibleNotes(notes, rangeStart, rangeEnd).sort((a, b) => a.start - b.start);
  const touching = (a, b) => b.start <= a.end + TOUCH_EPS_SEC;
  const sounding = mergeSegments(intervals, touching);
  const joined = mergeSegments(sounding, (a, b) => b.start - a.end < p.minSilenceBeats);
  const padded = joined.map((s) => ({
    start: Math.max(rangeStart, s.start - p.preBeats),
    end: Math.min(rangeEnd, s.end + p.postBeats),
  }));
  return mergeSegments(padded, touching);
}

function shiftRegions(regions, offset) {
  return regions.map((r) => ({ start: r.start + offset, end: r.end + offset }));
}

function planMidiEdits(clip, regions) {
  return regions.map(({ start, end }) => ({
    loopStart: start,
    loopEnd: end,
    destBeat: clip.startTime + (start - clip.loopStart),
    lengthBeats: end - start,
  }));
}

function midiPreviewNotes(notes, rangeStart, rangeEnd) {
  const visible = visibleNotes(notes, rangeStart, rangeEnd);
  const pitches = visible.map((n) => n.pitch);
  const low = Math.min(...pitches);
  const high = Math.max(...pitches);
  const length = rangeEnd - rangeStart;
  return visible.flatMap((n) => [
    (n.start - rangeStart) / length,
    (n.end - rangeStart) / length,
    high > low ? (n.pitch - low) / (high - low) : 0.5,
  ]);
}

function chunkPlan(startSec, endSec, sampleRate, chunkSec, windowFrames) {
  const totalFrames = Math.round((endSec - startSec) * sampleRate);
  const chunkFrames = Math.max(windowFrames, Math.floor((chunkSec * sampleRate) / windowFrames) * windowFrames);
  const chunks = [];
  for (let offset = 0; offset < totalFrames; offset += chunkFrames) {
    const frames = Math.min(chunkFrames, totalFrames - offset);
    chunks.push({
      startMs: (startSec + offset / sampleRate) * 1000,
      durMs: (frames / sampleRate) * 1000,
      frames,
    });
  }
  return chunks;
}

function isAllZero(levelsDb) {
  return levelsDb.every((level) => level === -Infinity);
}

function formatDuration(seconds) {
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  return minutes > 0 ? `${minutes}m ${total % 60}s` : `${total}s`;
}

function formatSummary(stats) {
  const clips = `${stats.clips} ${stats.clips === 1 ? "clip" : "clips"}`;
  const body = `${clips} → ${stats.regions} ${stats.regions === 1 ? "region" : "regions"}, ${formatDuration(stats.silenceSec)} silence`;
  const head = stats.dryRun ? `Analysis: ${body} would be removed.` : `Done: ${body} removed.`;
  const removed = stats.removed > 0 ? ` ${removedClipsText(stats)}.` : "";
  const notices = skippedAndIgnored(stats);
  return head + removed + (notices.length > 0 ? ` ${notices.join(", ")} (see Max window).` : "");
}

function skippedAndIgnored(stats) {
  return [
    ...(stats.skipped > 0 ? [`${stats.skipped} skipped`] : []),
    ...(stats.ignored > 0 ? [`${plural(stats.ignored, "track")} ignored`] : []),
  ];
}

function removedClipsText(stats) {
  return `${plural(stats.removed, "silent clip")} ${stats.dryRun ? "would be deleted" : "deleted"}`;
}

function downsampleMax(levels, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const from = Math.floor((i * levels.length) / n);
    const to = Math.max(from + 1, Math.floor(((i + 1) * levels.length) / n));
    let max = -Infinity;
    for (let j = from; j < to && j < levels.length; j++) max = Math.max(max, levels[j]);
    out.push(max);
  }
  return out;
}

function normalizeRegions(regions, durationSec) {
  if (!(durationSec > 0)) return [];
  return regions.flatMap((r) => [r.start / durationSec, r.end / durationSec]);
}

function silenceSeconds(regions, durationSec) {
  return durationSec - regions.reduce((sum, r) => sum + (r.end - r.start), 0);
}

function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}

function dbToUnit(db, minDb = -90, maxDb = 0) {
  return clamp01((db - minDb) / (maxDb - minDb));
}

function unitToDb(unit, minDb = -90, maxDb = 0) {
  return minDb + clamp01(unit) * (maxDb - minDb);
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function formatResultLines(stats, elapsedSec) {
  const elapsed = `${elapsedSec.toFixed(1)}s`;
  return [
    stats.dryRun ? "Analysis" : "Done",
    `${plural(stats.clips, "clip")} · ${plural(stats.regions, "region")}`,
    `${formatDuration(stats.silenceSec)} silence ${stats.dryRun ? "would be removed" : "removed"}`,
    ...(stats.removed > 0 ? [removedClipsText(stats)] : []),
    [...skippedAndIgnored(stats), elapsed].join(" · "),
  ];
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    windowLevelsDb,
    detectRegions,
    isNoOp,
    clipDecision,
    beatToSec,
    secToBeat,
    parseWarpMarkers,
    parseIdList,
    addedIds,
    detailClipId,
    trackIgnoreReason,
    clipAnalysisRange,
    parseNotes,
    msToBeats,
    midiRegions,
    shiftRegions,
    planMidiEdits,
    midiPreviewNotes,
    planClipEdits,
    planChainSteps,
    chunkPlan,
    isAllZero,
    formatSummary,
    formatDuration,
    downsampleMax,
    normalizeRegions,
    silenceSeconds,
    dbToUnit,
    unitToDb,
    formatResultLines,
  };
}
