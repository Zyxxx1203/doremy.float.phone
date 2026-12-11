export type HaimianConfig = {
  cookie: string;
  voiceId: string;
  itemId: string;
  referenceVid: string;
  referenceDuration: string;
};

export type HaimianTaskResult = {
  status?: number;
  payload?: string | Record<string, unknown>;
  [key: string]: unknown;
};

async function callProxy<T>(cookie: string, action: string, fields: Record<string, unknown> = {}): Promise<T> {
  const normalizedCookie = cookie.trim().replace(/^cookie:\s*/i, "").replace(/[\r\n]+/g, "");
  if (!normalizedCookie) throw new Error("请先填写海绵音乐 Cookie。");
  if (normalizedCookie.length > 24000) throw new Error("Cookie 长度异常，请重新复制完整 Cookie。");
  const response = await fetch("/api/music/haimian", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({ cookie: normalizedCookie, action, ...fields }),
  });
  const result = await response.json().catch(() => ({})) as { ok?: boolean; data?: T; error?: string };
  if (!response.ok || !result.ok) throw new Error(result.error || `海绵音乐请求失败（HTTP ${response.status}）。`);
  return result.data as T;
}

export function getHaimianVoiceInfo(cookie: string, voiceId: string) {
  if (!/^\d+$/.test(voiceId.trim())) throw new Error("音色 ID 应为数字，请检查是否复制完整。");
  return callProxy<Record<string, unknown>>(cookie, "voice-info", { voiceId: voiceId.trim() });
}

export function submitHaimianCover(input: {
  cookie: string;
  voiceId: string;
  itemId: string;
  referenceVid?: string;
  duration?: number;
  title: string;
  lyrics: string;
  prompt: string;
}) {
  const voiceId = Number(input.voiceId.trim());
  const itemId = input.itemId.trim();
  if (!Number.isSafeInteger(voiceId) || voiceId <= 0) throw new Error("海绵音色 ID 必须是有效数字。");
  if (!/^\d+$/.test(itemId)) throw new Error("参考歌曲 item_id 必须是数字。");
  if (!input.lyrics.trim()) throw new Error("请先准备歌词。");
  const item: Record<string, unknown> = { item_id: itemId, item_type: 4 };
  if (input.referenceVid?.trim()) item.vid = input.referenceVid.trim();
  if (Number.isFinite(input.duration) && Number(input.duration) > 0) item.duration = Number(input.duration);
  return callProxy<{ data?: { task_id?: string; song_id?: string; tasks?: Array<{ task_id?: string; song_id?: string }>; deducted_credit?: number; total_balance?: number } }>(
    input.cookie,
    "submit-cover",
    {
      payload: {
        prompt: input.prompt,
        lyrics: input.lyrics,
        is_original_prompt: false,
        voice_id: voiceId,
        task_type: 1,
        source_item: [{ item }],
        biz_type: 7,
        batch_size: 1,
        title: input.title || "角色翻唱",
      },
    },
  );
}

export function submitHaimianOriginal(input: {
  cookie: string;
  voiceId: string;
  title: string;
  lyrics: string;
  prompt: string;
}) {
  const voiceId = Number(input.voiceId.trim());
  if (!Number.isSafeInteger(voiceId) || voiceId <= 0) throw new Error("海绵音色 ID 必须是有效数字。");
  if (!input.lyrics.trim()) throw new Error("请先准备原创歌词。");
  if (!input.prompt.trim()) throw new Error("请先准备原创歌曲描述。");
  return callProxy<{ data?: { task_id?: string; song_id?: string; tasks?: Array<{ task_id?: string; song_id?: string }>; deducted_credit?: number; total_balance?: number } }>(
    input.cookie,
    "submit-original",
    {
      payload: {
        prompt: input.prompt,
        lyrics: input.lyrics,
        is_original_prompt: false,
        voice_id: voiceId,
        task_type: 1,
        biz_type: 7,
        batch_size: 1,
        title: input.title || "角色原创歌曲",
      },
    },
  );
}

export function getHaimianTask(cookie: string, taskId: string) {
  if (!taskId.trim()) throw new Error("缺少翻唱任务 ID。");
  return callProxy<{ data?: HaimianTaskResult }>(cookie, "task", { taskId: taskId.trim() });
}

export async function getHaimianSongUrl(cookie: string, vid: string): Promise<string> {
  if (!vid.trim()) throw new Error("任务已完成，但没有返回成品 vid。");
  const result = await callProxy<{ data?: { video_urls?: Record<string, { origin_video_url?: string }> } }>(
    cookie,
    "video-url",
    { payload: { vid: [vid], format_type: 1 } },
  );
  const url = result.data?.video_urls?.[vid]?.origin_video_url;
  if (!url || !/^https:\/\//i.test(url)) throw new Error("海绵音乐没有返回可用的成品下载地址。");
  return url;
}

export function readHaimianSourceVid(task: HaimianTaskResult): string {
  const root: unknown = { ...task, payload: typeof task.payload === "string"
    ? (() => { try { return JSON.parse(task.payload as string); } catch { return task.payload; } })()
    : task.payload };
  const visit = (value: unknown, depth = 0): string => {
    if (!value || typeof value !== "object" || depth > 10) return "";
    if (Array.isArray(value)) {
      for (const item of value) { const found = visit(item, depth + 1); if (found) return found; }
      return "";
    }
    const object = value as Record<string, unknown>;
    if (typeof object.source_vid === "string" && object.source_vid.trim()) return object.source_vid.trim();
    for (const nested of Object.values(object)) { const found = visit(nested, depth + 1); if (found) return found; }
    return "";
  };
  return visit(root);
}

export function readHaimianTaskPayload(task: HaimianTaskResult): Record<string, unknown> {
  if (task.payload && typeof task.payload === "object") return task.payload as Record<string, unknown>;
  if (typeof task.payload === "string") {
    try { return JSON.parse(task.payload) as Record<string, unknown>; } catch { return {}; }
  }
  return {};
}
