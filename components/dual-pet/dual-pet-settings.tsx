"use client";
import { useEffect, useState } from "react";
import { Toggle } from "@/components/ui/form";
import { loadDualPetSettings, saveDualPetSettings, subscribeDualPetSettings, PET_PART_LIMITS, type DualPetSettings, type PetParts, type PetPalette } from "@/lib/dual-pet-settings";
type PartKey=keyof PetParts;
const LABELS:Record<PartKey,string>={hair:"发型",features:"五官",clothing:"服装",accessory:"配饰"};
const PREFIX:Record<PartKey,string>={hair:"hair",features:"feat",clothing:"cloth",accessory:"acc"};
function PersonParts({target,settings,update}:{target:"user"|"role";settings:DualPetSettings;update:(p:Partial<DualPetSettings>)=>void}){
 const parts=target==="user"?settings.userParts:settings.roleParts,palette=target==="user"?settings.userPalette:settings.rolePalette,color=target==="user"?settings.userHairColor:settings.roleHairColor;
 const patch=(k:PartKey,v:string)=>update(target==="user"?{userParts:{...settings.userParts,[k]:v}}:{roleParts:{...settings.roleParts,[k]:v}});
 return <div style={{display:"grid",gap:10,padding:12,border:"1px solid var(--c-border,#e5dce6)",borderRadius:16}}>
  <div className="card-featured-label">{target==="user"?"我的小人":"角色小人"}</div>
  <label style={{display:"grid",gap:4}}><span className="card-featured-label">配色预设</span><select className="input" value={palette} onChange={e=>update(target==="user"?{userPalette:e.target.value as PetPalette}:{rolePalette:e.target.value as PetPalette})}><option value="a">A · 奶茶棕</option><option value="b">B · 雾蓝</option></select></label>
  <label style={{display:"grid",gap:4}}><span className="card-featured-label">自定义发色</span><input aria-label="自定义发色" type="color" value={color} onChange={e=>update(target==="user"?{userHairColor:e.target.value}:{roleHairColor:e.target.value})} style={{width:"100%",height:42,border:0,background:"transparent"}}/></label>
  {(Object.keys(LABELS) as PartKey[]).map(k=><label key={k} style={{display:"grid",gap:4}}><span className="card-featured-label">{LABELS[k]}</span><select className="input" value={parts[k]} onChange={e=>patch(k,e.target.value)}>{k==="accessory"&&<option value="00">无</option>}{Array.from({length:PET_PART_LIMITS[k]},(_,i)=>String(i+1).padStart(2,"0")).map(id=><option key={id} value={id}>{LABELS[k]} {id}</option>)}</select></label>)}
 </div>;
}
export function DualPetSettingsPanel(){
 const [settings,setSettings]=useState<DualPetSettings>(loadDualPetSettings);
 useEffect(()=>subscribeDualPetSettings(()=>setSettings(loadDualPetSettings())),[]);
 const update=(patch:Partial<DualPetSettings>)=>setSettings(current=>saveDualPetSettings({...current,...patch}));
 return <div style={{display:"grid",gap:16}}>
  <section className="app-card card-featured settings-toggle-card"><div className="card-featured-body"><div className="card-featured-label">启用双人桌宠</div><div className="card-featured-desc">Android 版使用独立悬浮窗；首次开启需授予悬浮窗权限。</div></div><Toggle checked={settings.enabled} onChange={enabled=>update({enabled})} className="settings-toggle-control"/></section>
  <section className="app-card" style={{padding:16,display:"grid",gap:14}}>
   <div className="flex items-center justify-between gap-3"><div><div className="card-featured-label">菜单中的收起动作</div><div className="card-featured-desc">长按角色小人，在菜单中收起为一个透明粉色悬浮球。</div></div><Toggle checked={settings.collapseActionEnabled} onChange={collapseActionEnabled=>update({collapseActionEnabled})}/></div>
   <div className="flex items-center justify-between gap-3"><div><div className="card-featured-label">互动位置</div></div><select value={settings.interactionPosition} onChange={e=>update({interactionPosition:e.target.value as DualPetSettings["interactionPosition"]})} className="input"><option value="auto">自动避让</option><option value="top">屏幕顶部</option><option value="bottom">屏幕底部</option></select></div>
   <label><div className="card-featured-label">桌宠大小</div><input type="range" min=".75" max="1.35" step=".05" value={settings.scale} onChange={e=>update({scale:Number(e.target.value)})} style={{width:"100%"}}/></label>
   <label><div className="card-featured-label">显示透明度</div><input type="range" min=".35" max="1" step=".05" value={settings.opacity} onChange={e=>update({opacity:Number(e.target.value)})} style={{width:"100%"}}/></label>
   <div className="flex items-center justify-between gap-3"><div><div className="card-featured-label">角色主动互动</div><div className="card-featured-desc">角色偶尔主动靠近、拥抱或安慰。</div></div><Toggle checked={settings.allowAutonomousInteractions} onChange={allowAutonomousInteractions=>update({allowAutonomousInteractions})}/></div>
   <div className="flex items-center justify-between gap-3"><div><div className="card-featured-label">主动互动频率</div></div><select value={settings.interactionFrequency} onChange={e=>update({interactionFrequency:e.target.value as DualPetSettings["interactionFrequency"]})} className="input"><option value="low">少一些</option><option value="normal">正常</option><option value="high">多一些</option></select></div>
  </section>
  <section className="app-card" style={{padding:16,display:"grid",gap:12}}><div><div className="card-featured-label">自由组合</div><div className="card-featured-desc">图层顺序：配饰 ＞ 五官/表情 ＞ 服装 ＞ 发型。两只小人可以分别自定义发色。</div></div><div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:12}}><PersonParts target="user" settings={settings} update={update}/><PersonParts target="role" settings={settings} update={update}/></div></section>
  <p style={{color:"var(--c-text-muted)",fontSize:12,lineHeight:1.6}}>桌宠只在本机显示，默认关闭。单击角色小人会出现台词气泡；长按小人打开互动菜单。亲密互动后可以持续牵手，向外拖动小人才能分开。</p>
 </div>;
}