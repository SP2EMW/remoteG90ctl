// SPDX-License-Identifier: GPL-3.0-or-later
//
// The part of MQTT 3.1.1 (OASIS standard, 2014) that listening to a feed
// needs: connecting without a name, subscribing, reading what is published,
// keeping the connection alive. Nothing can be published with it. Packets
// as bytes; the connection itself is in heard-by.ts. Our own code after the
// standard.

const CONNECT = 0x10;
const SUBSCRIBE = 0x82;
export const PINGREQ = Uint8Array.of(0xc0, 0);
export const DISCONNECT = Uint8Array.of(0xe0, 0);
const MAX_PACKET = 64 * 1024; // a report is a few hundred bytes

function text(value: string): number[] {
  const bytes = new TextEncoder().encode(value);
  return [bytes.length >> 8, bytes.length & 0xff, ...bytes];
}

function packet(type: number, body: number[]): Uint8Array {
  const length: number[] = [];
  let left = body.length;
  do {
    const digit = left % 128;
    left = Math.floor(left / 128);
    length.push(left > 0 ? digit | 0x80 : digit);
  } while (left > 0);
  return Uint8Array.from([type, ...length, ...body]);
}

export function connectPacket(clientId: string, keepAliveS: number): Uint8Array {
  // Protocol MQTT, level 4 (3.1.1), a clean session, no name and password.
  return packet(CONNECT, [...text("MQTT"), 4, 0x02, keepAliveS >> 8, keepAliveS & 0xff, ...text(clientId)]);
}

export function subscribePacket(id: number, topics: readonly string[]): Uint8Array {
  return packet(SUBSCRIBE, [id >> 8, id & 0xff, ...topics.flatMap((topic) => [...text(topic), 0])]);
}

export type MqttEvent =
  | { kind: "connected"; code: number } // 0: accepted
  | { kind: "subscribed"; ok: boolean }
  | { kind: "message"; topic: string; payload: string }
  | { kind: "other" }; // PINGRESP and what is not used here

// Packets out of a stream of bytes: a WebSocket frame may hold several of
// them, or a part of one.
export class MqttReader {
  private pending = new Uint8Array(0);

  // Throws when the bytes are not MQTT, or a packet is larger than any report.
  push(bytes: Uint8Array): MqttEvent[] {
    const all = new Uint8Array(this.pending.length + bytes.length);
    all.set(this.pending);
    all.set(bytes, this.pending.length);
    const events: MqttEvent[] = [];
    let at = 0;
    for (;;) {
      const next = this.take(all, at);
      if (next === null) break;
      events.push(next.event);
      at = next.end;
    }
    this.pending = all.slice(at);
    return events;
  }

  private take(all: Uint8Array, at: number): { event: MqttEvent; end: number } | null {
    let length = 0;
    let i = at + 1;
    for (let factor = 1; ; factor *= 128, i++) {
      if (i >= all.length) return null;
      if (i > at + 4) throw new Error("not MQTT");
      length += (all[i] & 0x7f) * factor;
      if ((all[i] & 0x80) === 0) break;
    }
    if (length > MAX_PACKET) throw new Error("an MQTT packet too large");
    const start = i + 1;
    const end = start + length;
    if (end > all.length) return null;
    return { event: read(all[at], all.subarray(start, end)), end };
  }
}

function read(head: number, body: Uint8Array): MqttEvent {
  switch (head >> 4) {
    case 2:
      if (body.length < 2) throw new Error("a short CONNACK");
      return { kind: "connected", code: body[1] };
    case 9:
      return { kind: "subscribed", ok: body.length > 2 && body.subarray(2).every((code) => code < 0x80) };
    case 3: {
      const size = body.length < 2 ? 0 : (body[0] << 8) | body[1];
      const qos = (head >> 1) & 3;
      const start = 2 + size + (qos > 0 ? 2 : 0); // a packet number only above QoS 0
      if (size === 0 || start > body.length) throw new Error("a short PUBLISH");
      const decoder = new TextDecoder();
      return { kind: "message", topic: decoder.decode(body.subarray(2, 2 + size)), payload: decoder.decode(body.subarray(start)) };
    }
    default:
      return { kind: "other" };
  }
}
