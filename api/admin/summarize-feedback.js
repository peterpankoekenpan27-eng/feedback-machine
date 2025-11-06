import OpenAI from "openai";

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

export default async function handler(req, res) {
  try {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

    const { agg, top } = req.body || {};
    if (!agg || typeof agg.right === "undefined" || typeof agg.left === "undefined") {
      return res.status(400).json({ error: "agg (aggregated counters) required" });
    }

    const topSnippet = Array.isArray(top) && top.length
      ? top.slice(0, 10).map((t, i) => `${i+1}. "${t.text}" — ${t.total} votes (agree: ${t.right}, disagree: ${t.left})`).join("\n")
      : "No detailed statement data available.";

    const systemPrompt = `
You are an assistant that concisely summarizes workplace feedback for staff review.
Return ONLY a JSON object with two keys:
- "summary": a short 2-4 sentence paragraph that highlights the main themes and sentiment (no internal metadata).
- "recommendations": an array of 1-4 short actionable recommendations (each 6-18 words).
Do not include any other text.
    `;

    const userPrompt = `
Aggregated counters:
Agree: ${agg.right}
Disagree: ${agg.left}

Top statements (most voted):
${topSnippet}

Produce a short summary (2-4 sentences) and 1-4 short actionable recommendations suitable for staff. Return ONLY a JSON object.
    `;

    const response = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      response_format: { type: "json_object" },
    });

    const raw = response.choices?.[0]?.message?.content;
    if (!raw) throw new Error("No content from AI");
    const data = JSON.parse(raw);

    const summary = typeof data.summary === "string" ? data.summary : "";
    const recommendations = Array.isArray(data.recommendations) ? data.recommendations : [];

    return res.status(200).json({ summary, recommendations });
  } catch (err) {
    console.error("AI summary error:", err);
    const total = (req.body?.agg?.right || 0) + (req.body?.agg?.left || 0);
    const sentiment = (req.body?.agg?.right || 0) >= (req.body?.agg?.left || 0) ? "generally positive" : "leaning negative";
    const fallbackSummary = `Based on ${total} votes, staff sentiment is ${sentiment}. The top topics indicate recurring concerns or praises that staff raise most often.`;
    const fallbackRecs = ["Review the top-voted statements and prioritize addressing recurring concerns."];
    return res.status(200).json({ summary: fallbackSummary, recommendations: fallbackRecs });
  }
}