import OpenAI from "openai";

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

export default async function handler(req, res) {
  try {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

    const { transcript } = req.body || {};
    if (!transcript || typeof transcript !== "string") {
      return res.status(400).json({ error: "Transcript required" });
    }

    // Clear, explicit prompt: return ONLY {"sentiment":"agree" | "disagree"}
    const response = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        {
          role: "system",
          content: "You are a classifier that labels short workplace feedback as either 'agree' or 'disagree' with a presented statement.",
        },
        {
          role: "user",
          content: `Classify the following user feedback into a single JSON object with one key "sentiment" whose value is either "agree" or "disagree". Return ONLY that JSON object and nothing else.\n\nFeedback: ${JSON.stringify(transcript)}`
        }
      ],
      response_format: { type: "json_object" }
    });

    const raw = response.choices?.[0]?.message?.content;
    if (!raw) throw new Error("No content from AI");
    const data = JSON.parse(raw);

    if (!data || typeof data.sentiment !== "string") {
      console.error("Invalid AI shape:", raw);
      return res.status(502).json({ error: "Invalid AI response" });
    }
    const normalized = data.sentiment.trim().toLowerCase();
    if (normalized !== "agree" && normalized !== "disagree") {
      console.error("Unexpected sentiment value:", data.sentiment);
      return res.status(502).json({ error: "Invalid sentiment value" });
    }

    return res.status(200).json({ sentiment: normalized });
  } catch (err) {
    console.error("analyze-sentiment handler error:", err);
    return res.status(500).json({ error: "Failed to analyze sentiment" });
  }
}