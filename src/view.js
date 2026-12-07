inlets = 1;
outlets = 1;

mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;

const HEADER_H = 14;
const FOOTER_H = 12;
const PAD = 4;
const THRESHOLD_STEP_DB = 0.5;
const OUTSIDE_ALPHA = 0.4;
const SILENCE_ALPHA = 0.25;
const NOTE_H = 2;
const FONT = "Ableton Sans Medium Regular";

const colors = {
  live_lcd_bg: [0.13, 0.13, 0.13, 1],
  live_lcd_frame: [0.3, 0.3, 0.3, 1],
  live_lcd_title: [0.85, 0.85, 0.85, 1],
  live_display_line_one: [1, 0.65, 0.2, 1],
  live_display_line_two: [0.5, 0.5, 0.5, 1],
  live_threshold_line_color: [1, 0.3, 0.3, 1],
  live_value_bar: [1, 0.65, 0.2, 1],
  live_display_scale_text: [0.6, 0.6, 0.6, 1],
  live_alert: [1, 0.3, 0.3, 1],
};

const view = {
  mode: "empty",
  hint: "Select a clip to preview",
  statusText: "",
  clipName: "",
  durationSec: 0,
  envelope: [],
  midiNotes: null,
  midiEnabled: false,
  spans: [],
  hasRegions: false,
  regionCount: 0,
  silenceSec: 0,
  thresholdDb: -64,
  frac: 0,
  text: "",
  resultLines: [],
};

// ---- messages ----

function color(name, r, g, b, a) {
  colors[name] = [r, g, b, a];
  mgraphics.redraw();
}

function empty(...words) {
  view.mode = "empty";
  view.hint = words.join(" ");
  mgraphics.redraw();
}

function loading(frac, ...words) {
  view.mode = "loading";
  view.frac = frac;
  view.text = "Loading " + words.join(" ");
  mgraphics.redraw();
}

function clip(durationSec, ...words) {
  view.mode = "preview";
  view.durationSec = durationSec;
  view.clipName = words.join(" ");
  view.envelope = [];
  view.midiNotes = null;
  view.spans = [];
  view.hasRegions = false;
  view.regionCount = 0;
  view.silenceSec = 0;
  mgraphics.redraw();
}

function envelope(...levels) {
  view.envelope = levels;
  view.midiNotes = null;
  mgraphics.redraw();
}

function midinotes(...flat) {
  view.midiNotes = flat;
  view.envelope = [];
  mgraphics.redraw();
}

function midienabled(value) {
  view.midiEnabled = value == 1;
  mgraphics.redraw();
}

function regions(count, silenceSec, ...bounds) {
  view.hasRegions = true;
  view.regionCount = count;
  view.silenceSec = silenceSec;
  view.spans = bounds;
  mgraphics.redraw();
}

function threshold(db) {
  view.thresholdDb = db;
  mgraphics.redraw();
}

function progress(frac, ...words) {
  view.mode = "running";
  view.frac = frac;
  view.text = words.join(" ");
  mgraphics.redraw();
}

function results(clips, regionCount, silenceSec, skipped, elapsedSec, dryRun, removed = 0, ignored = 0) {
  const stats = { clips, regions: regionCount, silenceSec, skipped, removed, ignored, dryRun: dryRun == 1 };
  view.mode = "results";
  view.resultLines = formatResultLines(stats, elapsedSec);
  mgraphics.redraw();
}

function status(...words) {
  view.statusText = words.join(" ");
  mgraphics.redraw();
}

// ---- geometry ----

function displaySize() {
  if (mgraphics.size && mgraphics.size[0] > 0) return { w: mgraphics.size[0], h: mgraphics.size[1] };
  const r = box.rect;
  return { w: r[2] - r[0], h: r[3] - r[1] };
}

function plotRect() {
  const { w, h } = displaySize();
  return { x: 1, y: HEADER_H, w: w - 2, h: h - HEADER_H - FOOTER_H };
}

function thresholdY(plot) {
  return plot.y + plot.h * (1 - dbToUnit(view.thresholdDb));
}

// ---- drawing helpers ----

function setColor(name, alpha = 1) {
  const c = colors[name];
  mgraphics.set_source_rgba(c[0], c[1], c[2], c[3] * alpha);
}

function textWidth(text) {
  return mgraphics.text_measure(text)[0];
}

function fitText(text, maxWidth) {
  if (textWidth(text) <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && textWidth(cut + "…") > maxWidth) cut = cut.slice(0, -1);
  return cut + "…";
}

function useFont(size) {
  mgraphics.select_font_face(FONT);
  mgraphics.set_font_size(size);
}

function drawText(text, x, y, size, colorName, align = "left", maxWidth = Infinity) {
  useFont(size);
  setColor(colorName);
  text = fitText(text, maxWidth);
  const width = textWidth(text);
  const left = align === "center" ? x - width / 2 : align === "right" ? x - width : x;
  mgraphics.move_to(left, y);
  mgraphics.show_text(text);
}

function fillRect(x, y, w, h, colorName, alpha = 1) {
  setColor(colorName, alpha);
  mgraphics.rectangle(x, y, w, h);
  mgraphics.fill();
}

function drawProgressBar(frac, y) {
  const { w } = displaySize();
  const barW = w - 4 * PAD;
  fillRect(2 * PAD, y, barW, 4, "live_lcd_frame");
  fillRect(2 * PAD, y, barW * Math.min(1, Math.max(0, frac)), 4, "live_value_bar");
}

function regionLabel(count) {
  return `${count} ${count === 1 ? "region" : "regions"}`;
}

function insideRegion(pos) {
  for (let i = 0; i < view.spans.length; i += 2) {
    if (pos >= view.spans[i] && pos <= view.spans[i + 1]) return true;
  }
  return false;
}

function silenceBounds() {
  const bounds = [0];
  view.spans.forEach((b) => bounds.push(b));
  bounds.push(1);
  return bounds;
}

// ---- painting ----

function paint() {
  const { w, h } = displaySize();
  setColor("live_lcd_bg");
  mgraphics.rectangle_rounded(0.5, 0.5, w - 1, h - 1, 3, 3);
  mgraphics.fill();
  setColor("live_lcd_frame");
  mgraphics.set_line_width(1);
  mgraphics.rectangle_rounded(0.5, 0.5, w - 1, h - 1, 3, 3);
  mgraphics.stroke();

  if (view.mode === "preview") drawPreview();
  else if (view.mode === "loading" || view.mode === "running") drawProgress();
  else if (view.mode === "results") drawResults();
  else drawEmpty();
  drawFooter();
}

function drawPreview() {
  const { w } = displaySize();
  const plot = plotRect();
  const summary = previewSummary();
  drawText(summary, w - PAD, 11, 9, "live_display_scale_text", "right");
  const nameWidth = w - 3 * PAD - textWidth(summary);
  drawText(view.clipName, PAD, 11, 9, "live_lcd_title", "left", nameWidth);
  drawSilenceSpans(plot);
  if (isMidiPreview()) return drawNotes(plot);
  drawEnvelope(plot);
  drawThreshold(plot);
}

function isMidiPreview() {
  return view.midiNotes !== null;
}

function previewSummary() {
  const parts = [];
  if (view.hasRegions && view.regionCount === 0 && !isMidiPreview()) {
    parts.push("Silent clip · will be deleted");
  } else if (view.hasRegions) {
    const percent = view.durationSec > 0 ? Math.round((view.silenceSec / view.durationSec) * 100) : 0;
    parts.push(`${regionLabel(view.regionCount)} · ${formatDuration(view.silenceSec)} silence (${percent}%)`);
  }
  if (isMidiPreview() && !view.midiEnabled) parts.push("MIDI off");
  return parts.join(" · ");
}

function drawSilenceSpans(plot) {
  const bounds = silenceBounds();
  for (let i = 0; i < bounds.length; i += 2) {
    const x = plot.x + bounds[i] * plot.w;
    fillRect(x, plot.y, (bounds[i + 1] - bounds[i]) * plot.w, plot.h, "live_display_line_two", SILENCE_ALPHA);
  }
}

function drawEnvelope(plot) {
  const count = view.envelope.length;
  if (count === 0) return;
  const step = plot.w / count;
  for (let i = 0; i < count; i++) {
    const barH = plot.h * dbToUnit(view.envelope[i]);
    const alpha = insideRegion((i + 0.5) / count) ? 1 : OUTSIDE_ALPHA;
    fillRect(plot.x + i * step, plot.y + plot.h - barH, Math.max(1, step), barH, "live_display_line_one", alpha);
  }
}

function drawNotes(plot) {
  for (let i = 0; i + 2 < view.midiNotes.length; i += 3) {
    const [x0, x1, pitch] = view.midiNotes.slice(i, i + 3);
    const alpha = insideRegion((x0 + x1) / 2) ? 1 : OUTSIDE_ALPHA;
    const y = plot.y + (1 - pitch) * (plot.h - NOTE_H);
    fillRect(plot.x + x0 * plot.w, y, Math.max(1, (x1 - x0) * plot.w), NOTE_H, "live_display_line_one", alpha);
  }
}

function drawThreshold(plot) {
  const y = Math.round(thresholdY(plot)) + 0.5;
  setColor("live_threshold_line_color");
  mgraphics.set_line_width(1);
  mgraphics.move_to(plot.x, y);
  mgraphics.line_to(plot.x + plot.w, y);
  mgraphics.stroke();
  const labelY = y > plot.y + 10 ? y - 2 : y + 9;
  drawText(`${view.thresholdDb.toFixed(1)} dB`, plot.x + plot.w - PAD, labelY, 8, "live_threshold_line_color", "right");
}

function drawProgress() {
  const { w, h } = displaySize();
  const mid = h / 2;
  drawText(view.text, w / 2, mid - 6, 10, "live_lcd_title", "center", w - 4 * PAD);
  drawProgressBar(view.frac, mid + 2);
}

function drawResults() {
  const { w, h } = displaySize();
  const lineH = 14;
  const top = h / 2 - (view.resultLines.length * lineH) / 2 + 8;
  view.resultLines.forEach((line, i) => {
    const size = i === 0 ? 14 : 10;
    drawText(line, w / 2, top + i * lineH + (i === 0 ? 0 : 4), size, i === 0 ? "live_lcd_title" : "live_display_scale_text", "center");
  });
}

function drawEmpty() {
  const { w, h } = displaySize();
  drawText(view.hint, w / 2, h / 2, 10, "live_display_scale_text", "center", w - 4 * PAD);
}

function drawFooter() {
  const { w, h } = displaySize();
  if (!view.statusText) return;
  const colorName = view.statusText.indexOf("Error") === 0 ? "live_alert" : "live_display_scale_text";
  drawText(view.statusText, PAD, h - 3, 8, colorName, "left", w - 2 * PAD);
}

// ---- interaction ----

let dragging = false;

function setThresholdFromPointer(y) {
  const plot = plotRect();
  const unit = 1 - (y - plot.y) / plot.h;
  const db = Math.round(unitToDb(unit) / THRESHOLD_STEP_DB) * THRESHOLD_STEP_DB;
  view.thresholdDb = db;
  outlet(0, "threshold", db);
  mgraphics.redraw();
}

function inPlot(x, y) {
  const plot = plotRect();
  return x >= plot.x && x <= plot.x + plot.w && y >= plot.y && y <= plot.y + plot.h;
}

function canDragThreshold() {
  return view.mode === "preview" && !isMidiPreview();
}

function onpointerdown(e) {
  dragging = canDragThreshold() && inPlot(e.clientX, e.clientY);
  if (dragging) setThresholdFromPointer(e.clientY);
}

function onpointermove(e) {
  if (dragging && canDragThreshold() && (e.buttons & 1)) setThresholdFromPointer(e.clientY);
}

function onpointerup() {
  dragging = false;
}
