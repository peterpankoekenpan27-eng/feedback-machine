import OpenAI from "openai";

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

export default async function handler(req, res) {
  try {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    const { prompt } = req.body || {};
    if (typeof prompt !== "string") return res.status(400).json({ error: "Prompt required" });

    const response = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        {
          role: "system",
          content: "You generate 3 short impersonal workplace statements suitable for an agree/disagree vote."
        },
        {
          role: "user",
          content: `
Return ONLY a JSON object with key "suggestions" which is an array of exactly 3 strings.
Each string must be a single impersonal sentence (max 12 words) about workplace environment, teamwork, facilities, or atmosphere.
Do NOT mention or evaluate any specific person. Do NOT include extra text, explanation, or metadata.
User prompt: ${JSON.stringify(prompt)}
          `
        }
      ],
      response_format: { type: "json_object" },
    });

    const raw = response.choices?.[0]?.message?.content;
    if (!raw) throw new Error("No content from AI");
    const data = JSON.parse(raw);

    if (Array.isArray(data.suggestions) && data.suggestions.length === 3) {
      return res.status(200).json({ suggestions: data.suggestions });
    } else {
      throw new Error("Invalid suggestions format from AI");
    }
  } catch (err) {
    console.error("AI suggestions error:", err);
    const fallback = [
      "Employees feel supported with flexible working options.",
      "Team communication helps us achieve our daily goals.",
      "The workplace provides the tools needed for efficient work."
    ];
    return res.status(200).json({ suggestions: fallback });
  }
}