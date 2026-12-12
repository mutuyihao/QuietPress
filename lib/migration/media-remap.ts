import { Parser } from "htmlparser2";
import { parse, postprocess, preprocess } from "micromark";

type Span = { start: number; end: number };
type Edit = Span & { value: string };

function imageAttributes(
  html: string,
  offset: number,
  urls: ReadonlyMap<string, string>,
  edits: Edit[],
) {
  let image = false;
  const parser = new Parser({
    onopentagname(name) {
      image = name === "img";
    },
    onattribute(name, value, quote) {
      if (!image || name !== "src") return;
      // htmlparser2 uses the first attribute when names repeat.
      image = false;
      const url = urls.get(value);
      if (!url || url === value) return;
      const attribute = html.slice(parser.startIndex, parser.endIndex);
      const prefix = /^src\s*=\s*/i.exec(attribute)?.[0];
      if (!prefix) return;
      const escaped = url
        .replaceAll("&", "&amp;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
      const delimiter = quote || '"';
      edits.push({
        start: offset + parser.startIndex + prefix.length,
        end: offset + parser.endIndex,
        value: delimiter + escaped + delimiter,
      });
    },
  });
  parser.end(html);
}

type Resource = Span & {
  type: "image" | "link" | "definition";
  label?: Span;
  reference?: Span;
  destination?: Span;
  title?: Span;
};

// Use syntax offsets, never a text search. Rendering the entire tree back to
// Markdown would also change unrelated whitespace, punctuation and code.
export function rewriteImageDestinations(
  source: string,
  urls: ReadonlyMap<string, string>,
) {
  const slice = (range: Span) => source.slice(range.start, range.end);
  const edits: Edit[] = [];
  const stack: Resource[] = [];
  const definitions = new Map<string, Resource>();
  const images = new Map<string, Resource[]>();
  const links = new Set<string>();
  function replacement(destination: Span) {
    // Marked removes Markdown escapes before giving the image URL to the renderer.
    const key = slice(destination).replace(/\\([!-/:-@[-`{-~])/g, "$1");
    const value = urls.get(key);
    return value && value !== key ? value : null;
  }

  const events = postprocess(
    parse()
      .document()
      .write(preprocess()(source, undefined, true)),
  );
  for (const [phase, token] of events) {
    const { type } = token;
    const start = token.start.offset,
      end = token.end.offset;
    if (type === "image" || type === "link" || type === "definition") {
      if (phase === "enter") {
        stack.push({ type, start, end });
        continue;
      }
      const node = stack.pop()!;
      if (type !== "definition" && node.destination) {
        if (type === "image") {
          const value = replacement(node.destination);
          if (value) edits.push({ ...node.destination, value });
        }
        continue;
      }
      if (!node.label) continue;
      const label = (
        node.reference
          ? slice(node.reference)
          : slice(node.label).slice(type === "image" ? 2 : 1, -1)
      )
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
      if (type === "definition") {
        if (!definitions.has(label)) definitions.set(label, node);
      } else if (type === "image") {
        const refs = images.get(label) ?? [];
        refs.push(node);
        images.set(label, refs);
      } else {
        links.add(label);
      }
      continue;
    }
    if (phase === "exit") continue;
    if (type === "htmlText" || type === "htmlFlow") {
      imageAttributes(source.slice(start, end), start, urls, edits);
      continue;
    }
    const current = stack.at(-1);
    if (!current) continue;
    if (type === "label" || type === "definitionLabel")
      current.label = { start, end };
    if (type === "referenceString") current.reference = { start, end };
    if (
      type === "resourceDestinationString" ||
      type === "definitionDestinationString"
    )
      current.destination = { start, end };
    if (type === "definitionTitle") current.title = { start, end };
  }
  for (const [label, refs] of images) {
    const definition = definitions.get(label);
    if (!definition?.destination) continue;
    const value = replacement(definition.destination);
    if (!value) continue;
    if (!links.has(label)) {
      edits.push({ ...definition.destination, value });
      continue;
    }
    // A definition can be shared by an image and an ordinary link. Keep
    // the link and its definition intact, changing just the image suffix.
    const title = definition.title ? " " + slice(definition.title) : "";
    for (const ref of refs) {
      edits.push({
        start: ref.label!.end,
        end: ref.end,
        value: "(<" + value + ">" + title + ")",
      });
    }
  }
  let cursor = 0;
  const chunks: string[] = [];
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    chunks.push(source.slice(cursor, edit.start), edit.value);
    cursor = edit.end;
  }
  return chunks.join("") + source.slice(cursor);
}
