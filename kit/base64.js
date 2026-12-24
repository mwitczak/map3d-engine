/** Base64 text of the bytes of a typed array, a `DataView` or an `ArrayBuffer`. */
export function toBase64(data) {
  const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
  let text = '';
  // A call takes a limited number of arguments, so long data goes in pieces.
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** Typed array of Base64 text. Numbers keep the byte order of the machine, which is little-endian on all common ones. */
export function fromBase64(text, Type = Uint8Array) {
  const raw = atob(text), bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return Type === Uint8Array ? bytes : new Type(bytes.buffer);
}
