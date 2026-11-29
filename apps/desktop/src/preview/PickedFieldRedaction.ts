const REDACTED = "••••••••";

/**
 * A password field or a field dotted by CSS: what the page shows as dots stays dots. Dots inherit,
 * so only fields count, and a dotted form's labels stay readable.
 */
function holdsSecret(element: Element) {
  if (element.getAttribute("type")?.toLowerCase() === "password") return true;
  const isField =
    element.tagName === "INPUT" ||
    element.tagName === "TEXTAREA" ||
    ("isContentEditable" in element && element.isContentEditable === true);
  if (!isField) return false;
  const dots = element.ownerDocument.defaultView
    ?.getComputedStyle(element)
    .getPropertyValue("-webkit-text-security");
  return dots !== undefined && dots !== "" && dots !== "none";
}

/**
 * `outerHTML` of `element` with every secret field's value and text replaced by a fixed mask, or
 * null when its subtree holds none. Pages often mirror what is typed into the `value` attribute.
 */
export function redactedOuterHtml(element: Element) {
  const originals = [element, ...element.querySelectorAll("*")];
  const secrets = originals.flatMap((original, index) => (holdsSecret(original) ? [index] : []));
  if (secrets.length === 0) return null;
  // An inert document upgrades no custom element, so copying runs no page code.
  const copy = element.ownerDocument.implementation
    .createHTMLDocument("")
    .importNode(element, true);
  const copies = [copy, ...copy.querySelectorAll("*")];
  for (const index of secrets) {
    const field = copies[index];
    if (!field) continue;
    if (field.hasAttribute("value")) field.setAttribute("value", REDACTED);
    if (field.tagName !== "INPUT" && field.textContent) field.textContent = REDACTED;
  }
  return copy.outerHTML;
}
