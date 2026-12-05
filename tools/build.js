const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const OUT_PATH = path.join(ROOT, "dist", "The Stripper.amxd");
const AMXD_AUDIO_EFFECT = 1633771873;
const DEVICE_WIDTH = 640;
const DEVICE_HEIGHT = 169;

// Top-level patcher settings of a stock Max Audio Effect device. `boxes` and `lines` are
// placeholders that keep their key position; buildPatcherJson replaces them.
const BASE_PATCHER = {
  fileversion: 1,
  appversion: { major: 8, minor: 1, revision: 2, architecture: "x64", modernui: 1 },
  classnamespace: "box",
  rect: [236, 105, 385, 229],
  openrect: [0, 0, 0, 169],
  bglocked: 0,
  openinpresentation: 0,
  default_fontsize: 10,
  default_fontface: 0,
  default_fontname: "Arial Bold",
  gridonopen: 1,
  gridsize: [8, 8],
  gridsnaponopen: 1,
  objectsnaponopen: 1,
  statusbarvisible: 2,
  toolbarvisible: 1,
  lefttoolbarpinned: 0,
  toptoolbarpinned: 0,
  righttoolbarpinned: 0,
  bottomtoolbarpinned: 0,
  toolbars_unpinned_last_save: 0,
  tallnewobj: 0,
  boxanimatetime: 500,
  enablehscroll: 1,
  enablevscroll: 1,
  devicewidth: 0,
  description: "",
  digest: "",
  tags: "",
  style: "",
  subpatcher_template: "",
  boxes: [],
  lines: [],
  dependency_cache: [],
  latency: 0,
  project: {
    version: 1,
    creationdate: 3590052493,
    modificationdate: 3590052493,
    viewrect: [0, 0, 300, 500],
    autoorganize: 1,
    hideprojectwindow: 1,
    showdependencies: 1,
    autolocalize: 0,
    contents: { patchers: {} },
    layout: {},
    searchpath: {},
    detailsvisible: 0,
    amxdtype: AMXD_AUDIO_EFFECT,
    readonly: 0,
    devpathtype: 0,
    devpath: ".",
    sortmode: 0,
    viewmode: 0,
  },
  autosave: 0,
};

function bundleSources() {
  const read = (name) => fs.readFileSync(path.join(ROOT, "src", name), "utf8");
  const core = read("core.js");
  return { deviceCode: core + "\n" + read("device.js"), viewCode: core + "\n" + read("view.js") };
}

// ---- box builders ----

function newObj(id, text, rect, numinlets, outlettypes) {
  return {
    id,
    maxclass: "newobj",
    numinlets,
    numoutlets: outlettypes.length,
    outlettype: outlettypes,
    patching_rect: rect,
    text,
  };
}

function messageBox(id, text, rect) {
  return {
    id,
    maxclass: "message",
    numinlets: 2,
    numoutlets: 1,
    outlettype: [""],
    patching_rect: rect,
    text,
  };
}

function presentationFields(varname, rect) {
  return { presentation: 1, presentation_rect: rect, varname };
}

function liveDial(id, name, { min, max, initial, unitstyle }, patchRect, presRect) {
  return {
    id,
    maxclass: "live.dial",
    numinlets: 1,
    numoutlets: 2,
    outlettype: ["", "float"],
    parameter_enable: 1,
    patching_rect: patchRect,
    saved_attribute_attributes: {
      valueof: {
        parameter_initial: [initial],
        parameter_initial_enable: 1,
        parameter_longname: name,
        parameter_mmax: max,
        parameter_mmin: min,
        parameter_modmode: 0,
        parameter_shortname: name,
        parameter_type: 0,
        parameter_unitstyle: unitstyle,
      },
    },
    ...presentationFields(name, presRect),
  };
}

function liveMenu(id, name, items, patchRect, presRect) {
  return {
    id,
    maxclass: "live.menu",
    numinlets: 1,
    numoutlets: 3,
    outlettype: ["", "", "float"],
    parameter_enable: 1,
    patching_rect: patchRect,
    saved_attribute_attributes: {
      valueof: {
        parameter_enum: items,
        parameter_initial: [0],
        parameter_initial_enable: 1,
        parameter_longname: name,
        parameter_mmax: items.length - 1,
        parameter_modmode: 0,
        parameter_shortname: name,
        parameter_type: 2,
      },
    },
    ...presentationFields(name, presRect),
  };
}

function liveButton(id, label, patchRect, presRect) {
  return {
    id,
    maxclass: "live.text",
    mode: 0,
    numinlets: 1,
    numoutlets: 2,
    outlettype: ["", ""],
    parameter_enable: 1,
    patching_rect: patchRect,
    saved_attribute_attributes: {
      valueof: {
        parameter_enum: ["val1", "val2"],
        parameter_invisible: 1,
        parameter_longname: label,
        parameter_mmax: 1,
        parameter_modmode: 0,
        parameter_shortname: label,
        parameter_type: 2,
      },
    },
    text: label,
    texton: label,
    ...presentationFields(label, presRect),
  };
}

function liveToggle(id, label, patchRect, presRect) {
  return {
    id,
    automation: "off",
    automationon: "on",
    maxclass: "live.text",
    numinlets: 1,
    numoutlets: 2,
    outlettype: ["", ""],
    parameter_enable: 1,
    patching_rect: patchRect,
    saved_attribute_attributes: {
      valueof: {
        parameter_enum: ["off", "on"],
        parameter_initial: [0],
        parameter_initial_enable: 1,
        parameter_linknames: 1,
        parameter_longname: label,
        parameter_mmax: 1,
        parameter_shortname: label,
        parameter_type: 2,
      },
    },
    text: label,
    texton: label,
    ...presentationFields(label, presRect),
  };
}

function themeColor(id, name, rect) {
  return newObj(id, `themecolor ${name}`, rect, 1, ["list", "bang"]);
}

function v8ui(id, code, patchRect, presRect) {
  return {
    filename: "none",
    id,
    maxclass: "v8ui",
    numinlets: 1,
    numoutlets: 1,
    outlettype: [""],
    parameter_enable: 0,
    patching_rect: patchRect,
    textfile: { text: code, filename: "none", flags: 0, embed: 1, autowatch: 0 },
    ...presentationFields("Display", presRect),
  };
}

function codebox(id, code, rect) {
  return {
    code,
    filename: "none",
    fontface: 0,
    fontname: "Menlo",
    fontsize: 12,
    id,
    maxclass: "v8.codebox",
    numinlets: 1,
    numoutlets: 2,
    outlettype: ["", ""],
    patching_rect: rect,
    saved_object_attributes: { parameter_enable: 0 },
  };
}

// ---- patcher ----

const DIAL_SPECS = [
  { id: "dial-threshold", name: "Threshold", message: "threshold", min: -90, max: 0, initial: -64, unitstyle: 4 },
  { id: "dial-minsilence", name: "Min Silence", message: "minsilence", min: 20, max: 5000, initial: 150, unitstyle: 2 },
  { id: "dial-minsound", name: "Min Sound", message: "minsound", min: 0, max: 2000, initial: 200, unitstyle: 2 },
  { id: "dial-pre", name: "Pre", message: "prepad", min: 0, max: 500, initial: 40, unitstyle: 2 },
  { id: "dial-post", name: "Post", message: "postpad", min: 0, max: 2000, initial: 100, unitstyle: 2 },
];

const DISPLAY_RECT = [6, 6, 380, 157];
const GRID = { x0: 396, y0: 6, stepX: 80, stepY: 62, width: 76, height: 58 };
const BUTTON_Y = 136;
const BUTTON_HEIGHT = 22;
const MIDI_TOGGLE_RECT = [GRID.x0, BUTTON_Y, 44, BUTTON_HEIGHT];
const MENU_HEIGHT = 22;
const THEME_COLORS = [
  "live_lcd_bg",
  "live_lcd_frame",
  "live_lcd_title",
  "live_display_line_one",
  "live_display_line_two",
  "live_threshold_line_color",
  "live_value_bar",
  "live_display_scale_text",
  "live_alert",
];
const COLUMN_STEP = 130;
const UI_PATCH_Y = 110;
const PREPEND_Y = 190;

function gridRect(index, height = GRID.height) {
  const col = index % 3;
  const row = Math.floor(index / 3);
  return [GRID.x0 + col * GRID.stepX, GRID.y0 + row * GRID.stepY + (GRID.height - height) / 2, GRID.width, height];
}

function buildPatcher(deviceCode, viewCode) {
  const boxes = [];
  const lines = [];
  const connect = (source, outlet, destination, inlet) =>
    lines.push({ patchline: { source: [source, outlet], destination: [destination, inlet] } });
  const column = (index) => 20 + index * COLUMN_STEP;

  boxes.push(newObj("plugin", "plugin~", [20, 20, 53, 20], 2, ["signal", "signal"]));
  boxes.push(newObj("plugout", "plugout~", [20, 60, 53, 20], 2, ["signal", "signal"]));
  connect("plugin", 0, "plugout", 0);
  connect("plugin", 1, "plugout", 1);

  const uiIds = [];
  DIAL_SPECS.forEach((spec, i) => {
    boxes.push(liveDial(spec.id, spec.name, spec, [column(i + 2), UI_PATCH_Y, 64, 56], gridRect(i)));
    boxes.push(newObj(`prepend-${spec.id}`, `prepend ${spec.message}`, [column(i + 2), PREPEND_Y, 110, 20], 1, [""]));
    connect(spec.id, 0, `prepend-${spec.id}`, 0);
    connect(`prepend-${spec.id}`, 0, "codebox", 0);
    uiIds.push(spec.id);
  });

  boxes.push(
    liveMenu("menu-scope", "Scope", ["All Audio Tracks", "Soloed Tracks"], [column(7), UI_PATCH_Y, 110, 20], gridRect(5, MENU_HEIGHT))
  );
  boxes.push(newObj("prepend-menu-scope", "prepend scope", [column(7), PREPEND_Y, 90, 20], 1, [""]));
  connect("menu-scope", 0, "prepend-menu-scope", 0);
  connect("prepend-menu-scope", 0, "codebox", 0);
  uiIds.push("menu-scope");

  boxes.push(liveToggle("toggle-midi", "MIDI", [column(10), UI_PATCH_Y, 44, 22], MIDI_TOGGLE_RECT));
  boxes.push(newObj("prepend-toggle-midi", "prepend midi", [column(10), PREPEND_Y, 90, 20], 1, [""]));
  connect("toggle-midi", 0, "prepend-toggle-midi", 0);
  connect("prepend-toggle-midi", 0, "codebox", 0);

  const buttons = [
    { id: "button-analyze", label: "Analyze", message: "analyze", patchX: column(8), presRect: [GRID.x0 + 48, BUTTON_Y, 92, BUTTON_HEIGHT] },
    { id: "button-strip", label: "Strip Silence", message: "strip", patchX: column(9), presRect: [GRID.x0 + 144, BUTTON_Y, 94, BUTTON_HEIGHT] },
  ];
  for (const b of buttons) {
    boxes.push(liveButton(b.id, b.label, [b.patchX, UI_PATCH_Y, 90, 22], b.presRect));
    boxes.push(newObj(`route-${b.id}`, "route bang 1", [b.patchX, PREPEND_Y, 80, 20], 1, ["", "", ""]));
    boxes.push(messageBox(`msg-${b.id}`, b.message, [b.patchX, PREPEND_Y + 40, 60, 22]));
    connect(b.id, 0, `route-${b.id}`, 0);
    connect(`route-${b.id}`, 0, `msg-${b.id}`, 0);
    connect(`route-${b.id}`, 1, `msg-${b.id}`, 0);
    connect(`msg-${b.id}`, 0, "codebox", 0);
  }

  boxes.push(newObj("thisdevice", "live.thisdevice", [20, 110, 89, 20], 1, ["bang", "int", "int"]));
  const triggerOutlets = 1 + uiIds.length + THEME_COLORS.length;
  boxes.push(newObj("init-trigger", `t ${Array(triggerOutlets).fill("b").join(" ")}`, [20, 150, 260, 20], 1, Array(triggerOutlets).fill("bang")));
  boxes.push(messageBox("msg-init", "init", [20, 190, 40, 22]));
  connect("thisdevice", 0, "init-trigger", 0);
  connect("init-trigger", 0, "msg-init", 0);
  connect("msg-init", 0, "codebox", 0);
  uiIds.forEach((id, i) => connect("init-trigger", i + 1, id, 0));

  boxes.push(codebox("codebox", deviceCode, [20, 280, 700, 420]));
  boxes.push(v8ui("display", viewCode, [740, 420, 380, 157], DISPLAY_RECT));
  boxes.push(newObj("route-threshold", "route threshold", [1140, 420, 100, 20], 1, ["", ""]));
  boxes.push(newObj("buffer", "buffer~ stripsil_placeholder 1000 2", [740, 340, 200, 20], 1, ["float", "bang"]));
  boxes.push(messageBox("msg-loaded", "loaded", [740, 380, 50, 22]));
  connect("codebox", 0, "display", 0);
  connect("display", 0, "route-threshold", 0);
  connect("route-threshold", 0, "dial-threshold", 0);
  THEME_COLORS.forEach((name, i) => {
    const x = 20 + i * 130;
    boxes.push(themeColor(`theme-${name}`, name, [x, 730, 130, 20]));
    boxes.push(newObj(`prepend-theme-${name}`, `prepend color ${name}`, [x, 770, 130, 20], 1, [""]));
    connect("init-trigger", uiIds.length + 1 + i, `theme-${name}`, 0);
    connect(`theme-${name}`, 0, `prepend-theme-${name}`, 0);
    connect(`prepend-theme-${name}`, 0, "display", 0);
  });
  connect("codebox", 1, "buffer", 0);
  connect("buffer", 1, "msg-loaded", 0);
  connect("msg-loaded", 0, "codebox", 0);

  return withMaxIds(boxes, lines);
}

function withMaxIds(boxes, lines) {
  const ids = new Map(boxes.map((box, i) => [box.id, `obj-${i + 1}`]));
  const remap = ([id, port]) => [ids.get(id), port];
  return {
    boxes: boxes.map((box) => ({ box: { ...box, id: ids.get(box.id) } })),
    lines: lines.map(({ patchline }) => ({
      patchline: { source: remap(patchline.source), destination: remap(patchline.destination) },
    })),
  };
}

function buildPatcherJson(deviceCode, viewCode) {
  const { boxes, lines } = buildPatcher(deviceCode, viewCode);
  const patcher = {
    ...BASE_PATCHER,
    appversion: { major: 9, minor: 0, revision: 5, architecture: "x64", modernui: 1 },
    rect: [100, 100, 1400, 900],
    openrect: [0, 0, DEVICE_WIDTH, DEVICE_HEIGHT],
    openinpresentation: 1,
    devicewidth: DEVICE_WIDTH,
    boxes,
    lines,
    project: { ...BASE_PATCHER.project, amxdtype: AMXD_AUDIO_EFFECT },
  };
  return JSON.stringify({ patcher }, null, "\t");
}

// ---- .amxd container ----

function u32le(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value);
  return buffer;
}

function encodeAmxd(json) {
  const payload = Buffer.concat([Buffer.from(json, "utf8"), Buffer.from([0])]);
  return Buffer.concat([
    Buffer.from("ampf"),
    u32le(4),
    Buffer.from("aaaa"),
    Buffer.from("meta"),
    u32le(4),
    u32le(0),
    Buffer.from("ptch"),
    u32le(payload.length),
    payload,
  ]);
}

function build(outPath = OUT_PATH) {
  const { deviceCode, viewCode } = bundleSources();
  const json = buildPatcherJson(deviceCode, viewCode);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, encodeAmxd(json));
  return outPath;
}

if (require.main === module) {
  const out = build();
  console.log(`Wrote ${path.relative(ROOT, out)} (${fs.statSync(out).size} bytes)`);
}

module.exports = { build, encodeAmxd, buildPatcherJson };
