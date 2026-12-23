/**
 * Converts Zepp OS @zos/media (codec.OPUS) recordings into a standard RFC 7845 Ogg/Opus container.
 *
 * Zepp OS writes raw libopus `opus_demo` framing:
 *   repeat {
 *     uint32_be packetLength;
 *     uint32_be finalRange;
 *     uint8     packet[packetLength];
 *   }
 *
 * Wrapping these packets into Ogg/Opus makes them natively decodable by FFmpeg and Gemini
 * without requiring external native `opus_demo` binaries.
 */

// Ogg uses unreflected MSB-first CRC-32 with polynomial 0x04C11DB7
const OGG_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) {
      r = (r & 0x80000000) !== 0 ? ((r << 1) ^ 0x04c11db7) >>> 0 : (r << 1) >>> 0;
    }
    table[i] = r >>> 0;
  }
  return table;
})();

function oggCrc32(buf: Buffer): number {
  let crc = 0;
  for (let i = 0; i < buf.length; i++) {
    crc = ((crc << 8) ^ OGG_CRC_TABLE[((crc >>> 24) ^ buf[i]) & 0xff]) >>> 0;
  }
  return crc >>> 0;
}

/**
 * Computes the duration in 48kHz samples of a single Opus packet from its TOC byte (RFC 6716).
 */
function getOpusPacketSamples48k(packet: Buffer): number {
  if (packet.length === 0) return 960;
  const toc = packet[0];
  const config = (toc >> 3) & 0x1f;
  const code = toc & 0x03;

  let frameSamples = 960; // default 20ms @ 48kHz
  if (config < 12) {
    // SILK-only
    const map = [480, 960, 1920, 2880];
    frameSamples = map[config & 0x03];
  } else if (config < 16) {
    // Hybrid
    frameSamples = (config & 0x01) === 0 ? 480 : 960;
  } else {
    // CELT-only
    const map = [120, 240, 480, 960];
    frameSamples = map[config & 0x03];
  }

  let frameCount = 1;
  if (code === 1 || code === 2) {
    frameCount = 2;
  } else if (code === 3 && packet.length >= 2) {
    frameCount = packet[1] & 0x3f;
  }

  return frameSamples * Math.max(1, frameCount);
}

function buildOggPage(params: {
  headerType: number;
  granulePos: bigint;
  serial: number;
  sequence: number;
  packets: Buffer[];
}): Buffer {
  const lacing: number[] = [];
  for (const pkt of params.packets) {
    let remaining = pkt.length;
    while (remaining >= 255) {
      lacing.push(255);
      remaining -= 255;
    }
    lacing.push(remaining);
  }

  const headerSize = 27 + lacing.length;
  const bodySize = params.packets.reduce((sum, p) => sum + p.length, 0);
  const page = Buffer.alloc(headerSize + bodySize);

  page.write('OggS', 0, 'ascii');
  page[4] = 0; // version
  page[5] = params.headerType;
  page.writeBigUInt64LE(params.granulePos, 6);
  page.writeUInt32LE(params.serial >>> 0, 14);
  page.writeUInt32LE(params.sequence >>> 0, 18);
  page.writeUInt32LE(0, 22); // CRC placeholder
  page[26] = lacing.length;

  for (let i = 0; i < lacing.length; i++) {
    page[27 + i] = lacing[i];
  }

  let offset = headerSize;
  for (const pkt of params.packets) {
    pkt.copy(page, offset);
    offset += pkt.length;
  }

  const crc = oggCrc32(page);
  page.writeUInt32LE(crc, 22);
  return page;
}

/**
 * Extracts raw Opus packets from Zepp OS `opus_demo` framing.
 * Returns null if the buffer does not match `opus_demo` framing.
 */
export function parseZeppOpusDemoPackets(buf: Buffer): Buffer[] | null {
  if (buf.length < 9) return null;
  if (buf.subarray(0, 4).toString('ascii') === 'OggS') return null;

  const packets: Buffer[] = [];
  let offset = 0;

  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    // Stop cleanly on trailing zero padding or truncated final frame when recorder.stop() cuts off
    if (len === 0 || len > 1500 || offset + 8 + len > buf.length) {
      break;
    }
    packets.push(buf.subarray(offset + 8, offset + 8 + len));
    offset += 8 + len;
  }

  // Require at least 1 valid packet and that valid packets cover most of the file
  if (packets.length === 0 || offset < Math.min(buf.length, 16)) {
    return null;
  }
  return packets;
}

/**
 * Wraps Zepp OS `opus_demo` buffer into a standard Ogg/Opus container.
 * Returns null if the input is not `opus_demo` framed.
 */
export function wrapZeppOpusToOgg(input: Buffer, inputSampleRate = 16000, channels = 1): Buffer | null {
  const packets = parseZeppOpusDemoPackets(input);
  if (!packets || packets.length === 0) {
    return null;
  }

  const serial = 0x5a455050; // "ZEPP"
  const pages: Buffer[] = [];
  let seq = 0;

  // Page 0: OpusHead (BOS)
  const opusHead = Buffer.alloc(19);
  opusHead.write('OpusHead', 0, 'ascii');
  opusHead[8] = 1; // version
  opusHead[9] = channels;
  opusHead.writeUInt16LE(312, 10); // pre-skip
  opusHead.writeUInt32LE(inputSampleRate, 12);
  opusHead.writeInt16LE(0, 16); // output gain
  opusHead[18] = 0; // channel mapping family

  pages.push(
    buildOggPage({
      headerType: 0x02,
      granulePos: 0n,
      serial,
      sequence: seq++,
      packets: [opusHead],
    })
  );

  // Page 1: OpusTags
  const vendor = Buffer.from('AmazfitBalance', 'utf8');
  const opusTags = Buffer.alloc(8 + 4 + vendor.length + 4);
  opusTags.write('OpusTags', 0, 'ascii');
  opusTags.writeUInt32LE(vendor.length, 8);
  vendor.copy(opusTags, 12);
  opusTags.writeUInt32LE(0, 12 + vendor.length);

  pages.push(
    buildOggPage({
      headerType: 0x00,
      granulePos: 0n,
      serial,
      sequence: seq++,
      packets: [opusTags],
    })
  );

  // Audio pages (batch up to 25 packets per page)
  const batchSize = 25;
  let granule = 0n;
  for (let i = 0; i < packets.length; i += batchSize) {
    const chunk = packets.slice(i, i + batchSize);
    for (const pkt of chunk) {
      granule += BigInt(getOpusPacketSamples48k(pkt));
    }
    const isLast = i + batchSize >= packets.length;
    pages.push(
      buildOggPage({
        headerType: isLast ? 0x04 : 0x00,
        granulePos: granule,
        serial,
        sequence: seq++,
        packets: chunk,
      })
    );
  }

  return Buffer.concat(pages);
}

/**
 * Extracts raw Opus audio packets from a standard Ogg/Opus container and writes them
 * in Zepp OS native `opus_demo` framing:
 *   repeat { uint32_be packetLength; uint32_be finalRange(0); uint8 packet[packetLength]; }
 *
 * This produces the exact 16kHz mono `.opus` format that Zepp OS `@zos/media` PLAYER
 * plays natively on Amazfit Balance without RTOS MP3 decoder crashes.
 */
export function extractOggToZeppOpus(oggBuf: Buffer): Buffer | null {
  if (oggBuf.length < 27 || oggBuf.subarray(0, 4).toString('ascii') !== 'OggS') {
    return null;
  }

  const packets: Buffer[] = [];
  let pendingChunks: Buffer[] = [];
  let offset = 0;

  while (offset + 27 <= oggBuf.length) {
    if (oggBuf.subarray(offset, offset + 4).toString('ascii') !== 'OggS') {
      break;
    }
    const numSegments = oggBuf[offset + 26];
    const tableStart = offset + 27;
    const bodyStart = tableStart + numSegments;
    if (bodyStart > oggBuf.length) break;

    let bodyPos = bodyStart;
    for (let i = 0; i < numSegments; i++) {
      const segLen = oggBuf[tableStart + i];
      if (bodyPos + segLen > oggBuf.length) {
        return null;
      }
      if (segLen > 0) {
        pendingChunks.push(oggBuf.subarray(bodyPos, bodyPos + segLen));
      }
      bodyPos += segLen;

      // A segment < 255 bytes terminates the current Ogg packet
      if (segLen < 255) {
        const pkt = pendingChunks.length === 1 ? pendingChunks[0] : Buffer.concat(pendingChunks);
        pendingChunks = [];
        if (pkt.length > 0) {
          const magic = pkt.length >= 8 ? pkt.subarray(0, 8).toString('ascii') : '';
          if (magic !== 'OpusHead' && magic !== 'OpusTags') {
            packets.push(pkt);
          }
        }
      }
    }
    offset = bodyPos;
  }

  if (packets.length === 0) return null;

  const framed: Buffer[] = [];
  for (const pkt of packets) {
    const hdr = Buffer.alloc(8);
    hdr.writeUInt32BE(pkt.length, 0);
    hdr.writeUInt32BE(0, 4);
    framed.push(hdr, pkt);
  }
  return Buffer.concat(framed);
}

