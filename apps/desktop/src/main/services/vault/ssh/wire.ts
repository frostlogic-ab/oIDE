/** The SSH wire encodings (RFC 4251 section 5) that keys, signatures and agent messages are made of. */

/** Bytes that do not parse. The text never quotes them: they may be a private key. */
export class WireError extends Error {
  constructor() {
    super('The data is cut off or is not in the SSH format.');
    this.name = 'WireError';
  }
}

/** Reads fields in order; throws WireError where one is cut off. */
export class WireReader {
  private at = 0;
  constructor(private readonly data: Buffer) {}

  bytes(length: number): Buffer {
    if (length > this.data.length - this.at) throw new WireError();
    return this.data.subarray(this.at, (this.at += length));
  }

  uint8(): number {
    return this.bytes(1).readUInt8();
  }

  uint32(): number {
    return this.bytes(4).readUInt32BE();
  }

  /** `string`: a uint32 length and that many bytes. */
  string(): Buffer {
    return this.bytes(this.uint32());
  }

  text(): string {
    return this.string().toString('utf8');
  }

  /** `mpint`, positive only: its bytes without leading zeros. */
  mpint(): Buffer {
    const raw = this.string();
    if (raw.length && raw[0]! & 0x80) throw new WireError();
    return stripZeros(raw);
  }

  rest(): Buffer {
    return this.bytes(this.data.length - this.at);
  }

  end(): void {
    if (this.at !== this.data.length) throw new WireError();
  }
}

export function stripZeros(n: Buffer): Buffer {
  let i = 0;
  while (i < n.length && n[i] === 0) i++;
  return n.subarray(i);
}

/** Left-pads a number to `length` bytes; throws when it is longer. */
export function padTo(n: Buffer, length: number): Buffer {
  if (n.length > length) throw new WireError();
  return Buffer.concat([Buffer.alloc(length - n.length), n]);
}

export function uint32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}

export function string(s: Buffer | string): Buffer {
  const b = typeof s === 'string' ? Buffer.from(s, 'utf8') : s;
  return Buffer.concat([uint32(b.length), b]);
}

export function mpint(n: Buffer): Buffer {
  const m = stripZeros(n);
  return string(m.length && m[0]! & 0x80 ? Buffer.concat([Buffer.alloc(1), m]) : m);
}
