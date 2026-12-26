import { ChatWrapper, LlamaText, MistralChatWrapper, SpecialToken, SpecialTokensText } from "node-llama-cpp";

const mark = (name) => new SpecialTokensText(`[${name}]`);
const end = () => new SpecialToken("EOS");

const toolPrompt = (tools) => `使えるツールの一覧:
${JSON.stringify(tools)}

ツールを使うときは、説明や予告を書かず、次の形だけを書く。結果は、次の発言の <tool_response> の中に届く。
<tool_call>{"name": "ツールの名前", "arguments": {…}}</tool_call>
- ファイルの中身や調べた結果は、必ずツールの結果をもとに答える。結果を見ずに、想像で書かない
- ツールが要らない質問や雑談には、ふつうに答える`;

/**
 * Dolphin Mistral 24B Venice Edition 1.2は、付属の形式（[AVAILABLE_TOOLS]）でツールを渡しても呼び出さず、ファイルの中身を作って答える。
 * 指示の中で説明して <tool_call> の形で書かせると、正しく呼び出す。
 */
export class DolphinToolChatWrapper extends MistralChatWrapper {
  wrapperName = "Dolphin tools";

  constructor() {
    super();
    this.settings = {
      ...ChatWrapper.defaultSettings,
      supportsSystemMessages: true,
      functions: {
        call: { optionalPrefixSpace: true, prefix: '<tool_call>{"name": "', paramsPrefix: '", "arguments": ', suffix: LlamaText(["}</tool_call>", end()]), emptyCallParamsPlaceholder: {} },
        result: { prefix: LlamaText([mark("INST"), "<tool_response>"]), suffix: LlamaText(["</tool_response>", mark("/INST")]) },
      },
    };
  }

  generateContextState({ chatHistory, availableFunctions = {} }) {
    const tools = Object.entries(availableFunctions).map(([name, { description, params }]) => ({ name, description, parameters: params }));
    const system = chatHistory.filter((item) => item.type === "system").map((item) => LlamaText.fromJSON(item.text));
    if (tools.length) system.push(LlamaText(toolPrompt(tools)));
    const talk = chatHistory.filter((item) => item.type !== "system");
    const contextText = LlamaText([
      new SpecialToken("BOS"),
      ...(system.length ? [mark("SYSTEM_PROMPT"), LlamaText.joinValues("\n\n", system), mark("/SYSTEM_PROMPT")] : []),
      ...talk.flatMap((item, index) => (item.type === "user" ? [mark("INST"), item.text, mark("/INST")]
        : [this.generateModelResponseText(item.response), index === talk.length - 1 ? "" : end()])),
    ]);
    return { contextText, stopGenerationTriggers: [LlamaText([end()])] };
  }
}
