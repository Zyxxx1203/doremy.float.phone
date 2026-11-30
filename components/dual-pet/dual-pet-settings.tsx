"use client";

import { useEffect, useState } from "react";
import { Toggle } from "@/components/ui/form";
import { loadDualPetSettings, saveDualPetSettings, subscribeDualPetSettings, type DualPetSettings } from "@/lib/dual-pet-settings";

export function DualPetSettingsPanel() {
  const [settings, setSettings] = useState<DualPetSettings>(loadDualPetSettings);
  useEffect(() => subscribeDualPetSettings(() => setSettings(loadDualPetSettings())), []);
  const update = (patch: Partial<DualPetSettings>) => setSettings(current => saveDualPetSettings({ ...current, ...patch }));
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <section className="app-card card-featured settings-toggle-card">
        <div className="card-featured-body"><div className="card-featured-label">启用双人桌宠</div><div className="card-featured-desc">关闭后两个小人和所有主动互动都会停止，不占用屏幕。</div></div>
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
      <p style={{ color: "var(--c-text-muted)", fontSize: 12, lineHeight: 1.6 }}>桌宠只在本机显示，默认关闭。点击头部或身体会触发不同反应，长按小人打开菜单；亲密互动后会持续牵手，向外拖动小人才能分开。角色主动互动由本地调度，不会为了播放动画反复请求 AI。</p>
    </div>
  );
}
