// バックアップのファイル（tar形式）の読み書き。zipの4GBの制限を受けず、Windowsの標準機能でも中を見られる。
const BLOCK = 512;
const padding = (size) => (BLOCK - (size % BLOCK)) % BLOCK;
const checksum = (header) => header.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0);
export const TAR_END = Buffer.alloc(BLOCK * 2);

/** 名前は半角の英数字と記号で、100文字まで。 */
export function tarEntry(name, data) {
  const header = Buffer.alloc(BLOCK);
  if (name.length > 100 || /[^\x21-\x7e]/.test(name)) throw new Error("バックアップに入れられない名前です");
  const octal = (value, length, offset) => header.write(`${value.toString(8).padStart(length - 1, "0")}\0`, offset, "latin1");
  header.write(name, 0, "latin1");
  octal(0o644, 8, 100);
  octal(0, 8, 108);
  octal(0, 8, 116);
  octal(data.length, 12, 124);
  octal(Math.floor(Date.now() / 1000), 12, 136);
  header.write("0", 156, "latin1");
  header.write("ustar\x0000", 257, "latin1");
  header.write(`${checksum(header).toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return Buffer.concat([header, data, Buffer.alloc(padding(data.length))]);
}

/** 開いたファイル（FileHandle）から、中身を順に { name, data } で返す。壊れていたり、途中で切れていたりしたら失敗する。 */
export async function* readTar(handle, maxEntry) {
  const broken = () => new Error("バックアップのファイルが壊れているか、途中で切れています");
  let position = 0;
  const read = async (length) => {
    const buffer = Buffer.alloc(length);
    for (let done = 0; done < length;) {
      const { bytesRead } = await handle.read(buffer, done, length - done, position + done);
      if (!bytesRead) throw broken();
      done += bytesRead;
    }
    position += length;
    return buffer;
  };
  for (;;) {
    const header = await read(BLOCK);
    if (header.every((byte) => byte === 0)) return;
    const text = (start, end) => header.toString("latin1", start, end).split("\0")[0].trim();
    const size = parseInt(text(124, 136), 8);
    if (parseInt(text(148, 156), 8) !== checksum(header) || !(size >= 0) || size > maxEntry) throw broken();
    const data = await read(size);
    position += padding(size);
    yield { name: text(0, 100), data, position };
  }
}
