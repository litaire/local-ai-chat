const SIZE = 192;

/** キャラクターのアイコン。画像がなければ、名前の1文字目を、名前ごとに決まった色で出す。 */
export function avatar({ name = "", icon } = {}) {
  const node = document.createElement(icon ? "img" : "span");
  node.className = "avatar";
  node.ariaHidden = "true";
  if (icon) {
    node.src = icon;
    node.alt = "";
  } else {
    node.textContent = [...name][0] ?? "？";
    node.style.background = `hsl(${[...name].reduce((sum, c) => sum * 31 + c.codePointAt(0), 7) % 360} 45% 42%)`;
  }
  return node;
}

/** 選んだ画像の中央を正方形に切り取り、小さくする。元の画像は保存しない。 */
export async function shrinkIcon(file) {
  const picture = await createImageBitmap(file).catch(() => { throw new Error("この画像は読み込めません。PNG、JPEG、WebPの画像を選んでください"); });
  const side = Math.min(picture.width, picture.height);
  const canvas = Object.assign(document.createElement("canvas"), { width: SIZE, height: SIZE });
  const context = canvas.getContext("2d");
  context.imageSmoothingQuality = "high";
  context.drawImage(picture, (picture.width - side) / 2, (picture.height - side) / 2, side, side, 0, 0, SIZE, SIZE);
  picture.close();
  return canvas.toDataURL("image/webp", 0.9);
}
