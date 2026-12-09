// pyw worker: runs the interpreter off the page's main thread, so the page stays responsive,
// output streams while Python works, and a run can be stopped (interrupted, or the worker
// terminated by the page).
//
// Messages in:  { type: "init", signals }            signals: a SharedArrayBuffer or null
//               { type: "run", projectId, files, folders, code }
//               { type: "reset" }
// Messages out: { type: "ready", version, ms, interruptible }
//               { type: "out", stream, text }  { type: "figure", svg }
//               { type: "done", rc, ms, changes: { files, deleted, folders } }
//               { type: "reset" }
import createPyw from "./pyw.mjs";
import { decodeContent, dirname, join } from "./workspace.js";

let Module, py, signals = null;
let resolveReady;
const ready = new Promise((r) => (resolveReady = r));

const out = (stream, text) => postMessage({ type: "out", stream, text });
const figure = (svg) => postMessage({ type: "figure", svg });

async function init(buffer) {
  const t0 = performance.now();
  Module = await createPyw({ onOutput: out, onFigure: figure, print: (t) => out(1, `${t}\n`), printErr: (t) => console.warn(t) });
  Module.onOutput = out;
  Module.onFigure = figure;
  py = new Module.Interpreter();
  if (buffer) {
    // CPython checks this buffer while it runs (Python/emscripten_signal.c): 2 is SIGINT,
    // raised as KeyboardInterrupt by the handler the embedded interpreter leaves unset.
    signals = new Int32Array(buffer);
    Module.Py_EmscriptenSignalBuffer = signals;
    Module.HEAP8[Module._Py_EMSCRIPTEN_SIGNAL_HANDLING] = 1;
    py.run('__import__("signal").signal(2, __import__("signal").default_int_handler)\npass');
  }
  postMessage({ type: "ready", version: py.version().split(" ")[0], ms: Math.round(performance.now() - t0), interruptible: !!signals });
  resolveReady();
}

// ---- The project on disk: before each run its files are written to /home/pyw, which is the
// working directory and on sys.path (so `import mylib`, `from pkg.mod import f` and
// open("data/x.csv") work); after the run, the files the code wrote or deleted are reported.
const ROOT = "/home/pyw";
const written = new Map(); // path -> { content, mtime } as last written or read back
let writtenFor = null;     // the project those files belong to
let firstSync = true;
const isPy = (path) => /\.py$/i.test(path);

function exists(files, folders, path) {
  return path in files || folders.includes(path) || Object.keys(files).some((f) => f.startsWith(`${path}/`));
}

function clearDir(dir) {
  const FS = Module.FS;
  for (const name of FS.readdir(dir)) {
    if (name === "." || name === "..") continue;
    const full = `${dir}/${name}`;
    if (FS.isDir(FS.stat(full).mode)) { clearDir(full); FS.rmdir(full); } else FS.unlink(full);
  }
}

function sameContent(a, b) {
  if (typeof a === "string" || typeof b === "string") return a === b;
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function syncToDisk(projectId, files, folders) {
  const FS = Module.FS;
  FS.mkdirTree(ROOT);
  let pyChanged = firstSync;
  if (writtenFor !== projectId) { clearDir(ROOT); written.clear(); writtenFor = projectId; pyChanged = true; }
  for (const path of [...written.keys()]) {
    if (path in files) continue;
    try { FS.unlink(`${ROOT}/${path}`); } catch {}
    written.delete(path);
    pyChanged ||= isPy(path);
  }
  // folders renamed or deleted in the explorer
  const prune = (dir) => {
    for (const name of FS.readdir(dir ? `${ROOT}/${dir}` : ROOT)) {
      const path = join(dir, name), full = `${ROOT}/${path}`;
      if (name === "." || name === ".." || name === "__pycache__" || !FS.isDir(FS.stat(full).mode)) continue;
      if (exists(files, folders, path)) prune(path);
      else { clearDir(full); FS.rmdir(full); }
    }
  };
  prune("");
  for (const [path, content] of Object.entries(files)) {
    const w = written.get(path);
    if (w && sameContent(w.content, content)) continue;
    if (dirname(path)) FS.mkdirTree(`${ROOT}/${dirname(path)}`);
    FS.writeFile(`${ROOT}/${path}`, content);
    written.set(path, { content, mtime: +FS.stat(`${ROOT}/${path}`).mtime });
    pyChanged ||= isPy(path);
  }
  for (const d of folders) FS.mkdirTree(`${ROOT}/${d}`);
  if (!pyChanged) return;
  // Forget the project's modules so the next import reads the new source (no .pyc: an edit can
  // keep the size and the second of a stale one). The trailing `pass` keeps the runner quiet.
  py.run(`${firstSync ? `__import__("os").chdir("${ROOT}")\n` : ""}__import__("sys").dont_write_bytecode = True
[__import__("sys").modules.pop(k) for k, m in list(__import__("sys").modules.items()) if (getattr(m, "__file__", None) or "").startswith("${ROOT}/")]
__import__("importlib").invalidate_caches()
pass`);
  firstSync = false;
}

/** What the run changed on disk, relative to the files and folders it was given. */
function syncFromDisk(files, folders) {
  const FS = Module.FS, changes = { files: {}, deleted: [], folders: [] };
  const walk = (dir) => {
    for (const name of FS.readdir(dir ? `${ROOT}/${dir}` : ROOT)) {
      if (name === "." || name === ".." || name === "__pycache__") continue;
      const path = join(dir, name), full = `${ROOT}/${path}`, st = FS.stat(full);
      if (FS.isDir(st.mode)) {
        if (!exists(files, folders, path)) changes.folders.push(path);
        walk(path);
        continue;
      }
      const mtime = +st.mtime;
      if (written.get(path)?.mtime === mtime) continue;
      const content = decodeContent(FS.readFile(full));
      written.set(path, { content, mtime });
      changes.files[path] = content;
    }
  };
  walk("");
  for (const path of [...written.keys()]) {
    if (FS.analyzePath(`${ROOT}/${path}`).exists) continue;
    written.delete(path);
    changes.deleted.push(path);
  }
  return changes;
}

onmessage = async ({ data: m }) => {
  if (m.type === "init") return init(m.signals);
  await ready;
  if (m.type === "run") {
    const t0 = performance.now();
    syncToDisk(m.projectId, m.files, m.folders);
    const rc = py.run(m.code);
    const changes = syncFromDisk(m.files, m.folders);
    postMessage({ type: "done", rc, ms: Math.round(performance.now() - t0), changes });
  } else if (m.type === "reset") {
    py.reset();
    postMessage({ type: "reset" });
  }
};
