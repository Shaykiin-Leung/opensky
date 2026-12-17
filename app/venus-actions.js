// Venus (MiniCPM-o 4.5) has no GUI action training and no tool channel:
// it only speaks. This parser turns one finished utterance into at most
// one validated desktop step, conservatively:
//   1. Explicit tags the model was asked to emit, e.g. [[scroll:down]],
//      [[open:calculator]], [[click:512,340]], [[press:ctrl+s]].
//   2. A small set of unambiguous spoken commitments ("我来向下滚动",
//      "opening the calculator") for scroll/open only. Coordinates are
//      never guessed from prose; clicks require an explicit tag.
// Anything else returns null and the utterance stays a caption.
// main.js still runs every step through commands.validate() and the
// review guard, so a parse here can never bypass approval.
const appAliases = {
  计算器: "calculator",
  记事本: "notepad",
  浏览器: "browser",
  文件管理器: "files",
  资源管理器: "files",
  设置: "settings",
  终端: "terminal",
  日历: "calendar",
  邮件: "mail",
  calculator: "calculator",
  notepad: "notepad",
  browser: "browser",
  files: "files",
  settings: "settings",
  terminal: "terminal",
  calendar: "calendar",
  mail: "mail",
};

function tagSteps(text) {
  const steps = [];
  const re = /\[\[(scroll|open|click|press|type):([^\]]{1,200})\]\]/gi;
  let m;
  while ((m = re.exec(text)) && steps.length < 4) {
    const kind = m[1].toLowerCase();
    const arg = m[2].trim();
    if (kind === "scroll") {
      if (/^(down|向下|往下)$/i.test(arg)) steps.push({ action: "scroll", dy: 600 });
      else if (/^(up|向上|往上)$/i.test(arg)) steps.push({ action: "scroll", dy: -600 });
    } else if (kind === "open") {
      const name = appAliases[arg.toLowerCase()] || appAliases[arg];
      if (name) steps.push({ action: "open", text: name });
    } else if (kind === "click") {
      const c = arg.match(/^(\d{1,4})\s*,\s*(\d{1,4})$/);
      if (c) {
        const x = Number(c[1]);
        const y = Number(c[2]);
        if (x >= 0 && x <= 1000 && y >= 0 && y <= 1000)
          steps.push({ action: "click", x, y });
      }
    } else if (kind === "press") {
      if (/^[a-z0-9+]{1,40}$/i.test(arg)) steps.push({ action: "press", text: arg });
    } else if (kind === "type") {
      if (arg) steps.push({ action: "type", text: arg.slice(0, 500) });
    }
  }
  return steps;
}

function spokenStep(text) {
  const t = text.replace(/\s+/g, " ");
  if (/(向下|往下|向下滑|往下滑).{0,4}(滚动|滚|翻)|scroll(ing)? down/i.test(t))
    return { action: "scroll", dy: 600 };
  if (/(向上|往上|向上滑|往上滑).{0,4}(滚动|滚|翻)|scroll(ing)? up/i.test(t))
    return { action: "scroll", dy: -600 };
  const open =
    t.match(/(?:打开|开启|启动)\s*([一-鿿]{2,6})/) ||
    t.match(/open(?:ing)? (?:the )?([a-z ]{3,20}?)(?: app| now|\.|$)/i);
  if (open) {
    const raw = open[1].trim();
    const name = appAliases[raw] || appAliases[raw.toLowerCase()];
    if (name) return { action: "open", text: name };
  }
  return null;
}

function parseVenusActions(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  const tagged = tagSteps(text);
  if (tagged.length) return tagged;
  const spoken = spokenStep(text);
  return spoken ? [spoken] : null;
}

module.exports = { parseVenusActions, appAliases };
