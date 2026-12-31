// OpenAI Responses 格式（例如 Meta：POST https://api.meta.ai/v1/responses）的共用請求本文與回答解析。
// 給 llm.mjs（判斷、看圖、聊天）和 ai-summary.mjs（/ai整理）共用，兩邊送的格式一樣。
//
// 12/18（維護者「順便查一下 Meta 為什麼會回空白答案」）：Meta 的 muse 模型都是推理模型，預設推理檔位很高
// （muse-wonder-1.0＝max、muse-spark-1.3＝high）。推理用的字數也算在 max_output_tokens 裡，內容一長就在推理階段
// 把上限用完，回應只剩 reasoning、沒有答案（status: incomplete，incomplete_details.reason: max_output_tokens）。
// 設定節點加 effort（low／medium／high…）就會送 reasoning.effort 壓低推理量；沒設就照模型預設。

/** 組 Responses API 的請求本文；content 是 input_text／input_image 陣列。 */
export function responsesBody(llm, system, content, maxTokens) {
  const limit = llm.maxTokens ?? maxTokens;
  return {
    model: llm.model,
    instructions: system,
    input: [{ role: "user", content }],
    stream: false,
    ...(limit ? { max_output_tokens: limit } : {}),
    ...(llm.effort ? { reasoning: { effort: llm.effort } } : {}),
  };
}

/**
 * 取出回答文字。沒有文字時 text 為 undefined，emptyReason 說明原因（只有狀態，不含內容）：
 * incomplete:max_output_tokens（推理用完字數上限）、incomplete:content_filter、refusal、status:failed、no-text。
 */
export function responsesText(data) {
  const parts = (data?.output ?? []).filter((item) => item?.type === "message").flatMap((item) => item.content ?? []);
  const direct = typeof data?.output_text === "string" ? data.output_text : "";
  const text = direct.trim() ? direct : parts.filter((part) => part?.type === "output_text").map((part) => part.text).join("\n");
  if (text.trim()) return { text, emptyReason: undefined };
  const emptyReason = data?.status === "incomplete" ? `incomplete:${data?.incomplete_details?.reason ?? "unknown"}`
    : parts.some((part) => part?.type === "refusal") ? "refusal"
    : data?.status && data.status !== "completed" ? `status:${data.status}`
    : "no-text";
  return { text: undefined, emptyReason };
}
