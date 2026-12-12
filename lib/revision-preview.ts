// Render at most a small passage per side. Locate the first change in linear
// time and constant extra space, keeping UTF-16 surrogate pairs intact.
export function compareRevisionText(previous: string, current: string) {
  const changed = previous !== current;
  let offset = 0,
    line = 1;
  if (changed) {
    while (offset < previous.length && previous[offset] === current[offset]) {
      if (previous[offset] === "\n") line++;
      offset++;
    }
  }
  function snippet(text: string) {
    if (text.length <= 1200) return text;
    let start = Math.max(0, offset - 240);
    let end = Math.min(text.length, start + 1200);
    const trail = (i: number) =>
      text.charCodeAt(i) >= 0xdc00 && text.charCodeAt(i) <= 0xdfff;
    if (start > 0 && trail(start)) start--;
    if (trail(end)) end++;
    return (
      (start > 0 ? "…" : "") +
      text.slice(start, end) +
      (end < text.length ? "…" : "")
    );
  }
  return {
    changed,
    line,
    previous: snippet(previous),
    current: snippet(current),
    truncated: previous.length > 1200 || current.length > 1200,
  };
}
