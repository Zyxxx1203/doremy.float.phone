"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ClipboardList, Loader2, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { PageShell } from "@/components/ui/page-shell";
import { loadCharacters } from "@/lib/character-storage";
import type { Character } from "@/lib/character-types";
import { simpleLLMCall } from "@/lib/api-helpers";
import { loadApiConfigs, resolveAuxiliaryApiConfig } from "@/lib/settings-storage";
import { scoreQuestionnaire, parseQuestionnaireHtml, type QuestionnaireInterpretation, type QuestionnaireMeta, type QuestionnaireQuestion } from "@/lib/questionnaire";
import { interpretQuestionnaire } from "@/lib/questionnaire-ai";
import { shellFetchUrl } from "@/lib/shell-http";
import { isShellSurveyAvailable, shellSurveyAgent } from "@/lib/shell-survey";
import {
    deleteQuestionnaireRecord,
    loadQuestionnaireRecords,
    saveQuestionnaireRecord,
    type QuestionnaireAnswer,
    type QuestionnaireRecord,
} from "@/lib/questionnaire-storage";

function parseJsonLoose(raw: string): unknown {
    const first = raw.indexOf("{");
    const last = raw.lastIndexOf("}");
    if (first < 0 || last <= first) return null;
    try {
        return JSON.parse(raw.slice(first, last + 1));
    } catch {
        return null;
    }
}

function normalizeQuestions(items: unknown): QuestionnaireQuestion[] {
    if (!Array.isArray(items)) return [];
    const out: QuestionnaireQuestion[] = [];
    for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const row = item as { q?: unknown; question?: unknown; options?: unknown };
        const question = String(row.q ?? row.question ?? "").trim();
        const rawOptions = Array.isArray(row.options) ? row.options : [];
        const options = rawOptions.map(option => {
            if (typeof option === "string") return { key: "", label: option.trim() };
            if (option && typeof option === "object") {
                const opt = option as { k?: unknown; key?: unknown; t?: unknown; label?: unknown; text?: unknown };
                return {
                    key: String(opt.k ?? opt.key ?? "").trim(),
                    label: String(opt.t ?? opt.label ?? opt.text ?? "").trim(),
                };
            }
            return { key: "", label: "" };
        }).filter(option => option.label);
        if (question && options.length >= 2) out.push({ question, options });
    }
    return out;
}

function stamp(value: string): string {
    return new Date(value).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function QuestionnaireApp({ onClose }: { onClose: () => void }) {
    const [characters] = useState<Character[]>(() => loadCharacters());
    const [characterId, setCharacterId] = useState(() => loadCharacters()[0]?.id || "");
    const [url, setUrl] = useState("");
    const [parsing, setParsing] = useState(false);
    const [meta, setMeta] = useState<QuestionnaireMeta | null>(null);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");
    const [record, setRecord] = useState<QuestionnaireRecord | null>(null);
    const [history, setHistory] = useState<QuestionnaireRecord[]>(() => loadQuestionnaireRecords());
    const [tab, setTab] = useState<"run" | "history">("run");
    const [manualText, setManualText] = useState("");
    const [manualBusy, setManualBusy] = useState(false);
    const [officialBusy, setOfficialBusy] = useState(false);
    const [progress, setProgress] = useState<{ value: number; label: string } | null>(null);
    const [elapsed, setElapsed] = useState(0);

    useEffect(() => {
        if (!progress) { setElapsed(0); return; }
        const startedAt = Date.now();
        const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000);
        return () => window.clearInterval(timer);
    }, [progress]);

    const markProgress = (value: number, label: string) => setProgress({ value: Math.max(0, Math.min(100, value)), label });
    const finishProgress = () => {
        markProgress(100, "完成");
        window.setTimeout(() => setProgress(null), 900);
    };

    const selectedCharacter = useMemo(
        () => characters.find(character => character.id === characterId) || characters[0] || null,
        [characters, characterId],
    );

    useEffect(() => {
        const refresh = () => setHistory(loadQuestionnaireRecords());
        window.addEventListener("questionnaire-updated", refresh);
        return () => window.removeEventListener("questionnaire-updated", refresh);
    }, []);

    const parseLink = async () => {
        const link = url.trim();
        if (!link) { setNotice("先粘贴一个问卷链接。"); return; }
        setParsing(true); setNotice(""); setMeta(null); setRecord(null);
        markProgress(6, "正在读取链接");
        try {
            type ParsePayload = { ok?: boolean; error?: string; url?: string; meta?: QuestionnaireMeta };
            let data: ParsePayload | null = null;
            let failure = "";
            try {
                const response = await fetch("/api/questionnaire/parse", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ url: link }),
                });
                data = await response.json().catch(() => ({})) as ParsePayload;
                if (!data?.ok || !data?.meta) failure = data?.error || "页面解析失败";
            } catch (error) {
                failure = error instanceof Error ? error.message : String(error);
            }
            if (!data?.ok || !data?.meta) {
                // 站点服务器可能被目标站限流（例如 429）；APK 里改用手机自己的网络再取一次。
                setNotice("站点读取失败，正在用手机网络重试…");
                markProgress(32, "手机网络重试");
                await new Promise(resolve => setTimeout(resolve, 60));
                const shell = shellFetchUrl(link);
                if (shell?.ok && shell.body) {
                    const meta = parseQuestionnaireHtml(shell.body);
                    data = { ok: true, url: link, meta };
                } else if (shell && !shell.ok) {
                    failure = (failure ? failure + "；" : "") + "手机直连也失败：" + (shell.error || ("HTTP " + (shell.status || "?")));
                }
            }
            // 静态页面读不到题目（纯 JS 渲染 / 需要点开始 / 需要登录）→ 用隐藏浏览器逐页收集。
            if ((!data?.ok || !data.meta || !data.meta.questions.length) && isShellSurveyAvailable()) {
                setNotice("正在用手机浏览器打开页面，自动点「开始」并逐页收集题目…");
                markProgress(45, "手机浏览器逐页读取题目");
                await new Promise(resolve => setTimeout(resolve, 80));
                const rendered = await shellSurveyAgent(
                    link,
                    "extract",
                    [],
                    progressInfo => {
                        const page = Number(progressInfo.page) || 0;
                        if (page > 0) markProgress(Math.min(85, 20 + page * 2), "已读取第 " + page + " 页题目");
                    },
                );
                if (rendered?.ok && rendered.text) {
                    const base = data?.meta;
                    const structured: QuestionnaireQuestion[] = (rendered.questions || [])
                        .filter(item => item && item.question && Array.isArray(item.options) && item.options.length >= 2)
                        .map(item => ({
                            question: item.question,
                            options: item.options.map(label => ({ key: "", label: String(label) })),
                        }));
                    data = {
                        ok: true,
                        url: rendered.url || link,
                        meta: {
                            title: rendered.title || base?.title || "问卷",
                            questions: base?.questions?.length ? base.questions : structured,
                            dimensions: base?.dimensions || [],
                            order: base?.order || [],
                            base: base?.base ?? 3,
                            spill: base?.spill || {},
                            pairs: base?.pairs || {},
                            fallbackText: rendered.text,
                        },
                    };
                } else if (rendered && !rendered.ok) {
                    failure = (failure ? failure + "；" : "") + "手机浏览器提取失败：" + (rendered.error || "未知错误");
                }
            }
            if (!data?.ok || !data.meta) throw new Error(failure || "页面解析失败");
            markProgress(65, "正在整理题目和选项");
            let next = data.meta;
            if (!next.questions.length && next.fallbackText) {
                setNotice("页面没有内嵌题库，正在让模型从正文里提取题目…");
                markProgress(72, "模型提取题目中");
                const extracted = await extractQuestionsFromText(next.fallbackText, next.title);
                if (extracted.length) {
                    next = { ...next, questions: extracted };
                }
            }
            setUrl(data.url || link);
            setMeta(next);
            if (!next.questions.length) {
                setNotice("没有读到题目。可能要先在页面里点「开始」或登录；可以换个公开链接，或手动把题目发给我。");
            } else {
                setNotice("读到 " + next.questions.length + " 道题" + (next.dimensions.length ? " · " + next.dimensions.length + " 个维度" : "") + "。选好角色就可以让 TA 作答。");
            }
            finishProgress();
        } catch (error) {
            setProgress(null);
            setNotice(error instanceof Error ? error.message : String(error));
        } finally {
            setParsing(false);
        }
    };

    const extractQuestionsFromText = async (text: string, title: string): Promise<QuestionnaireQuestion[]> => {
        const config = resolveAuxiliaryApiConfig("qaApiConfigId") ?? loadApiConfigs()[0];
        if (!config) return [];
        const prompt = [
            "下面是一个网页的可见文本。请提取其中的问卷题目和全部选项。",
            "只输出严格 JSON：{\"title\":\"问卷标题\",\"questions\":[{\"q\":\"题目\",\"options\":[\"选项1\",\"选项2\"]}]}。",
            "不要解释、不要 Markdown。如果文本里没有题目，输出 {\"questions\":[]}。",
            "网页标题：" + (title || "未命名"),
            "网页文本：",
            text.slice(0, 12_000),
        ].join("\n\n");
        for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
                const result = await simpleLLMCall(config, [
                    { role: "system", content: "你是问卷题目提取器，只输出严格 JSON。" },
                    { role: "user", content: prompt + (attempt ? "\n\n上次不是合法 JSON，请只返回 JSON。" : "") },
                ], { temperature: 0.2 });
                const parsed = parseJsonLoose(String(result.content || ""));
                const questions = normalizeQuestions((parsed as { questions?: unknown } | null)?.questions);
                if (questions.length) return questions;
            } catch {
                /* 再试一次 */
            }
        }
        return [];
    };

    const letCharacterAnswer = async () => {
        if (!meta || !meta.questions.length || !selectedCharacter) return;
        if (busy) return;
        setBusy(true); setNotice("");
        markProgress(15, "角色正在逐题作答");
        try {
            const config = resolveAuxiliaryApiConfig("qaApiConfigId") ?? loadApiConfigs()[0];
            if (!config) throw new Error("没有可用的 API 配置");
            const persona = [selectedCharacter.persona, selectedCharacter.briefPersona, selectedCharacter.personality]
                .filter(Boolean).join("\n").slice(0, 1600);
            const questionText = meta.questions.map((question, index) => {
                const options = question.options.map((option, optionIndex) => "   " + (optionIndex + 1) + ") " + option.label).join("\n");
                return (index + 1) + ". " + question.question + "\n" + options;
            }).join("\n\n");
            const prompt = [
                "你是「" + selectedCharacter.name + "」，请以这个角色本人的身份、口吻和价值观完成下面的问卷。",
                "不要分析题目，不要替用户回答；每道题选一个最符合你这个角色真实想法的选项。",
                "人设：",
                persona || "（没有额外设定，按你的名字与日常语气自然作答）",
                "",
                "问卷标题：" + (meta.title || "未命名问卷"),
                "题目与选项：",
                questionText,
                "",
                "只输出严格 JSON：{\"answers\":[{\"q\":1,\"o\":2,\"why\":\"一句话理由\"}],\"summary\":\"答完后的自我总结，80-160字，用角色口吻\"}。",
                "q 是题号（从 1 开始），o 是选项号（从 1 开始）；每题必须且只能选一个选项；why 控制在 30 字内。",
            ].join("\n");
            let parsedAnswers: QuestionnaireAnswer[] = [];
            let summary = "";
            for (let attempt = 0; attempt < 2 && !parsedAnswers.length; attempt += 1) {
                const result = await simpleLLMCall(config, [
                    { role: "system", content: "你只输出严格 JSON 对象，不要输出 Markdown、解释或任何 JSON 以外的文字。" },
                    { role: "user", content: prompt + (attempt ? "\n\n上次输出无法解析，请严格按 JSON 重答一次。" : "") },
                ], { temperature: 0.75 });
                const parsed = parseJsonLoose(String(result.content || "")) as {
                    answers?: Array<{ q?: unknown; o?: unknown; why?: unknown }>;
                    summary?: unknown;
                } | null;
                const rows = Array.isArray(parsed?.answers) ? parsed!.answers : [];
                parsedAnswers = rows.map(row => {
                    const questionIndex = Math.max(0, Math.min(meta.questions.length - 1, Math.floor(Number(row.q) - 1)));
                    const options = meta.questions[questionIndex]?.options || [];
                    const optionIndex = Math.max(0, Math.min(Math.max(0, options.length - 1), Math.floor(Number(row.o) - 1)));
                    return {
                        questionIndex,
                        optionIndex,
                        reason: String(row.why || "").trim().slice(0, 60) || undefined,
                    };
                }).filter(row => Number.isFinite(row.questionIndex) && Number.isFinite(row.optionIndex));
                // 必须覆盖所有题目，否则重试
                const covered = new Set(parsedAnswers.map(row => row.questionIndex));
                if (parsedAnswers.length !== meta.questions.length || covered.size !== meta.questions.length) {
                    parsedAnswers = [];
                }
                summary = String(parsed?.summary || "").trim().slice(0, 600);
            }
            if (!parsedAnswers.length) throw new Error("角色没有按格式答完所有题目，请重试");
            markProgress(62, "正在计算维度");
            const score = scoreQuestionnaire(meta, parsedAnswers) || undefined;
            let interpretation: QuestionnaireInterpretation | undefined;
            if (!score) {
                setNotice("原站没有暴露计分算法，正在按测评框架生成角色版解读…");
                markProgress(78, "正在生成角色版解读");
                interpretation = await interpretQuestionnaire({
                    config,
                    meta,
                    answers: parsedAnswers,
                    characterName: selectedCharacter.name,
                    selfSummary: summary,
                }) || undefined;
            }
            // 站点把维度分映射成档位再拼结果页（红楼梦）：直接读官方结果，不需要提交答案。
            let officialResultText = "";
            let officialResultName = "";
            let officialResultDescription = "";
            if (meta.resultUrlTemplate && score?.rawScores && isShellSurveyAvailable()) {
                markProgress(85, "正在读取原站结果");
                const levels = meta.order.map(key => {
                    const raw = score.rawScores?.[key] ?? 0;
                    const index = (meta.levelThresholds || []).findIndex(threshold => raw >= threshold);
                    return index >= 0 ? index : (meta.levelThresholds?.length ?? 0);
                });
                const resultUrl = ["d1", "d2", "d3", "d4"].reduce(
                    (current, token, index) => current.replace("{" + token + "}", String(levels[index] ?? 0)),
                    meta.resultUrlTemplate,
                );
                const official = await shellSurveyAgent(resultUrl, "read");
                if (official?.ok) {
                    officialResultText = (official.text || "").trim();
                    officialResultName = (official.officialName || "").trim();
                    officialResultDescription = (official.officialDescription || "").trim();
                }
            }
            markProgress(92, "正在保存结果");
            const saved = saveQuestionnaireRecord({
                title: meta.title || "问卷",
                sourceUrl: url,
                characterId: selectedCharacter.id,
                characterName: selectedCharacter.name,
                meta,
                answers: parsedAnswers,
                score,
                interpretation,
                officialResultText: officialResultText || undefined,
                officialResultName: officialResultName || undefined,
                officialResultDescription: officialResultDescription || undefined,
                summary,
            });
            setRecord(saved);
            setTab("run");
            setNotice(officialResultName ? "已答完，原站结果：" + officialResultName : "已答完，结果已保存。");
            finishProgress();
            // 没有本地结果、或结果页没读到时，自动在原站提交一次兜底。
            const needsOfficial = (!score || Boolean(meta.resultUrlTemplate)) && !officialResultText;
            if (needsOfficial && saved.sourceUrl && saved.answers.length > 0 && isShellSurveyAvailable()) {
                window.setTimeout(() => { void submitOfficialForRecord(saved, true); }, 1200);
            }
        } catch (error) {
            setProgress(null);
            setNotice(error instanceof Error ? error.message : String(error));
        } finally {
            setBusy(false);
        }
    };

    const resetRun = () => {
        setRecord(null);
        setNotice(meta ? "可以重新让 TA 答一次。" : "");
    };

    const startNewQuestionnaire = () => {
        setRecord(null);
        setMeta(null);
        setUrl("");
        setNotice("");
    };

    const extractManualQuestions = async () => {
        const text = manualText.trim();
        if (!text) { setNotice("先把题目和选项粘贴进来。"); return; }
        setManualBusy(true); setNotice("正在从粘贴内容里提取题目…");
        markProgress(20, "正在提取粘贴的题目");
        try {
            const questions = await extractQuestionsFromText(text, "");
            if (!questions.length) throw new Error("没有识别出题目，请保留题号和选项行再试");
            markProgress(85, "正在整理题目");
            setMeta({ title: "手动粘贴的问卷", questions, dimensions: [], order: [], base: 3, spill: {}, pairs: {} });
            setRecord(null);
            setUrl("");
            setNotice("读到 " + questions.length + " 道题。选好角色就可以让 TA 作答。");
            finishProgress();
        } catch (error) {
            setProgress(null);
            setNotice(error instanceof Error ? error.message : String(error));
        } finally {
            setManualBusy(false);
        }
    };

    const submitOfficialForRecord = async (target: QuestionnaireRecord, auto = false) => {
        if (!target.sourceUrl) return;
        if (!isShellSurveyAvailable()) {
            if (!auto) setNotice("原站提交只在安卓壳里可用。");
            return;
        }
        setOfficialBusy(true);
        setNotice(auto ? "正在原站提交答案，以获取官方结果…（最多约 1 分钟）" : "正在打开原站，逐页填入答案并提交…（最多约 1 分钟）");
        markProgress(12, "正在打开原站");
        await new Promise(resolve => setTimeout(resolve, 80));
        try {
            const plan = target.answers.map(answer => ({
                q: target.meta.questions[answer.questionIndex]?.question || "",
                o: target.meta.questions[answer.questionIndex]?.options[answer.optionIndex]?.label || "",
            }));
            markProgress(30, "原站逐页填写并提交");
            const result = await shellSurveyAgent(target.sourceUrl, "submit", plan, progressInfo => {
                const total = Number(progressInfo.total) || 0;
                const used = Number(progressInfo.used) || 0;
                if (total > 0) {
                    markProgress(30 + Math.round((used / total) * 50), "已填写 " + used + "/" + total + " 题");
                }
            });
            if (!result?.ok) {
                setProgress(null);
                setNotice("原站提交失败：" + (result?.error || "页面结构不支持自动提交，可以打开原链接手动提交"));
                return;
            }
            markProgress(90, "正在读取原站结果");
            const text = (result.text || "").trim();
            const updated = saveQuestionnaireRecord({
                ...target,
                officialResultText: text || target.officialResultText,
                officialResultName: result.officialName || target.officialResultName,
                officialResultDescription: result.officialDescription || target.officialResultDescription,
            });
            setRecord(current => current && current.id === updated.id ? updated : current);
            setNotice(result.officialName
                ? "原站结果：" + result.officialName
                : result.submitted ? "已提交并读取原站结果。" : "没检测到提交按钮；以下是当前页面原文。");
            finishProgress();
        } catch (error) {
            setProgress(null);
            setNotice(error instanceof Error ? error.message : String(error));
        } finally {
            setOfficialBusy(false);
        }
    };

    const runOfficialSubmit = async () => {
        if (!record || !record.sourceUrl) return;
        if (!isShellSurveyAvailable()) { setNotice("原站提交只在安卓壳里可用。"); return; }
        if (!window.confirm("将在原站重新作答并提交，可能留下提交记录。确定继续？")) return;
        await submitOfficialForRecord(record);
    };

    const removeRecord = (id: string) => {
        if (!window.confirm("删除这条问卷记录？")) return;
        deleteQuestionnaireRecord(id);
        setHistory(loadQuestionnaireRecords());
        if (record?.id === id) setRecord(null);
    };

    return (
        <PageShell title="问卷" onBack={onClose}>
            <div className="flex gap-2 px-1 pb-3">
                <button type="button" onClick={() => setTab("run")} className={"flex-1 rounded-xl px-3 py-2 text-sm " + (tab === "run" ? "bg-[#c96b7a] text-white" : "border border-stone-200 bg-white text-stone-600")}>角色问卷</button>
                <button type="button" onClick={() => { setTab("history"); setHistory(loadQuestionnaireRecords()); }} className={"flex-1 rounded-xl px-3 py-2 text-sm " + (tab === "history" ? "bg-[#c96b7a] text-white" : "border border-stone-200 bg-white text-stone-600")}>历史记录</button>
            </div>

            {notice && <div role="status" className="mx-1 mb-3 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs leading-relaxed text-stone-600">{notice}</div>}

            {progress && (
                <div className="mx-1 mb-3 rounded-2xl border border-[#c96b7a]/30 bg-white p-3">
                    <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="min-w-0 truncate font-medium text-stone-700">{progress.label}</span>
                        <span className="shrink-0 text-sm font-semibold text-[#c96b7a]">{progress.value}%</span>
                    </div>
                    <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-stone-100">
                        <div className="h-full rounded-full bg-[#c96b7a] transition-[width] duration-500" style={{ width: progress.value + "%" }} />
                    </div>
                    <p className="mt-1 text-[10px] text-stone-400">已等待 {elapsed} 秒 · 页面会继续处理，请稍候</p>
                </div>
            )}

            {tab === "run" && !record && (
                <div className="space-y-3 px-1">
                    <div className="rounded-2xl border border-stone-200 bg-white p-4">
                        <p className="text-sm font-semibold text-stone-800">粘贴问卷链接</p>
                        <p className="mt-1 text-xs text-stone-500">支持公开的网页问卷/测试；需要登录或必须点开始才加载题目的页面可能读不到。</p>
                        <div className="mt-3 flex gap-2">
                            <input
                                value={url}
                                onChange={event => setUrl(event.target.value)}
                                placeholder="https://…"
                                className="min-w-0 flex-1 rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-sm"
                            />
                            <button type="button" disabled={parsing} onClick={() => void parseLink()} className="shrink-0 rounded-xl bg-[#c96b7a] px-4 py-2.5 text-sm text-white disabled:opacity-50">
                                {parsing ? "解析中…" : "解析"}
                            </button>
                        </div>
                    </div>

                    <details className="rounded-2xl border border-stone-200 bg-white p-4">
                        <summary className="cursor-pointer text-sm font-semibold text-stone-800">小程序 / 读不到的页面：手动粘贴题目</summary>
                        <p className="mt-1 text-xs text-stone-500">把题目和选项按行粘贴进来，格式随意；模型会整理成题目列表。微信小程序链接无法自动读取，用这里。</p>
                        <textarea
                            value={manualText}
                            onChange={event => setManualText(event.target.value)}
                            rows={6}
                            placeholder={"1. 第一题题干\nA. 选项一\nB. 选项二\n\n2. 第二题题干\nA. …"}
                            className="mt-2 w-full resize-y rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-sm"
                        />
                        <button type="button" disabled={manualBusy} onClick={() => void extractManualQuestions()} className="mt-2 rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs text-stone-700 disabled:opacity-50">{manualBusy ? "提取中…" : "从粘贴内容提取题目"}</button>
                    </details>

                    <div className="rounded-2xl border border-stone-200 bg-white p-4">
                        <p className="text-sm font-semibold text-stone-800">让谁来做</p>
                        <select value={characterId} onChange={event => setCharacterId(event.target.value)} className="mt-2 w-full rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-sm">
                            {characters.map(character => <option key={character.id} value={character.id}>{character.name}</option>)}
                        </select>
                        {!characters.length && <p className="mt-2 text-xs text-red-600">还没有角色，先去创建角色。</p>}
                        <button type="button" disabled={!meta?.questions.length || busy || !selectedCharacter} onClick={() => void letCharacterAnswer()} className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-[#c96b7a] px-4 py-2.5 text-sm text-white disabled:opacity-40">
                            {busy ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />}
                            {busy ? "TA 正在作答…" : "让 TA 开始作答"}
                        </button>
                    </div>

                    {meta && meta.questions.length > 0 && (
                        <div className="rounded-2xl border border-stone-200 bg-white p-4">
                            <div className="flex items-center justify-between gap-2">
                                <p className="text-sm font-semibold text-stone-800">{meta.title || "未命名问卷"}</p>
                                <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] text-stone-500">{meta.questions.length} 题</span>
                            </div>
                            {meta.dimensions.length > 0 && <p className="mt-1 text-xs text-stone-500">维度：{meta.dimensions.map(item => item.name).join("、")}</p>}
                            <div className="mt-3 max-h-[46vh] space-y-2 overflow-y-auto pr-1">
                                {meta.questions.map((question, index) => (
                                    <div key={index} className="rounded-xl bg-stone-50 p-3">
                                        <p className="text-sm text-stone-700">{index + 1}. {question.question}</p>
                                        <ul className="mt-1 space-y-0.5 text-xs text-stone-500">
                                            {question.options.map((option, optionIndex) => <li key={optionIndex}>{String.fromCharCode(65 + optionIndex)}. {option.label}</li>)}
                                        </ul>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}

            {tab === "run" && record && (
                <QuestionnaireResult
                    record={record}
                    onAgain={resetRun}
                    onNew={startNewQuestionnaire}
                    onDelete={() => removeRecord(record.id)}
                    onOfficial={() => void runOfficialSubmit()}
                    officialBusy={officialBusy}
                />
            )}

            {tab === "history" && (
                <div className="space-y-2 px-1">
                    {!history.length && <div className="rounded-2xl bg-white p-8 text-center text-sm text-stone-500"><ClipboardList size={22} className="mx-auto mb-2 text-stone-300" />还没有问卷记录</div>}
                    {history.map(item => (
                        <button type="button" key={item.id} onClick={() => { setRecord(item); setTab("run"); }} className="flex w-full items-center justify-between gap-3 rounded-2xl border border-stone-200 bg-white p-3 text-left">
                            <span className="min-w-0">
                                <span className="block truncate text-sm font-medium text-stone-800">{item.title}</span>
                                <span className="mt-0.5 block text-xs text-stone-500">{item.characterName} · {stamp(item.createdAt)}{item.score ? " · " + item.score.top3[0]?.name + " " + item.score.top3[0]?.percent + "%" : ""}</span>
                            </span>
                            <span className="shrink-0 text-xs text-stone-400">查看 ›</span>
                        </button>
                    ))}
                </div>
            )}
        </PageShell>
    );
}

function QuestionnaireResult({ record, onAgain, onNew, onDelete, onOfficial, officialBusy }: {
    record: QuestionnaireRecord;
    onAgain: () => void;
    onNew: () => void;
    onDelete: () => void;
    onOfficial: () => void;
    officialBusy: boolean;
}) {
    const answers = record.answers;
    return (
        <div className="space-y-3 px-1">
            <div className="rounded-2xl border border-stone-200 bg-white p-4">
                <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                        <p className="text-base font-semibold text-stone-800">{record.title}</p>
                        <p className="mt-1 text-xs text-stone-500">{record.characterName} 的作答 · {stamp(record.createdAt)}</p>
                    </div>
                    <button type="button" onClick={onDelete} aria-label="删除记录" className="shrink-0 rounded-lg p-2 text-stone-400 hover:text-red-600"><Trash2 size={16} /></button>
                </div>
                {record.score ? (
                    <>
                        <div className="mt-3 grid grid-cols-3 gap-2">
                            {record.score.top3.map(item => (
                                <div key={item.key} className="rounded-xl bg-stone-50 p-2 text-center">
                                    <p className="text-[10px] text-stone-500">{item.key === record.score!.top3[0]?.key ? "主维度" : "辅维度"}</p>
                                    <p className="mt-1 text-sm font-semibold text-stone-800">{item.name}</p>
                                    <p className="text-xs text-[#c96b7a]">{item.percent}%</p>
                                </div>
                            ))}
                        </div>
                        {record.score.profile && (
                            <div className="mt-3 rounded-xl bg-stone-50 p-3">
                                <p className="text-sm font-semibold text-stone-800">{record.score.profile.name}{record.score.profile.persona ? <span className="ml-1 text-xs font-normal text-stone-500">· {record.score.profile.persona}</span> : null}</p>
                                {record.score.profile.description && <p className="mt-1 text-xs leading-6 text-stone-600">{record.score.profile.description}</p>}
                            </div>
                        )}
                        <div className="mt-4 space-y-1.5">
                            {record.score.ranked.map(item => (
                                <div key={item.key} className="flex items-center gap-2 text-xs">
                                    <span className="w-16 shrink-0 text-stone-500">{item.name}</span>
                                    <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-stone-100"><div className="h-full rounded-full bg-[#c96b7a]" style={{ width: item.percent + "%" }} /></div>
                                    <span className="w-8 shrink-0 text-right text-stone-400">{item.percent}%</span>
                                </div>
                            ))}
                        </div>
                        {(() => {
                            const top = record.meta.dimensions.find(item => item.key === record.score!.top3[0]?.key);
                            if (!top?.description) return null;
                            return (
                                <div className="mt-4 rounded-xl bg-stone-50 p-3">
                                    <p className="text-sm font-semibold text-stone-800">{top.name}{top.tag ? <span className="ml-1 text-xs font-normal text-stone-500">· {top.tag}</span> : null}</p>
                                    <p className="mt-1 text-xs leading-6 text-stone-600">{top.description}</p>
                                </div>
                            );
                        })()}
                    </>
                ) : null}
                {!record.score && record.interpretation ? (
                    <div className="mt-3">
                        <div className="flex items-center gap-2">
                            <p className="text-lg font-semibold text-stone-800">{record.interpretation.headline || "角色版解读"}</p>
                            <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] text-amber-700">角色版 · 非原站计分</span>
                        </div>
                        {record.interpretation.dimensions.length > 0 && (
                            <div className="mt-3 space-y-1.5">
                                {record.interpretation.dimensions.map(item => (
                                    <div key={item.name}>
                                        <div className="flex items-center gap-2 text-xs">
                                            <span className="w-20 shrink-0 truncate text-stone-500">{item.name}</span>
                                            <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-stone-100"><div className="h-full rounded-full bg-[#c96b7a]" style={{ width: item.percent + "%" }} /></div>
                                            <span className="w-8 shrink-0 text-right text-stone-400">{item.percent}%</span>
                                        </div>
                                        {item.comment && <p className="ml-20 mt-0.5 text-[11px] leading-5 text-stone-400">{item.comment}</p>}
                                    </div>
                                ))}
                            </div>
                        )}
                        {record.interpretation.summary && <p className="mt-3 whitespace-pre-wrap rounded-xl bg-stone-50 p-3 text-sm leading-7 text-stone-700">{record.interpretation.summary}</p>}
                    </div>
                ) : null}
                {record.summary && <p className="mt-4 whitespace-pre-wrap rounded-xl bg-stone-50 p-3 text-sm leading-7 text-stone-700">{record.summary}</p>}
                {record.sourceUrl && (
                    <button type="button" disabled={officialBusy} onClick={onOfficial} className="mt-3 w-full rounded-xl border border-[#c96b7a]/40 bg-white px-3 py-2.5 text-xs text-[#c96b7a] disabled:opacity-50">
                        {officialBusy ? "正在原站逐页提交…" : "尝试在原站提交并读取官方结果"}
                    </button>
                )}
            </div>

            {record.officialResultText && (
                <div className="rounded-2xl border border-amber-200 bg-amber-50/60 p-4">
                    <p className="text-sm font-semibold text-amber-900">原站结果</p>
                    <p className="mt-1 text-[10px] text-amber-700">自动提交受登录、验证码和页面改版影响，仅作参考。</p>
                    {record.officialResultName && <p className="mt-3 text-lg font-semibold text-stone-800">{record.officialResultName}</p>}
                    {record.officialResultDescription && <p className="mt-1 text-sm leading-7 text-stone-700">{record.officialResultDescription}</p>}
                    <pre className="mt-2 max-h-[50vh] overflow-auto whitespace-pre-wrap break-words text-xs leading-6 text-stone-700">{record.officialResultText}</pre>
                </div>
            )}

            <div className="rounded-2xl border border-stone-200 bg-white p-4">
                <p className="text-sm font-semibold text-stone-800">答题卡</p>
                <div className="mt-3 space-y-3">
                    {answers.map(answer => {
                        const question = record.meta.questions[answer.questionIndex];
                        const option = question?.options[answer.optionIndex];
                        return (
                            <div key={answer.questionIndex} className="border-b border-stone-100 pb-2 last:border-0 last:pb-0">
                                <p className="text-xs text-stone-500">{answer.questionIndex + 1}. {question?.question || "（题目缺失）"}</p>
                                <p className="mt-1 text-sm text-stone-800">{String.fromCharCode(65 + answer.optionIndex)}. {option?.label || "（选项缺失）"}</p>
                                {answer.reason && <p className="mt-0.5 text-[11px] text-stone-400">理由：{answer.reason}</p>}
                            </div>
                        );
                    })}
                </div>
            </div>

            <div className="flex gap-2">
                <button type="button" onClick={onAgain} className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-sm text-stone-700"><RefreshCw size={15} />再答一次</button>
                <button type="button" onClick={onNew} className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-sm text-stone-700"><ChevronLeft size={15} />换一份问卷</button>
            </div>
        </div>
    );
}
