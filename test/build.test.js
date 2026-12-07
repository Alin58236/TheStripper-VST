const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const outPath = path.join(root, "dist", "The Stripper.amxd");

execFileSync(process.execPath, [path.join(root, "tools", "build.js")], { stdio: "pipe" });
const bytes = fs.readFileSync(outPath);
const ptchLength = bytes.readUInt32LE(28);
const json = bytes.subarray(32, 32 + ptchLength - 1).toString("utf8");
const patcher = JSON.parse(json).patcher;
const boxes = new Map(patcher.boxes.map((b) => [b.box.id, b.box]));

test("amxd header layout", () => {
  assert.equal(bytes.subarray(0, 4).toString(), "ampf");
  assert.equal(bytes.readUInt32LE(4), 4);
  assert.equal(bytes.subarray(8, 12).toString(), "aaaa");
  assert.equal(bytes.subarray(12, 16).toString(), "meta");
  assert.equal(bytes.readUInt32LE(16), 4);
  assert.equal(bytes.readUInt32LE(20), 0);
  assert.equal(bytes.subarray(24, 28).toString(), "ptch");
});

test("ptch length covers JSON plus trailing NUL, to end of file", () => {
  assert.equal(32 + ptchLength, bytes.length);
  assert.equal(bytes[bytes.length - 1], 0);
  assert.equal(Buffer.byteLength(json, "utf8") + 1, ptchLength);
});

test("patcher is an audio effect with Max 9 app version", () => {
  assert.equal(patcher.project.amxdtype, 1633771873);
  assert.equal(patcher.appversion.major, 9);
  assert.equal(patcher.openinpresentation, 1);
});

test("box ids are unique", () => {
  assert.equal(boxes.size, patcher.boxes.length);
});

test("every patchline references existing boxes with in-range inlets/outlets", () => {
  assert.ok(patcher.lines.length > 0);
  for (const { patchline } of patcher.lines) {
    const [srcId, outlet] = patchline.source;
    const [dstId, inlet] = patchline.destination;
    assert.ok(boxes.has(srcId), `unknown source ${srcId}`);
    assert.ok(boxes.has(dstId), `unknown destination ${dstId}`);
    assert.ok(outlet >= 0 && outlet < boxes.get(srcId).numoutlets, `${srcId} outlet ${outlet}`);
    assert.ok(inlet >= 0 && inlet < boxes.get(dstId).numinlets, `${dstId} inlet ${inlet}`);
  }
});

test("outlettype length matches numoutlets", () => {
  for (const box of boxes.values()) {
    if (box.numoutlets > 0) assert.equal(box.outlettype.length, box.numoutlets, box.id);
  }
});

const byClass = (cls) => [...boxes.values()].find((b) => b.maxclass === cls);

test("ids use Max's obj-N convention", () => {
  for (const id of boxes.keys()) assert.match(id, /^obj-\d+$/);
});

test("presentation boxes fit inside the device", () => {
  for (const box of boxes.values()) {
    if (!box.presentation) continue;
    const [x, y, w, h] = box.presentation_rect;
    assert.ok(x >= 0 && y >= 0, box.id);
    assert.ok(x + w <= patcher.devicewidth, `${box.id} exceeds width`);
    assert.ok(y + h <= 169, `${box.id} exceeds height`);
  }
});

test("codebox code parses as JavaScript and has no Max globals in core", () => {
  const code = byClass("v8.codebox").code;
  assert.doesNotThrow(() => new vm.Script(code));
  assert.doesNotThrow(() => new Function(code));
  const core = fs.readFileSync(path.join(root, "src", "core.js"), "utf8");
  assert.doesNotMatch(core, /\b(outlet|post|LiveAPI|Buffer|Task)\b/);
});

const describe = (b) => (b.maxclass === "newobj" ? b.text : b.maxclass);

const linesFrom = (id) => patcher.lines.map((l) => l.patchline).filter((l) => l.source[0] === id);

test("codebox wiring: outlet 0 to the display, outlet 1 to buffer~", () => {
  const codebox = byClass("v8.codebox");
  assert.equal(codebox.numoutlets, 2);
  const targets = linesFrom(codebox.id).map((l) => `${l.source[1]}->${describe(boxes.get(l.destination[0]))}`);
  assert.deepEqual(targets.sort(), ["0->v8ui", "1->buffer~ stripsil_placeholder 1000 2"]);
  assert.equal(byClass("live.comment"), undefined);
});

test("device is 640 wide and the display sits at the spec rect", () => {
  assert.equal(patcher.devicewidth, 640);
  assert.deepEqual(byClass("v8ui").presentation_rect, [6, 6, 380, 157]);
});

test("v8ui embeds core + view code that parses and has the textfile shape", () => {
  const display = byClass("v8ui");
  assert.equal(display.filename, "none");
  assert.deepEqual(display.textfile, { text: display.textfile.text, filename: "none", flags: 0, embed: 1, autowatch: 0 });
  assert.doesNotThrow(() => new vm.Script(display.textfile.text));
  assert.match(display.textfile.text, /function detectRegions/);
  assert.match(display.textfile.text, /function paint\(/);
});

test("display outlet routes threshold to the Threshold dial", () => {
  const display = byClass("v8ui");
  const [toRoute] = linesFrom(display.id);
  const route = boxes.get(toRoute.destination[0]);
  assert.equal(route.text, "route threshold");
  const [toDial] = linesFrom(route.id).filter((l) => l.source[1] === 0);
  const dial = boxes.get(toDial.destination[0]);
  assert.equal(dial.maxclass, "live.dial");
  assert.equal(dial.varname, "Threshold");
  assert.equal(toDial.destination[1], 0);
});

test("every themecolor feeds prepend color <name> into the display and is banged before init", () => {
  const display = byClass("v8ui");
  const themes = [...boxes.values()].filter((b) => b.maxclass === "newobj" && b.text.startsWith("themecolor "));
  assert.equal(themes.length, 9);
  const trigger = [...boxes.values()].find((b) => b.maxclass === "newobj" && b.text.startsWith("t b"));
  const initMsg = [...boxes.values()].find((b) => b.maxclass === "message" && b.text === "init");
  const initOutlet = linesFrom(trigger.id).find((l) => l.destination[0] === initMsg.id).source[1];
  assert.equal(initOutlet, 0);
  for (const theme of themes) {
    const name = theme.text.split(" ")[1];
    assert.deepEqual(theme.outlettype, ["list", "bang"]);
    const [toPrepend] = linesFrom(theme.id);
    assert.equal(boxes.get(toPrepend.destination[0]).text, `prepend color ${name}`);
    const [toDisplay] = linesFrom(toPrepend.destination[0]);
    assert.equal(toDisplay.destination[0], display.id);
    const banged = patcher.lines.map((l) => l.patchline).find((l) => l.destination[0] === theme.id);
    assert.equal(banged.source[0], trigger.id);
    assert.ok(banged.source[1] > initOutlet, "trigger fires right to left, so higher outlets run before init");
  }
});

test("presentation rects do not overlap", () => {
  const rects = [...boxes.values()].filter((b) => b.presentation).map((b) => [b.id, ...b.presentation_rect]);
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const [, ax, ay, aw, ah] = rects[i];
      const [, bx, by, bw, bh] = rects[j];
      const apart = ax + aw <= bx || bx + bw <= ax || ay + ah <= by || by + bh <= ay;
      assert.ok(apart, `${rects[i][0]} overlaps ${rects[j][0]}`);
    }
  }
});

function loadView() {
  const calls = [];
  const sent = [];
  const recorder = new Proxy({}, {
    get: (_, name) => (...args) => {
      calls.push([name, ...args]);
      return name === "text_measure" ? [String(args[0]).length * 5, 8] : undefined;
    },
    set: () => true,
  });
  const context = vm.createContext({ mgraphics: Object.assign(recorder, {}), outlet: (...a) => sent.push(a), box: { rect: [0, 0, 380, 157] } });
  const viewCode = byClass("v8ui").textfile.text;
  vm.runInContext(viewCode, context);
  return { context, calls, sent };
}

test("view paints every mode without throwing and drags set the threshold", () => {
  const { context, calls, sent } = loadView();
  const run = (code) => vm.runInContext(code, context);
  const paintMode = (code) => {
    calls.length = 0;
    run(code);
    run("paint()");
    assert.ok(calls.some((c) => c[0] === "fill"));
  };
  paintMode("empty('Select an audio clip to preview')");
  paintMode("loading(0.4, 'Vox')");
  paintMode("clip(10, 'Vox take 2'); envelope(...Array.from({length: 380}, (_, i) => -60 + (i % 50))); regions(2, 4.5, 0.1, 0.3, 0.6, 0.9)");
  paintMode("progress(0.5, 'Stripping 2/4 · Vox')");
  paintMode("results(12, 57, 192, 2, 8.4, 0)");
  paintMode("status('Error: boom')");

  run("clip(10, 'Vox')");
  run("onpointerdown({ clientX: 100, clientY: 14 })");
  assert.deepEqual(sent.at(-1), [0, "threshold", 0]);
  run("onpointermove({ clientX: 100, clientY: 14 + 131 / 2, buttons: 1 })");
  assert.deepEqual(sent.at(-1), [0, "threshold", -45]);
  run("onpointerup()");
  const count = sent.length;
  run("onpointermove({ clientX: 100, clientY: 20, buttons: 1 })");
  assert.equal(sent.length, count);
  run("progress(0.1, 'x')");
  run("onpointerdown({ clientX: 100, clientY: 20 })");
  assert.equal(sent.length, count);
});

test("dial defaults", () => {
  const initial = (varname) => {
    const box = [...boxes.values()].find((b) => b.varname === varname);
    return box.saved_attribute_attributes.valueof.parameter_initial[0];
  };
  assert.equal(initial("Threshold"), -64);
  assert.equal(initial("Min Silence"), 150);
  assert.equal(initial("Min Sound"), 200);
  assert.equal(initial("Pre"), 40);
  assert.equal(initial("Post"), 100);
});

const midiToggle = () => [...boxes.values()].find((b) => b.varname === "MIDI");

test("MIDI toggle is a visible, saved toggle parameter defaulting to off", () => {
  const toggle = midiToggle();
  assert.equal(toggle.maxclass, "live.text");
  assert.notEqual(toggle.mode, 0);
  assert.equal(toggle.text, "MIDI");
  assert.equal(toggle.texton, "MIDI");
  const param = toggle.saved_attribute_attributes.valueof;
  assert.deepEqual(param.parameter_enum, ["off", "on"]);
  assert.equal(param.parameter_type, 2);
  assert.deepEqual(param.parameter_initial, [0]);
  assert.equal(param.parameter_initial_enable, 1);
  assert.equal(param.parameter_invisible, undefined);
  assert.equal(param.parameter_longname, "MIDI");
});

test("MIDI toggle feeds prepend midi into the codebox and is never banged (a bang flips live.text)", () => {
  const toggle = midiToggle();
  const [toPrepend] = linesFrom(toggle.id);
  assert.equal(toPrepend.source[1], 0);
  const prepend = boxes.get(toPrepend.destination[0]);
  assert.equal(prepend.text, "prepend midi");
  assert.deepEqual(linesFrom(prepend.id).map((l) => l.destination[0]), [byClass("v8.codebox").id]);
  const incoming = patcher.lines.map((l) => l.patchline).filter((l) => l.destination[0] === toggle.id);
  assert.deepEqual(incoming, []);
});

test("device reads the saved MIDI toggle value at init by scripting name", () => {
  const code = byClass("v8.codebox").code;
  assert.match(code, /getnamed\("MIDI"\)/);
  assert.match(code, /getvalueof\(\)/);
});

test("button row is MIDI 44, Analyze 92, Strip Silence 94 with 4px gaps", () => {
  const rectOf = (varname) => [...boxes.values()].find((b) => b.varname === varname).presentation_rect;
  assert.deepEqual(rectOf("MIDI"), [396, 136, 44, 22]);
  assert.deepEqual(rectOf("Analyze"), [444, 136, 92, 22]);
  assert.deepEqual(rectOf("Strip Silence"), [540, 136, 94, 22]);
});

test("view paints MIDI previews, hides the threshold interaction and flags MIDI off", () => {
  const { context, calls, sent } = loadView();
  const run = (code) => vm.runInContext(code, context);
  const shownText = () => calls.filter((c) => c[0] === "show_text").map((c) => c[1]);
  const paintPreview = (code) => {
    calls.length = 0;
    run(code);
    run("paint()");
    assert.ok(calls.some((c) => c[0] === "fill"));
  };
  paintPreview("midienabled(1); clip(8, 'Piano'); midinotes(0, 0.25, 0, 0.5, 1, 1, 0.9, 1, 0.5); regions(2, 4, 0, 0.3, 0.5, 1)");
  assert.ok(!shownText().some((t) => t.includes("MIDI off")));
  assert.ok(!shownText().some((t) => t.includes("dB")), "no threshold label for MIDI");
  paintPreview("midienabled(0)");
  assert.ok(shownText().some((t) => t.includes("MIDI off")));

  run("onpointerdown({ clientX: 100, clientY: 20 })");
  assert.equal(sent.length, 0);

  paintPreview("envelope(...Array.from({length: 380}, () => -30)); regions(1, 2, 0, 0.5)");
  assert.ok(!shownText().some((t) => t.includes("MIDI off")));
  assert.ok(shownText().some((t) => t.includes("dB")));

  paintPreview("midinotes(0, 0.5, 0.5); clip(4, 'Next')");
  run("onpointerdown({ clientX: 100, clientY: 20 })");
  assert.equal(sent.length, 1, "clip resets MIDI rendering back to the audio threshold");
});

test("build is self-contained: no Live install paths or template env var", () => {
  const source = fs.readFileSync(path.join(root, "tools", "build.js"), "utf8");
  assert.doesNotMatch(source, /ProgramData|Ableton|THESTRIPPER_TEMPLATE/);
});

test("build succeeds without any environment variables", () => {
  const isolated = path.join(root, "dist", "isolated-env-check.amxd");
  const { build } = require("../tools/build.js");
  const saved = { ...process.env };
  for (const key of Object.keys(process.env)) delete process.env[key];
  try {
    build(isolated);
  } finally {
    Object.assign(process.env, saved);
  }
  assert.deepEqual(fs.readFileSync(isolated), bytes);
  fs.rmSync(isolated);
});

test("view flags a fully silent audio clip and reports deleted silent clips in the results", () => {
  const { context, calls } = loadView();
  const run = (code) => vm.runInContext(code, context);
  const shownText = () => calls.filter((c) => c[0] === "show_text").map((c) => c[1]);
  const paintAfter = (code) => {
    calls.length = 0;
    run(code);
    run("paint()");
  };
  paintAfter("clip(10, 'Room tone'); envelope(...Array.from({length: 380}, () => -120)); regions(0, 10)");
  assert.ok(shownText().some((t) => t.includes("Silent clip") && t.includes("will be deleted")));

  paintAfter("clip(10, 'Vox'); envelope(...Array.from({length: 380}, () => -20)); regions(2, 3, 0, 0.3, 0.6, 1)");
  assert.ok(!shownText().some((t) => t.includes("Silent clip")));

  paintAfter("results(12, 57, 192, 0, 8.4, 0, 2)");
  assert.ok(shownText().includes("2 silent clips deleted"));
});

test("view results show ignored tracks", () => {
  const { context, calls } = loadView();
  const run = (code) => vm.runInContext(code, context);
  run("results(4, 9, 30, 1, 2.5, 1, 0, 6)");
  run("paint()");
  const shown = calls.filter((c) => c[0] === "show_text").map((c) => c[1]);
  assert.ok(shown.includes("1 skipped · 6 tracks ignored · 2.5s"));
});
