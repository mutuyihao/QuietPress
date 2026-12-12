import { expect, it } from "vitest";
import sanitizeHtml from "sanitize-html";
import { commentText } from "@/lib/comment-text";
it("renders new and existing sanitized comment entities as text exactly once", () => {
  const stored = sanitizeHtml("A & B < 3\n<b>text</b><script>hidden</script>", {
    allowedTags: [],
    allowedAttributes: {},
  });
  expect(commentText(stored)).toBe("A & B < 3\ntext");
  expect(commentText("&amp;lt;img&amp;gt; &amp; &gt;")).toBe("&lt;img&gt; & >");
});
