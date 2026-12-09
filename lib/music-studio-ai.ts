import { simpleLLMCall } from "./api-helpers";
import { loadApiConfigs, loadBindingConfig, resolveBinding } from "./settings-storage";
import type { Character } from "./character-types";
import { StudioCompositionDraftSchema, type StudioCompositionDraft } from "./music-studio-composition";

function extractJson(text: string): unknown {
  const cleaned = text.trim().replace(/^\uFEFF/, "");
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = fenced?.[1] ?? cleaned;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("角色没有返回有效的歌曲工程数据，请再试一次。");
  try { return JSON.parse(candidate.slice(start, end + 1)); }
  catch { throw new Error("角色返回的歌曲数据格式不正确，请再生成一次。"); }
}

function resolveMusicApi(characterId: string) {
  const configs = loadApiConfigs();
  const bindings = loadBindingConfig();
  const musicBinding = resolveBinding(bindings, characterId, "music");
  const chatBinding = resolveBinding(bindings, characterId, "chat");
  const preferredId = musicBinding.apiConfigId || chatBinding.apiConfigId || bindings.globalDefaults.apiConfigId;
  const config = configs.find(item => item.id === preferredId) ?? configs[0];
  if (!config?.apiKey || !config.defaultModel) {
    throw new Error("还没有可用的文本模型配置。请先在设置中配置 API，并给角色绑定聊天模型。");
  }
  return config;
}

export async function generateCharacterMusicDraft(input: {
  character: Character;
  prompt: string;
  existingLyrics?: string;
  signal?: AbortSignal;
}): Promise<StudioCompositionDraft> {
  const { character } = input;
  const config = resolveMusicApi(character.id);
  const system = [
    "你是角色本人，同时是一位擅长写歌、作曲和编曲的音乐人。",
    "请根据角色的人设、性格、经历，以及用户给出的灵感，创作一首真正有情绪、有旋律逻辑的原创歌曲。",
    "必须只输出一个 JSON 对象，不要 Markdown，不要解释。JSON 必须严格符合下方结构。",
    "音符使用 MIDI pitch（C4=60），startBeat 和 durationBeats 使用四分音符拍为单位。每首歌至少 8 小节，建议 16-32 小节；旋律要有动机、变化、呼吸和段落层次，不能简单重复同一音。",
    "tracks 必须恰好包含 piano、drums、synth、guitar、violin 五条音轨；每条都必须有 id、name、instrument、volume、muted、solo、events。每个 event 必须有 id、instrument、pitch、velocity、startBeat、durationBeats。鼓音高使用 36 底鼓、38 军鼓、42 踩镲。",
    "lyrics 是歌词行数组，每行包含 startBeat、text、sectionId；sections 至少包含主歌和副歌。chords 提供和弦标记。",
    "请让乐器各司其职：钢琴必须承担整首歌清晰、完整、可哼唱的主旋律，同时负责必要的和弦/伴奏；小提琴负责副旋律、间奏、长音或情绪装饰，不得取代钢琴主旋律；吉他负责分解或扫弦，合成器负责低音或氛围，鼓组负责节奏律动。钢琴主旋律必须覆盖主歌和副歌，至少 16 个有效音符，主要落在 MIDI 48–84 音域；要有重复动机、句尾停顿、级进与少量跳进，并在副歌形成明显变化。歌词行 startBeat 要与钢琴主旋律乐句大致对应。不要所有轨道演奏同一批音符。",
    "输出字段：schemaVersion=1、title、bpm(50-180)、timeSignature、key、sections、chords、lyrics、tracks。不得输出额外字段。"
  ].join("\n");
  const user = [
    `角色：${character.name}`,
    `性格：${character.personality || "请从人设中体现"}`,
    `人设与经历：${(character.persona || "未提供").slice(0, 7000)}`,
    `创作灵感：${input.prompt.trim() || "请角色自主决定主题，写一首想送给用户的歌。"}`,
    input.existingLyrics?.trim() ? `已有歌词（可润色并补全，尽量保留原意）：\n${input.existingLyrics.trim()}` : "请自行创作完整歌词。",
    "请把歌曲写得有角色个人表达，不要写成泛泛的情歌模板。旋律必须能由五种虚拟乐器演奏出来。"
  ].join("\n\n");
  const result = await simpleLLMCall(config, [
    { role: "system", content: system },
    { role: "user", content: user },
  ], { temperature: 0.82, max_tokens: 7000, signal: input.signal, label: character.name });
  if (!result.content) throw new Error(result.error || "角色创作失败，请稍后重试。");
  const parsed = StudioCompositionDraftSchema.safeParse(extractJson(result.content));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`角色生成的歌曲数据未通过校验：${issue?.path.join(".") || "内容"}。${issue?.message || "请重试。"}`);
  }
  const draft = parsed.data;
  const expectedInstruments = ["piano", "drums", "synth", "guitar", "violin"] as const;
  if (draft.tracks.length !== expectedInstruments.length || expectedInstruments.some((instrument) => draft.tracks.filter((track) => track.instrument === instrument).length !== 1)) {
    throw new Error("角色必须分别完成钢琴、架子鼓、合成器、吉他和小提琴五条音轨，请再生成一次。");
  }
  const leadTrack = draft.tracks.find((track) => track.instrument === "piano");
  const leadNotes = leadTrack?.events ?? [];
  const singableNotes = leadNotes.filter((event) => event.pitch >= 48 && event.pitch <= 84);
  const distinctPitches = new Set(singableNotes.map((event) => event.pitch));
  if (singableNotes.length < 16 || distinctPitches.size < 5) {
    throw new Error("角色还没有写出完整、可哼唱的钢琴主旋律（至少 16 个音符且有足够旋律变化），请再生成一次。");
  }
  if (draft.tracks.some((track) => track.events.some((event) => event.instrument !== track.instrument))) {
    throw new Error("角色返回的音符与音轨乐器不匹配，请再生成一次。");
  }
  const totalEvents = draft.tracks.reduce((sum, track) => sum + track.events.length, 0);
  if (totalEvents < 12) throw new Error("这首歌的音符太少，角色没有完成可演奏的编曲，请再生成一次。");
  if (totalEvents > 1200) throw new Error("角色生成的音符过多，已拦截以避免手机播放卡顿，请再生成一次。");
  return draft;
}
