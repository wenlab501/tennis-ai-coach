'use strict'
const $ = id => document.getElementById(id)
const kinds = {forehand:'正手',backhand:'雙手反拍',serve:'發球',unknown:'未定'}
const phases = {preparation:'準備',backswing:'引拍',forward_swing:'前揮',upward_swing:'上揮',
  follow_through:'隨揮',recovery:'回復',loading_candidate:'蓄力候選',landing_candidate:'落地候選',
  toss_arm_raised:'拋球臂上抬',toss_release:'離手初標',contact_candidate:'接觸候選'}
const views = {side:'側面',rear:'後方',oblique_rear:'斜後方',front_oblique:'斜前方',unknown:'未定'}
const joints = {R_wrist:'右腕',L_wrist:'左腕',R_elbow:'右肘',L_elbow:'左肘',R_shoulder:'右肩',L_shoulder:'左肩'}
const signals = {R_knee_angle:'右膝',L_knee_angle:'左膝',hipline_angle:'骨盆線',torso_angle:'軀幹傾角',
  shoulderline_angle:'肩線',R_elbow_angle:'右肘',L_elbow_angle:'左肘',R_wrist_rel:'右腕',L_wrist_rel:'左腕'}
const reports = new Map(), media = new Map()
const feedback = new Map()
let current, shot, db, activeUrl
function element(tag,text,cls) {
  const e=document.createElement(tag)
  e.textContent=text
  if(cls)e.className=cls
  return e
}
function button(text,click) {
  const e=element('button',text)
  e.onclick=click
  return e
}
function notice(text){$('notice').textContent=text}
function page(id) {
  document.querySelectorAll('section').forEach(e=>e.hidden=e.id!==id)
  document.querySelectorAll('nav button').forEach(e=>{
    if(e.dataset.page===id)e.setAttribute('aria-current','page')
    else e.removeAttribute('aria-current')
  })
  if(id!=='stroke')$('clip').pause()
  if(id==='history')historyView()
  if(id==='stroke' && shot)draw(Number($('seek').value))
  if(!current && ['stroke','report'].includes(id)) {
    notice('請先匯入報告或開啟合成示範。')
    page('home')
  }
}
function validate(data) {
  const fail=()=>{throw Error('格式、版本或證據引用無效')}
  if(data?.schema!=='tennis-coach/1.0'||typeof data.run_id!=='string'||!data.run_id||
     typeof data.source!=='string'||!Array.isArray(data.strokes)||!Array.isArray(data.advice))fail()
  const ids=new Set()
  for(const s of data.strokes){
    if(s.source!==data.source||!Object.hasOwn(kinds,s.kind)||typeof s.stroke_id!=='string'||
       !/^[a-zA-Z0-9_-]+$/.test(s.stroke_id)||ids.has(s.stroke_id)||!Array.isArray(s.time_s)||
       !s.time_s.length||s.time_s.some((x,i)=>!Number.isFinite(x)||i&&x<=s.time_s[i-1])||
       s.frames?.length!==s.time_s.length||s.clip&&s.clip!==s.stroke_id+'.mp4'||!s.metrics||!s.phases)fail()
    ids.add(s.stroke_id)
    for(const name of Object.keys(joints)){
      const t=s.tracks?.[name]
      if(!Array.isArray(t)||t.length!==s.time_s.length||t.some(p=>p!==null&&
         (!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite))))fail()
    }
    if(!Array.isArray(s.timing)||!s.timing.every(x=>Number.isFinite(x.delta_ms)))fail()
    for(const interval of Object.values(s.phases))
      if(!Array.isArray(interval)||interval.length!==2||!interval.every(Number.isFinite)||interval[0]>interval[1])fail()
  }
  for(const a of data.advice)
    if(!Array.isArray(a.evidence_refs)||!a.evidence_refs.length||!a.evidence_refs.every(id=>ids.has(id)))fail()
  return data
}
function transaction(mode,op,store='reports'){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(store,mode)
    const req=op(tx.objectStore(store))
    tx.oncomplete=()=>resolve(req.result)
    tx.onabort=()=>reject(tx.error)
  })
}
async function restore(){
  try{
    db=await new Promise((resolve,reject)=>{
      const request=indexedDB.open('tennis-coach-v1',2)
      request.onupgradeneeded=()=>{
        if(!request.result.objectStoreNames.contains('reports'))request.result.createObjectStore('reports',{keyPath:'run_id'})
        request.result.createObjectStore('feedback',{keyPath:'run_id'})
      }
      request.onsuccess=()=>resolve(request.result)
      request.onerror=()=>reject(request.error)
    })
    for(const data of await transaction('readonly',s=>s.getAll()))reports.set(data.run_id,validate(data))
    for(const f of await transaction('readonly',s=>s.getAll(),'feedback'))feedback.set(f.run_id,f)
    $('storage').textContent='本機儲存可用'
  }catch{db=null;$('storage').textContent='暫存不可用，報告僅保留至關閉分頁。'}
  home()
}
const ready=restore()
function home(){
  const container=$('sessions')
  container.replaceChildren()
  const list=[...reports.values()].sort((a,b)=>(b.created||'').localeCompare(a.created||''))
  if(!list.length)container.append(element('p','尚無練習紀錄。可先開啟合成示範。','panel'))
  for(const data of list){
    const card=element('div','','card'), details=element('div','')
    details.append(element('strong',data.source),element('p',summary(data)))
    if(data.advice.length)details.append(element('p',data.advice[0].practice,'hint'))
    card.append(details,button('查看報告',()=>report(data)))
    container.append(card)
  }
}
function summary(data){
  const counts=Object.keys(kinds).map(k=>kinds[k]+' '+data.strokes.filter(s=>s.kind===k).length)
  const usable=data.strokes.filter(s=>Object.keys(s.phases).length).length
  const role=({historical_replay:'歷史回放',replay:'開發重播',demo:'合成示範',practice:'練習'})[data.role]||'匯入'
  return [role,data.created?new Date(data.created).toLocaleString('zh-TW'):'',...counts,'局部階段 '+usable+'/'+data.strokes.length].filter(Boolean).join(' · ')
}
async function loadFiles(files){
  await ready
  let added=0,duplicate=0,errors=0
  for(const file of files){
    if(/\.mp4$/i.test(file.name)){media.set(file.name,file);continue}
    try{
      if(file.size>100000000||!/\.json$/i.test(file.name))throw Error()
      const item=validate(JSON.parse(await file.text()))
      if(reports.has(item.run_id)){
        if(JSON.stringify(reports.get(item.run_id))!==JSON.stringify(item))throw Error()
        duplicate++
        continue
      }
      if(db)await transaction('readwrite',s=>s.add(item))
      reports.set(item.run_id,item)
      added++
    }catch{errors++}
  }
  home()
  if(shot)openShot(shot.stroke_id)
  notice('新增 '+added+' 份，重複 '+duplicate+' 份，無法匯入 '+errors+' 份。短片 '+media.size+' 支。')
}
function report(data){
  current=data
  shot=null
  $('summary').replaceChildren(element('h2',data.source),element('p',summary(data)),
    element('p','拍型與相位為暫定觀察。觸球與落點未確認。'))
  $('advice').replaceChildren()
  for(const a of data.advice){
    const box=element('div','','panel')
    box.append(element('h2','下一次練習'),element('p',a.observation),element('p',a.limit,'hint'),
      element('strong',a.practice),element('p',a.check),button('回看依據',()=>openShot(a.evidence_refs[0])))
    $('advice').append(box)
  }
  if(data.role!=='demo'&&data.advice.length){
    const box=element('div','','panel')
    const previous=feedback.get(data.run_id)
    const status=element('p',previous?'已記錄 '+previous.value:'可選回饋')
    box.append(status)
    for(const value of ['符合感受','不符合','不確定']){
      box.append(button(value,async()=>{
        const item={run_id:data.run_id,value}
        try{
          if(db)await transaction('readwrite',s=>s.put(item),'feedback')
          feedback.set(data.run_id,item)
          status.textContent='已記錄 '+value
        }catch{notice('無法儲存回饋。')}
      }))
    }
    $('advice').append(box)
  }
  $('shots').replaceChildren()
  $('pick').replaceChildren()
  for(const [i,s] of data.strokes.entries()){
    const title=(i+1)+' · '+kinds[s.kind]+' · '+s.cue_s.toFixed(2)+' 秒'
    const opt=element('option',title)
    opt.value=s.stroke_id
    $('pick').append(opt)
    const card=element('div','','card')
    card.append(element('span',title+'　'+(s.activity==='non_stroke'?'非揮拍候選':s.anchor_s===null?'階段未定':'可回看階段')),
                button('分析',()=>openShot(s.stroke_id)))
    $('shots').append(card)
  }
  if(!data.strokes.length)$('shots').append(element('p','本次沒有可分析候選。請確認全身入鏡。'))
  page('report')
}
function frameAt(time){
  let i=0
  while(i+1<shot.time_s.length&&shot.time_s[i+1]<=time)i++
  return i
}
function seek(i){
  const clip=$('clip')
  if(activeUrl)clip.currentTime=Math.max(0,shot.time_s[i]-shot.clip_start_s)
  draw(i)
}
function openShot(id){
  shot=current.strokes.find(s=>s.stroke_id===id)
  if(!shot)return
  $('pick').value=id
  $('shotTitle').textContent=kinds[shot.kind]+' · '+(views[shot.view]||'鏡位未定')
  $('status').textContent=shot.stroke_id+' · '+(shot.anchor_s==null?'階段未定':'局部階段候選')+
    (shot.kind==='backhand'&&!shot.bilateral_eligible?' · 雙腕共同量測不足':'')
  const clip=$('clip')
  clip.pause()
  if(activeUrl)URL.revokeObjectURL(activeUrl)
  activeUrl=null
  clip.removeAttribute('src')
  const file=media.get(shot.clip)||media.get(shot.stroke_id+'_trajectory.mp4')
  if(file){activeUrl=URL.createObjectURL(file);clip.src=activeUrl}
  clip.hidden=!file
  $('mediaInfo').textContent=file?'短片與原始時間戳連動。':'未附短片，可檢視軌跡及時間序列。'
  $('events').replaceChildren()
  const items=Object.entries(shot.phases)
  for(const [key,entry] of Object.entries(shot.review_events||{}))items.push([key,entry.pts_s])
  for(const [key,[a,b]] of items.sort((x,y)=>x[1][0]-y[1][0])){
    $('events').append(button((phases[key]||key)+' '+a.toFixed(2)+'–'+b.toFixed(2),()=>seek(frameAt(a))))
  }
  $('seek').max=shot.time_s.length-1
  $('joint').value=shot.side==='L'?'L_wrist':'R_wrist'
  $('metrics').replaceChildren()
  for(const [name,m] of Object.entries(shot.metrics)){
    const label=signals[name]||joints[name.replace('_rel','')]||name
    const path=Number.isFinite(m.path)?' · 路徑 '+m.path.toFixed(2)+' 軀幹長度':''
    $('metrics').append(element('p',label+' · 有效 '+m.valid+'/'+m.total+path))
  }
  $('timing').replaceChildren(element('h2','局部時序'))
  if(!shot.timing.length)$('timing').append(element('p','相鄰峰值先後未能區辨。'))
  for(const t of shot.timing)$('timing').append(element('p',signals[t.a]+' → '+signals[t.b]+' · '+t.delta_ms+' ms'))
  page('stroke')
  draw(frameAt(shot.anchor_s??shot.cue_s))
}
function draw(i){
  if(!shot)return
  $('seek').value=i
  const t=shot.time_s[i]
  const metric=shot.metrics[$('joint').value+'_rel']
  const speed=metric?.rate?.[i]
  $('clock').textContent='原片 '+t.toFixed(3)+' 秒 · 第 '+shot.frames[i]+' 幀'+
    (Number.isFinite(speed)?' · '+speed.toFixed(2)+' 軀幹長度/秒':'')
  const c=$('plot').getContext('2d'), points=shot.tracks[$('joint').value]
  c.clearRect(0,0,640,340)
  const scale=Math.min(135,145/Math.max(1,...points.filter(Boolean).map(p=>Math.abs(p[1]))))
  const pos=p=>[320+p[0]*scale,170-p[1]*scale]
  c.strokeStyle='#b9cec2';c.lineWidth=1
  c.beginPath();c.moveTo(0,170);c.lineTo(640,170);c.moveTo(320,0);c.lineTo(320,340);c.stroke()
  const line=(a,b,color,width)=>{
    if(!a||!b)return
    c.strokeStyle=color;c.lineWidth=width;c.beginPath();c.moveTo(...pos(a));c.lineTo(...pos(b));c.stroke()
  }
  for(let j=1;j<points.length;j++)line(points[j-1],points[j],j<=i?'#096858':'#a4bdb3',2)
  for(const side of ['L','R']){
    const a=shot.tracks[side+'_shoulder'][i],b=shot.tracks[side+'_elbow'][i],d=shot.tracks[side+'_wrist'][i]
    line([0,0],a,'#365667',3);line(a,b,'#365667',3);line(b,d,'#365667',3)
  }
  line(shot.tracks.L_shoulder[i],shot.tracks.R_shoulder[i],'#365667',3)
  if(points[i]){c.beginPath();c.arc(...pos(points[i]),6,0,Math.PI*2);c.fillStyle='#cc6527';c.fill()}
}
function historyView(){
  const box=$('comparison')
  box.replaceChildren()
  const selected=$('filter').value,view=$('view').value
  for(const report of reports.values()){
    const rows=report.strokes.filter(s=>s.kind===selected&&(!view||s.view===view))
    if(!rows.length)continue
    const card=element('div','','panel')
    card.append(element('h2',report.source),element('p',summary(report)))
    const compared=rows.filter(r=>r.comparison)
    if(!compared.length)card.append(element('p','缺少同鏡位、同階段的可比基準。'))
    for(const s of compared){
      const c=s.comparison
      card.append(element('p',s.stroke_id+' · '+c.version+' · 同片 '+c.n+' 次 · 中位數 '+c.median.toFixed(2)+
        ' · 四分位範圍 '+c.q1.toFixed(2)+'–'+c.q3.toFixed(2)+' · 差值 '+c.difference.toFixed(2)+' 軀幹長度'))
    }
    box.append(card)
  }
  if(!box.children.length)box.append(element('p','尚無相符的練習資料。','panel'))
}
function demo(){
  const time=Array.from({length:61},(_,i)=>i/30)
  const tracks=Object.fromEntries(Object.keys(joints).map((k,j)=>[k,time.map(t=>[
    (j%2?-1:1)*(.3+Math.sin(t*3)*(.65-j*.12)),1+j*.04-Math.cos(3*t)*(.55-j*.1)])]))
  const row={source:'合成示範',stroke_id:'demo-1',kind:'forehand',view:'side',time_s:time,frames:time.map((_,i)=>i),
    tracks,metrics:{R_wrist_rel:{valid:61,total:61}},timing:[],phases:{forward_swing:[.6,1],follow_through:[1,1.4]},
    cue_s:1,anchor_s:1,clip:null,side:'R'}
  report({schema:'tennis-coach/1.0',role:'demo',source:row.source,run_id:'demo',strokes:[row],
    advice:[{observation:'此軌跡由程式產生。',limit:'僅供操作示範。',practice:'拖動影格滑桿，查看軌跡變化。',
      check:'點選相位可跳至對應影格。',evidence_refs:[row.stroke_id]}]})
}
for(const [id,name] of Object.entries(joints)){const opt=element('option',name);opt.value=id;$('joint').append(opt)}
for(const [id,name] of Object.entries(views)){const opt=element('option',name);opt.value=id;$('view').append(opt)}
document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>{
  notice('')
  if(b.dataset.page==='stroke'&&!shot&&current?.strokes.length)openShot(current.strokes[0].stroke_id)
  else if(b.dataset.page==='stroke'&&current&&!current.strokes.length)notice('本次無可用片段。')
  else page(b.dataset.page)
})
$('demo').onclick=demo
$('add').onclick=$('import').onclick=()=>$('files').click()
$('addMedia').onclick=()=>$('movies').click()
for(const id of ['files','movies'])$(id).onchange=e=>{loadFiles([...e.target.files]);e.target.value=''}
$('pick').onchange=e=>openShot(e.target.value)
$('joint').onchange=()=>draw(Number($('seek').value))
$('seek').oninput=e=>seek(Number(e.target.value))
$('clip').ontimeupdate=()=>{if(shot&&activeUrl)draw(frameAt(shot.clip_start_s+$('clip').currentTime))}
$('clip').onerror=()=>notice('短片無法播放，請確認格式。')
$('filter').onchange=$('view').onchange=historyView
$('clear').onclick=async()=>{
  if(!confirm('清除本機瀏覽器的報告及短片引用？來源檔與分析歷史會保留。'))return
  if(db)await transaction('readwrite',s=>s.clear())
  if(db)await transaction('readwrite',s=>s.clear(),'feedback')
  feedback.clear();reports.clear();media.clear();current=shot=null
  if(activeUrl)URL.revokeObjectURL(activeUrl)
  activeUrl=null
  $('clip').removeAttribute('src')
  home();page('home');notice('已清除本機暫存。')
}
