"use client";

import { useEffect, useState } from "react";
import { Toggle } from "@/components/ui/form";
import { loadDualPetSettings, saveDualPetSettings, subscribeDualPetSettings, PET_PART_LIMITS, type DualPetSettings, type PetParts, type PetPalette } from "@/lib/dual-pet-settings";

type PartKey = keyof PetParts;
const PART_LABELS: Record<PartKey, string> = { hair: "发型", features: "五官", clothing: "服装", accessory: "配饰" };
const PART_PREFIX: Record<PartKey, string> = { hair: "hair", features: "feat", clothing: "cloth", accessory: "acc" };
function partSrc(palette: PetPalette, key: PartKey, id: string): string | null {
  if (key === "accessory" && id === "00") return null;
  return `/dual-pet/parts/${palette}/${PART_PREFIX[key]}-${id}.png`;
}
function PartPreview({ palette, parts, label }: { palette: PetPalette; parts: PetParts; label: string }) {
  const layers = (["hair", "features", "clothing", "accessory"] as PartKey[])
    .map(key => ({ key, src: partSrc(palette, key, parts[key]) }))
    .filter(item => item.src);
  return <div style={{display:"grid",gap:6,justifyItems:"center",padding:10,background:"var(--c-bg-soft,rgba(128,128,128,.08))",borderRadius:16}}>
    <div style={{position:"relative",width:108,height:108}}>
      {layers.map(layer => <img key={layer.key} src={layer.src!} alt="" draggable={false} style={{position:"absolute",inset:0,width:"100%",height:"100%",objectFit:"contain"}}/>)}
    </div>
    <span className="card-featured-label">{label}</span>
  </div>;
}
function PartSelector({ target, settings, update }: { target: "user" | "role"; settings: DualPetSettings; update: (patch: Partial<DualPetSettings>) => void }) {
  const parts = target === "user" ? settings.userParts : settings.roleParts;
  const palette = target === "user" ? settings.userPalette : settings.rolePalette;
  const patchPart = (key: PartKey, value: string) => update(target === "user"
    ? { userParts: { ...settings.userParts, [key]: value } }
    : { roleParts: { ...settings.roleParts, [key]: value } });
  return <div style={{display:"grid",gap:10,padding:12,border:"1px solid var(--c-border,#e5dce6)",borderRadius:16}}>
    <PartPreview palette={palette} parts={parts} label={target === "user" ? settings.userLabel : settings.roleLabel}/>
    <label style={{display:"grid",gap:4}}>
      <span className="card-featured-label">配色</span>
      <select className="input" value={palette} onChange={e => update(target === "user" ? { userPalette: e.target.value as PetPalette } : { rolePalette: e.target.value as PetPalette })}>
        <option value="a">A · 奶茶棕</option>
        <option value="b">B · 雾蓝</option>
      </select>
    </label>
    {(Object.keys(PART_LABELS) as PartKey[]).map(key => (
      <label key={key} style={{display:"grid",gap:4}}>
        <span className="card-featured-label">{PART_LABELS[key]}</span>
        <select className="input" value={parts[key]} onChange={e => patchPart(key, e.target.value)}>
          {key === "accessory" && <option value="00">无</option>}
          {Array.from({ length: PET_PART_LIMITS[key] }, (_, index) => String(index + 1).padStart(2, "0")).map(id => (
            <option key={id} value={id}>{PART_LABELS[key]} {id}</option>
          ))}
        </select>
      </label>
    ))}
  </div>;
}
export function DualPetSettingsPanel() {
  const [settings,setSettings] = useState<DualPetSettings>(loadDualPetSettings);
  useEffect(() => subscribeDualPetSettings(() => setSettings(loadDualPetSettings())), []);
  const update = (patch: Partial<DualPetSettings>) => setSettings(current => saveDualPetSettings({ ...current, ...patch }));
  return <div style={{display:"grid",gap:16}}>
    <section className="app-card card-featured settings-toggle-card">
      <div className="card-featured-body"><div className="card-featured-label">启用双人桌宠</div><div className="card-featured-desc">Android 版会启动独立原生前台服务；首次开启需授予“显示在其他应用上层”权限。</div></div>
      <Toggle checked={settings.enabled} onChange={enabled => update({enabled})} className="settings-toggle-control"/>
    </section>
    <section className="app-card" style={{padding:16,display:"grid",gap:14}}>
      <div className="grid grid-cols-2 gap-3">
        <label><div className="card-featured-label">我的小人名称</div><input className="input" maxLength={8} value={settings.userLabel} onChange={e => update({userLabel:e.target.value.slice(0,8)})}/></label>
        <label><div className="card-featured-label">角色小人名称</div><input className="input" maxLength={8} value={settings.roleLabel} onChange={e => update({roleLabel:e.target.value.slice(0,8)})}/></label>
      </div>
      <div className="flex items-center justify-between gap-3"><div><div className="card-featured-label">显示亲密值</div><div className="card-featured-desc">在两个小人上方显示当前关系值。</div></div><Toggle checked={settings.showAffection} onChange={showAffection => update({showAffection})}/></div>
      <div className="flex items-center justify-between gap-3"><div><div className="card-featured-label">互动位置</div><div className="card-featured-desc">互动时两个人并排移动到屏幕顶部或底部。</div></div><select value={settings.interactionPosition} onChange={e => update({interactionPosition:e.target.value as DualPetSettings["interactionPosition"]})} className="input"><option value="auto">自动避让</option><option value="top">屏幕顶部</option><option value="bottom">屏幕底部</option></select></div>
      <label><div className="card-featured-label">桌宠大小</div><input aria-label="桌宠大小" type="range" min=".75" max="1.35" step=".05" value={settings.scale} onChange={e => update({scale:Number(e.target.value)})} style={{width:"100%"}}/></label>
      <label><div className="card-featured-label">显示透明度</div><input aria-label="桌宠透明度" type="range" min=".35" max="1" step=".05" value={settings.opacity} onChange={e => update({opacity:Number(e.target.value)})} style={{width:"100%"}}/></label>
      <div className="flex items-center justify-between gap-3"><div><div className="card-featured-label">角色主动互动</div><div className="card-featured-desc">角色偶尔主动靠近、拥抱或安慰。</div></div><Toggle checked={settings.allowAutonomousInteractions} onChange={allowAutonomousInteractions => update({allowAutonomousInteractions})}/></div>
      <div className="flex items-center justify-between gap-3"><div><div className="card-featured-label">主动互动频率</div></div><select value={settings.interactionFrequency} onChange={e => update({interactionFrequency:e.target.value as DualPetSettings["interactionFrequency"]})} className="input"><option value="low">少一些</option><option value="normal">正常</option><option value="high">多一些</option></select></div>
    </section>
    <section className="app-card" style={{padding:16,display:"grid",gap:12}}>
      <div><div className="card-featured-label">自由组合</div><div className="card-featured-desc">从发型、五官、服装、配饰里各选一个；层级固定为配饰 &gt; 服装 &gt; 五官 &gt; 发型。素材来自你上传的线稿，颜色由应用填充。</div></div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:12}}>
        <PartSelector target="user" settings={settings} update={update}/>
        <PartSelector target="role" settings={settings} update={update}/>
      </div>
    </section>
    <p style={{color:"var(--c-text-muted)",fontSize:12,lineHeight:1.6}}>桌宠只在本机显示，默认关闭。点击头部或身体会触发不同反应；长按小人打开互动菜单。亲密互动后会持续牵手，向外拖动小人才能分开。</p>
  </div>;
}
