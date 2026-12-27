// SPDX-License-Identifier: GPL-3.0-or-later
//
// Soft-decision Fano sequential decoder for the rate 1/2, K = 32
// convolutional code of WSPR (decisions.md D77). A TypeScript port of fano.c in
// libfec (https://github.com/ka9q/libfec, commit of 2022-09-05; Copyright 1994,
// 2014 Phil Karn, KA9Q; GNU Lesser General Public License, used here under the
// GPL as its section 3 allows), with WSPR's code: K and the two
// polynomials (Layland and Lushbaugh).
export const POLY1 = 0xf2d05351 | 0;
export const POLY2 = 0xe4613c47 | 0;
const TAIL = 31; // K - 1 zero bits end the message
function parity(x) {
    x ^= x >>> 16;
    x ^= x >>> 8;
    x ^= x >>> 4;
    return (0x6996 >>> (x & 15)) & 1;
}
// The symbol pair of an encoder state: POLY1's bit is the higher one.
function symbolPair(state) {
    return (parity(state & POLY1) << 1) | parity(state & POLY2);
}
// The code's symbols (0 or 1), two for each bit.
export function convolve(bits) {
    const out = new Uint8Array(bits.length * 2);
    let state = 0;
    for (let i = 0; i < bits.length; i++) {
        state = (state << 1) | bits[i];
        const pair = symbolPair(state);
        out[2 * i] = pair >> 1;
        out[2 * i + 1] = pair & 1;
    }
    return out;
}
// The message's bits (its zero tail included), or null when the search took
// longer than `maxCycles` steps a bit. `soft`: two values 0-255 for each bit,
// 255 surely a 1; `metric[s][v]`: how well the value v fits the symbol s.
export function fanoDecode(soft, metric, delta, maxCycles) {
    const bits = soft.length / 2;
    const tail = bits - TAIL; // the first node of the tail
    const [zero, one] = metric;
    const branch = new Int32Array(bits * 4); // each node's metrics for the 4 pairs
    for (let n = 0; n < bits; n++) {
        const a = soft[2 * n];
        const b = soft[2 * n + 1];
        branch[4 * n] = zero[a] + zero[b];
        branch[4 * n + 1] = zero[a] + one[b];
        branch[4 * n + 2] = one[a] + zero[b];
        branch[4 * n + 3] = one[a] + one[b];
    }
    const state = new Int32Array(bits);
    const gamma = new Int32Array(bits); // the path's metric up to the node
    const best = new Int32Array(bits); // of the node's two branches
    const second = new Int32Array(bits);
    const tried = new Uint8Array(bits); // 1: on the second branch
    // Sorts a node's branches. Both polynomials end in 1, so the two branches of
    // a node have complementary pairs.
    const enter = (n) => {
        const pair = symbolPair(state[n]);
        const m0 = branch[4 * n + pair];
        tried[n] = 0;
        if (n >= tail) {
            best[n] = m0; // only zeros there
            return;
        }
        const m1 = branch[4 * n + (3 ^ pair)];
        if (m0 > m1) {
            best[n] = m0;
            second[n] = m1;
        }
        else {
            best[n] = m1;
            second[n] = m0;
            state[n] |= 1;
        }
    };
    let n = 0;
    let threshold = 0;
    enter(0);
    for (let i = bits * maxCycles; i > 0; i--) {
        const ahead = gamma[n] + (tried[n] === 1 ? second[n] : best[n]);
        if (ahead >= threshold) {
            // Forward; the first time here, the threshold is tightened.
            if (gamma[n] < threshold + delta)
                while (ahead >= threshold + delta)
                    threshold += delta;
            if (n === bits - 1)
                return state.reduce((out, s, k) => ((out[k] = s & 1), out), new Uint8Array(bits));
            n++;
            gamma[n] = ahead;
            state[n] = state[n - 1] << 1;
            enter(n);
            continue;
        }
        for (;;) {
            if (n === 0 || gamma[n - 1] < threshold) {
                // No way back either: a lower threshold, the better branch again.
                threshold -= delta;
                if (tried[n] === 1) {
                    tried[n] = 0;
                    state[n] ^= 1;
                }
                break;
            }
            n--;
            if (n < tail && tried[n] === 0) {
                tried[n] = 1;
                state[n] ^= 1;
                break;
            }
        }
    }
    return null;
}
