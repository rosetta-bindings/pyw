// Minimal Python syntax highlighter: tokenizes source into <span class="tok-*"> runs.

const KEYWORDS = new Set([
  "False", "None", "True", "and", "as", "assert", "async", "await", "break", "class",
  "continue", "def", "del", "elif", "else", "except", "finally", "for", "from", "global",
  "if", "import", "in", "is", "lambda", "match", "case", "nonlocal", "not", "or", "pass",
  "raise", "return", "try", "while", "with", "yield",
]);

const BUILTINS = new Set([
  "abs", "all", "any", "bool", "dict", "dir", "enumerate", "filter", "float", "format",
  "getattr", "hasattr", "int", "isinstance", "iter", "len", "list", "map", "max", "min",
  "next", "object", "open", "print", "range", "repr", "reversed", "round", "set", "setattr",
  "sorted", "str", "sum", "super", "tuple", "type", "zip", "Exception", "ValueError",
  "TypeError", "KeyError", "IndexError", "RuntimeError", "ZeroDivisionError",
]);

// One alternation, tried left to right at each position; the group that matched names the token.
const TOKEN = new RegExp(
  [
    String.raw`(?<comment>#[^\n]*)`,
    String.raw`(?<string>(?:[rRbBuUfF]{1,2})?(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?))`,
    String.raw`(?<decorator>@[A-Za-z_][\w.]*)`,
    String.raw`(?<number>\b(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?j?)\b)`,
    String.raw`(?<name>[A-Za-z_]\w*)`,
    String.raw`(?<op>[-+*/%=<>!&|^~@:]+|[()[\]{},.;])`,
  ].join("|"),
  "g",
);

const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function highlightPython(src) {
  let out = "";
  let last = 0;
  let prevName = "";
  for (const m of src.matchAll(TOKEN)) {
    out += escapeHtml(src.slice(last, m.index));
    last = m.index + m[0].length;
    const g = m.groups;
    let cls;
    if (g.comment) cls = "comment";
    else if (g.string) cls = "string";
    else if (g.decorator) cls = "decorator";
    else if (g.number) cls = "number";
    else if (g.name) {
      const w = g.name;
      if (prevName === "def" || prevName === "class") cls = "defname";
      else if (KEYWORDS.has(w)) cls = "keyword";
      else if (BUILTINS.has(w)) cls = "builtin";
      else if (w === "self" || w === "cls") cls = "self";
      else if (src[last] === "(") cls = "call";
      prevName = w;
    } else cls = "op";
    if (!g.name) prevName = "";
    out += cls ? `<span class="tok-${cls}">${escapeHtml(m[0])}</span>` : escapeHtml(m[0]);
  }
  out += escapeHtml(src.slice(last));
  // a trailing newline needs content after it, or the <pre> is one line shorter than the textarea
  return out + "\n ";
}
