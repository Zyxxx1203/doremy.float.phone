"use client";

import { useEffect, useState } from "react";
import { Toggle } from "@/components/ui/form";
import { loadDualPetSettings, saveDualPetSettings, subscribeDualPetSettings, type DualPetSettings } from "@/lib/dual-pet-settings";
import { PET_OPTIONS, PET_PALETTE, type PetAppearance } from "@/lib/dual-pet-avatar";
import { PetAvatar } from "@/components/dual-pet/pet-avatar";

type Target = "user" | "role";
const LABELS: Record<string,string> = { body:"体型", hair:"发型", hairColor:"发色", skinColor:"肤色", eye:"眼型", eyeColor:"瞳色", brow:"眉形", top:"上装", topColor:"上装颜色", bottom:"下装", bottomColor:"下装颜色", shoes:"鞋型", shoeColor:"鞋子颜色", accessory:"配饰" };
const COLORS = ["hairColor","skinColor","eyeColor","topColor","bottomColor","shoeColor"];
function AppearanceEditor({ target, settings, update }: { target: Target; settings: DualPetSettings; update: (patch: Partial<DualPetSettings>) => void }) {
  const appearance = settings[target === "user" ? "userAppearance" : "roleAppearance"];
  const patch = (value: Partial<PetAppearance>) => update(target === "user" ? { userAppearance: { ...appearance, ...value } } : { roleAppearance: { ...appearance, ...value } });
  const [customColor,setCustomColor] = useState("");
  return <div style={{display:"grid",gap:14}}>
    <div style={{display:"flex",justifyContent:"center",padding:12,background:"var(--c-bg-soft,rgba(128,128,128,.08))",borderRadius:16}}>
      <PetAvatar appearance={appearance} className="w-28 h-28" />
    </div>
    <div className="grid grid-cols-2 gap-3">
      {Object.entries(PET_OPTIONS).map(([key, options]) => <label key={key} style={{display:"grid",gap:5}}>
        <span className="card-featured-label">{LABELS[key]}</span>
        <select className="input" value={String(appearance[key as keyof PetAppearance])} onChange={e => patch({ [key]: e.target.value } as Partial<PetAppearance>)}>
          {options.map(([value,label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>)}
    </div>
    {COLORS.map(key => <div key={key} style={{display:"grid",gap:7}}>
      <div className="card-featured-label">{LABELS[key]}</div>
      <div style={{display:"flex",flexWrap:"wrap",gap:9,alignItems:"center"}}>
        {PET_PALETTE.map(color => <button key={color} type="button" aria-label={color} onClick={() => patch({ [key]: color } as Partial<PetAppearance>)} style={{width:27,height:27,borderRadius:99,background:color,border:appearance[key as keyof PetAppearance] === color ? "3px solid var(--c-text)" : "2px solid var(--c-border,transparent)",boxShadow:"0 1px 4px #0002"}} />)}
        <label title="自定义颜色" style={{display:"flex",alignItems:"center",gap:5,fontSize:12}}><input type="color" aria-label={LABELS[key]+"自定义"} value={String(appearance[key as keyof PetAppearance])} onChange={e => patch({ [key]: e.target.value } as Partial<PetAppearance>)} />自定义</label>
      </div>
    </div>)}
  </div>;
}
export function DualPetSettingsPanel() {
  const [settings,setSettings] = useState<DualPetSettings>(loadDualPetSettings);
  const [target,setTarget] = useState<Target>("user");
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
      <div><div className="card-featured-label">装扮小人</div><div className="card-featured-desc">发型、眼型、眉形、服装和颜色均可独立搭配；支持自定义色值。桌宠素材由内置原创部件组合，不需要上传或绘画。</div></div>
      <div className="grid grid-cols-2 gap-2"><button className={`app-button ${target === "user" ? "primary" : "secondary"}`} onClick={() => setTarget("user")}>我的小人</button><button className={`app-button ${target === "role" ? "primary" : "secondary"}`} onClick={() => setTarget("role")}>角色小人</button></div>
      <AppearanceEditor target={target} settings={settings} update={update}/>
    </section>
    <p style={{color:"var(--c-text-muted)",fontSize:12,lineHeight:1.6}}>桌宠只在本机显示，默认关闭。点击头部或身体会触发不同反应；长按小人打开互动菜单。亲密互动后会持续牵手，向外拖动小人才能分开。</p>
  </div>;
}
