// pyw page: loads the wasm interpreter (pyw.mjs) and runs cells.
import createPyw from "./pyw.mjs";
import { examples } from "./examples.js";
import { highlightPython } from "./highlight.js";

const $ = (id) => document.getElementById(id);
const code = $("code"), output = $("output"), status = $("status"), runBtn = $("run");
const highlight = $("highlight"), gutter = $("gutter");

function refreshHighlight() {
  highlight.innerHTML = highlightPython(code.value);
  refreshGutter();
  syncScroll();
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

for (const name of Object.keys(examples)) {
  const opt = document.createElement("option");
  opt.textContent = name;
  $("examples").appendChild(opt);
}
$("examples").addEventListener("change", (e) => { code.value = examples[e.target.value]; refreshHighlight(); });
code.value = examples[Object.keys(examples)[0]];
refreshHighlight();

code.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runBtn.click(); }
  if (e.key === "Tab") {
    e.preventDefault();
    const { selectionStart: s, selectionEnd: t } = code;
    code.setRangeText("    ", s, t, "end");
    refreshHighlight();
  }
});

const t0 = performance.now();
const Module = await createPyw({
  onOutput: append,
  onFigure: figure,
  print: (t) => append(1, t + "\n"),
  printErr: (t) => console.warn(t),
});
Module.onOutput = append;
Module.onFigure = figure;
const py = new Module.Interpreter();
status.textContent = `Python ${py.version().split(" ")[0]} ready (${Math.round(performance.now() - t0)} ms)`;
runBtn.disabled = false;

runBtn.addEventListener("click", () => {
  newCell();
  runBtn.disabled = true;
  status.textContent = "running…";
  // let the browser paint before the (synchronous) run
  setTimeout(() => {
    const t = performance.now();
    const rc = py.run(code.value);
    status.textContent = `${rc === 0 ? "done" : "error"} in ${Math.round(performance.now() - t)} ms`;
    runBtn.disabled = false;
  }, 0);
});
$("reset").addEventListener("click", () => { py.reset(); output.textContent = ""; status.textContent = "reset"; });
