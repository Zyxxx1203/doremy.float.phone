"use client";

import { kvGet, kvSet } from "@/lib/kv-db";
import type { QuestionnaireInterpretation, QuestionnaireMeta, QuestionnaireScore } from "@/lib/questionnaire";

const KEY = "ai_phone_questionnaire_records_v1";
const MAX_RECORDS = 60;

export type QuestionnaireAnswer = {
    questionIndex: number;
    optionIndex: number;
    reason?: string;
};

export type QuestionnaireRecord = {
    id: string;
    title: string;
    sourceUrl: string;
    characterId: string;
    characterName: string;
    meta: QuestionnaireMeta;
    answers: QuestionnaireAnswer[];
    score?: QuestionnaireScore;
    interpretation?: QuestionnaireInterpretation;
    /** 尝试在原站提交后读到的结果原文（best effort，可能为空）。 */
    officialResultText?: string;
    /** 原站结果页上的角色/类型名与描述（能识别 DOM 时）。 */
    officialResultName?: string;
    officialResultDescription?: string;
    summary?: string;\n    favorite?: boolean;
    createdAt: string;
};

function newId(): string {
    try {
        return "qn_" + crypto.randomUUID();
    } catch {
        return "qn_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    }
}

export function loadQuestionnaireRecords(): QuestionnaireRecord[] {
    try {
        const raw = kvGet(KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed
            .filter((item): item is QuestionnaireRecord => Boolean(item && typeof item === "object" && item.id && item.meta?.questions?.length))
            .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    } catch {
        return [];
    }
}

export function saveQuestionnaireRecord(record: Omit<QuestionnaireRecord, "id" | "createdAt"> & { id?: string; createdAt?: string }): QuestionnaireRecord {
    const full: QuestionnaireRecord = {
        ...record,
        id: record.id || newId(),
        createdAt: record.createdAt || new Date().toISOString(),
    };
    const rows = [full, ...loadQuestionnaireRecords().filter(item => item.id !== full.id)].slice(0, MAX_RECORDS);
    kvSet(KEY, JSON.stringify(rows));
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("questionnaire-updated"));
    return full;
}

export function deleteQuestionnaireRecord(id: string): void {
    const rows = loadQuestionnaireRecords().filter(item => item.id !== id);
    kvSet(KEY, JSON.stringify(rows));
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("questionnaire-updated"));
}
