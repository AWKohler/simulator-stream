import { encodeVideoFlags } from '@sim/shared';

/** A video chunk as a host sends it:
 * [ver:u8=1][flags:u8][sidLen:u16 BE][timestampMs:u64 BE][sessionId utf8][Annex B]. */
export function encodeVideoChunk(
  sessionId: string,
  timestampMs: number,
  keyframe: boolean,
  payload: Buffer,
  streamIndex = 0,
): Buffer {
  const sid = Buffer.from(sessionId, 'utf8');
  const header = Buffer.alloc(12);
  header.writeUInt8(1, 0);
  header.writeUInt8(encodeVideoFlags(keyframe, streamIndex), 1);
  header.writeUInt16BE(sid.length, 2);
  header.writeBigUInt64BE(BigInt(Math.max(0, Math.floor(timestampMs))), 4);
  return Buffer.concat([header, sid, payload]);
}
