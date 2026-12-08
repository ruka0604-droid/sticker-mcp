import crypto from "node:crypto";
import path from "node:path";
import sharp from "sharp";
import { get, put, del, list } from "@vercel/blob";
import { StickerStorage, type Sticker } from "./storage.js";

const prefix = "sticker-v1/";
const maxBytes = 3 * 1024 * 1024;
const formats: Record<string,string> = {png:"image/png",jpeg:"image/jpeg",gif:"image/gif",webp:"image/webp",avif:"image/avif",heif:"image/avif"};
export const CLOUD_MAX_BYTES = maxBytes;
export function cloudSecret(name: string): string {
  const value = process.env[name] || "";
  if (value.length < 24) throw new Error(name + " must have at least 24 characters");
  return value;
}
export function signImage(filename: string) {
  return crypto.createHmac("sha256",cloudSecret("IMAGE_SIGNING_SECRET")).update(filename).digest("hex");
}
export function safeEqual(a: string,b: string) {
  const x=Buffer.from(a), y=Buffer.from(b);
  return x.length===y.length && crypto.timingSafeEqual(x,y);
}
export function validId(id:string) { return /^[0-9a-f-]{36}$/.test(id); }
export async function readPrivate(key:string) {
  const result=await get(prefix+key,{access:"private",useCache:false});
  if (!result || result.statusCode!==200) return null;
  return {bytes:Buffer.from(await new Response(result.stream as unknown as BodyInit).arrayBuffer()),etag:result.blob.etag};
}
export async function writePrivate(key:string, data:Buffer|string, contentType:string, etag?:string) {
  return put(prefix+key,data,{access:"private",contentType,addRandomSuffix:false,allowOverwrite:etag!==undefined,...(etag===undefined?{}:{ifMatch:etag})});
}
export async function removePrivate(key:string,etag?:string) {
  await del(prefix+key,etag===undefined?{}:{ifMatch:etag});
}
export async function readJson<T>(key:string) {
  const r=await readPrivate(key);
  return r?{value:JSON.parse(r.bytes.toString("utf8")) as T,etag:r.etag}:null;
}
export function writeJson(key:string,value:unknown,etag?:string) {
  return writePrivate(key,JSON.stringify(value),"application/json",etag);
}
function metaKey(id:string){return "meta/"+id+".json";}
function clean(name:string,emotions:string[]){
  if(typeof name!=="string"||!name.trim()||name.trim().length>60||!Array.isArray(emotions)||emotions.length>8||emotions.some(e=>typeof e!=="string"||e.length>30)) throw new Error("Invalid sticker name or tags");
  return {name:name.trim(),emotions:emotions.map(e=>e.trim()).filter(Boolean)};
}
export class BlobStickerStorage extends StickerStorage {
  constructor(){super("/tmp/sticker-unused");}
  override async init(){ if(!process.env.BLOB_READ_WRITE_TOKEN)throw new Error("Connect a private Blob store first"); }
  override async getAllStickers():Promise<Sticker[]> {
    const found:Sticker[]=[]; let cursor:string|undefined;
    do {
      const page=await list({prefix:prefix+"meta/",limit:100,cursor});
      for(let i=0;i<page.blobs.length;i+=10){
        const batch=await Promise.all(page.blobs.slice(i,i+10).map(b=>readJson<Sticker>(b.pathname.slice(prefix.length))));
        for(const item of batch) if(item) found.push(item.value);
      }
      cursor=page.hasMore?page.cursor:undefined;
    }while(cursor);
    return found.sort((a,b)=>(b.addedAt||"").localeCompare(a.addedAt||""));
  }
  override async getById(id:string){if(!validId(id))return null; return (await readJson<Sticker>(metaKey(id)))?.value??null;}
  override async addSticker(name:string,emotions:string[],imageBuffer:Buffer,_mimeType:string):Promise<Sticker>{
    const fields=clean(name,emotions);
    if(!imageBuffer.length||imageBuffer.length>maxBytes)throw new Error("Image must be 1 byte–3 MiB");
    const image=sharp(imageBuffer,{animated:true,limitInputPixels:16000000});
    const meta=await image.metadata();
    const mimeType=formats[meta.format||""];
    if(!mimeType||!meta.width||!meta.height||(meta.pages||1)>120)throw new Error("Unsupported image or excessive frames");
    // Decode pixels to validate the file; retain original animation and alpha.
    await image.clone().raw().toBuffer();
    const id=crypto.randomUUID(), filepath="images/"+id+"."+mimeType.split("/")[1];
    const sticker:Sticker={id,...fields,filepath,mimeType,addedAt:new Date().toISOString()};
    await writePrivate(filepath,imageBuffer,mimeType);
    try{await writeJson(metaKey(id),sticker);}catch(e){await removePrivate(filepath).catch(()=>{});throw e;}
    return sticker;
  }
  override async updateSticker(id:string,patch:{name?:string;emotions?:string[]}){
    if(!validId(id))return null;
    const current=await readJson<Sticker>(metaKey(id));if(!current)return null;
    const sticker={...current.value,...clean(patch.name??current.value.name,patch.emotions??current.value.emotions)};
    await writeJson(metaKey(id),sticker,current.etag);return sticker;
  }
  override async deleteSticker(id:string){
    if(!validId(id))return false;
    const current=await readJson<Sticker>(metaKey(id));if(!current)return false;
    await removePrivate(metaKey(id),current.etag);await removePrivate(current.value.filepath);return true;
  }
  override publicFilename(sticker:Sticker){return path.basename(sticker.filepath)+"?sig="+signImage(path.basename(sticker.filepath));}
  override async readForInline(sticker:Sticker){
    const r=await readPrivate(sticker.filepath);if(!r)throw new Error("Image missing");
    return {buffer:r.bytes,mimeType:sticker.mimeType};
  }
  override async getThumb(_sticker:Sticker):Promise<string|null>{return null;}
  async readImage(filename:string){
    if(!/^[0-9a-f-]{36}\.(png|jpeg|gif|webp|avif)$/.test(filename))return null;
    const id=filename.split(".")[0]!;
    const sticker=await this.getById(id);
    if(!sticker||sticker.filepath!=="images/"+filename)return null;
    return this.readForInline(sticker);
  }
}
