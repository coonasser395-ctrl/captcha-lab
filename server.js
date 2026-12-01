const express = require('express');
const session = require('express-session');
const multer = require('multer');
const ExcelJS = require('exceljs');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const IS_SERVERLESS = !!(process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.FUNCTIONS_WORKER_RUNTIME);
const DATA_DIR = process.env.DATA_DIR || (IS_SERVERLESS ? '/tmp/data' : path.join(ROOT, 'data'));
const STORE_FILE = process.env.STORE_FILE || path.join(DATA_DIR, 'store.json');
const PUBLIC_DIR = path.join(ROOT, 'public');
const UPLOAD_DIR = process.env.UPLOAD_DIR || (IS_SERVERLESS ? '/tmp/uploads' : path.join(PUBLIC_DIR, 'uploads'));
fs.mkdirSync(DATA_DIR, {recursive:true});
fs.mkdirSync(UPLOAD_DIR, {recursive:true});
function readSeed(){
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'seed.json'), 'utf8')); }
  catch (e) { try { return require('./data/seed.json'); } catch (e2) { return require(path.join(ROOT, 'data', 'seed.json')); } }
}
function loadStore(){
  if (!fs.existsSync(STORE_FILE)){
    const seed = readSeed();
    fs.writeFileSync(STORE_FILE, JSON.stringify(seed, null, 2));
    return seed;
  }
  return JSON.parse(fs.readFileSync(STORE_FILE,'utf8'));
}
let store = loadStore();
function save(){ fs.writeFileSync(STORE_FILE, JSON.stringify(store,null,2)); }
function now(){ return new Date().toISOString(); }
function publicConfig(){
  const mapped = store.sections.map(s=>{
    const parts=String(s.name||'').split('|').map(x=>x.trim());
    const processed=parts[0]==='JSMA';
    const meaningless=/بلا معنى|بدون معنى/.test(parts[2]||'');
    // لا تُرسل للمشارك إلا هوية الصورة ومساراً محايداً (/captcha/:id)؛ أي تفاصيل أسماء الخطوط/المجلدات تبقى في الخادم فقط.
    const images=s.images.map(im=>({id:im.id,order:im.order,path:'/captcha/'+im.id}));
    return {id:s.id,order:s.order,images,processed,partLabel:processed?'القسم الثاني':'القسم الأول',meaningLabel:meaningless?'كلمات بلا معنى':'كلمات ذات معنى'};
  });
  const first=mapped.filter(s=>!s.processed);
  const second=mapped.filter(s=>s.processed);
  return {sections:[...first,...second].map(({processed,...rest})=>rest)};
}
function findParticipant(id){ return store.participants.find(p=>String(p.id)===String(id)); }
function adminOnly(req,res,next){ if(req.session.admin) return next(); return res.status(401).json({error:'يجب تسجيل دخول المدير.'}); }
const upload = multer({storage: multer.diskStorage({destination:(req,file,cb)=>{fs.mkdirSync(UPLOAD_DIR,{recursive:true});cb(null,UPLOAD_DIR)},filename:(req,file,cb)=>cb(null,Date.now()+'-'+file.originalname.replace(/[^\w.\-ء-ي]/g,'_'))})});
const app = express();
app.use(express.json({limit:'2mb'}));
app.use(express.urlencoded({extended:true}));
app.use(session({secret:process.env.SESSION_SECRET||'local-change-me',resave:false,saveUninitialized:false,cookie:{httpOnly:true,sameSite:'lax',secure:process.env.NODE_ENV==='production'}}));
app.use(express.static(PUBLIC_DIR));
app.use('/uploads', express.static(UPLOAD_DIR));
app.get('/api/health',(req,res)=>res.json({ok:true,service:'arabic-captcha-lab-node'}));
app.get('/api/config',(req,res)=>res.json(publicConfig()));
app.post('/api/participants',(req,res)=>{
  const allowed=['gender','ageRange','education','priorExperience'];
  const p={id:Date.now().toString(36),number:store.nextParticipantNumber++,...Object.fromEntries(allowed.map(k=>[k,String(req.body[k]||'')])),startedAt:now(),finishedAt:null,attempts:[],readabilityDiff:'',readabilityNotes:'',attemptsCount:0,totalSeconds:0,averageSeconds:0};
  store.participants.push(p); save(); res.status(201).json({participant:p});
});
app.post('/api/participants/:id/attempts',(req,res)=>{
  const p=findParticipant(req.params.id); if(!p) return res.status(404).json({error:'المشارك غير موجود.'});
  const a={captchaId:Number(req.body.captchaId),answerText:String(req.body.answerText||'').slice(0,255),elapsedSeconds:Math.max(Number(req.body.elapsedSeconds)||0,0),createdAt:now()};
  const i=p.attempts.findIndex(x=>x.captchaId===a.captchaId); if(i>=0)p.attempts[i]=a;else p.attempts.push(a); save(); res.json({ok:true});
});
app.post('/api/participants/:id/finish',(req,res)=>{
  const p=findParticipant(req.params.id); if(!p)return res.status(404).json({error:'المشارك غير موجود.'});
  p.readabilityDiff=String(req.body.readabilityDiff||''); p.readabilityNotes=String(req.body.readabilityNotes||''); p.attemptsCount=p.attempts.length; p.totalSeconds=Number(p.attempts.reduce((s,a)=>s+a.elapsedSeconds,0).toFixed(3)); p.averageSeconds=Number((p.totalSeconds/(p.attemptsCount||1)).toFixed(3)); p.finishedAt=p.finishedAt||now(); save(); res.json({participant:p});
});
app.post('/api/admin/login',(req,res)=>{const u=process.env.ADMIN_USERNAME||store.admin.username;const pw=process.env.ADMIN_PASSWORD||store.admin.password;if(req.body.username===u&&req.body.password===pw){req.session.admin=true;return res.json({ok:true})}res.status(401).json({error:'بيانات الدخول الخاصة بالأدمن غير صحيحة.'})});
app.post('/api/admin/logout',(req,res)=>req.session.destroy(()=>res.json({ok:true})));
app.get('/api/admin/session',(req,res)=>res.json({authenticated:Boolean(req.session.admin)}));
app.get('/api/admin/dashboard',adminOnly,(req,res)=>res.json({sections:store.sections,participants:store.participants.filter(p=>p.finishedAt)}));
app.post('/api/admin/sections',adminOnly,(req,res)=>{const name=String(req.body.name||'').trim();if(!name)return res.status(400).json({error:'اسم القسم مطلوب.'});if(store.sections.some(s=>s.name===name))return res.status(409).json({error:'القسم موجود مسبقاً.'});const s={id:Math.max(0,...store.sections.map(x=>x.id))+1,name,order:Number(req.body.order)||store.sections.length+1,images:[]};store.sections.push(s);store.sections.sort((a,b)=>a.order-b.order);save();res.status(201).json({section:s})});
app.post('/api/admin/upload',adminOnly,upload.array('captchaImages'),(req,res)=>{const s=store.sections.find(x=>x.id===Number(req.body.sectionId));if(!s)return res.status(400).json({error:'القسم غير موجود.'});const start=s.images.length;for(const [i,f] of req.files.entries())s.images.push({id:Math.max(0,...store.sections.flatMap(x=>x.images.map(y=>y.id)))+i+1,fileName:f.originalname,path:'/uploads/'+f.filename,order:start+i+1});save();res.json({ok:true,count:req.files.length})});
function workbook(participants){const wb=new ExcelJS.Workbook();const images=store.sections.flatMap(s=>s.images.map(i=>({...i,section:s.name})));const ws=wb.addWorksheet('النتائج');ws.addRow(['رقم المشارك','وقت البدء','وقت الإكمال','الجنس','العمر','المؤهل','خبرة CAPTCHA','اختلاف قابلية القراءة','ملاحظات القراءة',...images.flatMap((im,i)=>[`الصورة ${i+1} - ${im.section}`,'الزمن بالثانية'])]);for(const p of participants){const by=new Map(p.attempts.map(a=>[a.captchaId,a]));ws.addRow([p.number,p.startedAt,p.finishedAt,p.gender,p.ageRange,p.education,p.priorExperience,p.readabilityDiff,p.readabilityNotes,...images.flatMap(im=>{const a=by.get(im.id);return [a?.answerText||'',a?.elapsedSeconds??'']} )]);}ws.getRow(1).font={bold:true};return wb;}
app.get('/api/admin/export/all',adminOnly,async(req,res)=>{const ps=store.participants.filter(p=>p.finishedAt);if(!ps.length)return res.status(400).send('لا يوجد مشارك أكمل الاختبار بعد.');const wb=workbook(ps);res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');res.setHeader('Content-Disposition','attachment; filename="participants_all.xlsx"');await wb.xlsx.write(res);res.end()});
app.get('/api/admin/export/:number',adminOnly,async(req,res)=>{const p=store.participants.find(x=>x.number===Number(req.params.number)&&x.finishedAt);if(!p)return res.status(400).send('هذا المشارك لم يكمل الاختبار بعد.');const wb=workbook([p]);res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');res.setHeader('Content-Disposition',`attachment; filename="participant_${p.number}.xlsx"`);await wb.xlsx.write(res);res.end()});
// مسار صور محايد: /captcha/:id يقدّم الملف الحقيقي من الخادم حتى لا تظهر أسماء المجلدات أو الخطوط في واجهة المشارك.
app.get('/captcha/:id',(req,res)=>{
  const im=store.sections.flatMap(s=>s.images).find(x=>String(x.id)===String(req.params.id));
  if(!im)return res.status(404).json({error:'الصورة غير موجودة.'});
  let f=null;
  if(im.path && im.path.startsWith('/uploads/')){ f=path.join(UPLOAD_DIR,path.basename(decodeURIComponent(im.path))); }
  else if(im.path){ f=path.join(PUBLIC_DIR,decodeURIComponent(im.path)); }
  if(!f||!fs.existsSync(f))return res.status(404).json({error:'ملف الصورة غير متوفر.'});
  res.sendFile(f);
});
app.get('*',(req,res)=>res.sendFile(path.join(PUBLIC_DIR,'index.html')));
const handler = require('serverless-http')(app);
if(require.main===module){const port=Number(process.env.PORT||3000);app.listen(port,'0.0.0.0',()=>console.log(`Arabic CAPTCHA Lab running on http://127.0.0.1:${port}`));}
module.exports={app,handler};
