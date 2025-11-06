import OpenAI from "openai";

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

const USE_FAKE_FEEDBACK = process.env.USE_FAKE_FEEDBACK === "true";
const fakeStatement = "Team members feel that collaboration in the workplace could be improved.";

// Simple in-memory cache that can persist across warm invocations.
// Note: serverless instances can be recycled; this is a best-effort cache.
let cachedStatement = "";
let lastFetchAt = 0;
const CACHE_TTL_MS = 1000 * 60 * 5; // 5 minutes

async function fetchStatementFromAI() {
  if (USE_FAKE_FEEDBACK) {
    cachedStatement = fakeStatement;
    lastFetchAt = Date.now();
    console.log("⚠️ Using FAKE statement for development/testing");
    return cachedStatement;
  }

  try {
    const response = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        {
          role: "system",
          content: "You generate a single impersonal workplace statement for feedback voting.",
        },
        {
          role: "user",
          content: `
Return ONLY a JSON object with the key "statement".
"statement" must be a single sentence (max 12 words) about the workplace environment, staff in general, teamwork, facilities, or atmosphere.
It should be an impersonal statement that staff can agree or disagree with (no neutral/ambiguous stance).
Do NOT mention or evaluate any specific individual person.
Do NOT include sentiment analysis, just the statement string. Keep language simple and varied.
          `,
        },
      ],
      response_format: { type: "json_object" },
    });

    const text = response.choices?.[0]?.message?.content;
    if (!text) throw new Error("No content from AI");
    const data = JSON.parse(text);
    if (typeof data.statement === "string" && data.statement.trim().length > 0) {
      cachedStatement = data.statement.trim();
      lastFetchAt = Date.now();
      console.log("✅ Cached new workplace statement");
    }
    return cachedStatement;
  } catch (err) {
    console.error("❌ Failed to fetch statement from AI:", err);
    return cachedStatement || fakeStatement;
  }
}

export default async function handler(req, res) {
  try {
    // If cached and fresh, return immediately
    const now = Date.now();
    if (cachedStatement && (now - lastFetchAt) < CACHE_TTL_MS) {
      // kick off a background refresh (best-effort)
      fetchStatementFromAI().catch(e => console.log("background refresh failed:", e));
      return res.status(200).json({ statement: cachedStatement });
    }

    // otherwise fetch synchronously (cold or stale)
    const stmt = await fetchStatementFromAI();
    res.status(200).json({ statement: stmt });
  } catch (err) {
    console.error("statement handler error:", err);
    res.status(500).json({ error: "Failed to return statement" });
  }
}