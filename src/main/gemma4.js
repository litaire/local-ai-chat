import { Gemma4ChatWrapper, LlamaText, SpecialTokensText } from "node-llama-cpp";

const quote = () => new SpecialTokensText('<|"|>');
const string = (value) => [quote(), String(value), quote()];

/** Gemma 4 公式テンプレートの値の書き方。文字列は専用の記号で囲む。 */
function format(value) {
  if (value === null || value === undefined) return ["null"];
  if (typeof value === "string") return string(value);
  if (Array.isArray(value)) return ["[", ...value.flatMap((item, i) => [i ? "," : "", ...format(item)]), "]"];
  if (typeof value === "object") return ["{", ...entries(value), "}"];
  return [String(value)];
}

const entries = (object) => Object.entries(object).filter(([, value]) => value !== undefined)
  .flatMap(([key, value], i) => [`${i ? "," : ""}${key}:`, ...format(value)]);

/**
 * node-llama-cpp の Gemma 4 対応は、ツールの説明と結果を独自のJSON形式で渡す。
 * モデルが学習した形式と違うため、同じ操作の繰り返しや記号の混入が起きる。ここで公式の形式に直す。
 */
/** Gemma 4は、検索語や覚える内容の後ろに制御用の文字列（例: }}<tool_call|>）を続けて書くことがある。それ以降を取り除く。 */
export function cleanQuery(params) {
  const key = ["query", "text"].find((name) => typeof params?.[name] === "string");
  if (!key) return params;
  return { ...params, [key]: params[key].replace(/["}\s]*<\|?(?:tool_call|tool_response|channel|turn|")\|?>[\s\S]*$/, "") };
}

export class Gemma4ToolChatWrapper extends Gemma4ChatWrapper {
  generateAvailableFunctionsSystemText(functions) {
    return LlamaText(Object.entries(functions).flatMap(([name, { description, params }]) => {
      const properties = Object.fromEntries(Object.entries(params.properties)
        .map(([key, p]) => [key, { description: p.description, ...(p.enum && { enum: p.enum }), type: p.type.toUpperCase() }]));
      return [
        new SpecialTokensText("<|tool>"), `declaration:${name}`,
        ...format({ description, parameters: { properties, required: Object.keys(properties), type: "OBJECT" } }),
        new SpecialTokensText("<tool|>"),
      ];
    }));
  }

  generateFunctionCallResult(name, _params, result) {
    const value = result !== null && typeof result === "object" && !Array.isArray(result) ? result : { value: result };
    return LlamaText([new SpecialTokensText("<|tool_response>"), `response:${name}`, ...format(value), new SpecialTokensText("<tool_response|>")]);
  }
}
