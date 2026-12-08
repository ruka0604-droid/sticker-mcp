import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import express,{type Request,type Response,type NextFunction} from "express";
import {StreamableHTTPServerTransport} from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {loadConfig} from "./config.js";
import {createStickerServer} from "./mcp.js";
import {BlobStickerStorage,cloudSecret,safeEqual,signImage,readJson,writeJson,removePrivate,CLOUD_MAX_BYTES} from "./blob-storage.js";
import {setupCloudOAuth} from "./cloud-oauth.js";

const app=express();
const config=loadConfig();
const storage=new BlobStickerStorage();
const mcpPath="/mcp/sticker";
const base=config.publicBaseUrl;
type Slot={name:string;emotions:string[];expiresAt:number};
const slotKey=(token:string)=>"upload/"+crypto.createHash("sha256").update(token).digest("hex")+".json";
app.disable("x-powered-by");
app.use((_q,r,next)=>{r.set({"X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","Cache-Control":"no-store"});next();});
app.use((_q,r,next)=>{
  try{
    if(!base||new URL(base).protocol!=="https:")throw Error("Set PUBLIC_BASE_URL to your HTTPS deployment origin");
    if(config.mcpHttpPath!==mcpPath)throw Error("Cloud MCP path must be /mcp/sticker");
    for(const k of ["ADMIN_TOKEN","MCP_AUTH_PASSWORD","IMAGE_SIGNING_SECRET"])cloudSecret(k);
    if(!process.env.BLOB_READ_WRITE_TOKEN)throw Error("Connect a private Blob store");
    next();
  }catch{r.status(503).json({error:"Deployment configuration incomplete; see DEPLOY-VERCEL.md"});}
});
app.put("/api/stickers/upload/:token",express.raw({type:"*/*",limit:CLOUD_MAX_BYTES}),async(q,r)=>{
  const token=String(q.params.token);
  if(!/^[A-Za-z0-9_-]{43}$/.test(token)||!Buffer.isBuffer(q.body)||!q.body.length){r.status(400).json({error:"Invalid upload"});return;}
  const key=slotKey(token),slot=await readJson<Slot>(key);
  if(!slot||slot.value.expiresAt<Date.now()){r.status(404).json({error:"Upload expired or used"});return;}
  // Consume before saving: a failed upload requires a new slot; concurrent reuse is rejected.
  try{await removePrivate(key,slot.etag);}catch{r.status(409).json({error:"Upload already used"});return;}
  try{
    const s=await storage.addSticker(slot.value.name,slot.value.emotions,q.body,String(q.headers["content-type"]||""));
    r.status(201).json({id:s.id,name:s.name,emotions:s.emotions,imageUrl:base+"/images/"+storage.publicFilename(s)});
  }catch{r.status(400).json({error:"Image validation or save failed; create a new upload URL"});}
});
app.use(express.json({limit:"4200kb"}));
const auth=setupCloudOAuth(app,base||"https://unconfigured.invalid",mcpPath);
function admin(q:Request,r:Response,next:NextFunction){
  const supplied=q.headers.authorization||"";
  if(supplied.startsWith("Bearer ")&&safeEqual(supplied.slice(7),cloudSecret("ADMIN_TOKEN")))return next();
  r.status(401).json({error:"Admin token required"});
}
app.get("/",(_q,r)=>r.redirect(302,"/admin"));
app.get(["/admin","/admin/"],async(_q,r)=>{
  // The shell is public; every data operation requires a bearer token.
  const html=await fs.readFile(path.join(process.cwd(),"src/admin/admin.html"),"utf8");
  r.type("html").send(html);
});
app.get("/images/:filename",async(q,r)=>{
  const filename=String(q.params.filename),sig=typeof q.query.sig==="string"?q.query.sig:"";
  if(!safeEqual(sig,signImage(filename))){r.status(404).end();return;}
  const image=await storage.readImage(filename);
  if(!image){r.status(404).end();return;}
  r.set({"Content-Type":image.mimeType,"Access-Control-Allow-Origin":"*","Cache-Control":"private, max-age=300"}).send(image.buffer);
});
app.get("/api/stickers",admin,async(_q,r)=>{
  const all=await storage.getAllStickers();
  r.json(all.map(s=>({id:s.id,name:s.name,emotions:s.emotions,addedAt:s.addedAt??null,thumb:null,imageUrl:"/images/"+storage.publicFilename(s)})));
});
app.post("/api/stickers",admin,async(q,r)=>{
  const {name,emotions,base64Data,mimeType}=q.body||{};
  if(typeof name!=="string"||!Array.isArray(emotions)||typeof base64Data!=="string"||typeof mimeType!=="string"){r.status(400).json({error:"Invalid sticker fields"});return;}
  try{const s=await storage.addStickerFromBase64(name,emotions,base64Data,mimeType);r.status(201).json({id:s.id});}
  catch{r.status(400).json({error:"Image validation or save failed (limit 3 MiB)"});}
});
app.patch("/api/stickers/:id",admin,async(q,r)=>{
  const {name,emotions}=q.body||{};
  if((name!==undefined&&typeof name!=="string")||(emotions!==undefined&&!Array.isArray(emotions))){r.status(400).json({error:"Invalid fields"});return;}
  const s=await storage.updateSticker(String(q.params.id),{name,emotions});
  r.status(s?200:404).json({success:!!s});
});
app.delete("/api/stickers/:id",admin,async(q,r)=>{
  const success=await storage.deleteSticker(String(q.params.id));r.status(success?200:404).json({success});
});
app.get("/healthz",async(_q,r)=>{
  await storage.init();
  // Read the store to catch incorrect credentials/access, not merely missing env vars.
  const all=await storage.getAllStickers();
  r.json({ok:true,service:"sticker-mcp",storage:"private-blob",stickers:all.length,mcpEndpoint:base+mcpPath,adminProtected:true});
});
app.all(mcpPath,auth,async(q,r)=>{
  const origin=q.headers.origin;
  if(origin&&![base,"https://chatgpt.com","https://chat.openai.com"].includes(origin)){r.status(403).json({error:"Origin not allowed"});return;}
  const server=createStickerServer(config,storage,{cloud:true,createUpload:async(name,emotions)=>{
    const token=crypto.randomBytes(32).toString("base64url"),slot={name,emotions,expiresAt:Date.now()+600000};
    await writeJson(slotKey(token),slot);return {token,...slot};
  }});
  const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
  r.on("close",()=>{void transport.close();void server.close();});
  try{await server.connect(transport);await transport.handleRequest(q,r,q.body);}
  catch{if(!r.headersSent)r.status(500).json({jsonrpc:"2.0",id:null,error:{code:-32603,message:"MCP request failed"}});}
});
app.use((_q,r)=>r.status(404).json({error:"Not found"}));
app.use((err:unknown,_q:Request,r:Response,_next:NextFunction)=>{
  // Never log bearer tokens, signed URLs, passwords or request bodies.
  if(r.headersSent)return;
  const status=typeof err==="object"&&err!==null&&"status" in err&&err.status===413?413:500;
  r.status(status).json({error:status===413?"Payload too large (3 MiB per image)":"Request failed; retry or check deployment"});
});
export default app;
