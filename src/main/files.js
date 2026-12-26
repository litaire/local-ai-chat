import fs from "node:fs/promises";
import path from "node:path";
import { decodeText } from "./decode.js";
import { isDocument } from "./documents.js";

const SKIP_DIRS = new Set(["node_modules", ".git", "$RECYCLE.BIN", "System Volume Information"]);
const MAX_READ_BYTES = 2 * 1024 * 1024;
export const MAX_DOCUMENT_BYTES = 30 * 1024 * 1024;
const MAX_SEARCH_DOCUMENTS = 100;
const MAX_SEARCH_MS = 30000;
const MAX_LIST = 200;
const MAX_SCAN = 5000;
const MAX_HITS = 30;
const MAX_FOLDERS = 10;

class ToolError extends Error {}

const exists = (target) => fs.lstat(target).then(() => true, (error) => {
  if (error.code === "ENOENT") return false;
  throw error;
});

function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/** 作業フォルダとして選べない場所なら理由を返す。 */
export function rejectRoot(root, protectedDirs = []) {
  const resolved = path.resolve(root);
  if (path.dirname(resolved) === resolved) return "ドライブ全体は指定できません。フォルダを選んでください。";
  for (const dir of protectedDirs.filter(Boolean)) {
    if (isInside(path.resolve(dir), resolved) || isInside(resolved, path.resolve(dir))) {
      return "Windowsやアプリの動作に必要なファイルを含むため、このフォルダは指定できません。";
    }
  }
  return null;
}

/** 登録済みのフォルダと重なるなら理由を返す。同じファイルを2通りのパスで扱わないようにする。 */
export function rejectOverlap(root, roots) {
  if (roots.length >= MAX_FOLDERS) return `作業フォルダは${MAX_FOLDERS}個までです。`;
  for (const other of roots) {
    if (path.relative(other, root) === "") return `「${path.basename(other)}」は登録済みです。`;
    if (isInside(other, root)) return `登録済みの「${path.basename(other)}」に含まれているため、追加しなくても使えます。`;
    if (isInside(root, other)) return `登録済みの「${path.basename(other)}」を含むフォルダです。先に「${path.basename(other)}」を外してください。`;
  }
  return null;
}

/** AIとのやりとりで使う名前を付ける。同じ名前のフォルダは「資料」「資料 (2)」のように区別する。 */
export function nameFolders(roots) {
  const used = new Set();
  return roots.map((root) => {
    const base = path.basename(root);
    let name = base;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} (${i})`;
    used.add(name.toLowerCase());
    return { name, root };
  });
}

const segments = (input) => input.trim().replaceAll("\\", "/").split("/").filter((part) => part && part !== ".");

/**
 * AIが使うファイル操作。すべて作業フォルダ（roots）の中に限定する。
 * パスは、フォルダが1つならその中の相対パス、複数なら「フォルダの名前/相対パス」で表す。
 * 変更を伴う操作は confirm が true を返したときだけ実行する。
 */
export class FileTools {
  constructor({ roots, confirm, trash, readDocument, readLimit = 5000 }) {
    this.folders = nameFolders(roots);
    this.confirm = confirm;
    this.trash = trash;
    this.readDocument = readDocument; // PDF、Word、Excelから文章を取り出す関数
    this.readLimit = readLimit;
  }

  async run(name, params) {
    if (!Object.hasOwn(FileTools.tools, name)) return { error: "存在しない操作です" };
    try {
      return await FileTools.tools[name].call(this, await this.dropRootName(params ?? {}));
    } catch (error) {
      if (error instanceof ToolError) return { error: error.message };
      const known = { ENOENT: "見つかりません", EACCES: "アクセスが許可されていません", EPERM: "アクセスが許可されていません", EBUSY: "ほかのアプリが使用中です", EEXIST: "同じ名前がすでにあります", ENOTDIR: "フォルダではありません" };
      const similar = error.code === "ENOENT" ? await this.findSimilar(params) : [];
      return { error: known[error.code] ?? `失敗しました: ${error.message}`, ...(similar.length && { similar }) };
    }
  }

  /** モデルはパスの先頭に作業フォルダの名前を付けがちなので、フォルダが1つで、同じ名前のものが中になければ取り除く。 */
  async dropRootName(params) {
    const [{ name, root }] = this.folders;
    if (this.folders.length > 1 || await exists(path.join(root, name))) return params;
    const fix = (value) => {
      if (typeof value !== "string") return value;
      const cleaned = value.trim().replaceAll("\\", "/").replace(/^\.\//, "");
      return cleaned.startsWith(`${name}/`) ? cleaned.slice(name.length + 1) : value;
    };
    return { ...params, ...Object.fromEntries(["path", "from", "to"].filter((key) => key in params).map((key) => [key, fix(params[key])])) };
  }

  /** 見つからなかったとき、同じ名前のファイルが別の場所にあれば候補として返す。 */
  async findSimilar(params) {
    const wanted = String(params?.path ?? params?.from ?? "").split(/[\\/]/).filter(Boolean).at(-1)?.toLowerCase();
    const found = [];
    if (!wanted) return found;
    for (const folder of this.folders) {
      for await (const { full, entry } of this.walk(folder.root)) {
        if (entry.name.toLowerCase() === wanted && found.push(this.label(folder, full)) >= 5) return found;
      }
    }
    return found;
  }

  /** 最初にモデルへ渡す、作業フォルダの大まかな一覧。 */
  async overview(limit = 60) {
    const share = Math.ceil(limit / this.folders.length);
    const items = [];
    for (const folder of this.folders) {
      let count = 0;
      if (this.folders.length > 1) items.push(`${folder.name}/`);
      for await (const { full, entry } of this.walk(folder.root)) {
        if (++count > share) {
          items.push(this.folders.length > 1 ? `（「${folder.name}」には、ほかにもあります）` : "（ほかにもあります）");
          break;
        }
        items.push(this.label(folder, full) + (entry.isDirectory() ? "/" : ""));
      }
    }
    return items;
  }

  /** パスから、どの作業フォルダの、どの相対パスかを決める。 */
  locate(input) {
    if (this.folders.length === 1) return { folder: this.folders[0], rest: input };
    const [first, ...rest] = segments(input);
    const folder = this.folders.find(({ name }) => name.toLowerCase() === first?.toLowerCase());
    if (!folder) throw new ToolError(`パスの先頭に、作業フォルダの名前（${this.folders.map(({ name }) => name).join("、")}）を付けてください`);
    return { folder, rest: rest.join("/") };
  }

  /** 相対パスを検証し、リンクを使わずフォルダ内に収まることを確かめる。 */
  async resolve(input, { allowRoot = false } = {}) {
    if (typeof input !== "string" || input.includes("\0")) throw new ToolError("パスが不正です");
    const cleaned = input.trim().replaceAll("\\", "/");
    if (path.isAbsolute(cleaned) || cleaned.startsWith("/") || /^[a-z]:/i.test(cleaned)) throw new ToolError("作業フォルダからの相対パスで指定してください");
    // コロンはNTFSの代替データストリームになるため、Windowsで使えない文字とまとめて拒否する
    if (/[<>:"|?*]/.test(cleaned)) throw new ToolError("ファイル名に使えない文字が含まれています");
    // 改行や、文字の並びを逆に見せる記号があると、確認画面で別の名前に見える
    if (/[\p{Cc}\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/u.test(cleaned)) throw new ToolError("ファイル名に使えない文字が含まれています");
    // Windowsでは特別な意味になる名前（CON、NULなど）や、末尾が点か空白の名前は、開くことも消すこともできなくなる
    if (cleaned.split("/").some((part) => part && !/^\.{1,2}$/.test(part) && (/[. ]$/.test(part) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)))) throw new ToolError("Windowsで使えないファイル名です");
    const { folder, rest } = this.locate(cleaned);
    const root = await fs.realpath(folder.root);
    const target = path.resolve(root, rest || ".");
    if (!isInside(root, target)) throw new ToolError("作業フォルダの外にはアクセスできません");
    if (target === root) {
      if (allowRoot) return root;
      throw new ToolError("作業フォルダ自体は操作できません");
    }
    // 途中にリンク（シンボリックリンクやジャンクション）があれば、行き先にかかわらず使わない
    let current = root;
    for (const part of path.relative(root, target).split(path.sep)) {
      current = path.join(current, part);
      const stat = await fs.lstat(current).catch((error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (!stat) break;
      if (stat.isSymbolicLink()) throw new ToolError("リンクを経由したファイルは操作できません");
      if (!isInside(root, await fs.realpath(current))) throw new ToolError("作業フォルダの外にはアクセスできません");
    }
    return target;
  }

  /** inputs は、操作の対象のパス。確認画面に、どの作業フォルダかも出す。 */
  async approve(request, ...inputs) {
    const folder = [...new Set(inputs.map((input) => this.locate(input).folder.root))].join("\n");
    if (!await this.confirm({ ...request, folder })) throw new ToolError("ユーザーが許可しなかったため、実行していません");
  }

  async readText(target) {
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw new ToolError("ファイルではありません");
    if (isDocument(target)) {
      if (stat.size > MAX_DOCUMENT_BYTES) throw new ToolError("30MBを超えるファイルは読めません");
      const text = await this.readDocument(path.basename(target), await fs.readFile(target)).catch((error) => { throw new ToolError(error.message); });
      return { text };
    }
    if (stat.size > MAX_READ_BYTES) throw new ToolError("2MBを超えるファイルは読めません");
    const buffer = await fs.readFile(target);
    const text = decodeText(buffer);
    if (text === null) throw new ToolError("テキスト形式ではないため読めません");
    return { buffer, text };
  }

  /** フォルダを順に調べる。リンクはたどらない。 */
  async* walk(directory) {
    const queue = [directory];
    let scanned = 0;
    while (queue.length) {
      const current = queue.shift();
      const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (++scanned > MAX_SCAN) {
          this.scanLimited = true;
          return;
        }
        const full = path.join(current, entry.name);
        if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) queue.push(full);
        if (entry.isDirectory() || entry.isFile()) yield { full, entry };
      }
    }
  }

  /** すべての作業フォルダの中を順に調べる。name は、モデルに見せるパス。 */
  async* walkAll() {
    for (const folder of this.folders) {
      for await (const item of this.walk(folder.root)) yield { ...item, name: this.label(folder, item.full) };
    }
  }

  static tools = {
    async list_files({ path: input }) {
      if (this.folders.length > 1 && !segments(String(input ?? "")).length) return { items: this.folders.map(({ name }) => `${name}/`) };
      let target = await this.resolve(input ?? "", { allowRoot: true });
      // モデルが作業フォルダ自身の名前を書くことがあるため、その場合は直下を見せる
      const [{ name }] = this.folders;
      const selfNamed = this.folders.length === 1 && this.display(input ?? "") === name && !await exists(target);
      if (selfNamed) target = await this.resolve("", { allowRoot: true });
      const entries = (await fs.readdir(target, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, "ja"));
      const items = await Promise.all(entries.slice(0, MAX_LIST).map(async (entry) => {
        if (entry.isDirectory()) return `${entry.name}/`;
        const stat = await fs.lstat(path.join(target, entry.name)).catch(() => null);
        return stat ? `${entry.name} (${stat.size}バイト, ${stat.mtime.toLocaleDateString("sv-SE")})` : entry.name;
      }));
      return { items, ...(selfNamed && { hint: `これは作業フォルダ直下の一覧。パスの先頭に「${name}/」は付けない` }), ...(entries.length > MAX_LIST && { note: `全${entries.length}件のうち${MAX_LIST}件だけ表示` }) };
    },

    async search_files({ query }) {
      const needle = String(query ?? "").trim().toLowerCase();
      if (!needle) throw new ToolError("検索する言葉がありません");
      this.scanLimited = false;
      const hits = [];
      const startedAt = performance.now();
      let documents = 0;
      let skipped = 0;
      for await (const { full, entry, name } of this.walkAll()) {
        if (entry.name.toLowerCase().includes(needle)) hits.push({ path: entry.isDirectory() ? `${name}/` : name });
        else if (entry.isFile()) {
          // 文書は読み取りに時間がかかるため、数と時間を限る
          if (isDocument(entry.name) && (++documents > MAX_SEARCH_DOCUMENTS || performance.now() - startedAt > MAX_SEARCH_MS)) {
            skipped++;
            continue;
          }
          const found = await this.readText(full).catch(() => null);
          const lines = found?.text.split(/\r?\n/) ?? [];
          const index = lines.findIndex((line) => line.toLowerCase().includes(needle));
          if (index >= 0) hits.push({ path: name, line: index + 1, text: lines[index].trim().slice(0, 160) });
        }
        if (hits.length >= MAX_HITS) return { hits, note: `${MAX_HITS}件で検索を打ち切りました` };
      }
      const notes = [
        this.scanLimited && `ファイルが多いため、最初の${MAX_SCAN}件だけを調べました`,
        skipped && `PDF、Word、Excelが多いため、${skipped}件は中身を調べていません`,
      ].filter(Boolean);
      return { hits, ...(notes.length && { note: notes.join("。") }) };
    },

    async read_file({ path: input, start_line: start }) {
      const target = await this.resolve(input);
      const lines = (await this.readText(target)).text.split(/\r?\n/);
      const from = Math.min(Math.max(1, Math.trunc(Number(start) || 1)), lines.length);
      let end = from - 1;
      let size = 0;
      while (end < lines.length && (end === from - 1 || size + lines[end].length < this.readLimit)) size += lines[end++].length + 1;
      const content = lines.slice(from - 1, end).join("\n").slice(0, this.readLimit);
      return { content, lines: `${from}-${end} / 全${lines.length}行`, ...(end < lines.length && { note: `続きは start_line を ${end + 1} にして読めます` }) };
    },

    async create_file({ path: input, content }) {
      const target = await this.resolve(input);
      if (isDocument(target)) throw new ToolError("PDF、Word、Excelの形式では作れません。.txt、.md、.csv などのテキスト形式にしてください");
      if (await exists(target)) throw new ToolError("同じ名前がすでにあります。書き換えるには edit_file を使ってください");
      const text = String(content ?? "");
      await this.approve({ action: "create", path: this.display(input), content: text }, input);
      await this.resolve(input); // 確認を待つ間に差し替えられていないか再検証する
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, text, { flag: "wx" });
      return { result: "作成しました" };
    },

    async create_folder({ path: input }) {
      const target = await this.resolve(input);
      if (await exists(target)) throw new ToolError("同じ名前がすでにあります");
      await this.approve({ action: "folder", path: this.display(input) }, input);
      await this.resolve(input);
      await fs.mkdir(target, { recursive: true });
      return { result: "作成しました" };
    },

    async edit_file({ path: input, old_text: before, new_text: after }) {
      const target = await this.resolve(input);
      if (isDocument(target)) throw new ToolError("PDF、Word、Excelは読むだけで、書き換えられません");
      const { buffer, text } = await this.readText(target);
      if (!Buffer.from(text).equals(buffer) && !Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]).equals(buffer)) {
        throw new ToolError("UTF-8以外の文字コードのファイルは、文字化けを防ぐため編集できません");
      }
      const crlf = text.includes("\r\n");
      if (crlf && /(^|[^\r])\n/.test(text)) throw new ToolError("改行コードが混在しているため編集できません");
      const normal = text.replaceAll("\r\n", "\n");
      const from = String(before ?? "").replaceAll("\r\n", "\n");
      const to = String(after ?? "").replaceAll("\r\n", "\n");
      if (!from) throw new ToolError("old_text に、書き換える部分の元の文章を指定してください");
      const count = normal.split(from).length - 1;
      if (count === 0) throw new ToolError("old_text と一致する部分がありません。read_file で内容を確認してください");
      if (count > 1) throw new ToolError(`old_text と一致する部分が${count}か所あります。前後の文章も含めて1か所に絞ってください`);
      if (from === to) throw new ToolError("変更がありません");
      const next = normal.replace(from, () => to);
      await this.approve({ action: "edit", path: this.display(input), before: from, after: to }, input);
      await this.resolve(input);
      if (!(await fs.readFile(target)).equals(buffer)) throw new ToolError("確認中にファイルが変更されたため、中止しました");
      const bom = buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf ? "\ufeff" : "";
      await fs.writeFile(target, bom + (crlf ? next.replaceAll("\n", "\r\n") : next));
      return { result: "書き換えました" };
    },

    async move_file({ from, to }) {
      const source = await this.resolve(from);
      const target = await this.resolve(to);
      await fs.lstat(source); // 無ければ ENOENT として候補を返す
      const caseOnly = source !== target && source.toLowerCase() === target.toLowerCase();
      if (await exists(target) && !caseOnly) throw new ToolError("移動先に同じ名前がすでにあります");
      if (source !== target && isInside(source, target)) throw new ToolError("フォルダを自分自身の中へは移動できません");
      await this.approve({ action: "move", path: this.display(from), to: this.display(to) }, from, to);
      await this.resolve(from);
      await this.resolve(to);
      if (await exists(target) && !caseOnly) throw new ToolError("移動先に同じ名前がすでにあります");
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.rename(source, target).catch(async (error) => {
        if (error.code !== "EXDEV") throw error;
        // 別のドライブへは、写し終えてから、元のファイルをごみ箱に移す
        await fs.cp(source, target, { recursive: true, errorOnExist: true, force: false });
        await this.trash(source);
      });
      return { result: "移動しました" };
    },

    async delete_file({ path: input }) {
      const target = await this.resolve(input);
      const stat = await fs.lstat(target);
      let count = null;
      if (stat.isDirectory()) {
        count = 0;
        for await (const item of this.walk(target)) if (item.entry.isFile()) count++;
      }
      await this.approve({ action: "delete", path: this.display(input), isFolder: stat.isDirectory(), count }, input);
      await this.resolve(input);
      await this.trash(target);
      return { result: "ごみ箱に移しました" };
    },
  };

  /** 確認画面に出すパス。「..」などを解決した実際の場所を見せる。 */
  display(input) {
    const { folder, rest } = this.locate(input);
    return this.label(folder, path.resolve(folder.root, rest.trim().replaceAll("\\", "/")));
  }

  /** 作業フォルダの中の場所を、モデルとの間で使うパスにする。 */
  label({ name, root }, full) {
    const relative = path.relative(root, full).replaceAll("\\", "/");
    return this.folders.length > 1 ? [name, relative].filter(Boolean).join("/") : relative;
  }
}
