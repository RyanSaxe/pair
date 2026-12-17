export const categories = {
  Reactions: {
    "👍": "thumbs up yes agree",
    "👎": "thumbs down no disagree",
    "👀": "eyes look review",
    "🎉": "party celebrate tada",
    "❤️": "red heart love",
    "🔥": "fire hot",
    "👏": "clap applause",
    "💯": "100 hundred perfect",
    "✨": "sparkles shine",
    "🙏": "thanks please pray",
    "🙌": "hooray celebrate hands",
    "🤝": "handshake deal agree",
    "💪": "strong muscle",
    "👌": "ok perfect",
    "🤞": "fingers crossed luck",
    "🫶": "heart hands",
    "⭐": "star favorite",
    "🏆": "trophy win",
    "💜": "purple heart",
    "💚": "green heart",
    "💙": "blue heart",
    "🤍": "white heart",
    "💥": "boom impact",
    "⚡": "lightning fast",
  },
  Status: {
    "✅": "check done yes pass",
    "❌": "cross no fail",
    "❓": "question unclear",
    "❗": "important exclamation",
    "⚠️": "warning caution",
    "🚨": "alert urgent",
    "🟢": "green ready go",
    "🟡": "yellow pending",
    "🔴": "red blocked",
    "🚧": "construction in progress wip",
    "⏳": "hourglass waiting",
    "⏸️": "pause hold",
    "🛑": "stop blocker",
    "🔄": "retry refresh loop",
    "🔜": "soon next",
    "🆕": "new",
    "🆗": "ok approved",
    "☑️": "check box",
    "🎯": "target goal",
    "📌": "pin priority",
    "🔒": "lock private",
    "🔓": "unlock open",
    "💤": "sleep later",
    "🏁": "finish complete",
  },
  "Work / Dev": {
    "🚀": "rocket ship launch deploy",
    "🐛": "bug issue",
    "🛠️": "tools fix build",
    "💡": "idea light bulb",
    "🔍": "search investigate review",
    "🧪": "test experiment",
    "💻": "laptop code dev",
    "📱": "phone mobile",
    "🎨": "art design",
    "📝": "note write docs",
    "📋": "clipboard list",
    "📦": "package release",
    "🔧": "wrench repair",
    "⚙️": "gear settings config",
    "🧹": "broom cleanup",
    "🧩": "puzzle piece",
    "📈": "chart growth up",
    "📉": "chart down",
    "🔗": "link",
    "💬": "comment discuss",
    "📣": "announcement",
    "🗓️": "calendar schedule",
    "🧠": "brain smart",
    "☕": "coffee break",
  },
  Faces: {
    "😀": "grin happy",
    "😊": "smile blush",
    "😂": "laugh tears joy",
    "🤣": "rolling laugh lol",
    "😍": "heart eyes love",
    "🥳": "party celebrate",
    "🤔": "thinking consider",
    "🧐": "monocle curious review",
    "😅": "sweat nervous",
    "😬": "grimace awkward",
    "😮": "wow surprise",
    "🤯": "mind blown",
    "😉": "wink",
    "😎": "cool sunglasses",
    "🥰": "love hearts",
    "🤩": "star struck",
    "😢": "sad tear",
    "😭": "cry sob",
    "🙃": "upside down",
    "😐": "neutral",
    "😕": "confused",
    "😱": "shock scream",
    "😴": "sleep tired",
    "🤦": "facepalm",
  },
};

const defaults = ["👍", "👀", "🎉", "❓", "❤️", "🔥"];
const recentKey = "pair-overlay:recent-emojis";
const catalog = new Set(Object.values(categories).flatMap(Object.keys));

export function recentEmojis(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(recentKey) ?? "[]");
    if (Array.isArray(saved)) {
      const valid = saved.filter(
        (value): value is string =>
          typeof value === "string" && catalog.has(value),
      );
      return [...new Set([...valid, ...defaults])].slice(0, defaults.length);
    }
  } catch {
    // Storage may be disabled or contain malformed JSON on the host page.
  }
  return defaults;
}

export function rememberEmoji(emoji: string): void {
  const recent = recentEmojis().filter((item) => item !== emoji);
  try {
    localStorage.setItem(
      recentKey,
      JSON.stringify([emoji, ...recent].slice(0, defaults.length)),
    );
  } catch {
    // Reactions still work when the browser blocks storage.
  }
}
