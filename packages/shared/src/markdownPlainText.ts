import type { Nodes } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const processor = unified().use(remarkParse).use(remarkGfm);

const inline = (nodes: ReadonlyArray<Nodes>) => nodes.map(plainText).join("");
const blocks = (nodes: ReadonlyArray<Nodes>) =>
  nodes
    .map(plainText)
    .filter((text) => text.length > 0)
    .join("\n");

function plainText(node: Nodes): string {
  switch (node.type) {
    case "text":
    case "inlineCode":
    case "code":
    // Text such as `<Button>` parses as HTML.
    case "html":
      return node.value;
    case "break":
      return "\n";
    case "paragraph":
    case "heading":
    case "emphasis":
    case "strong":
    case "delete":
    case "link":
    case "linkReference":
    case "tableCell":
      return inline(node.children).trimEnd();
    case "list":
      return node.children
        .map((item, index) => {
          const marker = node.ordered ? `${(node.start ?? 1) + index}.` : "•";
          return `${marker} ${blocks(item.children)}`;
        })
        .join("\n");
    case "tableRow":
      return node.children.map(plainText).join(" · ");
    case "root":
    case "blockquote":
    case "listItem":
    case "table":
      return blocks(node.children);
    default:
      return "";
  }
}

/** Markdown as text for a surface that draws none, such as a phone notification. Images are left out. */
export function markdownPlainText(markdown: string): string {
  return plainText(processor.parse(markdown)).trim();
}
