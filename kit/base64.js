/** Base64 text of the bytes of a typed array, a `DataView` or an `ArrayBuffer`. */
export function toBase64(data) {
  const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
  let text = '';
  // JavaScript engines limit the number of arguments per call.
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** Decoded numbers use the host's byte order. */
export function fromBase64(text, Type = Uint8Array) {
  const raw = atob(text), bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return Type === Uint8Array ? bytes : new Type(bytes.buffer);
}
