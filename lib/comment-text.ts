// Existing comments are plain text stored with sanitize-html's entity escaping.
// Decode one layer only. Always render the result as a React text node.
export function commentText(stored: string) {
  return stored.replace(/&(amp|gt|lt);/g, (entity) =>
    entity === "&amp;" ? "&" : entity === "&lt;" ? "<" : ">",
  );
}
