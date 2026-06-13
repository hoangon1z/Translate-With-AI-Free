export type OllamaOptions = {
  model: string;
  sourceLanguage: string;
  targetLanguage: string;
  text: string;
  style?: "standard" | "harvard";
  signal?: AbortSignal;
  onToken?: (token: string) => void;
};

const OLLAMA_URL = "http://127.0.0.1:11434/api/generate";

export async function translateWithOllamaStream({
  model,
  sourceLanguage,
  targetLanguage,
  text,
  style = "standard",
  signal,
  onToken
}: OllamaOptions): Promise<string> {
  const styleInstruction =
    style === "harvard"
      ? [
          "Use a polished Harvard-level academic style.",
          "Prefer formal, precise, natural phrasing suitable for essays, research papers, and university submissions.",
          "Preserve meaning, technical terms, citations, names, numbers, and line breaks.",
          "Avoid casual wording, slang, overstatement, and unnecessary explanation."
        ].join("\n")
      : "Use clear, natural wording.";

  const prompt = [
    `Translate from ${sourceLanguage} to ${targetLanguage}.`,
    styleInstruction,
    "Only output the final translation. Do not explain or add notes.",
    "",
    text
  ].join("\n");

  const response = await fetch(OLLAMA_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      prompt,
      stream: true,
      keep_alive: "10m",
      options: {
        temperature: 0,
        num_predict: 256,
        num_ctx: 2048
      }
    }),
    signal
  });

  if (!response.ok) {
    throw new Error(`Ollama returned ${response.status}`);
  }

  if (!response.body) {
    throw new Error("Ollama did not return a stream");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let translated = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (!line.trim()) continue;

      const chunk = JSON.parse(line) as {
        response?: string;
        done?: boolean;
        error?: string;
      };

      if (chunk.error) {
        throw new Error(chunk.error);
      }

      if (chunk.response) {
        translated += chunk.response;
        onToken?.(chunk.response);
      }

      if (chunk.done) {
        return translated.trim();
      }
    }
  }

  return translated.trim();
}
