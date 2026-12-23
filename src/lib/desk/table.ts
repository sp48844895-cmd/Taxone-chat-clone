/**
 * Column-aligned blocks for WhatsApp.
 *
 * WhatsApp renders no tables, but it does render a monospace block, which is the only way
 * to line figures up so a list can be scanned down a column instead of read line by line.
 * Anything wider than about 34 characters wraps on a phone and looks worse than plain
 * lines, so callers keep columns short and the builder refuses to pad past that.
 */

const MAX_WIDTH = 34;

export type Align = "left" | "right";

/**
 * Renders rows as a monospace block. `align` is per column and defaults to left; money
 * columns read better right-aligned. Empty cells are allowed and simply pad.
 */
export function alignedBlock(rows: string[][], align: Align[] = []): string {
  if (!rows.length) return "";
  const columns = Math.max(...rows.map((r) => r.length));
  const widths: number[] = [];
  for (let c = 0; c < columns; c += 1) {
    widths.push(Math.max(...rows.map((r) => (r[c] ?? "").length)));
  }
  const body = rows
    .map((row) => {
      const cells: string[] = [];
      for (let c = 0; c < columns; c += 1) {
        const cell = row[c] ?? "";
        const last = c === columns - 1;
        cells.push(align[c] === "right" ? cell.padStart(widths[c]!) : last ? cell : cell.padEnd(widths[c]!));
      }
      return cells.join("  ").trimEnd();
    })
    .join("\n");
  const widest = Math.max(...body.split("\n").map((l) => l.length));
  // Too wide to stay aligned on a phone: plain lines beat a wrapped block.
  if (widest > MAX_WIDTH) {
    return rows.map((row) => row.filter(Boolean).join("  ")).join("\n");
  }
  return "```\n" + body + "\n```";
}

/** Shortens a label so a column stays inside the phone-friendly width. */
export function clip(text: string, max: number): string {
  const value = text.trim();
  return value.length <= max ? value : value.slice(0, Math.max(1, max - 1)) + "…";
}
