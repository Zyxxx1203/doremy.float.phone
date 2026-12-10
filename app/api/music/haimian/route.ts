import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BASE = "https://www.haimian.com";
const COMMON_QUERY = "app_name=goat&aid=588628&app_id=588628&app_version=1.0.0.1685&channel=online&device_platform=web&region=CN&language=zh";

type RequestBody = {
  cookie?: string;
  action?: string;
  voiceId?: string;
  taskId?: string;
  payload?: Record<string, unknown>;
};

function jsonError(message: string, status = 400) {
  return NextResponse.json({ ok: false, error: message }, { status });
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (origin && host) {
    try {
      if (new URL(origin).host !== host) return jsonError("拒绝跨站请求。", 403);
    } catch {
      return jsonError("请求来源无效。", 403);
    }
  }
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(contentLength) && contentLength > 160_000) return jsonError("请求内容过大。", 413);
  let body: RequestBody;
  try {
    const rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).byteLength > 160_000) return jsonError("请求内容过大。", 413);
    body = JSON.parse(rawBody) as RequestBody;
  } catch {
    return jsonError("请求内容不是有效 JSON。");
  }

  const cookie = String(body.cookie || "").trim().replace(/^cookie:\s*/i, "").replace(/[\r\n]+/g, "");
  if (!cookie) return jsonError("缺少海绵音乐 Cookie。");
  if (cookie.length > 24000 || /[\r\n]/.test(cookie)) return jsonError("Cookie 格式或长度异常。");

  let path = "";
  let method: "GET" | "POST" = "GET";
  let requestPayload: Record<string, unknown> | undefined;

  switch (body.action) {
    case "voice-info":
      if (!/^\d+$/.test(String(body.voiceId || ""))) return jsonError("音色 ID 格式不正确。");
      path = `/jd/api/v1/generate/voice/info/${body.voiceId}`;
      break;
    case "task":
      if (!/^[\w-]{1,160}$/.test(String(body.taskId || ""))) return jsonError("任务 ID 格式不正确。");
      path = `/jd/api/v1/generate/task/${body.taskId}`;
      break;
    case "submit-original":
      if (!body.payload || body.payload.biz_type !== 7 || body.payload.task_type !== 1) {
        return jsonError("原创歌曲参数不完整：必须包含 biz_type=7 和 task_type=1。");
      }
      if ("source_item" in body.payload) return jsonError("原创歌曲不能携带 source_item，避免误走翻唱流程。");
      if (!Number.isSafeInteger(body.payload.voice_id) || Number(body.payload.voice_id) <= 0) return jsonError("voice_id 必须是正整数。");
      if (typeof body.payload.lyrics !== "string" || !body.payload.lyrics.trim() || body.payload.lyrics.length > 24000) return jsonError("原创歌词不能为空，且不能超过 24000 字符。");
      if (typeof body.payload.prompt !== "string" || !body.payload.prompt.trim() || body.payload.prompt.length > 8000) return jsonError("原创歌曲描述不能为空，且不能超过 8000 字符。");
      if (typeof body.payload.title !== "string" || !body.payload.title.trim() || body.payload.title.length > 120) return jsonError("歌曲标题不能为空，且不能超过 120 字符。");
      if (body.payload.is_original_prompt !== false) return jsonError("原创模式必须明确使用自定义创作描述。");
      method = "POST";
      path = "/jd/api/v1/generate/music";
      requestPayload = body.payload;
      break;
    case "submit-cover":
      if (!body.payload || body.payload.biz_type !== 7 || body.payload.task_type !== 1 || !Array.isArray(body.payload.source_item)) {
        return jsonError("翻唱参数不完整：必须包含 biz_type=7、task_type=1 和 source_item 数组。");
      }
      if (!Number.isSafeInteger(body.payload.voice_id) || Number(body.payload.voice_id) <= 0) return jsonError("voice_id 必须是正整数。");
      if (typeof body.payload.lyrics !== "string" || !body.payload.lyrics.trim() || body.payload.lyrics.length > 24000) return jsonError("歌词不能为空，且不能超过 24000 字符。");
      if (typeof body.payload.prompt !== "string" || body.payload.prompt.length > 8000) return jsonError("演唱提示词不能超过 8000 字符。");
      if (typeof body.payload.title !== "string" || body.payload.title.length > 120) return jsonError("歌曲标题不能超过 120 字符。");
      if (body.payload.source_item.length !== 1 || !body.payload.source_item[0] || typeof body.payload.source_item[0] !== "object") return jsonError("参考歌曲信息不正确。");
      const sourceItem = body.payload.source_item[0] as { item?: { item_id?: string | number; item_type?: number } };
      if (sourceItem.item?.item_type !== 4 || !/^\d+$/.test(String(sourceItem.item?.item_id || ""))) return jsonError("参考歌曲 item_id 或 item_type 不正确。");
      method = "POST";
      path = "/jd/api/v1/generate/music";
      requestPayload = body.payload;
      break;
    case "video-url":
      if (!body.payload || !Array.isArray(body.payload.vid) || body.payload.vid.length !== 1 || body.payload.format_type !== 1) {
        return jsonError("成品下载参数不正确。");
      }
      method = "POST";
      path = "/jd/api/v1/video/video_urls/get";
      requestPayload = body.payload;
      break;
    default:
      return jsonError("不支持的海绵音乐操作。");
  }

  try {
    const upstream = await fetch(`${BASE}${path}?${COMMON_QUERY}`, {
      method,
      headers: {
        Cookie: cookie,
        "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36",
        ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
      },
      ...(requestPayload ? { body: JSON.stringify(requestPayload) } : {}),
      cache: "no-store",
      signal: AbortSignal.timeout(30000),
    });
    const raw = await upstream.text();
    let data: unknown;
    try { data = JSON.parse(raw); } catch { data = { raw: raw.slice(0, 1200) }; }
    if (!upstream.ok) {
      return NextResponse.json({ ok: false, error: `海绵音乐返回 HTTP ${upstream.status}。`, data }, { status: 502 });
    }
    const result = data as { status_code?: number; status_info?: { status_msg?: string } };
    if (typeof result.status_code === "number" && result.status_code !== 0) {
      return NextResponse.json({
        ok: false,
        error: result.status_info?.status_msg || `海绵音乐业务错误（${result.status_code}）。`,
        data,
      }, { status: 502 });
    }
    return NextResponse.json({ ok: true, data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "连接海绵音乐失败。";
    return jsonError(message.includes("timeout") ? "海绵音乐请求超时，请稍后重试。" : `连接海绵音乐失败：${message}`, 502);
  }
}
