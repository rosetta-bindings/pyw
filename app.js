// pyw page: the projects, the editor and the output; Python itself runs in worker.js.
import { examples } from "./examples.js";
import { highlightPython } from "./highlight.js";
import {
  basename, cleanPath, decodeContent, dirname, join, loadWorkspace, saveWorkspace, toBytes, unzip, zip,
} from "./workspace.js";

const $ = (id) => document.getElementById(id);
const code = $("code"), output = $("output"), status = $("status"), runBtn = $("run");
const highlight = $("highlight"), gutter = $("gutter");

const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const isPy = (path) => /\.py$/i.test(path ?? "");

function refreshHighlight() {
  highlight.innerHTML = isPy(openPath) ? highlightPython(code.value) : escapeHtml(code.value);
  refreshGutter();
  syncScroll();
  saveSoon();
}
// One number per line (the editor never wraps); the caret's line is emphasized.
function refreshGutter() {
  const n = code.value.split("\n").length;
  const current = code.value.slice(0, code.selectionStart).split("\n").length;
  let html = "";
  for (let i = 1; i <= n; ++i) html += i === current ? `<span class="current">${i}</span>\n` : `${i}\n`;
  gutter.innerHTML = html;
  code.parentElement.style.setProperty("--gutter", `calc(${Math.max(2, String(n).length)}ch + 24px)`);
}
function syncScroll() {
  highlight.scrollTop = gutter.scrollTop = code.scrollTop;
  highlight.scrollLeft = code.scrollLeft;
}
code.addEventListener("input", refreshHighlight);
code.addEventListener("scroll", syncScroll);
document.addEventListener("selectionchange", () => { if (document.activeElement === code) refreshGutter(); });
let cell = null;

function newCell() {
  cell = document.createElement("div");
  cell.className = "cell";
  output.appendChild(cell);
}

function append(stream, text) {
  if (!cell) newCell();
  const last = cell.lastElementChild;
  const cls = stream === 2 ? "err" : "out";
  if (last && last.tagName === "PRE" && last.className === cls) last.textContent += text;
  else {
    const pre = document.createElement("pre");
    pre.className = cls;
    pre.textContent = text;
    cell.appendChild(pre);
  }
  output.scrollTop = output.scrollHeight;
}

function figure(svg) {
  if (!cell) newCell();
  const div = document.createElement("div");
  div.className = "figure";
  div.innerHTML = svg; // produced by the C++ renderer: plain SVG, no scripts
  cell.appendChild(div);
  output.scrollTop = output.scrollHeight;
}

// ---- splitter between the editor and the output ------------------------------------
const main = document.querySelector("main"), splitter = $("splitter");
const stacked = window.matchMedia("(max-width: 800px)"); // panes on top of each other
const MIN_SPLIT = 15, MAX_SPLIT = 85;

function setSplit(percent, save = true) {
  const p = Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, percent));
  main.style.setProperty("--split", `${p}%`);
  splitter.setAttribute("aria-valuenow", String(Math.round(p)));
  if (save) try { localStorage.setItem("pyw.split", String(p)); } catch {}
}
function syncOrientation() {
  splitter.setAttribute("aria-orientation", stacked.matches ? "horizontal" : "vertical");
}
try { const saved = parseFloat(localStorage.getItem("pyw.split")); if (saved) setSplit(saved, false); } catch {}
syncOrientation();
stacked.addEventListener("change", syncOrientation);

splitter.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  splitter.setPointerCapture(e.pointerId);
  splitter.classList.add("dragging");
  document.body.classList.add("resizing");
});
splitter.addEventListener("pointermove", (e) => {
  if (!splitter.hasPointerCapture(e.pointerId)) return;
  const r = main.getBoundingClientRect();
  setSplit(stacked.matches ? ((e.clientY - r.top) / r.height) * 100 : ((e.clientX - r.left) / r.width) * 100);
});
const endDrag = (e) => {
  if (splitter.hasPointerCapture(e.pointerId)) splitter.releasePointerCapture(e.pointerId);
  splitter.classList.remove("dragging");
  document.body.classList.remove("resizing");
};
splitter.addEventListener("pointerup", endDrag);
splitter.addEventListener("pointercancel", endDrag);
splitter.addEventListener("dblclick", () => setSplit(50));
splitter.addEventListener("keydown", (e) => {
  const now = parseFloat(splitter.getAttribute("aria-valuenow"));
  const step = e.shiftKey ? 10 : 2;
  const back = stacked.matches ? "ArrowUp" : "ArrowLeft", fwd = stacked.matches ? "ArrowDown" : "ArrowRight";
  if (e.key === back) setSplit(now - step);
  else if (e.key === fwd) setSplit(now + step);
  else if (e.key === "Home") setSplit(MIN_SPLIT);
  else if (e.key === "End") setSplit(MAX_SPLIT);
  else return;
  e.preventDefault();
});

// ---- Projects: every project is a tree of files kept in this browser (IndexedDB) and
// saved as you type. The editor shows one file of the current project at a time.
const tree = $("tree"), projectSel = $("project"), projectName = $("project-name");
let openPath = null;         // the file the editor holds
let selectedDir = "";        // where new and uploaded files go
const collapsed = new Set(); // folders shown closed
let saveTimer = 0;

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
const project = () => ws.projects.find((p) => p.id === ws.current);

function uniqueProjectName(name, except) {
  const taken = new Set(ws?.projects.filter((p) => p !== except).map((p) => p.name) ?? []);
  if (!taken.has(name)) return name;
  for (let i = 2; ; ++i) if (!taken.has(`${name} (${i})`)) return `${name} (${i})`;
}
function newProject(name) {
  return { id: newId(), name: uniqueProjectName(name), files: {}, folders: [], open: null, modified: Date.now() };
}
function exists(p, path) {
  return path in p.files || p.folders.includes(path) || Object.keys(p.files).some((f) => f.startsWith(`${path}/`));
}
function uniquePath(p, path) {
  if (!exists(p, path)) return path;
  const dot = basename(path).lastIndexOf(".");
  const cut = dot > 0 ? path.length - basename(path).length + dot : path.length;
  for (let i = 2; ; ++i) {
    const candidate = `${path.slice(0, cut)} (${i})${path.slice(cut)}`;
    if (!exists(p, candidate)) return candidate;
  }
}
function firstFile(p) {
  if (p.open in p.files) return p.open;
  const files = Object.keys(p.files).sort(byName);
  const rootPy = files.filter((f) => isPy(f) && !f.includes("/"));
  return rootPy.find((f) => f === "main.py") ?? rootPy[0] ?? files.find(isPy) ?? files[0] ?? null;
}

// The scripts and data files of the earlier single-list page become the first project.
function firstWorkspace() {
  const p = newProject("My project");
  try {
    const old = JSON.parse(localStorage.getItem("pyw.scripts"));
    for (const s of old?.scripts ?? []) {
      const path = uniquePath(p, cleanPath(`${s.name}.py`) ?? "untitled.py");
      p.files[path] = s.code;
      if (s.id === old.current) p.open = path;
    }
    for (const [name, text] of Object.entries(old?.files ?? {})) p.files[uniquePath(p, cleanPath(name) ?? "data")] = text;
  } catch {}
  if (!Object.keys(p.files).length) {
    const first = Object.keys(examples)[0];
    p.files["main.py"] = examples[first];
    p.open = "main.py";
  }
  return { projects: [p], current: p.id };
}

let ws = null;
ws = (await loadWorkspace()) ?? firstWorkspace();
if (!project()) ws.current = ws.projects[0].id;

// -- saving: the editor's text goes into its file, then the workspace into IndexedDB
function storeCode() {
  const p = project();
  if (openPath != null && typeof p.files[openPath] === "string" && p.files[openPath] !== code.value) {
    p.files[openPath] = code.value;
    p.modified = Date.now();
  }
}
function save() {
  clearTimeout(saveTimer);
  storeCode();
  saveWorkspace(ws).catch((e) => { status.textContent = `not saved: ${e?.message ?? e}`; });
}
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 400);
}
function touch() {
  project().modified = Date.now();
  saveSoon();
}
addEventListener("pagehide", save);
document.addEventListener("visibilitychange", () => { if (document.hidden) save(); });

// -- the editor
function openFile(path) {
  storeCode(); // the file being left keeps its last keystrokes
  const p = project();
  openPath = p.open = path;
  const content = path == null ? null : p.files[path];
  if (content instanceof Uint8Array) {
    code.value = `(${content.length} bytes of binary data: Download shows it, Python reads it with open("${path}", "rb"))`;
    code.readOnly = true;
  } else {
    code.value = content ?? "";
    code.readOnly = path == null;
  }
  code.placeholder = path == null ? "No file open: create one with + File, or upload or drop files on the left." : "";
  code.setSelectionRange(0, 0);
  code.scrollTop = code.scrollLeft = 0;
  if (path != null) selectedDir = dirname(path);
  $("filepath").textContent = path ?? "";
  $("filepath").title = path ? `${p.name}/${path}` : "";
  $("download").disabled = path == null;
  refreshHighlight();
  renderTree();
}
/** Shows the stored content of the open file again (after something else changed it). */
function reloadEditor() {
  const path = openPath;
  openPath = null;
  openFile(path);
}

// -- the file tree
function treeOf(p) {
  const root = { dirs: new Map(), files: [] };
  const node = (dir) => {
    let n = root;
    if (dir) for (const part of dir.split("/")) {
      if (!n.dirs.has(part)) n.dirs.set(part, { dirs: new Map(), files: [] });
      n = n.dirs.get(part);
    }
    return n;
  };
  for (const d of p.folders) node(d);
  for (const f of Object.keys(p.files)) node(dirname(f)).files.push(f);
  return root;
}
const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

function renderTree() {
  const rows = [];
  const walk = (n, dir, depth) => {
    for (const name of [...n.dirs.keys()].sort(byName)) {
      const path = join(dir, name);
      rows.push(row(path, depth, true));
      if (!collapsed.has(path)) walk(n.dirs.get(name), path, depth + 1);
    }
    for (const f of n.files.sort((a, b) => byName(basename(a), basename(b)))) rows.push(row(f, depth, false));
  };
  walk(treeOf(project()), "", 0);
  tree.replaceChildren(...rows);
}

function kindOf(path) {
  if (isPy(path)) return "py";
  if (/\.(csv|tsv|txt|dat|json|xyz|ts|vtk)$/i.test(path)) return "data";
  return "other";
}

function row(path, depth, folder) {
  const li = document.createElement("li");
  li.className = "row";
  li.role = "treeitem";
  li.dataset.path = path;
  li.style.setProperty("--depth", depth);
  if (folder) {
    li.classList.add("folder");
    li.ariaExpanded = String(!collapsed.has(path));
    li.classList.toggle("selected", path === selectedDir);
  } else {
    li.dataset.kind = kindOf(path);
    li.classList.toggle("open", path === openPath);
  }
  const mark = document.createElement("span");
  mark.className = folder ? "twisty" : "kind";
  if (folder) mark.textContent = collapsed.has(path) ? "▸" : "▾";
  const label = document.createElement("span");
  label.className = "label";
  label.textContent = basename(path);
  label.title = path;
  const actions = document.createElement("span");
  actions.className = "actions";
  const action = (text, title, fn, cls) => {
    const b = document.createElement("button");
    b.textContent = text;
    b.title = title;
    b.setAttribute("aria-label", title);
    if (cls) b.className = cls;
    b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
    actions.append(b);
  };
  action("✎", `Rename ${basename(path)}`, () => startRename(li, path, folder));
  if (!folder) action("⤓", `Download ${basename(path)}`, () => downloadFile(path));
  action("×", `Delete ${basename(path)}`, () => deletePath(path, folder), "danger");
  li.append(mark, label, actions);
  li.addEventListener("click", (e) => {
    e.stopPropagation();
    if (folder) {
      selectedDir = path;
      if (collapsed.has(path)) collapsed.delete(path); else collapsed.add(path);
      renderTree();
    } else if (path !== openPath) openFile(path);
    else { selectedDir = dirname(path); renderTree(); }
  });
  li.addEventListener("dblclick", (e) => { e.stopPropagation(); startRename(li, path, folder); });
  return li;
}
tree.addEventListener("click", () => { selectedDir = ""; renderTree(); }); // empty space: the project root

// Rename edits the name in place; a name with "/" moves the file or folder.
function startRename(li, path, folder) {
  const label = li.querySelector(".label");
  if (!label) return;
  const input = document.createElement("input");
  input.className = "rename";
  input.value = basename(path);
  input.spellcheck = false;
  input.setAttribute("aria-label", `New name for ${basename(path)}`);
  label.replaceWith(input);
  input.focus();
  const dot = input.value.lastIndexOf(".");
  input.setSelectionRange(0, !folder && dot > 0 ? dot : input.value.length);
  let done = false;
  const finish = (keep) => {
    if (done) return;
    done = true;
    if (keep) renamePath(path, input.value, folder);
    renderTree();
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") finish(true);
    else if (e.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("dblclick", (e) => e.stopPropagation());
}

function renamePath(from, newName, folder) {
  const p = project(), name = cleanPath(newName);
  if (!name) return;
  const to = join(dirname(from), name);
  if (to === from) return;
  if (exists(p, to)) { status.textContent = `${to} already exists`; return; }
  if (folder && to.startsWith(`${from}/`)) { status.textContent = "a folder cannot move into itself"; return; }
  storeCode();
  const moved = (path) => (path === from || path.startsWith(`${from}/`) ? to + path.slice(from.length) : path);
  if (folder) {
    p.files = Object.fromEntries(Object.entries(p.files).map(([f, c]) => [moved(f), c]));
    p.folders = p.folders.map(moved);
    for (const d of [...collapsed]) { collapsed.delete(d); collapsed.add(moved(d)); }
    selectedDir = moved(selectedDir);
  } else {
    p.files[to] = p.files[from];
    delete p.files[from];
  }
  // open the folders it moved into
  let dir = dirname(to);
  while (dir) { collapsed.delete(dir); dir = dirname(dir); }
  if (openPath != null) { openPath = moved(openPath); reloadEditor(); } else renderTree();
  touch();
}

function deletePath(path, folder) {
  const p = project();
  const victims = folder ? Object.keys(p.files).filter((f) => f.startsWith(`${path}/`)) : [path];
  const question = folder
    ? `Delete the folder "${path}"${victims.length ? ` and its ${victims.length} file(s)` : ""}? This cannot be undone.`
    : `Delete "${path}"? This cannot be undone.`;
  if (!confirm(question)) return;
  storeCode();
  for (const f of victims) delete p.files[f];
  if (folder) {
    p.folders = p.folders.filter((d) => d !== path && !d.startsWith(`${path}/`));
    if (selectedDir === path || selectedDir.startsWith(`${path}/`)) selectedDir = dirname(path);
  }
  if (victims.includes(openPath)) { openPath = null; openFile(firstFile(p)); } else renderTree();
  touch();
}

function newEntry(folder) {
  const p = project();
  storeCode();
  let dir = selectedDir;
  while (dir) { collapsed.delete(dir); dir = dirname(dir); }
  const path = uniquePath(p, join(selectedDir, folder ? "folder" : "untitled.py"));
  if (folder) { p.folders.push(path); renderTree(); } else { p.files[path] = ""; openFile(path); }
  touch();
  const li = tree.querySelector(`[data-path="${CSS.escape(path)}"]`);
  if (li) startRename(li, path, folder);
}

function saveBlob(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 0);
}
function downloadFile(path) {
  storeCode();
  saveBlob(new Blob([toBytes(project().files[path])]), basename(path));
}

// -- uploads: files keep the folders they were dropped with; a .zip becomes a new project
async function importUploads(items) {
  storeCode();
  const p = project();
  let firstPy = null, count = 0, reload = false;
  for (const { path, file } of items) {
    if (/\.zip$/i.test(path)) { await importZip(file); continue; }
    const target = cleanPath(join(selectedDir, path));
    if (!target) continue;
    p.files[target] = decodeContent(new Uint8Array(await file.arrayBuffer()));
    count++;
    if (target === openPath) reload = true;
    if (!firstPy && isPy(target)) firstPy = target;
  }
  if (!count) return;
  status.textContent = `added ${count} file${count > 1 ? "s" : ""} to ${p.name}`;
  if (firstPy && firstPy !== openPath) openFile(firstPy);
  else if (reload) reloadEditor();
  else renderTree();
  touch();
}

async function importZip(file) {
  try {
    const files = await unzip(await file.arrayBuffer());
    const p = newProject(file.name.replace(/\.zip$/i, ""));
    for (const [path, bytes] of Object.entries(files)) {
      const clean = cleanPath(path);
      if (clean) p.files[clean] = decodeContent(bytes);
    }
    ws.projects.push(p);
    switchProject(p.id);
    status.textContent = `opened ${file.name} as the project "${p.name}"`;
  } catch (e) {
    status.textContent = `${file.name}: ${e.message}`;
  }
}

/** [{ path, file }] of a drop, walking into dropped folders. */
async function droppedFiles(dt) {
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean); // before any await
  if (!entries.length) return [...dt.files].map((file) => ({ path: file.name, file }));
  const out = [];
  const walk = async (entry, dir) => {
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      out.push({ path: join(dir, file.name), file });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const e of batch) await walk(e, join(dir, entry.name));
      }
    }
  };
  for (const e of entries) await walk(e, "");
  return out.filter(({ path }) => basename(path) !== ".DS_Store");
}

const hasFiles = (e) => e.dataTransfer?.types.includes("Files");
for (const zone of [$("explorer"), code.parentElement]) {
  zone.addEventListener("dragover", (e) => { if (hasFiles(e)) { e.preventDefault(); zone.classList.add("dropping"); } });
  zone.addEventListener("dragleave", (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove("dropping"); });
  zone.addEventListener("drop", async (e) => {
    zone.classList.remove("dropping");
    if (!hasFiles(e)) return;
    e.preventDefault();
    await importUploads(await droppedFiles(e.dataTransfer));
  });
}

$("new-file").addEventListener("click", () => newEntry(false));
$("new-folder").addEventListener("click", () => newEntry(true));
$("upload").addEventListener("click", () => $("file").click());
$("file").addEventListener("change", async (e) => {
  await importUploads([...e.target.files].map((file) => ({ path: file.name, file })));
  e.target.value = "";
});
$("zip").addEventListener("change", async (e) => {
  for (const file of e.target.files) await importZip(file);
  e.target.value = "";
});
$("download").addEventListener("click", () => { if (openPath != null) downloadFile(openPath); });
document.addEventListener("keydown", (e) => {
  if (e.key === "s" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (openPath != null) downloadFile(openPath); }
});

// -- projects
function renderProjects() {
  const sorted = [...ws.projects].sort((a, b) => b.modified - a.modified);
  projectSel.replaceChildren(...sorted.map((p) => {
    const o = new Option(p.name, p.id, false, p.id === ws.current);
    o.title = `last edited ${new Date(p.modified).toLocaleString()}`;
    return o;
  }));
}
function switchProject(id) {
  storeCode();
  ws.current = id;
  openPath = null;
  selectedDir = "";
  collapsed.clear();
  renderProjects();
  openFile(firstFile(project()));
  save();
}
projectSel.addEventListener("change", () => switchProject(projectSel.value));

// Rename edits the project name in place of the picker: Enter or leaving keeps it, Escape cancels.
let afterProjectRename = null;
function renameProject(after) {
  afterProjectRename = after;
  projectName.value = project().name;
  projectSel.hidden = true;
  projectName.hidden = false;
  projectName.focus();
  projectName.select();
}
function endProjectRename(keep) {
  if (projectName.hidden) return;
  projectName.hidden = true;
  projectSel.hidden = false;
  const name = projectName.value.trim();
  if (keep && name && name !== project().name) { project().name = uniqueProjectName(name, project()); touch(); }
  renderProjects();
  afterProjectRename?.();
  afterProjectRename = null;
}
projectName.addEventListener("keydown", (e) => {
  if (e.key === "Enter") endProjectRename(true);
  else if (e.key === "Escape") endProjectRename(false);
});
projectName.addEventListener("blur", () => endProjectRename(true));

const menu = $("project-menu");
menu.addEventListener("click", (e) => {
  const act = e.target.closest("button")?.dataset.act;
  if (!act) return;
  menu.open = false;
  if (act === "new-project") {
    const p = newProject("New project");
    p.files["main.py"] = "";
    p.open = "main.py";
    ws.projects.push(p);
    switchProject(p.id);
    renameProject(() => code.focus());
  } else if (act === "rename-project") renameProject();
  else if (act === "download-project") { storeCode(); saveBlob(zip(project().files), `${project().name}.zip`); }
  else if (act === "open-zip") $("zip").click();
  else if (act === "delete-project") {
    const p = project();
    if (!confirm(`Delete the project "${p.name}" and its ${Object.keys(p.files).length} file(s)? This cannot be undone.`)) return;
    ws.projects = ws.projects.filter((x) => x !== p);
    if (!ws.projects.length) {
      const fresh = newProject("My project");
      fresh.files["main.py"] = "";
      ws.projects.push(fresh);
    }
    openPath = null; // its file is gone: nothing to store
    switchProject(ws.projects.reduce((a, b) => (b.modified > a.modified ? b : a)).id);
  }
});
document.addEventListener("click", (e) => { if (menu.open && !menu.contains(e.target)) menu.open = false; });

// -- the explorer can be hidden (it starts hidden on narrow screens)
function showExplorer(show, remember = true) {
  $("code-pane").classList.toggle("no-explorer", !show);
  $("toggle-explorer").ariaPressed = String(show);
  if (remember) try { localStorage.setItem("pyw.explorer", show ? "1" : "0"); } catch {}
}
{
  let saved = null;
  try { saved = localStorage.getItem("pyw.explorer"); } catch {}
  showExplorer(saved ? saved === "1" : !stacked.matches, false);
}
$("toggle-explorer").addEventListener("click", () => showExplorer($("code-pane").classList.contains("no-explorer")));

// Picking an example adds it to the project as a new file, so it never overwrites yours.
for (const name of Object.keys(examples)) $("examples").appendChild(new Option(name, name));
$("examples").prepend(new Option("Examples…", "", true, true));
$("examples").options[0].disabled = true;
$("examples").addEventListener("change", (e) => {
  const name = e.target.value;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "example";
  const p = project();
  storeCode();
  const path = uniquePath(p, join(selectedDir, `${slug}.py`));
  p.files[path] = examples[name];
  openFile(path);
  touch();
  e.target.selectedIndex = 0;
});

renderProjects();
openFile(firstFile(project()));
save();

code.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (!running) run(); }
  if (e.key === "Tab" && !code.readOnly) {
    e.preventDefault();
    const { selectionStart: s, selectionEnd: t } = code;
    code.setRangeText("    ", s, t, "end");
    refreshHighlight();
  }
});

// ---- Python, in a worker. Stop first asks the running code to stop (KeyboardInterrupt, which
// keeps the variables); that needs a SharedArrayBuffer, so a cross-origin isolated page
// (web/serve.py). Without one, or when the code does not stop within STOP_GRACE (a long call
// into C++), the worker is terminated and a fresh interpreter started.
const STOP_GRACE = 2000;
const signals = globalThis.crossOriginIsolated ? new SharedArrayBuffer(4) : null;
const signalFlag = signals && new Int32Array(signals);
let worker = null, running = null; // running: { projectId, path, stopTimer }

function startWorker(note = "") {
  runBtn.disabled = true;
  $("reset").disabled = true;
  worker = new Worker("worker.js", { type: "module" });
  worker.onmessage = ({ data: m }) => {
    if (m.type === "out") append(m.stream, m.text);
    else if (m.type === "figure") figure(m.svg);
    else if (m.type === "done") finishRun(m);
    else if (m.type === "reset") status.textContent = "reset";
    else if (m.type === "ready") {
      status.textContent = `Python ${m.version} ready (${m.ms} ms)${note}`;
      runBtn.disabled = false;
      $("reset").disabled = false;
    }
  };
  worker.onerror = (e) => { status.textContent = `Python failed to start: ${e.message ?? e}`; };
  worker.postMessage({ type: "init", signals });
}

function setRunning(on) {
  runBtn.textContent = on ? "Stop ■" : "Run ▶";
  runBtn.title = on ? "Stop the run" : "Run the open .py file (Ctrl/Cmd + Enter)";
  runBtn.classList.toggle("stop", on);
  $("reset").disabled = on;
}

function run() {
  storeCode();
  if (!isPy(openPath)) { status.textContent = "open a .py file to run it"; return; }
  const p = project();
  newCell();
  running = { projectId: p.id, path: openPath, stopTimer: 0 };
  setRunning(true);
  status.textContent = `running ${openPath}…`;
  if (signalFlag) Atomics.store(signalFlag, 0, 0);
  worker.postMessage({ type: "run", projectId: p.id, files: p.files, folders: p.folders, code: code.value });
}

function finishRun(m) {
  const { path, projectId, stopTimer } = running;
  clearTimeout(stopTimer);
  running = null;
  setRunning(false);
  status.textContent = `${path}: ${m.rc === 0 ? "done" : "error"} in ${m.ms} ms`;
  applyChanges(projectId, m.changes);
}

function stop() {
  if (!running || running.stopTimer) return;
  status.textContent = `stopping ${running.path}…`;
  if (!signalFlag) return restartPython();
  Atomics.store(signalFlag, 0, 2); // SIGINT
  running.stopTimer = setTimeout(restartPython, STOP_GRACE);
}

function restartPython() {
  worker.terminate();
  append(2, "\n[stopped: Python was restarted, so variables and imported modules are gone]\n");
  running = null;
  setRunning(false);
  status.textContent = "restarting Python…";
  startWorker(", after a stop");
}

/** Files the run wrote, deleted or created folders for, into the project that ran. */
function applyChanges(projectId, { files, deleted, folders }) {
  const p = ws.projects.find((x) => x.id === projectId);
  const changed = [...Object.keys(files), ...deleted];
  if (!p || (!changed.length && !folders.length)) return;
  for (const d of folders) if (!exists(p, d)) p.folders.push(d); // before the files that fill them
  Object.assign(p.files, files);
  for (const path of deleted) delete p.files[path];
  p.modified = Date.now();
  saveSoon();
  if (p !== project()) return;
  if (openPath != null && !(openPath in p.files)) { openPath = null; openFile(firstFile(p)); }
  else if (changed.includes(openPath)) reloadEditor();
  else renderTree();
}

runBtn.addEventListener("click", () => (running ? stop() : run()));
$("reset").addEventListener("click", () => { worker.postMessage({ type: "reset" }); output.textContent = ""; cell = null; });
startWorker();
