import { NextResponse } from "next/server";
import { buildRbtiMeta, parseQuestionnaireHtml } from "@/lib/questionnaire";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 2_000_000;
const TIMEOUT_MS = 18_000;

function blockedHost(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host) return true;
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
    if (host === "::1" || host === "0.0.0.0") return true;
    if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true;
    const private172 = host.match(/^172\.(\d{1,3})\./);
    if (private172) {
        const second = Number(private172[1]);
        if (second >= 16 && second <= 31) return true;
    }
    return false;
}

export async function POST(request: Request) {
    let body: { url?: unknown };
    try {
        body = await request.json();
    } catch {
        return NextResponse.json({ ok: false, error: "请求格式无效" }, { status: 400 });
    }
    const rawUrl = String(body.url || "").trim();
    let url: URL;
    try {
        url = new URL(rawUrl);
    } catch {
        return NextResponse.json({ ok: false, error: "链接格式不正确" }, { status: 400 });
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        return NextResponse.json({ ok: false, error: "只支持 http/https 链接" }, { status: 400 });
    }
    if (blockedHost(url.hostname)) {
        return NextResponse.json({ ok: false, error: "不支持读取内网或本机地址" }, { status: 400 });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
        const response = await fetch(url.toString(), {
            redirect: "follow",
            signal: controller.signal,
            headers: {
                "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36",
                "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
                "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
            },
        });
        if (!response.ok) {
            return NextResponse.json({ ok: false, error: "页面读取失败（HTTP " + response.status + "）" }, { status: 502 });
        }
        if (response.url && blockedHost(new URL(response.url).hostname)) {
            return NextResponse.json({ ok: false, error: "页面跳转到了内网地址，已拒绝" }, { status: 400 });
        }
        const contentType = (response.headers.get("content-type") || "").toLowerCase();
        if (contentType && !/text\/html|application\/xhtml|text\/plain/.test(contentType)) {
            return NextResponse.json({ ok: false, error: "这个链接不是网页（" + contentType.slice(0, 60) + "）" }, { status: 415 });
        }
        const declared = Number(response.headers.get("content-length") || 0);
        if (declared > MAX_BYTES) {
            return NextResponse.json({ ok: false, error: "页面太大，无法解析" }, { status: 413 });
        }
        const buffer = await response.arrayBuffer();
        if (buffer.byteLength > MAX_BYTES) {
            return NextResponse.json({ ok: false, error: "页面太大，无法解析" }, { status: 413 });
        }
        const html = new TextDecoder("utf-8").decode(buffer);
        const resolvedUrl = response.url || url.toString();
        // 红楼梦测试：题目/选项在 zh-CN.json，页面本身只有 JS；单独适配，能拿到 24 题和档位结果。
        if (/rbti\.com\.cn$/i.test(url.hostname) || /quiz_dimension1_name|quiz_q1_option1/.test(html)) {
            const origin = new URL(resolvedUrl).origin;
            const localeResponse = await fetch(origin + "/zh-CN.json", {
                signal: AbortSignal.timeout(8000),
                headers: { "User-Agent": "Mozilla/5.0", "Accept": "application/json" },
            }).catch(() => null);
            if (localeResponse?.ok) {
                const translations = await localeResponse.json().catch(() => null) as Record<string, unknown> | null;
                const rbti = translations ? buildRbtiMeta({ html, translations, origin }) : null;
                if (rbti) {
                    return NextResponse.json({
                        ok: true,
                        url: resolvedUrl,
                        meta: rbti,
                        hasStructuredQuestions: true,
                    });
                }
            }
        }
        const meta = parseQuestionnaireHtml(html);
        return NextResponse.json({
            ok: true,
            url: resolvedUrl,
            meta,
            hasStructuredQuestions: meta.questions.length > 0,
        });
    } catch (error) {
        const message = error instanceof Error && error.name === "AbortError"
            ? "页面读取超时，请稍后重试"
            : "页面读取失败：" + (error instanceof Error ? error.message : String(error));
        return NextResponse.json({ ok: false, error: message.slice(0, 200) }, { status: 502 });
    } finally {
        clearTimeout(timer);
    }
}
