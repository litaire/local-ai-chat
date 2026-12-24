/** UTF-8 / UTF-16 / Shift_JIS のテキストを読む。バイナリなら null を返す。 */
export function decodeText(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder("utf-16le").decode(buffer);
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return new TextDecoder("utf-16be").decode(buffer);
  if (buffer.subarray(0, 8192).includes(0)) return null;
  for (const encoding of ["utf-8", "shift_jis"]) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(buffer);
    } catch { /* 次の文字コードを試す */ }
  }
  return null;
}
