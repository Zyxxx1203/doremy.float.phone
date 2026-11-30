/**
 * 问卷链接解析与计分（纯函数，服务端路由与客户端共用）。
 *
 * 支持两类页面：
 * 1. 豆包「微应用」这类把题库/维度/计分直接写在页面内联 JS 里的测试
 *    （`const QS = [...]`、`DIMS`、`ORDER`、`SPILL`、`PAIRS`、`BASE`）。
 *    能提取出题目、选项、维度名，并复刻原站计分。
 * 2. 普通网页：只返回去标签后的可见文本，交给调用方用模型尽力提取题目。
 *
 * 不执行页面里的任何 JS，只做字符串扫描，避免把外部站点的代码跑进应用。
 */

export type QuestionnaireOption = { key: string; label: string };
export type QuestionnaireQuestion = { question: string; options: QuestionnaireOption[] };
export type QuestionnaireDimension = { key: string; name: string; tag?: string; description?: string };
export type QuestionnaireMeta = {
    title: string;
    questions: QuestionnaireQuestion[];
    dimensions: QuestionnaireDimension[];
    order: string[];
    base: number;
    spill: Record<string, Record<string, number>>;
    pairs: Record<string, number>;
    /** Likert 量表题（QUESTIONS + OPTS/SCALE + d/rev）：每题只归一个维度。 */
    likert?: {
        optionLabels: string[];
        questions: Array<{ dimKey: string; rev?: boolean }>;
        /** true 表示选项列表从「很像我」排到「很不像我」（分越高越靠前）。 */
        highToLow?: boolean;
    };
    /** 页面自带的结果卡（如「厉娜 · 开场递信人」），用于按维度匹配。 */
    resultProfiles?: Array<{ name: string; persona?: string; description?: string; why?: string }>;
    /** 站点把维度分映射成档位后拼结果 URL（如红楼梦测试 d1~d4）。 */
    resultUrlTemplate?: string;
    /** 与 order 对应的档位阈值：score >= threshold[i] 时档位为 i。 */
    levelThresholds?: number[];
    /** 没有题库结构时的网页可见文本（供模型兜底提取）。 */
    fallbackText?: string;
};

const MAX_SOURCE = 2_000_000;

function decodeJsString(value: string): string {
    return value
        .replace(/\\n/g, " ")
        .replace(/\\r/g, " ")
        .replace(/\\t/g, " ")
        .replace(/\\'/g, "'")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\")
        .replace(/\s+/g, " ")
        .trim();
}

/** 从 startIndex 处的开括号扫描到匹配的闭括号；跳过字符串与注释。 */
function scanBalanced(source: string, startIndex: number): number {
    const open = source[startIndex];
    const close = open === "[" ? "]" : "}";
    if (open !== "[" && open !== "{") return -1;
    let depth = 0;
    let quote: string | null = null;
    for (let i = startIndex; i < source.length; i += 1) {
        const ch = source[i];
        if (quote) {
            if (ch === "\\") { i += 1; continue; }
            if (ch === quote) quote = null;
            continue;
        }
        if (ch === "'" || ch === '"' || ch === "`") { quote = ch; continue; }
        if (ch === "/" && source[i + 1] === "/") {
            const nl = source.indexOf("\n", i);
            i = nl < 0 ? source.length : nl;
            continue;
        }
        if (ch === "/" && source[i + 1] === "*") {
            const end = source.indexOf("*/", i + 2);
            i = end < 0 ? source.length : end + 1;
            continue;
        }
        if (ch === open) depth += 1;
        else if (ch === close) {
            depth -= 1;
            if (depth === 0) return i;
        }
    }
    return -1;
}

/** 找到 `const NAME =` 之后的第一个 `[`/`{`，返回括号内文本。 */
function extractBlock(source: string, name: string): string | null {
    const marker = new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*([\\[{])`);
    const match = marker.exec(source);
    if (!match || match.index === undefined) return null;
    const start = match.index + match[0].length - 1;
    const end = scanBalanced(source, start);
    if (end < 0) return null;
    return source.slice(start + 1, end);
}

function extractQuestions(qsBlock: string): QuestionnaireQuestion[] {
    const questions: QuestionnaireQuestion[] = [];
    // 每个题目以 {q:'...' 开头，选项在 opts:[...] 里。
    const questionRe = /\{\s*q\s*:\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1\s*,\s*opts\s*:\s*\[/g;
    let match: RegExpExecArray | null;
    while ((match = questionRe.exec(qsBlock))) {
        const question = decodeJsString(match[2]);
        const optsStart = questionRe.lastIndex - 1;
        const optsEnd = scanBalanced(qsBlock, optsStart);
        if (optsEnd < 0) continue;
        const optsBlock = qsBlock.slice(optsStart + 1, optsEnd);
        const options: QuestionnaireOption[] = [];
        const optionRe = /\{\s*k\s*:\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1\s*,\s*t\s*:\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\3\s*\}/g;
        let opt: RegExpExecArray | null;
        while ((opt = optionRe.exec(optsBlock))) {
            options.push({ key: decodeJsString(opt[2]), label: decodeJsString(opt[4]) });
        }
        if (question && options.length) questions.push({ question, options });
        questionRe.lastIndex = optsEnd + 1;
    }
    return questions;
}

function extractDimensions(dimsBlock: string): QuestionnaireDimension[] {
    const dimensions: QuestionnaireDimension[] = [];
    const keyRe = /([A-Za-z0-9_]+)\s*:\s*\{/g;
    let keyMatch: RegExpExecArray | null;
    while ((keyMatch = keyRe.exec(dimsBlock))) {
        const braceIndex = dimsBlock.indexOf("{", keyMatch.index + keyMatch[0].length - 1);
        if (braceIndex < 0) continue;
        const end = scanBalanced(dimsBlock, braceIndex);
        if (end < 0) continue;
        const block = dimsBlock.slice(braceIndex, end + 1);
        const nameMatch = block.match(/name\s*:\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1/);
        if (!nameMatch) continue;
        const tagMatch = block.match(/tag\s*:\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1/);
        const descMatch = block.match(/desc\s*:\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1/);
        dimensions.push({
            key: keyMatch[1],
            name: decodeJsString(nameMatch[2]),
            tag: tagMatch ? decodeJsString(tagMatch[2]) : undefined,
            description: descMatch ? decodeJsString(descMatch[2]) : undefined,
        });
        keyRe.lastIndex = end + 1;
    }
    if (dimensions.length) return dimensions;
    // 另一种写法：DIMS 是数组 [{key:'pobing', name:'主动破冰'}, ...]
    const arrayRe = /\{\s*key\s*:\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1\s*,\s*name\s*:\s*(['"])((?:\\.|(?!\3)[\s\S])*?)\3/gi;
    let arrayMatch: RegExpExecArray | null;
    while ((arrayMatch = arrayRe.exec(dimsBlock))) {
        dimensions.push({ key: decodeJsString(arrayMatch[2]), name: decodeJsString(arrayMatch[4]) });
    }
    return dimensions;
}

function objectBlocks(block: string): string[] {
    const out: string[] = [];
    for (let index = 0; index < block.length; index += 1) {
        if (block[index] !== "{") continue;
        const end = scanBalanced(block, index);
        if (end <= index) continue;
        out.push(block.slice(index, end + 1));
        index = end;
    }
    return out;
}

function extractStringArray(block: string | null): string[] {
    if (!block) return [];
    const out: string[] = [];
    const re = /(['"])((?:\\.|(?!\1)[\s\S])*?)\1/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(block))) {
        const value = decodeJsString(match[2]);
        if (value && !out.includes(value)) out.push(value);
    }
    return out;
}

/** 兼容另一类常见题库：QUESTIONS + OPTS/SCALE + {t,d,rev}。 */
function extractLikert(source: string): { questions: QuestionnaireQuestion[]; likert: NonNullable<QuestionnaireMeta["likert"]> } | null {
    const questionsBlock = extractBlock(source, "QUESTIONS");
    if (!questionsBlock) return null;
    const dimsBlock = extractBlock(source, "DIMS");
    const dimensions = dimsBlock ? extractDimensions(dimsBlock) : [];
    const optionLabels = extractStringArray(extractBlock(source, "OPTS"));
    const scaleLabels = extractStringArray(extractBlock(source, "SCALE"));
    const labels = optionLabels.length >= 2 ? optionLabels : scaleLabels;
    if (labels.length < 2) return null;
    const highToLow = optionLabels.length >= 2
        ? (scaleLabels.length < 2 || optionLabels[0] === scaleLabels[scaleLabels.length - 1])
        : false;
    const questions: QuestionnaireQuestion[] = [];
    const likertQuestions: Array<{ dimKey: string; rev?: boolean }> = [];
    for (const block of objectBlocks(questionsBlock)) {
        const textMatch = block.match(/(?:^|[,{])\s*t\s*:\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1/);
        const dimMatch = block.match(/(?:^|[,{])\s*d\s*:\s*(\d+)/);
        if (!textMatch || !dimMatch) continue;
        const sectionMatch = block.match(/(?:^|[,{])\s*s\s*:\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1/);
        const text = decodeJsString(textMatch[2]);
        const section = sectionMatch ? decodeJsString(sectionMatch[2]) : "";
        const dimKey = dimensions[Number(dimMatch[1])]?.key || ("dim" + dimMatch[1]);
        const rev = /\brev\s*:\s*true/.test(block);
        questions.push({
            question: section ? section + "：" + text : text,
            options: labels.map(label => ({ key: dimKey, label })),
        });
        likertQuestions.push({ dimKey, rev });
    }
    if (!questions.length) return null;
    return { questions, likert: { optionLabels: labels, questions: likertQuestions, highToLow } };
}

function extractResultProfiles(source: string): NonNullable<QuestionnaireMeta["resultProfiles"]> {
    const block = extractBlock(source, "RESULTS");
    if (!block) return [];
    const out: NonNullable<QuestionnaireMeta["resultProfiles"]> = [];
    for (const item of objectBlocks(block)) {
        const nameMatch = item.match(/(?:^|[,{])\s*name\s*:\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1/);
        if (!nameMatch) continue;
        const personaMatch = item.match(/(?:^|[,{])\s*persona\s*:\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1/);
        const descMatch = item.match(/(?:^|[,{])\s*pdesc\s*:\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1/);
        const whyMatch = item.match(/(?:^|[,{])\s*why\s*:\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1/);
        out.push({
            name: decodeJsString(nameMatch[2]),
            persona: personaMatch ? decodeJsString(personaMatch[2]) : undefined,
            description: descMatch ? decodeJsString(descMatch[2]) : undefined,
            why: whyMatch ? decodeJsString(whyMatch[2]) : undefined,
        });
    }
    return out;
}

function extractOrder(orderBlock: string): string[] {
    const order: string[] = [];
    const re = /(['"])((?:\\.|(?!\1)[\s\S])*?)\1/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(orderBlock))) {
        const key = decodeJsString(match[2]);
        if (key && !order.includes(key)) order.push(key);
    }
    return order;
}

function extractSpill(spillBlock: string): Record<string, Record<string, number>> {
    const spill: Record<string, Record<string, number>> = {};
    const groupRe = /([A-Za-z0-9_]+)\s*:\s*\{([^}]*)\}/g;
    let group: RegExpExecArray | null;
    while ((group = groupRe.exec(spillBlock))) {
        const inner: Record<string, number> = {};
        const pairRe = /([A-Za-z0-9_]+)\s*:\s*(-?\d+(?:\.\d+)?)/g;
        let pair: RegExpExecArray | null;
        while ((pair = pairRe.exec(group[2]))) inner[pair[1]] = Number(pair[2]);
        spill[group[1]] = inner;
    }
    return spill;
}

function extractPairs(pairsBlock: string): Record<string, number> {
    const pairs: Record<string, number> = {};
    const re = /(['"])([A-Za-z0-9_]+)\|([A-Za-z0-9_]+)\1\s*:\s*(-?\d+(?:\.\d+)?)/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(pairsBlock))) pairs[`${match[2]}|${match[3]}`] = Number(match[4]);
    return pairs;
}

function stripVisibleText(html: string): string {
    return html
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/\s+/g, " ")
        .trim();
}

function extractTitle(html: string): string {
    const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = match ? stripVisibleText(match[1]) : "";
    if (title) return title.slice(0, 120);
    const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    return h1 ? stripVisibleText(h1[1]).slice(0, 120) : "";
}
/** 给模型的兜底上下文：可见正文 + 与题库相关的内联脚本，避免 JS 渲染站点只剩空壳。 */
function extractQuestionnaireContext(html: string): string {
    const visible = stripVisibleText(html).slice(0, 18_000);
    const scripts = Array.from(html.matchAll(/<script\\b[^>]*>([\\s\\S]*?)<\\/script>/gi))
        .map(match => match[1])
        .filter(script => /question|quiz|survey|option|choice|answer|scale|slider|likert|题目|选项|测验/i.test(script))
        .map(script => script.replace(/<[^>]+>/g, " ").replace(/\\s+/g, " ").trim().slice(0, 10_000))
        .filter(Boolean)
        .slice(0, 8);
    return [visible, ...scripts].filter(Boolean).join("\\n\\n[题库相关脚本]\\n").slice(0, 48_000);
}


function extractStructuredQuestions(source: string): QuestionnaireQuestion[] {
    const roots: unknown[] = [];
    const scripts = Array.from(source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)).map(match => match[1]);
    const candidates = [...scripts, source];
    for (const candidate of candidates) {
        const trimmed = candidate.trim();
        if (!trimmed) continue;
        try { roots.push(JSON.parse(trimmed)); } catch { /* most scripts are executable JS, not pure JSON */ }
        const stateRe = /(?:__NEXT_DATA__|__INITIAL_STATE__|__NUXT__|__APOLLO_STATE__|__PRELOADED_STATE__)\s*=\s*([\[{])/g;
        let stateMatch: RegExpExecArray | null;
        while ((stateMatch = stateRe.exec(candidate))) {
            const start = stateMatch.index + stateMatch[0].length - 1;
            const end = scanBalanced(candidate, start);
            if (end < 0) continue;
            try { roots.push(JSON.parse(candidate.slice(start, end + 1))); } catch { /* ignore non-JSON JS objects */ }
        }
    }
    const found: QuestionnaireQuestion[] = [];
    const seen = new Set<string>();
    const visited = new WeakSet<object>();
    const optionKeys = ["options", "choices", "answers", "alternatives", "optionList", "suggestedAnswer", "answerOptions"];
    const add = (questionValue: unknown, rawOptions: unknown) => {
        const question = typeof questionValue === "string" ? questionValue.trim() : "";
        if (!question || !Array.isArray(rawOptions)) return;
        const options = rawOptions.map((option, index) => {
            if (typeof option === "string" || typeof option === "number") return { key: String(index + 1), label: String(option).trim() };
            if (!option || typeof option !== "object") return null;
            const item = option as Record<string, unknown>;
            const label = item.text ?? item.label ?? item.title ?? item.name ?? item.value ?? item.description;
            return label == null ? null : { key: String(item.key ?? item.id ?? item.value ?? index + 1), label: String(label).trim() };
        }).filter((item): item is { key: string; label: string } => Boolean(item?.label));
        if (options.length < 2) return;
        const signature = question.toLowerCase().replace(/\s+/g, "") + "|" + options.map(item => item.label).join("|");
        if (seen.has(signature)) return;
        seen.add(signature);
        found.push({ question: question.slice(0, 600), options });
    };
    const visit = (value: unknown, depth: number) => {
        if (!value || typeof value !== "object" || depth > 12) return;
        if (visited.has(value as object)) return;
        visited.add(value as object);
        if (Array.isArray(value)) {
            value.slice(0, 2500).forEach(item => visit(item, depth + 1));
            return;
        }
        const item = value as Record<string, unknown>;
        const type = String(item["@type"] ?? item.type ?? "");
        const question = item.question ?? item.questionText ?? item.prompt ?? item.title ??
            (/QuizQuestion|Question/i.test(type) ? item.text : undefined);
        for (const key of optionKeys) {
            if (Array.isArray(item[key])) {
                add(question, item[key]);
                break;
            }
        }
        Object.values(item).forEach(child => visit(child, depth + 1));
    };
    roots.forEach(root => visit(root, 0));
    return found.slice(0, 500);
}

function extractJsQuestionLists(source: string): QuestionnaireQuestion[] {
    const found: QuestionnaireQuestion[] = [];
    const names = ["questionList", "quizQuestions", "testQuestions", "surveyQuestions", "questions", "QUESTIONS"];
    for (const name of names) {
        const block = extractBlock(source, name);
        if (!block) continue;
        for (const item of objectBlocks(block)) {
            const questionMatch = item.match(/(?:^|[,{])\s*(?:q|question|questionText|prompt|title|text)\s*:\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1/);
            const optionsMatch = /(?:opts|options|choices|answers|alternatives)\s*:\s*\[/.exec(item);
            if (!questionMatch || !optionsMatch) continue;
            const optionsStart = optionsMatch.index + optionsMatch[0].length - 1;
            const optionsEnd = scanBalanced(item, optionsStart);
            if (optionsEnd < 0) continue;
            const optionsBlock = item.slice(optionsStart + 1, optionsEnd);
            const labels: string[] = [];
            const objectLabelRe = /(?:label|text|title|name|value|t)\s*:\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1/g;
            let labelMatch: RegExpExecArray | null;
            while ((labelMatch = objectLabelRe.exec(optionsBlock))) {
                const label = decodeJsString(labelMatch[2]);
                if (label && !labels.includes(label)) labels.push(label);
            }
            if (!labels.length) {
                const stringRe = /(['"])((?:\\.|(?!\1)[\s\S])*?)\1/g;
                while ((labelMatch = stringRe.exec(optionsBlock))) {
                    const label = decodeJsString(labelMatch[2]);
                    if (label && !labels.includes(label)) labels.push(label);
                }
            }
            if (labels.length >= 2) found.push({
                question: decodeJsString(questionMatch[2]).slice(0, 600),
                options: labels.map((label, optionIndex) => ({ key: String(optionIndex + 1), label })),
            });
        }
    }
    const seen = new Set<string>();
    return found.filter(item => {
        const key = item.question.toLowerCase().replace(/\s+/g, "");
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    }).slice(0, 500);
}

function extractFieldsetQuestions(source: string): QuestionnaireQuestion[] {
    const found: QuestionnaireQuestion[] = [];
    const fieldsets = source.match(/<fieldset\b[^>]*>[\s\S]*?<\/fieldset>/gi) || [];
    for (const fieldset of fieldsets) {
        const legend = fieldset.match(/<legend\b[^>]*>([\s\S]*?)<\/legend>/i);
        if (!legend) continue;
        const question = stripVisibleText(legend[1]);
        const labels = Array.from(fieldset.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/gi))
            .map(match => stripVisibleText(match[1]))
            .filter(Boolean);
        const unique = Array.from(new Set(labels));
        if (question && unique.length >= 2) found.push({
            question: question.slice(0, 600),
            options: unique.map((label, index) => ({ key: String(index + 1), label })),
        });
    }
    return found;
}

export function parseQuestionnaireHtml(html: string): QuestionnaireMeta {
    const source = html.length > MAX_SOURCE ? html.slice(0, MAX_SOURCE) : html;
    const qsBlock = extractBlock(source, "QS");
    let questions = qsBlock ? extractQuestions(qsBlock) : [];
    let likert: QuestionnaireMeta["likert"];
    if (!questions.length) {
        const likertResult = extractLikert(source);
        if (likertResult) {
            questions = likertResult.questions;
            likert = likertResult.likert;
        }
    }
    if (!questions.length) questions = extractStructuredQuestions(source);
    if (!questions.length) questions = extractJsQuestionLists(source);
    if (!questions.length) questions = extractFieldsetQuestions(source);
    const dimsBlock = extractBlock(source, "DIMS");
    const dimensions = dimsBlock ? extractDimensions(dimsBlock) : [];
    const orderBlock = extractBlock(source, "ORDER");
    const order = orderBlock ? extractOrder(orderBlock) : [];
    const baseMatch = source.match(/(?:const|let|var)\s+BASE\s*=\s*(-?\d+(?:\.\d+)?)/);
    const spillBlock = extractBlock(source, "SPILL");
    const pairsBlock = extractBlock(source, "PAIRS");
    const resultProfiles = extractResultProfiles(source);
    const meta: QuestionnaireMeta = {
        title: extractTitle(source),
        questions,
        dimensions,
        order: order.length ? order : dimensions.map(item => item.key),
        base: baseMatch ? Number(baseMatch[1]) : 3,
        spill: spillBlock ? extractSpill(spillBlock) : {},
        pairs: pairsBlock ? extractPairs(pairsBlock) : {},
        ...(likert ? { likert } : {}),
        ...(resultProfiles.length ? { resultProfiles } : {}),
    };
    if (!questions.length) {
        meta.fallbackText = extractQuestionnaireContext(source);
    }
    return meta;
}

/**
 * 红楼梦（rbti.com.cn）适配：题目/选项在 zh-CN.json 里，页面只用 JS 渲染；
 * 4 个维度各 6 题，5 档计分（极符合=5 … 完全不符合=1），总分映射 5 个档位后拼结果页。
 */
export function buildRbtiMeta(input: {
    html: string;
    translations: Record<string, unknown>;
    origin: string;
}): QuestionnaireMeta | null {
    const { html, translations, origin } = input;
    const text = (key: string) => {
        const value = translations[key];
        return typeof value === "string" ? value.trim() : "";
    };
    const questions: QuestionnaireQuestion[] = [];
    const likertQuestions: Array<{ dimKey: string; rev?: boolean }> = [];
    for (let index = 0; index < 24; index += 1) {
        const question = text("quiz_q" + (index + 1));
        if (!question) return null;
        const dimKey = "dim" + Math.floor(index / 6);
        const options = [1, 2, 3, 4, 5].map(optionIndex => {
            const label = text("quiz_q" + (index + 1) + "_option" + optionIndex);
            return label ? { key: dimKey, label } : null;
        }).filter((item): item is { key: string; label: string } => Boolean(item));
        if (options.length < 2) return null;
        questions.push({ question, options });
        likertQuestions.push({ dimKey });
    }
    const dimensions: QuestionnaireDimension[] = [0, 1, 2, 3].map(index => ({
        key: "dim" + index,
        name: text("quiz_dimension" + (index + 1) + "_name") || ("维度" + (index + 1)),
    }));
    const optionLabels = questions[0]?.options.map(item => item.label) || [];
    return {
        title: text("index_page_title") || extractTitle(html) || "红楼梦人格测试",
        questions,
        dimensions,
        order: dimensions.map(item => item.key),
        base: 3,
        spill: {},
        pairs: {},
        likert: { optionLabels, questions: likertQuestions, highToLow: true },
        resultUrlTemplate: origin.replace(/\/$/, "") + "/result.html?d1={d1}&d2={d2}&d3={d3}&d4={d4}",
        levelThresholds: [26, 21, 16, 11],
    };
}

export type QuestionnaireScore = {
    percentages: Record<string, number>;
    ranked: Array<{ key: string; name: string; percent: number }>;
    top3: Array<{ key: string; name: string; percent: number }>;
    /** Likert 的原始维度总分（用于映射站点档位）。 */
    rawScores?: Record<string, number>;
    /** 页面自带结果卡时，按维度匹配到的结果。 */
    profile?: { name: string; persona?: string; description?: string };
};

export type QuestionnaireInterpretation = {
    headline: string;
    dimensions: Array<{ name: string; percent: number; comment: string }>;
    summary: string;
    /** 角色版解读：原站没有暴露计分算法时使用，不冒充官方结果。 */
    source: "character";
};

/** 按页面暴露的计分规则复刻分数；没有维度/选项 key 时返回 null。 */
export function scoreQuestionnaire(
    meta: Pick<QuestionnaireMeta, "questions" | "dimensions" | "order" | "base" | "spill" | "likert" | "resultProfiles">,
    answers: Array<{ questionIndex: number; optionIndex: number }>,
): QuestionnaireScore | null {
    const order = meta.order.length ? meta.order : meta.dimensions.map(item => item.key);
    if (!order.length) return null;
    const nameOf = (key: string) => meta.dimensions.find(item => item.key === key)?.name || key;
    const matchProfile = (ranked: Array<{ key: string; name: string; percent: number }>) => {
        if (!meta.resultProfiles?.length) return undefined;
        let best: NonNullable<QuestionnaireMeta["resultProfiles"]>[number] | null = null;
        let bestScore = 0;
        for (const profile of meta.resultProfiles) {
            const text = [profile.why, profile.description, profile.persona].filter(Boolean).join(" ");
            let score = 0;
            ranked.slice(0, 3).forEach((item, index) => {
                if (item.name && text.includes(item.name)) score += 3 - index;
            });
            if (score > bestScore) { bestScore = score; best = profile; }
        }
        return bestScore > 0 && best
            ? { name: best.name, persona: best.persona, description: best.description }
            : undefined;
    };

    if (meta.likert) {
        const optionCount = meta.likert.optionLabels.length;
        const score: Record<string, number> = {};
        const max: Record<string, number> = {};
        for (const key of order) { score[key] = 0; max[key] = 0; }
        let used = 0;
        for (const answer of answers) {
            const question = meta.likert.questions[answer.questionIndex];
            if (!question) continue;
            const index = answer.optionIndex;
            if (!Number.isFinite(index) || index < 0 || index >= optionCount) continue;
            const points = question.rev
                ? index
                : (meta.likert.highToLow === false ? index : optionCount - 1 - index);
            score[question.dimKey] = (score[question.dimKey] || 0) + points;
            max[question.dimKey] = (max[question.dimKey] || 0) + (optionCount - 1);
            used += 1;
        }
        if (!used) return null;
        const percentages: Record<string, number> = {};
        for (const key of order) {
            percentages[key] = max[key] > 0 ? Math.round((score[key] / max[key]) * 100) : 0;
        }
        const ranked = order
            .map(key => ({ key, name: nameOf(key), percent: percentages[key] }))
            .sort((a, b) => b.percent - a.percent);
        return { percentages, ranked, top3: ranked.slice(0, 3), rawScores: score, profile: matchProfile(ranked) };
    }

    const score: Record<string, number> = {};
    for (const key of order) score[key] = 0;
    let used = 0;
    for (const answer of answers) {
        const question = meta.questions[answer.questionIndex];
        const option = question?.options[answer.optionIndex];
        if (!option?.key) continue;
        const key = option.key;
        if (!(key in score)) score[key] = 0;
        score[key] += meta.base;
        const spill = meta.spill[key] || {};
        for (const [target, amount] of Object.entries(spill)) {
            if (!(target in score)) score[target] = 0;
            score[target] += Number(amount) || 0;
        }
        used += 1;
    }
    if (!used) return null;
    const total = order.reduce((sum, key) => sum + score[key], 0);
    if (!total) return null;
    const percentages: Record<string, number> = {};
    for (const key of order) percentages[key] = Math.round((score[key] / total) * 100);
    const topKey = order.slice().sort((a, b) => (score[b] / total) - (score[a] / total))[0];
    const sumRounded = order.reduce((sum, key) => sum + percentages[key], 0);
    if (topKey) percentages[topKey] += 100 - sumRounded;
    const ranked = order
        .map(key => ({ key, name: nameOf(key), percent: percentages[key] }))
        .sort((a, b) => b.percent - a.percent);
    return { percentages, ranked, top3: ranked.slice(0, 3), profile: matchProfile(ranked) };
}
