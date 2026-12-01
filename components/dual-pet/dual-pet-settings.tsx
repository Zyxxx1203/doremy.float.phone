"use client";

import { useEffect, useState } from "react";
import { Toggle } from "@/components/ui/form";
import { findChatSessionById, getActiveChatSessionId, resolveSessionCharacterId } from "@/lib/chat-storage";
import { generateImageFromConfiguredApi } from "@/lib/image-generation-service";
import { loadImageGenerationSettings } from "@/lib/settings-storage";
import { loadDualPetSettings, saveDualPetSettings, subscribeDualPetSettings, type DualPetSettings } from "@/lib/dual-pet-settings";

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error("图片读取失败"));
    reader.onload = () => resolve(String(reader.result || ""));
    reader.readAsDataURL(file);
  });
}

export function DualPetSettingsPanel() {
  const [settings, setSettings] = useState<DualPetSettings>(loadDualPetSettings);
  const [generating, setGenerating] = useState<"user" | "role" | null>(null);
  const [avatarStatus, setAvatarStatus] = useState("");
  useEffect(() => subscribeDualPetSettings(() => setSettings(loadDualPetSettings())), []);
  const update = (patch: Partial<DualPetSettings>) => setSettings(current => saveDualPetSettings({ ...current, ...patch }));
  const generateAvatar = async (target: "user" | "role", file?: File) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) { setAvatarStatus("请选择图片文件。"); return; }
    if (file.size > 15 * 1024 * 1024) { setAvatarStatus("图片不能超过 15 MB。"); return; }
    const imageSettings = loadImageGenerationSettings();
    if (imageSettings.provider === "novelai") { setAvatarStatus("当前 NovelAI 方案不支持把上传图片作为身份参考。请切换到支持参考图的 OpenAI 兼容生图方案。"); return; }
    setGenerating(target);
    setAvatarStatus("正在规范化形象，请稍等…");
    try {
      const referenceImageDataUrl = await readFileAsDataUrl(file);
      const sessionId = getActiveChatSessionId();
      const session = sessionId ? findChatSessionById(sessionId) : null;
      const result = await generateImageFromConfiguredApi({
        appId: "dual-pet",
        characterId: target === "role" && session ? resolveSessionCharacterId(session) || undefined : undefined,
        referenceImageDataUrl,
        useReferenceImage: true,
        storeInMediaCache: true,
        description: [
          "将上传参考图中的单个人物规范化为精致、柔和、线条光滑的动漫Q版桌宠全身立绘。",
          "严格保留参考人物的脸部辨识特征、发型发色、服装、配饰和主要配色，不要擅自换人或改变性别年龄特征。",
          "头大身小、比例可爱、完整全身、自然站姿、正面或轻微侧身、双手双脚完整可见。",
          "透明背景，正方形画布，人物居中，四周留出安全边距，不要文字、边框、场景、道具或第二个人物。",
          "适合作为手机桌宠静态角色立绘，轮廓清晰，细节干净，避免像素风和照片写实风。",
        ].join(" "),
      });
      if (!result?.mediaRef) {
        setAvatarStatus("没有生成成功。请先在「图像生成」设置中启用并配置可用的生图方案。");
        return;
      }
      update(target === "user" ? { userAvatarRef: result.mediaRef } : { roleAvatarRef: result.mediaRef });
      setAvatarStatus(target === "user" ? "我的小人形象已更新。" : "角色小人形象已更新。");
    } catch (error) {
      setAvatarStatus(error instanceof Error ? error.message : "形象生成失败，请检查生图配置。");
    } finally {
      setGenerating(null);
    }
  };
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <section className="app-card card-featured settings-toggle-card">
        <div className="card-featured-body"><div className="card-featured-label">启用双人桌宠</div><div className="card-featured-desc">Android 版会启动独立原生前台服务，桌宠不随 Float 或 WebView 切后台而隐藏；首次开启需授予“显示在其他应用上层”权限。</div></div>
        <Toggle checked={settings.enabled} onChange={enabled => update({ enabled })} className="settings-toggle-control" />
      </section>
      <section className="app-card" style={{ padding: 16, display: "grid", gap: 14 }}>
        <div className="grid grid-cols-2 gap-3"><label><div className="card-featured-label">我的小人名称</div><input className="input" maxLength={8} value={settings.userLabel} onChange={e => update({ userLabel: e.target.value.slice(0, 8) })} /></label><label><div className="card-featured-label">角色小人名称</div><input className="input" maxLength={8} value={settings.roleLabel} onChange={e => update({ roleLabel: e.target.value.slice(0, 8) })} /></label></div>
        <div className="flex items-center justify-between gap-3"><div><div className="card-featured-label">显示亲密值</div><div className="card-featured-desc">在两个小人上方显示当前关系值。</div></div><Toggle checked={settings.showAffection} onChange={showAffection => update({ showAffection })}/></div>
        <div className="flex items-center justify-between gap-3"><div><div className="card-featured-label">互动位置</div><div className="card-featured-desc">互动时两个人并排移动到屏幕顶部或底部。</div></div><select value={settings.interactionPosition} onChange={e => update({ interactionPosition: e.target.value as DualPetSettings["interactionPosition"] })} className="input"><option value="auto">自动避让</option><option value="top">屏幕顶部</option><option value="bottom">屏幕底部</option></select></div>
        <div><div className="card-featured-label">桌宠大小</div><input aria-label="桌宠大小" type="range" min="0.75" max="1.35" step="0.05" value={settings.scale} onChange={e => update({ scale: Number(e.target.value) })} style={{ width: "100%" }}/></div>
        <div><div className="card-featured-label">显示透明度</div><input aria-label="桌宠透明度" type="range" min="0.35" max="1" step="0.05" value={settings.opacity} onChange={e => update({ opacity: Number(e.target.value) })} style={{ width: "100%" }}/></div>
        <div className="flex items-center justify-between gap-3"><div><div className="card-featured-label">角色主动互动</div><div className="card-featured-desc">角色偶尔主动靠近、拥抱或安慰。</div></div><Toggle checked={settings.allowAutonomousInteractions} onChange={allowAutonomousInteractions => update({ allowAutonomousInteractions })}/></div>
        <div className="flex items-center justify-between gap-3"><div><div className="card-featured-label">主动互动频率</div><div className="card-featured-desc">控制本地随机互动的间隔。</div></div><select value={settings.interactionFrequency} onChange={e => update({ interactionFrequency: e.target.value as DualPetSettings["interactionFrequency"] })} className="input"><option value="low">少一些</option><option value="normal">正常</option><option value="high">多一些</option></select></div>
      </section>
      <section className="app-card" style={{ padding: 16, display: "grid", gap: 12 }}>
        <div><div className="card-featured-label">角色形象</div><div className="card-featured-desc">上传参考图，调用已配置的图像生成方案，自动整理成Q版桌宠立绘。</div></div>
        <label className="flex items-center justify-between gap-3"><span className="text-sm">生成我的小人</span><input type="file" accept="image/*" disabled={generating !== null} onChange={e => { void generateAvatar("user", e.target.files?.[0]); e.currentTarget.value = ""; }} /></label>
        <label className="flex items-center justify-between gap-3"><span className="text-sm">生成角色小人</span><input type="file" accept="image/*" disabled={generating !== null} onChange={e => { void generateAvatar("role", e.target.files?.[0]); e.currentTarget.value = ""; }} /></label>
        {generating && <div className="card-featured-desc">{generating === "user" ? "正在生成我的小人…" : "正在生成角色小人…"}</div>}
        {avatarStatus && <div className="card-featured-desc" role="status">{avatarStatus}</div>}
      </section>
      <p style={{ color: "var(--c-text-muted)", fontSize: 12, lineHeight: 1.6 }}>桌宠只在本机显示，默认关闭。点击头部或身体会触发不同反应，长按小人打开菜单；亲密互动后会持续牵手，向外拖动小人才能分开。角色主动互动由本地调度，不会为了播放动画反复请求 AI。</p>
    </div>
  );
}
