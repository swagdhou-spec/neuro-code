require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const path = require("path");
const app = express();
const PORT = Number(process.env.PORT || 3000);
app.disable("x-powered-by");
app.use(helmet({contentSecurityPolicy:false}));
app.use(express.json({limit:"50mb"}));
app.use("/api",rateLimit({windowMs:60_000,limit:25,standardHeaders:"draft-7",legacyHeaders:false}));
app.use(express.static(path.join(__dirname,"public")));

const KEY = process.env.GEMINI_API_KEY;
const MODELS = {
  speed: process.env.SPEED_MODEL || "gemini-3.8-flash",
  opus: process.env.OPUS_MODEL || "gemini-3.8-flash",
  smart: process.env.SMART_MODEL || "gemini-3.1-pro"
};
function config(res){if(!KEY){res.status(503).json({error:"Gemini API не подключён. Добавь GEMINI_API_KEY в .env на сервере."});return false;}return true;}
function safeText(v,max){return typeof v==="string"?v.slice(0,max):"";}
app.post("/api/chat",async(req,res)=>{
  const message=safeText(req.body?.message,12000);
  const modelKey=req.body?.model;
  const attachments=Array.isArray(req.body?.attachments)?req.body.attachments.slice(0,5):[];
  const history=Array.isArray(req.body?.history)?req.body.history.slice(-12):[];
  if(!message&&!attachments.length)return res.status(400).json({error:"Напиши сообщение или прикрепи файл."});
  if(!Object.hasOwn(MODELS,modelKey))return res.status(400).json({error:"Неизвестный режим модели."});
  if(!config(res))return;
  const parts=[{text:"Ты NeuroSpace AI — полезный русскоязычный помощник. Отвечай на вопросы по существу. Помогай с HTML, CSS и JavaScript. Если пользователь прислал изображение или документ, внимательно проанализируй его. Не выдумывай факты и не утверждай, что выполнил действия, которых не выполнял."}];
  for(const item of history){if(item&&["user","model"].includes(item.role)&&typeof item.text==="string")parts.push({role:item.role,parts:[{text:item.text.slice(0,6000)}]});}
  const current=[{text:message||"Проанализируй вложенные файлы и опиши, что на них."}];
  for(const f of attachments){
    if(!f||typeof f.data!=="string"||f.data.length>10_500_000)continue;
    const mime=safeText(f.mimeType,100);
    const name=safeText(f.name,160);
    if(mime.startsWith("image/")||mime==="application/pdf"){
      current.push({text:`Вложение: ${name}`});
      current.push({inline_data:{mime_type:mime,data:f.data}});
    }else if(["text/plain","text/markdown","text/csv","application/json","text/html","text/css","text/javascript","application/javascript"].includes(mime)){
      try{const content=Buffer.from(f.data,"base64").toString("utf8").slice(0,50000);current.push({text:`Содержимое файла ${name}:\n${content}`});}catch(e){}
    }
  }
  const contents=[...parts.slice(1),{role:"user",parts:current}];
  try{
    const upstream=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODELS[modelKey]}:generateContent?key=${encodeURIComponent(KEY)}`,{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({system_instruction:{parts:[{text:parts[0].text}]},contents,generationConfig:{temperature:modelKey==="speed"?0.35:0.65}})
    });
    const data=await upstream.json().catch(()=>({}));
    if(!upstream.ok)return res.status(upstream.status===429?429:502).json({error:data.error?.message||`Gemini API вернул HTTP ${upstream.status}`});
    const reply=(data.candidates?.[0]?.content?.parts||[]).map(p=>p.text||"").filter(Boolean).join("\n");
    if(!reply)return res.status(502).json({error:"Gemini не вернул текст. Возможно, запрос был заблокирован фильтром безопасности."});
    res.json({reply,model:MODELS[modelKey]});
  }catch(e){res.status(502).json({error:"Не удалось связаться с Gemini API."});}
});
app.post("/api/image",async(req,res)=>{
  const prompt=safeText(req.body?.prompt,1800);
  if(!prompt)return res.status(400).json({error:"Добавь описание изображения."});
  if(!config(res))return;
  const model=process.env.IMAGE_MODEL||"gemini-3.1-flash-image";
  try{
    const upstream=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(KEY)}`,{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({contents:[{parts:[{text:prompt}]}],generationConfig:{responseModalities:["TEXT","IMAGE"]}})
    });
    const data=await upstream.json().catch(()=>({}));
    if(!upstream.ok)return res.status(502).json({error:data.error?.message||`Генератор изображений вернул HTTP ${upstream.status}. Возможно, модель недоступна на бесплатном тарифе.`});
    const out=data.candidates?.[0]?.content?.parts||[];
    const image=out.find(p=>p.inlineData||p.inline_data);
    const raw=image?.inlineData||image?.inline_data;
    if(!raw?.data)return res.status(502).json({error:"Модель не вернула изображение. Проверь доступность image-модели и тариф."});
    res.json({imageUrl:`data:${raw.mimeType||raw.mime_type||"image/png"};base64,${raw.data}`});
  }catch(e){res.status(502).json({error:"Не удалось связаться с генератором изображений."});}
});
app.get("/api/health",(_req,res)=>res.json({ok:true,configured:Boolean(KEY)}));
app.listen(PORT,()=>console.log(`NeuroSpace AI: http://localhost:${PORT}`));
