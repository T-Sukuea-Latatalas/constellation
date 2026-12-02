function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return new Uint8Array(0);
}

function u8(val) {
  return new Uint8Array([val & 0xff]);
}

function u16(val) {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, val >>> 0, false);
  return b;
}

function u32(val) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, val >>> 0, false);
  return b;
}

function ascii(text) {
  const b = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    b[i] = text.charCodeAt(i) & 0xff;
  }
  return b;
}

function zeros(len) {
  return new Uint8Array(len);
}

function concatBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

function box(type, ...parts) {
  const payload = concatBytes(parts);
  return concatBytes([u32(8 + payload.byteLength), ascii(type), payload]);
}

function fullBox(type, version, flags, ...parts) {
  const vf = new Uint8Array([
    version & 0xff,
    (flags >>> 16) & 0xff,
    (flags >>> 8) & 0xff,
    flags & 0xff
  ]);
  return box(type, vf, ...parts);
}

// Annex-B バイトストリームから NALU 配列を抽出
function splitAnnexBNalus(bytes) {
  const nalus = [];
  let i = 0;
  const len = bytes.length;

  const findStartCode = from => {
    for (let p = from; p < len - 2; p++) {
      if (bytes[p] === 0 && bytes[p + 1] === 0) {
        if (bytes[p + 2] === 1) return { pos: p, scLen: 3 };
        if (p + 3 < len && bytes[p + 2] === 0 && bytes[p + 3] === 1) {
          return { pos: p, scLen: 4 };
        }
      }
    }
    return null;
  };

  let cur = findStartCode(0);
  while (cur) {
    const dataStart = cur.pos + cur.scLen;
    const next = findStartCode(dataStart);
    const dataEnd = next ? next.pos : len;
    if (dataEnd > dataStart) {
      nalus.push(bytes.subarray(dataStart, dataEnd));
    }
    cur = next;
  }
  return nalus;
}

function convertAnnexBChunkToAvcc(bytes, stateRef) {
  const nalus = splitAnnexBNalus(bytes);
  if (nalus.length === 0) return bytes;

  const avccParts = [];
  for (const nalu of nalus) {
    const nalType = nalu[0] & 0x1f;
    if (nalType === 7 && !stateRef.sps) stateRef.sps = new Uint8Array(nalu);
    if (nalType === 8 && !stateRef.pps) stateRef.pps = new Uint8Array(nalu);
    avccParts.push(u32(nalu.byteLength), nalu);
  }
  return concatBytes(avccParts);
}

function buildAvcCFromSpsPps(sps, pps) {
  return concatBytes([
    u8(1), // configurationVersion
    u8(sps[1] || 0x42),
    u8(sps[2] || 0xe0),
    u8(sps[3] || 0x1f),
    u8(0xff), // lengthSizeMinusOne = 3 (4 bytes)
    u8(0xe1), // numOfSequenceParameterSets = 1
    u16(sps.byteLength),
    sps,
    u8(1), // numOfPictureParameterSets = 1
    u16(pps.byteLength),
    pps
  ]);
}

function buildAvcCBox(rawDesc) {
  if (
    rawDesc.byteLength >= 8 &&
    rawDesc[4] === 0x61 &&
    rawDesc[5] === 0x76 &&
    rawDesc[6] === 0x63 &&
    rawDesc[7] === 0x43
  ) {
    return rawDesc;
  }
  return box('avcC', rawDesc);
}

function buildMp4Bytes({ chunks, avcCBytes, width, height, timescale, frameDuration, syncSampleIndices }) {
  const sampleCount = chunks.length;
  const totalDuration = sampleCount * frameDuration;

  const ftyp = box(
    'ftyp',
    ascii('isom'),
    u32(0x00000200),
    ascii('isom'),
    ascii('iso2'),
    ascii('avc1'),
    ascii('mp41')
  );

  const matrix = concatBytes([
    u32(0x00010000), u32(0), u32(0),
    u32(0), u32(0x00010000), u32(0),
    u32(0), u32(0), u32(0x40000000)
  ]);

  const mvhd = fullBox(
    'mvhd', 0, 0,
    u32(0), u32(0),
    u32(timescale),
    u32(totalDuration),
    u32(0x00010000),
    u16(0x0100),
    u16(0),
    zeros(8),
    matrix,
    zeros(24),
    u32(2)
  );

  const tkhd = fullBox(
    'tkhd', 0, 0x000003,
    u32(0), u32(0),
    u32(1),
    u32(0),
    u32(totalDuration),
    zeros(8),
    u16(0), u16(0), u16(0), u16(0),
    matrix,
    u32((width & 0xffff) << 16),
    u32((height & 0xffff) << 16)
  );

  const mdhd = fullBox(
    'mdhd', 0, 0,
    u32(0), u32(0),
    u32(timescale),
    u32(totalDuration),
    u16(0x55c4), // 'und'
    u16(0)
  );

  const hdlr = fullBox(
    'hdlr', 0, 0,
    u32(0),
    ascii('vide'),
    zeros(12),
    ascii('VideoHandler\0')
  );

  const vmhd = fullBox(
    'vmhd', 0, 0x000001,
    u16(0), u16(0), u16(0), u16(0)
  );

  const dinf = box(
    'dinf',
    fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 0x000001))
  );

  const avcCBox = buildAvcCBox(avcCBytes);
  const avc1 = box(
    'avc1',
    zeros(6),
    u16(1),
    zeros(16),
    u16(width),
    u16(height),
    u32(0x00480000),
    u32(0x00480000),
    u32(0),
    u16(1),
    zeros(32),
    u16(0x0018),
    u16(0xffff),
    avcCBox
  );

  const stsd = fullBox('stsd', 0, 0, u32(1), avc1);

  const stts = fullBox(
    'stts', 0, 0,
    u32(1),
    u32(sampleCount),
    u32(frameDuration)
  );

  const stsc = fullBox(
    'stsc', 0, 0,
    u32(1),
    u32(1),
    u32(sampleCount),
    u32(1)
  );

  const stszSizes = new Uint8Array(sampleCount * 4);
  const stszView = new DataView(stszSizes.buffer);
  for (let i = 0; i < sampleCount; i++) {
    stszView.setUint32(i * 4, chunks[i].byteLength >>> 0, false);
  }
  const stsz = fullBox('stsz', 0, 0, u32(0), u32(sampleCount), stszSizes);

  const syncList = syncSampleIndices.length > 0 ? syncSampleIndices : [1];
  const stssEntries = new Uint8Array(syncList.length * 4);
  const stssView = new DataView(stssEntries.buffer);
  for (let i = 0; i < syncList.length; i++) {
    stssView.setUint32(i * 4, syncList[i] >>> 0, false);
  }
  const stss = fullBox('stss', 0, 0, u32(syncList.length), stssEntries);

  const buildMoov = chunkOffset => {
    const stco = fullBox('stco', 0, 0, u32(1), u32(chunkOffset));
    const stbl = box('stbl', stsd, stts, stsc, stsz, stco, stss);
    const minf = box('minf', vmhd, dinf, stbl);
    const mdia = box('mdia', mdhd, hdlr, minf);
    const trak = box('trak', tkhd, mdia);
    return box('moov', mvhd, trak);
  };

  const dummyMoov = buildMoov(0);
  const mdatDataOffset = ftyp.byteLength + dummyMoov.byteLength + 8;
  const moov = buildMoov(mdatDataOffset);

  let mdatPayloadSize = 0;
  for (const c of chunks) mdatPayloadSize += c.byteLength;
  const mdatHeader = concatBytes([u32(8 + mdatPayloadSize), ascii('mdat')]);

  return concatBytes([ftyp, moov, mdatHeader, ...chunks]);
}

export async function findSupportedH264Config(width, height, fps = 30, bitrate = 4_000_000) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    return null;
  }

  const codecs = [
    'avc1.4D401F',
    'avc1.42E01F',
    'avc1.64001F',
    'avc1.4D4028',
    'avc1.42E028',
    'avc1.640028',
    'avc1.42001E'
  ];

  for (const avcOpt of [{ format: 'avc' }, undefined]) {
    for (const codec of codecs) {
      const cfg = {
        codec,
        width,
        height,
        bitrate,
        framerate: fps
      };
      if (avcOpt) cfg.avc = avcOpt;

      try {
        const res = await VideoEncoder.isConfigSupported(cfg);
        if (res && res.supported) {
          return res.config || cfg;
        }
      } catch (_) {}
    }
  }
  return null;
}

export function getSupportedMp4RecorderMime() {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates = [
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4;codecs=avc1.4D401F',
    'video/mp4;codecs=h264',
    'video/mp4'
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch (_) {}
  }
  return null;
}

export async function isMp4ExportAvailable() {
  const h264Cfg = await findSupportedH264Config(720, 1280, 30, 4_000_000);
  if (h264Cfg) return true;
  return Boolean(getSupportedMp4RecorderMime());
}

export async function createMp4FromCanvasFrames({
  width,
  height,
  fps = 30,
  totalFrames,
  renderFrame,
  onProgress,
  signal
}) {
  const encoderConfig = await findSupportedH264Config(width, height, fps, 4_000_000);
  if (!encoderConfig) {
    throw new Error('UNSUPPORTED_MP4');
  }

  const offCanvas = document.createElement('canvas');
  offCanvas.width = width;
  offCanvas.height = height;
  const offCtx = offCanvas.getContext('2d', { alpha: false });

  const chunks = [];
  const syncSampleIndices = [];
  let avcCBytes = null;
  const annexBState = { sps: null, pps: null };
  let encoderError = null;
  const isAvcFormat = encoderConfig.avc && encoderConfig.avc.format === 'avc';

  const encoder = new VideoEncoder({
    output: (chunk, metadata) => {
      if (metadata && metadata.decoderConfig && metadata.decoderConfig.description && !avcCBytes) {
        avcCBytes = new Uint8Array(toUint8Array(metadata.decoderConfig.description));
      }

      const raw = new Uint8Array(chunk.byteLength);
      chunk.copyTo(raw);

      const finalChunk = isAvcFormat ? raw : convertAnnexBChunkToAvcc(raw, annexBState);
      chunks.push(finalChunk);

      if (chunk.type === 'key') {
        syncSampleIndices.push(chunks.length);
      }
    },
    error: err => {
      encoderError = err || new Error('VideoEncoder error');
    }
  });

  try {
    encoder.configure(encoderConfig);

    const frameDurationUs = Math.round(1_000_000 / fps);
    for (let i = 0; i < totalFrames; i++) {
      if (signal && signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      if (encoderError) {
        throw encoderError;
      }

      renderFrame(offCtx, i, totalFrames);

      const frame = new VideoFrame(offCanvas, {
        timestamp: i * frameDurationUs,
        duration: frameDurationUs
      });
      try {
        encoder.encode(frame, { keyFrame: i % (fps * 2) === 0 });
      } finally {
        frame.close();
      }

      while (encoder.encodeQueueSize > 6) {
        if (signal && signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        if (encoderError) {
          throw encoderError;
        }
        await new Promise(resolve => setTimeout(resolve, 6));
      }

      if (onProgress && (i % 3 === 0 || i === totalFrames - 1)) {
        onProgress((i + 1) / totalFrames, 'encoding');
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }

    if (signal && signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    if (onProgress) onProgress(0.98, 'muxing');
    await encoder.flush();
    if (encoderError) throw encoderError;

    if (!avcCBytes && annexBState.sps && annexBState.pps) {
      avcCBytes = buildAvcCFromSpsPps(annexBState.sps, annexBState.pps);
    }
    if (!avcCBytes || chunks.length === 0) {
      throw new Error('MP4_EMPTY_STREAM');
    }

    const timescale = 30000;
    const frameDurationTs = Math.round(timescale / fps);
    const mp4Bytes = buildMp4Bytes({
      chunks,
      avcCBytes,
      width,
      height,
      timescale,
      frameDuration: frameDurationTs,
      syncSampleIndices
    });

    if (onProgress) onProgress(1, 'done');
    return new Blob([mp4Bytes], { type: 'video/mp4' });
  } finally {
    try {
      if (encoder.state !== 'closed') encoder.close();
    } catch (_) {}
    offCanvas.width = 0;
    offCanvas.height = 0;
  }
}
