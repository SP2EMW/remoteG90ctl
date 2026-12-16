// SPDX-License-Identifier: GPL-3.0-or-later
// Line differences of two texts, for the operator to see what an uploaded
// config.toml changes (D72). Longest common subsequence; our own code.
const MAX_CELLS = 4000000; // lines × lines; config.toml has a few hundred
export function diffLines(before, after) {
    const a = before.replace(/\r\n/g, "\n").split("\n");
    const b = after.replace(/\r\n/g, "\n").split("\n");
    if (a.length * b.length > MAX_CELLS) {
        return [...a.map((text) => ({ kind: "-", text })), ...b.map((text) => ({ kind: "+", text }))];
    }
    // lcs[i][j]: the longest common part of a[i..] and b[j..].
    const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
        }
    }
    const out = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) {
            out.push({ kind: " ", text: a[i] });
            i++;
            j++;
        }
        else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
            out.push({ kind: "-", text: a[i++] });
        }
        else {
            out.push({ kind: "+", text: b[j++] });
        }
    }
    while (i < a.length)
        out.push({ kind: "-", text: a[i++] });
    while (j < b.length)
        out.push({ kind: "+", text: b[j++] });
    return out;
}
/** Only the changes, with `context` unchanged lines around each; "…" between. */
export function changesOnly(lines, context = 2) {
    const near = new Array(lines.length).fill(false);
    lines.forEach((line, n) => {
        if (line.kind === " ")
            return;
        for (let k = Math.max(0, n - context); k <= Math.min(lines.length - 1, n + context); k++)
            near[k] = true;
    });
    const out = [];
    lines.forEach((line, n) => {
        if (near[n])
            out.push(line);
        else if (out.length > 0 && out[out.length - 1] !== null)
            out.push(null);
    });
    if (out.length > 0 && out[out.length - 1] === null)
        out.pop();
    return out;
}
