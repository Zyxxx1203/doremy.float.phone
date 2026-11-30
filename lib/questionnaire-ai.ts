"use client";

import { simpleLLMCall } from "@/lib/api-helpers";
import type { ApiConfig } from "@/lib/settings-types";
import type { QuestionnaireInterpretation, QuestionnaireMeta } from "@/lib/questionnaire";
import type { QuestionnaireAnswer } from "@/lib/questionnaire-storage";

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

/**
 * 没有原站计分数据时，让模型按测评自身的框架做一次“角色版”结果分析。
 * 输入包含每题选项和角色选择的理由，输出维度/类型与解读；不编造原站分数。
 */
export async function interpretQuestionnaire(input: {
    config: ApiConfig;
    meta: QuestionnaireMeta;
    answers: QuestionnaireAnswer[];
    characterName: string;
    selfSummary?: string;
}): Promise<QuestionnaireInterpretation | null> {
    const { config, meta, answers, characterName, selfSummary } = input;
    if (!meta.questions.length || !answers.length) return null;
    const answerLines = answers.map(answer => {
        const question = meta.questions[answer.questionIndex];
        const option = question?.options[answer.optionIndex];
        return [
            "第 " + (answer.questionIndex + 1) + " 题：" + (question?.question || ""),
            "选择：" + (option?.label || ""),
            answer.reason ? "理由：" + answer.reason : "",
        ].filter(Boolean).join(" ");
    }).join("\n");
    const questionLines = meta.questions.map((question, index) =>
        (index + 1) + ". " + question.question + "（" + question.options.map(option => option.label).join(" / ") + "）"
    ).join("\n");
    const prompt = [
        "你是测评结果分析器。下面是一份测评的题目、选项，以及角色「" + characterName + "」的逐题选择和理由。",
        "请按这份测评自身的框架给出结果；如果题目里能看出维度/类型（例如 MBTI、DISC、九型、依恋类型、四维人格等），就用它自己的维度名；",
        "如果看不出固定框架，就归纳 3-5 个能从答案中站得住脚的倾向维度。不要编造与题目无关的专业量表，也不要假装这是原站官方分数。",
        "",
        "测评标题：" + (meta.title || "未命名测评"),
        "题目：",
        questionLines.slice(0, 6000),
        "",
        "角色作答：",
        answerLines.slice(0, 6000),
        selfSummary ? "\n角色自己的总结：" + selfSummary.slice(0, 500) : "",
        "",
        "只输出严格 JSON：",
        "{\"headline\":\"一句话结果/类型\",\"dimensions\":[{\"name\":\"维度或类型名\",\"percent\":0-100,\"comment\":\"为什么是这个倾向，结合选择说\"}],\"summary\":\"综合解读，120-220字，用第三人称描述这个角色\"}",
        "dimensions 2-6 个，percent 是整数；如果同一组两极维度（如 E/I），可以都列出来。不要输出 JSON 以外的文字。",
    ].filter(Boolean).join("\n");

    for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
            const result = await simpleLLMCall(config, [
                { role: "system", content: "你是严谨的测评结果分析器，只输出严格 JSON，不编造原站没有的分数。" },
                { role: "user", content: prompt + (attempt ? "\n\n上次输出不是合法 JSON，请只返回 JSON。" : "") },
            ], { temperature: 0.4, max_tokens: 1200 });
            const parsed = parseJsonLoose(String(result.content || "")) as {
                headline?: unknown;
                dimensions?: Array<{ name?: unknown; percent?: unknown; comment?: unknown }>;
                summary?: unknown;
            } | null;
            const dimensions = (Array.isArray(parsed?.dimensions) ? parsed!.dimensions : [])
                .map(item => ({
                    name: String(item.name || "").trim().slice(0, 40),
                    percent: Math.max(0, Math.min(100, Math.round(Number(item.percent) || 0))),
                    comment: String(item.comment || "").trim().slice(0, 200),
                }))
                .filter(item => item.name)
                .slice(0, 6);
            const headline = String(parsed?.headline || "").trim().slice(0, 80);
            const summary = String(parsed?.summary || "").trim().slice(0, 800);
            if ((headline || summary) && dimensions.length) {
                return { headline, dimensions, summary, source: "character" };
            }
            if (headline || summary) {
                return { headline, dimensions: [], summary, source: "character" };
            }
        } catch {
            /* retry once */
        }
    }
    return null;
}
