/* Keep a reader's selection while a region's content is re-rendered.

   Fitted paragraphs are rebuilt as one span per line, so the nodes a
   selection points at are replaced whenever the breaks change. Selection
   boundaries inside the container are saved as offsets into its visible
   text, which is the same before and after: soft hyphens do not count and
   neither does the hyphen drawn at a line end. */

const SOFT_HYPHENS = /­/g;
const HYPHEN_SELECTOR = "[data-fit-hyphen]";

export interface SelectionOffsets {
  /** Offsets into the container's visible text; null when that boundary lies outside it. */
  start: number | null;
  end: number | null;
}

function* visibleTextNodes(container: Node): Generator<Text> {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node as Text).parentElement?.closest(HYPHEN_SELECTOR)) yield node as Text;
  }
}

const visibleLength = (text: string): number => text.replace(SOFT_HYPHENS, "").length;

function offsetOf(container: Node, node: Node, offset: number): number | null {
  if (!container.contains(node)) return null;
  const probe = document.createRange();
  let count = 0;
  for (const text of visibleTextNodes(container)) {
    probe.selectNodeContents(text);
    const position = probe.comparePoint(node, offset);
    if (position > 0) {
      count += visibleLength(text.data);
      continue;
    }
    if (position === 0 && node === text) count += visibleLength(text.data.slice(0, offset));
    return count;
  }
  return count;
}

function pointAt(container: Node, target: number): [Node, number] {
  let count = 0;
  let last: Text | null = null;
  for (const text of visibleTextNodes(container)) {
    const length = visibleLength(text.data);
    if (count + length >= target) {
      let raw = 0;
      for (let visible = 0; raw < text.data.length && visible < target - count; raw++) {
        if (text.data[raw] !== "­") visible++;
      }
      return [text, raw];
    }
    count += length;
    last = text;
  }
  return last ? [last, last.data.length] : [container, 0];
}

export function selectionOffsets(container: Node): SelectionOffsets | null {
  const selection = window.getSelection();
  if (!selection || !selection.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!range.intersectsNode(container)) return null;
  return { start: offsetOf(container, range.startContainer, range.startOffset), end: offsetOf(container, range.endContainer, range.endOffset) };
}

export function restoreSelection(container: Node, offsets: SelectionOffsets | null): void {
  if (!offsets || (offsets.start === null && offsets.end === null)) return;
  const selection = window.getSelection();
  if (!selection || !selection.rangeCount) return;
  const current = selection.getRangeAt(0);
  const range = document.createRange();
  const [startNode, startOffset] = offsets.start === null ? [current.startContainer, current.startOffset] : pointAt(container, offsets.start);
  const [endNode, endOffset] = offsets.end === null ? [current.endContainer, current.endOffset] : pointAt(container, offsets.end);
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  selection.removeAllRanges();
  selection.addRange(range);
}

/** Run a DOM replacement inside the container and put the selection back. */
export function preservingSelection(container: Node, render: () => void): void {
  const offsets = selectionOffsets(container);
  render();
  restoreSelection(container, offsets);
}

/* Passages the browser wraps keep the compiler's soft hyphens in the DOM so it
   can break words there. Copied text should not carry those invisible marks. */
export function stripSoftHyphensOnCopy(target: Document): void {
  target.addEventListener("copy", event => {
    const selection = target.getSelection();
    if (!selection || selection.isCollapsed || !event.clipboardData) return;
    const text = selection.toString();
    if (!text.includes("­")) return;
    event.clipboardData.setData("text/plain", text.replaceAll("­", ""));
    event.preventDefault();
  });
}
