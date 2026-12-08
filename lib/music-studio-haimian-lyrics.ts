export type HaimianTimedLyrics = {
  lyrics: string;
  anchors: string[];
  timedLineCount: number;
};

const CREDIT_LINE = /^(作词|作曲|编曲|制作人|制作|监制|混音|母带|演唱|和声|录音|出品|发行|词曲|原唱)\s*[:：]/;

export function parseHaimianTimedLyrics(source: string): HaimianTimedLyrics {
  const lines = source.split(/\r?\n/);
  const timed: Array<{ seconds: number; text: string }> = [];
  const plain: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^\[(ar|al|ti|au|by|re|ve|offset):/i.test(line) || CREDIT_LINE.test(line)) continue;
    const matches = [...line.matchAll(/\[(\d{1,2}):(\d{2}(?:\.\d{1,3})?)\]/g)];
    const lyric = line.replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, "").trim();
    if (!lyric || CREDIT_LINE.test(lyric)) continue;
    if (matches.length) {
      for (const match of matches) {
        const seconds = Number(match[1]) * 60 + Number(match[2]);
        if (Number.isFinite(seconds)) timed.push({ seconds, text: lyric });
      }
    } else plain.push(lyric);
  }
  const lyrics = (timed.length ? timed.map((item) => item.text) : plain).join("\n");
  const anchors = timed.filter((item, index) => index % 10 === 0 || index === timed.length - 1)
    .map((item, index) => "第" + (index + 1) + "个时间锚点约" + item.seconds.toFixed(1) + "秒");
  return { lyrics, anchors, timedLineCount: timed.length };
}

export type HaimianReferenceItem = { itemId: string; vid: string; duration: string };

export function extractHaimianReferenceItem(source: string): HaimianReferenceItem {
  let parsed: unknown;
  try { parsed = JSON.parse(source); } catch { throw new Error("导入记录不是有效 JSON，请复制 Network 中的响应正文。"); }
  const visit = (value: unknown, depth = 0): Record<string, unknown> | null => {
    if (!value || typeof value !== "object" || depth > 12) return null;
    if (Array.isArray(value)) {
      for (const item of value) { const found = visit(item, depth + 1); if (found) return found; }
      return null;
    }
    const object = value as Record<string, unknown>;
    if (object.item_id != null && (object.item_type == null || Number(object.item_type) === 4)) return object;
    for (const item of Object.values(object)) { const found = visit(item, depth + 1); if (found) return found; }
    return null;
  };
  const item = visit(parsed);
  if (!item || !/^\d+$/.test(String(item.item_id))) throw new Error("没有找到 item_type=4 的参考歌曲 item_id。请复制上传完成后的响应 JSON。");
  return {
    itemId: String(item.item_id),
    vid: typeof item.vid === "string" ? item.vid : "",
    duration: item.duration == null ? "" : String(item.duration),
  };
}
